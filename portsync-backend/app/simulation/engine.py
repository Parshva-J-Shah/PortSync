"""SimPy-backed deterministic port simulation engine."""

from __future__ import annotations

import math
from typing import Literal

import simpy

from app.config import settings
from app.schemas.entities import (
    Berth,
    Container,
    ContainerStatus,
    Crane,
    CraneStatus,
    PortEvent,
    Ship,
    ShipStatus,
    SimMode,
    Truck,
    TruckStatus,
    Warehouse,
)
from app.schemas.simulation import SimulationState
from app.simulation.layout import BERTH_X, ROAD_LOOP
from app.simulation.scenario import SCENARIO_SEED, ScenarioBundle, build_scenario

ACTIVE_BERTH_STATUSES = frozenset({"Arrived", "Berthed", "Loading"})
SIM_CLOCK_START_MINUTES = 6 * 60
MAX_EVENTS = 90


def format_sim_clock(sim_time_minutes: float) -> str:
    total = math.floor(SIM_CLOCK_START_MINUTES + sim_time_minutes + 0.5)
    h = (total // 60) % 24
    m = total % 60
    return f"{h:02d}:{m:02d}"


def ship_status_at(ship: Ship, t: float) -> ShipStatus:
    if ship.hold_at is not None and ship.resume_at is not None:
        if ship.hold_at <= t < ship.resume_at:
            return "Delayed"
    if t < ship.approach_start:
        return "Scheduled"
    if t < ship.berthed_at:
        return "Approaching"
    if t < ship.berthed_at + 9:
        return "Arrived"
    if t < ship.loading_start:
        return "Berthed"
    if t < ship.completion_at:
        return "Loading"
    return "Completed"


def truck_status_at(truck: Truck, t: float) -> TruckStatus:
    if truck.maintenance:
        return "Maintenance"
    u = truck.offset + (t * truck.speed_factor) / ROAD_LOOP.total
    x, _z, _heading, segment = ROAD_LOOP.position_and_segment(u)
    if segment == 0:
        near_berth = any(abs(x - bx) < 46.0 for bx in BERTH_X.values())
        return "Loading" if near_berth and truck.fuel > 15 else "In Transit"
    if segment == 6:
        return "Assigned"
    if segment in (3, 9):
        return "In Transit"
    return "Available"


def container_status_at(container: Container, t: float) -> ContainerStatus:
    tl = container.timeline
    if t < tl.load_at:
        return "Allocated"
    if t < tl.yard_at:
        return "Loading"
    if t < tl.dispatch_at:
        return "Yard"
    if t < tl.deliver_at:
        return "Rail Dispatch" if container.yard_bay.startswith("R") else "Road Dispatch"
    return "Delivered"


def container_teu(container: Container) -> int:
    return 1 if container.iso.startswith("2") else 2


def derive_entities(bundle: ScenarioBundle, t: float) -> ScenarioBundle:
    """Pure derivation of entity statuses and warehouse occupancy at simulation time t."""
    ships = [
        ship.model_copy(update={"status": ship_status_at(ship, t)})
        for ship in bundle.ships
    ]

    berths: list[Berth] = []
    for berth in bundle.berths:
        vessel = next(
            (s for s in ships if s.berth_id == berth.id and s.status in ACTIVE_BERTH_STATUSES),
            None,
        )
        locked = berth.status in ("Maintenance", "Unavailable")
        status = (
            berth.status
            if locked
            else ("Occupied" if vessel is not None else "Available")
        )
        berths.append(
            berth.model_copy(
                update={
                    "vessel_id": vessel.id if vessel is not None else None,
                    "status": status,
                }
            )
        )

    cranes: list[Crane] = []
    for crane in bundle.cranes:
        candidates = sorted(
            (
                s
                for s in ships
                if s.berth_id == crane.berth_id and s.status in ACTIVE_BERTH_STATUSES
            ),
            key=lambda s: s.berthed_at,
            reverse=True,
        )
        ship = candidates[0] if candidates else None
        status: CraneStatus = "Idle"
        if crane.failed:
            status = "Failed"
        elif crane.maintenance:
            status = "Maintenance"
        elif ship is not None and ship.status == "Loading":
            status = "Working"
        cranes.append(
            crane.model_copy(
                update={
                    "status": status,
                    "assigned_ship_id": ship.id if status == "Working" and ship else None,
                }
            )
        )

    trucks = [
        truck.model_copy(update={"status": truck_status_at(truck, t)})
        for truck in bundle.trucks
    ]
    containers = [
        container.model_copy(update={"status": container_status_at(container, t)})
        for container in bundle.containers
    ]

    warehouses: list[Warehouse] = []
    for wh in bundle.warehouses:
        flow = 0
        for container in bundle.containers:
            if container.warehouse_id != wh.id:
                continue
            teu = container_teu(container)
            if t >= container.timeline.yard_at:
                flow += teu
            if t >= container.timeline.dispatch_at:
                flow -= teu
        occupancy = max(0, min(wh.capacity_teu, wh.base_occupancy_teu + flow))
        warehouses.append(wh.model_copy(update={"occupancy_teu": occupancy}))

    return ScenarioBundle(
        ships=ships,
        berths=berths,
        cranes=cranes,
        trucks=trucks,
        drivers=[d.model_copy() for d in bundle.drivers],
        containers=containers,
        warehouses=warehouses,
        train=bundle.train.model_copy(deep=True),
    )


class PortSimulationEngine:
    """Single source of truth for SimPy-stepped simulation state."""

    def __init__(
        self,
        *,
        seed: int = SCENARIO_SEED,
        scenario_id: str | None = None,
        speed: float = 1.0,
        session_id: str = "default",
    ) -> None:
        self.session_id = session_id
        self.seed = seed
        self.scenario_id = scenario_id or settings.default_scenario_id
        self.speed = speed
        self.mode: SimMode = "running"
        self._event_seq = 0
        self.env: simpy.Environment
        self.berth_resources: dict[str, simpy.Resource] = {}
        self.bundle: ScenarioBundle
        self.events: list[PortEvent] = []
        self.reset(seed=seed)

    def _next_event_id(self) -> str:
        self._event_seq += 1
        return f"ev-{self._event_seq}"

    def _seed_events(self, ships: list[Ship], cranes: list[Crane]) -> list[PortEvent]:
        events: list[PortEvent] = [
            PortEvent(
                id=self._next_event_id(),
                t=-2.0,
                category="system",
                severity="info",
                title="Digital twin synchronised",
                detail=(
                    f"Scenario SEED {self.seed} loaded · 8 vessels · 8 STS cranes · 12 vehicles."
                ),
            ),
            PortEvent(
                id=self._next_event_id(),
                t=-6.0,
                category="crane",
                severity="critical",
                title="C-08 gantry failure at Berth 4",
                detail=(
                    "Drive inverter fault. Gantry locked out of service pending engineering review."
                ),
                entity_id="C-08",
            ),
            PortEvent(
                id=self._next_event_id(),
                t=-14.0,
                category="crane",
                severity="warning",
                title="C-06 scheduled maintenance",
                detail=(
                    "Boom inspection in progress at Berth 3. "
                    "Berth served single-crane during window."
                ),
                entity_id="C-06",
            ),
        ]

        departed = next((s for s in ships if s.status == "Completed"), None)
        if departed:
            events.append(
                PortEvent(
                    id=self._next_event_id(),
                    t=-18.0,
                    category="ship",
                    severity="success",
                    title=f"{departed.name} completed and departed",
                    detail=(
                        "Cargo operations closed out at Berth 2. "
                        "Berth released to the allocation pool."
                    ),
                    entity_id=departed.id,
                )
            )

        failed = next((c for c in cranes if c.failed), None)
        if failed:
            events.insert(
                0,
                PortEvent(
                    id=self._next_event_id(),
                    t=-1.0,
                    category="crane",
                    severity="warning",
                    title="Berth 4 operating single-crane",
                    detail=(
                        "C-08 remains unavailable. "
                        "C-07 is the only eligible gantry for Berth 4."
                    ),
                    entity_id=failed.id,
                ),
            )

        events.sort(key=lambda e: e.t, reverse=True)
        return events

    def _register_simpy_processes(self) -> None:
        """Schedule SimPy discrete-event processes for vessel berth calls and milestones."""
        self.berth_resources = {
            berth.id: simpy.Resource(self.env, capacity=1)
            for berth in self.bundle.berths
        }

        for ship in self.bundle.ships:
            self.env.process(self._vessel_process(ship))

    def _vessel_process(self, ship: Ship):
        milestones: list[float] = [
            ship.approach_start,
            ship.berthed_at,
            ship.berthed_at + 9.0,
            ship.loading_start,
            ship.completion_at,
        ]
        if ship.hold_at is not None:
            milestones.append(ship.hold_at)
        if ship.resume_at is not None:
            milestones.append(ship.resume_at)
        if ship.departed_at is not None:
            milestones.append(ship.departed_at)

        future_times = sorted({m for m in milestones if m > 0.0})
        for milestone in future_times:
            delay = milestone - float(self.env.now)
            if delay > 0:
                yield self.env.timeout(delay)

    @property
    def sim_time(self) -> float:
        return float(self.env.now)

    def reset(self, seed: int | None = None) -> SimulationState:
        if seed is not None:
            self.seed = seed
        self._event_seq = 0
        self.mode = "running"
        self.speed = settings.default_speed
        self.env = simpy.Environment(initial_time=0.0)
        seeded = build_scenario(seed=self.seed)
        self.bundle = derive_entities(seeded, 0.0)
        self._register_simpy_processes()
        self.events = self._seed_events(self.bundle.ships, self.bundle.cranes)
        return self.snapshot()

    def pause(self) -> SimulationState:
        self.mode = "paused"
        return self.snapshot()

    def play(self) -> SimulationState:
        self.mode = "running"
        return self.snapshot()

    def set_speed(self, speed: float) -> SimulationState:
        self.speed = speed
        return self.snapshot()

    def step(self, dt_minutes: float) -> tuple[SimulationState, list[PortEvent]]:
        if dt_minutes <= 0:
            return self.snapshot(), []

        prev_time = self.sim_time
        target_t = prev_time + dt_minutes
        self.env.run(until=target_t)
        next_bundle = derive_entities(self.bundle, target_t)
        new_events = self._collect_transition_events(self.bundle, next_bundle, prev_time, target_t)
        self.bundle = next_bundle
        if new_events:
            self.events = (list(reversed(new_events)) + self.events)[:MAX_EVENTS]
        return self.snapshot(), new_events

    def tick_realtime(self, wall_dt_seconds: float) -> tuple[SimulationState, list[PortEvent]]:
        if self.mode != "running":
            return self.snapshot(), []
        dt = min(wall_dt_seconds, 0.5) * self.speed
        return self.step(dt)

    def _collect_transition_events(
        self,
        prev_bundle: ScenarioBundle,
        next_bundle: ScenarioBundle,
        prev_t: float,
        t: float,
    ) -> list[PortEvent]:
        new_events: list[PortEvent] = []
        clock = format_sim_clock(t)

        for prev, ship in zip(prev_bundle.ships, next_bundle.ships, strict=False):
            berth_label = ship.berth_id or "its berth window"
            if ship.departed_at is not None and prev_t < ship.departed_at <= t:
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="info",
                        title=f"{ship.name} cast off from {berth_label}",
                        detail=(
                            "Mooring released. Hull clearing the quay; "
                            "berth released for the next window."
                        ),
                        entity_id=ship.id,
                    )
                )
            if prev.status == ship.status:
                continue
            berth = ship.berth_id or "—"
            if ship.status == "Approaching":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="info",
                        title=f"{ship.name} entering approach channel",
                        detail=(
                            f"ETA {clock} · allocated {berth} · {ship.cargo_teu} TEU · "
                            f"{ship.priority.lower()} priority."
                        ),
                        entity_id=ship.id,
                    )
                )
            elif ship.status == "Delayed":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="warning",
                        title=f"{ship.name} holding at anchorage",
                        detail=(
                            f"Berth window not yet released · {int(ship.delay_min)} min delay "
                            f"recorded against {berth}."
                        ),
                        entity_id=ship.id,
                    )
                )
            elif ship.status == "Arrived":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="info",
                        title=f"{ship.name} arrived at {berth}",
                        detail=(
                            f"Mooring operations commenced. {int(ship.loa)} m LOA "
                            "secured alongside."
                        ),
                        entity_id=ship.id,
                    )
                )
            elif ship.status == "Loading":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="success",
                        title=f"{ship.name} cargo operations started",
                        detail=f"{ship.cargo_teu} TEU to discharge · gantries assigned at {berth}.",
                        entity_id=ship.id,
                    )
                )
            elif ship.status == "Completed":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="ship",
                        severity="success",
                        title=f"{ship.name} completed",
                        detail=f"Berth {berth} released back to the allocation pool.",
                        entity_id=ship.id,
                    )
                )

        for prev, crane in zip(prev_bundle.cranes, next_bundle.cranes, strict=False):
            if prev.status == crane.status:
                continue
            if crane.status == "Working":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="crane",
                        severity="info",
                        title=f"{crane.id} working {crane.assigned_ship_id or 'vessel'}",
                        detail=(
                            f"Gantry engaged at {crane.berth_id} · health {int(crane.health)}% · "
                            f"cycle {crane.period:.1f} min."
                        ),
                        entity_id=crane.id,
                    )
                )
            elif crane.status == "Idle":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="crane",
                        severity="info",
                        title=f"{crane.id} released to idle",
                        detail=(
                            f"No active cargo operation at {crane.berth_id}. "
                            "Gantry parked landside."
                        ),
                        entity_id=crane.id,
                    )
                )

        for prev, truck in zip(prev_bundle.trucks, next_bundle.trucks, strict=False):
            if prev.status == truck.status:
                continue
            if truck.status == "Maintenance":
                new_events.append(
                    PortEvent(
                        id=self._next_event_id(),
                        t=t,
                        category="vehicle",
                        severity="warning",
                        title=f"{truck.id} withdrawn for service",
                        detail=(
                            "Vehicle removed from the dispatch pool; "
                            "driver reassignment pending."
                        ),
                        entity_id=truck.id,
                    )
                )

        return new_events

    def snapshot(self) -> SimulationState:
        return SimulationState(
            source=settings.simulation_source,
            sim_time=round(self.sim_time, 4),
            mode=self.mode,
            speed=self.speed,
            seed=self.seed,
            scenario_id=self.scenario_id,
            ships=self.bundle.ships,
            berths=self.bundle.berths,
            cranes=self.bundle.cranes,
            trucks=self.bundle.trucks,
            drivers=self.bundle.drivers,
            containers=self.bundle.containers,
            warehouses=self.bundle.warehouses,
            train=self.bundle.train,
            events=self.events,
        )


AllowedControlResult = Literal["ok"]
