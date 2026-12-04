"""Container tracking lookup and operational resource roster views."""

from __future__ import annotations

from fastapi import HTTPException

from app.db.repository import SimulationRepository
from app.schemas.common import CamelModel, SimSource
from app.schemas.entities import (
    Berth,
    Container,
    ContainerStatus,
    Crane,
    Driver,
    Priority,
    Ship,
    Truck,
)
from app.simulation.engine import PortSimulationEngine, container_teu, format_sim_clock


class ContainerLifecycleStage(CamelModel):
    stage: str
    reached: bool
    active: bool
    timestamp_min: float | None = None
    clock: str | None = None


class ContainerTrackingItem(CamelModel):
    container: Container
    teu: int
    ship_name: str | None = None
    berth_id: str | None = None
    rail_car_id: str | None = None
    dispatch_mode: str


class ContainerListResponse(CamelModel):
    sim_time: float
    total: int
    limit: int
    offset: int
    status_counts: dict[str, int]
    items: list[ContainerTrackingItem]
    source: SimSource = "SIMULATED"


class ContainerDetailResponse(CamelModel):
    sim_time: float
    sim_clock: str
    container: Container
    teu: int
    ship: Ship | None = None
    crane: Crane | None = None
    truck: Truck | None = None
    warehouse_name: str | None = None
    warehouse_occupancy_pct: float | None = None
    rail_car_id: str | None = None
    dispatch_mode: str
    queue_wait_min: float
    yard_dwell_min: float
    lifecycle: list[ContainerLifecycleStage]
    related_history: list[dict[str, object]]
    source: SimSource = "SIMULATED"


class DriverSummaryItem(CamelModel):
    driver: Driver
    assigned_truck_plate: str | None = None
    assigned_truck_status: str | None = None
    workflow_state: str
    eligible_for_assignment: bool


class DriverListResponse(CamelModel):
    sim_time: float
    total: int
    on_duty_count: int
    spare_on_duty_count: int
    drivers: list[DriverSummaryItem]
    source: SimSource = "SIMULATED"


class DriverJobResponse(CamelModel):
    sim_time: float
    driver: Driver
    truck: Truck | None = None
    job: dict[str, str] | None = None
    workflow_state: str
    source: SimSource = "SIMULATED"


class TruckRosterResponse(CamelModel):
    sim_time: float
    total: int
    available_count: int
    maintenance_count: int
    trucks: list[Truck]
    active_jobs: dict[str, dict[str, str]]
    source: SimSource = "SIMULATED"


class CraneRosterResponse(CamelModel):
    sim_time: float
    total: int
    working_count: int
    idle_count: int
    maintenance_count: int
    failed_count: int
    cranes: list[Crane]
    source: SimSource = "SIMULATED"


class BerthRosterResponse(CamelModel):
    sim_time: float
    total: int
    available_count: int
    occupied_count: int
    berths: list[Berth]
    source: SimSource = "SIMULATED"


class ResourceOperationRecord(CamelModel):
    id: str
    source_table: str
    resource_kind: str
    resource_id: str
    action: str
    target_id: str | None = None
    detail: str
    sim_time: float
    source: SimSource = "SIMULATED"


class ResourceHistoryResponse(CamelModel):
    sim_time: float
    total: int
    limit: int
    offset: int
    items: list[ResourceOperationRecord]
    source: SimSource = "SIMULATED"


