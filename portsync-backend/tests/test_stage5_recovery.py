"""Comprehensive tests for Stage 5 / Phase 6 self-healing, delay ripple, and what-if lab."""

from __future__ import annotations

from fastapi.testclient import TestClient


def test_disruption_detection_all_10_scenarios_and_dedupe(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    # Seeded detection finds C-08 crane_failure, WH-03 warehouse_congestion,
    # D-07/D-11 driver_unavailable, SH-1046 vessel_arrival_delay, V-09/V-12 tractor_breakdown,
    # and MANIFEST-DELAYED container_processing_delay.
    first = client.post("/api/v1/recovery/detect").json()
    assert first["source"] == "SIMULATED"
    assert first["totalActive"] >= 5

    # Re-running detect must NOT create duplicate disruption records
    second = client.post("/api/v1/recovery/detect").json()
    assert second["newlyDetected"] == []
    assert second["totalActive"] == first["totalActive"]

    # Step to t=15 so SH-1043 is Loading at B3 while C-06 is Maintenance -> maintenance conflict
    client.post("/api/v1/simulation/control", json={"action": "step", "stepMinutes": 15.0})
    stepped = client.post("/api/v1/recovery/detect").json()
    types = {d["disruptionType"] for d in stepped["activeDisruptions"]}
    assert "resource_maintenance_conflict" in types

    # Inject remaining disruption types: berth_unavailable, rail_departure_delay,
    # road_dispatch_congestion
    for dtype, target in (
        ("berth_unavailable", "B2"),
        ("rail_departure_delay", "TR-204"),
        ("road_dispatch_congestion", "ROAD-LOOP"),
    ):
        r = client.post(
            "/api/v1/recovery/detect",
            json={"inject": {"disruptionType": dtype, "targetId": target, "delayMinutes": 30}},
        )
        assert r.status_code == 200
        active_types = {d["disruptionType"] for d in r.json()["activeDisruptions"]}
        assert dtype in active_types

    all_list = client.get("/api/v1/recovery/disruptions").json()
    assert all_list["source"] == "SIMULATED"
    listed_types = {d["disruptionType"] for d in all_list["disruptions"]}
    assert {
        "crane_failure",
        "resource_maintenance_conflict",
        "berth_unavailable",
        "vessel_arrival_delay",
        "tractor_breakdown",
        "driver_unavailable",
        "warehouse_congestion",
        "container_processing_delay",
        "rail_departure_delay",
        "road_dispatch_congestion",
    }.issubset(listed_types)


def test_delay_ripple_and_impact_analysis(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    # Inject crane failure on C-01 (Berth B1 serving SH-1042)
    det = client.post(
        "/api/v1/recovery/detect",
        json={
            "inject": {
                "disruptionType": "crane_failure",
                "targetId": "C-01",
                "delayMinutes": 40,
            }
        },
    ).json()
    c01_dis = next(
        d
        for d in det["activeDisruptions"]
        if d["disruptionType"] == "crane_failure" and d["affectedResourceId"] == "C-01"
    )

    ripple = client.get(f"/api/v1/recovery/delay-ripple?disruptionId={c01_dis['id']}").json()
    assert ripple["source"] == "SIMULATED"
    assert ripple["rootDisruption"]["id"] == c01_dis["id"]
    assert len(ripple["nodes"]) >= 3  # crane -> berth -> ship -> containers
    assert len(ripple["edges"]) >= 2
    assert len(ripple["affectedChain"]) >= 3
    assert ripple["totalPropagatedDelayMin"] > 0.0
    assert len(ripple["criticalPath"]) >= 1

    detail = client.get(f"/api/v1/recovery/disruptions/{c01_dis['id']}").json()
    assert detail["impact"]["craneProductivityDeltaPct"] < 0
    assert detail["latestPlan"] is not None


def test_recovery_planning_advisory_and_automatic_execution_with_ws(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    before_state = client.get("/api/v1/simulation/state").json()

    # Inject warehouse congestion on WH-03 and plan recovery
    det = client.post(
        "/api/v1/recovery/detect",
        json={"inject": {"disruptionType": "warehouse_congestion", "targetId": "WH-03"}},
    ).json()
    wh3_dis = next(
        d
        for d in det["activeDisruptions"]
        if d["disruptionType"] == "warehouse_congestion" and d["affectedResourceId"] == "WH-03"
    )

    plan = client.post("/api/v1/recovery/plan", json={"disruptionId": wh3_dis["id"]}).json()
    assert plan["source"] == "SIMULATED"
    assert plan["recoverable"] is True
    assert len(plan["proposedActions"]) >= 1
    assert plan["estimatedDelayAfterMin"] <= plan["estimatedDelayBeforeMin"]
    assert plan["replanningTimeMs"] >= 0.0

    # Automatic mode disabled by default -> 409 Conflict
    cfg = client.get("/api/v1/recovery/config").json()
    assert cfg["automaticModeEnabled"] is False
    blocked_auto = client.post(
        "/api/v1/recovery/execute",
        json={"planId": plan["id"], "mode": "automatic"},
    )
    assert blocked_auto.status_code == 409

    # Advisory mode executes zero mutations
    state_before_adv = client.get("/api/v1/simulation/state").json()
    adv = client.post(
        "/api/v1/recovery/execute",
        json={"planId": plan["id"], "mode": "advisory"},
    )
    assert adv.status_code == 200
    assert adv.json()["executed"] is False
    assert client.get("/api/v1/simulation/state").json() == state_before_adv

    # Enable automatic mode and verify execution updates state + broadcasts WS
    enable_resp = client.put("/api/v1/recovery/config", json={"automaticModeEnabled": True})
    assert enable_resp.json()["automaticModeEnabled"] is True

    with client.websocket_connect("/api/v1/ws/simulation") as ws:
        _init = ws.receive_json()
        auto = client.post(
            "/api/v1/recovery/execute",
            json={"planId": plan["id"], "mode": "automatic"},
        )
        assert auto.status_code == 200
        exec_body = auto.json()
        assert exec_body["executed"] is True
        assert exec_body["rollbackTriggered"] is False
        assert len(exec_body["actionsApplied"]) >= 1
        assert exec_body["kpiDeltas"]["estimatedDelayMin"] <= 0.0

        ws_msg = ws.receive_json()
        assert ws_msg["type"] == "snapshot"
        assert ws_msg["source"] == "SIMULATED"

    hist = client.get("/api/v1/recovery/history").json()
    assert hist["count"] >= 2  # advisory + automatic records

    # Reset restores baseline clean state and safe automatic-mode default
    reset_state = client.post("/api/v1/simulation/reset").json()
    assert len(reset_state["events"]) == len(before_state["events"])
    assert client.get("/api/v1/recovery/config").json()["automaticModeEnabled"] is False


def test_unrecoverable_disruption_explains_conflicts_honestly(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    # Make all alternative berths Unavailable, then trigger berth_unavailable on B2
    # while SH-1044 is approaching B2 -> zero eligible alternative berths!
    for b_id in ("B1", "B3", "B4"):
        client.post(
            "/api/v1/recovery/detect",
            json={"inject": {"disruptionType": "berth_unavailable", "targetId": b_id}},
        )

    plan = client.post(
        "/api/v1/recovery/plan",
        json={"inject": {"disruptionType": "berth_unavailable", "targetId": "B2"}},
    ).json()
    assert plan["recoverable"] is False
    assert plan["noRecoveryReason"] is not None
    assert len(plan["rejectedAlternatives"]) >= 1


def test_manual_assignment_protection_during_auto_recovery(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    client.put("/api/v1/recovery/config", json={"automaticModeEnabled": True})

    # Inject warehouse congestion on WH-03, plan diversion, then mark the target box manual
    det = client.post(
        "/api/v1/recovery/detect",
        json={"inject": {"disruptionType": "warehouse_congestion", "targetId": "WH-03"}},
    ).json()
    wh3_dis = next(
        d
        for d in det["activeDisruptions"]
        if d["disruptionType"] == "warehouse_congestion" and d["affectedResourceId"] == "WH-03"
    )
    plan = client.post("/api/v1/recovery/plan", json={"disruptionId": wh3_dis["id"]}).json()
    assert len(plan["proposedActions"]) >= 1

    # Protect every proposed target as manual operator assignment
    runtime = client.app.state.runtime  # type: ignore[attr-defined]
    for action in plan["proposedActions"]:
        runtime.engine.manual_assignments.add((action["resourceKind"], action["targetId"]))

    exec_resp = client.post(
        "/api/v1/recovery/execute",
        json={"planId": plan["id"], "mode": "automatic", "respectManualAssignments": True},
    )
    assert exec_resp.status_code == 200
    body = exec_resp.json()
    assert body["executed"] is False
    assert any("manual assignment" in msg.lower() for msg in body["actionsSkipped"])


def test_what_if_isolation_and_deterministic_repeatability(client: TestClient) -> None:
    client.post("/api/v1/simulation/control", json={"action": "pause"})
    before_state = client.get("/api/v1/simulation/state").json()

    payload = {
        "disruption": {
            "disruptionType": "warehouse_congestion",
            "targetId": "WH-03",
            "delayMinutes": 35.0,
        },
        "horizonMinutes": 30.0,
        "applyRecovery": True,
    }
    w1 = client.post("/api/v1/recovery/what-if", json=payload)
    w2 = client.post("/api/v1/recovery/what-if", json=payload)
    assert w1.status_code == 200
    assert w2.status_code == 200

    b1 = w1.json()
    b2 = w2.json()
    assert b1["source"] == "SIMULATED"
    assert b1["isolated"] is True
    assert b1["liveStateMutated"] is False
    assert b1["baselineMetrics"] == b2["baselineMetrics"]
    assert b1["disruptedMetrics"] == b2["disruptedMetrics"]
    assert b1["recoveredMetrics"] == b2["recoveredMetrics"]
    assert b1["recoveryPlan"]["recoverable"] is True

    # Live state MUST remain completely identical after What-If previews
    after_state = client.get("/api/v1/simulation/state").json()
    assert after_state == before_state
