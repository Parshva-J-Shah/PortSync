"""Transparent, configurable 0–100 weighted scoring helper."""

from __future__ import annotations

from dataclasses import dataclass

from app.allocation.models import AllocationFactor, WeightConfig

FACTOR_META: tuple[tuple[str, str, str], ...] = (
    ("availability", "Availability", "availability"),
    ("proximity", "Proximity", "proximity"),
    ("health", "Resource health", "health"),
    ("operatingCondition", "Operating condition", "operating_condition"),
    ("priority", "Priority alignment", "priority"),
    ("capacitySuitability", "Capacity suitability", "capacity_suitability"),
    ("deadlineCompatibility", "Deadline compatibility", "deadline_compatibility"),
    ("workload", "Workload balance", "workload"),
)


@dataclass(frozen=True)
class RawFactorInput:
    """Normalized 0..1 measurement and human-readable value for one scoring dimension."""

    value: float
    actual_value: str
    explanation: str


def clamp01(val: float) -> float:
    return max(0.0, min(1.0, float(val)))


def normalize_weights(
    weights: WeightConfig,
    active_keys: tuple[str, ...] | None = None,
) -> dict[str, float]:
    """Normalize selected factor weights so they sum to 1.0."""
    raw: dict[str, float] = {}
    for key, _label, attr in FACTOR_META:
        if active_keys is not None and key not in active_keys:
            continue
        raw[key] = max(0.0, float(getattr(weights, attr)))

    total = sum(raw.values())
    if total <= 0.0:
        count = max(1, len(raw))
        return {k: 1.0 / count for k in raw}
    return {k: v / total for k, v in raw.items()}


def score_candidate(
    factor_inputs: dict[str, RawFactorInput],
    weights: WeightConfig,
) -> tuple[float, list[AllocationFactor]]:
    """Compute weighted 0..100 score and per-factor breakdown."""
    active_keys = tuple(factor_inputs.keys())
    norm_weights = normalize_weights(weights, active_keys=active_keys)

    factors: list[AllocationFactor] = []
    total_points = 0.0
    for key, label, _attr in FACTOR_META:
        if key not in factor_inputs:
            continue
        item = factor_inputs[key]
        val = clamp01(item.value)
        w = norm_weights[key]
        points = round(val * w * 100.0, 2)
        total_points += points
        factors.append(
            AllocationFactor(
                key=key,
                label=label,
                actual_value=item.actual_value,
                value=round(val, 4),
                weight=round(w, 4),
                points=points,
                explanation=item.explanation,
            )
        )

    total_score = round(min(100.0, max(0.0, total_points)), 2)
    return total_score, factors
