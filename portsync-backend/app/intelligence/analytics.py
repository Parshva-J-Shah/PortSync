"""Operational analytics aggregation backed strictly by recorded simulation telemetry."""

from __future__ import annotations

from app.db.repository import SimulationRepository
from app.recovery.models import DisruptionRecord, RecoveryExecutionRecord
from app.schemas.common import CamelModel, SimSource
from app.simulation.engine import PortSimulationEngine, format_sim_clock
from app.simulation.kpis import (
    AnalyticsSample,
    compute_kpis,
    dock_occupancy_pct,
    vehicle_utilization_pct,
)


class ThroughputPoint(CamelModel):
    t: float
    clock: str
    throughput_teu: int
    avg_turnaround_min: float
    avg_container_wait_min: float


class UtilizationSeriesPoint(CamelModel):
    t: float
    clock: str
    crane_utilization_pct: float
    vehicle_utilization_pct: float
    dock_occupancy_pct: float
    warehouse_occupancy_pct: float
    health_score: float


class ShipTurnaroundEntry(CamelModel):
    ship_id: str
    name: str
    status: str
    berth_id: str | None = None
    scheduled_duration_min: float
    actual_turnaround_min: float | None = None
    delay_min: float
    completed: bool


class ShipTurnaroundSummary(CamelModel):
    completed_count: int
    mean_turnaround_min: float | None = None
    min_turnaround_min: float | None = None
    max_turnaround_min: float | None = None
    vessels: list[ShipTurnaroundEntry]


class ResourceUtilizationBreakdown(CamelModel):
    berths: list[dict[str, object]]
    cranes: list[dict[str, object]]
    fleet: list[dict[str, object]]
    warehouses: list[dict[str, object]]


class ContainerDwellSummary(CamelModel):
    total_containers: int
    delayed_count: int
    delayed_pct: float
    status_counts: dict[str, int]
    mean_queue_wait_min: float
    max_queue_wait_min: float
    mean_yard_dwell_min: float


class DelayCauseItem(CamelModel):
    cause: str
    category: str
    affected_count: int
    estimated_delay_min: float


class RecoveryEffectivenessSummary(CamelModel):
    insufficient_data: bool
    insufficient_reason: str | None = None
    total_plans_logged: int
    executed_count: int
    advisory_count: int
    rollback_count: int
    action_success_rate_pct: float | None = None
    mean_estimated_delay_saved_min: float | None = None


class AnalyticsResponse(CamelModel):
    sim_time: float
    sim_clock: str
    sample_count: int
    insufficient_data: bool
    insufficient_data_reason: str | None = None
    insufficient_history_metrics: list[str]
    current_kpis: dict[str, object]
    throughput_over_time: list[ThroughputPoint]
    utilization_time_series: list[UtilizationSeriesPoint]
    ship_turnaround_distribution: ShipTurnaroundSummary
    resource_utilization: ResourceUtilizationBreakdown
    container_dwell: ContainerDwellSummary
    delay_causes: list[DelayCauseItem]
    recovery_effectiveness: RecoveryEffectivenessSummary
    source: SimSource = "SIMULATED"


