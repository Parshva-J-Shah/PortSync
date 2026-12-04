"""Resource roster, driver workflow, and operational control endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request
from pydantic import Field

from app.intelligence.tracking import (
    BerthRosterResponse,
    CraneRosterResponse,
    DriverJobResponse,
    DriverListResponse,
    ResourceHistoryResponse,
    TruckRosterResponse,
)
from app.schemas.common import CamelModel
from app.schemas.simulation import SimulationState

router = APIRouter(prefix="/resources", tags=["Resources"])


class MaintenanceToggleRequest(CamelModel):
    maintenance: bool


class DriverAssignRequest(CamelModel):
    truck_id: str


class ShipBerthAssignRequest(CamelModel):
    berth_id: str


class ShipHoldRequest(CamelModel):
    duration_min: float = Field(default=15.0, gt=0.0, le=240.0)


@router.get(
    "/drivers",
    response_model=DriverListResponse,
    summary="List driver roster, shift duty status, paired tractors, and job state",
)
async def list_drivers(request: Request) -> DriverListResponse:
    return await request.app.state.runtime.list_drivers()


@router.post(
    "/drivers/{driver_id}/assign",
    response_model=DriverJobResponse,
    summary="Pair an On Duty driver with an available tractor",
)
async def assign_driver(
    driver_id: str,
    payload: DriverAssignRequest,
    request: Request,
) -> DriverJobResponse:
    return await request.app.state.runtime.assign_driver(driver_id, payload.truck_id)


@router.get(
    "/drivers/{driver_id}/job",
    response_model=DriverJobResponse,
    summary="Inspect active dispatch job and workflow state for a driver",
)
async def get_driver_job(driver_id: str, request: Request) -> DriverJobResponse:
    return await request.app.state.runtime.get_driver_job(driver_id)


@router.post(
    "/drivers/{driver_id}/accept",
    response_model=DriverJobResponse,
    summary="Driver confirms acceptance of currently assigned tractor job",
)
async def accept_driver_job(driver_id: str, request: Request) -> DriverJobResponse:
    return await request.app.state.runtime.accept_driver_job(driver_id)


@router.post(
    "/drivers/{driver_id}/arrive",
    response_model=DriverJobResponse,
    summary="Driver reports arrival/completion at target quay or yard location",
)
async def arrive_driver_job(driver_id: str, request: Request) -> DriverJobResponse:
    return await request.app.state.runtime.arrive_driver_job(driver_id)


@router.get(
    "/trucks",
    response_model=TruckRosterResponse,
    summary="List terminal tractors, fuel/maintenance state, paired drivers, and jobs",
)
async def list_trucks(request: Request) -> TruckRosterResponse:
    return await request.app.state.runtime.list_trucks()


@router.post(
    "/trucks/{truck_id}/maintenance",
    response_model=SimulationState,
    summary="Place tractor in workshop maintenance (releasing driver) or return to pool",
)
async def set_truck_maintenance(
    truck_id: str,
    payload: MaintenanceToggleRequest,
    request: Request,
) -> SimulationState:
    return await request.app.state.runtime.set_truck_maintenance(truck_id, payload.maintenance)


@router.post(
    "/trucks/{truck_id}/release-driver",
    response_model=SimulationState,
    summary="Release currently paired driver from tractor back to the On Duty pool",
)
async def release_truck_driver(truck_id: str, request: Request) -> SimulationState:
    return await request.app.state.runtime.release_truck_driver(truck_id)


@router.get(
    "/cranes",
    response_model=CraneRosterResponse,
    summary="List STS gantry cranes, health, utilization, and service state",
)
async def list_cranes(request: Request) -> CraneRosterResponse:
    return await request.app.state.runtime.list_cranes()


@router.post(
    "/cranes/{crane_id}/maintenance",
    response_model=SimulationState,
    summary="Toggle gantry crane maintenance status (locked failed cranes rejected)",
)
async def set_crane_maintenance(
    crane_id: str,
    payload: MaintenanceToggleRequest,
    request: Request,
) -> SimulationState:
    return await request.app.state.runtime.set_crane_maintenance(crane_id, payload.maintenance)


@router.get(
    "/berths",
    response_model=BerthRosterResponse,
    summary="List berth dimensions, availability, and current vessel occupancy",
)
async def list_berths(request: Request) -> BerthRosterResponse:
    return await request.app.state.runtime.list_berths()


@router.get(
    "/history",
    response_model=ResourceHistoryResponse,
    summary="Paginated operational assignment and resource event history",
)
async def list_resource_history(
    request: Request,
    resource_kind: str | None = Query(default=None, alias="resourceKind"),
    resource_id: str | None = Query(default=None, alias="resourceId"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> ResourceHistoryResponse:
    return await request.app.state.runtime.list_resource_history(
        resource_kind=resource_kind,
        resource_id=resource_id,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/ships/{ship_id}/berth",
    response_model=SimulationState,
    summary="Assign a feasible berth directly to a vessel (recorded as manual assignment)",
)
async def assign_ship_berth(
    ship_id: str,
    payload: ShipBerthAssignRequest,
    request: Request,
) -> SimulationState:
    return await request.app.state.runtime.assign_ship_berth(ship_id, payload.berth_id)


@router.post(
    "/ships/{ship_id}/hold",
    response_model=SimulationState,
    summary="Place an operational hold on a vessel for a specified duration",
)
async def hold_ship(
    ship_id: str,
    payload: ShipHoldRequest,
    request: Request,
) -> SimulationState:
    return await request.app.state.runtime.hold_ship(ship_id, duration_min=payload.duration_min)


@router.post(
    "/ships/{ship_id}/release",
    response_model=SimulationState,
    summary="Release an active hold on a vessel",
)
async def release_ship(ship_id: str, request: Request) -> SimulationState:
    return await request.app.state.runtime.release_ship(ship_id)
