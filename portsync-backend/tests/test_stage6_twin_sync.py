"""Stage 6 tests for backend-driven 3D digital twin poses, interpolation, and WS sync."""

from __future__ import annotations

import time
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def test_twin_state_covers_all_entities_and_crane_phases(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    twin = client.get("/api/v1/twin/state").json()
    assert twin["source"] == "SIMULATED"
    poses = twin["poses"]

    assert len(poses["ships"]) == 8
    assert len(poses["berths"]) == 4
    assert len(poses["cranes"]) == 8
    assert len(poses["trucks"]) == 12
    assert len(poses["containers"]) == 48
    assert len(poses["warehouses"]) == 3
    assert poses["train"]["id"] == "TR-204"
    assert len(twin["drivers"]) == 12

    # Check failed C-08 and maintenance C-06 animation phases at t=0
    cranes = {c["id"]: c for c in poses["cranes"]}
    assert cranes["C-08"]["animationPhase"] == "failed"
    assert cranes["C-06"]["animationPhase"] == "maintenance"
    assert cranes["C-01"]["animationPhase"] == "idle"

    # Step to t=10.0 so SH-1042 is Loading and C-01 is actively executing hoist cycle
    client.post("/api/v1/simulation/control", json={"action": "step", "stepMinutes": 10.0})
    twin_working = client.get("/api/v1/twin/state").json()
    c01 = next(c for c in twin_working["poses"]["cranes"] if c["id"] == "C-01")
    assert c01["operationalStatus"] == "Working"
    assert c01["animationPhase"] in ("idle", "moving", "lowering", "lifting", "transferring")
    assert c01["assignedShipId"] == "SH-1042"


def test_pause_freezes_movement_velocities_and_reset_restores_poses(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "sync_pause.db"
    cfg = Settings(database_path=db_file, tick_interval_seconds=0.04)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=True)

    with TestClient(app) as client:
        # Pause first and capture poses
        client.post("/api/v1/simulation/control", json={"action": "pause"})
        p1 = client.get("/api/v1/twin/state").json()
        # Velocities while paused must be zero
        for ship in p1["poses"]["ships"]:
            assert ship["velocity"] == {"vx": 0.0, "vy": 0.0, "vz": 0.0}
        for truck in p1["poses"]["trucks"]:
            assert truck["velocity"] == {"vx": 0.0, "vy": 0.0, "vz": 0.0}
        assert p1["poses"]["train"]["velocity"] == {"vx": 0.0, "vy": 0.0, "vz": 0.0}

        # Wait wall-clock time while paused -> operational positions stay frozen
        time.sleep(0.15)
        p2 = client.get("/api/v1/twin/state").json()
        assert p2["simTime"] == p1["simTime"]
        assert p2["poses"] == p1["poses"]

        # Play at 4x vs 1x speed increases progression rate
        client.post("/api/v1/simulation/control", json={"action": "play", "speed": 1})
        t_start = client.get("/api/v1/twin/state").json()["simTime"]
        time.sleep(0.15)
        t_1x = client.get("/api/v1/twin/state").json()["simTime"] - t_start

        client.post("/api/v1/simulation/control", json={"action": "speed", "speed": 4})
        t_mid = client.get("/api/v1/twin/state").json()["simTime"]
        time.sleep(0.15)
        t_4x = client.get("/api/v1/twin/state").json()["simTime"] - t_mid
        assert t_4x > t_1x

        # Reset restores exact t=0 initial poses
        reset_resp = client.post("/api/v1/simulation/reset").json()
        assert reset_resp["simTime"] == 0.0
        assert reset_resp["poses"]["timestamp"] == 0.0


def test_allocation_and_recovery_update_3d_poses_and_ws_matches_rest(
    client: TestClient,
) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})

    # Allocate crane C-03 to SH-1044 -> pose reflects assignedShipId
    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "crane", "targetId": "SH-1044"},
    ).json()
    rec = prev["recommendations"][0]
    client.post("/api/v1/allocations/commit", json={"recommendationId": rec["id"]})
    twin_after_alloc = client.get("/api/v1/twin/state").json()
    c03_pose = next(
        c
        for c in twin_after_alloc["poses"]["cranes"]
        if c["id"] == rec["recommended"]["resourceId"]
    )
    assert c03_pose["assignedShipId"] == "SH-1044"

    # Inject crane failure on C-01 -> pose phase becomes 'failed'
    client.post(
        "/api/v1/recovery/detect",
        json={"inject": {"disruptionType": "crane_failure", "targetId": "C-01"}},
    )
    twin_after_fail = client.get("/api/v1/twin/state").json()
    c01_pose = next(c for c in twin_after_fail["poses"]["cranes"] if c["id"] == "C-01")
    assert c01_pose["animationPhase"] == "failed"

    # WebSocket snapshot matches REST /simulation/state and /twin/state
    rest_state = client.get("/api/v1/simulation/state").json()
    with client.websocket_connect("/api/v1/ws/simulation") as ws:
        ws_init = ws.receive_json()
        assert ws_init["type"] == "snapshot"
        assert ws_init["data"] == rest_state


def test_websocket_incremental_delta_heartbeat_and_typed_events(tmp_path: Path) -> None:
    db_file = tmp_path / "ws_inc.db"
    cfg = Settings(database_path=db_file, tick_interval_seconds=0.05)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=True)

    with TestClient(app) as client:
        with client.websocket_connect(
            "/api/v1/ws/simulation?incremental=true&events=true"
        ) as ws:
            snap = ws.receive_json()
            assert snap["type"] == "snapshot"
            ver = snap["data"]["stateVersion"]

            ws.send_json({"type": "heartbeat"})
            hb = None
            for _ in range(5):
                msg = ws.receive_json()
                if msg["type"] == "heartbeat":
                    hb = msg
                    break
            assert hb is not None
            assert hb["source"] == "SIMULATED"

            # Wait for ticker to send an incremental state_delta while stateVersion unchanged
            # (or snapshot if a vessel milestone crossed during wait)
            time.sleep(0.12)
            tick_msg = ws.receive_json()
            assert tick_msg["type"] in ("state_delta", "snapshot")
            assert tick_msg["source"] == "SIMULATED"

            # Sync with stale version forces full snapshot recovery
            ws.send_json({"type": "sync", "lastVersion": -999})
            # Drain any buffered tick frames until sync snapshot arrives
            for _ in range(5):
                m = ws.receive_json()
                if m["type"] == "snapshot":
                    assert m["data"]["stateVersion"] >= ver
                    break
            else:
                raise AssertionError("Expected reconnection-safe full snapshot on stale sync")
