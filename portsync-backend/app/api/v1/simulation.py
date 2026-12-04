"""Simulation state, control, reset, events, and resource endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.schemas.simulation import (
    EventsResponse,
    ResourcesSnapshotResponse,
    SimulationControlRequest,
    SimulationResetRequest,
    SimulationState,
)

router = APIRouter(tags=["Simulation"])


@router.get(
    "/simulation/state",
    response_model=SimulationState,
    summary="Get full simulated port state",
)
async def get_simulation_state(request: Request) -> SimulationState:
    return await request.app.state.runtime.get_state()


@router.post(
    "/simulation/control",
    response_model=SimulationState,
    summary="Control simulation playback (start, pause, resume, speed, step)",
)
async def control_simulation(
    payload: SimulationControlRequest,
    request: Request,
) -> SimulationState:
    return await request.app.state.runtime.apply_control(payload)


@router.post(
    "/simulation/reset",
    response_model=SimulationState,
    summary="Reset simulation back to t=0 for the deterministic seeded scenario",
)
async def reset_simulation(
    request: Request,
    payload: SimulationResetRequest | None = None,
) -> SimulationState:
    seed = payload.seed if payload is not None else None
    return await request.app.state.runtime.reset_simulation(seed=seed)


@router.get(
    "/simulation/events",
    response_model=EventsResponse,
    summary="Get current simulation event history",
)
async def get_simulation_events(request: Request) -> EventsResponse:
    state = await request.app.state.runtime.get_state()
    return EventsResponse(
        source=state.source,
        sim_time=state.sim_time,
        events=state.events,
    )


@router.get(
    "/resources",
    response_model=ResourcesSnapshotResponse,
    summary="Get current simulated port resource entities",
)
async def get_resources(request: Request) -> ResourcesSnapshotResponse:
    state = await request.app.state.runtime.get_state()
    return ResourcesSnapshotResponse(
        source=state.source,
        sim_time=state.sim_time,
        ships=state.ships,
        berths=state.berths,
        cranes=state.cranes,
        trucks=state.trucks,
        drivers=state.drivers,
        containers=state.containers,
        warehouses=state.warehouses,
        train=state.train,
    )
