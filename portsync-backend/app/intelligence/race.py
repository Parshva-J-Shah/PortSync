"""Race View comparison and multi-seed operational evaluation engine."""

from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.allocation.berth_allocator import recommend_berth_for_ship
from app.allocation.models import WeightConfig
from app.allocation.warehouse_allocator import recommend_warehouse_for_container
from app.recovery.disruption_detector import DisruptionDetector, apply_disruption_to_engine
from app.recovery.models import DisruptionInjectRequest, DisruptionRecord
from app.recovery.recovery_planner import RecoveryPlanner
from app.schemas.common import CamelModel, SimSource
from app.simulation.engine import PortSimulationEngine, container_teu, format_sim_clock
from app.simulation.kpis import (
    avg_container_wait_min,
    avg_turnaround_min,
    compute_kpis,
    crane_utilization_pct,
    dock_occupancy_pct,
    vehicle_utilization_pct,
)

RaceTrackName = Literal["baseline_fcfs", "current", "recovery", "what_if"]

METRIC_DEFINITIONS: dict[str, str] = {
    "avgTurnaroundMin": (
        "Mean (completionAt - berthedAt) in minutes across completed vessels."
    ),
    "throughputTEU": (
        "Simulated TEU moved: round(accrual.moves * 2) over working gantry-minutes."
    ),
    "avgContainerWaitMin": (
        "Mean max(0, min(simTime, loadAt) - loadingStart) for opened vessel cargo."
    ),
    "berthUtilizationPct": (
        "Time-weighted percentage of observed berth-minutes in Occupied status."
    ),
    "craneUtilizationPct": (
        "Time-weighted percentage of healthy observed crane-minutes in Working status."
    ),
    "tractorUtilizationPct": (
        "Mean active tractor percentage across simulated intervals."
    ),
    "warehouseOccupancyPct": (
        "Sum(occupancyTEU) / sum(capacityTEU) * 100 across warehouses at horizon end."
    ),
    "delayedOperations": (
        "Count of delayed vessels plus containers flagged delayed at horizon end."
    ),
    "unresolvedDisruptions": (
        "Count of active unmitigated disruptions detected at horizon end."
    ),
    "healthScore": "Composite port operational health index in [0, 100].",
}


class RaceMetrics(CamelModel):
    avg_turnaround_min: float
    throughput_teu: int = Field(alias="throughputTEU")
    avg_container_wait_min: float
    berth_utilization_pct: float
    crane_utilization_pct: float
    tractor_utilization_pct: float
    warehouse_occupancy_pct: float
    delayed_operations: int
    unresolved_disruptions: int
    health_score: float


class RaceKeyframe(CamelModel):
    sim_time: float
    clock: str
    throughput_teu: int = Field(alias="throughputTEU")
    avg_turnaround_min: float
    avg_container_wait_min: float
    crane_utilization_pct: float
    berth_utilization_pct: float
    warehouse_occupancy_pct: float
    delayed_operations: int
    health_score: float


class RaceTrackResult(CamelModel):
    track: RaceTrackName
    label: str
    description: str
    actions_taken: int
    metrics: RaceMetrics
    keyframes: list[RaceKeyframe]


class RaceCompareRequest(CamelModel):
    seed: int | None = None
    use_current_state: bool = True
    horizon_minutes: float = Field(default=60.0, ge=5.0, le=240.0)
    step_minutes: float = Field(default=2.0, ge=0.5, le=15.0)
    fcfs_reaction_delay_min: float = Field(default=12.0, ge=0.0, le=120.0)
    tracks: list[RaceTrackName] | None = None
    inject_disruption: DisruptionInjectRequest | None = None
    what_if_disruption: DisruptionInjectRequest | None = None
    what_if_weights: WeightConfig | None = None


class RaceCompareResponse(CamelModel):
    seed: int
    start_sim_time: float
    horizon_minutes: float
    fcfs_reaction_delay_min: float
    comparison_method: str
    metric_definitions: dict[str, str]
    tracks: dict[str, RaceTrackResult]
    deltas_vs_baseline: dict[str, dict[str, float]]
    source: SimSource = "SIMULATED"


class MultiSeedStat(CamelModel):
    mean: float
    min: float
    max: float


class MultiSeedTrackSummary(CamelModel):
    track: RaceTrackName
    label: str
    metrics: dict[str, MultiSeedStat]


