"""WebSocket connection manager, incremental delta sync, typed events, and heartbeat."""

from __future__ import annotations

import asyncio
import contextlib
import json
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.schemas.simulation import SimulationControlRequest, SimulationState

router = APIRouter()


@dataclass
class ClientPrefs:
    incremental: bool = False
    include_events: bool = False
    last_version: int = -1


class WebSocketManager:
    """Manages active WebSocket clients with snapshot, delta, and typed event delivery."""

    def __init__(self) -> None:
        self._connections: dict[WebSocket, ClientPrefs] = {}
        self._lock = asyncio.Lock()

    async def connect(
        self,
        websocket: WebSocket,
        *,
        incremental: bool = False,
        include_events: bool = False,
    ) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections[websocket] = ClientPrefs(
                incremental=incremental,
                include_events=include_events,
                last_version=-1,
            )

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections.pop(websocket, None)

    async def close_all(self, code: int = 1001) -> None:
        """Close all open WebSocket connections cleanly on server shutdown/reload."""
        async with self._lock:
            sockets = list(self._connections.keys())
            self._connections.clear()
        for ws in sockets:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(ws.close(code=code), timeout=0.5)

    async def update_prefs(
        self,
        websocket: WebSocket,
        *,
        incremental: bool | None = None,
        include_events: bool | None = None,
        last_version: int | None = None,
    ) -> None:
        async with self._lock:
            prefs = self._connections.get(websocket)
            if prefs is None:
                return
            if incremental is not None:
                prefs.incremental = incremental
            if include_events is not None:
                prefs.include_events = include_events
            if last_version is not None:
                prefs.last_version = last_version

    @property
    def client_count(self) -> int:
        return len(self._connections)

    async def broadcast_snapshot(self, state: SimulationState) -> None:
        full_payload = {
            "type": "snapshot",
            "source": state.source,
            "data": state.model_dump(by_alias=True),
        }
        await self._send_to_matching(
            lambda _prefs: full_payload,
            update_version=state.state_version,
        )

    async def broadcast_tick(self, state: SimulationState) -> None:
        """Send incremental state_delta to subscribed clients when version is unchanged."""
        cached_full: dict[str, Any] | None = None
        delta_payload = {
            "type": "state_delta",
            "source": state.source,
            "simTime": state.sim_time,
            "mode": state.mode,
            "speed": state.speed,
            "stateVersion": state.state_version,
            "poses": state.poses.model_dump(by_alias=True) if state.poses else None,
        }

        def choose(prefs: ClientPrefs) -> dict[str, Any]:
            nonlocal cached_full
            if prefs.incremental and prefs.last_version == state.state_version:
                return delta_payload
            if cached_full is None:
                cached_full = {
                    "type": "snapshot",
                    "source": state.source,
                    "data": state.model_dump(by_alias=True),
                }
            return cached_full

        await self._send_to_matching(choose, update_version=state.state_version)

    async def broadcast_event(
        self,
        event_type: str,
        data: dict[str, Any],
    ) -> None:
        """Send typed domain events to subscribed WebSocket clients."""
        payload = {
            "type": event_type,
            "source": "SIMULATED",
            "data": data,
        }
        async with self._lock:
            targets = [
                ws for ws, prefs in self._connections.items() if prefs.include_events
            ]
        await self._deliver_many(targets, payload)

    async def _send_to_matching(
        self,
        payload_fn,
        *,
        update_version: int | None = None,
    ) -> None:
        async with self._lock:
            items = list(self._connections.items())
        if not items:
            return
        stale: list[WebSocket] = []
        for ws, prefs in items:
            try:
                await asyncio.wait_for(ws.send_json(payload_fn(prefs)), timeout=1.5)
                if update_version is not None:
                    prefs.last_version = update_version
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.pop(ws, None)

    async def _deliver_many(self, targets: list[WebSocket], payload: dict[str, Any]) -> None:
        if not targets:
            return
        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await asyncio.wait_for(ws.send_json(payload), timeout=1.5)
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.pop(ws, None)


