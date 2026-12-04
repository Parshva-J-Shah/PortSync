"""CSV operational report export generator with SIMULATED attribution."""

from __future__ import annotations

import csv
import io
from typing import Literal

from app.db.repository import SimulationRepository
from app.recovery.models import DisruptionRecord, RecoveryExecutionRecord
from app.simulation.engine import PortSimulationEngine, container_teu, format_sim_clock
from app.simulation.kpis import compute_kpis, dock_occupancy_pct, vehicle_utilization_pct

ReportDataset = Literal[
    "vessels",
    "allocations",
    "disruptions",
    "recovery",
    "containers",
    "metrics",
]

REPORT_DATASETS: tuple[ReportDataset, ...] = (
    "vessels",
    "allocations",
    "disruptions",
    "recovery",
    "containers",
    "metrics",
)


def _rows_to_csv(fieldnames: list[str], rows: list[dict[str, object]]) -> str:
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=fieldnames, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow(row)
    return buf.getvalue()


class ReportExportService:
    """Builds RFC-4180 CSV exports across all simulation and operational tables."""

    def __init__(self, engine: PortSimulationEngine, repo: SimulationRepository) -> None:
        self.engine = engine
        self.repo = repo

    def export_csv(self, dataset: ReportDataset) -> str:
        t = round(self.engine.sim_time, 4)
        clk = format_sim_clock(t)
        b = self.engine.bundle

        if dataset == "vessels":
            fields = [
                "sim_time",
                "sim_clock",
                "ship_id",
                "name",
                "imo",
                "voyage",
                "flag",
                "berth_id",
                "priority",
                "cargo_teu",
                "loa_m",
                "max_draft_m",
                "status",
                "delayed",
                "delay_min",
                "approach_start",
                "berthed_at",
                "loading_start",
                "completion_at",
                "departed_at",
                "source",
            ]
            rows = [
                {
                    "sim_time": t,
                    "sim_clock": clk,
                    "ship_id": s.id,
                    "name": s.name,
                    "imo": s.imo,
                    "voyage": s.voyage,
                    "flag": s.flag,
                    "berth_id": s.berth_id or "",
                    "priority": s.priority,
                    "cargo_teu": s.cargo_teu,
                    "loa_m": s.loa,
                    "max_draft_m": s.loa_max_draft_m,
                    "status": s.status,
                    "delayed": s.delayed,
                    "delay_min": s.delay_min,
                    "approach_start": s.approach_start,
                    "berthed_at": s.berthed_at,
                    "loading_start": s.loading_start,
                    "completion_at": s.completion_at,
                    "departed_at": s.departed_at if s.departed_at is not None else "",
                    "source": "SIMULATED",
                }
                for s in b.ships
            ]
            return _rows_to_csv(fields, rows)

        if dataset == "allocations":
            fields = [
                "sim_time",
                "sim_clock",
                "decision_id",
                "recommendation_id",
                "resource_kind",
                "target_id",
                "resource_id",
                "task_label",
                "outcome",
                "total_score",
                "explanation",
                "rejected_reason",
                "source",
            ]
            decisions = self.repo.list_allocation_decisions(self.engine.session_id, limit=500)
            rows = [
                {
                    "sim_time": d["sim_time"],
                    "sim_clock": format_sim_clock(float(d["sim_time"])),
                    "decision_id": d["id"],
                    "recommendation_id": d.get("recommendation_id") or "",
                    "resource_kind": d["resource_kind"],
                    "target_id": d["target_id"],
                    "resource_id": d["resource_id"],
                    "task_label": d["task_label"],
                    "outcome": d["outcome"],
                    "total_score": d["total_score"],
                    "explanation": d["explanation"],
                    "rejected_reason": d.get("rejected_reason") or "",
                    "source": d.get("source", "SIMULATED"),
                }
                for d in decisions
            ]
            return _rows_to_csv(fields, rows)

        if dataset == "disruptions":
            fields = [
                "disruption_id",
                "disruption_type",
                "severity",
                "affected_resource_id",
                "operational_status",
                "detected_at",
                "detected_clock",
                "resolved_at",
                "estimated_delay_min",
                "description",
                "source",
            ]
            raw_rows = self.repo.list_disruptions(self.engine.session_id)
            records = [DisruptionRecord.model_validate(r) for r in raw_rows]
            rows = [
                {
                    "disruption_id": r.id,
                    "disruption_type": r.disruption_type,
                    "severity": r.severity,
                    "affected_resource_id": r.affected_resource_id,
                    "operational_status": r.operational_status,
                    "detected_at": r.detected_at,
                    "detected_clock": format_sim_clock(r.detected_at),
                    "resolved_at": (
                        getattr(r, "resolved_at", None)
                        if getattr(r, "resolved_at", None) is not None
                        else ""
                    ),
                    "estimated_delay_min": r.estimated_delay_min,
                    "description": r.description,
                    "source": r.source,
                }
                for r in records
            ]
            return _rows_to_csv(fields, rows)

        if dataset == "recovery":
            fields = [
                "record_id",
                "disruption_id",
                "plan_id",
                "mode",
                "executed",
                "rollback_triggered",
                "sim_time",
                "sim_clock",
                "actions_applied",
                "estimated_delay_delta_min",
                "explanation",
                "source",
            ]
            raw_recs = self.repo.list_recovery_history(self.engine.session_id, limit=500)
            recs = [RecoveryExecutionRecord.model_validate(r) for r in raw_recs]
            rows = [
                {
                    "record_id": r.id,
                    "disruption_id": r.disruption_id,
                    "plan_id": r.plan_id,
                    "mode": r.mode,
                    "executed": r.executed,
                    "rollback_triggered": r.rollback_triggered,
                    "sim_time": r.sim_time,
                    "sim_clock": format_sim_clock(r.sim_time),
                    "actions_applied": len(r.actions_applied),
                    "estimated_delay_delta_min": r.kpi_deltas.get("estimatedDelayMin", 0.0),
                    "explanation": r.explanation,
                    "source": r.source,
                }
                for r in recs
            ]
            return _rows_to_csv(fields, rows)

        if dataset == "containers":
            fields = [
                "sim_time",
                "sim_clock",
                "container_id",
                "booking",
                "bl",
                "iso",
                "teu",
                "status",
                "priority",
                "ship_id",
                "crane_id",
                "truck_id",
                "yard_bay",
                "warehouse_id",
                "eta",
                "delayed",
                "weight_t",
                "load_at",
                "yard_at",
                "dispatch_at",
                "deliver_at",
                "source",
            ]
            rows = [
                {
                    "sim_time": t,
                    "sim_clock": clk,
                    "container_id": c.id,
                    "booking": c.booking,
                    "bl": c.bl,
                    "iso": c.iso,
                    "teu": container_teu(c),
                    "status": c.status,
                    "priority": c.priority,
                    "ship_id": c.ship_id,
                    "crane_id": c.crane_id or "",
                    "truck_id": c.truck_id or "",
                    "yard_bay": c.yard_bay,
                    "warehouse_id": c.warehouse_id,
                    "eta": c.eta,
                    "delayed": c.delayed,
                    "weight_t": c.weight_t,
                    "load_at": c.timeline.load_at,
                    "yard_at": c.timeline.yard_at,
                    "dispatch_at": c.timeline.dispatch_at,
                    "deliver_at": c.timeline.deliver_at,
                    "source": "SIMULATED",
                }
                for c in b.containers
            ]
            return _rows_to_csv(fields, rows)

        # dataset == "metrics"
        fields = [
            "sim_time",
            "sim_clock",
            "active_ships",
            "available_berths",
            "crane_utilization_pct",
            "available_vehicles",
            "throughput_teu",
            "avg_turnaround_min",
            "avg_container_wait_min",
            "warehouse_occupancy_pct",
            "fleet_availability_pct",
            "vehicle_utilization_pct",
            "dock_occupancy_pct",
            "health_score",
            "source",
        ]
        if self.engine.samples:
            rows = [
                {
                    "sim_time": s.t,
                    "sim_clock": format_sim_clock(s.t),
                    "active_ships": s.active_ships,
                    "available_berths": s.available_berths,
                    "crane_utilization_pct": s.crane_utilization,
                    "available_vehicles": s.available_vehicles,
                    "throughput_teu": s.throughput_teu,
                    "avg_turnaround_min": s.avg_turnaround,
                    "avg_container_wait_min": s.avg_container_wait,
                    "warehouse_occupancy_pct": s.warehouse_occupancy,
                    "fleet_availability_pct": s.fleet_availability,
                    "vehicle_utilization_pct": s.vehicle_utilization,
                    "dock_occupancy_pct": s.dock_occupancy,
                    "health_score": s.health_score,
                    "source": "SIMULATED",
                }
                for s in self.engine.samples
            ]
        else:
            kpi = compute_kpis(b, t, self.engine.accrual)
            rows = [
                {
                    "sim_time": t,
                    "sim_clock": clk,
                    "active_ships": kpi.active_ships,
                    "available_berths": kpi.available_berths,
                    "crane_utilization_pct": kpi.crane_utilization,
                    "available_vehicles": kpi.available_vehicles,
                    "throughput_teu": kpi.throughput_teu,
                    "avg_turnaround_min": kpi.avg_turnaround,
                    "avg_container_wait_min": kpi.avg_container_wait,
                    "warehouse_occupancy_pct": kpi.warehouse_occupancy,
                    "fleet_availability_pct": kpi.fleet_availability,
                    "vehicle_utilization_pct": round(vehicle_utilization_pct(b), 2),
                    "dock_occupancy_pct": round(dock_occupancy_pct(b), 2),
                    "health_score": kpi.health_score,
                    "source": "SIMULATED",
                }
            ]
        return _rows_to_csv(fields, rows)
