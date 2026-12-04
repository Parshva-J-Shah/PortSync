"""Stage 4 comprehensive allocation validation, edge cases, concurrency, and performance tests."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.allocation.models import AllocationPreviewRequest
from app.allocation.service import AllocationService
from app.config import Settings
from app.db.repository import SimulationRepository
from app.db.sqlite import SQLiteDatabase
from app.main import create_app
from app.schemas.entities import Ship, ShipDecks
from app.simulation.engine import PortSimulationEngine


def test_edge_case_all_berths_occupied_and_all_cranes_unavailable(tmp_path: Path) -> None:
    db = SQLiteDatabase(tmp_path / "edge1.db")
    repo = SimulationRepository(db)
    engine = PortSimulationEngine(seed=20260214)
    svc = AllocationService(engine, repo)

    # Lock all berths into Maintenance -> no berth eligible
    for b in engine.bundle.berths:
        b.status = "Maintenance"

    prev = svc.preview(AllocationPreviewRequest(resource_kind="berth", target_id="SH-1044"))
    rec = prev.recommendations[0]
    assert rec.feasible is False
    assert rec.recommended is None
    assert len(rec.candidates) == 4
    assert all(not c.eligible and c.rejected_reason for c in rec.candidates)

    # Restore berths, lock all cranes into Maintenance -> no crane eligible
    for b in engine.bundle.berths:
        b.status = "Available"
    for c in engine.bundle.cranes:
        c.maintenance = True
        c.status = "Maintenance"

    crane_prev = svc.preview(AllocationPreviewRequest(resource_kind="crane", target_id="SH-1044"))
    crane_rec = crane_prev.recommendations[0]
    assert crane_rec.feasible is False
    assert crane_rec.recommended is None
    assert all(not c.eligible for c in crane_rec.candidates)


def test_edge_case_no_available_tractors_and_no_eligible_drivers(tmp_path: Path) -> None:
    db = SQLiteDatabase(tmp_path / "edge2.db")
    repo = SimulationRepository(db)
    engine = PortSimulationEngine(seed=20260214)
    svc = AllocationService(engine, repo)

    for t in engine.bundle.trucks:
        t.maintenance = True
        t.status = "Maintenance"

    c0_id = engine.bundle.containers[0].id
    truck_prev = svc.preview(AllocationPreviewRequest(resource_kind="truck", target_id=c0_id))
    assert truck_prev.recommendations[0].feasible is False
    assert truck_prev.recommendations[0].recommended is None

    # No eligible drivers when all drivers are Break / Absent
    for d in engine.bundle.drivers:
        d.status = "Absent"
    engine.bundle.trucks[6].maintenance = False
    engine.bundle.trucks[6].status = "Available"
    drv_prev = svc.preview(AllocationPreviewRequest(resource_kind="driver", target_id="V-07"))
    assert drv_prev.recommendations[0].feasible is False
    assert drv_prev.recommendations[0].recommended is None


def test_edge_case_all_warehouses_full_and_batch_atomicity(tmp_path: Path) -> None:
    db = SQLiteDatabase(tmp_path / "edge3.db")
    repo = SimulationRepository(db)
    engine = PortSimulationEngine(seed=20260214)

    for wh in engine.bundle.warehouses:
        wh.base_occupancy_teu = wh.capacity_teu
        wh.occupancy_teu = wh.capacity_teu

    svc = AllocationService(engine, repo)
    c0_id = engine.bundle.containers[0].id
    wh_prev = svc.preview(AllocationPreviewRequest(resource_kind="warehouse", target_id=c0_id))
    assert wh_prev.recommendations[0].feasible is False
    assert all(
        "overflow" in (c.rejected_reason or "").lower()
        for c in wh_prev.recommendations[0].candidates
    )

    # Test batch commit atomicity: 2nd container in batch overflows WH-03, entire batch must fail
    engine2 = PortSimulationEngine(seed=20260214)
    # Advance to t=45 so some containers are already yarded, and clamp WH-03 free space to 2 TEU
    engine2.step(45.0)
    wh3 = next(w for w in engine2.bundle.warehouses if w.id == "WH-03")
    from app.allocation.warehouse_allocator import pending_inbound_teu
    from app.simulation.engine import derive_entities

    pending = pending_inbound_teu("WH-03", engine2.bundle.containers, engine2.sim_time)
    yarded_delta = wh3.occupancy_teu - wh3.base_occupancy_teu
    wh3.base_occupancy_teu = wh3.capacity_teu - 2 - yarded_delta - pending

    engine2.bundle = derive_entities(engine2.bundle, engine2.sim_time)
    svc2 = AllocationService(engine2, SimulationRepository(SQLiteDatabase(tmp_path / "batch.db")))

    # Find two 2-TEU containers not currently in WH-03
    candidates = [
        c
        for c in engine2.bundle.containers
        if c.warehouse_id != "WH-03"
        and not c.iso.startswith("2")
        and engine2.sim_time < c.timeline.deliver_at
    ][:2]
    assert len(candidates) == 2

    from fastapi import HTTPException

    from app.allocation.models import AllocationCommitItem, AllocationCommitRequest

    with pytest.raises(HTTPException) as exc_info:
        svc2.commit(
            AllocationCommitRequest(
                assignments=[
                    AllocationCommitItem(
                        resource_kind="warehouse",
                        target_id=candidates[0].id,
                        resource_id="WH-03",
                    ),
                    AllocationCommitItem(
                        resource_kind="warehouse",
                        target_id=candidates[1].id,
                        resource_id="WH-03",
                    ),
                ]
            )
        )
    assert exc_info.value.status_code == 409
    # Verify atomicity: first container must NOT have moved to WH-03
    first_live = next(c for c in engine2.bundle.containers if c.id == candidates[0].id)
    assert first_live.warehouse_id != "WH-03"


def test_invalid_ids_maintenance_invalidation_and_reset_during_activity(
    client: TestClient,
) -> None:
    # Missing / invalid resource IDs produce clean 404 / 422 envelopes
    bad_ship = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "berth", "targetId": "SH-DOES-NOT-EXIST"},
    )
    assert bad_ship.status_code == 404
    assert bad_ship.json()["error"]["code"] == "HTTP_404"

    bad_kind = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "submarine", "targetId": "SH-1044"},
    )
    assert bad_kind.status_code == 422
    assert bad_kind.json()["error"]["code"] == "VALIDATION_ERROR"

    # Toggle crane maintenance mid-allocation invalidates prior preview (stateVersion changed)
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    rec = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "crane", "targetId": "SH-1044"},
    ).json()["recommendations"][0]

    toggle = client.post(
        "/api/v1/resources/cranes/C-04/maintenance",
        json={"maintenance": True},
    )
    assert toggle.status_code == 200

    stale_commit = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": rec["id"]},
    )
    assert stale_commit.status_code == 409

    # Failed crane C-08 maintenance toggle must be rejected 409
    failed_toggle = client.post(
        "/api/v1/resources/cranes/C-08/maintenance",
        json={"maintenance": False},
    )
    assert failed_toggle.status_code == 409

    # Reset during allocation activity clears pending previews
    new_rec = client.post(
        "/api/v1/allocations/preview",
        json={"resourceKind": "berth", "targetId": "SH-1046"},
    ).json()["recommendations"][0]
    client.post("/api/v1/simulation/reset")
    post_reset_commit = client.post(
        "/api/v1/allocations/commit",
        json={"recommendationId": new_rec["id"]},
    )
    assert post_reset_commit.status_code == 409


def test_weight_persistence_across_app_restart(tmp_path: Path) -> None:
    db_file = tmp_path / "weights_persist.db"
    cfg1 = Settings(database_path=db_file)
    app1 = create_app(cfg1, db_path=db_file, enable_background_ticker=False)
    with TestClient(app1) as c1:
        r = c1.put(
            "/api/v1/allocations/weights",
            json={
                "availability": 0.40,
                "proximity": 0.10,
                "health": 0.10,
                "operatingCondition": 0.10,
                "priority": 0.10,
                "capacitySuitability": 0.10,
                "deadlineCompatibility": 0.05,
                "workload": 0.05,
            },
        )
        assert r.status_code == 200

    # Boot a fresh app pointing at the same SQLite DB
    app2 = create_app(cfg1, db_path=db_file, enable_background_ticker=False)
    with TestClient(app2) as c2:
        loaded = c2.get("/api/v1/allocations/weights").json()["weights"]
        assert loaded["availability"] == 0.40
        assert loaded["deadlineCompatibility"] == 0.05


@pytest.mark.asyncio
async def test_concurrent_commits_only_one_succeeds(tmp_path: Path) -> None:
    db_file = tmp_path / "concurrent.db"
    cfg = Settings(database_path=db_file)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=False)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
            await ac.post("/api/v1/simulation/control", json={"action": "pause"})
            prev = await ac.post(
                "/api/v1/allocations/preview",
                json={"resourceKind": "crane", "targetId": "SH-1044"},
            )
            rec_id = prev.json()["recommendations"][0]["id"]

            r1, r2 = await asyncio.gather(
                ac.post("/api/v1/allocations/commit", json={"recommendationId": rec_id}),
                ac.post("/api/v1/allocations/commit", json={"recommendationId": rec_id}),
            )
            statuses = sorted([r1.status_code, r2.status_code])
            assert statuses == [200, 409]


def test_allocation_performance_measurement(tmp_path: Path) -> None:
    db = SQLiteDatabase(tmp_path / "perf.db")
    repo = SimulationRepository(db)
    engine = PortSimulationEngine(seed=20260214)
    svc = AllocationService(engine, repo)

    # Measure single-target and coordinated batch timing on standard 8-ship/48-box scenario
    t0 = time.perf_counter()
    for _ in range(25):
        svc.preview(AllocationPreviewRequest(resource_kind="berth", target_id="SH-1044"))
    single_avg_ms = ((time.perf_counter() - t0) * 1000.0) / 25.0

    t1 = time.perf_counter()
    for _ in range(10):
        svc.preview(AllocationPreviewRequest())
    coord_avg_ms = ((time.perf_counter() - t1) * 1000.0) / 10.0

    # Scaled workload: 40 ships (5x standard) evaluating berth allocation
    extra_ships = [
        Ship(
            id=f"SH-SCALE-{i}",
            name=f"MV Scale {i}",
            imo=f"IMO 9900{i:03d}",
            voyage=f"V. {i}",
            flag="India",
            berth_id=f"B{1 + (i % 4)}",
            priority="Standard",
            cargo_teu=1500,
            loa=165.0,
            loa_max_draft_m=12.0,
            approach_start=700.0 + i * 200.0,
            berthed_at=750.0 + i * 200.0,
            loading_start=770.0 + i * 200.0,
            completion_at=880.0 + i * 200.0,
            departed_at=898.0 + i * 200.0,
            status="Scheduled",
            delayed=False,
            delay_min=0,
            livery="#1f4f68",
            decks=ShipDecks(rows=6, tiers=4),
        )
        for i in range(32)
    ]
    engine.bundle.ships.extend(extra_ships)

    t2 = time.perf_counter()
    for _ in range(10):
        svc.preview(AllocationPreviewRequest(resource_kind="berth", target_id="SH-1044"))
    scaled_avg_ms = ((time.perf_counter() - t2) * 1000.0) / 10.0

    assert single_avg_ms < 50.0
    assert coord_avg_ms < 100.0
    assert scaled_avg_ms < 100.0
    print(
        f"\n[STAGE4_PERF] single_berth_ms={single_avg_ms:.3f}, "
        f"coordinated_batch_ms={coord_avg_ms:.3f}, scaled_40ships_ms={scaled_avg_ms:.3f}"
    )
