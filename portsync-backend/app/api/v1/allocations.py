"""Versioned /api/v1/allocations endpoints for Phase 5 explainable allocation."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.allocation.models import (
    AllocationCommitRequest,
    AllocationCommitResponse,
    AllocationHistoryResponse,
    AllocationOverviewResponse,
    AllocationPreviewRequest,
    AllocationPreviewResponse,
    AllocationResourceKind,
    WeightConfig,
    WeightUpdateResponse,
)

router = APIRouter(prefix="/allocations", tags=["Allocations"])


@router.get(
    "",
    response_model=AllocationOverviewResponse,
    summary="Current allocation overview across berths, cranes, fleet, and warehouses",
)
async def get_allocation_overview(request: Request) -> AllocationOverviewResponse:
    return await request.app.state.runtime.get_allocation_overview()


@router.get(
    "/recommendations",
    response_model=AllocationPreviewResponse,
    summary="Compute recommended heuristic assignments without mutating simulation state",
)
async def get_allocation_recommendations(
    request: Request,
    resource_kind: AllocationResourceKind | None = Query(default=None, alias="resourceKind"),
    target_id: str | None = Query(default=None, alias="targetId"),
) -> AllocationPreviewResponse:
    return await request.app.state.runtime.get_allocation_recommendations(
        resource_kind=resource_kind,
        target_id=target_id,
    )


@router.post(
    "/preview",
    response_model=AllocationPreviewResponse,
    summary="Side-effect-free allocation preview with configurable weights",
)
async def preview_allocation(
    payload: AllocationPreviewRequest,
    request: Request,
) -> AllocationPreviewResponse:
    return await request.app.state.runtime.preview_allocation(payload)


@router.post(
    "/commit",
    response_model=AllocationCommitResponse,
    summary="Revalidate constraints and commit feasible assignment(s)",
)
async def commit_allocation(
    payload: AllocationCommitRequest,
    request: Request,
) -> AllocationCommitResponse:
    return await request.app.state.runtime.commit_allocation(payload)


@router.get(
    "/history",
    response_model=AllocationHistoryResponse,
    summary="Get persisted allocation decisions and rejections",
)
async def get_allocation_history(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
) -> AllocationHistoryResponse:
    return await request.app.state.runtime.get_allocation_history(limit=limit)


@router.get(
    "/weights",
    response_model=WeightUpdateResponse,
    summary="Get current heuristic scoring weights",
)
async def get_allocation_weights(request: Request) -> WeightUpdateResponse:
    weights = await request.app.state.runtime.get_allocation_weights()
    return WeightUpdateResponse(weights=weights)


@router.put(
    "/weights",
    response_model=WeightUpdateResponse,
    summary="Update configurable heuristic scoring weights",
)
async def update_allocation_weights(
    payload: WeightConfig,
    request: Request,
) -> WeightUpdateResponse:
    weights = await request.app.state.runtime.update_allocation_weights(payload)
    return WeightUpdateResponse(weights=weights)
