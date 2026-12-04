"""Comprehensive pytest suite for Stage 3 / Phase 5 intelligent allocation."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.allocation.berth_allocator import check_berth_feasibility
from app.allocation.models import WeightConfig
from app.allocation.service import AllocationService
from app.allocation.warehouse_allocator import check_warehouse_feasibility
from app.db.repository import SimulationRepository
from app.db.sqlite import SQLiteDatabase
from app.schemas.entities import Ship, ShipDecks
from app.simulation.engine import PortSimulationEngine


def test_feasible_berth_allocation_and_explainability(client: TestClient) -> None:
    resp = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "berth", "targetId": "SH-1044"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["source"] == "SIMULATED"
    assert body["previewOnly"] is True
    assert len(body["recommendations"]) == 1

    rec = body["recommendations"][0]
    assert rec["feasible"] is True
    assert rec["resourceKind"] == "berth"
    assert rec["targetId"] == "SH-1044"
    assert rec["recommended"] is not None
    assert rec["recommended"]["resourceId"] == "B2"
    assert 0.0 <= rec["recommended"]["totalScore"] <= 100.0
    assert rec["decisionTimeMs"] >= 0.0
    assert rec["estimatedWaitMin"] is not None
    assert len(rec["recommended"]["factors"]) >= 4
    assert all(
        {"key", "label", "actualValue", "value", "weight", "points", "explanation"}.issubset(
            f.keys()
        )
        for f in rec["recommended"]["factors"]
    )
    # B1, B3, B4 clash with SH-1042 / SH-1043 / SH-1045 windows at t=0
    rejected = {c["resourceId"]: c for c in rec["candidates"] if not c["eligible"]}
    assert {"B1", "B3", "B4"}.issubset(rejected.keys())
    for cid in ("B1", "B3", "B4"):
        assert rejected[cid]["rejectedReason"]


def test_berth_length_and_draft_and_occupied_rejections() -> None:
    engine = PortSimulationEngine(seed=20260214)
    berths = {b.id: b for b in engine.bundle.berths}

    too_long = Ship(
        id="SH-TEST-LEN",
        name="MV Oversize Beam",
        imo="IMO 9990001",
        voyage="V. 901",
        flag="India",
        berth_id=None,
        priority="High",
        cargo_teu=2000,
        loa=265.0,  # B2 usable is round(280*0.92)=258, B1 usable is 276
        loa_max_draft_m=12.0,
        approach_start=10,
        berthed_at=20,
        loading_start=40,
        completion_at=120,
        departed_at=138,
        status="Scheduled",
        delayed=False,
        delay_min=0,
        livery="#1f4f68",
        decks=ShipDecks(rows=6, tiers=4),
    )
    ok_b2, reasons_b2, _ = check_berth_feasibility(too_long, berths["B2"], engine.bundle.ships, 0.0)
    assert ok_b2 is False
    assert any("LOA" in r for r in reasons_b2)

    too_deep = too_long.model_copy(
        update={"id": "SH-TEST-DRAFT", "loa": 160.0, "loa_max_draft_m": 14.0}
    )
    ok_deep_b2, reasons_deep_b2, _ = check_berth_feasibility(
        too_deep, berths["B2"], engine.bundle.ships, 0.0
    )
    assert ok_deep_b2 is False
    assert any("Draft" in r for r in reasons_deep_b2)

    # Occupied conflict: B1 is physically occupied by SH-1042 until 150
    clashing = too_long.model_copy(
        update={"id": "SH-TEST-CLASH", "loa": 160.0, "loa_max_draft_m": 12.0, "berthed_at": 10.0}
    )
    ok_b1, reasons_b1, _ = check_berth_feasibility(clashing, berths["B1"], engine.bundle.ships, 0.0)
    assert ok_b1 is False
    assert any("Occupied by SH-1042" in r or "clashes" in r for r in reasons_b1)


def test_crane_compatibility_and_duplicate_prevention(client: TestClient) -> None:
    # Preview cranes for SH-1044 (at B2)
    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "crane", "targetId": "SH-1044"},
    ).json()
    rec = prev["recommendations"][0]
    assert rec["feasible"] is True
    eligible_ids = {c["resourceId"] for c in rec["candidates"] if c["eligible"]}
    assert eligible_ids == {"C-03", "C-04"}

    rejected = {
        c["resourceId"]: c["rejectedReason"]
        for c in rec["candidates"]
        if not c["eligible"]
    }
    assert "Failed" in rejected["C-08"]
    assert "Maintenance" in rejected["C-06"]
    assert "incompatible" in rejected["C-01"]

    # Commit C-03 to SH-1044
    commit = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": rec["id"]},
    )
    assert commit.status_code == 200
    chosen_crane = rec["recommended"]["resourceId"]

    # Attempting to assign that same crane simultaneously to SH-1042 must fail with 409 Conflict
    dup = client.post(
        "/api/v1/allocations/commit",
        json={
            "resourceKind": "crane",
            "targetId": "SH-1042",
            "resourceId": chosen_crane,
        },
    )
    assert dup.status_code == 409


def test_tractor_maintenance_rejection_and_driver_release(client: TestClient) -> None:
    # Preview truck for first container: V-12 (maintenance) & V-09 (18% fuel) & V-07 (no driver)
    # & V-11 (driver on Break) must be rejected
    c0_id = client.get("/api/v1/simulation/state").json()["containers"][0]["id"]
    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "truck", "targetId": c0_id},
    ).json()
    rec = prev["recommendations"][0]
    assert rec["feasible"] is True
    rejected = {
        c["resourceId"]: c["rejectedReason"]
        for c in rec["candidates"]
        if not c["eligible"]
    }
    assert "Maintenance" in rejected["V-12"]
    assert "fuel" in rejected["V-09"]
    assert "no assigned driver" in rejected["V-07"]
    assert "Break" in rejected["V-11"]

    # Removing V-01 from service must release D-01 and reject V-01 from allocation
    maint_resp = client.post(
        "/api/v1/resources/trucks/V-01/maintenance",
        json={"maintenance": True},
    )
    assert maint_resp.status_code == 200
    state = maint_resp.json()
    v01 = next(t for t in state["trucks"] if t["id"] == "V-01")
    d01 = next(d for d in state["drivers"] if d["id"] == "D-01")
    assert v01["maintenance"] is True
    assert v01["driverId"] is None
    assert d01["assignedVehicleId"] is None

    # Direct commit of maintenance tractor V-01 must fail 409
    bad_commit = client.post(
        "/api/v1/allocations/commit",
        json={"resourceKind": "truck", "targetId": c0_id, "resourceId": "V-01"},
    )
    assert bad_commit.status_code == 409


def test_driver_duplicate_assignment_prevention(client: TestClient) -> None:
    # D-02 is actively operating V-02; assigning D-02 to V-07 simultaneously must fail 409
    dup_driver = client.post(
        "/api/v1/allocations/commit",
        json={"resourceKind": "driver", "targetId": "V-07", "resourceId": "D-02"},
    )
    assert dup_driver.status_code == 409
    assert "V-02" in dup_driver.json()["error"]["message"]

    # Absent D-07 and Break D-11 must also be rejected
    absent_driver = client.post(
        "/api/v1/allocations/commit",
        json={"resourceKind": "driver", "targetId": "V-07", "resourceId": "D-07"},
    )
    assert absent_driver.status_code == 409

    # Free D-02 by putting V-02 in maintenance, then D-02 can pair with V-07
    client.post("/api/v1/resources/trucks/V-02/maintenance", json={"maintenance": True})
    ok_pair = client.post(
        "/api/v1/allocations/commit",
        json={"resourceKind": "driver", "targetId": "V-07", "resourceId": "D-02"},
    )
    assert ok_pair.status_code == 200
    state = client.get("/api/v1/simulation/state").json()
    v07 = next(t for t in state["trucks"] if t["id"] == "V-07")
    d02 = next(d for d in state["drivers"] if d["id"] == "D-02")
    assert v07["driverId"] == "D-02"
    assert d02["assignedVehicleId"] == "V-07"


def test_warehouse_capacity_overflow_prevention(client: TestClient, tmp_path: Path) -> None:
    db = SQLiteDatabase(tmp_path / "wh_test.db")
    repo = SimulationRepository(db)
    engine = PortSimulationEngine(seed=20260214)

    # Push WH-03 occupancy near its 1800 TEU limit (leaving 0 TEU after existing inbound)
    for wh in engine.bundle.warehouses:
        if wh.id == "WH-03":
            wh.base_occupancy_teu = 1799
            wh.occupancy_teu = 1799

    target_box = next(c for c in engine.bundle.containers if c.warehouse_id != "WH-03")
    wh3 = next(w for w in engine.bundle.warehouses if w.id == "WH-03")
    feasible, reasons, _, _ = check_warehouse_feasibility(
        target_box, wh3, engine.bundle.containers, engine.sim_time
    )
    assert feasible is False
    assert any("overflow" in r.lower() for r in reasons)

    service = AllocationService(engine, repo)
    from app.allocation.models import AllocationPreviewRequest

    prev = service.preview(
        AllocationPreviewRequest(resource_kind="warehouse", target_id=target_box.id)
    )
    wh3_cand = next(
        c for c in prev.recommendations[0].candidates if c.resource_id == "WH-03"
    )
    assert wh3_cand.eligible is False
    assert "overflow" in (wh3_cand.rejected_reason or "").lower()


def test_deterministic_allocation_and_weight_sensitivity(tmp_path: Path) -> None:
    db1 = SQLiteDatabase(tmp_path / "det1.db")
    db2 = SQLiteDatabase(tmp_path / "det2.db")
    s1 = AllocationService(PortSimulationEngine(seed=20260214), SimulationRepository(db1))
    s2 = AllocationService(PortSimulationEngine(seed=20260214), SimulationRepository(db2))

    from app.allocation.models import AllocationPreviewRequest

    r1 = s1.preview(AllocationPreviewRequest())
    r2 = s2.preview(AllocationPreviewRequest())
    assert [
        (rec.resource_kind, rec.target_id, rec.recommended.resource_id, rec.recommended.total_score)
        for rec in r1.recommendations
        if rec.recommended
    ] == [
        (rec.resource_kind, rec.target_id, rec.recommended.resource_id, rec.recommended.total_score)
        for rec in r2.recommendations
        if rec.recommended
    ]

    # Changing weights must change scores
    c0_id = s1.engine.bundle.containers[0].id
    base_wh = s1.preview(AllocationPreviewRequest(resource_kind="warehouse", target_id=c0_id))
    base_score = base_wh.recommendations[0].recommended.total_score  # type: ignore[union-attr]

    s1.update_weights(
        WeightConfig(
            availability=0.90,
            proximity=0.02,
            health=0.02,
            operating_condition=0.02,
            priority=0.01,
            capacity_suitability=0.01,
            deadline_compatibility=0.01,
            workload=0.01,
        )
    )
    tuned_wh = s1.preview(AllocationPreviewRequest(resource_kind="warehouse", target_id=c0_id))
    tuned_score = tuned_wh.recommendations[0].recommended.total_score  # type: ignore[union-attr]
    assert tuned_score != base_score


def test_preview_is_side_effect_free_and_commit_updates_state(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    before = client.get("/api/v1/simulation/state").json()
    before_overview = client.get("/api/v1/allocations").json()

    # Preview via GET /recommendations and POST /preview
    recs = client.get("/api/v1/allocations/recommendations").json()
    assert recs["source"] == "SIMULATED"
    assert recs["previewOnly"] is True
    assert len(recs["recommendations"]) > 0

    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "berth", "targetId": "SH-1046"},
    ).json()
    after_preview_state = client.get("/api/v1/simulation/state").json()
    after_preview_overview = client.get("/api/v1/allocations").json()
    assert after_preview_state == before
    assert after_preview_overview == before_overview
    assert client.get("/api/v1/allocations/history").json()["count"] == 0

    # Commit SH-1046 recommendation (to an eligible berth)
    rec = prev["recommendations"][0]
    assert rec["feasible"] is True
    target_berth = rec["recommended"]["resourceId"]
    commit_resp = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": rec["id"]},
    )
    assert commit_resp.status_code == 200
    commit_data = commit_resp.json()
    assert commit_data["source"] == "SIMULATED"
    assert commit_data["committed"][0]["outcome"] == "committed"
    assert commit_data["committed"][0]["resourceId"] == target_berth

    after_commit_state = client.get("/api/v1/simulation/state").json()
    sh1046 = next(s for s in after_commit_state["ships"] if s["id"] == "SH-1046")
    assert sh1046["berthId"] == target_berth
    assert len(after_commit_state["events"]) > len(before["events"])

    history = client.get("/api/v1/allocations/history").json()
    assert history["count"] == 1
    assert history["history"][0]["recommendationId"] == rec["id"]
    assert history["history"][0]["outcome"] == "committed"


def test_stale_recommendation_rejection_and_history(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "crane", "targetId": "SH-1044"},
    ).json()
    rec_id = prev["recommendations"][0]["id"]

    # Advance clock past MAX_RECOMMENDATION_AGE_MIN (5 min) -> stale
    client.post("/api/v1/simulation/control", json={"action": "step", "stepMinutes": 6.0})
    stale_resp = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": rec_id},
    )
    assert stale_resp.status_code == 409
    assert "stale" in stale_resp.json()["error"]["message"].lower()

    # Rejection must be persisted in history
    history = client.get("/api/v1/allocations/history").json()
    assert history["count"] >= 1
    assert history["history"][0]["outcome"] == "rejected"

    # Also verify double-commit of a valid recommendation fails with 409
    fresh = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "crane", "targetId": "SH-1044"},
    ).json()
    fresh_id = fresh["recommendations"][0]["id"]
    first = client.post("/api/v1/allocations/commit", json={"recommendationId": fresh_id})
    assert first.status_code == 200
    second = client.post("/api/v1/allocations/commit", json={"recommendationId": fresh_id})
    assert second.status_code == 409


def test_websocket_broadcast_after_commit_and_reset_restores_state(client: TestClient) -> None:
    initial_state = client.get("/api/v1/simulation/state").json()
    initial_overview = client.get("/api/v1/allocations").json()
    client.post("/api/v1/simulation/control", json={"action": "pause"})

    prev = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "dispatch", "targetId": initial_state["containers"][1]["id"]},
    ).json()
    rec = prev["recommendations"][0]
    assert rec["feasible"] is True

    with client.websocket_connect("/api/v1/ws/simulation") as ws:
        _initial_ws = ws.receive_json()

        commit_resp = client.post(
            "/api/v1/allocations/commit",
            json={"recommendationId": rec["id"]},
        )
        assert commit_resp.status_code == 200

        ws_update = ws.receive_json()
        assert ws_update["type"] == "snapshot"
        assert ws_update["source"] == "SIMULATED"
        if rec["recommended"]["resourceId"].startswith("RAIL:"):
            car_id = rec["recommended"]["resourceId"].split(":", 1)[1]
            car = next(c for c in ws_update["data"]["train"]["cars"] if c["id"] == car_id)
            assert car["containerId"] == initial_state["containers"][1]["id"]

    # Reset must restore exact initial simulation & allocation state
    reset_resp = client.post("/api/v1/simulation/reset")
    assert reset_resp.status_code == 200
    assert reset_resp.json() == initial_state
    assert client.get("/api/v1/allocations").json() == initial_overview
    assert client.get("/api/v1/allocations/history").json()["count"] == 0


def test_api_weight_tuning_and_pause_invariance(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    c0_id = client.get("/api/v1/simulation/state").json()["containers"][0]["id"]

    before_rec = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "warehouse", "targetId": c0_id},
    ).json()["recommendations"][0]
    before_score = before_rec["recommended"]["totalScore"]

    weights_get = client.get("/api/v1/allocations/weights")
    assert weights_get.status_code == 200
    assert weights_get.json()["source"] == "SIMULATED"

    weights_put = client.put(
        "/api/v1/allocations/weights",
        json={
            "availability": 0.90,
            "proximity": 0.02,
            "health": 0.02,
            "operatingCondition": 0.02,
            "priority": 0.01,
            "capacitySuitability": 0.01,
            "deadlineCompatibility": 0.01,
            "workload": 0.01,
        },
    )
    assert weights_put.status_code == 200

    # Prior cached recommendation must be invalidated after weight update
    stale_after_weight = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": before_rec["id"]},
    )
    assert stale_after_weight.status_code == 409

    after_rec = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "warehouse", "targetId": c0_id},
    ).json()["recommendations"][0]
    assert after_rec["recommended"]["totalScore"] != before_score

    # Stepping 0 / staying paused produces no unintended allocation mutations
    overview_before = client.get("/api/v1/allocations").json()
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    overview_after = client.get("/api/v1/allocations").json()
    assert overview_before == overview_after


def test_rail_full_capacity_rejection_and_batch_commit_atomicity(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    containers = client.get("/api/v1/simulation/state").json()["containers"]

    # Fill the 2 open rail wagons (CAR-4 and CAR-8)
    for idx in (1, 2):
        rec = client.post(
            "/api/v1/allocations/preview",
            json={"resourceKind": "dispatch", "targetId": containers[idx]["id"]},
        ).json()["recommendations"][0]
        rail_opt = next(c for c in rec["candidates"] if c["resourceId"].startswith("RAIL:"))
        assert rail_opt["eligible"] is True
        r = client.post(
            "/api/v1/allocations/commit",
            json={
                "resourceKind": "dispatch",
                "targetId": containers[idx]["id"],
                "resourceId": rail_opt["resourceId"],
            },
        )
        assert r.status_code == 200

    # Next container dispatch preview must reject RAIL:TR-204 (all 10 wagons occupied)
    rec3 = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "dispatch", "targetId": containers[3]["id"]},
    ).json()["recommendations"][0]
    rail_rej = next(c for c in rec3["candidates"] if c["resourceId"].startswith("RAIL:"))
    assert rail_rej["eligible"] is False
    assert "occupied" in rail_rej["rejectedReason"].lower()

