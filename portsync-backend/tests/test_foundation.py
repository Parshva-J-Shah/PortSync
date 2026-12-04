"""Tests for Stage 2 Backend Foundation."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.simulation.engine import PortSimulationEngine


def test_health_and_docs(client: TestClient) -> None:
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database"] == "ok"
    assert body["source"] == "SIMULATED"
    assert body["seed"] == 20260214
    assert body["scenarioId"] == "goes-demo-01"
    assert body["simTime"] == 0.0
    assert body["mode"] == "running"

    root_health = client.get("/health")
    assert root_health.status_code == 200
    assert root_health.json()["source"] == "SIMULATED"

    docs = client.get("/docs")
    assert docs.status_code == 200
    assert "Swagger UI" in docs.text

    openapi = client.get("/openapi.json")
    assert openapi.status_code == 200
    assert "/api/v1/simulation/state" in openapi.json()["paths"]


def test_cors_for_vite_frontend(client: TestClient) -> None:
    resp = client.options(
        "/api/v1/health",
        headers={
            "Origin": "http://127.0.0.1:5173",
            "Access-Control-Request-Method": "GET",
        },
    )
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "http://127.0.0.1:5173"


def test_initial_state_schema_and_mulberry32_parity(client: TestClient) -> None:
    resp = client.get("/api/v1/simulation/state")
    assert resp.status_code == 200
    data = resp.json()

    assert data["source"] == "SIMULATED"
    assert data["simTime"] == 0.0
    assert data["mode"] == "running"
    assert data["speed"] == 1.0
    assert data["seed"] == 20260214
    assert data["scenarioId"] == "goes-demo-01"

    assert len(data["ships"]) == 8
    assert len(data["berths"]) == 4
    assert len(data["cranes"]) == 8
    assert len(data["trucks"]) == 12
    assert len(data["drivers"]) == 12
    assert len(data["containers"]) == 48
    assert len(data["warehouses"]) == 3
    assert len(data["train"]["cars"]) == 10
    assert len(data["events"]) == 5

    # Verify exact camelCase acronym keys matching src/types/index.ts
    first_ship = data["ships"][0]
    assert first_ship["id"] == "SH-1042"
    assert "cargoTEU" in first_ship
    assert "loaMaxDraftM" in first_ship
    assert first_ship["status"] == "Berthed"
    assert "holdAt" not in first_ship
    assert "resumeAt" not in first_ship

    malacca = next(s for s in data["ships"] if s["id"] == "SH-1046")
    assert malacca["holdAt"] == 196
    assert malacca["resumeAt"] == 232

    first_berth = data["berths"][0]
    assert {"lengthM", "depthM", "maxDraftM", "craneIds", "vesselId", "note"}.issubset(
        first_berth.keys()
    )
    assert data["berths"][1]["vesselId"] is None  # Nullable fields preserve null

    first_wh = data["warehouses"][0]
    assert {"capacityTEU", "baseOccupancyTEU", "occupancyTEU", "congestionThreshold"}.issubset(
        first_wh.keys()
    )

    # Exact JS mulberry32(20260214) parity for first 3 tracked containers
    c0, c1, c2 = data["containers"][0], data["containers"][1], data["containers"][2]
    assert c0["id"] == "HLXU 779473-5"
    assert c0["booking"] == "BK-67240"
    assert c0["bl"] == "BL-674340"
    assert c0["iso"] == "42G1"
    assert c0["yardBay"] == "YA-01"
    assert c0["weightT"] == 26.2
    assert abs(c0["timeline"]["loadAt"] - 15.116000055801123) < 1e-9

    assert c1["id"] == "TCNU 451041-5"
    assert c1["booking"] == "BK-73335"
    assert c1["bl"] == "BL-781468"
    assert c1["iso"] == "45G1"
    assert c1["yardBay"] == "R-05"
    assert c1["weightT"] == 24.9
    assert abs(c1["timeline"]["loadAt"] - 30.5988682215102) < 1e-9

    assert c2["id"] == "TCNU 891522-9"
    assert c2["booking"] == "BK-75260"
    assert c2["bl"] == "BL-373739"
    assert c2["iso"] == "42G1"
    assert c2["yardBay"] == "R-05"
    assert c2["weightT"] == 15.3
    assert abs(c2["timeline"]["loadAt"] - 65.43712382437661) < 1e-9


def test_deterministic_control_step_and_reset(client: TestClient) -> None:
    initial = client.get("/api/v1/simulation/state").json()

    # Pause, then step deterministically to t = 22.0 min (06:22)
    pause_resp = client.post("/api/v1/simulation/control", json={"action": "pause"})
    assert pause_resp.status_code == 200
    assert pause_resp.json()["mode"] == "paused"

    step_resp = client.post(
        "/api/v1/simulation/control",
        json={"action": "step", "stepMinutes": 22.0},
    )
    assert step_resp.status_code == 200
    stepped = step_resp.json()
    assert stepped["simTime"] == 22.0
    assert stepped["source"] == "SIMULATED"

    ships_by_id = {s["id"]: s for s in stepped["ships"]}
    assert ships_by_id["SH-1042"]["status"] == "Loading"
    assert ships_by_id["SH-1043"]["status"] == "Loading"
    assert ships_by_id["SH-1044"]["status"] == "Approaching"

    cranes_by_id = {c["id"]: c for c in stepped["cranes"]}
    assert cranes_by_id["C-01"]["status"] == "Working"
    assert cranes_by_id["C-01"]["assignedShipId"] == "SH-1042"
    assert cranes_by_id["C-05"]["status"] == "Working"
    assert cranes_by_id["C-05"]["assignedShipId"] == "SH-1043"
    assert cranes_by_id["C-06"]["status"] == "Maintenance"
    assert cranes_by_id["C-08"]["status"] == "Failed"

    # Supported speeds 0.5, 1, 2, 4 and error envelope on unsupported speed
    for spd in (0.5, 2, 4, 1):
        r = client.post("/api/v1/simulation/control", json={"action": "speed", "speed": spd})
        assert r.status_code == 200
        assert r.json()["speed"] == spd

    bad = client.post("/api/v1/simulation/control", json={"action": "speed", "speed": 3})
    assert bad.status_code == 422
    assert "error" in bad.json()
    assert bad.json()["error"]["code"] == "HTTP_422"

    # Reset restores exact initial snapshot
    reset_resp = client.post("/api/v1/simulation/reset")
    assert reset_resp.status_code == 200
    assert reset_resp.json() == initial


def test_deterministic_engine_replay_and_sqlite_persistence(tmp_path: Path) -> None:
    e1 = PortSimulationEngine(seed=20260214)
    e2 = PortSimulationEngine(seed=20260214)
    for _ in range(10):
        s1, _ = e1.step(5.5)
        s2, _ = e2.step(5.5)
        assert s1.model_dump(by_alias=True) == s2.model_dump(by_alias=True)

    db_file = tmp_path / "persist.db"
    cfg = Settings(database_path=db_file)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=False)
    with TestClient(app) as client:
        client.post("/api/v1/simulation/control", json={"action": "pause"})
        client.post("/api/v1/simulation/control", json={"action": "step", "stepMinutes": 10})
        events_resp = client.get("/api/v1/simulation/events")
        assert events_resp.status_code == 200
        assert events_resp.json()["source"] == "SIMULATED"
        assert len(events_resp.json()["events"]) >= 5

        resources_resp = client.get("/api/v1/resources")
        assert resources_resp.status_code == 200
        assert resources_resp.json()["source"] == "SIMULATED"
        assert len(resources_resp.json()["ships"]) == 8

        runtime = app.state.runtime
        session = runtime.repo.get_session("default")
        assert session is not None
        assert session["sim_time"] == 10.0
        assert session["mode"] == "paused"
        assert len(runtime.repo.list_events("default")) >= 5
