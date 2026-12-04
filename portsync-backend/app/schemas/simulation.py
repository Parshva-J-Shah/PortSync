"""Simulation state, health, control, and WebSocket message schemas."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.schemas.common import CamelModel, SimSource
from app.schemas.entities import (
    Berth,
    Container,
    Crane,
    Driver,
    PortEvent,
    Ship,
    SimMode,
    Train,
    Truck,
    Warehouse,
)
from app.simulation.poses import TwinPoseBundle

AllowedSpeed = Literal[0.5, 1, 2, 4]
ControlAction = Literal["start", "play", "pause", "resume", "speed", "step"]


class HealthResponse(CamelModel):
    status: Literal["ok"] = "ok"
    service: str
    version: str
    source: SimSource = "SIMULATED"
    database: Literal["ok", "error"]
    sim_time: float
    mode: SimMode
    speed: float
    seed: int
    scenario_id: str


class SimulationState(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    mode: SimMode
    speed: float
    seed: int
    scenario_id: str
    state_version: int = 0
    ships: list[Ship]
    berths: list[Berth]
    cranes: list[Crane]
    trucks: list[Truck]
    drivers: list[Driver]
    containers: list[Container]
    warehouses: list[Warehouse]
    train: Train
    events: list[PortEvent]
    poses: TwinPoseBundle | None = None


class SimulationControlRequest(CamelModel):
    action: ControlAction
    speed: float | None = Field(default=None, description="Allowed values: 0.5, 1, 2, 4")
    step_minutes: float | None = Field(default=None, gt=0, le=1440)


class SimulationResetRequest(CamelModel):
    seed: int | None = Field(default=None, ge=1)


class EventsResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    events: list[PortEvent]


class ResourcesSnapshotResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    ships: list[Ship]
    berths: list[Berth]
    cranes: list[Crane]
    trucks: list[Truck]
    drivers: list[Driver]
    containers: list[Container]
    warehouses: list[Warehouse]
    train: Train


class WebSocketSnapshotMessage(CamelModel):
    type: Literal["snapshot"] = "snapshot"
    source: SimSource = "SIMULATED"
    data: SimulationState
