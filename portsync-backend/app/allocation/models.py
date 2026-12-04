"""Domain models and API schemas for Phase 5 explainable allocation."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from app.schemas.common import CamelModel, SimSource

AllocationResourceKind = Literal[
    "berth",
    "crane",
    "truck",
    "driver",
    "warehouse",
    "dispatch",
]
DecisionOutcome = Literal["committed", "rejected"]


class WeightConfig(CamelModel):
    """Configurable weights for heuristic scoring (auto-normalized per evaluation)."""

    availability: float = Field(default=0.20, ge=0.0, le=10.0)
    proximity: float = Field(default=0.15, ge=0.0, le=10.0)
    health: float = Field(default=0.15, ge=0.0, le=10.0)
    operating_condition: float = Field(default=0.10, ge=0.0, le=10.0)
    priority: float = Field(default=0.12, ge=0.0, le=10.0)
    capacity_suitability: float = Field(default=0.12, ge=0.0, le=10.0)
    deadline_compatibility: float = Field(default=0.08, ge=0.0, le=10.0)
    workload: float = Field(default=0.08, ge=0.0, le=10.0)


class AllocationFactor(CamelModel):
    """Single explainable scoring dimension for a candidate resource."""

    key: str
    label: str
    actual_value: str
    value: float = Field(ge=0.0, le=1.0, description="Normalised 0..1 score before weighting")
    weight: float = Field(ge=0.0, le=1.0, description="Normalised weight applied to this factor")
    points: float = Field(ge=0.0, le=100.0, description="Points added on 0..100 scale")
    explanation: str


class AllocationCandidate(CamelModel):
    """Evaluated candidate resource with feasibility and score breakdown."""

    resource_id: str
    resource_label: str
    total_score: float = Field(ge=0.0, le=100.0)
    eligible: bool
    rejected_reason: str | None = None
    rejected_reasons: list[str] = Field(default_factory=list)
    estimated_wait_min: float | None = None
    factors: list[AllocationFactor] = Field(default_factory=list)


class AllocationRecommendation(CamelModel):
    """Explainable heuristic recommendation for a single operational task."""

    id: str
    task_id: str
    task_label: str
    resource_kind: AllocationResourceKind
    target_id: str
    feasible: bool
    recommended: AllocationCandidate | None = None
    alternatives: list[AllocationCandidate] = Field(default_factory=list)
    candidates: list[AllocationCandidate] = Field(default_factory=list)
    estimated_wait_min: float | None = None
    explanation: str
    methodology_note: str = (
        "Constraint-aware weighted heuristic (0–100 score). "
        "Does not claim mathematical global optimality."
    )
    decision_time_ms: float
    created_at: float
    state_version: int
    committed: bool = False
    source: SimSource = "SIMULATED"


class AllocationPreviewRequest(CamelModel):
    """Request to compute allocation recommendations without mutating state."""

    resource_kind: AllocationResourceKind | None = None
    target_id: str | None = None
    task_id: str | None = None
    task_label: str | None = None
    weights: WeightConfig | None = None


class AllocationPreviewResponse(CamelModel):
    """Preview response containing one or more side-effect-free recommendations."""

    source: SimSource = "SIMULATED"
    sim_time: float
    state_version: int
    preview_only: Literal[True] = True
    weights_used: WeightConfig
    recommendations: list[AllocationRecommendation]


class AllocationCommitItem(CamelModel):
    """Single assignment to validate and commit."""

    recommendation_id: str | None = None
    resource_kind: AllocationResourceKind | None = None
    target_id: str | None = None
    resource_id: str | None = None
    task_label: str | None = None


class AllocationCommitRequest(CamelModel):
    """Commit a single recommendation or a batch of assignments atomically."""

    recommendation_id: str | None = None
    resource_kind: AllocationResourceKind | None = None
    target_id: str | None = None
    resource_id: str | None = None
    task_label: str | None = None
    assignments: list[AllocationCommitItem] = Field(default_factory=list)


class AllocationDecisionRecord(CamelModel):
    """Persisted audit record for a committed or rejected allocation decision."""

    id: str
    recommendation_id: str | None = None
    resource_kind: AllocationResourceKind
    target_id: str
    resource_id: str
    task_label: str
    outcome: DecisionOutcome
    total_score: float
    explanation: str
    rejected_reason: str | None = None
    sim_time: float
    source: SimSource = "SIMULATED"


class AllocationCommitResponse(CamelModel):
    """Response after committing feasible allocation decision(s)."""

    source: SimSource = "SIMULATED"
    sim_time: float
    state_version: int
    committed: list[AllocationDecisionRecord]
    updated_entities: dict[str, Any] = Field(default_factory=dict)


class AllocationOverviewItem(CamelModel):
    """Snapshot summary of a live resource pairing."""

    resource_kind: AllocationResourceKind
    resource_id: str
    target_id: str | None = None
    label: str
    status: str
    detail: str


class AllocationOverviewResponse(CamelModel):
    """Current allocation overview across ships/berths, cranes, fleet, and warehouses."""

    source: SimSource = "SIMULATED"
    sim_time: float
    state_version: int
    weights: WeightConfig
    berth_assignments: list[AllocationOverviewItem]
    crane_assignments: list[AllocationOverviewItem]
    fleet_assignments: list[AllocationOverviewItem]
    warehouse_allocations: list[AllocationOverviewItem]
    dispatch_slots: list[AllocationOverviewItem]


class AllocationHistoryResponse(CamelModel):
    """Persisted allocation decision history."""

    source: SimSource = "SIMULATED"
    count: int
    history: list[AllocationDecisionRecord]


class WeightUpdateResponse(CamelModel):
    source: SimSource = "SIMULATED"
    weights: WeightConfig
