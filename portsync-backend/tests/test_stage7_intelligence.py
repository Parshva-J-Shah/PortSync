"""Stage 7 verification tests: Race View, alerts, analytics, CSV, tracking, and resource ops."""

from __future__ import annotations

import csv
import io
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _make_client(tmp_path: Path, name: str = "stage7.db") -> TestClient:
    app = create_app(Settings(database_path=tmp_path / name, default_speed=1.0))
    return TestClient(app)


def test_race_comparison_fairness_and_lockstep_ws(tmp_path: Path) -> None:
    with _make_client(tmp_path, "race.db") as client:
        client.post("/api/v1/simulation/control", json={"action": "pause"})
        before = client.get("/api/v1/simulation/state").json()
        payload = {
            "useCurrentState": False,
            "horizonMinutes": 30.0,
            "stepMinutes": 2.0,
            "fcfsReactionDelayMin": 12.0,
            "injectDisruption": {
                "disruptionType": "warehouse_congestion",
                "targetId": "WH-03",
                "delayMinutes": 15.0,
            },
            "whatIfDisruption": {
                "disruptionType": "crane_failure",
                "targetId": "C-01",
                "delayMinutes": 25.0,
            },
        }
        r1 = client.post("/api/v1/race/compare", json=payload)
        assert r1.status_code == 200
        d1 = r1.json()
        assert d1["source"] == "SIMULATED"
        assert set(d1["tracks"].keys()) == {"baseline_fcfs", "current", "recovery", "what_if"}
        assert set(d1["tracks"]["recovery"]["metrics"].keys()) == set(
            d1["metricDefinitions"].keys()
        )
        assert "recovery" in d1["deltasVsBaseline"]

        # Deterministic repeatability
        r2 = client.post("/api/v1/race/compare", json=payload)
        assert r2.status_code == 200
        assert r2.json() == d1

        # Live simulation clock untouched by isolated comparison
        after = client.get("/api/v1/simulation/state").json()
        assert after["simTime"] == before["simTime"]

        # Lockstep WebSocket stream
        with client.websocket_connect("/api/v1/ws/race") as ws:
            ws.send_json({"horizonMinutes": 16.0, "stepMinutes": 4.0, "fcfsReactionDelayMin": 8.0})
            frames = []
            complete_msg = None
            while True:
                msg = ws.receive_json()
                if msg["type"] == "race_frame":
                    frames.append(msg)
                elif msg["type"] == "race_complete":
                    complete_msg = msg
                    break
            assert len(frames) >= 2
            assert complete_msg is not None
            assert complete_msg["data"]["source"] == "SIMULATED"


def test_race_multi_seed_batch_summary(tmp_path: Path) -> None:
    with _make_client(tmp_path, "multiseed.db") as client:
        res = client.post(
            "/api/v1/race/multi-seed",
            json={
                "baseSeed": 20260214,
                "seedCount": 20,
                "horizonMinutes": 24.0,
                "stepMinutes": 4.0,
                "fcfsReactionDelayMin": 12.0,
            },
        )
        assert res.status_code == 200
        body = res.json()
        assert body["source"] == "SIMULATED"
        assert body["seedCount"] == 20
        assert len(body["seeds"]) == 20
        for track in ("baseline_fcfs", "current", "recovery"):
            stats = body["tracks"][track]["metrics"]["throughputTEU"]
            assert stats["min"] <= stats["mean"] <= stats["max"]


