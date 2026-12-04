"""Versioned /api/v1/recovery endpoints for Phase 6 self-healing & what-if lab."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request

from app.recovery.models import (
    DelayRippleResponse,
    DetectDisruptionsRequest,
    DetectDisruptionsResponse,
    DisruptionDetailResponse,
    DisruptionListResponse,
    RecoveryConfigModel,
    RecoveryConfigResponse,
    RecoveryExecuteRequest,
    RecoveryExecutionRecord,
    RecoveryHistoryResponse,
    RecoveryPlan,
    RecoveryPlanRequest,
    WhatIfScenarioRequest,
    WhatIfScenarioResponse,
)

router = APIRouter(prefix="/recovery", tags=["Recovery & Self-Healing"])


@router.get(
    "/disruptions",
    response_model=DisruptionListResponse,
    summary="List active and resolved simulated disruptions",
)
async def list_disruptions(request: Request) -> DisruptionListResponse:
    return await request.app.state.runtime.list_disruptions()


@router.get(
    "/disruptions/{disruption_id}",
    response_model=DisruptionDetailResponse,
    summary="Get disruption details, impact analysis, delay ripple, and recovery plan",
)
async def get_disruption_detail(
    disruption_id: str,
    request: Request,
) -> DisruptionDetailResponse:
    return await request.app.state.runtime.get_disruption_detail(disruption_id)


@router.post(
    "/detect",
    response_model=DetectDisruptionsResponse,
    summary="Detect disruptions from authoritative state (or inject simulated disruption)",
)
async def detect_disruptions(
    request: Request,
    payload: DetectDisruptionsRequest | None = None,
) -> DetectDisruptionsResponse:
    return await request.app.state.runtime.detect_disruptions(payload)


@router.post(
    "/plan",
    response_model=RecoveryPlan,
    summary="Generate an explainable recovery plan without mutating live state",
)
async def plan_recovery(
    payload: RecoveryPlanRequest,
    request: Request,
) -> RecoveryPlan:
    return await request.app.state.runtime.plan_recovery(payload)


@router.post(
    "/execute",
    response_model=RecoveryExecutionRecord,
    summary="Execute recovery plan in advisory or atomic automatic mode",
)
async def execute_recovery(
    payload: RecoveryExecuteRequest,
    request: Request,
) -> RecoveryExecutionRecord:
    return await request.app.state.runtime.execute_recovery(payload)


@router.get(
    "/history",
    response_model=RecoveryHistoryResponse,
    summary="Get persisted recovery execution history",
)
async def get_recovery_history(
    request: Request,
    limit: int = Query(default=100, ge=1, le=500),
) -> RecoveryHistoryResponse:
    return await request.app.state.runtime.get_recovery_history(limit=limit)


@router.get(
    "/delay-ripple",
    response_model=DelayRippleResponse,
    summary="Get operational dependency graph and delay propagation ripple",
)
async def get_delay_ripple(
    request: Request,
    disruption_id: str | None = Query(default=None, alias="disruptionId"),
) -> DelayRippleResponse:
    return await request.app.state.runtime.get_delay_ripple(disruption_id=disruption_id)


@router.post(
    "/what-if",
    response_model=WhatIfScenarioResponse,
    summary="Simulate hypothetical disruption and recovery in complete isolation",
)
async def run_what_if_scenario(
    payload: WhatIfScenarioRequest,
    request: Request,
) -> WhatIfScenarioResponse:
    return await request.app.state.runtime.run_what_if(payload)


@router.get(
    "/config",
    response_model=RecoveryConfigResponse,
    summary="Get recovery execution configuration (automatic mode disabled by default)",
)
async def get_recovery_config(request: Request) -> RecoveryConfigResponse:
    return await request.app.state.runtime.get_recovery_config()


@router.put(
    "/config",
    response_model=RecoveryConfigResponse,
    summary="Enable or disable automatic recovery execution",
)
async def update_recovery_config(
    payload: RecoveryConfigModel,
    request: Request,
) -> RecoveryConfigResponse:
    return await request.app.state.runtime.set_recovery_automatic_mode(
        payload.automatic_mode_enabled
    )
