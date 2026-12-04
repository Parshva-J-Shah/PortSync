"""WebSocket endpoint tests for Stage 2."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def test_websocket_snapshot_ping_and_control(client: TestClient) -> None:
    with client.websocket_connect("/api/v1/ws/simulation") as ws:
        initial = ws.receive_json()
        assert initial["type"] == "snapshot"
        assert initial["source"] == "SIMULATED"
        assert initial["data"]["simTime"] == 0.0
        assert len(initial["data"]["ships"]) == 8

        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"
        assert pong["source"] == "SIMULATED"

        ws.send_json({"type": "control", "payload": {"action": "pause"}})
        paused = ws.receive_json()
        assert paused["type"] == "snapshot"
        assert paused["data"]["mode"] == "paused"

        ws.send_json({"type": "control", "payload": {"action": "step", "stepMinutes": 4.0}})
        stepped = ws.receive_json()
        assert stepped["type"] == "snapshot"
        assert stepped["data"]["simTime"] == 4.0


def test_websocket_background_ticker_streams_updates(tmp_path: Path) -> None:
    db_file = tmp_path / "ws_live.db"
    cfg = Settings(database_path=db_file, tick_interval_seconds=0.05)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=True)
    with TestClient(app) as client:
        with client.websocket_connect("/api/v1/ws/simulation") as ws:
            first = ws.receive_json()
            assert first["type"] == "snapshot"
            t0 = first["data"]["simTime"]

            time.sleep(0.15)
            second = ws.receive_json()
            assert second["type"] == "snapshot"
            assert second["source"] == "SIMULATED"
            assert second["data"]["simTime"] > t0


def test_websocket_malformed_json_does_not_drop_connection(client: TestClient) -> None:
    with client.websocket_connect("/api/v1/ws/simulation") as ws:
        _ = ws.receive_json()
        ws.send_text("{bad json")
        err1 = ws.receive_json()
        assert err1["type"] == "error"
        assert err1["error"]["code"] == "INVALID_JSON"

        ws.send_text("[1, 2, 3]")
        err2 = ws.receive_json()
        assert err2["type"] == "error"
        assert err2["error"]["code"] == "INVALID_MESSAGE"

        ws.send_json({"type": "ping"})
        pong = ws.receive_json()
        assert pong["type"] == "pong"