def test_operational_alerts_deduplication_lifecycle_and_recovery_alerts(tmp_path: Path) -> None:
    with _make_client(tmp_path, "alerts.db") as client:
        first = client.get("/api/v1/alerts").json()
        assert first["source"] == "SIMULATED"
        assert first["counts"]["unresolvedTotal"] >= 1
        assert any(
            a["category"] == "crane" and a["severity"] == "critical"
            for a in first["alerts"]
        )

        # Polling again does not duplicate existing unresolved alerts
        second = client.get("/api/v1/alerts").json()
        assert len(second["alerts"]) == len(first["alerts"])
        assert [a["id"] for a in second["alerts"]] == [a["id"] for a in first["alerts"]]

        target_alert = next(a for a in second["alerts"] if not a["resolved"])
        ack = client.post(
            f"/api/v1/alerts/{target_alert['id']}/acknowledge",
            json={"acknowledgedBy": "lead_ops"},
        )
        assert ack.status_code == 200
        assert ack.json()["alert"]["acknowledged"] is True

        # Acknowledged flag survives subsequent poll
        third = client.get("/api/v1/alerts").json()
        matched = next(a for a in third["alerts"] if a["id"] == target_alert["id"])
        assert matched["acknowledged"] is True

        # Auto-resolution when V-12 leaves workshop maintenance
        v12_alert = next(
            (a for a in third["alerts"] if a["dedupeKey"] == "truck_maintenance:V-12"),
            None,
        )
        assert v12_alert is not None
        client.post("/api/v1/resources/trucks/V-12/maintenance", json={"maintenance": False})
        fourth = client.get("/api/v1/alerts").json()
        v12_after = next(a for a in fourth["alerts"] if a["id"] == v12_alert["id"])
        assert v12_after["resolved"] is True

        # Trigger automatic recovery and verify a recovery alert is logged
        plan = client.post(
            "/api/v1/recovery/plan",
            json={
                "inject": {
                    "disruptionType": "warehouse_congestion",
                    "targetId": "WH-03",
                    "delayMinutes": 15.0,
                }
            },
        ).json()
        exec_res = client.post(
            "/api/v1/recovery/execute",
            json={"planId": plan["id"], "mode": "automatic", "allowAutomatic": True},
        )
        assert exec_res.status_code == 200
        assert exec_res.json()["executed"] is True

        rec_alerts = client.get("/api/v1/alerts?severity=recovery").json()
        assert rec_alerts["total"] >= 1


def test_analytics_honest_insufficient_data_and_populated_series(tmp_path: Path) -> None:
    with _make_client(tmp_path, "analytics.db") as client:
        client.post("/api/v1/simulation/reset", json={"seed": 20260214})
        initial = client.get("/api/v1/analytics").json()
        assert initial["source"] == "SIMULATED"
        assert initial["insufficientData"] is True
        assert initial["sampleCount"] == 0
        assert initial["throughputOverTime"] == []
        assert initial["utilizationTimeSeries"] == []
        assert initial["recoveryEffectiveness"]["insufficientData"] is True

        # Advance 4 minutes -> >= 2 telemetry samples collected honestly
        for _ in range(4):
            client.post("/api/v1/simulation/control", json={"action": "step", "stepMinutes": 1.0})

        populated = client.get("/api/v1/analytics").json()
        assert populated["insufficientData"] is False
        assert populated["sampleCount"] >= 4
        assert len(populated["throughputOverTime"]) >= 4
        assert len(populated["utilizationTimeSeries"]) >= 4
        assert populated["containerDwell"]["totalContainers"] > 0


def test_csv_exports_all_datasets(tmp_path: Path) -> None:
    with _make_client(tmp_path, "reports.db") as client:
        cat = client.get("/api/v1/reports").json()
        assert cat["source"] == "SIMULATED"
        names = [item["dataset"] for item in cat["datasets"]]
        assert set(names) == {
            "vessels",
            "allocations",
            "disruptions",
            "recovery",
            "containers",
            "metrics",
        }

        for ds in names:
            resp = client.get(f"/api/v1/reports/{ds}.csv")
            assert resp.status_code == 200
            assert resp.headers["content-type"].startswith("text/csv")
            assert resp.headers["x-portsync-source"] == "SIMULATED"
            rows = list(csv.DictReader(io.StringIO(resp.text)))
            if ds in ("vessels", "containers", "metrics"):
                assert len(rows) >= 1
                assert rows[0]["source"] == "SIMULATED"

        missing = client.get("/api/v1/reports/unknown.csv")
        assert missing.status_code == 404

        # Inject disruption + advisory recovery to verify non-empty CSV exports
        det = client.post(
            "/api/v1/recovery/detect",
            json={
                "inject": {
                    "disruptionType": "crane_failure",
                    "targetId": "C-01",
                    "delayMinutes": 20,
                }
            },
        )
        assert det.status_code == 200
        dis_id = det.json()["newlyDetected"][0]["id"]
        client.post("/api/v1/recovery/plan", json={"disruptionId": dis_id})
        client.post("/api/v1/recovery/execute", json={"disruptionId": dis_id, "mode": "advisory"})

        dis_csv = client.get("/api/v1/reports/disruptions.csv")
        assert dis_csv.status_code == 200
        dis_rows = list(csv.DictReader(io.StringIO(dis_csv.text)))
        assert len(dis_rows) >= 1 and dis_rows[0]["source"] == "SIMULATED"

        rec_csv = client.get("/api/v1/reports/recovery.csv")
        assert rec_csv.status_code == 200
        rec_rows = list(csv.DictReader(io.StringIO(rec_csv.text)))
        assert len(rec_rows) >= 1 and rec_rows[0]["source"] == "SIMULATED"


