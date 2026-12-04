"""Constraint-aware ship-to-berth heuristic allocator."""

from __future__ import annotations

import math
import time

from app.allocation.models import (
    AllocationCandidate,
    AllocationRecommendation,
    WeightConfig,
)
from app.allocation.scoring import RawFactorInput, clamp01, score_candidate
from app.schemas.entities import Berth, Crane, Ship

MOORING_CLEARANCE = 18.0
BERTH_WINDOW_BUFFER = 20.0
USABLE_QUAY_RATIO = 0.92


def ship_departure_at(ship: Ship) -> float:
    if ship.departed_at is not None:
        return ship.departed_at
    return ship.completion_at + MOORING_CLEARANCE


def check_berth_feasibility(
    ship: Ship,
    berth: Berth,
    ships: list[Ship],
    sim_time: float,
) -> tuple[bool, list[str], float]:
    """Evaluate hard constraints for assigning `ship` to `berth`."""
    reasons: list[str] = []

    if berth.status in ("Maintenance", "Unavailable"):
        reasons.append(f"{berth.id} is {berth.status.lower()}")

    usable_length = math.floor(berth.length_m * USABLE_QUAY_RATIO + 0.5)
    if ship.loa > usable_length:
        reasons.append(f"LOA {ship.loa:.0f} m exceeds usable {usable_length} m")

    if ship.loa_max_draft_m > berth.max_draft_m:
        reasons.append(
            f"Draft {ship.loa_max_draft_m:.1f} m exceeds max draft {berth.max_draft_m:.1f} m"
        )
    if ship.loa_max_draft_m > berth.depth_m:
        reasons.append(f"Draft {ship.loa_max_draft_m:.1f} m exceeds depth {berth.depth_m:.1f} m")

    if ship.status in ("Arrived", "Berthed", "Loading", "Completed") and ship.berth_id != berth.id:
        reasons.append(f"{ship.name} is already {ship.status.lower()} at {ship.berth_id or 'quay'}")

    from_t = max(ship.berthed_at, sim_time)
    to_t = max(from_t + 1.0, ship_departure_at(ship))

    if berth.vessel_id is not None and berth.vessel_id != ship.id:
        occupant = next((s for s in ships if s.id == berth.vessel_id), None)
        occ_end = ship_departure_at(occupant) if occupant else from_t + 60.0
        if from_t < occ_end + BERTH_WINDOW_BUFFER:
            reasons.append(f"Occupied by {berth.vessel_id} until {occ_end:.0f} min")

    conflict_until = from_t
    for other in ships:
        if other.id == ship.id or other.berth_id != berth.id:
            continue
        other_from = other.berthed_at
        other_to = ship_departure_at(other)
        if from_t < other_to + BERTH_WINDOW_BUFFER and other_from < to_t + BERTH_WINDOW_BUFFER:
            msg = f"Window clashes with {other.name} ({other.id})"
            if msg not in reasons:
                reasons.append(msg)
            conflict_until = max(conflict_until, other_to + BERTH_WINDOW_BUFFER)

    est_wait = max(0.0, ship.berthed_at - sim_time)
    if conflict_until > from_t:
        est_wait = max(est_wait, conflict_until - ship.berthed_at)

    return len(reasons) == 0, reasons, round(est_wait, 2)


