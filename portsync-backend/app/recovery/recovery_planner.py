"""Constraint-aware recovery plan generator built on top of Phase 5 allocators."""

from __future__ import annotations

import time
from copy import deepcopy

from app.allocation.berth_allocator import recommend_berth_for_ship
from app.allocation.crane_allocator import recommend_crane_for_ship
from app.allocation.fleet_allocator import (
    recommend_driver_for_truck,
    recommend_truck_for_job,
)
from app.allocation.models import AllocationRecommendation, WeightConfig
from app.allocation.warehouse_allocator import (
    recommend_dispatch_for_container,
    recommend_warehouse_for_container,
)
from app.recovery.delay_propagation import build_delay_ripple
from app.recovery.impact_analyzer import analyze_impact
from app.recovery.models import (
    DisruptionRecord,
    ProposedRecoveryAction,
    RecoveryPlan,
    RejectedAlternative,
)
from app.simulation.engine import PortSimulationEngine


class RecoveryPlanner:
    """Generates explainable heuristic recovery plans without mutating live state."""

    def __init__(self) -> None:
        self._plan_seq = 0
        self._act_seq = 0

    def _next_plan_id(self) -> str:
        self._plan_seq += 1
        return f"PLAN-{self._plan_seq:04d}"

    def _next_act_id(self) -> str:
        self._act_seq += 1
        return f"ACT-{self._act_seq:04d}"

    def build_plan(
        self,
        *,
        disruption: DisruptionRecord,
        engine: PortSimulationEngine,
        weights: WeightConfig,
    ) -> RecoveryPlan:
        t0 = time.perf_counter()
        clone = engine.clone()
        bundle = clone.bundle
        sim_time = clone.sim_time
        state_ver = clone.state_version

        ripple = build_delay_ripple(disruption, bundle, sim_time)
        impact = analyze_impact(disruption, ripple, bundle)

        proposed: list[ProposedRecoveryAction] = []
        rejected: list[RejectedAlternative] = []
        feasibility_checks: list[str] = []
        conflicts: list[str] = []
        trade_offs: list[str] = []

        dtype = disruption.disruption_type
        res_id = disruption.affected_resource_id

        if dtype in ("crane_failure", "resource_maintenance_conflict"):
            self._plan_crane_recovery(
                res_id=res_id,
                clone=clone,
                weights=weights,
                proposed=proposed,
                rejected=rejected,
                feasibility_checks=feasibility_checks,
                conflicts=conflicts,
                trade_offs=trade_offs,
            )

        elif dtype in ("berth_unavailable", "vessel_arrival_delay"):
            target_ships = list(disruption.affected_vessels)
            if not target_ships and disruption.affected_resource_kind == "ship":
                target_ships = [res_id]
            for sid in target_ships:
                self._plan_ship_berth_recovery(
                    ship_id=sid,
                    clone=clone,
                    weights=weights,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                    trade_offs=trade_offs,
                )

        elif dtype == "driver_unavailable":
            driver = next((d for d in bundle.drivers if d.id == res_id), None)
            target_truck_id = driver.assigned_vehicle_id if driver else None
            if target_truck_id:
                truck = next((t for t in bundle.trucks if t.id == target_truck_id), None)
                if truck is not None and not truck.maintenance:
                    rec = recommend_driver_for_truck(
                        rec_id="REC-PLAN",
                        task_id=f"RECOVER-DRV-{truck.id}",
                        task_label=f"Replacement driver for {truck.id}",
                        target_truck=truck,
                        drivers=bundle.drivers,
                        sim_time=sim_time,
                        state_version=state_ver,
                        weights=weights,
                    )
                    self._collect_from_rec(
                        rec,
                        reduction_min=round(disruption.estimated_delay_min * 0.8, 1),
                        manual_protected=("driver", truck.id) in clone.manual_assignments,
                        proposed=proposed,
                        rejected=rejected,
                        feasibility_checks=feasibility_checks,
                        conflicts=conflicts,
                    )
                    if rec.recommended is not None:
                        truck.driver_id = rec.recommended.resource_id
                        trade_offs.append(
                            f"Pairs {rec.recommended.resource_id} onto {truck.id}, "
                            "reducing reserve driver pool."
                        )

        elif dtype == "tractor_breakdown":
            # Replace broken tractor on impacted containers
            boxes = [
                c
                for c in bundle.containers
                if c.truck_id == res_id and c.status != "Delivered"
            ][:3]
            if not boxes and disruption.affected_containers:
                boxes = [
                    c for c in bundle.containers if c.id in disruption.affected_containers
                ][:2]
            active_jobs = deepcopy(clone.active_truck_jobs)
            for box in boxes:
                rec = recommend_truck_for_job(
                    rec_id="REC-PLAN",
                    task_id=f"RECOVER-TRK-{box.id}",
                    task_label=f"Replacement drayage for {box.id}",
                    target_id=box.id,
                    priority=box.priority,
                    trucks=bundle.trucks,
                    drivers=bundle.drivers,
                    active_truck_jobs=active_jobs,
                    sim_time=sim_time,
                    state_version=state_ver,
                    weights=weights,
                )
                self._collect_from_rec(
                    rec,
                    reduction_min=round(disruption.estimated_delay_min * 0.75, 1),
                    manual_protected=("truck", box.id) in clone.manual_assignments,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                )
                if rec.recommended is not None:
                    active_jobs[rec.recommended.resource_id] = {
                        "taskId": rec.task_id,
                        "taskLabel": rec.task_label,
                        "targetId": box.id,
                    }
                    trade_offs.append(
                        f"Reallocates tractor {rec.recommended.resource_id} to cover {box.id}."
                    )

        elif dtype == "warehouse_congestion":
            inbound = sorted(
                (
                    c
                    for c in bundle.containers
                    if c.warehouse_id == res_id and sim_time < c.timeline.yard_at
                ),
                key=lambda c: (0 if c.priority == "Critical" else 1, c.timeline.yard_at),
            )[:3]
            for box in inbound:
                other_whs = [w for w in bundle.warehouses if w.id != res_id]
                rec = recommend_warehouse_for_container(
                    rec_id="REC-PLAN",
                    task_id=f"RECOVER-WH-{box.id}",
                    task_label=f"Divert {box.id} from congested {res_id}",
                    container=box,
                    warehouses=other_whs or bundle.warehouses,
                    containers=bundle.containers,
                    sim_time=sim_time,
                    state_version=state_ver,
                    weights=weights,
                )
                self._collect_from_rec(
                    rec,
                    reduction_min=round(disruption.estimated_delay_min * 0.65, 1),
                    manual_protected=("warehouse", box.id) in clone.manual_assignments,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                )
                if rec.recommended is not None:
                    box.warehouse_id = rec.recommended.resource_id
                    trade_offs.append(
                        f"Diverting {box.id} to {rec.recommended.resource_id} "
                        "shifts yard transfer distance."
                    )

        elif dtype in (
            "container_processing_delay",
            "rail_departure_delay",
            "road_dispatch_congestion",
        ):
            # Prioritize Critical / High containers and seek feasible alternative dispatch slots
            candidates = sorted(
                (
                    c
                    for c in bundle.containers
                    if c.id in disruption.affected_containers and sim_time < c.timeline.deliver_at
                ),
                key=lambda c: (
                    0 if c.priority == "Critical" else 1 if c.priority == "High" else 2,
                    c.timeline.dispatch_at,
                ),
            )[:3]
            active_jobs = deepcopy(clone.active_truck_jobs)
            for box in candidates:
                rec = recommend_dispatch_for_container(
                    rec_id="REC-PLAN",
                    task_id=f"RECOVER-DISP-{box.id}",
                    task_label=f"Resequence {box.priority} dispatch for {box.id}",
                    container=box,
                    train=bundle.train,
                    trucks=bundle.trucks,
                    drivers=bundle.drivers,
                    active_truck_jobs=active_jobs,
                    sim_time=sim_time,
                    state_version=state_ver,
                    weights=weights,
                )
                self._collect_from_rec(
                    rec,
                    reduction_min=round(disruption.estimated_delay_min * 0.5, 1),
                    manual_protected=("dispatch", box.id) in clone.manual_assignments,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                )
                if rec.recommended is not None:
                    trade_offs.append(
                        f"Re-sequences {box.id} ({box.priority}) via {rec.recommended.resource_id}."
                    )

        before_delay = round(disruption.estimated_delay_min, 2)
        total_reduction = sum(a.estimated_delay_reduction_min for a in proposed if a.feasible)
        after_delay = round(max(0.0, before_delay - min(before_delay * 0.85, total_reduction)), 2)

        recoverable = len(proposed) > 0
        no_recovery_reason: str | None = None
        if not recoverable:
            no_recovery_reason = (
                "No feasible automated reassignment satisfies hard physical, maintenance, "
                "or capacity constraints under current port state."
            )
            if conflicts:
                no_recovery_reason += f" Conflicts: {'; '.join(conflicts[:3])}"
            recovery_score = 0.0
        else:
            delay_relief_ratio = (
                (before_delay - after_delay) / before_delay if before_delay > 0 else 1.0
            )
            mean_action_score = sum(a.score for a in proposed) / len(proposed)
            recovery_score = round(
                min(100.0, 0.5 * (delay_relief_ratio * 100.0) + 0.5 * mean_action_score),
                2,
            )

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        return RecoveryPlan(
            id=self._next_plan_id(),
            disruption_id=disruption.id,
            triggering_disruption=disruption,
            impact=impact,
            affected_operations=impact.affected_operations,
            proposed_actions=proposed,
            feasibility_checks=feasibility_checks
            or ["Evaluated against live resource constraints."],
            resource_conflicts=conflicts,
            estimated_delay_before_min=before_delay,
            estimated_delay_after_min=after_delay,
            recovery_score=recovery_score,
            trade_offs=trade_offs or ["No resource reassignments required or available."],
            rejected_alternatives=rejected,
            recoverable=recoverable,
            no_recovery_reason=no_recovery_reason,
            replanning_time_ms=elapsed_ms,
        )

    def _plan_crane_recovery(
        self,
        *,
        res_id: str,
        clone: PortSimulationEngine,
        weights: WeightConfig,
        proposed: list[ProposedRecoveryAction],
        rejected: list[RejectedAlternative],
        feasibility_checks: list[str],
        conflicts: list[str],
        trade_offs: list[str],
    ) -> None:
        crane = next((c for c in clone.bundle.cranes if c.id == res_id), None)
        if crane is None:
            conflicts.append(f"Crane {res_id} not found.")
            return

        ships_at_berth = [
            s
            for s in clone.bundle.ships
            if s.berth_id == crane.berth_id and s.status != "Completed"
        ]
        committed_cranes = deepcopy(clone.committed_crane_ship)
        for ship in ships_at_berth:
            # First look for another healthy crane on the same berth
            rec = recommend_crane_for_ship(
                rec_id="REC-PLAN",
                task_id=f"RECOVER-CRN-{ship.id}",
                task_label=f"Backup gantry assignment for {ship.name}",
                ship=ship,
                cranes=clone.bundle.cranes,
                berths=clone.bundle.berths,
                committed_crane_ship=committed_cranes,
                sim_time=clone.sim_time,
                state_version=clone.state_version,
                weights=weights,
            )
            if rec.recommended is not None:
                self._collect_from_rec(
                    rec,
                    reduction_min=16.0,
                    manual_protected=("crane", ship.id) in clone.manual_assignments,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                )
                committed_cranes[rec.recommended.resource_id] = ship.id
                trade_offs.append(
                    f"Single-gantry recovery on {crane.berth_id} keeps {ship.name} active."
                )
            elif ship.status in ("Scheduled", "Approaching", "Delayed"):
                # If no partner crane is free at this berth, check re-berthing before arrival
                self._plan_ship_berth_recovery(
                    ship_id=ship.id,
                    clone=clone,
                    weights=weights,
                    proposed=proposed,
                    rejected=rejected,
                    feasibility_checks=feasibility_checks,
                    conflicts=conflicts,
                    trade_offs=trade_offs,
                )
            else:
                conflicts.append(
                    f"No additional crane on {crane.berth_id} for alongside vessel {ship.id}."
                )
                for cand in rec.candidates:
                    if not cand.eligible:
                        rejected.append(
                            RejectedAlternative(
                                resource_kind="crane",
                                target_id=ship.id,
                                candidate_id=cand.resource_id,
                                reason=cand.rejected_reason or "Ineligible",
                            )
                        )

    def _plan_ship_berth_recovery(
        self,
        *,
        ship_id: str,
        clone: PortSimulationEngine,
        weights: WeightConfig,
        proposed: list[ProposedRecoveryAction],
        rejected: list[RejectedAlternative],
        feasibility_checks: list[str],
        conflicts: list[str],
        trade_offs: list[str],
    ) -> None:
        ship = next((s for s in clone.bundle.ships if s.id == ship_id), None)
        if ship is None:
            return
        alt_berths = [b for b in clone.bundle.berths if b.id != ship.berth_id]
        rec = recommend_berth_for_ship(
            rec_id="REC-PLAN",
            task_id=f"RECOVER-BERTH-{ship.id}",
            task_label=f"Re-berth {ship.name} away from {ship.berth_id}",
            ship=ship,
            berths=alt_berths,
            ships=clone.bundle.ships,
            cranes=clone.bundle.cranes,
            sim_time=clone.sim_time,
            state_version=clone.state_version,
            weights=weights,
        )
        self._collect_from_rec(
            rec,
            reduction_min=25.0,
            manual_protected=("berth", ship.id) in clone.manual_assignments,
            proposed=proposed,
            rejected=rejected,
            feasibility_checks=feasibility_checks,
            conflicts=conflicts,
        )
        if rec.recommended is not None:
            ship.berth_id = rec.recommended.resource_id
            trade_offs.append(
                f"Re-berthing {ship.name} to {rec.recommended.resource_id} avoids window blockage."
            )

    def _collect_from_rec(
        self,
        rec: AllocationRecommendation,
        *,
        reduction_min: float,
        manual_protected: bool,
        proposed: list[ProposedRecoveryAction],
        rejected: list[RejectedAlternative],
        feasibility_checks: list[str],
        conflicts: list[str],
    ) -> None:
        feasibility_checks.append(
            f"Evaluated {len(rec.candidates)} {rec.resource_kind} candidate(s) for {rec.target_id}."
        )
        for cand in rec.candidates:
            if not cand.eligible:
                rejected.append(
                    RejectedAlternative(
                        resource_kind=rec.resource_kind,
                        target_id=rec.target_id,
                        candidate_id=cand.resource_id,
                        reason=cand.rejected_reason or "Failed feasibility rules",
                    )
                )

        if rec.recommended is not None:
            proposed.append(
                ProposedRecoveryAction(
                    action_id=self._next_act_id(),
                    resource_kind=rec.resource_kind,
                    target_id=rec.target_id,
                    recommended_resource_id=rec.recommended.resource_id,
                    task_label=rec.task_label,
                    feasible=True,
                    score=rec.recommended.total_score,
                    estimated_delay_reduction_min=reduction_min,
                    explanation=rec.explanation,
                    manual_override_protected=manual_protected,
                )
            )
        else:
            conflicts.append(rec.explanation)