@router.websocket("/ws/simulation")
async def simulation_websocket(
    websocket: WebSocket,
    incremental: bool = False,
    events: bool = False,
) -> None:
    runtime = websocket.app.state.runtime
    await runtime.ws_manager.connect(
        websocket,
        incremental=incremental,
        include_events=events,
    )
    try:
        snapshot = await runtime.get_state()
        await websocket.send_json(
            {
                "type": "snapshot",
                "source": snapshot.source,
                "data": snapshot.model_dump(by_alias=True),
            }
        )
        await runtime.ws_manager.update_prefs(websocket, last_version=snapshot.state_version)

        while True:
            raw_text = await websocket.receive_text()
            try:
                message = json.loads(raw_text)
            except json.JSONDecodeError:
                await websocket.send_json(
                    {
                        "type": "error",
                        "source": "SIMULATED",
                        "error": {"code": "INVALID_JSON", "message": "Malformed JSON frame."},
                    }
                )
                continue
            if not isinstance(message, dict):
                await websocket.send_json(
                    {
                        "type": "error",
                        "source": "SIMULATED",
                        "error": {
                            "code": "INVALID_MESSAGE",
                            "message": "Expected a JSON object frame.",
                        },
                    }
                )
                continue

            msg_type = message.get("type")
            if msg_type == "ping":
                st = await runtime.get_state()
                await websocket.send_json(
                    {
                        "type": "pong",
                        "source": "SIMULATED",
                        "simTime": st.sim_time,
                        "stateVersion": st.state_version,
                    }
                )
            elif msg_type == "heartbeat":
                st = await runtime.get_state()
                await websocket.send_json(
                    {
                        "type": "heartbeat",
                        "source": "SIMULATED",
                        "simTime": st.sim_time,
                        "mode": st.mode,
                        "stateVersion": st.state_version,
                    }
                )
            elif msg_type == "subscribe":
                next_inc = message.get("incremental")
                next_ev = message.get("includeEvents", message.get("events"))
                await runtime.ws_manager.update_prefs(
                    websocket,
                    incremental=next_inc,
                    include_events=next_ev,
                )
                await websocket.send_json(
                    {
                        "type": "subscribed",
                        "source": "SIMULATED",
                        "incremental": bool(incremental if next_inc is None else next_inc),
                        "includeEvents": bool(events if next_ev is None else next_ev),
                    }
                )
            elif msg_type in ("get_state", "sync"):
                snapshot = await runtime.get_state()
                last_ver = message.get("lastVersion", -1)
                if msg_type == "sync" and last_ver == snapshot.state_version:
                    await websocket.send_json(
                        {
                            "type": "state_delta",
                            "source": snapshot.source,
                            "simTime": snapshot.sim_time,
                            "mode": snapshot.mode,
                            "speed": snapshot.speed,
                            "stateVersion": snapshot.state_version,
                            "poses": (
                                snapshot.poses.model_dump(by_alias=True)
                                if snapshot.poses
                                else None
                            ),
                        }
                    )
                else:
                    await websocket.send_json(
                        {
                            "type": "snapshot",
                            "source": snapshot.source,
                            "data": snapshot.model_dump(by_alias=True),
                        }
                    )
                await runtime.ws_manager.update_prefs(
                    websocket, last_version=snapshot.state_version
                )
            elif msg_type == "control":
                try:
                    req = SimulationControlRequest.model_validate(message.get("payload", {}))
                    await runtime.apply_control(req)
                except Exception as exc:
                    await websocket.send_json(
                        {
                            "type": "error",
                            "source": "SIMULATED",
                            "error": {"code": "INVALID_CONTROL", "message": str(exc)},
                        }
                    )
            else:
                await websocket.send_json(
                    {
                        "type": "error",
                        "source": "SIMULATED",
                        "error": {
                            "code": "UNSUPPORTED_MESSAGE",
                            "message": f"Unsupported message type: {msg_type}",
                        },
                    }
                )
    except WebSocketDisconnect:
        pass
    finally:
        with contextlib.suppress(Exception):
            await runtime.ws_manager.disconnect(websocket)