class TrackingAndResourceQueryService:
    """Provides container tracking lookups and read-only resource roster views."""

    def __init__(self, engine: PortSimulationEngine, repo: SimulationRepository) -> None:
        self.engine = engine
        self.repo = repo

    def _rail_car_map(self) -> dict[str, str]:
        return {
            car.container_id: car.id
            for car in self.engine.bundle.train.cars
            if car.container_id is not None
        }

    def list_containers(
        self,
        *,
        q: str | None = None,
        ship_id: str | None = None,
        warehouse_id: str | None = None,
        status: ContainerStatus | None = None,
        priority: Priority | None = None,
        delayed: bool | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> ContainerListResponse:
        b = self.engine.bundle
        ships_by_id = {s.id: s for s in b.ships}
        rail_map = self._rail_car_map()
        needle = q.strip().lower() if q else None

        filtered: list[Container] = []
        status_counts: dict[str, int] = {}
        for box in b.containers:
            if ship_id is not None and box.ship_id != ship_id:
                continue
            if warehouse_id is not None and box.warehouse_id != warehouse_id:
                continue
            if status is not None and box.status != status:
                continue
            if priority is not None and box.priority != priority:
                continue
            if delayed is not None and box.delayed != delayed:
                continue
            if needle is not None:
                haystack = " ".join((box.id, box.booking, box.bl, box.yard_bay)).lower()
                if needle not in haystack:
                    continue
            filtered.append(box)
            status_counts[box.status] = status_counts.get(box.status, 0) + 1

        page = filtered[offset : offset + limit]
        items = [
            ContainerTrackingItem(
                container=c,
                teu=container_teu(c),
                ship_name=ships_by_id[c.ship_id].name if c.ship_id in ships_by_id else None,
                berth_id=ships_by_id[c.ship_id].berth_id if c.ship_id in ships_by_id else None,
                rail_car_id=rail_map.get(c.id),
                dispatch_mode="Rail" if c.yard_bay.startswith("R") else "Road",
            )
            for c in page
        ]
        return ContainerListResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(filtered),
            limit=limit,
            offset=offset,
            status_counts=status_counts,
            items=items,
        )

    def get_container_detail(self, identifier: str) -> ContainerDetailResponse:
        b = self.engine.bundle
        t = self.engine.sim_time
        norm = identifier.strip().lower()
        target = next(
            (
                c
                for c in b.containers
                if norm in (c.id.lower(), c.booking.lower(), c.bl.lower())
            ),
            None,
        )
        if target is None:
            raise HTTPException(
                status_code=404,
                detail=f"Container matching '{identifier}' not found by ID, booking, or B/L.",
            )

        ship = next((s for s in b.ships if s.id == target.ship_id), None)
        crane = (
            next((c for c in b.cranes if c.id == target.crane_id), None)
            if target.crane_id
            else None
        )
        truck = (
            next((tr for tr in b.trucks if tr.id == target.truck_id), None)
            if target.truck_id
            else None
        )
        wh = next((w for w in b.warehouses if w.id == target.warehouse_id), None)
        rail_car_id = self._rail_car_map().get(target.id)
        dispatch_mode = "Rail" if target.yard_bay.startswith("R") else "Road"

        tl = target.timeline
        open_t = ship.loading_start if ship else 0.0
        queue_wait = round(max(0.0, min(t, tl.load_at) - open_t), 2) if t > open_t else 0.0
        yard_dwell = (
            round(max(0.0, min(t, tl.dispatch_at) - tl.yard_at), 2)
            if t >= tl.yard_at
            else 0.0
        )

        stage_defs: list[tuple[str, float, bool]] = [
            ("Allocated", open_t, t >= open_t),
            ("Loading", tl.load_at, t >= tl.load_at),
            ("Yard", tl.yard_at, t >= tl.yard_at),
            (
                "Rail Dispatch" if dispatch_mode == "Rail" else "Road Dispatch",
                tl.dispatch_at,
                t >= tl.dispatch_at,
            ),
            ("Delivered", tl.deliver_at, t >= tl.deliver_at),
        ]
        lifecycle = [
            ContainerLifecycleStage(
                stage=name,
                reached=reached,
                active=(target.status == name),
                timestamp_min=round(ts, 2),
                clock=format_sim_clock(ts),
            )
            for name, ts, reached in stage_defs
        ]

        alloc_rows = [
            d
            for d in self.repo.list_allocation_decisions(self.engine.session_id, limit=200)
            if d["target_id"] == target.id
        ]

        return ContainerDetailResponse(
            sim_time=round(t, 4),
            sim_clock=format_sim_clock(t),
            container=target,
            teu=container_teu(target),
            ship=ship,
            crane=crane,
            truck=truck,
            warehouse_name=wh.name if wh else None,
            warehouse_occupancy_pct=(
                round((wh.occupancy_teu / max(1, wh.capacity_teu)) * 100.0, 2) if wh else None
            ),
            rail_car_id=rail_car_id,
            dispatch_mode=dispatch_mode,
            queue_wait_min=queue_wait,
            yard_dwell_min=yard_dwell,
            lifecycle=lifecycle,
            related_history=alloc_rows,
        )

    def list_drivers(self) -> DriverListResponse:
        b = self.engine.bundle
        trucks_by_id = {tr.id: tr for tr in b.trucks}
        items: list[DriverSummaryItem] = []
        on_duty = 0
        spare = 0
        for drv in b.drivers:
            if drv.status == "On Duty":
                on_duty += 1
                if drv.assigned_vehicle_id is None:
                    spare += 1
            tr = trucks_by_id.get(drv.assigned_vehicle_id) if drv.assigned_vehicle_id else None
            job = self.engine.active_truck_jobs.get(tr.id) if tr is not None else None
            wf = (
                "unassigned"
                if tr is None
                else (job or {}).get("driverStatus", "awaiting_acceptance")
            )
            items.append(
                DriverSummaryItem(
                    driver=drv,
                    assigned_truck_plate=tr.plate if tr else None,
                    assigned_truck_status=tr.status if tr else None,
                    workflow_state=wf,
                    eligible_for_assignment=(drv.status == "On Duty"),
                )
            )
        return DriverListResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(items),
            on_duty_count=on_duty,
            spare_on_duty_count=spare,
            drivers=items,
        )

    def list_trucks(self) -> TruckRosterResponse:
        trucks = self.engine.bundle.trucks
        return TruckRosterResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(trucks),
            available_count=sum(1 for t in trucks if t.status == "Available" and not t.maintenance),
            maintenance_count=sum(1 for t in trucks if t.maintenance),
            trucks=trucks,
            active_jobs=dict(self.engine.active_truck_jobs),
        )

    def list_cranes(self) -> CraneRosterResponse:
        cranes = self.engine.bundle.cranes
        return CraneRosterResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(cranes),
            working_count=sum(1 for c in cranes if c.status == "Working"),
            idle_count=sum(1 for c in cranes if c.status == "Idle"),
            maintenance_count=sum(1 for c in cranes if c.status == "Maintenance"),
            failed_count=sum(1 for c in cranes if c.status == "Failed"),
            cranes=cranes,
        )

    def list_berths(self) -> BerthRosterResponse:
        berths = self.engine.bundle.berths
        return BerthRosterResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(berths),
            available_count=sum(1 for b in berths if b.status == "Available"),
            occupied_count=sum(1 for b in berths if b.status == "Occupied"),
            berths=berths,
        )

    def list_resource_history(
        self,
        *,
        resource_kind: str | None = None,
        resource_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> ResourceHistoryResponse:
        ops = self.repo.list_resource_operations(
            self.engine.session_id,
            resource_kind=resource_kind,
            resource_id=resource_id,
            limit=300,
        )
        decs = self.repo.list_allocation_decisions(self.engine.session_id, limit=300)

        merged: list[ResourceOperationRecord] = []
        for op in ops:
            merged.append(
                ResourceOperationRecord(
                    id=op["id"],
                    source_table="resource_operations",
                    resource_kind=op["resource_kind"],
                    resource_id=op["resource_id"],
                    action=op["action"],
                    target_id=op.get("target_id"),
                    detail=op["detail"],
                    sim_time=float(op["sim_time"]),
                )
            )
        for dec in decs:
            if resource_kind is not None and dec["resource_kind"] != resource_kind:
                continue
            if resource_id is not None and resource_id not in (
                dec["resource_id"],
                dec["target_id"],
            ):
                continue
            merged.append(
                ResourceOperationRecord(
                    id=dec["id"],
                    source_table="allocation_decisions",
                    resource_kind=dec["resource_kind"],
                    resource_id=dec["resource_id"],
                    action=dec["outcome"],
                    target_id=dec["target_id"],
                    detail=f"{dec['task_label']} — {dec['explanation']}",
                    sim_time=float(dec["sim_time"]),
                )
            )

        merged.sort(key=lambda r: (-r.sim_time, r.id))
        page = merged[offset : offset + limit]
        return ResourceHistoryResponse(
            sim_time=round(self.engine.sim_time, 4),
            total=len(merged),
            limit=limit,
            offset=offset,
            items=page,
        )
