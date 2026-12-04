"""SimPy-backed deterministic port simulation engine."""

from __future__ import annotations

import math
from copy import deepcopy
from typing import Literal

import simpy

from app.config import settings
from app.schemas.entities import (
    Berth,
    Container,
    ContainerStatus,
    Crane,
    CraneStatus,
    EventCategory,
    EventSeverity,
    PortEvent,
    Ship,
    ShipStatus,
    SimMode,
    Truck,
    TruckStatus,
    Warehouse,
)
from app.schemas.simulation import SimulationState
from app.simulation.kpis import (
    MAX_SAMPLES,
    SAMPLE_INTERVAL_MIN,
    Accrual,
    AnalyticsSample,
    compute_kpis,
    dock_occupancy_pct,
    record_accrual,
    vehicle_utilization_pct,
)
from app.simulation.layout import BERTH_X, ROAD_LOOP
from app.simulation.poses import TwinPoseBundle, compute_twin_poses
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


def derive_entities(
    bundle: ScenarioBundle,
    t: float,
    committed_crane_ship: dict[str, str] | None = None,
) -> ScenarioBundle:
    """Pure derivation of entity statuses and warehouse occupancy at simulation time t."""
    ships = [
        ship.model_copy(update={"status": ship_status_at(ship, t)})
        for ship in bundle.ships
    ]
    ships_by_id = {s.id: s for s in ships}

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
    committed = committed_crane_ship or {}
    for crane in bundle.cranes:
        assigned_ship_id: str | None = None
        status: CraneStatus = "Idle"
        if crane.failed:
            status = "Failed"
        elif crane.maintenance:
            status = "Maintenance"
        elif crane.id in committed:
            ship = ships_by_id.get(committed[crane.id])
            if ship is not None and ship.status != "Completed":
                assigned_ship_id = ship.id
                status = "Working" if ship.status == "Loading" else "Idle"
        else:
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
            if ship is not None and ship.status == "Loading":
                status = "Working"
                assigned_ship_id = ship.id
        cranes.append(
            crane.model_copy(
                update={
                    "status": status,
                    "assigned_ship_id": assigned_ship_id,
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
        self.state_version = 0
        self.committed_crane_ship: dict[str, str] = {}
        self.active_truck_jobs: dict[str, dict[str, str]] = {}
        self.manual_assignments: set[tuple[str, str]] = set()
        self.road_congestion_factor: float = 1.0
        self.accrual: Accrual = Accrual()
        self.samples: list[AnalyticsSample] = []
        self._last_sample_t: float = float("-inf")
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
        self.state_version = 0
        self.committed_crane_ship = {}
        self.active_truck_jobs = {}
        self.manual_assignments = set()
        self.road_congestion_factor = 1.0
        self.accrual = Accrual()
        self.samples = []
        self._last_sample_t = float("-inf")
        self.mode = "running"
        self.speed = settings.default_speed
        self.env = simpy.Environment(initial_time=0.0)
        seeded = build_scenario(seed=self.seed)
        self.bundle = derive_entities(seeded, 0.0, self.committed_crane_ship)
        self._register_simpy_processes()
        self.events = self._seed_events(self.bundle.ships, self.bundle.cranes)
        return self.snapshot()

    def clone(self) -> PortSimulationEngine:
        """Create an isolated deep copy of this engine at its exact current sim_time."""
        copy_eng = PortSimulationEngine.__new__(PortSimulationEngine)
        copy_eng.session_id = f"{self.session_id}-clone"
        copy_eng.seed = self.seed
        copy_eng.scenario_id = self.scenario_id
        copy_eng.speed = self.speed
        copy_eng.mode = self.mode
        copy_eng._event_seq = self._event_seq
        copy_eng.state_version = self.state_version
        copy_eng.committed_crane_ship = deepcopy(self.committed_crane_ship)
        copy_eng.active_truck_jobs = deepcopy(self.active_truck_jobs)
        copy_eng.manual_assignments = set(self.manual_assignments)
        copy_eng.road_congestion_factor = self.road_congestion_factor
        copy_eng.accrual = self.accrual.clone()
        copy_eng.samples = [s.model_copy() for s in self.samples]
        copy_eng._last_sample_t = self._last_sample_t
        copy_eng.bundle = ScenarioBundle(
            ships=[s.model_copy(deep=True) for s in self.bundle.ships],
            berths=[b.model_copy(deep=True) for b in self.bundle.berths],
            cranes=[c.model_copy(deep=True) for c in self.bundle.cranes],
            trucks=[t.model_copy(deep=True) for t in self.bundle.trucks],
            drivers=[d.model_copy(deep=True) for d in self.bundle.drivers],
            containers=[c.model_copy(deep=True) for c in self.bundle.containers],
            warehouses=[w.model_copy(deep=True) for w in self.bundle.warehouses],
            train=self.bundle.train.model_copy(deep=True),
        )
        copy_eng.events = [e.model_copy(deep=True) for e in self.events]
        copy_eng.env = simpy.Environment(initial_time=self.sim_time)
        copy_eng.berth_resources = {
            b.id: simpy.Resource(copy_eng.env, capacity=1)
            for b in copy_eng.bundle.berths
        }
        return copy_eng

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
        next_bundle = derive_entities(self.bundle, target_t, self.committed_crane_ship)
        # Auto-release crane assignments once a ship completes cargo operations
        completed_ids = {s.id for s in next_bundle.ships if s.status == "Completed"}
        for cid, sid in list(self.committed_crane_ship.items()):
            if sid in completed_ids:
                self.committed_crane_ship.pop(cid, None)
        new_events = self._collect_transition_events(self.bundle, next_bundle, prev_time, target_t)
        self.bundle = next_bundle
        record_accrual(self.accrual, self.bundle, dt_minutes)
        if target_t - self._last_sample_t >= SAMPLE_INTERVAL_MIN:
            self._last_sample_t = target_t
            kpi_vals = compute_kpis(self.bundle, target_t, self.accrual)
            sample = AnalyticsSample(
                t=round(target_t, 4),
                **kpi_vals.model_dump(),
                vehicle_utilization=round(vehicle_utilization_pct(self.bundle), 2),
                dock_occupancy=round(dock_occupancy_pct(self.bundle), 2),
            )
            self.samples.append(sample)
            if len(self.samples) > MAX_SAMPLES:
                self.samples = self.samples[-MAX_SAMPLES:]
        if new_events:
            self.events = (list(reversed(new_events)) + self.events)[:MAX_EVENTS]
            self.state_version += 1
        return self.snapshot(), new_events

    def push_event(
        self,
        *,
        category: EventCategory,
        severity: EventSeverity,
        title: str,
        detail: str,
        entity_id: str | None = None,
    ) -> PortEvent:
        ev = PortEvent(
            id=self._next_event_id(),
            t=round(self.sim_time, 4),
            category=category,
            severity=severity,
            title=title,
            detail=detail,
            entity_id=entity_id,
        )
        self.events = [ev, *self.events][:MAX_EVENTS]
        return ev

    def _refresh_derived(self) -> None:
        self.bundle = derive_entities(self.bundle, self.sim_time, self.committed_crane_ship)
        self.state_version += 1

    def assign_ship_berth(self, ship_id: str, berth_id: str) -> None:
        previous_berth: str | None = None
        ship_name = ship_id
        for ship in self.bundle.ships:
            if ship.id == ship_id:
                previous_berth = ship.berth_id
                ship_name = ship.name
                ship.berth_id = berth_id
                break
        self._refresh_derived()
        if previous_berth and previous_berth != berth_id:
            self.push_event(
                category="ship",
                severity="info",
                title=f"{ship_name} reassigned from {previous_berth} to {berth_id}",
                detail=f"Constraint-aware allocator reassigned vessel call to {berth_id}.",
                entity_id=ship_id,
            )
        else:
            self.push_event(
                category="ship",
                severity="success",
                title=f"{ship_name} allocated to {berth_id}",
                detail=f"Berth window committed at {berth_id}.",
                entity_id=ship_id,
            )

    def assign_crane_ship(self, crane_id: str, ship_id: str) -> None:
        self.committed_crane_ship[crane_id] = ship_id
        self._refresh_derived()
        self.push_event(
            category="crane",
            severity="success",
            title=f"{crane_id} assigned to {ship_id}",
            detail=f"STS gantry {crane_id} committed to serve vessel {ship_id}.",
            entity_id=crane_id,
        )

    def assign_truck_job(
        self,
        truck_id: str,
        task_id: str,
        target_id: str,
        task_label: str,
    ) -> None:
        self.active_truck_jobs[truck_id] = {
            "taskId": task_id,
            "taskLabel": task_label,
            "targetId": target_id,
        }
        driver_id: str | None = None
        for truck in self.bundle.trucks:
            if truck.id == truck_id:
                truck.current_job = task_label
                driver_id = truck.driver_id
                break
        if driver_id:
            for driver in self.bundle.drivers:
                if driver.id == driver_id:
                    driver.task = task_label
                    break
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="info",
            title=f"{truck_id} assigned to {target_id}",
            detail=task_label,
            entity_id=truck_id,
        )

    def assign_driver_truck(self, driver_id: str, truck_id: str) -> None:
        job_label = "Quay transfer loop"
        for truck in self.bundle.trucks:
            if truck.id == truck_id:
                truck.driver_id = driver_id
                job_label = truck.current_job
            elif truck.driver_id == driver_id:
                truck.driver_id = None
        driver_name = driver_id
        for driver in self.bundle.drivers:
            if driver.id == driver_id:
                driver.assigned_vehicle_id = truck_id
                driver.task = job_label
                driver_name = driver.name
            elif driver.assigned_vehicle_id == truck_id:
                driver.assigned_vehicle_id = None
                driver.task = "Awaiting assignment"
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="info",
            title=f"{driver_name} paired with {truck_id}",
            detail=f"Driver {driver_id} assigned to tractor {truck_id} ({job_label}).",
            entity_id=truck_id,
        )

    def assign_container_warehouse(self, container_id: str, warehouse_id: str) -> None:
        for container in self.bundle.containers:
            if container.id == container_id:
                container.warehouse_id = warehouse_id
                break
        self._refresh_derived()
        self.push_event(
            category="container",
            severity="info",
            title=f"{container_id} allocated to {warehouse_id}",
            detail=f"Inbound storage plan updated to {warehouse_id}.",
            entity_id=container_id,
        )

    def assign_container_dispatch(self, container_id: str, slot_id: str) -> None:
        if slot_id.startswith("RAIL:"):
            car_id = slot_id.split(":", 1)[1]
            for car in self.bundle.train.cars:
                if car.id == car_id:
                    car.container_id = container_id
            for container in self.bundle.containers:
                if container.id == container_id and not container.yard_bay.startswith("R"):
                    container.yard_bay = "R-02"
        self._refresh_derived()
        self.push_event(
            category="rail" if slot_id.startswith("RAIL:") else "container",
            severity="info",
            title=f"{container_id} scheduled on {slot_id}",
            detail=f"Outbound dispatch slot {slot_id} committed.",
            entity_id=container_id,
        )

    def set_truck_maintenance(self, truck_id: str, maintenance: bool) -> Truck | None:
        target: Truck | None = None
        released_driver_id: str | None = None
        for truck in self.bundle.trucks:
            if truck.id == truck_id:
                target = truck
                released_driver_id = truck.driver_id if maintenance else None
                truck.maintenance = maintenance
                if maintenance:
                    truck.driver_id = None
                    truck.current_job = "Workshop — scheduled service"
                    self.active_truck_jobs.pop(truck_id, None)
                elif truck.current_job == "Workshop — scheduled service":
                    truck.current_job = "Idle at staging"
                break
        if target is None:
            return None
        if maintenance and released_driver_id:
            for driver in self.bundle.drivers:
                if driver.id == released_driver_id or driver.assigned_vehicle_id == truck_id:
                    driver.assigned_vehicle_id = None
                    driver.task = "Awaiting assignment"
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="warning" if maintenance else "success",
            title=(
                f"{truck_id} withdrawn for service"
                if maintenance
                else f"{truck_id} returned to dispatch pool"
            ),
            detail=(
                "Removed from dispatch pool; driver released back to roster."
                if maintenance
                else "Tractor passed service check and re-entered fleet pool."
            ),
            entity_id=truck_id,
        )
        return next((t for t in self.bundle.trucks if t.id == truck_id), target)

    def release_truck_driver(self, truck_id: str) -> Truck | None:
        target: Truck | None = None
        for truck in self.bundle.trucks:
            if truck.id == truck_id:
                target = truck
                truck.driver_id = None
                break
        if target is None:
            return None
        for driver in self.bundle.drivers:
            if driver.assigned_vehicle_id == truck_id:
                driver.assigned_vehicle_id = None
                driver.task = "Awaiting assignment"
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="info",
            title=f"{truck_id} driver seat cleared",
            detail="Driver released back to the On Duty pool.",
            entity_id=truck_id,
        )
        return next((t for t in self.bundle.trucks if t.id == truck_id), target)

    def set_crane_maintenance(self, crane_id: str, maintenance: bool) -> Crane | None:
        target: Crane | None = None
        for crane in self.bundle.cranes:
            if crane.id == crane_id:
                if crane.failed:
                    raise ValueError(f"Crane {crane_id} is Failed and cannot toggle maintenance.")
                target = crane
                crane.maintenance = maintenance
                if maintenance:
                    self.committed_crane_ship.pop(crane_id, None)
                break
        if target is None:
            return None
        self._refresh_derived()
        self.push_event(
            category="crane",
            severity="warning" if maintenance else "success",
            title=(
                f"{crane_id} entered maintenance"
                if maintenance
                else f"{crane_id} returned to service"
            ),
            detail=(
                f"Removed from working pool at {target.berth_id}."
                if maintenance
                else f"Released to working pool at {target.berth_id}."
            ),
            entity_id=crane_id,
        )
        return next((c for c in self.bundle.cranes if c.id == crane_id), target)

    def hold_ship(self, ship_id: str, duration_min: float = 15.0) -> Ship | None:
        target = next((s for s in self.bundle.ships if s.id == ship_id), None)
        if target is None:
            return None
        if target.status == "Completed":
            raise ValueError(f"Vessel {ship_id} is already Completed and cannot be placed on hold.")
        if duration_min <= 0:
            raise ValueError("Hold duration must be positive.")
        target.hold_at = round(self.sim_time, 4)
        target.resume_at = round(self.sim_time + duration_min, 4)
        target.delayed = True
        target.delay_min = round(max(target.delay_min, duration_min), 2)
        self.manual_assignments.add(("ship", ship_id))
        self._refresh_derived()
        self.push_event(
            category="ship",
            severity="warning",
            title=f"{target.name} placed on operational hold",
            detail=f"Hold active for {duration_min:.1f} min until t={target.resume_at:.1f} min.",
            entity_id=ship_id,
        )
        return next((s for s in self.bundle.ships if s.id == ship_id), target)

    def release_ship(self, ship_id: str) -> Ship | None:
        target = next((s for s in self.bundle.ships if s.id == ship_id), None)
        if target is None:
            return None
        target.hold_at = None
        target.resume_at = None
        target.delayed = False
        target.delay_min = 0.0
        self._refresh_derived()
        updated = next((s for s in self.bundle.ships if s.id == ship_id), target)
        self.push_event(
            category="ship",
            severity="success",
            title=f"{updated.name} hold released",
            detail=f"Resumed schedule in status '{updated.status}'.",
            entity_id=ship_id,
        )
        return updated

    def driver_job_details(self, driver_id: str) -> dict[str, object] | None:
        driver = next((d for d in self.bundle.drivers if d.id == driver_id), None)
        if driver is None:
            return None
        truck = (
            next((t for t in self.bundle.trucks if t.id == driver.assigned_vehicle_id), None)
            if driver.assigned_vehicle_id
            else None
        )
        job = (
            dict(self.active_truck_jobs.get(truck.id, {}))
            if truck is not None
            else None
        )
        workflow_state = "unassigned"
        if truck is not None:
            workflow_state = (job or {}).get("driverStatus", "awaiting_acceptance")
        return {
            "driver": driver,
            "truck": truck,
            "job": job,
            "workflowState": workflow_state,
        }

    def accept_driver_job(self, driver_id: str) -> dict[str, object]:
        driver = next((d for d in self.bundle.drivers if d.id == driver_id), None)
        if driver is None:
            raise KeyError(f"Driver {driver_id} not found.")
        if driver.status != "On Duty":
            raise ValueError(f"Driver {driver_id} is '{driver.status}' and cannot accept a job.")
        if not driver.assigned_vehicle_id:
            raise ValueError(f"Driver {driver_id} is not currently assigned to a tractor.")
        truck = next((t for t in self.bundle.trucks if t.id == driver.assigned_vehicle_id), None)
        if truck is None or truck.maintenance:
            raise ValueError(
                f"Assigned tractor {driver.assigned_vehicle_id} is unavailable or in maintenance."
            )
        job = self.active_truck_jobs.setdefault(
            truck.id,
            {
                "taskId": f"JOB-{truck.id}",
                "taskLabel": truck.current_job,
                "targetId": "QUAY",
            },
        )
        job["driverStatus"] = "accepted"
        base_label = job.get("taskLabel", truck.current_job)
        if not base_label.startswith("Accepted: "):
            driver.task = f"Accepted: {base_label}"
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="info",
            title=f"{driver.name} accepted job on {truck.id}",
            detail=f"Confirmed dispatch instruction: {base_label}.",
            entity_id=truck.id,
        )
        details = self.driver_job_details(driver_id)
        assert details is not None
        return details

    def arrive_driver_job(self, driver_id: str) -> dict[str, object]:
        driver = next((d for d in self.bundle.drivers if d.id == driver_id), None)
        if driver is None:
            raise KeyError(f"Driver {driver_id} not found.")
        if driver.status != "On Duty":
            raise ValueError(f"Driver {driver_id} is '{driver.status}' and cannot confirm arrival.")
        if not driver.assigned_vehicle_id:
            raise ValueError(f"Driver {driver_id} is not currently assigned to a tractor.")
        truck = next((t for t in self.bundle.trucks if t.id == driver.assigned_vehicle_id), None)
        if truck is None or truck.maintenance:
            raise ValueError(
                f"Assigned tractor {driver.assigned_vehicle_id} is unavailable or in maintenance."
            )
        job = self.active_truck_jobs.setdefault(
            truck.id,
            {
                "taskId": f"JOB-{truck.id}",
                "taskLabel": truck.current_job,
                "targetId": "YARD",
            },
        )
        job["driverStatus"] = "arrived"
        target_id = job.get("targetId", "destination")
        truck.odometer_km += 2
        truck.current_job = f"Arrived at {target_id}"
        driver.task = f"Arrived at {target_id}"
        self._refresh_derived()
        self.push_event(
            category="vehicle",
            severity="success",
            title=f"{truck.id} arrived at {target_id}",
            detail=f"Driver {driver.name} completed transfer leg to {target_id}.",
            entity_id=truck.id,
        )
        details = self.driver_job_details(driver_id)
        assert details is not None
        return details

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

    def twin_poses(self) -> TwinPoseBundle:
        return compute_twin_poses(self.bundle, self.sim_time, self.mode, self.speed)

    def snapshot(self) -> SimulationState:
        return SimulationState(
            source=settings.simulation_source,
            sim_time=round(self.sim_time, 4),
            mode=self.mode,
            speed=self.speed,
            seed=self.seed,
            scenario_id=self.scenario_id,
            state_version=self.state_version,
            ships=self.bundle.ships,
            berths=self.bundle.berths,
            cranes=self.bundle.cranes,
            trucks=self.bundle.trucks,
            drivers=self.bundle.drivers,
            containers=self.bundle.containers,
            warehouses=self.bundle.warehouses,
            train=self.bundle.train,
            events=self.events,
            poses=self.twin_poses(),
        )


AllowedControlResult = Literal["ok"]
