"""Operational alert feed and lifecycle action endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.intelligence.alerts import (
    AlertAckRequest,
    AlertActionResponse,
    AlertCategory,
    AlertListResponse,
    AlertSeverity,
)

router = APIRouter(prefix="/alerts", tags=["Operational Alerts"])


@router.get(
    "",
    response_model=AlertListResponse,
    summary="List deduplicated operational alerts with summary counts and pagination",
)
async def list_alerts(
    request: Request,
    severity: AlertSeverity | None = Query(default=None),
    category: AlertCategory | None = Query(default=None),
    acknowledged: bool | None = Query(default=None),
    resolved: bool | None = Query(default=None),
    active_only: bool = Query(default=False, alias="activeOnly"),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> AlertListResponse:
    return await request.app.state.runtime.list_alerts(
        severity=severity,
        category=category,
        acknowledged=acknowledged,
        resolved=resolved,
        active_only=active_only,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/{alert_id}/acknowledge",
    response_model=AlertActionResponse,
    summary="Acknowledge an operational alert",
)
async def acknowledge_alert(
    alert_id: str,
    request: Request,
    payload: AlertAckRequest | None = None,
) -> AlertActionResponse:
    by = payload.acknowledged_by if payload is not None else "operator"
    return await request.app.state.runtime.acknowledge_alert(alert_id, acknowledged_by=by)


@router.post(
    "/{alert_id}/resolve",
    response_model=AlertActionResponse,
    summary="Mark an operational alert as resolved",
)
async def resolve_alert(alert_id: str, request: Request) -> AlertActionResponse:
    return await request.app.state.runtime.resolve_alert(alert_id)
