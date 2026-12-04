"""Digital twin 3D pose, velocity, and animation-phase synchronization endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.simulation.poses import TwinStateResponse

router = APIRouter(prefix="/twin", tags=["Digital Twin Sync"])


@router.get(
    "/state",
    response_model=TwinStateResponse,
    summary="Authoritative 3D digital twin poses, velocities, and animation phases",
)
async def get_twin_state(request: Request) -> TwinStateResponse:
    return await request.app.state.runtime.get_twin_state()
