"""Advisory and atomic automatic recovery execution with rollback protection."""

from __future__ import annotations

from copy import deepcopy

from fastapi import HTTPException

from app.allocation.models import AllocationCommitItem, AllocationCommitRequest
from app.allocation.service import AllocationService
from app.recovery.models import (
    DisruptionRecord,
    PlanExecutionSummary,
    ProposedRecoveryAction,
    RecoveryExecuteRequest,
    RecoveryExecutionRecord,
    RecoveryPlan,
)
from app.simulation.engine import PortSimulationEngine
from app.simulation.kpis import ACTIVE_SHIP_STATUSES


def summarize_engine_state(
    engine: PortSimulationEngine,
    estimated_delay_min: float,
) -> PlanExecutionSummary:
    b = engine.bundle
    mean_fill = (
        sum((w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 for w in b.warehouses)
        / max(1, len(b.warehouses))
    )
    return PlanExecutionSummary(
        active_ships=sum(1 for s in b.ships if s.status in ACTIVE_SHIP_STATUSES),
        available_berths=sum(1 for berth in b.berths if berth.status == "Available"),
        delayed_ships=sum(1 for s in b.ships if s.status == "Delayed"),
        working_cranes=sum(1 for c in b.cranes if c.status == "Working"),
        available_tractors=sum(
            1 for t in b.trucks if t.status == "Available" and not t.maintenance
        ),
        on_duty_drivers=sum(1 for d in b.drivers if d.status == "On Duty"),
        mean_warehouse_fill_pct=round(mean_fill, 2),
        estimated_delay_min=round(estimated_delay_min, 2),
    )


class RecoveryExecutor:
    """Executes recovery plans in advisory or atomic automatic mode."""

    def __init__(self) -> None:
        self._exec_seq = 0

    def _next_exec_id(self) -> str:
        self._exec_seq += 1
        return f"RECEX-{self._exec_seq:04d}"

    def execute(
        self,
        *,
        plan: RecoveryPlan,
        disruption: DisruptionRecord,
        req: RecoveryExecuteRequest,
        automatic_mode_enabled: bool,
        engine: PortSimulationEngine,
        allocator: AllocationService,
    ) -> RecoveryExecutionRecord:
        plan_a = summarize_engine_state(engine, plan.estimated_delay_before_min)

        if req.mode == "advisory":
            plan_b = plan_a.model_copy(
                update={"estimated_delay_min": plan.estimated_delay_after_min}
            )
            deltas = {
                "estimatedDelayMin": round(
                    plan_b.estimated_delay_min - plan_a.estimated_delay_min, 2
                )
            }
            return RecoveryExecutionRecord(
                id=self._next_exec_id(),
                plan_id=plan.id,
                disruption_id=disruption.id,
                mode="advisory",
                executed=False,
                actions_applied=[],
                actions_skipped=[
                    f"Advisory mode: {a.recommended_resource_id} → {a.target_id} recommended only"
                    for a in plan.proposed_actions
                ],
                rollback_triggered=False,
                plan_a=plan_a,
                plan_b=plan_b,
                kpi_deltas=deltas,
                sim_time=round(engine.sim_time, 4),
                explanation=(
                    "Advisory mode: plan evaluated without mutating live operational state."
                ),
            )

        # Automatic mode safety gate
        if not automatic_mode_enabled and not req.allow_automatic:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Automatic recovery mode is disabled by default. "
                    "Enable it via PUT /api/v1/recovery/config or set allowAutomatic=true."
                ),
            )

        # Filter feasible actions while respecting manual overrides
        to_apply: list[ProposedRecoveryAction] = []
        skipped: list[str] = []
        for action in plan.proposed_actions:
            if not action.feasible:
                skipped.append(f"{action.action_id}: infeasible")
                continue
            if (
                req.respect_manual_assignments
                and (action.resource_kind, action.target_id) in engine.manual_assignments
            ):
                skipped.append(
                    f"{action.action_id}: skipped to protect manual assignment on "
                    f"{action.resource_kind} {action.target_id}"
                )
                continue
            to_apply.append(action)

        if not to_apply:
            plan_b = plan_a.model_copy()
            return RecoveryExecutionRecord(
                id=self._next_exec_id(),
                plan_id=plan.id,
                disruption_id=disruption.id,
                mode="automatic",
                executed=False,
                actions_applied=[],
                actions_skipped=skipped or ["No eligible recovery actions available to apply."],
                rollback_triggered=False,
                plan_a=plan_a,
                plan_b=plan_b,
                kpi_deltas={"estimatedDelayMin": 0.0},
                sim_time=round(engine.sim_time, 4),
                explanation=(
                    plan.no_recovery_reason
                    or "Automatic execution skipped all actions due to constraints or manual locks."
                ),
            )

        # Snapshot pre-commit engine internals for atomic rollback safety
        snapshot_backup = engine.clone()
        applied: list[ProposedRecoveryAction] = []
        rollback_triggered = False

        try:
            commit_items = [
                AllocationCommitItem(
                    resource_kind=action.resource_kind,
                    target_id=action.target_id,
                    resource_id=action.recommended_resource_id,
                    task_label=f"Self-healing ({plan.id}): {action.task_label}",
                )
                for action in to_apply
            ]
            allocator.commit(AllocationCommitRequest(assignments=commit_items))
            applied = to_apply
            disruption.operational_status = (
                "resolved" if plan.estimated_delay_after_min <= 5.0 else "recovering"
            )
            engine.push_event(
                category="system",
                severity="success",
                title=f"Self-healing applied {len(applied)} action(s) for {disruption.id}",
                detail=(
                    f"Plan {plan.id} executed automatically; projected delay "
                    f"{plan.estimated_delay_before_min:.1f} -> "
                    f"{plan.estimated_delay_after_min:.1f} min."
                ),
                entity_id=disruption.affected_resource_id,
            )
        except Exception as exc:
            # Roll back completely to pre-recovery state
            rollback_triggered = True
            engine.bundle = snapshot_backup.bundle
            engine.committed_crane_ship = deepcopy(snapshot_backup.committed_crane_ship)
            engine.active_truck_jobs = deepcopy(snapshot_backup.active_truck_jobs)
            engine.state_version = snapshot_backup.state_version
            engine.events = snapshot_backup.events
            skipped.append(f"Transaction rolled back due to constraint conflict: {exc}")
            applied = []

        after_delay = (
            plan.estimated_delay_after_min if applied else plan.estimated_delay_before_min
        )
        plan_b = summarize_engine_state(engine, after_delay)
        deltas = {
            "estimatedDelayMin": round(
                plan_b.estimated_delay_min - plan_a.estimated_delay_min, 2
            ),
            "availableBerths": float(plan_b.available_berths - plan_a.available_berths),
            "workingCranes": float(plan_b.working_cranes - plan_a.working_cranes),
            "availableTractors": float(
                plan_b.available_tractors - plan_a.available_tractors
            ),
        }

        return RecoveryExecutionRecord(
            id=self._next_exec_id(),
            plan_id=plan.id,
            disruption_id=disruption.id,
            mode="automatic",
            executed=len(applied) > 0 and not rollback_triggered,
            actions_applied=applied,
            actions_skipped=skipped,
            rollback_triggered=rollback_triggered,
            plan_a=plan_a,
            plan_b=plan_b,
            kpi_deltas=deltas,
            sim_time=round(engine.sim_time, 4),
            explanation=(
                f"Executed {len(applied)} validated recovery action(s) atomically."
                if applied
                else "Automatic recovery rolled back or skipped due to constraint conflicts."
            ),
        )
