"""Container tracking search and lifecycle lookup endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.intelligence.tracking import ContainerDetailResponse, ContainerListResponse
from app.schemas.entities import ContainerStatus, Priority

router = APIRouter(prefix="/containers", tags=["Containers"])


@router.get(
    "",
    response_model=ContainerListResponse,
    summary="Search and filter tracked containers with pagination",
)
async def list_containers(
    request: Request,
    q: str | None = Query(default=None, description="Substring match on ID, booking, B/L, bay"),
    ship_id: str | None = Query(default=None, alias="shipId"),
    warehouse_id: str | None = Query(default=None, alias="warehouseId"),
    status: ContainerStatus | None = Query(default=None),
    priority: Priority | None = Query(default=None),
    delayed: bool | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> ContainerListResponse:
    return await request.app.state.runtime.list_containers(
        q=q,
        ship_id=ship_id,
        warehouse_id=warehouse_id,
        status=status,
        priority=priority,
        delayed=delayed,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/{identifier}",
    response_model=ContainerDetailResponse,
    summary="Look up container lifecycle and assignments by ID, booking, or B/L",
)
async def get_container_detail(identifier: str, request: Request) -> ContainerDetailResponse:
    return await request.app.state.runtime.get_container_detail(identifier)
