"""Resource roster control endpoints supporting allocation workflows."""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.schemas.common import CamelModel
from app.schemas.simulation import SimulationState

router = APIRouter(prefix="/resources", tags=["Resources"])


class MaintenanceToggleRequest(CamelModel):
    maintenance: bool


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
