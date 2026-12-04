"""Versioned /api/v1 router aggregation."""

from __future__ import annotations

from fastapi import APIRouter

from app.api import ws
from app.api.v1 import (
    alerts,
    allocations,
    analytics,
    containers,
    health,
    race,
    recovery,
    reports,
    resources,
    simulation,
    twin,
)

api_v1_router = APIRouter()
api_v1_router.include_router(health.router)
api_v1_router.include_router(simulation.router)
api_v1_router.include_router(twin.router)
api_v1_router.include_router(resources.router)
api_v1_router.include_router(allocations.router)
api_v1_router.include_router(recovery.router)
api_v1_router.include_router(race.router)
api_v1_router.include_router(alerts.router)
api_v1_router.include_router(analytics.router)
api_v1_router.include_router(reports.router)
api_v1_router.include_router(containers.router)
api_v1_router.include_router(ws.router)
