"""Explicit operational dependency graph and traceable delay propagation."""

from __future__ import annotations

from app.recovery.models import (
    DelayRippleResponse,
    DependencyEdge,
    DependencyNode,
    DisruptionRecord,
    DisruptionSeverity,
    RippleStep,
)
from app.simulation.scenario import ScenarioBundle


def build_delay_ripple(
    disruption: DisruptionRecord,
    bundle: ScenarioBundle,
    sim_time: float,
    recovery_actions_by_entity: dict[str, str] | None = None,
) -> DelayRippleResponse:
    """Trace downstream delay ripple across port entities from `disruption`."""
    applied_map = recovery_actions_by_entity or {}
    nodes: dict[str, DependencyNode] = {}
    edges: list[DependencyEdge] = []
    steps: list[RippleStep] = []

    ships_by_id = {s.id: s for s in bundle.ships}
    berths_by_id = {b.id: b for b in bundle.berths}
    cranes_by_id = {c.id: c for c in bundle.cranes}
    trucks_by_id = {t.id: t for t in bundle.trucks}
    drivers_by_id = {d.id: d for d in bundle.drivers}
    warehouses_by_id = {w.id: w for w in bundle.warehouses}
    containers_by_id = {c.id: c for c in bundle.containers}

    root_id = disruption.affected_resource_id
    root_kind = disruption.affected_resource_kind
    root_delay = max(1.0, disruption.estimated_delay_min)

    def add_node(
        nid: str,
        kind: str,
        label: str,
        status: str,
        delay: float,
        is_root: bool = False,
    ) -> None:
        if nid not in nodes or delay > nodes[nid].estimated_delay_min:
            nodes[nid] = DependencyNode(
                id=nid,
                kind=kind,
                label=label,
                status=status,
                estimated_delay_min=round(delay, 2),
                is_root=is_root,
            )

    def add_step(
        kind: str,
        eid: str,
        op: str,
        delay: float,
        sev: DisruptionSeverity,
        formula: str,
        assumptions: str,
    ) -> None:
        action_note = applied_map.get(eid)
        remaining = max(0.0, round(delay * (0.25 if action_note else 1.0), 2))
        steps.append(
            RippleStep(
                step_order=len(steps) + 1,
                entity_kind=kind,
                entity_id=eid,
                operation=op,
                estimated_delay_min=round(delay, 2),
                severity=sev,
                is_critical_path=False,
                calculation_formula=formula,
                assumptions=assumptions,
                recovery_action_applied=action_note,
                remaining_impact_min=remaining,
            )
        )

    # Seed root node and propagate deterministically across domain relationships
    if root_kind == "crane" and root_id in cranes_by_id:
        crane = cranes_by_id[root_id]
        add_node(
            crane.id,
            "crane",
            f"{crane.id} · {crane.berth_id}",
            crane.status,
            root_delay,
            True,
        )
        add_step(
            "crane",
            crane.id,
            "Quay hoist operations",
            root_delay,
            disruption.severity,
            f"base_crane_loss = {root_delay:.1f} min",
            "Simulated hoist interruption on single STS crane; partner crane assumes load.",
        )
        berth = berths_by_id.get(crane.berth_id)
        if berth is not None:
            berth_delay = round(root_delay * 0.85, 2)
            add_node(berth.id, "berth", berth.name, berth.status, berth_delay)
            edges.append(
                DependencyEdge(
                    source_id=crane.id,
                    target_id=berth.id,
                    relationship="serves_berth",
                    propagated_delay_min=berth_delay,
                )
            )
            add_step(
                "berth",
                berth.id,
                "Berth throughput capacity",
                berth_delay,
                "warning",
                f"berth_delay = 0.85 * {root_delay:.1f} = {berth_delay:.1f} min",
                "Dual-crane berth capacity drops by 50% when one gantry fails.",
            )
            _propagate_berth_to_ships(
                berth.id,
                berth_delay,
                bundle,
                sim_time,
                add_node,
                add_step,
                edges,
            )

    elif root_kind == "berth" and root_id in berths_by_id:
        berth = berths_by_id[root_id]
        add_node(berth.id, "berth", berth.name, berth.status, root_delay, True)
        add_step(
            "berth",
            berth.id,
            "Berth availability window",
            root_delay,
            disruption.severity,
            f"closure_window = {root_delay:.1f} min",
            "Simulated berth closure blocks scheduled mooring until re-berthed.",
        )
        _propagate_berth_to_ships(
            berth.id,
            root_delay,
            bundle,
            sim_time,
            add_node,
            add_step,
            edges,
        )

    elif root_kind == "ship" and root_id in ships_by_id:
        ship = ships_by_id[root_id]
        add_node(ship.id, "ship", ship.name, ship.status, root_delay, True)
        add_step(
            "ship",
            ship.id,
            "Vessel arrival & cargo window",
            root_delay,
            disruption.severity,
            f"vessel_delay = {root_delay:.1f} min",
            "Arrival hold propagates directly into container discharge start.",
        )
        _propagate_ship_to_containers(ship.id, root_delay, bundle, add_node, add_step, edges)

    elif root_kind == "driver" and root_id in drivers_by_id:
        driver = drivers_by_id[root_id]
        add_node(driver.id, "driver", driver.name, driver.status, root_delay, True)
        add_step(
            "driver",
            driver.id,
            "Shift driving coverage",
            root_delay,
            disruption.severity,
            f"unmanned_window = {root_delay:.1f} min",
            "Tractor sits idle until an On Duty replacement driver is paired.",
        )
        if driver.assigned_vehicle_id and driver.assigned_vehicle_id in trucks_by_id:
            truck = trucks_by_id[driver.assigned_vehicle_id]
            tr_delay = round(root_delay * 0.9, 2)
            add_node(truck.id, "truck", truck.plate, truck.status, tr_delay)
            edges.append(
                DependencyEdge(
                    source_id=driver.id,
                    target_id=truck.id,
                    relationship="operates_tractor",
                    propagated_delay_min=tr_delay,
                )
            )
            add_step(
                "truck",
                truck.id,
                "Quay-to-yard drayage",
                tr_delay,
                "warning",
                f"tractor_delay = 0.90 * {root_delay:.1f} = {tr_delay:.1f} min",
                "Assumes 10% slack absorbed before transfer deadline.",
            )
            _propagate_truck_to_containers(truck.id, tr_delay, bundle, add_node, add_step, edges)

    elif root_kind == "truck" and root_id in trucks_by_id:
        truck = trucks_by_id[root_id]
        add_node(truck.id, "truck", truck.plate, truck.status, root_delay, True)
        add_step(
            "truck",
            truck.id,
            "Tractor haulage pool",
            root_delay,
            disruption.severity,
            f"breakdown_delay = {root_delay:.1f} min",
            "Removed tractor creates transfer lag until spare tractor absorbs job.",
        )
        _propagate_truck_to_containers(truck.id, root_delay, bundle, add_node, add_step, edges)

    elif root_kind == "warehouse" and root_id in warehouses_by_id:
        wh = warehouses_by_id[root_id]
        add_node(wh.id, "warehouse", wh.name, "Congested", root_delay, True)
        add_step(
            "warehouse",
            wh.id,
            "Shed put-away & staging",
            root_delay,
            disruption.severity,
            f"congestion_penalty = {root_delay:.1f} min",
            "Elevated fill slows yard put-away and outbound staging.",
        )
        for box in [c for c in bundle.containers if c.warehouse_id == wh.id][:5]:
            c_delay = round(root_delay * 0.75, 2)
            add_node(box.id, "container", box.id, box.status, c_delay)
            edges.append(
                DependencyEdge(
                    source_id=wh.id,
                    target_id=box.id,
                    relationship="stages_container",
                    propagated_delay_min=c_delay,
                )
            )
            add_step(
                "container",
                box.id,
                "Shed dwell & outbound release",
                c_delay,
                "warning",
                f"dwell_ripple = 0.75 * {root_delay:.1f} = {c_delay:.1f} min",
                "Shed congestion extends staging turnaround by 75% of root shed delay.",
            )

    elif root_kind == "train":
        add_node(bundle.train.id, "train", bundle.train.name, bundle.train.status, root_delay, True)
        add_step(
            "train",
            bundle.train.id,
            "Rail terminal departure",
            root_delay,
            disruption.severity,
            f"rail_delay = {root_delay:.1f} min",
            "Delayed coastal freight composition holds rail-assigned boxes.",
        )
        for cid in disruption.affected_containers[:6]:
            box = containers_by_id.get(cid)
            if box is None:
                continue
            add_node(box.id, "container", box.id, box.status, root_delay)
            edges.append(
                DependencyEdge(
                    source_id=bundle.train.id,
                    target_id=box.id,
                    relationship="carries_outbound",
                    propagated_delay_min=root_delay,
                )
            )
            add_step(
                "container",
                box.id,
                "Rail dispatch delivery",
                root_delay,
                "warning",
                f"delivery_delay = 1.0 * {root_delay:.1f} = {root_delay:.1f} min",
                "Rail-bound boxes inherit full train departure slip unless rerouted to road.",
            )

    elif root_kind == "road":
        add_node("ROAD-LOOP", "road", "Terminal Road Loop", "Congested", root_delay, True)
        add_step(
            "road",
            "ROAD-LOOP",
            "Terminal road drayage",
            root_delay,
            disruption.severity,
            f"loop_delay = {root_delay:.1f} min",
            "Reduced loop speed extends quay-to-shed and outbound gate roundtrips.",
        )
        for cid in disruption.affected_containers[:5]:
            box = containers_by_id.get(cid)
            if box is None:
                continue
            c_delay = round(root_delay * 0.7, 2)
            add_node(box.id, "container", box.id, box.status, c_delay)
            edges.append(
                DependencyEdge(
                    source_id="ROAD-LOOP",
                    target_id=box.id,
                    relationship="transports_via_road",
                    propagated_delay_min=c_delay,
                )
            )
            add_step(
                "container",
                box.id,
                "Road transfer & dispatch",
                c_delay,
                "warning",
                f"road_ripple = 0.70 * {root_delay:.1f} = {c_delay:.1f} min",
                "Estimated 30% buffer absorbed by staging slack.",
            )

    else:
        add_node(root_id, root_kind, root_id, "Delayed", root_delay, True)
        add_step(
            root_kind,
            root_id,
            "Container processing",
            root_delay,
            disruption.severity,
            f"processing_delay = {root_delay:.1f} min",
            "Delayed manifest items shift downstream yard and dispatch milestones.",
        )
        for cid in disruption.affected_containers[:5]:
            box = containers_by_id.get(cid)
            if box is None:
                continue
            add_node(box.id, "container", box.id, box.status, root_delay)
            if root_id != box.id:
                edges.append(
                    DependencyEdge(
                        source_id=root_id,
                        target_id=box.id,
                        relationship="delays_manifest_box",
                        propagated_delay_min=root_delay,
                    )
                )
            add_step(
                "container",
                box.id,
                "Yard & dispatch milestone",
                root_delay,
                "warning",
                f"box_delay = {root_delay:.1f} min",
                "1:1 shift along container milestone timeline.",
            )

    # Mark critical path (nodes/steps carrying the maximum cumulative delay path)
    max_delay = max((s.estimated_delay_min for s in steps), default=0.0)
    critical_path: list[str] = []
    for step in steps:
        if step.estimated_delay_min >= max_delay * 0.75:
            step.is_critical_path = True
            if step.entity_id not in critical_path:
                critical_path.append(step.entity_id)
            if step.entity_id in nodes:
                nodes[step.entity_id].is_critical_path = True
    for edge in edges:
        if edge.source_id in critical_path and edge.target_id in critical_path:
            edge.is_critical_path = True

    total_prop = round(max((n.estimated_delay_min for n in nodes.values()), default=0.0), 2)
    remaining_unresolved = round(
        max((s.remaining_impact_min for s in steps), default=total_prop),
        2,
    )

    return DelayRippleResponse(
        sim_time=round(sim_time, 4),
        root_disruption=disruption,
        nodes=list(nodes.values()),
        edges=edges,
        affected_chain=steps,
        total_propagated_delay_min=total_prop,
        critical_path=critical_path,
        remaining_unresolved_impact_min=remaining_unresolved,
    )


def _propagate_berth_to_ships(
    berth_id: str,
    berth_delay: float,
    bundle: ScenarioBundle,
    sim_time: float,
    add_node,
    add_step,
    edges: list[DependencyEdge],
) -> None:
    affected_ships = [
        s
        for s in bundle.ships
        if s.berth_id == berth_id and s.status != "Completed"
    ]
    for ship in affected_ships[:3]:
        factor = 1.0 if ship.status in ("Approaching", "Loading") else 0.7
        s_delay = round(berth_delay * factor, 2)
        add_node(ship.id, "ship", ship.name, ship.status, s_delay)
        edges.append(
            DependencyEdge(
                source_id=berth_id,
                target_id=ship.id,
                relationship="hosts_vessel",
                propagated_delay_min=s_delay,
            )
        )
        add_step(
            "ship",
            ship.id,
            "Berthing & cargo turnaround",
            s_delay,
            "critical" if ship.priority == "Critical" else "warning",
            f"ship_delay = {factor:.2f} * {berth_delay:.1f} = {s_delay:.1f} min",
            "Active/approaching vessels absorb full delay; later calls absorb 70%.",
        )
        _propagate_ship_to_containers(ship.id, s_delay, bundle, add_node, add_step, edges)


def _propagate_ship_to_containers(
    ship_id: str,
    ship_delay: float,
    bundle: ScenarioBundle,
    add_node,
    add_step,
    edges: list[DependencyEdge],
) -> None:
    boxes = [c for c in bundle.containers if c.ship_id == ship_id and c.status != "Delivered"][:3]
    for box in boxes:
        c_delay = round(ship_delay * 0.8, 2)
        add_node(box.id, "container", box.id, box.status, c_delay)
        edges.append(
            DependencyEdge(
                source_id=ship_id,
                target_id=box.id,
                relationship="discharges_container",
                propagated_delay_min=c_delay,
            )
        )
        add_step(
            "container",
            box.id,
            "Discharge & dispatch window",
            c_delay,
            "warning",
            f"box_delay = 0.80 * {ship_delay:.1f} = {c_delay:.1f} min",
            "Assumes 20% transfer/yard schedule buffer partially absorbs quay delay.",
        )


def _propagate_truck_to_containers(
    truck_id: str,
    truck_delay: float,
    bundle: ScenarioBundle,
    add_node,
    add_step,
    edges: list[DependencyEdge],
) -> None:
    boxes = [c for c in bundle.containers if c.truck_id == truck_id and c.status != "Delivered"][:3]
    for box in boxes:
        c_delay = round(truck_delay * 0.85, 2)
        add_node(box.id, "container", box.id, box.status, c_delay)
        edges.append(
            DependencyEdge(
                source_id=truck_id,
                target_id=box.id,
                relationship="hauls_container",
                propagated_delay_min=c_delay,
            )
        )
        add_step(
            "container",
            box.id,
            "Quay-to-shed transfer",
            c_delay,
            "warning",
            f"transfer_delay = 0.85 * {truck_delay:.1f} = {c_delay:.1f} min",
            "Assumes 15% dispatch buffer before downstream shed window slips.",
        )
