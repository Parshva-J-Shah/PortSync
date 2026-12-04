"""WebSocket connection manager and live simulation stream."""

from __future__ import annotations

import asyncio
import contextlib
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.schemas.simulation import SimulationControlRequest, SimulationState

router = APIRouter()


class WebSocketManager:
    """Manages active WebSocket clients and broadcasts simulation snapshots."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections.add(websocket)

    async def disconnect(self, websocket: WebSocket) -> None:
        async with self._lock:
            self._connections.discard(websocket)

    @property
    def client_count(self) -> int:
        return len(self._connections)

    async def broadcast_snapshot(self, state: SimulationState) -> None:
        payload = {
            "type": "snapshot",
            "source": state.source,
            "data": state.model_dump(by_alias=True),
        }
        await self.broadcast_json(payload)

    async def broadcast_json(self, payload: dict[str, Any]) -> None:
        async with self._lock:
            targets = list(self._connections)
        if not targets:
            return
        stale: list[WebSocket] = []
        for ws in targets:
            try:
                await ws.send_json(payload)
            except Exception:
                stale.append(ws)
        if stale:
            async with self._lock:
                for ws in stale:
                    self._connections.discard(ws)


@router.websocket("/ws/simulation")
async def simulation_websocket(websocket: WebSocket) -> None:
    runtime = websocket.app.state.runtime
    await runtime.ws_manager.connect(websocket)
    try:
        snapshot = await runtime.get_state()
        await websocket.send_json(
            {
                "type": "snapshot",
                "source": snapshot.source,
                "data": snapshot.model_dump(by_alias=True),
            }
        )
        while True:
            message = await websocket.receive_json()
            msg_type = message.get("type")
            if msg_type == "ping":
                await websocket.send_json(
                    {
                        "type": "pong",
                        "source": "SIMULATED",
                        "simTime": (await runtime.get_state()).sim_time,
                    }
                )
            elif msg_type == "get_state":
                snapshot = await runtime.get_state()
                await websocket.send_json(
                    {
                        "type": "snapshot",
                        "source": snapshot.source,
                        "data": snapshot.model_dump(by_alias=True),
                    }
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
