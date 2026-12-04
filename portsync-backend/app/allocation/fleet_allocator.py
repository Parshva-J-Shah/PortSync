"""Constraint-aware tractor-to-job and driver-to-tractor allocators."""

from __future__ import annotations

import time

from app.allocation.models import (
    AllocationCandidate,
    AllocationRecommendation,
    WeightConfig,
)
from app.allocation.scoring import RawFactorInput, clamp01, score_candidate
from app.schemas.entities import Driver, Truck

MIN_DISPATCH_FUEL_PCT = 20.0
MAX_SHIFT_HOURS = 10.0


def check_truck_feasibility(
    truck: Truck,
    drivers: list[Driver],
    active_truck_jobs: dict[str, dict[str, str]],
    task_id: str,
) -> tuple[bool, list[str], Driver | None]:
    """Check hard constraints for assigning `truck` to a haulage task."""
    reasons: list[str] = []

    if truck.maintenance or truck.status == "Maintenance":
        reasons.append(f"{truck.id} is in Maintenance (workshop)")

    if truck.fuel < MIN_DISPATCH_FUEL_PCT:
        reasons.append(f"{truck.id} fuel {truck.fuel:.0f}% below {MIN_DISPATCH_FUEL_PCT:.0f}% min")

    existing_job = active_truck_jobs.get(truck.id)
    if existing_job is not None and existing_job.get("taskId") != task_id:
        reasons.append(f"{truck.id} already committed to job {existing_job.get('taskLabel')}")

    driver = next((d for d in drivers if d.id == truck.driver_id), None)
    if driver is None:
        reasons.append(f"{truck.id} has no assigned driver")
    elif driver.status != "On Duty":
        reasons.append(f"Assigned driver {driver.name} ({driver.id}) is {driver.status}")

    return len(reasons) == 0, reasons, driver


