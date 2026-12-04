"""Operational impact analysis over a disruption and its dependency ripple."""

from __future__ import annotations

from app.recovery.models import DelayRippleResponse, DisruptionRecord, ImpactSummary
from app.simulation.scenario import ScenarioBundle


def analyze_impact(
    disruption: DisruptionRecord,
    ripple: DelayRippleResponse,
    bundle: ScenarioBundle,
) -> ImpactSummary:
    """Compute traceable simulated impact metrics across port subsystems."""
    dtype = disruption.disruption_type
    base_delay = disruption.estimated_delay_min

    ship_turnaround_delta = (
        round(ripple.total_propagated_delay_min * 0.75, 2)
        if disruption.affected_vessels
        else 0.0
    )
    berth_delta = -1 if dtype == "berth_unavailable" else 0

    total_cranes = max(1, len(bundle.cranes))
    crane_prod_delta = (
        round(-100.0 / total_cranes, 2)
        if dtype in ("crane_failure", "resource_maintenance_conflict")
        else 0.0
    )

    tractor_delta = -1 if dtype == "tractor_breakdown" else 0
    driver_delta = -1 if dtype == "driver_unavailable" else 0
    container_wait_delta = (
        round(base_delay * 0.65, 2) if disruption.affected_containers else 0.0
    )

    wh_occ_delta = 0.0
    if dtype == "warehouse_congestion":
        wh = next(
            (w for w in bundle.warehouses if w.id == disruption.affected_resource_id),
            None,
        )
        if wh is not None:
            fill = (wh.occupancy_teu / max(1, wh.capacity_teu)) * 100.0
            wh_occ_delta = round(max(0.0, fill - wh.congestion_threshold), 2)

    dispatch_risks = len(disruption.affected_containers)
    affected_ops = sorted({step.operation for step in ripple.affected_chain})
    assumptions = [
        "Simulated impact projection only; not an observed real-world delay.",
        "Crane productivity drop assumes uniform 0.9 moves/min per operable STS gantry.",
        "Container wait impact reflects simulated queue/transfer lag across tracked boxes.",
    ]

    return ImpactSummary(
        ship_turnaround_delta_min=ship_turnaround_delta,
        berth_availability_delta=berth_delta,
        crane_productivity_delta_pct=crane_prod_delta,
        tractor_availability_delta=tractor_delta,
        driver_availability_delta=driver_delta,
        container_wait_delta_min=container_wait_delta,
        warehouse_occupancy_delta_pct=wh_occ_delta,
        dispatch_deadline_risks=dispatch_risks,
        affected_operations=affected_ops,
        assumptions=assumptions,
    )