def recommend_berth_for_ship(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    ship: Ship,
    berths: list[Berth],
    ships: list[Ship],
    cranes: list[Crane],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Evaluate all berths against `ship` and produce a scored recommendation."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    priority_boost = (
        1.0 if ship.priority == "Critical" else 0.72 if ship.priority == "High" else 0.45
    )

    for berth in berths:
        feasible, reasons, est_wait = check_berth_feasibility(ship, berth, ships, sim_time)
        berth_cranes = [c for c in cranes if c.berth_id == berth.id]
        operable_cranes = [c for c in berth_cranes if not c.failed and not c.maintenance]

        if not feasible:
            rejected_candidates.append(
                AllocationCandidate(
                    resource_id=berth.id,
                    resource_label=f"{berth.code} · {berth.name}",
                    total_score=0.0,
                    eligible=False,
                    rejected_reason="; ".join(reasons),
                    rejected_reasons=reasons,
                    estimated_wait_min=est_wait,
                    factors=[],
                )
            )
            continue

        crane_ratio = len(operable_cranes) / max(1, len(berth_cranes))
        mean_health = (
            sum(c.health for c in operable_cranes) / len(operable_cranes)
            if operable_cranes
            else 0.0
        )
        usable_length = math.floor(berth.length_m * USABLE_QUAY_RATIO + 0.5)
        loa_fit = clamp01(ship.loa / max(1.0, usable_length))
        draft_fit = clamp01(ship.loa_max_draft_m / max(1.0, berth.max_draft_m))
        capacity_fit = 0.5 * loa_fit + 0.5 * draft_fit

        upcoming_on_berth = sum(
            1
            for s in ships
            if s.id != ship.id and s.berth_id == berth.id and ship_departure_at(s) > sim_time
        )
        workload_balance = clamp01(1.0 - upcoming_on_berth / 4.0)

        # Proximity favors berths near the west/central approach corridor without hard-coding
        approach_dist = abs(berth.x - (-240.0))
        proximity_score = clamp01(1.0 - approach_dist / 600.0)

        # Deadline slack: gap to the next booked ship on this berth after departure
        my_dep = ship_departure_at(ship)
        future_starts = [
            s.berthed_at
            for s in ships
            if s.id != ship.id and s.berth_id == berth.id and s.berthed_at > my_dep
        ]
        slack = (min(future_starts) - my_dep) if future_starts else 180.0
        deadline_score = clamp01(slack / 180.0)

        is_currently_free = 1.0 if berth.status == "Available" else 0.7
        avail_score = 0.5 * is_currently_free + 0.5 * crane_ratio

        factor_inputs = {
            "availability": RawFactorInput(
                value=avail_score,
                actual_value=f"{berth.status} · {len(operable_cranes)}/{len(berth_cranes)} cranes",
                explanation=(
                    f"Berth is {berth.status.lower()} with "
                    f"{len(operable_cranes)} of {len(berth_cranes)} gantries operable."
                ),
            ),
            "proximity": RawFactorInput(
                value=proximity_score,
                actual_value=f"x={berth.x:.0f} m ({approach_dist:.0f} m from West entry)",
                explanation="Distance along quay from main approach channel entry.",
            ),
            "health": RawFactorInput(
                value=clamp01(mean_health / 100.0),
                actual_value=f"{mean_health:.0f}% mean gantry health",
                explanation="Average structural health across operable quay gantries at berth.",
            ),
            "priority": RawFactorInput(
                value=clamp01(0.4 * priority_boost + 0.6 * crane_ratio),
                actual_value=f"{ship.priority} priority · {len(operable_cranes)} cranes",
                explanation="Matches vessel priority against dual-gantry throughput capability.",
            ),
            "capacitySuitability": RawFactorInput(
                value=capacity_fit,
                actual_value=(
                    f"LOA {ship.loa:.0f}/{usable_length} m · "
                    f"draft {ship.loa_max_draft_m:.1f}/{berth.max_draft_m:.1f} m"
                ),
                explanation="Tight-but-safe physical quay fit avoids wasting deep ULCV capacity.",
            ),
            "deadlineCompatibility": RawFactorInput(
                value=deadline_score,
                actual_value=f"{slack:.0f} min buffer to next booking",
                explanation="Schedule slack before the next vessel window on this berth.",
            ),
            "workload": RawFactorInput(
                value=workload_balance,
                actual_value=f"{upcoming_on_berth} upcoming vessel(s)",
                explanation="Balances scheduled vessel calls across the four berths.",
            ),
        }

        total_score, factors = score_candidate(factor_inputs, weights)
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=berth.id,
                resource_label=f"{berth.code} · {berth.name}",
                total_score=total_score,
                eligible=True,
                estimated_wait_min=est_wait,
                factors=factors,
            )
        )

    eligible_candidates.sort(key=lambda c: (-c.total_score, c.resource_id))
    recommended = eligible_candidates[0] if eligible_candidates else None
    alternatives = eligible_candidates[1:] if len(eligible_candidates) > 1 else []
    all_candidates = eligible_candidates + rejected_candidates

    if recommended is not None:
        explanation = (
            f"Recommended {recommended.resource_label} for {ship.name} ({ship.id}) "
            f"with heuristic score {recommended.total_score:.1f}/100 and "
            f"estimated berth wait {recommended.estimated_wait_min or 0.0:.1f} min. "
            f"{len(rejected_candidates)} berth(s) rejected by physical/window constraints."
        )
    else:
        explanation = (
            f"No eligible berth found for {ship.name} ({ship.id}): "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="berth",
        target_id=ship.id,
        feasible=recommended is not None,
        recommended=recommended,
        alternatives=alternatives,
        candidates=all_candidates,
        estimated_wait_min=recommended.estimated_wait_min if recommended else None,
        explanation=explanation,
        decision_time_ms=elapsed_ms,
        created_at=sim_time,
        state_version=state_version,
        committed=False,
    )
