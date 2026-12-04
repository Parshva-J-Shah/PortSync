"""Pydantic v2 schemas for Phase 6 disruption detection, delay ripple, recovery, and what-if."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from app.allocation.models import AllocationResourceKind
from app.schemas.common import CamelModel, SimSource

DisruptionType = Literal[
    "vessel_arrival_delay",
    "berth_unavailable",
    "crane_failure",
    "tractor_breakdown",
    "driver_unavailable",
    "warehouse_congestion",
    "container_processing_delay",
    "rail_departure_delay",
    "road_dispatch_congestion",
    "resource_maintenance_conflict",
]

DisruptionSeverity = Literal["critical", "warning", "info"]
DisruptionOperationalStatus = Literal["active", "recovering", "resolved"]
RecoveryMode = Literal["advisory", "automatic"]


class DisruptionRecord(CamelModel):
    id: str
    disruption_type: DisruptionType
    severity: DisruptionSeverity
    affected_resource_id: str
    affected_resource_kind: str
    affected_vessels: list[str] = Field(default_factory=list)
    affected_containers: list[str] = Field(default_factory=list)
    detected_at: float
    description: str
    operational_status: DisruptionOperationalStatus = "active"
    dedupe_key: str
    estimated_delay_min: float = 0.0
    source: SimSource = "SIMULATED"


class DisruptionInjectRequest(CamelModel):
    disruption_type: DisruptionType
    target_id: str
    delay_minutes: float = Field(default=35.0, ge=1.0, le=480.0)
    severity: DisruptionSeverity | None = None
    reason: str | None = None


class DetectDisruptionsRequest(CamelModel):
    inject: DisruptionInjectRequest | None = None


class DetectDisruptionsResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    newly_detected: list[DisruptionRecord]
    active_disruptions: list[DisruptionRecord]
    total_active: int


class DisruptionListResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    disruptions: list[DisruptionRecord]


class DependencyNode(CamelModel):
    id: str
    kind: str
    label: str
    status: str
    estimated_delay_min: float = 0.0
    is_root: bool = False
    is_critical_path: bool = False


class DependencyEdge(CamelModel):
    source_id: str
    target_id: str
    relationship: str
    propagated_delay_min: float = 0.0
    is_critical_path: bool = False


class RippleStep(CamelModel):
    step_order: int
    entity_kind: str
    entity_id: str
    operation: str
    estimated_delay_min: float
    severity: DisruptionSeverity
    is_critical_path: bool
    calculation_formula: str
    assumptions: str
    recovery_action_applied: str | None = None
    remaining_impact_min: float = 0.0


class DelayRippleResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    root_disruption: DisruptionRecord
    nodes: list[DependencyNode]
    edges: list[DependencyEdge]
    affected_chain: list[RippleStep]
    total_propagated_delay_min: float
    critical_path: list[str]
    remaining_unresolved_impact_min: float


class ImpactSummary(CamelModel):
    ship_turnaround_delta_min: float
    berth_availability_delta: int
    crane_productivity_delta_pct: float
    tractor_availability_delta: int
    driver_availability_delta: int
    container_wait_delta_min: float
    warehouse_occupancy_delta_pct: float
    dispatch_deadline_risks: int
    affected_operations: list[str]
    assumptions: list[str]


class ProposedRecoveryAction(CamelModel):
    action_id: str
    resource_kind: AllocationResourceKind
    target_id: str
    recommended_resource_id: str
    task_label: str
    feasible: bool
    score: float = Field(ge=0.0, le=100.0)
    estimated_delay_reduction_min: float = 0.0
    explanation: str
    manual_override_protected: bool = False


class RejectedAlternative(CamelModel):
    resource_kind: str
    target_id: str
    candidate_id: str
    reason: str


class RecoveryPlan(CamelModel):
    id: str
    disruption_id: str
    triggering_disruption: DisruptionRecord
    impact: ImpactSummary
    affected_operations: list[str]
    proposed_actions: list[ProposedRecoveryAction]
    feasibility_checks: list[str]
    resource_conflicts: list[str]
    estimated_delay_before_min: float
    estimated_delay_after_min: float
    recovery_score: float = Field(ge=0.0, le=100.0)
    trade_offs: list[str]
    rejected_alternatives: list[RejectedAlternative]
    recoverable: bool
    no_recovery_reason: str | None = None
    replanning_time_ms: float
    methodology_note: str = (
        "Heuristic constraint-aware recovery plan built over allocation engine; "
        "estimates are simulated projections, not observed port delays."
    )
    source: SimSource = "SIMULATED"


class RecoveryPlanRequest(CamelModel):
    disruption_id: str | None = None
    inject: DisruptionInjectRequest | None = None


class PlanExecutionSummary(CamelModel):
    active_ships: int
    available_berths: int
    delayed_ships: int
    working_cranes: int
    available_tractors: int
    on_duty_drivers: int
    mean_warehouse_fill_pct: float
    estimated_delay_min: float


class RecoveryExecuteRequest(CamelModel):
    disruption_id: str | None = None
    plan_id: str | None = None
    mode: RecoveryMode = "advisory"
    allow_automatic: bool = False
    respect_manual_assignments: bool = True


class RecoveryExecutionRecord(CamelModel):
    id: str
    plan_id: str
    disruption_id: str
    mode: RecoveryMode
    executed: bool
    actions_applied: list[ProposedRecoveryAction] = Field(default_factory=list)
    actions_skipped: list[str] = Field(default_factory=list)
    rollback_triggered: bool = False
    plan_a: PlanExecutionSummary
    plan_b: PlanExecutionSummary
    kpi_deltas: dict[str, float] = Field(default_factory=dict)
    sim_time: float
    explanation: str
    source: SimSource = "SIMULATED"


class RecoveryHistoryResponse(CamelModel):
    source: SimSource = "SIMULATED"
    count: int
    history: list[RecoveryExecutionRecord]


class WhatIfScenarioRequest(CamelModel):
    disruption: DisruptionInjectRequest
    horizon_minutes: float = Field(default=60.0, ge=5.0, le=480.0)
    apply_recovery: bool = True


class WhatIfMetrics(CamelModel):
    sim_time: float
    active_ships: int
    delayed_ships: int
    avg_turnaround_min: float
    avg_container_wait_min: float
    throughput_teu: int
    crane_utilization_pct: float
    warehouse_occupancy_pct: float
    health_score: float


class WhatIfScenarioResponse(CamelModel):
    source: SimSource = "SIMULATED"
    scenario_id: str
    isolated: Literal[True] = True
    live_state_mutated: Literal[False] = False
    horizon_minutes: float
    disruption_tested: DisruptionRecord
    baseline_metrics: WhatIfMetrics
    disrupted_metrics: WhatIfMetrics
    recovered_metrics: WhatIfMetrics | None = None
    metric_deltas_disrupted_vs_baseline: dict[str, float]
    metric_deltas_recovered_vs_disrupted: dict[str, float] | None = None
    recovery_plan: RecoveryPlan
    delay_ripple: DelayRippleResponse


class RecoveryConfigModel(CamelModel):
    automatic_mode_enabled: bool = False


class RecoveryConfigResponse(CamelModel):
    source: SimSource = "SIMULATED"
    automatic_mode_enabled: bool


class DisruptionDetailResponse(CamelModel):
    source: SimSource = "SIMULATED"
    disruption: DisruptionRecord
    impact: ImpactSummary
    delay_ripple: DelayRippleResponse
    latest_plan: RecoveryPlan | None = None
    raw_extra: dict[str, Any] = Field(default_factory=dict)
