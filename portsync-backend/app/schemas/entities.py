"""Core domain entity schemas matching src/types/index.ts exactly."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, SerializerFunctionWrapHandler, model_serializer

from app.schemas.common import CamelModel

SimMode = Literal["running", "paused"]
Priority = Literal["Critical", "High", "Standard"]

ShipStatus = Literal[
    "Scheduled",
    "Approaching",
    "Arrived",
    "Berthed",
    "Loading",
    "Completed",
    "Delayed",
]
BerthStatus = Literal["Available", "Occupied", "Reserved", "Maintenance", "Unavailable"]
CraneStatus = Literal["Working", "Idle", "Maintenance", "Failed"]
TruckStatus = Literal["Available", "Assigned", "Loading", "In Transit", "Maintenance"]
DriverStatus = Literal["On Duty", "Break", "Rest", "Absent"]
ContainerStatus = Literal[
    "Waiting",
    "Allocated",
    "Loading",
    "In Transit",
    "Yard",
    "Rail Dispatch",
    "Road Dispatch",
    "Delivered",
]
TrainStatus = Literal["Loading", "Ready", "Departed", "Delayed"]
EventSeverity = Literal["info", "success", "warning", "critical"]
EventCategory = Literal["ship", "crane", "vehicle", "container", "rail", "system"]


class ShipDecks(CamelModel):
    rows: int
    tiers: int


class Ship(CamelModel):
    id: str
    name: str
    imo: str
    voyage: str
    flag: str
    berth_id: str | None = None
    priority: Priority
    cargo_teu: int = Field(alias="cargoTEU")
    loa: float
    loa_max_draft_m: float = Field(alias="loaMaxDraftM")
    approach_start: float
    berthed_at: float
    loading_start: float
    completion_at: float
    departed_at: float | None = None
    hold_at: float | None = None
    resume_at: float | None = None
    status: ShipStatus
    delayed: bool
    delay_min: float
    livery: str
    decks: ShipDecks

    @model_serializer(mode="wrap")
    def _omit_optional_unset_times(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        # Frontend checks `!== undefined` on optional schedule fields (`departedAt`, `holdAt`,
        # `resumeAt`); keeping null out of these optional keys prevents JS `null >= 0` coercions.
        data = handler(self)
        for optional_key in ("departedAt", "holdAt", "resumeAt"):
            if data.get(optional_key) is None:
                data.pop(optional_key, None)
        return data


class Berth(CamelModel):
    id: str
    name: str
    code: str
    x: float
    length_m: float = Field(alias="lengthM")
    depth_m: float = Field(alias="depthM")
    max_draft_m: float = Field(alias="maxDraftM")
    crane_ids: list[str]
    status: BerthStatus
    vessel_id: str | None = None
    note: str


class Crane(CamelModel):
    id: str
    berth_id: str
    x: float
    kind: Literal["Ship-to-Shore Gantry"] = "Ship-to-Shore Gantry"
    status: CraneStatus
    health: float
    utilization: float
    maintenance: bool
    failed: bool
    cycle_offset: float
    period: float
    last_service: str
    assigned_ship_id: str | None = None
    moves_today: int


class Truck(CamelModel):
    id: str
    plate: str
    type: Literal["Terminal Tractor", "Port Truck"]
    driver_id: str | None = None
    status: TruckStatus
    fuel: float
    maintenance: bool
    offset: float
    speed_factor: float
    odometer_km: int
    current_job: str


class Driver(CamelModel):
    id: str
    name: str
    status: DriverStatus
    assigned_vehicle_id: str | None = None
    shift: str
    hours_in_shift: float
    task: str


class ContainerTimeline(CamelModel):
    load_at: float
    yard_at: float
    dispatch_at: float
    deliver_at: float


class Container(CamelModel):
    id: str
    booking: str
    bl: str
    iso: str
    status: ContainerStatus
    priority: Priority
    ship_id: str
    crane_id: str | None = None
    truck_id: str | None = None
    yard_bay: str
    warehouse_id: str
    eta: float
    delayed: bool
    weight_t: float = Field(alias="weightT")
    timeline: ContainerTimeline


class Warehouse(CamelModel):
    id: str
    name: str
    capacity_teu: int = Field(alias="capacityTEU")
    base_occupancy_teu: int = Field(alias="baseOccupancyTEU")
    occupancy_teu: int = Field(alias="occupancyTEU")
    zones: list[str]
    congestion_threshold: int


class TrainCar(CamelModel):
    id: str
    container_id: str | None = None


class Train(CamelModel):
    id: str
    name: str
    status: TrainStatus
    cars: list[TrainCar]
    offset: float
    speed_factor: float


class PortEvent(CamelModel):
    id: str
    t: float
    category: EventCategory
    severity: EventSeverity
    title: str
    detail: str
    entity_id: str | None = None

    @model_serializer(mode="wrap")
    def _omit_optional_entity_id(
        self, handler: SerializerFunctionWrapHandler
    ) -> dict[str, Any]:
        data = handler(self)
        if data.get("entityId") is None:
            data.pop("entityId", None)
        return data
