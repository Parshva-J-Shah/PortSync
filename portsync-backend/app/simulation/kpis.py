"""Operational KPI derivation and time-weighted accrual matching src/simulation/kpis.ts."""

from __future__ import annotations

from dataclasses import dataclass, field

from app.schemas.common import CamelModel
from app.simulation.rng import js_round
from app.simulation.scenario import ScenarioBundle

MOVES_PER_CRANE_MINUTE = 0.9
TEU_PER_MOVE = 2
SAMPLE_INTERVAL_MIN = 1.0
MAX_SAMPLES = 360

ACTIVE_SHIP_STATUSES = frozenset({"Approaching", "Arrived", "Berthed", "Loading", "Delayed"})


@dataclass
class Accrual:
    crane_working: dict[str, float] = field(default_factory=dict)
    crane_observed: dict[str, float] = field(default_factory=dict)
    berth_occupied: dict[str, float] = field(default_factory=dict)
    berth_observed: dict[str, float] = field(default_factory=dict)
    moves: float = 0.0
    elapsed: float = 0.0

    def clone(self) -> Accrual:
        return Accrual(
            crane_working=dict(self.crane_working),
            crane_observed=dict(self.crane_observed),
            berth_occupied=dict(self.berth_occupied),
            berth_observed=dict(self.berth_observed),
            moves=self.moves,
            elapsed=self.elapsed,
        )


class KpiValues(CamelModel):
    active_ships: int
    available_berths: int
    crane_utilization: float
    available_vehicles: int
    throughput_teu: int
    avg_turnaround: float
    avg_container_wait: float
    warehouse_occupancy: float
    fleet_availability: float
    health_score: float


class AnalyticsSample(KpiValues):
    t: float
    vehicle_utilization: float
    dock_occupancy: float


def record_accrual(accrual: Accrual, bundle: ScenarioBundle, dt: float) -> None:
    if dt <= 0.0:
        return
    for crane in bundle.cranes:
        if crane.status in ("Failed", "Maintenance"):
            continue
        accrual.crane_observed[crane.id] = accrual.crane_observed.get(crane.id, 0.0) + dt
        if crane.status == "Working":
            accrual.crane_working[crane.id] = accrual.crane_working.get(crane.id, 0.0) + dt

    for berth in bundle.berths:
        accrual.berth_observed[berth.id] = accrual.berth_observed.get(berth.id, 0.0) + dt
        if berth.status == "Occupied":
            accrual.berth_occupied[berth.id] = accrual.berth_occupied.get(berth.id, 0.0) + dt

    working_cranes = sum(1 for c in bundle.cranes if c.status == "Working")
    accrual.moves += working_cranes * dt * MOVES_PER_CRANE_MINUTE
    accrual.elapsed += dt


def crane_utilization_pct(bundle: ScenarioBundle, accrual: Accrual) -> float:
    observed = sum(accrual.crane_observed.values())
    working = sum(accrual.crane_working.values())
    if observed > 0.0:
        return (working / observed) * 100.0
    eligible = [c for c in bundle.cranes if c.status not in ("Failed", "Maintenance")]
    if not eligible:
        return 0.0
    return (sum(1 for c in eligible if c.status == "Working") / len(eligible)) * 100.0


def avg_turnaround_min(bundle: ScenarioBundle, sim_time: float) -> float:
    completed = [
        s
        for s in bundle.ships
        if s.completion_at <= sim_time and s.berthed_at < s.completion_at
    ]
    if not completed:
        return 0.0
    return sum(s.completion_at - s.berthed_at for s in completed) / len(completed)


def queued_container_waits(bundle: ScenarioBundle, sim_time: float) -> list[float]:
    open_times = {s.id: s.loading_start for s in bundle.ships}
    waits: list[float] = []
    for box in bundle.containers:
        cargo_open = open_times.get(box.ship_id)
        if cargo_open is None or sim_time <= cargo_open:
            continue
        waits.append(max(0.0, min(sim_time, box.timeline.load_at) - cargo_open))
    return waits


def avg_container_wait_min(bundle: ScenarioBundle, sim_time: float) -> float:
    waits = queued_container_waits(bundle, sim_time)
    return (sum(waits) / len(waits)) if waits else 0.0


def warehouse_occupancy_pct(bundle: ScenarioBundle) -> float:
    capacity = sum(w.capacity_teu for w in bundle.warehouses)
    if capacity <= 0:
        return 0.0
    occupied = sum(w.occupancy_teu for w in bundle.warehouses)
    return (occupied / capacity) * 100.0


def fleet_availability_pct(bundle: ScenarioBundle) -> float:
    if not bundle.trucks:
        return 0.0
    return (sum(1 for t in bundle.trucks if not t.maintenance) / len(bundle.trucks)) * 100.0


def vehicle_utilization_pct(bundle: ScenarioBundle) -> float:
    if not bundle.trucks:
        return 0.0
    active = sum(
        1 for t in bundle.trucks if t.status in ("Assigned", "Loading", "In Transit")
    )
    return (active / len(bundle.trucks)) * 100.0


def dock_occupancy_pct(bundle: ScenarioBundle) -> float:
    if not bundle.berths:
        return 0.0
    return (sum(1 for b in bundle.berths if b.status == "Occupied") / len(bundle.berths)) * 100.0


def health_score(bundle: ScenarioBundle) -> float:
    failed = sum(1 for c in bundle.cranes if c.status == "Failed")
    maintenance = sum(1 for c in bundle.cranes if c.status == "Maintenance")
    delayed = sum(1 for s in bundle.ships if s.status == "Delayed")
    workshop = sum(1 for t in bundle.trucks if t.maintenance)
    congestion = sum(
        max(0.0, (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 - w.congestion_threshold)
        for w in bundle.warehouses
    )
    score = (
        100.0
        - failed * 9.0
        - maintenance * 4.0
        - delayed * 6.0
        - workshop * 3.0
        - congestion * 0.5
    )
    return max(0.0, min(100.0, score))


def compute_kpis(bundle: ScenarioBundle, sim_time: float, accrual: Accrual) -> KpiValues:
    return KpiValues(
        active_ships=sum(1 for s in bundle.ships if s.status in ACTIVE_SHIP_STATUSES),
        available_berths=sum(1 for b in bundle.berths if b.status == "Available"),
        crane_utilization=round(crane_utilization_pct(bundle, accrual), 2),
        available_vehicles=sum(
            1 for t in bundle.trucks if t.status == "Available" and not t.maintenance
        ),
        throughput_teu=js_round(accrual.moves * TEU_PER_MOVE),
        avg_turnaround=round(avg_turnaround_min(bundle, sim_time), 2),
        avg_container_wait=round(avg_container_wait_min(bundle, sim_time), 2),
        warehouse_occupancy=round(warehouse_occupancy_pct(bundle), 2),
        fleet_availability=round(fleet_availability_pct(bundle), 2),
        health_score=round(health_score(bundle), 2),
    )
