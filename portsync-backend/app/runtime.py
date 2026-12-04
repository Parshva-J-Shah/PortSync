"""Runtime coordinator owning the live SimPy engine, SQLite repository, and WS ticker."""

from __future__ import annotations

import asyncio
import contextlib
import time
from pathlib import Path

from fastapi import HTTPException

from app.allocation.berth_allocator import check_berth_feasibility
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
from app.intelligence.alerts import (
    AlertActionResponse,
    AlertCategory,
    AlertListResponse,
    AlertService,
    AlertSeverity,
)
from app.intelligence.analytics import AnalyticsResponse, AnalyticsService
from app.intelligence.race import (
    MultiSeedRaceRequest,
    MultiSeedRaceResponse,
    RaceCompareRequest,
    RaceCompareResponse,
    RaceComparisonService,
)
from app.intelligence.reports import ReportDataset, ReportExportService
from app.intelligence.tracking import (
    BerthRosterResponse,
    ContainerDetailResponse,
    ContainerListResponse,
    CraneRosterResponse,
    DriverJobResponse,
    DriverListResponse,
    ResourceHistoryResponse,
    TrackingAndResourceQueryService,
    TruckRosterResponse,
)
from app.recovery.models import (
    DelayRippleResponse,
    DetectDisruptionsRequest,
    DetectDisruptionsResponse,
    DisruptionDetailResponse,
    DisruptionListResponse,
    RecoveryConfigResponse,
    RecoveryExecuteRequest,
    RecoveryExecutionRecord,
    RecoveryHistoryResponse,
    RecoveryPlan,
    RecoveryPlanRequest,
    WhatIfScenarioRequest,
    WhatIfScenarioResponse,
)
from app.recovery.service import RecoveryService
from app.schemas.entities import ContainerStatus, PortEvent, Priority
from app.schemas.simulation import (
    HealthResponse,
    SimulationControlRequest,
    SimulationState,
)
from app.simulation.engine import PortSimulationEngine
from app.simulation.poses import TwinStateResponse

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
        self.recovery = RecoveryService(self.engine, self.allocator, self.repo)
        self.race = RaceComparisonService(self.engine)
        self.alerts = AlertService(self.engine, self.repo)
        self.analytics = AnalyticsService(self.engine, self.repo)
        self.reports = ReportExportService(self.engine, self.repo)
        self.tracking = TrackingAndResourceQueryService(self.engine, self.repo)
        self.ws_manager = WebSocketManager()
        self._lock = asyncio.Lock()
        self._ticker_task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._res_op_seq = 0
        self._persist_full_state(reason="startup", clear_snapshots=True)

    def _log_resource_op(
        self,
        *,
        resource_kind: str,
        resource_id: str,
        action: str,
        target_id: str | None,
        detail: str,
    ) -> None:
        self._res_op_seq += 1
        op_id = f"ROP-{self._res_op_seq:04d}"
        self.repo.append_resource_operation(
            operation_id=op_id,
            session_id=self.engine.session_id,
            resource_kind=resource_kind,
            resource_id=resource_id,
            action=action,
            target_id=target_id,
            detail=detail,
            sim_time=round(self.engine.sim_time, 4),
        )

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
        await self.ws_manager.close_all()
        if self._ticker_task is not None:
            self._ticker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._ticker_task
            self._ticker_task = None

    async def _run_ticker(self) -> None:
        last_wall = time.monotonic()
        last_session_persist = last_wall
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
                    if new_events or (now - last_session_persist >= 2.0):
                        last_session_persist = now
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
                await self.ws_manager.broadcast_tick(broadcast_state)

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

    async def get_twin_state(self) -> TwinStateResponse:
        async with self._lock:
            return TwinStateResponse(
                sim_time=round(self.engine.sim_time, 4),
                mode=self.engine.mode,
                speed=self.engine.speed,
                state_version=self.engine.state_version,
                poses=self.engine.twin_poses(),
                drivers=self.engine.bundle.drivers,
            )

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
        await self.ws_manager.broadcast_event(
            "control_event",
            {
                "action": req.action,
                "simTime": snap.sim_time,
                "mode": snap.mode,
                "speed": snap.speed,
            },
        )
        return snap

    async def reset_simulation(self, seed: int | None = None) -> SimulationState:
        async with self._lock:
            snap = self.engine.reset(seed=seed)
            self.allocator.reset_session_state()
            self.recovery.reset_session_state()
            self.alerts.reset_session_state()
            self.repo.clear_resource_operations(self.engine.session_id)
            self._res_op_seq = 0
            self._persist_full_state(reason="reset", clear_snapshots=True)
        await self.ws_manager.broadcast_snapshot(snap)
        await self.ws_manager.broadcast_event(
            "control_event",
            {"action": "reset", "simTime": snap.sim_time, "seed": snap.seed},
        )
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
        await self.ws_manager.broadcast_event(
            "allocation_event",
            result.model_dump(by_alias=True),
        )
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
            self._log_resource_op(
                resource_kind="truck",
                resource_id=truck_id,
                action="maintenance_on" if maintenance else "maintenance_off",
                target_id=None,
                detail="Entered workshop maintenance" if maintenance else "Returned to pool",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def release_truck_driver(self, truck_id: str) -> SimulationState:
        async with self._lock:
            updated = self.engine.release_truck_driver(truck_id)
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Tractor {truck_id} not found.")
            self._log_resource_op(
                resource_kind="truck",
                resource_id=truck_id,
                action="release_driver",
                target_id=None,
                detail="Released driver back to On Duty standby pool",
            )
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
            self._log_resource_op(
                resource_kind="crane",
                resource_id=crane_id,
                action="maintenance_on" if maintenance else "maintenance_off",
                target_id=updated.berth_id,
                detail="Crane entered maintenance" if maintenance else "Crane returned to service",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    # ------------------------------------------------------------------
    # Phase 6: Self-healing, disruption recovery, delay ripple & what-if
    # ------------------------------------------------------------------

    async def list_disruptions(self) -> DisruptionListResponse:
        async with self._lock:
            return self.recovery.list_disruptions()

    async def get_disruption_detail(self, disruption_id: str) -> DisruptionDetailResponse:
        async with self._lock:
            return self.recovery.get_disruption_detail(disruption_id)

    async def detect_disruptions(
        self, req: DetectDisruptionsRequest | None = None
    ) -> DetectDisruptionsResponse:
        injected = req is not None and req.inject is not None
        async with self._lock:
            result = self.recovery.detect_disruptions(req)
            snap = self.engine.snapshot()
            if injected:
                self.repo.replace_events(self.engine.session_id, snap.events)
        if injected:
            await self.ws_manager.broadcast_snapshot(snap)
            await self.ws_manager.broadcast_event(
                "disruption_event",
                result.model_dump(by_alias=True),
            )
        return result

    async def plan_recovery(self, req: RecoveryPlanRequest) -> RecoveryPlan:
        injected = req.inject is not None
        async with self._lock:
            plan = self.recovery.plan_recovery(req)
            snap = self.engine.snapshot()
            if injected:
                self.repo.replace_events(self.engine.session_id, snap.events)
        if injected:
            await self.ws_manager.broadcast_snapshot(snap)
        return plan

    async def execute_recovery(
        self, req: RecoveryExecuteRequest
    ) -> RecoveryExecutionRecord:
        async with self._lock:
            record = self.recovery.execute_recovery(req)
            snap = self.engine.snapshot()
            if record.executed:
                self.alerts.record_recovery_alert(
                    disruption_id=record.disruption_id,
                    plan_id=record.plan_id,
                    summary=record.explanation,
                    entity_id=None,
                )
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
        if record.executed:
            await self.ws_manager.broadcast_snapshot(snap)
            await self.ws_manager.broadcast_event(
                "recovery_event",
                record.model_dump(by_alias=True),
            )
        return record

    async def get_recovery_history(self, limit: int = 100) -> RecoveryHistoryResponse:
        async with self._lock:
            return self.recovery.get_history(limit=limit)

    async def get_delay_ripple(
        self, disruption_id: str | None = None
    ) -> DelayRippleResponse:
        async with self._lock:
            return self.recovery.get_delay_ripple(disruption_id=disruption_id)

    async def run_what_if(self, req: WhatIfScenarioRequest) -> WhatIfScenarioResponse:
        async with self._lock:
            return self.recovery.run_what_if(req)

    async def get_recovery_config(self) -> RecoveryConfigResponse:
        async with self._lock:
            return self.recovery.get_config()

    async def set_recovery_automatic_mode(self, enabled: bool) -> RecoveryConfigResponse:
        async with self._lock:
            return self.recovery.set_automatic_mode(enabled)

    # ------------------------------------------------------------------
    # Stage 7: Operational intelligence, race view, alerts, analytics, CSV, tracking & ops
    # ------------------------------------------------------------------

    async def compare_race(self, req: RaceCompareRequest) -> RaceCompareResponse:
        async with self._lock:
            weights = self.allocator.get_weights()
            return self.race.compare(req, default_weights=weights)

    async def compare_race_multi_seed(
        self, req: MultiSeedRaceRequest
    ) -> MultiSeedRaceResponse:
        async with self._lock:
            weights = self.allocator.get_weights()
            return self.race.compare_multi_seed(req, default_weights=weights)

    async def list_alerts(
        self,
        *,
        severity: AlertSeverity | None = None,
        category: AlertCategory | None = None,
        acknowledged: bool | None = None,
        resolved: bool | None = None,
        active_only: bool = False,
        limit: int = 50,
        offset: int = 0,
    ) -> AlertListResponse:
        async with self._lock:
            disruptions = self.recovery.list_disruptions().disruptions
            return self.alerts.sync_and_list(
                active_disruptions=disruptions,
                severity=severity,
                category=category,
                acknowledged=acknowledged,
                resolved=resolved,
                active_only=active_only,
                limit=limit,
                offset=offset,
            )

    async def acknowledge_alert(
        self, alert_id: str, acknowledged_by: str = "operator"
    ) -> AlertActionResponse:
        async with self._lock:
            self.alerts.sync_and_list(
                active_disruptions=self.recovery.list_disruptions().disruptions
            )
            return self.alerts.acknowledge(alert_id, acknowledged_by=acknowledged_by)

    async def resolve_alert(self, alert_id: str) -> AlertActionResponse:
        async with self._lock:
            self.alerts.sync_and_list(
                active_disruptions=self.recovery.list_disruptions().disruptions
            )
            return self.alerts.resolve(alert_id)

    async def get_analytics(
        self,
        *,
        limit_samples: int = 120,
        include_series: bool = True,
    ) -> AnalyticsResponse:
        async with self._lock:
            return self.analytics.get_analytics(
                limit_samples=limit_samples,
                include_series=include_series,
            )

    async def export_report_csv(self, dataset: ReportDataset) -> str:
        async with self._lock:
            return self.reports.export_csv(dataset)

    async def list_containers(
        self,
        *,
        q: str | None = None,
        ship_id: str | None = None,
        warehouse_id: str | None = None,
        status: ContainerStatus | None = None,
        priority: Priority | None = None,
        delayed: bool | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> ContainerListResponse:
        async with self._lock:
            return self.tracking.list_containers(
                q=q,
                ship_id=ship_id,
                warehouse_id=warehouse_id,
                status=status,
                priority=priority,
                delayed=delayed,
                limit=limit,
                offset=offset,
            )

    async def get_container_detail(self, identifier: str) -> ContainerDetailResponse:
        async with self._lock:
            return self.tracking.get_container_detail(identifier)

    async def list_drivers(self) -> DriverListResponse:
        async with self._lock:
            return self.tracking.list_drivers()

    async def list_trucks(self) -> TruckRosterResponse:
        async with self._lock:
            return self.tracking.list_trucks()

    async def list_cranes(self) -> CraneRosterResponse:
        async with self._lock:
            return self.tracking.list_cranes()

    async def list_berths(self) -> BerthRosterResponse:
        async with self._lock:
            return self.tracking.list_berths()

    async def list_resource_history(
        self,
        *,
        resource_kind: str | None = None,
        resource_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> ResourceHistoryResponse:
        async with self._lock:
            return self.tracking.list_resource_history(
                resource_kind=resource_kind,
                resource_id=resource_id,
                limit=limit,
                offset=offset,
            )

    async def assign_driver(self, driver_id: str, truck_id: str) -> DriverJobResponse:
        async with self._lock:
            driver = next((d for d in self.engine.bundle.drivers if d.id == driver_id), None)
            if driver is None:
                raise HTTPException(status_code=404, detail=f"Driver {driver_id} not found.")
            if driver.status != "On Duty":
                raise HTTPException(
                    status_code=409,
                    detail=f"Driver {driver_id} has status '{driver.status}' and is not On Duty.",
                )
            truck = next((t for t in self.engine.bundle.trucks if t.id == truck_id), None)
            if truck is None:
                raise HTTPException(status_code=404, detail=f"Tractor {truck_id} not found.")
            if truck.maintenance:
                raise HTTPException(
                    status_code=409,
                    detail=f"Tractor {truck_id} is in workshop maintenance.",
                )
            self.engine.assign_driver_truck(driver_id, truck_id)
            self.engine.manual_assignments.add(("driver", truck_id))
            self._log_resource_op(
                resource_kind="driver",
                resource_id=driver_id,
                action="assign",
                target_id=truck_id,
                detail=f"Paired On Duty driver {driver_id} to tractor {truck_id}",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
            details = self.engine.driver_job_details(driver_id)
            assert details is not None
        await self.ws_manager.broadcast_snapshot(snap)
        return DriverJobResponse(
            sim_time=snap.sim_time,
            driver=details["driver"],  # type: ignore[arg-type]
            truck=details["truck"],  # type: ignore[arg-type]
            job=details["job"],  # type: ignore[arg-type]
            workflow_state=str(details["workflowState"]),
        )

    async def get_driver_job(self, driver_id: str) -> DriverJobResponse:
        async with self._lock:
            details = self.engine.driver_job_details(driver_id)
            if details is None:
                raise HTTPException(status_code=404, detail=f"Driver {driver_id} not found.")
            return DriverJobResponse(
                sim_time=round(self.engine.sim_time, 4),
                driver=details["driver"],  # type: ignore[arg-type]
                truck=details["truck"],  # type: ignore[arg-type]
                job=details["job"],  # type: ignore[arg-type]
                workflow_state=str(details["workflowState"]),
            )

    async def accept_driver_job(self, driver_id: str) -> DriverJobResponse:
        async with self._lock:
            try:
                details = self.engine.accept_driver_job(driver_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            truck = details["truck"]
            self._log_resource_op(
                resource_kind="driver",
                resource_id=driver_id,
                action="accept_job",
                target_id=truck.id if truck is not None else None,  # type: ignore[union-attr]
                detail="Driver accepted current vehicle dispatch job",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return DriverJobResponse(
            sim_time=snap.sim_time,
            driver=details["driver"],  # type: ignore[arg-type]
            truck=details["truck"],  # type: ignore[arg-type]
            job=details["job"],  # type: ignore[arg-type]
            workflow_state=str(details["workflowState"]),
        )

    async def arrive_driver_job(self, driver_id: str) -> DriverJobResponse:
        async with self._lock:
            try:
                details = self.engine.arrive_driver_job(driver_id)
            except KeyError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            truck = details["truck"]
            self._log_resource_op(
                resource_kind="driver",
                resource_id=driver_id,
                action="arrive_job",
                target_id=truck.id if truck is not None else None,  # type: ignore[union-attr]
                detail="Driver confirmed arrival at target location",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return DriverJobResponse(
            sim_time=snap.sim_time,
            driver=details["driver"],  # type: ignore[arg-type]
            truck=details["truck"],  # type: ignore[arg-type]
            job=details["job"],  # type: ignore[arg-type]
            workflow_state=str(details["workflowState"]),
        )

    async def assign_ship_berth(self, ship_id: str, berth_id: str) -> SimulationState:
        async with self._lock:
            ship = next((s for s in self.engine.bundle.ships if s.id == ship_id), None)
            if ship is None:
                raise HTTPException(status_code=404, detail=f"Vessel {ship_id} not found.")
            berth = next((b for b in self.engine.bundle.berths if b.id == berth_id), None)
            if berth is None:
                raise HTTPException(status_code=404, detail=f"Berth {berth_id} not found.")
            feasible, reasons, _wait = check_berth_feasibility(
                ship, berth, self.engine.bundle.ships, self.engine.sim_time
            )
            if not feasible:
                raise HTTPException(status_code=409, detail="; ".join(reasons))
            self.engine.assign_ship_berth(ship_id, berth_id)
            self.engine.manual_assignments.add(("berth", ship_id))
            self._log_resource_op(
                resource_kind="berth",
                resource_id=berth_id,
                action="assign_ship",
                target_id=ship_id,
                detail=f"Assigned vessel {ship_id} to {berth_id}",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def hold_ship(self, ship_id: str, duration_min: float = 15.0) -> SimulationState:
        async with self._lock:
            try:
                updated = self.engine.hold_ship(ship_id, duration_min=duration_min)
            except ValueError as exc:
                raise HTTPException(status_code=409, detail=str(exc)) from exc
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Vessel {ship_id} not found.")
            self._log_resource_op(
                resource_kind="ship",
                resource_id=ship_id,
                action="hold",
                target_id=updated.berth_id,
                detail=f"Operational hold placed for {duration_min:.1f} min",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap

    async def release_ship(self, ship_id: str) -> SimulationState:
        async with self._lock:
            updated = self.engine.release_ship(ship_id)
            if updated is None:
                raise HTTPException(status_code=404, detail=f"Vessel {ship_id} not found.")
            self._log_resource_op(
                resource_kind="ship",
                resource_id=ship_id,
                action="release",
                target_id=updated.berth_id,
                detail=f"Hold cleared; vessel status is {updated.status}",
            )
            snap = self.engine.snapshot()
            self.repo.replace_events(self.engine.session_id, snap.events)
        await self.ws_manager.broadcast_snapshot(snap)
        return snap
