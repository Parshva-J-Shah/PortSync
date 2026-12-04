"""Versioned /api/v1 router aggregation."""

from __future__ import annotations

from fastapi import APIRouter

from app.api import ws
from app.api.v1 import allocations, health, resources, simulation

api_v1_router = APIRouter()
api_v1_router.include_router(health.router)
api_v1_router.include_router(simulation.router)
api_v1_router.include_router(resources.router)
api_v1_router.include_router(allocations.router)
api_v1_router.include_router(ws.router)