def test_container_tracking_lookup_filters_and_lifecycle(tmp_path: Path) -> None:
    with _make_client(tmp_path, "containers.db") as client:
        listing = client.get("/api/v1/containers?limit=10&offset=0").json()
        assert listing["source"] == "SIMULATED"
        assert listing["total"] >= 10
        assert len(listing["items"]) == 10

        sample = listing["items"][0]["container"]
        # Lookup by booking substring
        by_q = client.get(f"/api/v1/containers?q={sample['booking']}").json()
        assert any(item["container"]["id"] == sample["id"] for item in by_q["items"])

        # Exact detail lookup by ID, booking, and B/L
        for ident in (sample["id"], sample["booking"], sample["bl"]):
            detail = client.get(f"/api/v1/containers/{ident}")
            assert detail.status_code == 200
            body = detail.json()
            assert body["container"]["id"] == sample["id"]
            assert len(body["lifecycle"]) == 5
            assert body["source"] == "SIMULATED"

        not_found = client.get("/api/v1/containers/DOES-NOT-EXIST")
        assert not_found.status_code == 404


def test_driver_lifecycle_and_ship_hold_release_resource_ops(tmp_path: Path) -> None:
    with _make_client(tmp_path, "ops.db") as client:
        drivers = client.get("/api/v1/resources/drivers").json()
        trucks = client.get("/api/v1/resources/trucks").json()
        cranes = client.get("/api/v1/resources/cranes").json()
        berths = client.get("/api/v1/resources/berths").json()
        assert drivers["source"] == "SIMULATED"
        assert trucks["total"] == 12
        assert cranes["total"] == 8
        assert berths["total"] == 4

        # Find an On Duty driver (e.g. D-01) and assign to available truck V-01
        on_duty = next(d["driver"] for d in drivers["drivers"] if d["eligibleForAssignment"])
        avail_truck = next(t for t in trucks["trucks"] if not t["maintenance"])
        assign_res = client.post(
            f"/api/v1/resources/drivers/{on_duty['id']}/assign",
            json={"truckId": avail_truck["id"]},
        )
        assert assign_res.status_code == 200
        assert assign_res.json()["driver"]["assignedVehicleId"] == avail_truck["id"]

        # Reject assigning an Absent/Break/Rest driver if any exists, and reject maintenance V-12
        rej_maint = client.post(
            f"/api/v1/resources/drivers/{on_duty['id']}/assign",
            json={"truckId": "V-12"},
        )
        assert rej_maint.status_code == 409

        off_duty = next(
            (d["driver"] for d in drivers["drivers"] if not d["eligibleForAssignment"]),
            None,
        )
        if off_duty is not None:
            rej_driver = client.post(
                f"/api/v1/resources/drivers/{off_duty['id']}/assign",
                json={"truckId": avail_truck["id"]},
            )
            assert rej_driver.status_code == 409

        # Accept -> Arrive driver job workflow
        acc = client.post(f"/api/v1/resources/drivers/{on_duty['id']}/accept")
        assert acc.status_code == 200
        assert acc.json()["workflowState"] == "accepted"

        arr = client.post(f"/api/v1/resources/drivers/{on_duty['id']}/arrive")
        assert arr.status_code == 200
        assert arr.json()["workflowState"] == "arrived"

        job = client.get(f"/api/v1/resources/drivers/{on_duty['id']}/job")
        assert job.status_code == 200
        assert job.json()["workflowState"] == "arrived"

        # Hold and release active vessel (SH-1042)
        held = client.post("/api/v1/resources/ships/SH-1042/hold", json={"durationMin": 20.0})
        assert held.status_code == 200
        sh_held = next(s for s in held.json()["ships"] if s["id"] == "SH-1042")
        assert sh_held["status"] == "Delayed"

        released = client.post("/api/v1/resources/ships/SH-1042/release")
        assert released.status_code == 200
        sh_rel = next(s for s in released.json()["ships"] if s["id"] == "SH-1042")
        assert sh_rel["status"] != "Delayed"

        # History endpoint records actions
        hist = client.get("/api/v1/resources/history?limit=20").json()
        assert hist["total"] >= 4
        assert hist["source"] == "SIMULATED"
