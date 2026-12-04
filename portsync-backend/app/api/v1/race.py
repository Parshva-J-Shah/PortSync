"""Race View operational comparison REST and WebSocket endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Query, Request, WebSocket, WebSocketDisconnect

from app.intelligence.race import (
    MultiSeedRaceRequest,
    MultiSeedRaceResponse,
    RaceCompareRequest,
    RaceCompareResponse,
)

router = APIRouter(tags=["Race Comparison"])


@router.get(
    "/race/compare",
    response_model=RaceCompareResponse,
    summary="Compare Baseline FCFS, Current, and Recovery tracks over shared horizon",
)
async def get_race_comparison(
    request: Request,
    horizon_minutes: float = Query(default=60.0, alias="horizonMinutes", ge=5.0, le=240.0),
    step_minutes: float = Query(default=2.0, alias="stepMinutes", ge=0.5, le=15.0),
    fcfs_reaction_delay_min: float = Query(
        default=12.0, alias="fcfsReactionDelayMin", ge=0.0, le=120.0
    ),
    use_current_state: bool = Query(default=True, alias="useCurrentState"),
    seed: int | None = Query(default=None),
) -> RaceCompareResponse:
    req = RaceCompareRequest(
        seed=seed,
        use_current_state=use_current_state,
        horizon_minutes=horizon_minutes,
        step_minutes=step_minutes,
        fcfs_reaction_delay_min=fcfs_reaction_delay_min,
    )
    return await request.app.state.runtime.compare_race(req)


@router.post(
    "/race/compare",
    response_model=RaceCompareResponse,
    summary="Execute configurable Race View comparison (Baseline FCFS vs Recovery vs What-If)",
)
async def post_race_comparison(
    payload: RaceCompareRequest,
    request: Request,
) -> RaceCompareResponse:
    return await request.app.state.runtime.compare_race(payload)


@router.post(
    "/race/multi-seed",
    response_model=MultiSeedRaceResponse,
    summary="Run multi-seed deterministic evaluation (default 20 seeds) returning mean/min/max",
)
async def post_multi_seed_race(
    payload: MultiSeedRaceRequest,
    request: Request,
) -> MultiSeedRaceResponse:
    return await request.app.state.runtime.compare_race_multi_seed(payload)


@router.websocket("/ws/race")
async def race_lockstep_websocket(websocket: WebSocket) -> None:
    """Stream synchronized Race View keyframes over a shared horizon."""
    await websocket.accept()
    runtime = websocket.app.state.runtime
    try:
        horizon = 60.0
        step = 2.0
        delay = 12.0
        seed: int | None = None
        try:
            init_msg = await websocket.receive_json()
            if isinstance(init_msg, dict):
                horizon = float(init_msg.get("horizonMinutes", horizon))
                step = float(init_msg.get("stepMinutes", step))
                delay = float(init_msg.get("fcfsReactionDelayMin", delay))
                raw_seed = init_msg.get("seed")
                seed = int(raw_seed) if raw_seed is not None else None
        except Exception:
            pass

        req = RaceCompareRequest(
            seed=seed,
            horizon_minutes=max(5.0, min(240.0, horizon)),
            step_minutes=max(0.5, min(15.0, step)),
            fcfs_reaction_delay_min=max(0.0, min(120.0, delay)),
        )
        result = await runtime.compare_race(req)
        dumped = result.model_dump(by_alias=True)
        track_names = list(dumped["tracks"].keys())
        frame_count = max(
            (len(dumped["tracks"][t]["keyframes"]) for t in track_names),
            default=0,
        )
        for idx in range(frame_count):
            frame_tracks = {}
            sim_t = 0.0
            for t in track_names:
                kfs = dumped["tracks"][t]["keyframes"]
                kf = kfs[min(idx, len(kfs) - 1)]
                sim_t = kf["simTime"]
                frame_tracks[t] = kf
            await websocket.send_json(
                {
                    "type": "race_frame",
                    "stepIndex": idx,
                    "simTime": sim_t,
                    "tracks": frame_tracks,
                    "source": "SIMULATED",
                }
            )
        await websocket.send_json(
            {
                "type": "race_complete",
                "data": dumped,
            }
        )
    except WebSocketDisconnect:
        return
