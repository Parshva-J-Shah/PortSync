"""Stage 8 API audit tests: OpenAPI completeness, camelCase, SIMULATED labels, errors, paging."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path, name: str = "stage8.db") -> TestClient:
    app = create_app(Settings(database_path=tmp_path / name, default_speed=1.0))
    return TestClient(app)


def test_openapi_routes_tags_and_simulated_attribution(tmp_path: Path) -> None:
    with _make_client(tmp_path, "audit.db") as client:
        spec = client.get("/openapi.json")
        assert spec.status_code == 200
        schema = spec.json()
        paths = schema["paths"]

        expected_paths = {
            "/health",
            "/api/v1/health",
            "/api/v1/simulation/state",
            "/api/v1/simulation/control",
            "/api/v1/simulation/reset",
            "/api/v1/simulation/events",
            "/api/v1/twin/state",
            "/api/v1/resources",
            "/api/v1/resources/drivers",
            "/api/v1/resources/drivers/{driver_id}/assign",
            "/api/v1/resources/drivers/{driver_id}/job",
            "/api/v1/resources/drivers/{driver_id}/accept",
            "/api/v1/resources/drivers/{driver_id}/arrive",
            "/api/v1/resources/trucks",
            "/api/v1/resources/cranes",
            "/api/v1/resources/berths",
            "/api/v1/resources/history",
            "/api/v1/resources/ships/{ship_id}/berth",
            "/api/v1/resources/ships/{ship_id}/hold",
            "/api/v1/resources/ships/{ship_id}/release",
            "/api/v1/allocations",
            "/api/v1/allocations/recommendations",
            "/api/v1/allocations/preview",
            "/api/v1/allocations/commit",
            "/api/v1/allocations/history",
            "/api/v1/allocations/weights",
            "/api/v1/recovery/disruptions",
            "/api/v1/recovery/detect",
            "/api/v1/recovery/plan",
            "/api/v1/recovery/execute",
            "/api/v1/recovery/history",
            "/api/v1/recovery/delay-ripple",
            "/api/v1/recovery/what-if",
            "/api/v1/recovery/config",
            "/api/v1/race/compare",
            "/api/v1/race/multi-seed",
            "/api/v1/alerts",
            "/api/v1/alerts/{alert_id}/acknowledge",
            "/api/v1/alerts/{alert_id}/resolve",
            "/api/v1/analytics",
            "/api/v1/reports",
            "/api/v1/reports/{dataset}.csv",
            "/api/v1/containers",
            "/api/v1/containers/{identifier}",
        }
        assert expected_paths.issubset(set(paths.keys()))

        # All primary GET endpoints include source: SIMULATED and camelCase top-level keys
        get_endpoints = [
            "/api/v1/health",
            "/api/v1/simulation/state",
            "/api/v1/twin/state",
            "/api/v1/resources",
            "/api/v1/resources/drivers",
            "/api/v1/resources/trucks",
            "/api/v1/resources/cranes",
            "/api/v1/resources/berths",
            "/api/v1/allocations",
            "/api/v1/recovery/disruptions",
            "/api/v1/race/compare?horizonMinutes=10",
            "/api/v1/alerts",
            "/api/v1/analytics",
            "/api/v1/reports",
            "/api/v1/containers",
        ]
        for url in get_endpoints:
            resp = client.get(url)
            assert resp.status_code == 200, f"{url} returned {resp.status_code}"
            body = resp.json()
            assert body.get("source") == "SIMULATED", f"{url} missing SIMULATED source"
            for key in body.keys():
                assert "_" not in key, f"Unexpected snake_case key '{key}' in {url}"


def test_error_envelopes_pagination_and_extra_stage7_routes(tmp_path: Path) -> None:
    with _make_client(tmp_path, "errors.db") as client:
        # 404 error envelope
        r404 = client.get("/api/v1/containers/MISSING-999")
        assert r404.status_code == 404
        assert r404.json()["error"]["code"] == "HTTP_404"

        # 422 validation envelope
        r422 = client.post("/api/v1/simulation/control", json={"action": "speed", "speed": 99})
        assert r422.status_code == 422
        assert r422.json()["error"]["code"] == "HTTP_422"

        # Direct ship berth assignment conflict (SH-1042 is already Loading at B1)
        r409 = client.post("/api/v1/resources/ships/SH-1042/berth", json={"berthId": "B2"})
        assert r409.status_code == 409
        assert r409.json()["error"]["code"] == "HTTP_409"

        # Resolve alert manually
        alerts_page1 = client.get("/api/v1/alerts?limit=2&offset=0").json()
        alerts_page2 = client.get("/api/v1/alerts?limit=2&offset=2").json()
        if alerts_page1["total"] > 2:
            ids1 = {a["id"] for a in alerts_page1["alerts"]}
            ids2 = {a["id"] for a in alerts_page2["alerts"]}
            assert ids1.isdisjoint(ids2)
        target_id = alerts_page1["alerts"][0]["id"]
        resolved = client.post(f"/api/v1/alerts/{target_id}/resolve")
        assert resolved.status_code == 200
        assert resolved.json()["alert"]["resolved"] is True

        # Containers disjoint pagination
        p1 = client.get("/api/v1/containers?limit=5&offset=0").json()
        p2 = client.get("/api/v1/containers?limit=5&offset=5").json()
        assert len(p1["items"]) == 5
        assert len(p2["items"]) == 5
        assert {i["container"]["id"] for i in p1["items"]}.isdisjoint(
            {i["container"]["id"] for i in p2["items"]}
        )
