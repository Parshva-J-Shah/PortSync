"""Runtime coordinator owning the live SimPy engine, SQLite repository, and WS ticker."""

from __future__ import annotations

import asyncio
import contextlib
import time
from pathlib import Path

from fastapi import HTTPException

from app.allocation.models import (
    AllocationCommitRequest,
    AllocationCommitResponse,
    AllocationHistoryResponse,
    AllocationOverviewResponse,
    AllocationPreviewRequest,
    AllocationPreviewResponse,
    AllocationResourceKind,
    WeightConfig,
)
from app.allocation.service import AllocationService
from app.api.ws import WebSocketManager
from app.config import Settings
from app.db.repository import SimulationRepository
from app.db.sqlite import SQLiteDatabase
from app.schemas.entities import PortEvent
from app.schemas.simulation import (
    HealthResponse,
    SimulationControlRequest,
    SimulationState,
)
from app.simulation.engine import PortSimulationEngine

ALLOWED_SPEEDS = (0.5, 1.0, 2.0, 4.0)


class BackendRuntime:
    """Thread/async-safe container managing live backend state and background ticking."""

    def __init__(self, settings: Settings, db_path: Path | None = None) -> None:
        self.settings = settings
        self.db = SQLiteDatabase(db_path or settings.database_path)
        self.repo = SimulationRepository(self.db)
        self.engine = PortSimulationEngine(
            seed=settings.default_seed,
            scenario_id=settings.default_scenario_id,
            speed=settings.default_speed,
        )
        self.allocator = AllocationService(self.engine, self.repo)
        self.ws_manager = WebSocketManager()
        self._lock = asyncio.Lock()
        self._ticker_task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._persist_full_state(reason="startup", clear_snapshots=True)

    def _persist_full_state(self, *, reason: str, clear_snapshots: bool = False) -> None:
        snap = self.engine.snapshot()
        self.repo.upsert_session(
            session_id=self.engine.session_id,
            scenario_id=snap.scenario_id,
            seed=snap.seed,
            sim_time=snap.sim_time,
            mode=snap.mode,
            speed=snap.speed,
            source=snap.source,
        )
        self.repo.replace_events(self.engine.session_id, snap.events)
        self.repo.save_snapshot(
            session_id=self.engine.session_id,
            sim_time=snap.sim_time,
            reason=reason,
            payload=snap.model_dump(by_alias=True),
            clear_previous=clear_snapshots,
        )

    async def start_background_loop(self) -> None:
        if self._ticker_task is not None and not self._ticker_task.done():
            return
        self._stop_event.clear()
        self._ticker_task = asyncio.create_task(self._run_ticker())

    async def stop_background_loop(self) -> None:
        self._stop_event.set()
        if self._ticker_task is not None:
            self._ticker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._ticker_task
            self._ticker_task = None

    async def _run_ticker(self) -> None:
        last_wall = time.monotonic()
        interval = max(0.05, self.settings.tick_interval_seconds)
        while not self._stop_event.is_set():
            await asyncio.sleep(interval)
            now = time.monotonic()
            wall_dt = max(0.0, now - last_wall)
            last_wall = now

            broadcast_state: SimulationState | None = None
            async with self._lock:
                if self.engine.mode == "running":
                    state, new_events = self.engine.tick_realtime(wall_dt)
                    self.repo.upsert_session(
                        session_id=self.engine.session_id,
                        scenario_id=state.scenario_id,
                        seed=state.seed,
                        sim_time=state.sim_time,
                        mode=state.mode,
                        speed=state.speed,
                        source=state.source,
                    )
                    if new_events:
                        self.repo.append_events(self.engine.session_id, new_events)
                    if self.ws_manager.client_count > 0:
                        broadcast_state = state

            if broadcast_state is not None:
                await self.ws_manager.broadcast_snapshot(broadcast_state)

    async def get_health(self) -> HealthResponse:
        async with self._lock:
            db_ok = self.db.ping()
            snap = self.engine.snapshot()
            return HealthResponse(
                service=self.settings.app_name,
                version=self.settings.app_version,
                source=self.settings.simulation_source,
                database="ok" if db_ok else "error",
                sim_time=snap.sim_time,
                mode=snap.mode,
                speed=snap.speed,
                seed=snap.seed,
                scenario_id=snap.scenario_id,
            )

    async def get_state(self) -> SimulationState:
        async with self._lock:
            return self.engine.snapshot()

    async def get_events(self) -> list[PortEvent]:
        async with self._lock:
            return list(self.engine.events)

    async def apply_control(self, req: SimulationControlRequest) -> SimulationState:
        if req.speed is not None and req.speed not in ALLOWED_SPEEDS:
            raise HTTPException(
                status_code=422,
                detail=f"Unsupported speed {req.speed}; allowed speeds are 0.5, 1, 2, 4.",
            )

        async with self._lock:
            if req.speed is not None:
                self.engine.set_speed(float(req.speed))

            if req.action in ("start", "play", "resume"):
                self.engine.play()
            elif req.action == "pause":
                self.engine.pause()
            elif req.action == "speed":
                if req.speed is None:
                    raise HTTPException(
                        status_code=422,
                        detail="Action 'speed' requires a speed value (0.5, 1, 2, or 4).",
                    )
            elif req.action == "step":
                dt = req.step_minutes if req.step_minutes is not None else 1.0
                _state, new_events = self.engine.step(dt)
                if new_events:
                    self.repo.append_events(self.engine.session_id, new_events)

            snap = self.engine.snapshot()
            self.repo.upsert_session(
                session_id=self.engine.session_id,
                scenario_id=snap.scenario_id,
                seed=snap.seed,
                sim_time=snap.sim_time,
                mode=snap.mode,
                speed=snap.speed,
                source=snap.source,
            )

        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def reset_simulation(self, seed: int | None = None) -> SimulationState:
        async with self._lock:
            snap = self.engine.reset(seed=seed)
            self.allocator.reset_session_state()
            self._persist_full_state(reason="reset", clear_snapshots=True)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    # ------------------------------------------------------------------
    # Phase 5: Intelligent allocation & resource roster operations
    # ------------------------------------------------------------------

    async def get_allocation_overview(self) -> AllocationOverviewResponse:
        async with self._lock:
            return self.allocator.get_overview()

    async def preview_allocation(
        self, req: AllocationPreviewRequest
    ) -> AllocationPreviewResponse:
        async with self._lock:
            return self.allocator.preview(req)

    async def get_allocation_recommendations(
        self,
        resource_kind: AllocationResourceKind | None = None,
        target_id: str | None = None,
    ) -> AllocationPreviewResponse:
        req = AllocationPreviewRequest(resource_kind=resource_kind, target_id=target_id)
        async with self._lock:
            return self.allocator.preview(req)

    async def commit_allocation(
        self, req: AllocationCommitRequest
    ) -> AllocationCommitResponse:
        async with self._lock:
            result = self.allocator.commit(req)
            snap = self.engine.snapshot()
            self.repo.upsert_session(
                session_id=self.engine.session_id,
                scenario_id=snap.scenario_id,
                seed=snap.seed,
                sim_time=snap.sim_time,
                mode=snap.mode,
                speed=snap.speed,
                source=snap.source,
            )
            self.repo.replace_events(self.engine.session_id, snap.events)

        await self.ws_manager.broadcast_snapshot(snap)
        return result

    async def get_allocation_history(self, limit: int = 100) -> AllocationHistoryResponse:
        async with self._lock:
            return self.allocator.get_history(limit=limit)

    async def get_allocation_weights(self) -> WeightConfig:
        async with self._lock:
            return self.allocator.get_weights()

    async def update_allocation_weights(self, weights: WeightConfig) -> WeightConfig:
        async with self._lock:
            return self.allocator.update_weights(weights)

    async def set_truck_maintenance(
        self, truck_id: str, maintenance: bool
    ) -> SimulationState:
        async with self._lock:
            updated = self.engine.set_truck_maintenance(truck_id, maintenance)
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Tractor {truck_id} not found.")
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def release_truck_driver(self, truck_id: str) -> SimulationState:
        async with self._lock:
            updated = self.engine.release_truck_driver(truck_id)
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Tractor {truck_id} not found.")
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def set_crane_maintenance(
        self, crane_id: str, maintenance: bool
    ) -> SimulationState:
        async with self._lock:
            try:
                updated = self.engine.set_crane_maintenance(crane_id, maintenance)
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Crane {crane_id} not found.")
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap
