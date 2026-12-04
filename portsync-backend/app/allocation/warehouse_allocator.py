"""Constraint-aware container-to-warehouse and dispatch/rail slot allocators."""

from __future__ import annotations

import time

from app.allocation.fleet_allocator import check_truck_feasibility
from app.allocation.models import (
    AllocationCandidate,
    AllocationRecommendation,
    WeightConfig,
)
from app.allocation.scoring import RawFactorInput, clamp01, score_candidate
from app.schemas.entities import Container, Driver, Train, Truck, Warehouse


def container_teu(container: Container) -> int:
    return 1 if container.iso.startswith("2") else 2


def is_reefer(container: Container) -> bool:
    return "R" in container.iso.upper()


def pending_inbound_teu(
    warehouse_id: str,
    containers: list[Container],
    sim_time: float,
    exclude_container_id: str | None = None,
) -> int:
    """TEU of containers already assigned to `warehouse_id` that have not yet yarded."""
    total = 0
    for box in containers:
        if box.id == exclude_container_id:
            continue
        if box.warehouse_id == warehouse_id and sim_time < box.timeline.yard_at:
            total += container_teu(box)
    return total


def check_warehouse_feasibility(
    container: Container,
    warehouse: Warehouse,
    containers: list[Container],
    sim_time: float,
) -> tuple[bool, list[str], int, int]:
    """Verify remaining capacity prevents overflow before scoring."""
    box_teu = container_teu(container)
    pending_teu = pending_inbound_teu(
        warehouse.id,
        containers,
        sim_time,
        exclude_container_id=container.id,
    )
    projected_used = warehouse.occupancy_teu + pending_teu
    free_teu = warehouse.capacity_teu - projected_used
    reasons: list[str] = []

    if free_teu < box_teu:
        reasons.append(
            f"{warehouse.id} capacity overflow prevented: "
            f"{max(0, free_teu)} TEU free < {box_teu} TEU required"
        )
    if sim_time >= container.timeline.deliver_at:
        reasons.append(f"Container {container.id} is already delivered")

    return len(reasons) == 0, reasons, free_teu, projected_used


def recommend_warehouse_for_container(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    container: Container,
    warehouses: list[Warehouse],
    containers: list[Container],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Recommend a warehouse for `container` while preventing capacity overflows."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    box_teu = container_teu(container)
    reefer = is_reefer(container)
    prio_val = (
        1.0 if container.priority == "Critical" else 0.75 if container.priority == "High" else 0.5
    )

    for wh in warehouses:
        feasible, reasons, free_teu, projected_used = check_warehouse_feasibility(
            container, wh, containers, sim_time
        )
        if not feasible:
            rejected_candidates.append(
                AllocationCandidate(
                    resource_id=wh.id,
                    resource_label=f"{wh.id} · {wh.name}",
                    total_score=0.0,
                    eligible=False,
                    rejected_reason="; ".join(reasons),
                    rejected_reasons=reasons,
                    factors=[],
                )
            )
            continue

        fill_after_pct = ((projected_used + box_teu) / max(1, wh.capacity_teu)) * 100.0
        has_reefer_zone = any("reefer" in z.lower() or "cold" in z.lower() for z in wh.zones)

        avail_score = clamp01(free_teu / max(1.0, wh.capacity_teu))
        compat_score = (
            (1.0 if has_reefer_zone else 0.35)
            if reefer
            else (1.0 if not has_reefer_zone else 0.25)
        )
        congestion_headroom = clamp01(
            (100.0 - fill_after_pct) / max(1.0, 100.0 - wh.congestion_threshold + 15.0)
        )
        inbound_count = sum(
            1
            for c in containers
            if c.warehouse_id == wh.id and sim_time < c.timeline.yard_at
        )
        workload_score = clamp01(1.0 - inbound_count / 32.0)

        # Rail-buffer containers prefer sheds aligned with rail/general handling
        prox_score = 0.85 if (container.yard_bay.startswith("R") and wh.id == "WH-02") else 0.7

        factor_inputs = {
            "availability": RawFactorInput(
                value=avail_score,
                actual_value=f"{free_teu} TEU free ({fill_after_pct:.1f}% projected fill)",
                explanation="Share of shed capacity remaining after committed inbound TEU.",
            ),
            "proximity": RawFactorInput(
                value=prox_score,
                actual_value=f"Bay {container.yard_bay}",
                explanation="Transfer alignment between yard bay and shed zone.",
            ),
            "operatingCondition": RawFactorInput(
                value=congestion_headroom,
                actual_value=f"{fill_after_pct:.1f}% vs {wh.congestion_threshold}% threshold",
                explanation="Avoids pushing sheds above their congestion warning threshold.",
            ),
            "capacitySuitability": RawFactorInput(
                value=compat_score,
                actual_value=(
                    f"{container.iso} ({'Reefer' if reefer else 'Dry'}) → "
                    f"{'Reefer shed' if has_reefer_zone else 'Dry/bonded shed'}"
                ),
                explanation="Matches reefer cargo to cold-chain plugs and dry boxes to sheds.",
            ),
            "priority": RawFactorInput(
                value=prio_val,
                actual_value=container.priority,
                explanation="Prioritizes high/critical cargo clearance headroom.",
            ),
            "workload": RawFactorInput(
                value=workload_score,
                actual_value=f"{inbound_count} inbound boxes",
                explanation="Balances inbound put-away volume across sheds.",
            ),
        }

        total_score, factors = score_candidate(factor_inputs, weights)
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=wh.id,
                resource_label=f"{wh.id} · {wh.name}",
                total_score=total_score,
                eligible=True,
                factors=factors,
            )
        )

    eligible_candidates.sort(key=lambda c: (-c.total_score, c.resource_id))
    recommended = eligible_candidates[0] if eligible_candidates else None
    alternatives = eligible_candidates[1:] if len(eligible_candidates) > 1 else []
    all_candidates = eligible_candidates + rejected_candidates

    if recommended is not None:
        explanation = (
            f"Recommended {recommended.resource_label} for container {container.id} "
            f"({container.iso}, {box_teu} TEU) with score {recommended.total_score:.1f}/100. "
            f"{len(rejected_candidates)} shed(s) rejected for capacity constraints."
        )
    else:
        explanation = (
            f"No warehouse has capacity for {container.id} ({box_teu} TEU): "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="warehouse",
        target_id=container.id,
        feasible=recommended is not None,
        recommended=recommended,
        alternatives=alternatives,
        candidates=all_candidates,
        explanation=explanation,
        decision_time_ms=elapsed_ms,
        created_at=sim_time,
        state_version=state_version,
        committed=False,
    )


def recommend_dispatch_for_container(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    container: Container,
    train: Train,
    trucks: list[Truck],
    drivers: list[Driver],
    active_truck_jobs: dict[str, dict[str, str]],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Evaluate rail wagon slots on `train` and road gate dispatch capacity for `container`."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    free_cars = [c for c in train.cars if c.container_id is None or c.container_id == container.id]
    eligible_road_trucks = [
        t
        for t in trucks
        if check_truck_feasibility(t, drivers, active_truck_jobs, task_id)[0]
    ]
    prio_val = (
        1.0 if container.priority == "Critical" else 0.75 if container.priority == "High" else 0.5
    )
    deadline_slack = max(0.0, container.timeline.deliver_at - container.timeline.dispatch_at)
    deadline_score = clamp01(deadline_slack / 120.0)
    prefers_rail = container.yard_bay.startswith("R")

    # 1. Rail capacity option (TR-204 flat-car slots)
    rail_reasons: list[str] = []
    if train.status in ("Departed", "Delayed"):
        rail_reasons.append(f"Rail service {train.id} is {train.status}")
    if not free_cars:
        rail_reasons.append(f"All {len(train.cars)} rail wagons on {train.id} are occupied")
    if container.timeline.dispatch_at < container.timeline.yard_at:
        rail_reasons.append("Container dispatch time precedes yard arrival")

    if rail_reasons:
        rejected_candidates.append(
            AllocationCandidate(
                resource_id=f"RAIL:{train.id}",
                resource_label=f"{train.id} · Rail Outbound",
                total_score=0.0,
                eligible=False,
                rejected_reason="; ".join(rail_reasons),
                rejected_reasons=rail_reasons,
                factors=[],
            )
        )
    else:
        target_car = free_cars[0]
        rail_avail = clamp01(len(free_cars) / max(1, len(train.cars)))
        rail_compat = 1.0 if prefers_rail else 0.65
        rail_score, rail_factors = score_candidate(
            {
                "availability": RawFactorInput(
                    value=rail_avail,
                    actual_value=(
                        f"{len(free_cars)}/{len(train.cars)} wagons free ({target_car.id})"
                    ),
                    explanation=f"Open wagon capacity on {train.name}.",
                ),
                "capacitySuitability": RawFactorInput(
                    value=rail_compat,
                    actual_value="Rail buffer bay" if prefers_rail else "Standard transfer to rail",
                    explanation="Matches rail-buffer containers with coastal freight service.",
                ),
                "deadlineCompatibility": RawFactorInput(
                    value=deadline_score,
                    actual_value=f"{deadline_slack:.0f} min before delivery ETA",
                    explanation="Dispatch-to-delivery margin.",
                ),
                "priority": RawFactorInput(
                    value=prio_val,
                    actual_value=container.priority,
                    explanation="Container dispatch priority.",
                ),
                "workload": RawFactorInput(
                    value=rail_avail,
                    actual_value=f"{len(train.cars) - len(free_cars)} loaded wagons",
                    explanation="Rail wagon utilization balance.",
                ),
            },
            weights,
        )
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=f"RAIL:{target_car.id}",
                resource_label=f"{train.id} · {target_car.id} (Rail)",
                total_score=rail_score,
                eligible=True,
                factors=rail_factors,
            )
        )

    # 2. Road gate option
    road_reasons: list[str] = []
    if not eligible_road_trucks:
        road_reasons.append("No eligible tractor with On Duty driver available for road dispatch")
    if container.timeline.dispatch_at < container.timeline.yard_at:
        road_reasons.append("Container dispatch time precedes yard arrival")

    if road_reasons:
        rejected_candidates.append(
            AllocationCandidate(
                resource_id="ROAD:GATE-OUT",
                resource_label="ROAD · Gate Outbound Pool",
                total_score=0.0,
                eligible=False,
                rejected_reason="; ".join(road_reasons),
                rejected_reasons=road_reasons,
                factors=[],
            )
        )
    else:
        road_avail = clamp01(len(eligible_road_trucks) / max(1, len(trucks)))
        road_compat = 0.65 if prefers_rail else 1.0
        road_score, road_factors = score_candidate(
            {
                "availability": RawFactorInput(
                    value=road_avail,
                    actual_value=f"{len(eligible_road_trucks)}/{len(trucks)} eligible tractors",
                    explanation="Available road-capable tractors with On Duty drivers.",
                ),
                "capacitySuitability": RawFactorInput(
                    value=road_compat,
                    actual_value=(
                        "Road yard bay" if not prefers_rail else "Drayage from rail buffer"
                    ),
                    explanation="Matches road-bay containers directly to outbound gate dispatch.",
                ),
                "deadlineCompatibility": RawFactorInput(
                    value=deadline_score,
                    actual_value=f"{deadline_slack:.0f} min before delivery ETA",
                    explanation="Dispatch-to-delivery margin.",
                ),
                "priority": RawFactorInput(
                    value=prio_val,
                    actual_value=container.priority,
                    explanation="Container dispatch priority.",
                ),
                "workload": RawFactorInput(
                    value=road_avail,
                    actual_value=f"{len(active_truck_jobs)} active committed tractor jobs",
                    explanation="Fleet dispatch load balance.",
                ),
            },
            weights,
        )
        eligible_candidates.append(
            AllocationCandidate(
                resource_id="ROAD:GATE-OUT",
                resource_label=f"ROAD · Gate Outbound ({eligible_road_trucks[0].id})",
                total_score=road_score,
                eligible=True,
                factors=road_factors,
            )
        )

    eligible_candidates.sort(key=lambda c: (-c.total_score, c.resource_id))
    recommended = eligible_candidates[0] if eligible_candidates else None
    alternatives = eligible_candidates[1:] if len(eligible_candidates) > 1 else []
    all_candidates = eligible_candidates + rejected_candidates

    if recommended is not None:
        explanation = (
            f"Recommended {recommended.resource_label} for {container.id} "
            f"with score {recommended.total_score:.1f}/100."
        )
    else:
        explanation = (
            f"No dispatch slot available for {container.id}: "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="dispatch",
        target_id=container.id,
        feasible=recommended is not None,
        recommended=recommended,
        alternatives=alternatives,
        candidates=all_candidates,
        explanation=explanation,
        decision_time_ms=elapsed_ms,
        created_at=sim_time,
        state_version=state_version,
        committed=False,
    )
