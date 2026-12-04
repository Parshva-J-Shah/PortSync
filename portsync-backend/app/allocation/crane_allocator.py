"""Constraint-aware crane-to-ship heuristic allocator."""

from __future__ import annotations

import time

from app.allocation.models import (
    AllocationCandidate,
    AllocationRecommendation,
    WeightConfig,
)
from app.allocation.scoring import RawFactorInput, clamp01, score_candidate
from app.schemas.entities import Berth, Crane, Ship


def cranes_required_for_ship(ship: Ship) -> int:
    return 2 if (ship.cargo_teu >= 1800 or ship.priority in ("Critical", "High")) else 1


def check_crane_feasibility(
    crane: Crane,
    ship: Ship,
    committed_crane_ship: dict[str, str],
) -> tuple[bool, list[str]]:
    """Evaluate hard constraints for assigning `crane` to `ship`."""
    reasons: list[str] = []

    if crane.failed or crane.status == "Failed":
        reasons.append(f"{crane.id} is Failed (locked out)")
    if crane.maintenance or crane.status == "Maintenance":
        reasons.append(f"{crane.id} is in Maintenance")

    if ship.berth_id is None:
        reasons.append(f"Vessel {ship.id} has no allocated berth")
    elif crane.berth_id != ship.berth_id:
        reasons.append(
            f"{crane.id} is positioned at {crane.berth_id}, incompatible with {ship.berth_id}"
        )

    active_ship = committed_crane_ship.get(crane.id) or crane.assigned_ship_id
    if active_ship is not None and active_ship != ship.id:
        reasons.append(f"{crane.id} already assigned to vessel {active_ship}")

    return len(reasons) == 0, reasons


def recommend_crane_for_ship(
    *,
    rec_id: str,
    task_id: str,
    task_label: str,
    ship: Ship,
    cranes: list[Crane],
    berths: list[Berth],
    committed_crane_ship: dict[str, str],
    sim_time: float,
    state_version: int,
    weights: WeightConfig,
) -> AllocationRecommendation:
    """Evaluate all STS cranes for `ship` and return an explainable recommendation."""
    t0 = time.perf_counter()
    eligible_candidates: list[AllocationCandidate] = []
    rejected_candidates: list[AllocationCandidate] = []

    berth = next((b for b in berths if b.id == ship.berth_id), None)
    required_count = cranes_required_for_ship(ship)
    priority_val = 1.0 if ship.priority == "Critical" else 0.75 if ship.priority == "High" else 0.5

    for crane in cranes:
        feasible, reasons = check_crane_feasibility(crane, ship, committed_crane_ship)
        if not feasible:
            rejected_candidates.append(
                AllocationCandidate(
                    resource_id=crane.id,
                    resource_label=f"{crane.id} · {crane.berth_id}",
                    total_score=0.0,
                    eligible=False,
                    rejected_reason="; ".join(reasons),
                    rejected_reasons=reasons,
                    factors=[],
                )
            )
            continue

        already_here = (
            committed_crane_ship.get(crane.id) == ship.id or crane.assigned_ship_id == ship.id
        )
        avail_score = 0.85 if already_here else 1.0
        dist = abs(crane.x - berth.x) if berth is not None else 0.0
        prox_score = clamp01(1.0 - dist / 100.0)
        health_score = clamp01(crane.health / 100.0)
        workload_score = clamp01(1.0 - crane.utilization / 100.0)
        cycle_score = clamp01(1.0 - max(0.0, crane.period - 12.0) / 10.0)

        factor_inputs = {
            "availability": RawFactorInput(
                value=avail_score,
                actual_value="Pre-aligned" if already_here else "Idle at berth",
                explanation="Unassigned idle gantry preferred to prevent unnecessary re-tasking.",
            ),
            "proximity": RawFactorInput(
                value=prox_score,
                actual_value=f"{dist:.0f} m from berth centre",
                explanation="Rail position offset relative to vessel hull centre.",
            ),
            "health": RawFactorInput(
                value=health_score,
                actual_value=f"{crane.health:.0f}%",
                explanation="Equipment structural & drive health rating.",
            ),
            "operatingCondition": RawFactorInput(
                value=cycle_score,
                actual_value=f"{crane.period:.1f} min/cycle",
                explanation="Shorter hoist cycle period yields higher berth productivity.",
            ),
            "priority": RawFactorInput(
                value=priority_val,
                actual_value=f"{ship.priority} ({required_count} cranes target)",
                explanation=(
                    f"Vessel requires {required_count} STS crane(s) for {ship.cargo_teu} TEU."
                ),
            ),
            "workload": RawFactorInput(
                value=workload_score,
                actual_value=f"{crane.utilization:.0f}% util · {crane.moves_today} moves",
                explanation="Balances hoist wear across operable gantries.",
            ),
        }

        total_score, factors = score_candidate(factor_inputs, weights)
        eligible_candidates.append(
            AllocationCandidate(
                resource_id=crane.id,
                resource_label=f"{crane.id} · {crane.berth_id}",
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
            f"Recommended {recommended.resource_label} for {ship.name} "
            f"(target {required_count} gantry/gantries for {ship.cargo_teu} TEU) "
            f"with score {recommended.total_score:.1f}/100. "
            f"{len(rejected_candidates)} crane(s) excluded by compatibility/status checks."
        )
    else:
        explanation = (
            f"No eligible crane available for {ship.name} ({ship.id}): "
            + "; ".join(f"{c.resource_id}: {c.rejected_reason}" for c in rejected_candidates)
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
    return AllocationRecommendation(
        id=rec_id,
        task_id=task_id,
        task_label=task_label,
        resource_kind="crane",
        target_id=ship.id,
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