class AnalyticsService:
    """Computes verifiable operational analytics from observed engine & SQLite history."""

    def __init__(self, engine: PortSimulationEngine, repo: SimulationRepository) -> None:
        self.engine = engine
        self.repo = repo

    def get_analytics(
        self,
        *,
        limit_samples: int = 120,
        include_series: bool = True,
    ) -> AnalyticsResponse:
        b = self.engine.bundle
        t = self.engine.sim_time
        raw_samples: list[AnalyticsSample] = self.engine.samples[-limit_samples:]
        insufficient_time_series = len(self.engine.samples) < 2

        insufficient_metrics: list[str] = []
        reason: str | None = None
        if insufficient_time_series:
            insufficient_metrics.extend(["throughputOverTime", "utilizationTimeSeries"])
            reason = (
                f"At least 2 simulation samples are required for time-series analytics; "
                f"currently {len(self.engine.samples)} sample(s) recorded."
            )

        throughput_series: list[ThroughputPoint] = []
        utilization_series: list[UtilizationSeriesPoint] = []
        if include_series and not insufficient_time_series:
            for s in raw_samples:
                clk = format_sim_clock(s.t)
                throughput_series.append(
                    ThroughputPoint(
                        t=s.t,
                        clock=clk,
                        throughput_teu=s.throughput_teu,
                        avg_turnaround_min=s.avg_turnaround,
                        avg_container_wait_min=s.avg_container_wait,
                    )
                )
                utilization_series.append(
                    UtilizationSeriesPoint(
                        t=s.t,
                        clock=clk,
                        crane_utilization_pct=s.crane_utilization,
                        vehicle_utilization_pct=s.vehicle_utilization,
                        dock_occupancy_pct=s.dock_occupancy,
                        warehouse_occupancy_pct=s.warehouse_occupancy,
                        health_score=s.health_score,
                    )
                )

        # Vessel turnaround distribution (only completed vessels produce observed actual turnaround)
        ship_entries: list[ShipTurnaroundEntry] = []
        completed_durations: list[float] = []
        for s in b.ships:
            completed = s.completion_at <= t and s.berthed_at < s.completion_at
            actual = round(s.completion_at - s.berthed_at, 2) if completed else None
            if actual is not None:
                completed_durations.append(actual)
            ship_entries.append(
                ShipTurnaroundEntry(
                    ship_id=s.id,
                    name=s.name,
                    status=s.status,
                    berth_id=s.berth_id,
                    scheduled_duration_min=round(max(0.0, s.completion_at - s.berthed_at), 2),
                    actual_turnaround_min=actual,
                    delay_min=round(s.delay_min, 2),
                    completed=completed,
                )
            )

        if not completed_durations:
            insufficient_metrics.append("shipTurnaroundCompletedSummary")

        turnaround_summary = ShipTurnaroundSummary(
            completed_count=len(completed_durations),
            mean_turnaround_min=(
                round(sum(completed_durations) / len(completed_durations), 2)
                if completed_durations
                else None
            ),
            min_turnaround_min=min(completed_durations) if completed_durations else None,
            max_turnaround_min=max(completed_durations) if completed_durations else None,
            vessels=ship_entries,
        )

        # Live resource utilization breakdown
        berth_rows = [
            {
                "berthId": berth.id,
                "code": berth.code,
                "status": berth.status,
                "vesselId": berth.vessel_id,
                "occupied": berth.status == "Occupied",
                "craneCount": len(berth.crane_ids),
            }
            for berth in b.berths
        ]
        crane_rows = [
            {
                "craneId": c.id,
                "berthId": c.berth_id,
                "status": c.status,
                "health": round(c.health, 1),
                "utilization": round(c.utilization, 1),
                "movesToday": c.moves_today,
                "assignedShipId": c.assigned_ship_id,
            }
            for c in b.cranes
        ]
        fleet_rows = [
            {
                "truckId": tr.id,
                "plate": tr.plate,
                "type": tr.type,
                "status": tr.status,
                "fuel": round(tr.fuel, 1),
                "maintenance": tr.maintenance,
                "driverId": tr.driver_id,
                "odometerKm": tr.odometer_km,
            }
            for tr in b.trucks
        ]
        wh_rows = [
            {
                "warehouseId": w.id,
                "name": w.name,
                "occupancyTEU": w.occupancy_teu,
                "capacityTEU": w.capacity_teu,
                "occupancyPct": round((w.occupancy_teu / max(1, w.capacity_teu)) * 100.0, 2),
                "congestionThreshold": w.congestion_threshold,
                "congested": (
                    (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 >= w.congestion_threshold
                ),
            }
            for w in b.warehouses
        ]

        # Container dwell and wait statistics directly from timelines
        open_times = {s.id: s.loading_start for s in b.ships}
        queue_waits: list[float] = []
        yard_dwells: list[float] = []
        status_counts: dict[str, int] = {}
        delayed_boxes = 0
        for box in b.containers:
            status_counts[box.status] = status_counts.get(box.status, 0) + 1
            if box.delayed:
                delayed_boxes += 1
            open_t = open_times.get(box.ship_id)
            if open_t is not None and t > open_t:
                queue_waits.append(max(0.0, min(t, box.timeline.load_at) - open_t))
            if t >= box.timeline.yard_at:
                yard_dwells.append(
                    max(0.0, min(t, box.timeline.dispatch_at) - box.timeline.yard_at)
                )

        dwell_summary = ContainerDwellSummary(
            total_containers=len(b.containers),
            delayed_count=delayed_boxes,
            delayed_pct=round((delayed_boxes / max(1, len(b.containers))) * 100.0, 2),
            status_counts=status_counts,
            mean_queue_wait_min=(
                round(sum(queue_waits) / len(queue_waits), 2) if queue_waits else 0.0
            ),
            max_queue_wait_min=round(max(queue_waits), 2) if queue_waits else 0.0,
            mean_yard_dwell_min=(
                round(sum(yard_dwells) / len(yard_dwells), 2) if yard_dwells else 0.0
            ),
        )

        # Delay causes observed from active entities & disruptions
        delay_causes: list[DelayCauseItem] = []
        failed_cranes = [c for c in b.cranes if c.failed]
        maint_cranes = [c for c in b.cranes if c.maintenance and not c.failed]
        delayed_ships = [s for s in b.ships if s.status == "Delayed" or s.delayed]
        congested_wh = [
            w for w in b.warehouses
            if (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 >= w.congestion_threshold
        ]
        if failed_cranes:
            delay_causes.append(
                DelayCauseItem(
                    cause="Gantry Crane Failure",
                    category="crane",
                    affected_count=len(failed_cranes),
                    estimated_delay_min=round(18.0 * len(failed_cranes), 2),
                )
            )
        if maint_cranes:
            delay_causes.append(
                DelayCauseItem(
                    cause="Scheduled Crane Maintenance",
                    category="crane",
                    affected_count=len(maint_cranes),
                    estimated_delay_min=round(10.0 * len(maint_cranes), 2),
                )
            )
        if delayed_ships:
            delay_causes.append(
                DelayCauseItem(
                    cause="Vessel Schedule Hold / Delay",
                    category="vessel",
                    affected_count=len(delayed_ships),
                    estimated_delay_min=round(sum(s.delay_min for s in delayed_ships), 2),
                )
            )
        if delayed_boxes:
            delay_causes.append(
                DelayCauseItem(
                    cause="Container Dispatch Slippage",
                    category="container",
                    affected_count=delayed_boxes,
                    estimated_delay_min=round(sum(queue_waits) / max(1, len(queue_waits)), 2),
                )
            )
        if congested_wh:
            delay_causes.append(
                DelayCauseItem(
                    cause="Warehouse Yard Congestion",
                    category="warehouse",
                    affected_count=len(congested_wh),
                    estimated_delay_min=round(8.0 * len(congested_wh), 2),
                )
            )
        disruption_rows = [
            DisruptionRecord.model_validate(r)
            for r in self.repo.list_disruptions(self.engine.session_id)
        ]
        active_dis = [d for d in disruption_rows if d.operational_status != "resolved"]
        if active_dis:
            delay_causes.append(
                DelayCauseItem(
                    cause="Active Logged Disruptions",
                    category="disruption",
                    affected_count=len(active_dis),
                    estimated_delay_min=round(sum(d.estimated_delay_min for d in active_dis), 2),
                )
            )

        # Recovery effectiveness strictly from persisted execution history
        rec_rows = [
            RecoveryExecutionRecord.model_validate(r)
            for r in self.repo.list_recovery_history(self.engine.session_id, limit=200)
        ]
        executed_recs = [r for r in rec_rows if r.executed]
        advisory_recs = [r for r in rec_rows if not r.executed]
        rollbacks = [r for r in rec_rows if r.rollback_triggered]
        if not executed_recs:
            insufficient_metrics.append("recoveryEffectiveness")
            rec_eff = RecoveryEffectivenessSummary(
                insufficient_data=True,
                insufficient_reason="No recovery plans have been executed yet in this session.",
                total_plans_logged=len(rec_rows),
                executed_count=0,
                advisory_count=len(advisory_recs),
                rollback_count=len(rollbacks),
            )
        else:
            saved_delays = [
                -float(r.kpi_deltas.get("estimatedDelayMin", 0.0)) for r in executed_recs
            ]
            total_attempts = max(1, len(executed_recs) + len(rollbacks))
            success_rate = (len(executed_recs) / total_attempts) * 100.0
            rec_eff = RecoveryEffectivenessSummary(
                insufficient_data=False,
                total_plans_logged=len(rec_rows),
                executed_count=len(executed_recs),
                advisory_count=len(advisory_recs),
                rollback_count=len(rollbacks),
                action_success_rate_pct=round(success_rate, 2),
                mean_estimated_delay_saved_min=round(
                    sum(saved_delays) / len(saved_delays), 2
                ),
            )

        current_kpi_vals = compute_kpis(b, t, self.engine.accrual).model_dump(by_alias=True)
        current_kpi_vals["vehicleUtilization"] = round(vehicle_utilization_pct(b), 2)
        current_kpi_vals["dockOccupancy"] = round(dock_occupancy_pct(b), 2)

        return AnalyticsResponse(
            sim_time=round(t, 4),
            sim_clock=format_sim_clock(t),
            sample_count=len(self.engine.samples),
            insufficient_data=insufficient_time_series,
            insufficient_data_reason=reason,
            insufficient_history_metrics=insufficient_metrics,
            current_kpis=current_kpi_vals,
            throughput_over_time=throughput_series,
            utilization_time_series=utilization_series,
            ship_turnaround_distribution=turnaround_summary,
            resource_utilization=ResourceUtilizationBreakdown(
                berths=berth_rows,
                cranes=crane_rows,
                fleet=fleet_rows,
                warehouses=wh_rows,
            ),
            container_dwell=dwell_summary,
            delay_causes=delay_causes,
            recovery_effectiveness=rec_eff,
        )
