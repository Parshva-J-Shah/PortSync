"""Coordinated Phase 6 self-healing service: detection, planning, execution, ripple, what-if."""

from __future__ import annotations

from fastapi import HTTPException

from app.allocation.service import AllocationService
from app.db.repository import SimulationRepository
from app.recovery.delay_propagation import build_delay_ripple
from app.recovery.disruption_detector import DisruptionDetector, apply_disruption_to_engine
from app.recovery.models import (
    DelayRippleResponse,
    DetectDisruptionsRequest,
    DetectDisruptionsResponse,
    DisruptionDetailResponse,
    DisruptionListResponse,
    DisruptionRecord,
    RecoveryConfigResponse,
    RecoveryExecuteRequest,
    RecoveryExecutionRecord,
    RecoveryHistoryResponse,
    RecoveryPlan,
    RecoveryPlanRequest,
    WhatIfMetrics,
    WhatIfScenarioRequest,
    WhatIfScenarioResponse,
)
from app.recovery.recovery_executor import RecoveryExecutor
from app.recovery.recovery_planner import RecoveryPlanner
from app.simulation.engine import PortSimulationEngine
from app.simulation.kpis import compute_kpis


class RecoveryService:
    """Orchestrates disruption detection, delay propagation, planning, execution, and what-if."""

    def __init__(
        self,
        engine: PortSimulationEngine,
        allocator: AllocationService,
        repo: SimulationRepository,
    ) -> None:
        self.engine = engine
        self.allocator = allocator
        self.repo = repo
        self.detector = DisruptionDetector()
        self.planner = RecoveryPlanner()
        self.executor = RecoveryExecutor()
        self.automatic_mode_enabled: bool = False
        self._disruptions: dict[str, DisruptionRecord] = {}
        self._plans: dict[str, RecoveryPlan] = {}
        self._whatif_seq = 0

    def reset_session_state(self) -> None:
        self.automatic_mode_enabled = False
        self._disruptions.clear()
        self._plans.clear()
        self.repo.clear_recovery_session(self.engine.session_id)

    def get_config(self) -> RecoveryConfigResponse:
        return RecoveryConfigResponse(automatic_mode_enabled=self.automatic_mode_enabled)

    def set_automatic_mode(self, enabled: bool) -> RecoveryConfigResponse:
        self.automatic_mode_enabled = enabled
        return self.get_config()

    def detect_disruptions(
        self, req: DetectDisruptionsRequest | None = None
    ) -> DetectDisruptionsResponse:
        if req is not None and req.inject is not None:
            apply_disruption_to_engine(self.engine, req.inject)

        newly, updated = self.detector.detect(
            self.engine.bundle,
            self.engine.sim_time,
            self._disruptions,
            road_congestion_factor=self.engine.road_congestion_factor,
        )
        self._disruptions = updated
        for rec in self._disruptions.values():
            self.repo.upsert_disruption(
                session_id=self.engine.session_id,
                disruption_id=rec.id,
                dedupe_key=rec.dedupe_key,
                disruption_type=rec.disruption_type,
                severity=rec.severity,
                affected_resource_id=rec.affected_resource_id,
                operational_status=rec.operational_status,
                detected_at=rec.detected_at,
                payload=rec.model_dump(by_alias=True),
            )

        active = [
            d for d in self._disruptions.values() if d.operational_status != "resolved"
        ]
        active.sort(key=lambda d: (0 if d.severity == "critical" else 1, -d.detected_at, d.id))
        return DetectDisruptionsResponse(
            sim_time=round(self.engine.sim_time, 4),
            newly_detected=newly,
            active_disruptions=active,
            total_active=len(active),
        )

    def list_disruptions(self) -> DisruptionListResponse:
        if not self._disruptions:
            self.detect_disruptions()
        items = sorted(
            self._disruptions.values(),
            key=lambda d: (0 if d.operational_status == "active" else 1, -d.detected_at, d.id),
        )
        return DisruptionListResponse(
            sim_time=round(self.engine.sim_time, 4),
            disruptions=items,
        )

    def get_disruption(self, disruption_id: str) -> DisruptionRecord:
        if not self._disruptions:
            self.detect_disruptions()
        found = next(
            (d for d in self._disruptions.values() if d.id == disruption_id),
            None,
        )
        if found is None:
            raise HTTPException(
                status_code=404,
                detail=f"Disruption {disruption_id} not found.",
            )
        return found

    def get_disruption_detail(self, disruption_id: str) -> DisruptionDetailResponse:
        disruption = self.get_disruption(disruption_id)
        ripple = build_delay_ripple(disruption, self.engine.bundle, self.engine.sim_time)
        plan = next(
            (p for p in reversed(list(self._plans.values())) if p.disruption_id == disruption_id),
            None,
        )
        if plan is None:
            plan = self.planner.build_plan(
                disruption=disruption,
                engine=self.engine,
                weights=self.allocator.get_weights(),
            )
            self._plans[plan.id] = plan

        return DisruptionDetailResponse(
            disruption=disruption,
            impact=plan.impact,
            delay_ripple=ripple,
            latest_plan=plan,
        )

    def plan_recovery(self, req: RecoveryPlanRequest) -> RecoveryPlan:
        injected_key: str | None = None
        if req.inject is not None:
            self.detect_disruptions(DetectDisruptionsRequest(inject=req.inject))
            injected_key = f"{req.inject.disruption_type}:{req.inject.target_id}"

        if req.disruption_id is not None:
            disruption = self.get_disruption(req.disruption_id)
        elif injected_key is not None and injected_key in self._disruptions:
            disruption = self._disruptions[injected_key]
        else:
            active = self.detect_disruptions().active_disruptions
            if not active:
                raise HTTPException(
                    status_code=404,
                    detail="No active operational disruptions detected to plan against.",
                )
            disruption = active[0]

        plan = self.planner.build_plan(
            disruption=disruption,
            engine=self.engine,
            weights=self.allocator.get_weights(),
        )
        self._plans[plan.id] = plan
        return plan

    def execute_recovery(self, req: RecoveryExecuteRequest) -> RecoveryExecutionRecord:
        if req.plan_id is not None:
            plan = self._plans.get(req.plan_id)
            if plan is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Recovery plan {req.plan_id} not found.",
                )
            disruption = self.get_disruption(plan.disruption_id)
        else:
            plan = self.plan_recovery(RecoveryPlanRequest(disruption_id=req.disruption_id))
            disruption = self.get_disruption(plan.disruption_id)

        record = self.executor.execute(
            plan=plan,
            disruption=disruption,
            req=req,
            automatic_mode_enabled=self.automatic_mode_enabled,
            engine=self.engine,
            allocator=self.allocator,
        )

        # Persist disruption update & recovery history
        self._disruptions[disruption.dedupe_key] = disruption
        self.repo.upsert_disruption(
            session_id=self.engine.session_id,
            disruption_id=disruption.id,
            dedupe_key=disruption.dedupe_key,
            disruption_type=disruption.disruption_type,
            severity=disruption.severity,
            affected_resource_id=disruption.affected_resource_id,
            operational_status=disruption.operational_status,
            detected_at=disruption.detected_at,
            payload=disruption.model_dump(by_alias=True),
        )
        self.repo.save_recovery_execution(
            session_id=self.engine.session_id,
            execution_id=record.id,
            disruption_id=record.disruption_id,
            plan_id=record.plan_id,
            mode=record.mode,
            executed=record.executed,
            sim_time=record.sim_time,
            payload=record.model_dump(by_alias=True),
        )
        return record

    def get_delay_ripple(self, disruption_id: str | None = None) -> DelayRippleResponse:
        if disruption_id is not None:
            disruption = self.get_disruption(disruption_id)
        else:
            active = self.detect_disruptions().active_disruptions
            if not active:
                raise HTTPException(
                    status_code=404,
                    detail="No active disruption available for delay ripple analysis.",
                )
            disruption = active[0]

        return build_delay_ripple(disruption, self.engine.bundle, self.engine.sim_time)

    def get_history(self, limit: int = 100) -> RecoveryHistoryResponse:
        rows = self.repo.list_recovery_history(self.engine.session_id, limit=limit)
        items = [RecoveryExecutionRecord.model_validate(r) for r in rows]
        return RecoveryHistoryResponse(count=len(items), history=items)

    def run_what_if(self, req: WhatIfScenarioRequest) -> WhatIfScenarioResponse:
        """Clone live simulation and run isolated baseline vs disrupted vs recovered comparison."""
        self._whatif_seq += 1
        scenario_id = f"WHATIF-{self._whatif_seq:04d}"
        horizon = float(req.horizon_minutes)

        # 1. Baseline isolated run (no hypothetical disruption)
        baseline_eng = self.engine.clone()
        self._advance_isolated(baseline_eng, horizon)
        baseline_metrics = self._extract_metrics(baseline_eng)

        # 2. Disrupted isolated run (same initial state + hypothetical disruption)
        disrupted_eng = self.engine.clone()
        apply_disruption_to_engine(disrupted_eng, req.disruption)
        local_detector = DisruptionDetector()
        newly, _ = local_detector.detect(
            disrupted_eng.bundle,
            disrupted_eng.sim_time,
            {},
            road_congestion_factor=disrupted_eng.road_congestion_factor,
        )
        target_disruption = next(
            (
                d
                for d in newly
                if d.disruption_type == req.disruption.disruption_type
                and d.affected_resource_id == req.disruption.target_id
            ),
            newly[0]
            if newly
            else DisruptionRecord(
                id="DIS-WHATIF",
                disruption_type=req.disruption.disruption_type,
                severity=req.disruption.severity or "warning",
                affected_resource_id=req.disruption.target_id,
                affected_resource_kind="resource",
                detected_at=round(disrupted_eng.sim_time, 4),
                description=(
                    f"Hypothetical {req.disruption.disruption_type} on {req.disruption.target_id}"
                ),
                dedupe_key=f"{req.disruption.disruption_type}:{req.disruption.target_id}",
                estimated_delay_min=req.disruption.delay_minutes,
            ),
        )

        # Build recovery plan & ripple at disruption onset
        ripple = build_delay_ripple(target_disruption, disrupted_eng.bundle, disrupted_eng.sim_time)
        recovery_plan = self.planner.build_plan(
            disruption=target_disruption,
            engine=disrupted_eng,
            weights=self.allocator.get_weights(),
        )

        # Clone before stepping disrupted_eng so recovered branch starts from exact onset
        recovered_eng = disrupted_eng.clone() if req.apply_recovery else None

        self._advance_isolated(disrupted_eng, horizon)
        disrupted_metrics = self._extract_metrics(disrupted_eng)
        deltas_disrupted = self._metric_deltas(disrupted_metrics, baseline_metrics)

        recovered_metrics: WhatIfMetrics | None = None
        deltas_recovered: dict[str, float] | None = None
        if recovered_eng is not None:
            for action in recovery_plan.proposed_actions:
                if not action.feasible:
                    continue
                try:
                    if action.resource_kind == "berth":
                        recovered_eng.assign_ship_berth(
                            action.target_id, action.recommended_resource_id
                        )
                    elif action.resource_kind == "crane":
                        recovered_eng.assign_crane_ship(
                            action.recommended_resource_id, action.target_id
                        )
                    elif action.resource_kind == "driver":
                        recovered_eng.assign_driver_truck(
                            action.recommended_resource_id, action.target_id
                        )
                    elif action.resource_kind == "truck":
                        recovered_eng.assign_truck_job(
                            action.recommended_resource_id,
                            action.action_id,
                            action.target_id,
                            action.task_label,
                        )
                    elif action.resource_kind == "warehouse":
                        recovered_eng.assign_container_warehouse(
                            action.target_id, action.recommended_resource_id
                        )
                    elif action.resource_kind == "dispatch":
                        recovered_eng.assign_container_dispatch(
                            action.target_id, action.recommended_resource_id
                        )
                except Exception:
                    continue
            self._advance_isolated(recovered_eng, horizon)
            recovered_metrics = self._extract_metrics(recovered_eng)
            deltas_recovered = self._metric_deltas(recovered_metrics, disrupted_metrics)

        return WhatIfScenarioResponse(
            scenario_id=scenario_id,
            horizon_minutes=horizon,
            disruption_tested=target_disruption,
            baseline_metrics=baseline_metrics,
            disrupted_metrics=disrupted_metrics,
            recovered_metrics=recovered_metrics,
            metric_deltas_disrupted_vs_baseline=deltas_disrupted,
            metric_deltas_recovered_vs_disrupted=deltas_recovered,
            recovery_plan=recovery_plan,
            delay_ripple=ripple,
        )

    @staticmethod
    def _advance_isolated(eng: PortSimulationEngine, horizon: float) -> None:
        step_size = 1.0
        remaining = horizon
        while remaining > 1e-6:
            chunk = min(step_size, remaining)
            eng.step(chunk)
            remaining -= chunk

    @staticmethod
    def _extract_metrics(eng: PortSimulationEngine) -> WhatIfMetrics:
        kpis = compute_kpis(eng.bundle, eng.sim_time, eng.accrual)
        return WhatIfMetrics(
            sim_time=round(eng.sim_time, 2),
            active_ships=kpis.active_ships,
            delayed_ships=sum(1 for s in eng.bundle.ships if s.status == "Delayed"),
            avg_turnaround_min=kpis.avg_turnaround,
            avg_container_wait_min=kpis.avg_container_wait,
            throughput_teu=kpis.throughput_teu,
            crane_utilization_pct=kpis.crane_utilization,
            warehouse_occupancy_pct=kpis.warehouse_occupancy,
            health_score=kpis.health_score,
        )

    @staticmethod
    def _metric_deltas(a: WhatIfMetrics, b: WhatIfMetrics) -> dict[str, float]:
        return {
            "delayedShips": float(a.delayed_ships - b.delayed_ships),
            "avgTurnaroundMin": round(a.avg_turnaround_min - b.avg_turnaround_min, 2),
            "avgContainerWaitMin": round(a.avg_container_wait_min - b.avg_container_wait_min, 2),
            "throughputTEU": float(a.throughput_teu - b.throughput_teu),
            "craneUtilizationPct": round(a.crane_utilization_pct - b.crane_utilization_pct, 2),
            "warehouseOccupancyPct": round(
                a.warehouse_occupancy_pct - b.warehouse_occupancy_pct, 2
            ),
            "healthScore": round(a.health_score - b.health_score, 2),
        }