class MultiSeedRaceRequest(CamelModel):
    base_seed: int = 20260214
    seed_count: int = Field(default=20, ge=2, le=50)
    horizon_minutes: float = Field(default=60.0, ge=5.0, le=240.0)
    step_minutes: float = Field(default=4.0, ge=1.0, le=15.0)
    fcfs_reaction_delay_min: float = Field(default=12.0, ge=0.0, le=120.0)
    inject_disruption: DisruptionInjectRequest | None = None


class MultiSeedRaceResponse(CamelModel):
    base_seed: int
    seed_count: int
    seeds: list[int]
    horizon_minutes: float
    fcfs_reaction_delay_min: float
    comparison_method: str
    metric_definitions: dict[str, str]
    tracks: dict[str, MultiSeedTrackSummary]
    recovery_minus_baseline_mean: dict[str, float]
    source: SimSource = "SIMULATED"


def _berth_util_pct(engine: PortSimulationEngine) -> float:
    obs = sum(engine.accrual.berth_observed.values())
    occ = sum(engine.accrual.berth_occupied.values())
    if obs > 0.0:
        return round((occ / obs) * 100.0, 2)
    return round(dock_occupancy_pct(engine.bundle), 2)


def _tractor_util_pct(engine: PortSimulationEngine) -> float:
    if engine.samples:
        mean_val = sum(s.vehicle_utilization for s in engine.samples) / len(engine.samples)
        return round(mean_val, 2)
    return round(vehicle_utilization_pct(engine.bundle), 2)


def _extract_metrics(engine: PortSimulationEngine) -> RaceMetrics:
    b = engine.bundle
    t = engine.sim_time
    kpi = compute_kpis(b, t, engine.accrual)
    detector = DisruptionDetector()
    active_disruptions, _ = detector.detect(
        b,
        t,
        {},
        road_congestion_factor=engine.road_congestion_factor,
    )
    delayed_ships = sum(1 for s in b.ships if s.status == "Delayed" or s.delayed)
    delayed_boxes = sum(1 for c in b.containers if c.delayed)
    return RaceMetrics(
        avg_turnaround_min=round(avg_turnaround_min(b, t), 2),
        throughput_teu=kpi.throughput_teu,
        avg_container_wait_min=round(avg_container_wait_min(b, t), 2),
        berth_utilization_pct=_berth_util_pct(engine),
        crane_utilization_pct=round(crane_utilization_pct(b, engine.accrual), 2),
        tractor_utilization_pct=_tractor_util_pct(engine),
        warehouse_occupancy_pct=kpi.warehouse_occupancy,
        delayed_operations=delayed_ships + delayed_boxes,
        unresolved_disruptions=len(active_disruptions),
        health_score=kpi.health_score,
    )


def _extract_keyframe(engine: PortSimulationEngine) -> RaceKeyframe:
    metrics = _extract_metrics(engine)
    return RaceKeyframe(
        sim_time=round(engine.sim_time, 2),
        clock=format_sim_clock(engine.sim_time),
        throughput_teu=metrics.throughput_teu,
        avg_turnaround_min=metrics.avg_turnaround_min,
        avg_container_wait_min=metrics.avg_container_wait_min,
        crane_utilization_pct=metrics.crane_utilization_pct,
        berth_utilization_pct=metrics.berth_utilization_pct,
        warehouse_occupancy_pct=metrics.warehouse_occupancy_pct,
        delayed_operations=metrics.delayed_operations,
        health_score=metrics.health_score,
    )


