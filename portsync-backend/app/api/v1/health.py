"""Health check endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.schemas.simulation import HealthResponse

router = APIRouter(tags=["Health"])


@router.get("/health", response_model=HealthResponse, summary="Service and simulation health")
async def get_health(request: Request) -> HealthResponse:
    return await request.app.state.runtime.get_health()
