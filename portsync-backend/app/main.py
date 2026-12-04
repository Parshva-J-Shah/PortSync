"""FastAPI application factory for PortSync backend."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.v1.router import api_v1_router
from app.config import Settings
from app.config import settings as default_settings
from app.logging_config import configure_logging
from app.runtime import BackendRuntime
from app.schemas.simulation import HealthResponse

logger = logging.getLogger("portsync.api")


def create_app(
    custom_settings: Settings | None = None,
    *,
    db_path: Path | None = None,
    enable_background_ticker: bool = True,
) -> FastAPI:
    cfg = custom_settings or default_settings
    configure_logging(cfg.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        runtime = BackendRuntime(cfg, db_path=db_path)
        app.state.runtime = runtime
        logger.info(
            "PortSync backend initialized (seed=%s, scenario=%s, env=%s)",
            cfg.default_seed,
            cfg.default_scenario_id,
            cfg.environment,
        )
        if enable_background_ticker:
            await runtime.start_background_loop()
        try:
            yield
        finally:
            await runtime.stop_background_loop()
            logger.info("PortSync backend shutdown complete.")

    app = FastAPI(
        title=cfg.app_name,
        version=cfg.app_version,
        description=(
            "PortSync — Simulated Port Digital Twin & Intelligence Backend. "
            "All operational figures and scenarios are labelled SIMULATED."
        ),
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(HTTPException)
    async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": f"HTTP_{exc.status_code}",
                    "message": str(exc.detail),
                }
            },
        )

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "; ".join(
                        f"{'.'.join(str(part) for part in err['loc'])}: {err['msg']}"
                        for err in exc.errors()
                    ),
                }
            },
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled backend error: %s", exc)
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "INTERNAL_ERROR",
                    "message": "Internal server error.",
                }
            },
        )

    @app.get("/health", response_model=HealthResponse, tags=["Health"])
    async def root_health(request: Request) -> HealthResponse:
        return await request.app.state.runtime.get_health()

    app.include_router(api_v1_router, prefix=cfg.api_v1_prefix)
    return app


app = create_app()