def _apply_fcfs_step(
    engine: PortSimulationEngine,
    first_seen: dict[str, float],
    reaction_delay_min: float,
) -> int:
    """Apply pure FIFO First-Come First-Served decisions after reaction delay."""
    actions = 0
    t = engine.sim_time
    b = engine.bundle
    unavailable_berths = {
        berth.id for berth in b.berths if berth.status in ("Unavailable", "Maintenance")
    }
    occupied_berths = {berth.id for berth in b.berths if berth.vessel_id is not None}

    waiting_ships = sorted(
        [
            s
            for s in b.ships
            if s.status in ("Scheduled", "Approaching", "Arrived", "Delayed")
            and (s.berth_id is None or s.berth_id in unavailable_berths)
        ],
        key=lambda s: s.approach_start,
    )
    for ship in waiting_ships:
        key = f"ship:{ship.id}"
        seen_at = first_seen.setdefault(key, t)
        if t - seen_at < reaction_delay_min:
            continue
        for berth in b.berths:
            if berth.id in unavailable_berths or berth.id in occupied_berths:
                continue
            if berth.length_m >= ship.loa and berth.depth_m >= ship.loa_max_draft_m:
                engine.assign_ship_berth(ship.id, berth.id)
                occupied_berths.add(berth.id)
                actions += 1
                break

    congested_wh = {
        w.id
        for w in b.warehouses
        if (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 >= w.congestion_threshold
    }
    if congested_wh:
        seen_wh = first_seen.setdefault("wh_congested", t)
        if t - seen_wh >= reaction_delay_min:
            for box in sorted(b.containers, key=lambda c: c.timeline.yard_at):
                if (
                    box.warehouse_id not in congested_wh
                    or box.status not in ("Allocated", "Loading")
                ):
                    continue
                teu = container_teu(box)
                for wh in b.warehouses:
                    if wh.id in congested_wh:
                        continue
                    if wh.occupancy_teu + teu <= wh.capacity_teu:
                        engine.assign_container_warehouse(box.id, wh.id)
                        actions += 1
                        break
                break
    return actions


def _apply_portsync_recovery_step(
    engine: PortSimulationEngine,
    weights: WeightConfig,
    planner: RecoveryPlanner,
    detector: DisruptionDetector,
    known_disruptions: dict[str, DisruptionRecord],
) -> int:
    """Apply heuristic constraint-aware recovery and balancing without DB side effects."""
    actions = 0
    detected, _ = detector.detect(
        engine.bundle,
        engine.sim_time,
        known_disruptions,
        road_congestion_factor=engine.road_congestion_factor,
    )
    for rec in detected:
        if rec.operational_status in ("resolved",):
            continue
        known_disruptions[rec.dedupe_key] = rec
        plan = planner.build_plan(disruption=rec, engine=engine, weights=weights)
        applied_for_rec = False
        for action in plan.proposed_actions:
            if not action.feasible:
                continue
            try:
                if action.resource_kind == "berth":
                    engine.assign_ship_berth(action.target_id, action.recommended_resource_id)
                elif action.resource_kind == "crane":
                    engine.assign_crane_ship(action.recommended_resource_id, action.target_id)
                elif action.resource_kind == "driver":
                    engine.assign_driver_truck(action.recommended_resource_id, action.target_id)
                elif action.resource_kind == "truck":
                    engine.assign_truck_job(
                        action.recommended_resource_id,
                        action.action_id,
                        action.target_id,
                        action.task_label,
                    )
                elif action.resource_kind == "warehouse":
                    engine.assign_container_warehouse(
                        action.target_id, action.recommended_resource_id
                    )
                elif action.resource_kind == "dispatch":
                    engine.assign_container_dispatch(
                        action.target_id, action.recommended_resource_id
                    )
                actions += 1
                applied_for_rec = True
            except ValueError:
                continue
        if applied_for_rec and plan.estimated_delay_after_min <= 5.0:
            rec.operational_status = "resolved"

    # Also allocate any unberthed ships immediately using PortSync heuristic scoring
    unberthed = [
        s
        for s in engine.bundle.ships
        if s.berth_id is None and s.status in ("Scheduled", "Approaching", "Arrived", "Delayed")
    ]
    for idx, ship in enumerate(unberthed):
        rec = recommend_berth_for_ship(
            rec_id=f"RACE-B-{idx}",
            task_id=f"SHIP-{ship.id}",
            task_label=f"Berth for {ship.id}",
            ship=ship,
            berths=engine.bundle.berths,
            ships=engine.bundle.ships,
            cranes=engine.bundle.cranes,
            sim_time=engine.sim_time,
            state_version=engine.state_version,
            weights=weights,
        )
        if rec.feasible and rec.recommended is not None:
            engine.assign_ship_berth(rec.target_id, rec.recommended.resource_id)
            actions += 1

    # Balance high-utilization warehouse transfers proactively
    over_thresh = [
        w.id
        for w in engine.bundle.warehouses
        if (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 >= w.congestion_threshold
    ]
    if over_thresh:
        candidates = [
            c
            for c in engine.bundle.containers
            if c.warehouse_id in over_thresh and c.status in ("Allocated", "Loading")
        ][:3]
        for idx, box in enumerate(candidates):
            rec = recommend_warehouse_for_container(
                rec_id=f"RACE-W-{idx}",
                task_id=f"WH-{box.id}",
                task_label=f"Warehouse for {box.id}",
                container=box,
                warehouses=engine.bundle.warehouses,
                containers=engine.bundle.containers,
                sim_time=engine.sim_time,
                state_version=engine.state_version,
                weights=weights,
            )
            if (
                rec.feasible
                and rec.recommended is not None
                and rec.recommended.resource_id != box.warehouse_id
            ):
                engine.assign_container_warehouse(rec.target_id, rec.recommended.resource_id)
                actions += 1
    return actions


def simulate_track(
    *,
    base_engine: PortSimulationEngine,
    track: RaceTrackName,
    horizon_minutes: float,
    step_minutes: float,
    fcfs_reaction_delay_min: float,
    weights: WeightConfig,
    disruption: DisruptionInjectRequest | None = None,
) -> RaceTrackResult:
    """Run a single isolated simulation track deterministically over a shared horizon."""
    eng = base_engine.clone()
    if disruption is not None:
        apply_disruption_to_engine(eng, disruption)

    actions = 0
    first_seen: dict[str, float] = {}
    planner = RecoveryPlanner()
    detector = DisruptionDetector()
    known_disruptions: dict[str, DisruptionRecord] = {}
    keyframes: list[RaceKeyframe] = [_extract_keyframe(eng)]

    keyframe_interval = max(step_minutes, round(horizon_minutes / 6.0, 2))
    next_kf_t = eng.sim_time + keyframe_interval

    elapsed = 0.0
    while elapsed < horizon_minutes:
        dt = min(step_minutes, horizon_minutes - elapsed)
        if track == "baseline_fcfs":
            actions += _apply_fcfs_step(eng, first_seen, fcfs_reaction_delay_min)
        elif track in ("recovery", "what_if"):
            actions += _apply_portsync_recovery_step(
                eng, weights, planner, detector, known_disruptions
            )

        eng.step(dt)
        elapsed += dt
        if eng.sim_time + 1e-6 >= next_kf_t or elapsed >= horizon_minutes - 1e-6:
            keyframes.append(_extract_keyframe(eng))
            next_kf_t += keyframe_interval

    meta: dict[RaceTrackName, tuple[str, str]] = {
        "baseline_fcfs": (
            "Baseline (FCFS)",
            (
                "First-Come First-Served sequential queue discipline with "
                f"{fcfs_reaction_delay_min:.0f}-minute manual reaction delay."
            ),
        ),
        "current": (
            "Current Schedule",
            "Existing live assignments simulated forward without additional automation.",
        ),
        "recovery": (
            "PortSync Heuristic Recovery",
            "Constraint-aware weighted resource allocation paired with automatic recovery plans.",
        ),
        "what_if": (
            "What-If Scenario",
            "Isolated hypothetical scenario variant evaluated under custom parameters.",
        ),
    }
    label, desc = meta[track]
    return RaceTrackResult(
        track=track,
        label=label,
        description=desc,
        actions_taken=actions,
        metrics=_extract_metrics(eng),
        keyframes=keyframes,
    )


class RaceComparisonService:
    """Coordinates single-run Race View and multi-seed batch comparisons."""

    def __init__(self, engine: PortSimulationEngine) -> None:
        self.engine = engine

    def _base_engine(self, *, seed: int | None, use_current_state: bool) -> PortSimulationEngine:
        if use_current_state and (seed is None or seed == self.engine.seed):
            return self.engine.clone()
        chosen_seed = seed if seed is not None else self.engine.seed
        return PortSimulationEngine(seed=chosen_seed, session_id=f"race-{chosen_seed}")

    def compare(
        self,
        req: RaceCompareRequest,
        *,
        default_weights: WeightConfig,
    ) -> RaceCompareResponse:
        base = self._base_engine(seed=req.seed, use_current_state=req.use_current_state)
        requested_tracks = list(req.tracks or ["baseline_fcfs", "current", "recovery"])
        if (
            (req.what_if_disruption is not None or req.what_if_weights is not None)
            and "what_if" not in requested_tracks
        ):
            requested_tracks.append("what_if")

        results: dict[str, RaceTrackResult] = {}
        for tr in requested_tracks:
            tr_weights = (
                req.what_if_weights
                if tr == "what_if" and req.what_if_weights is not None
                else default_weights
            )
            tr_disruption = (
                req.what_if_disruption
                if tr == "what_if" and req.what_if_disruption is not None
                else req.inject_disruption
            )
            results[tr] = simulate_track(
                base_engine=base,
                track=tr,
                horizon_minutes=req.horizon_minutes,
                step_minutes=req.step_minutes,
                fcfs_reaction_delay_min=req.fcfs_reaction_delay_min,
                weights=tr_weights,
                disruption=tr_disruption,
            )

        deltas: dict[str, dict[str, float]] = {}
        baseline = results.get("baseline_fcfs")
        if baseline is not None:
            b_dict = baseline.metrics.model_dump(by_alias=True)
            for name, res in results.items():
                if name == "baseline_fcfs":
                    continue
                t_dict = res.metrics.model_dump(by_alias=True)
                deltas[name] = {
                    key: round(float(t_dict[key]) - float(b_dict[key]), 2)
                    for key in b_dict
                }

        return RaceCompareResponse(
            seed=base.seed,
            start_sim_time=round(base.sim_time, 4),
            horizon_minutes=req.horizon_minutes,
            fcfs_reaction_delay_min=req.fcfs_reaction_delay_min,
            comparison_method=(
                "Discrete-event deterministic SimPy replay across identical starting state "
                "and horizon; PortSync uses weighted constraint-aware heuristics (not "
                "claimed globally optimal)."
            ),
            metric_definitions=dict(METRIC_DEFINITIONS),
            tracks=results,
            deltas_vs_baseline=deltas,
        )

    def compare_multi_seed(
        self,
        req: MultiSeedRaceRequest,
        *,
        default_weights: WeightConfig,
    ) -> MultiSeedRaceResponse:
        seeds = [req.base_seed + idx for idx in range(req.seed_count)]
        track_names: list[RaceTrackName] = ["baseline_fcfs", "current", "recovery"]
        collected: dict[RaceTrackName, list[dict[str, float]]] = {t: [] for t in track_names}
        labels: dict[RaceTrackName, str] = {}

        for seed in seeds:
            base = PortSimulationEngine(seed=seed, session_id=f"multiseed-{seed}")
            for tr in track_names:
                res = simulate_track(
                    base_engine=base,
                    track=tr,
                    horizon_minutes=req.horizon_minutes,
                    step_minutes=req.step_minutes,
                    fcfs_reaction_delay_min=req.fcfs_reaction_delay_min,
                    weights=default_weights,
                    disruption=req.inject_disruption,
                )
                labels[tr] = res.label
                collected[tr].append(res.metrics.model_dump(by_alias=True))

        summaries: dict[str, MultiSeedTrackSummary] = {}
        for tr in track_names:
            rows = collected[tr]
            keys = list(rows[0].keys()) if rows else []
            stats: dict[str, MultiSeedStat] = {}
            for key in keys:
                vals = [float(r[key]) for r in rows]
                stats[key] = MultiSeedStat(
                    mean=round(sum(vals) / len(vals), 2),
                    min=round(min(vals), 2),
                    max=round(max(vals), 2),
                )
            summaries[tr] = MultiSeedTrackSummary(
                track=tr,
                label=labels[tr],
                metrics=stats,
            )

        rec_stats = summaries["recovery"].metrics
        base_stats = summaries["baseline_fcfs"].metrics
        mean_diff = {
            k: round(rec_stats[k].mean - base_stats[k].mean, 2)
            for k in rec_stats
        }

        return MultiSeedRaceResponse(
            base_seed=req.base_seed,
            seed_count=req.seed_count,
            seeds=seeds,
            horizon_minutes=req.horizon_minutes,
            fcfs_reaction_delay_min=req.fcfs_reaction_delay_min,
            comparison_method=(
                f"Paired deterministic simulation across {req.seed_count} consecutive seeds "
                f"starting at {req.base_seed}; reporting observed mean/min/max per metric."
            ),
            metric_definitions=dict(METRIC_DEFINITIONS),
            tracks=summaries,
            recovery_minus_baseline_mean=mean_diff,
        )
