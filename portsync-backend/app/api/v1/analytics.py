"""Operational analytics endpoints derived from recorded telemetry."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.intelligence.analytics import AnalyticsResponse

router = APIRouter(prefix="/analytics", tags=["Analytics"])


@router.get(
    "",
    response_model=AnalyticsResponse,
    summary="Get time-series throughput, utilization, dwell, and recovery analytics",
)
async def get_analytics(
    request: Request,
    limit_samples: int = Query(default=120, alias="limitSamples", ge=1, le=360),
    include_series: bool = Query(default=True, alias="includeSeries"),
) -> AnalyticsResponse:
    return await request.app.state.runtime.get_analytics(
        limit_samples=limit_samples,
        include_series=include_series,
    )