def recommend_truck_for_job(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    target_id: str,
    priority: str,
    trucks: list[Truck],
    drivers: list[Driver],
    active_truck_jobs: dict[str, dict[str, str]],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Score eligible tractors for a container/ship transfer job."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    prio_val = 1.0 if priority == "Critical" else 0.75 if priority == "High" else 0.5

    for truck in trucks:
        feasible, reasons, driver = check_truck_feasibility(
            truck, drivers, active_truck_jobs, task_id
        )
        if not feasible:
            rejected_candidates.append(
                AllocationCandidate(
                    resource_id=truck.id,
                    resource_label=f"{truck.id} · {truck.plate}",
                    total_score=0.0,
                    eligible=False,
                    rejected_reason="; ".join(reasons),
                    rejected_reasons=reasons,
                    factors=[],
                )
            )
            continue

        avail_score = (
            1.0
            if truck.status == "Available"
            else 0.8
            if truck.status == "Assigned"
            else 0.65
        )
        # Road loop u near 0 (quay apron) gives higher proximity for quay-side transfers
        loop_dist = min(truck.offset, 1.0 - truck.offset)
        prox_score = clamp01(1.0 - loop_dist * 2.0)
        fuel_score = clamp01(truck.fuel / 100.0)
        health_score = clamp01(1.0 - (truck.odometer_km - 10000) / 60000.0)
        workload_score = (
            clamp01(1.0 - driver.hours_in_shift / 8.0) if driver is not None else 0.5
        )

        factor_inputs = {
            "availability": RawFactorInput(
                value=avail_score,
                actual_value=truck.status,
                explanation="Immediate readiness in the dispatch pool.",
            ),
            "proximity": RawFactorInput(
                value=prox_score,
                actual_value=f"loop offset {truck.offset:.2f}",
                explanation="Normalized proximity along the terminal road loop to quay apron.",
            ),
            "health": RawFactorInput(
                value=health_score,
                actual_value=f"{truck.odometer_km} km odometer",
                explanation="Wear proxy based on cumulative odometer mileage.",
            ),
            "operatingCondition": RawFactorInput(
                value=fuel_score,
                actual_value=f"{truck.fuel:.0f}% fuel",
                explanation="Remaining fuel reserve above 20% safety floor.",
            ),
            "priority": RawFactorInput(
                value=prio_val,
                actual_value=priority,
                explanation="Alignment with job priority level.",
            ),
            "workload": RawFactorInput(
                value=workload_score,
                actual_value=(
                    f"{driver.hours_in_shift:.1f} h shift" if driver else "No shift data"
                ),
                explanation="Balances shift fatigue across On Duty drivers.",
            ),
        }

        total_score, factors = score_candidate(factor_inputs, weights)
        driver_tag = f" ({driver.name})" if driver else ""
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=truck.id,
                resource_label=f"{truck.id} · {truck.plate}{driver_tag}",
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
            f"Recommended {recommended.resource_label} for '{task_label}' "
            f"with score {recommended.total_score:.1f}/100. "
            f"{len(rejected_candidates)} tractor(s) rejected by maintenance/fuel/driver/busy rules."
        )
    else:
        explanation = (
            f"No eligible tractor for '{task_label}': "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="truck",
        target_id=target_id,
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


def check_driver_feasibility(
    driver: Driver,
    target_truck: Truck,
) -> tuple[bool, list[str]]:
    """Enforce driver duty status, tractor readiness, and no simultaneous double-assignment."""
    reasons: list[str] = []

    if target_truck.maintenance or target_truck.status == "Maintenance":
        reasons.append(f"Target tractor {target_truck.id} is in Maintenance")

    if driver.status != "On Duty":
        reasons.append(f"{driver.name} ({driver.id}) is {driver.status}")

    if driver.assigned_vehicle_id is not None and driver.assigned_vehicle_id != target_truck.id:
        reasons.append(
            f"{driver.name} already assigned to {driver.assigned_vehicle_id} "
            "(cannot operate two tractors simultaneously)"
        )

    if driver.hours_in_shift >= MAX_SHIFT_HOURS:
        reasons.append(f"{driver.name} reached {driver.hours_in_shift:.1f} h shift limit")

    return len(reasons) == 0, reasons


def recommend_driver_for_truck(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    target_truck: Truck,
    drivers: list[Driver],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Evaluate all drivers for pairing with `target_truck`."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    for driver in drivers:
        feasible, reasons = check_driver_feasibility(driver, target_truck)
        if not feasible:
            rejected_candidates.append(
                AllocationCandidate(
                    resource_id=driver.id,
                    resource_label=f"{driver.id} · {driver.name}",
                    total_score=0.0,
                    eligible=False,
                    rejected_reason="; ".join(reasons),
                    rejected_reasons=reasons,
                    factors=[],
                )
            )
            continue

        unassigned = driver.assigned_vehicle_id is None
        avail_score = 1.0 if unassigned else 0.85
        fatigue_score = clamp01(1.0 - driver.hours_in_shift / 8.0)

        factor_inputs = {
            "availability": RawFactorInput(
                value=avail_score,
                actual_value="Unassigned On Duty" if unassigned else f"Paired on {target_truck.id}",
                explanation="Unassigned On Duty drivers are prioritized to avoid seat churn.",
            ),
            "operatingCondition": RawFactorInput(
                value=fatigue_score,
                actual_value=f"{driver.hours_in_shift:.1f} h in {driver.shift}",
                explanation="Remaining shift hours before mandatory rest.",
            ),
            "workload": RawFactorInput(
                value=fatigue_score,
                actual_value=f"{driver.hours_in_shift:.1f} / 8.0 h",
                explanation="Balances driving hours across the On Duty roster.",
            ),
        }

        total_score, factors = score_candidate(factor_inputs, weights)
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=driver.id,
                resource_label=f"{driver.id} · {driver.name}",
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
            f"Recommended {recommended.resource_label} for tractor {target_truck.id} "
            f"with score {recommended.total_score:.1f}/100. "
            f"{len(rejected_candidates)} driver(s) rejected due to duty status or existing seat."
        )
    else:
        explanation = (
            f"No eligible driver for {target_truck.id}: "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="driver",
        target_id=target_truck.id,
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
