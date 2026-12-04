"""Coordinated Phase 5 heuristic allocation service with preview and commit."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from fastapi import HTTPException

from app.allocation.berth_allocator import (
    check_berth_feasibility,
    recommend_berth_for_ship,
)
from app.allocation.crane_allocator import (
    check_crane_feasibility,
    recommend_crane_for_ship,
)
from app.allocation.fleet_allocator import (
    check_driver_feasibility,
    check_truck_feasibility,
    recommend_driver_for_truck,
    recommend_truck_for_job,
)
from app.allocation.models import (
    AllocationCommitItem,
    AllocationCommitRequest,
    AllocationCommitResponse,
    AllocationDecisionRecord,
    AllocationHistoryResponse,
    AllocationOverviewItem,
    AllocationOverviewResponse,
    AllocationPreviewRequest,
    AllocationPreviewResponse,
    AllocationRecommendation,
    AllocationResourceKind,
    WeightConfig,
)
from app.allocation.warehouse_allocator import (
    check_warehouse_feasibility,
    recommend_dispatch_for_container,
    recommend_warehouse_for_container,
)
from app.db.repository import SimulationRepository
from app.schemas.entities import Driver, Truck
from app.simulation.engine import PortSimulationEngine, derive_entities
from app.simulation.scenario import ScenarioBundle

MAX_RECOMMENDATION_AGE_MIN = 5.0


class AllocationService:
    """Orchestrates explainable, constraint-aware resource allocation over the SimPy engine."""

    def __init__(self, engine: PortSimulationEngine, repo: SimulationRepository) -> None:
        self.engine = engine
        self.repo = repo
        if self.repo.get_session(self.engine.session_id) is None:
            snap = self.engine.snapshot()
            self.repo.upsert_session(
                session_id=self.engine.session_id,
                scenario_id=snap.scenario_id,
                seed=snap.seed,
                sim_time=snap.sim_time,
                mode=snap.mode,
                speed=snap.speed,
                source=snap.source,
            )
        saved_weights = self.repo.get_weights(self.engine.session_id)
        self.weights = (
            WeightConfig.model_validate(saved_weights)
            if saved_weights is not None
            else WeightConfig()
        )
        self._rec_seq = 0
        self._dec_seq = 0
        self._preview_cache: dict[str, AllocationRecommendation] = {}

    def _next_rec_id(self) -> str:
        self._rec_seq += 1
        return f"REC-{self._rec_seq:04d}"

    def _next_dec_id(self) -> str:
        self._dec_seq += 1
        return f"DEC-{self._dec_seq:04d}"

    def reset_session_state(self) -> None:
        """Clear cached previews and reset decision log on simulation reset."""
        self._preview_cache.clear()
        self.repo.clear_allocation_decisions(self.engine.session_id)

    def get_weights(self) -> WeightConfig:
        return self.weights.model_copy()

    def update_weights(self, new_weights: WeightConfig) -> WeightConfig:
        self.weights = new_weights.model_copy()
        self.repo.save_weights(
            self.engine.session_id,
            self.weights.model_dump(by_alias=True),
        )
        # Existing cached recommendations were scored with old weights; invalidate them.
        self._preview_cache.clear()
        return self.weights.model_copy()

    def get_overview(self) -> AllocationOverviewResponse:
        bundle = self.engine.bundle
        sim_time = self.engine.sim_time

        berth_items = [
            AllocationOverviewItem(
                resource_kind="berth",
                resource_id=b.id,
                target_id=b.vessel_id,
                label=f"{b.code} · {b.name}",
                status=b.status,
                detail=(
                    f"Serving {b.vessel_id}"
                    if b.vessel_id
                    else f"Open ({b.length_m:.0f} m · {b.max_draft_m:.1f} m max draft)"
                ),
            )
            for b in bundle.berths
        ]

        crane_items: list[AllocationOverviewItem] = []
        for c in bundle.cranes:
            assigned = c.assigned_ship_id or self.engine.committed_crane_ship.get(c.id)
            crane_items.append(
                AllocationOverviewItem(
                    resource_kind="crane",
                    resource_id=c.id,
                    target_id=assigned,
                    label=f"{c.id} · {c.berth_id}",
                    status=c.status,
                    detail=(
                        f"Assigned to {assigned}"
                        if assigned
                        else f"Health {c.health:.0f}% · {c.status}"
                    ),
                )
            )

        driver_by_id = {d.id: d for d in bundle.drivers}
        fleet_items = []
        for truck in bundle.trucks:
            driver = driver_by_id.get(truck.driver_id) if truck.driver_id else None
            fleet_items.append(
                AllocationOverviewItem(
                    resource_kind="truck",
                    resource_id=truck.id,
                    target_id=truck.driver_id,
                    label=f"{truck.id} · {truck.plate}",
                    status=truck.status,
                    detail=(
                        f"Driver: {driver.name} ({driver.status}) · {truck.current_job}"
                        if driver
                        else f"Unpaired · {truck.current_job}"
                    ),
                )
            )

        wh_items = [
            AllocationOverviewItem(
                resource_kind="warehouse",
                resource_id=w.id,
                target_id=None,
                label=f"{w.id} · {w.name}",
                status=(
                    "Congested"
                    if (w.occupancy_teu / max(1, w.capacity_teu)) * 100.0 >= w.congestion_threshold
                    else "Normal"
                ),
                detail=f"{w.occupancy_teu}/{w.capacity_teu} TEU occupied",
            )
            for w in bundle.warehouses
        ]

        free_cars = sum(1 for c in bundle.train.cars if c.container_id is None)
        dispatch_items = [
            AllocationOverviewItem(
                resource_kind="dispatch",
                resource_id=bundle.train.id,
                target_id=None,
                label=bundle.train.name,
                status=bundle.train.status,
                detail=f"{free_cars}/{len(bundle.train.cars)} rail wagons free",
            )
        ]

        return AllocationOverviewResponse(
            sim_time=round(sim_time, 4),
            state_version=self.engine.state_version,
            weights=self.weights.model_copy(),
            berth_assignments=berth_items,
            crane_assignments=crane_items,
            fleet_assignments=fleet_items,
            warehouse_allocations=wh_items,
            dispatch_slots=dispatch_items,
        )

    def preview(self, req: AllocationPreviewRequest) -> AllocationPreviewResponse:
        """Compute recommendations without mutating authoritative simulation state."""
        weights = req.weights if req.weights is not None else self.weights
        sim_time = self.engine.sim_time
        state_version = self.engine.state_version

        # Work strictly on deep copies so preview can never leak mutations.
        bundle = self._clone_bundle(self.engine.bundle)
        committed_cranes = deepcopy(self.engine.committed_crane_ship)
        active_truck_jobs = deepcopy(self.engine.active_truck_jobs)

        recs: list[AllocationRecommendation] = []
        if req.resource_kind is not None and req.target_id is not None:
            rec = self._evaluate_single(
                resource_kind=req.resource_kind,
                target_id=req.target_id,
                task_id=req.task_id or f"TASK-{req.resource_kind.upper()}-{req.target_id}",
                task_label=req.task_label,
                bundle=bundle,
                committed_cranes=committed_cranes,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )
            recs.append(rec)
        else:
            recs = self._evaluate_coordinated(
                resource_kind=req.resource_kind,
                bundle=bundle,
                committed_cranes=committed_cranes,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        for rec in recs:
            self._preview_cache[rec.id] = rec
        # Bound cache size
        if len(self._preview_cache) > 400:
            excess = len(self._preview_cache) - 400
            for k in list(self._preview_cache.keys())[:excess]:
                self._preview_cache.pop(k, None)

        return AllocationPreviewResponse(
            sim_time=round(sim_time, 4),
            state_version=state_version,
            weights_used=weights.model_copy(),
            recommendations=recs,
        )

    def _clone_bundle(self, bundle: ScenarioBundle) -> ScenarioBundle:
        return ScenarioBundle(
            ships=[s.model_copy(deep=True) for s in bundle.ships],
            berths=[b.model_copy(deep=True) for b in bundle.berths],
            cranes=[c.model_copy(deep=True) for c in bundle.cranes],
            trucks=[t.model_copy(deep=True) for t in bundle.trucks],
            drivers=[d.model_copy(deep=True) for d in bundle.drivers],
            containers=[c.model_copy(deep=True) for c in bundle.containers],
            warehouses=[w.model_copy(deep=True) for w in bundle.warehouses],
            train=bundle.train.model_copy(deep=True),
        )

    def _evaluate_single(
        self,
        *,
        resource_kind: AllocationResourceKind,
        target_id: str,
        task_id: str,
        task_label: str | None,
        bundle: ScenarioBundle,
        committed_cranes: dict[str, str],
        active_truck_jobs: dict[str, dict[str, str]],
        sim_time: float,
        state_version: int,
        weights: WeightConfig,
    ) -> AllocationRecommendation:
        rec_id = self._next_rec_id()

        if resource_kind == "berth":
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            if ship is None:
                raise HTTPException(status_code=404, detail=f"Vessel {target_id} not found.")
            return recommend_berth_for_ship(
                rec_id=rec_id,
                task_id=task_id,
                task_label=task_label or f"Berth allocation for {ship.name}",
                ship=ship,
                berths=bundle.berths,
                ships=bundle.ships,
                cranes=bundle.cranes,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        if resource_kind == "crane":
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            if ship is None:
                raise HTTPException(status_code=404, detail=f"Vessel {target_id} not found.")
            return recommend_crane_for_ship(
                rec_id=rec_id,
                task_id=task_id,
                task_label=task_label or f"Crane assignment for {ship.name}",
                ship=ship,
                cranes=bundle.cranes,
                berths=bundle.berths,
                committed_crane_ship=committed_cranes,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        if resource_kind == "truck":
            container = next((c for c in bundle.containers if c.id == target_id), None)
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            if container is not None:
                prio = container.priority
                label = task_label or f"Quay transfer for {container.id}"
            elif ship is not None:
                prio = ship.priority
                label = task_label or f"Tractor support for {ship.name}"
            else:
                raise HTTPException(
                    status_code=404,
                    detail=f"Target container or vessel {target_id} not found.",
                )
            return recommend_truck_for_job(
                rec_id=rec_id,
                task_id=task_id,
                task_label=label,
                target_id=target_id,
                priority=prio,
                trucks=bundle.trucks,
                drivers=bundle.drivers,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        if resource_kind == "driver":
            truck = next((t for t in bundle.trucks if t.id == target_id), None)
            if truck is None:
                raise HTTPException(status_code=404, detail=f"Tractor {target_id} not found.")
            # Allow drivers parked on a Maintenance tractor (like D-12 on V-12) to be reassigned.
            eval_drivers = self._drivers_for_assignment(bundle.drivers, bundle.trucks)
            return recommend_driver_for_truck(
                rec_id=rec_id,
                task_id=task_id,
                task_label=task_label or f"Driver pairing for {truck.id}",
                target_truck=truck,
                drivers=eval_drivers,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        if resource_kind == "warehouse":
            container = next((c for c in bundle.containers if c.id == target_id), None)
            if container is None:
                raise HTTPException(status_code=404, detail=f"Container {target_id} not found.")
            return recommend_warehouse_for_container(
                rec_id=rec_id,
                task_id=task_id,
                task_label=task_label or f"Warehouse allocation for {container.id}",
                container=container,
                warehouses=bundle.warehouses,
                containers=bundle.containers,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        if resource_kind == "dispatch":
            container = next((c for c in bundle.containers if c.id == target_id), None)
            if container is None:
                raise HTTPException(status_code=404, detail=f"Container {target_id} not found.")
            return recommend_dispatch_for_container(
                rec_id=rec_id,
                task_id=task_id,
                task_label=task_label or f"Outbound dispatch slot for {container.id}",
                container=container,
                train=bundle.train,
                trucks=bundle.trucks,
                drivers=bundle.drivers,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=state_version,
                weights=weights,
            )

        raise HTTPException(status_code=422, detail=f"Unsupported resource kind: {resource_kind}")

    @staticmethod
    def _drivers_for_assignment(drivers: list[Driver], trucks: list[Truck]) -> list[Driver]:
        """Treat a driver whose seated tractor is in Maintenance as free for reassignment."""
        maint_truck_ids = {t.id for t in trucks if t.maintenance}
        out: list[Driver] = []
        for d in drivers:
            if d.assigned_vehicle_id in maint_truck_ids:
                out.append(d.model_copy(update={"assigned_vehicle_id": None}))
            else:
                out.append(d)
        return out

    def _evaluate_coordinated(
        self,
        *,
        resource_kind: AllocationResourceKind | None,
        bundle: ScenarioBundle,
        committed_cranes: dict[str, str],
        active_truck_jobs: dict[str, dict[str, str]],
        sim_time: float,
        state_version: int,
        weights: WeightConfig,
    ) -> list[AllocationRecommendation]:
        recs: list[AllocationRecommendation] = []
        kinds: tuple[AllocationResourceKind, ...] = (
            (resource_kind,)
            if resource_kind is not None
            else ("berth", "crane", "driver", "truck", "warehouse", "dispatch")
        )

        if "berth" in kinds:
            pending_ships = [
                s
                for s in bundle.ships
                if s.status in ("Scheduled", "Approaching", "Delayed") or s.berth_id is None
            ]
            for ship in pending_ships[:4]:
                rec = self._evaluate_single(
                    resource_kind="berth",
                    target_id=ship.id,
                    task_id=f"TASK-BERTH-{ship.id}",
                    task_label=f"Berth allocation for {ship.name}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None:
                    ship.berth_id = rec.recommended.resource_id

        if "crane" in kinds:
            active_ships = [
                s
                for s in bundle.ships
                if s.status in ("Arrived", "Berthed", "Loading", "Approaching")
            ]
            for ship in active_ships[:3]:
                rec = self._evaluate_single(
                    resource_kind="crane",
                    target_id=ship.id,
                    task_id=f"TASK-CRANE-{ship.id}",
                    task_label=f"Crane assignment for {ship.name}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None:
                    committed_cranes[rec.recommended.resource_id] = ship.id

        if "driver" in kinds:
            unpaired_trucks = [
                t for t in bundle.trucks if not t.maintenance and t.driver_id is None
            ]
            for truck in unpaired_trucks[:2]:
                rec = self._evaluate_single(
                    resource_kind="driver",
                    target_id=truck.id,
                    task_id=f"TASK-DRIVER-{truck.id}",
                    task_label=f"Driver pairing for {truck.id}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None:
                    truck.driver_id = rec.recommended.resource_id
                    for d in bundle.drivers:
                        if d.id == rec.recommended.resource_id:
                            d.assigned_vehicle_id = truck.id

        if "truck" in kinds:
            pending_boxes = [
                c for c in bundle.containers if c.status in ("Waiting", "Allocated", "Loading")
            ][:3]
            for box in pending_boxes:
                rec = self._evaluate_single(
                    resource_kind="truck",
                    target_id=box.id,
                    task_id=f"TASK-TRUCK-{box.id}",
                    task_label=f"Quay transfer for {box.id}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None:
                    active_truck_jobs[rec.recommended.resource_id] = {
                        "taskId": rec.task_id,
                        "taskLabel": rec.task_label,
                        "targetId": box.id,
                    }

        if "warehouse" in kinds:
            inbound_boxes = [
                c for c in bundle.containers if sim_time < c.timeline.yard_at
            ][:3]
            for box in inbound_boxes:
                rec = self._evaluate_single(
                    resource_kind="warehouse",
                    target_id=box.id,
                    task_id=f"TASK-WH-{box.id}",
                    task_label=f"Warehouse allocation for {box.id}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None:
                    box.warehouse_id = rec.recommended.resource_id

        if "dispatch" in kinds:
            dispatch_boxes = [
                c for c in bundle.containers if sim_time < c.timeline.deliver_at
            ][:2]
            for box in dispatch_boxes:
                rec = self._evaluate_single(
                    resource_kind="dispatch",
                    target_id=box.id,
                    task_id=f"TASK-DISPATCH-{box.id}",
                    task_label=f"Outbound dispatch for {box.id}",
                    bundle=bundle,
                    committed_cranes=committed_cranes,
                    active_truck_jobs=active_truck_jobs,
                    sim_time=sim_time,
                    state_version=state_version,
                    weights=weights,
                )
                recs.append(rec)
                if rec.recommended is not None and rec.recommended.resource_id.startswith("RAIL:"):
                    car_id = rec.recommended.resource_id.split(":", 1)[1]
                    for car in bundle.train.cars:
                        if car.id == car_id:
                            car.container_id = box.id

        return recs

    def commit(self, req: AllocationCommitRequest) -> AllocationCommitResponse:
        """Revalidate against latest state and atomically commit feasible assignments."""
        items: list[AllocationCommitItem] = list(req.assignments)
        if not items:
            if (
                req.recommendation_id is None
                and (req.resource_kind is None or req.target_id is None or req.resource_id is None)
            ):
                raise HTTPException(
                    status_code=422,
                    detail=(
                        "Provide either recommendationId, "
                        "(resourceKind, targetId, resourceId), or assignments."
                    ),
                )
            items = [
                AllocationCommitItem(
                    recommendation_id=req.recommendation_id,
                    resource_kind=req.resource_kind,
                    target_id=req.target_id,
                    resource_id=req.resource_id,
                    task_label=req.task_label,
                )
            ]

        sim_time = self.engine.sim_time
        resolved: list[
            tuple[AllocationCommitItem, AllocationResourceKind, str, str, str, float, str]
        ] = []

        # Validate against a working clone first so partial batches never mutate state.
        work_bundle = self._clone_bundle(self.engine.bundle)
        work_cranes = deepcopy(self.engine.committed_crane_ship)
        work_truck_jobs = deepcopy(self.engine.active_truck_jobs)

        for item in items:
            cached: AllocationRecommendation | None = None
            if item.recommendation_id is not None:
                cached = self._preview_cache.get(item.recommendation_id)
                if cached is None:
                    self._record_rejection(
                        recommendation_id=item.recommendation_id,
                        resource_kind=item.resource_kind or "berth",
                        target_id=item.target_id or "unknown",
                        resource_id=item.resource_id or "unknown",
                        task_label=item.task_label or "Unknown recommendation",
                        reason="Recommendation ID is unknown or expired after simulation reset.",
                    )
                    raise HTTPException(
                        status_code=409,
                        detail=f"Stale or unknown recommendationId: {item.recommendation_id}",
                    )
                if cached.committed:
                    self._record_rejection(
                        recommendation_id=cached.id,
                        resource_kind=cached.resource_kind,
                        target_id=cached.target_id,
                        resource_id=item.resource_id
                        or (cached.recommended.resource_id if cached.recommended else "none"),
                        task_label=cached.task_label,
                        reason="Recommendation was already committed.",
                    )
                    raise HTTPException(
                        status_code=409,
                        detail=f"Recommendation {cached.id} has already been committed.",
                    )
                if cached.state_version != self.engine.state_version:
                    self._record_rejection(
                        recommendation_id=cached.id,
                        resource_kind=cached.resource_kind,
                        target_id=cached.target_id,
                        resource_id=item.resource_id
                        or (cached.recommended.resource_id if cached.recommended else "none"),
                        task_label=cached.task_label,
                        reason=(
                            f"Stale recommendation: issued at stateVersion {cached.state_version}, "
                            f"current stateVersion is {self.engine.state_version}."
                        ),
                    )
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Stale recommendation {cached.id}: simulation state changed "
                            "since preview."
                        ),
                    )
                if abs(sim_time - cached.created_at) > MAX_RECOMMENDATION_AGE_MIN:
                    self._record_rejection(
                        recommendation_id=cached.id,
                        resource_kind=cached.resource_kind,
                        target_id=cached.target_id,
                        resource_id=item.resource_id
                        or (cached.recommended.resource_id if cached.recommended else "none"),
                        task_label=cached.task_label,
                        reason=(
                            f"Stale recommendation: generated at t={cached.created_at:.1f}, "
                            f"current simTime={sim_time:.1f} exceeds "
                            f"{MAX_RECOMMENDATION_AGE_MIN:.0f} min validity window."
                        ),
                    )
                    raise HTTPException(
                        status_code=409,
                        detail=(
                            f"Stale recommendation {cached.id}: simulation clock advanced "
                            "past validity window."
                        ),
                    )

            kind = item.resource_kind or (cached.resource_kind if cached else None)
            target_id = item.target_id or (cached.target_id if cached else None)
            resource_id = item.resource_id or (
                cached.recommended.resource_id
                if cached and cached.recommended is not None
                else None
            )
            task_label = item.task_label or (
                cached.task_label if cached else f"{kind} allocation for {target_id}"
            )

            if kind is None or target_id is None or resource_id is None:
                raise HTTPException(
                    status_code=409,
                    detail="No feasible resource selected to commit.",
                )

            score, expl = self._validate_and_apply_on_clone(
                resource_kind=kind,
                target_id=target_id,
                resource_id=resource_id,
                task_id=cached.task_id if cached else f"COMMIT-{target_id}",
                task_label=task_label,
                bundle=work_bundle,
                committed_cranes=work_cranes,
                active_truck_jobs=work_truck_jobs,
                sim_time=sim_time,
                rec_id=item.recommendation_id,
            )
            resolved.append(
                (item, kind, target_id, resource_id, task_label, score, expl)
            )

        # Apply validated mutations to live engine atomically
        decisions: list[AllocationDecisionRecord] = []
        updated_kinds: set[str] = set()
        for item, kind, target_id, resource_id, task_label, score, expl in resolved:
            self._apply_live(
                kind=kind,
                target_id=target_id,
                resource_id=resource_id,
                task_id=(
                    self._preview_cache[item.recommendation_id].task_id
                    if item.recommendation_id and item.recommendation_id in self._preview_cache
                    else f"COMMIT-{target_id}"
                ),
                task_label=task_label,
            )
            updated_kinds.add(kind)

            if item.recommendation_id and item.recommendation_id in self._preview_cache:
                self._preview_cache[item.recommendation_id].committed = True

            record = AllocationDecisionRecord(
                id=self._next_dec_id(),
                recommendation_id=item.recommendation_id,
                resource_kind=kind,
                target_id=target_id,
                resource_id=resource_id,
                task_label=task_label,
                outcome="committed",
                total_score=score,
                explanation=expl,
                sim_time=round(self.engine.sim_time, 4),
            )
            decisions.append(record)
            self.repo.save_allocation_decision(
                session_id=self.engine.session_id,
                decision_id=record.id,
                recommendation_id=record.recommendation_id,
                resource_kind=record.resource_kind,
                target_id=record.target_id,
                resource_id=record.resource_id,
                task_label=record.task_label,
                outcome=record.outcome,
                total_score=record.total_score,
                explanation=record.explanation,
                rejected_reason=None,
                sim_time=record.sim_time,
            )

        snap = self.engine.snapshot()
        updated_entities: dict[str, Any] = {
            "ships": [s.model_dump(by_alias=True) for s in snap.ships],
            "berths": [b.model_dump(by_alias=True) for b in snap.berths],
            "cranes": [c.model_dump(by_alias=True) for c in snap.cranes],
            "trucks": [t.model_dump(by_alias=True) for t in snap.trucks],
            "drivers": [d.model_dump(by_alias=True) for d in snap.drivers],
            "containers": [c.model_dump(by_alias=True) for c in snap.containers],
            "warehouses": [w.model_dump(by_alias=True) for w in snap.warehouses],
            "train": snap.train.model_dump(by_alias=True),
        }

        return AllocationCommitResponse(
            sim_time=snap.sim_time,
            state_version=self.engine.state_version,
            committed=decisions,
            updated_entities=updated_entities,
        )

    def _validate_and_apply_on_clone(
        self,
        *,
        resource_kind: AllocationResourceKind,
        target_id: str,
        resource_id: str,
        task_id: str,
        task_label: str,
        bundle: ScenarioBundle,
        committed_cranes: dict[str, str],
        active_truck_jobs: dict[str, dict[str, str]],
        sim_time: float,
        rec_id: str | None,
    ) -> tuple[float, str]:
        if resource_kind == "berth":
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            berth = next((b for b in bundle.berths if b.id == resource_id), None)
            if ship is None or berth is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Ship {target_id} or Berth {resource_id} not found.",
                )
            feasible, reasons, _ = check_berth_feasibility(ship, berth, bundle.ships, sim_time)
            if not feasible:
                reason = "; ".join(reasons)
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            rec = recommend_berth_for_ship(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                ship=ship,
                berths=[berth],
                ships=bundle.ships,
                cranes=bundle.cranes,
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            ship.berth_id = berth.id
            score = rec.recommended.total_score if rec.recommended else 0.0
            return score, rec.explanation

        if resource_kind == "crane":
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            crane = next((c for c in bundle.cranes if c.id == resource_id), None)
            if ship is None or crane is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Ship {target_id} or Crane {resource_id} not found.",
                )
            feasible, reasons = check_crane_feasibility(crane, ship, committed_cranes)
            if not feasible:
                reason = "; ".join(reasons)
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            rec = recommend_crane_for_ship(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                ship=ship,
                cranes=[crane],
                berths=bundle.berths,
                committed_crane_ship=committed_cranes,
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            committed_cranes[crane.id] = ship.id
            crane.assigned_ship_id = ship.id
            score = rec.recommended.total_score if rec.recommended else 0.0
            return score, rec.explanation

        if resource_kind == "truck":
            truck = next((t for t in bundle.trucks if t.id == resource_id), None)
            if truck is None:
                raise HTTPException(status_code=404, detail=f"Tractor {resource_id} not found.")
            container = next((c for c in bundle.containers if c.id == target_id), None)
            ship = next((s for s in bundle.ships if s.id == target_id), None)
            if container is None and ship is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Target {target_id} not found.",
                )
            feasible, reasons, _ = check_truck_feasibility(
                truck, bundle.drivers, active_truck_jobs, task_id
            )
            if not feasible:
                reason = "; ".join(reasons)
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            prio = container.priority if container else ship.priority  # type: ignore[union-attr]
            rec = recommend_truck_for_job(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                target_id=target_id,
                priority=prio,
                trucks=[truck],
                drivers=bundle.drivers,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            active_truck_jobs[truck.id] = {
                "taskId": task_id,
                "taskLabel": task_label,
                "targetId": target_id,
            }
            score = rec.recommended.total_score if rec.recommended else 0.0
            return score, rec.explanation

        if resource_kind == "driver":
            truck = next((t for t in bundle.trucks if t.id == target_id), None)
            driver = next((d for d in bundle.drivers if d.id == resource_id), None)
            if truck is None or driver is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Tractor {target_id} or Driver {resource_id} not found.",
                )
            if truck.driver_id is not None and truck.driver_id != driver.id:
                existing_d = next((d for d in bundle.drivers if d.id == truck.driver_id), None)
                if existing_d is not None and existing_d.status == "On Duty":
                    reason = (
                        f"Tractor {truck.id} already paired with On Duty driver "
                        f"{existing_d.name} ({existing_d.id}); release seat before reassigning."
                    )
                    self._record_rejection(
                        recommendation_id=rec_id,
                        resource_kind=resource_kind,
                        target_id=target_id,
                        resource_id=resource_id,
                        task_label=task_label,
                        reason=reason,
                    )
                    raise HTTPException(status_code=409, detail=reason)

            eval_drivers = self._drivers_for_assignment(bundle.drivers, bundle.trucks)
            eval_driver = next(d for d in eval_drivers if d.id == driver.id)
            feasible, reasons = check_driver_feasibility(eval_driver, truck)
            if not feasible:
                reason = "; ".join(reasons)
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            rec = recommend_driver_for_truck(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                target_truck=truck,
                drivers=[eval_driver],
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            truck.driver_id = driver.id
            driver.assigned_vehicle_id = truck.id
            score = rec.recommended.total_score if rec.recommended else 0.0
            return score, rec.explanation

        if resource_kind == "warehouse":
            container = next((c for c in bundle.containers if c.id == target_id), None)
            wh = next((w for w in bundle.warehouses if w.id == resource_id), None)
            if container is None or wh is None:
                raise HTTPException(
                    status_code=404,
                    detail=f"Container {target_id} or Warehouse {resource_id} not found.",
                )
            feasible, reasons, _, _ = check_warehouse_feasibility(
                container, wh, bundle.containers, sim_time
            )
            if not feasible:
                reason = "; ".join(reasons)
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            rec = recommend_warehouse_for_container(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                container=container,
                warehouses=[wh],
                containers=bundle.containers,
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            container.warehouse_id = wh.id
            refreshed = derive_entities(bundle, sim_time, committed_cranes)
            bundle.warehouses = refreshed.warehouses
            score = rec.recommended.total_score if rec.recommended else 0.0
            return score, rec.explanation

        if resource_kind == "dispatch":
            container = next((c for c in bundle.containers if c.id == target_id), None)
            if container is None:
                raise HTTPException(status_code=404, detail=f"Container {target_id} not found.")
            rec = recommend_dispatch_for_container(
                rec_id="CHECK",
                task_id=task_id,
                task_label=task_label,
                container=container,
                train=bundle.train,
                trucks=bundle.trucks,
                drivers=bundle.drivers,
                active_truck_jobs=active_truck_jobs,
                sim_time=sim_time,
                state_version=self.engine.state_version,
                weights=self.weights,
            )
            chosen = next((c for c in rec.candidates if c.resource_id == resource_id), None)
            if chosen is None or not chosen.eligible:
                reason = (
                    chosen.rejected_reason
                    if chosen and chosen.rejected_reason
                    else f"Dispatch slot {resource_id} is unavailable or ineligible."
                )
                self._record_rejection(
                    recommendation_id=rec_id,
                    resource_kind=resource_kind,
                    target_id=target_id,
                    resource_id=resource_id,
                    task_label=task_label,
                    reason=reason,
                )
                raise HTTPException(status_code=409, detail=reason)
            if resource_id.startswith("RAIL:"):
                car_id = resource_id.split(":", 1)[1]
                for car in bundle.train.cars:
                    if car.id == car_id:
                        car.container_id = container.id
            return chosen.total_score, rec.explanation

        raise HTTPException(status_code=422, detail=f"Unsupported resource kind: {resource_kind}")

    def _apply_live(
        self,
        *,
        kind: AllocationResourceKind,
        target_id: str,
        resource_id: str,
        task_id: str,
        task_label: str,
    ) -> None:
        if kind == "berth":
            self.engine.assign_ship_berth(target_id, resource_id)
        elif kind == "crane":
            self.engine.assign_crane_ship(resource_id, target_id)
        elif kind == "truck":
            self.engine.assign_truck_job(resource_id, task_id, target_id, task_label)
        elif kind == "driver":
            self.engine.assign_driver_truck(resource_id, target_id)
        elif kind == "warehouse":
            self.engine.assign_container_warehouse(target_id, resource_id)
        elif kind == "dispatch":
            self.engine.assign_container_dispatch(target_id, resource_id)

    def _record_rejection(
        self,
        *,
        recommendation_id: str | None,
        resource_kind: AllocationResourceKind,
        target_id: str,
        resource_id: str,
        task_label: str,
        reason: str,
    ) -> None:
        sim_time = round(self.engine.sim_time, 4)
        record = AllocationDecisionRecord(
            id=self._next_dec_id(),
            recommendation_id=recommendation_id,
            resource_kind=resource_kind,
            target_id=target_id,
            resource_id=resource_id,
            task_label=task_label,
            outcome="rejected",
            total_score=0.0,
            explanation=f"Allocation rejected: {reason}",
            rejected_reason=reason,
            sim_time=sim_time,
        )
        self.repo.save_allocation_decision(
            session_id=self.engine.session_id,
            decision_id=record.id,
            recommendation_id=record.recommendation_id,
            resource_kind=record.resource_kind,
            target_id=record.target_id,
            resource_id=record.resource_id,
            task_label=record.task_label,
            outcome=record.outcome,
            total_score=record.total_score,
            explanation=record.explanation,
            rejected_reason=record.rejected_reason,
            sim_time=record.sim_time,
        )
        self.engine.push_event(
            category="system",
            severity="warning",
            title=f"Allocation rejected ({resource_kind} {resource_id})",
            detail=reason,
            entity_id=target_id,
        )
        self.repo.append_events(self.engine.session_id, [self.engine.events[0]])

    def get_history(self, limit: int = 100) -> AllocationHistoryResponse:
        rows = self.repo.list_allocation_decisions(self.engine.session_id, limit=limit)
        history = [
            AllocationDecisionRecord(
                id=row["id"],
                recommendation_id=row["recommendation_id"],
                resource_kind=row["resource_kind"],
                target_id=row["target_id"],
                resource_id=row["resource_id"],
                task_label=row["task_label"],
                outcome=row["outcome"],
                total_score=row["total_score"],
                explanation=row["explanation"],
                rejected_reason=row["rejected_reason"],
                sim_time=row["sim_time"],
            )
            for row in rows
        ]
        return AllocationHistoryResponse(count=len(history), history=history)
