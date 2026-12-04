"""Operational disruption detector and controlled simulated disruption injector."""

from __future__ import annotations

from fastapi import HTTPException

from app.recovery.models import (
    DisruptionInjectRequest,
    DisruptionRecord,
    DisruptionSeverity,
    DisruptionType,
)
from app.simulation.engine import PortSimulationEngine, derive_entities
from app.simulation.scenario import ScenarioBundle


class DisruptionDetector:
    """Detects and deduplicates simulated operational disruptions from live state."""

    def __init__(self) -> None:
        self._seq = 0

    def _next_id(self) -> str:
        self._seq += 1
        return f"DIS-{self._seq:04d}"

    def detect(
        self,
        bundle: ScenarioBundle,
        sim_time: float,
        existing: dict[str, DisruptionRecord],
        *,
        road_congestion_factor: float = 1.0,
    ) -> tuple[list[DisruptionRecord], dict[str, DisruptionRecord]]:
        """Scan authoritative state for disruptions, avoiding duplicate active records."""
        candidates: list[DisruptionRecord] = []

        # 1. Crane failures & 10. Crane maintenance conflicts
        for crane in bundle.cranes:
            if crane.failed or crane.status == "Failed":
                ships_at_berth = [
                    s.id
                    for s in bundle.ships
                    if s.berth_id == crane.berth_id and s.status != "Completed"
                ]
                containers_aff = [
                    c.id
                    for c in bundle.containers
                    if c.crane_id == crane.id or c.ship_id in ships_at_berth
                ]
                candidates.append(
                    self._make_record(
                        dtype="crane_failure",
                        severity="critical",
                        res_id=crane.id,
                        res_kind="crane",
                        vessels=ships_at_berth,
                        containers=containers_aff,
                        t=sim_time,
                        desc=(
                            f"Gantry {crane.id} at {crane.berth_id} is Failed "
                            f"(health {crane.health:.0f}%, locked out)."
                        ),
                        delay_min=42.0 if ships_at_berth else 15.0,
                    )
                )
            elif crane.maintenance or crane.status == "Maintenance":
                active_vessels = [
                    s.id
                    for s in bundle.ships
                    if s.berth_id == crane.berth_id
                    and s.status in ("Approaching", "Arrived", "Berthed", "Loading")
                ]
                if active_vessels:
                    containers_aff = [
                        c.id for c in bundle.containers if c.ship_id in active_vessels
                    ]
                    candidates.append(
                        self._make_record(
                            dtype="resource_maintenance_conflict",
                            severity="warning",
                            res_id=crane.id,
                            res_kind="crane",
                            vessels=active_vessels,
                            containers=containers_aff,
                            t=sim_time,
                            desc=(
                                f"Gantry {crane.id} in maintenance at {crane.berth_id} "
                                f"while vessel(s) {', '.join(active_vessels)} require service."
                            ),
                            delay_min=28.0,
                        )
                    )

        # 2. Berth unavailable
        for berth in bundle.berths:
            if berth.status in ("Maintenance", "Unavailable"):
                ships_aff = [
                    s.id
                    for s in bundle.ships
                    if s.berth_id == berth.id and s.status != "Completed"
                ]
                containers_aff = [c.id for c in bundle.containers if c.ship_id in ships_aff]
                candidates.append(
                    self._make_record(
                        dtype="berth_unavailable",
                        severity="critical" if ships_aff else "warning",
                        res_id=berth.id,
                        res_kind="berth",
                        vessels=ships_aff,
                        containers=containers_aff,
                        t=sim_time,
                        desc=(
                            f"{berth.name} ({berth.id}) is {berth.status}; "
                            f"{len(ships_aff)} vessel call(s) impacted."
                        ),
                        delay_min=55.0 if ships_aff else 20.0,
                    )
                )

        # 1 (cont). Vessel arrival delay
        for ship in bundle.ships:
            if ship.status == "Delayed" or (
                ship.delayed and ship.delay_min > 0 and ship.status != "Completed"
            ):
                containers_aff = [c.id for c in bundle.containers if c.ship_id == ship.id]
                candidates.append(
                    self._make_record(
                        dtype="vessel_arrival_delay",
                        severity="critical" if ship.priority == "Critical" else "warning",
                        res_id=ship.id,
                        res_kind="ship",
                        vessels=[ship.id],
                        containers=containers_aff,
                        t=sim_time,
                        desc=(
                            f"{ship.name} ({ship.id}) delayed by {ship.delay_min:.0f} min "
                            f"against berth {ship.berth_id or 'unallocated'}."
                        ),
                        delay_min=float(ship.delay_min),
                    )
                )

        # 4. Tractor breakdown / workshop or critically low fuel
        for truck in bundle.trucks:
            if truck.maintenance or truck.fuel < 20.0:
                reason = (
                    "in workshop maintenance"
                    if truck.maintenance
                    else f"low fuel ({truck.fuel:.0f}%)"
                )
                containers_aff = [
                    c.id
                    for c in bundle.containers
                    if c.truck_id == truck.id and c.status != "Delivered"
                ]
                candidates.append(
                    self._make_record(
                        dtype="tractor_breakdown",
                        severity="warning" if truck.fuel >= 15.0 else "critical",
                        res_id=truck.id,
                        res_kind="truck",
                        vessels=[],
                        containers=containers_aff,
                        t=sim_time,
                        desc=f"Tractor {truck.id} unavailable ({reason}).",
                        delay_min=22.0 if containers_aff else 10.0,
                    )
                )

        # 5. Driver unavailable
        for driver in bundle.drivers:
            if driver.status in ("Absent", "Break", "Rest") and (
                driver.status == "Absent" or driver.assigned_vehicle_id is not None
            ):
                containers_aff = (
                    [
                        c.id
                        for c in bundle.containers
                        if c.truck_id == driver.assigned_vehicle_id and c.status != "Delivered"
                    ]
                    if driver.assigned_vehicle_id
                    else []
                )
                candidates.append(
                    self._make_record(
                        dtype="driver_unavailable",
                        severity="warning",
                        res_id=driver.id,
                        res_kind="driver",
                        vessels=[],
                        containers=containers_aff,
                        t=sim_time,
                        desc=(
                            f"Driver {driver.name} ({driver.id}) is {driver.status}"
                            + (
                                f" while paired to {driver.assigned_vehicle_id}."
                                if driver.assigned_vehicle_id
                                else "."
                            )
                        ),
                        delay_min=18.0 if driver.assigned_vehicle_id else 8.0,
                    )
                )

        # 6. Warehouse congestion
        for wh in bundle.warehouses:
            fill_pct = (wh.occupancy_teu / max(1, wh.capacity_teu)) * 100.0
            if fill_pct >= wh.congestion_threshold:
                containers_aff = [
                    c.id
                    for c in bundle.containers
                    if c.warehouse_id == wh.id and sim_time < c.timeline.dispatch_at
                ]
                candidates.append(
                    self._make_record(
                        dtype="warehouse_congestion",
                        severity="critical" if fill_pct >= 95.0 else "warning",
                        res_id=wh.id,
                        res_kind="warehouse",
                        vessels=[],
                        containers=containers_aff,
                        t=sim_time,
                        desc=(
                            f"{wh.name} ({wh.id}) at {fill_pct:.1f}% occupancy "
                            f"({wh.occupancy_teu}/{wh.capacity_teu} TEU, "
                            f"threshold {wh.congestion_threshold}%)."
                        ),
                        delay_min=round(max(10.0, (fill_pct - wh.congestion_threshold) * 2.5), 1),
                    )
                )

        # 7. Container processing delay
        delayed_boxes = [
            c for c in bundle.containers if c.delayed and c.status != "Delivered"
        ]
        if delayed_boxes:
            ship_ids = sorted({c.ship_id for c in delayed_boxes})
            candidates.append(
                self._make_record(
                    dtype="container_processing_delay",
                    severity="warning",
                    res_id="MANIFEST-DELAYED",
                    res_kind="container",
                    vessels=ship_ids,
                    containers=[c.id for c in delayed_boxes],
                    t=sim_time,
                    desc=(
                        f"{len(delayed_boxes)} tracked container(s) flagged delayed "
                        f"across {len(ship_ids)} vessel(s)."
                    ),
                    delay_min=20.0,
                )
            )

        # 8. Rail departure delay
        if bundle.train.status == "Delayed":
            rail_boxes = [
                c.id
                for c in bundle.containers
                if c.yard_bay.startswith("R") and c.status != "Delivered"
            ]
            candidates.append(
                self._make_record(
                    dtype="rail_departure_delay",
                    severity="warning",
                    res_id=bundle.train.id,
                    res_kind="train",
                    vessels=[],
                    containers=rail_boxes,
                    t=sim_time,
                    desc=f"Rail service {bundle.train.name} ({bundle.train.id}) delayed.",
                    delay_min=35.0,
                )
            )

        # 9. Road dispatch congestion
        if road_congestion_factor < 1.0:
            road_boxes = [
                c.id
                for c in bundle.containers
                if not c.yard_bay.startswith("R") and c.status != "Delivered"
            ]
            delay_est = round(25.0 * (1.0 / max(0.2, road_congestion_factor) - 1.0), 1)
            candidates.append(
                self._make_record(
                    dtype="road_dispatch_congestion",
                    severity="critical" if road_congestion_factor <= 0.5 else "warning",
                    res_id="ROAD-LOOP",
                    res_kind="road",
                    vessels=[],
                    containers=road_boxes,
                    t=sim_time,
                    desc=(
                        f"Terminal road loop throughput reduced to "
                        f"{road_congestion_factor * 100:.0f}% due to congestion."
                    ),
                    delay_min=delay_est,
                )
            )

        # Merge with existing records using dedupe_key
        updated: dict[str, DisruptionRecord] = {}
        active_keys: set[str] = set()
        newly_detected: list[DisruptionRecord] = []

        for cand in candidates:
            active_keys.add(cand.dedupe_key)
            prev = existing.get(cand.dedupe_key)
            if prev is not None and prev.operational_status != "resolved":
                # Update affected lists and severity without creating a duplicate ID
                merged = prev.model_copy(
                    update={
                        "severity": cand.severity,
                        "affected_vessels": cand.affected_vessels,
                        "affected_containers": cand.affected_containers,
                        "description": cand.description,
                        "estimated_delay_min": cand.estimated_delay_min,
                    }
                )
                updated[cand.dedupe_key] = merged
            else:
                fresh = cand.model_copy(update={"id": self._next_id()})
                updated[cand.dedupe_key] = fresh
                newly_detected.append(fresh)

        # Preserve resolved records so history/detail lookups remain intact
        for key, prev in existing.items():
            if key not in active_keys:
                updated[key] = prev.model_copy(update={"operational_status": "resolved"})

        return newly_detected, updated

    @staticmethod
    def _make_record(
        *,
        dtype: DisruptionType,
        severity: DisruptionSeverity,
        res_id: str,
        res_kind: str,
        vessels: list[str],
        containers: list[str],
        t: float,
        desc: str,
        delay_min: float,
    ) -> DisruptionRecord:
        return DisruptionRecord(
            id="PENDING",
            disruption_type=dtype,
            severity=severity,
            affected_resource_id=res_id,
            affected_resource_kind=res_kind,
            affected_vessels=vessels,
            affected_containers=containers,
            detected_at=round(t, 4),
            description=desc,
            operational_status="active",
            dedupe_key=f"{dtype}:{res_id}",
            estimated_delay_min=round(delay_min, 2),
        )


def apply_disruption_to_engine(
    engine: PortSimulationEngine,
    req: DisruptionInjectRequest,
) -> tuple[str, str]:
    """Mutate operational state on `engine` for a simulated disruption event."""
    t = engine.sim_time
    dtype = req.disruption_type
    target_id = req.target_id
    delay = float(req.delay_minutes)

    if dtype == "crane_failure":
        crane = next((c for c in engine.bundle.cranes if c.id == target_id), None)
        if crane is None:
            raise HTTPException(status_code=404, detail=f"Crane {target_id} not found.")
        crane.failed = True
        crane.maintenance = False
        crane.health = min(crane.health, 28.0)
        engine.committed_crane_ship.pop(crane.id, None)
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"{crane.id} failure injected at {crane.berth_id}"
        detail = req.reason or f"Simulated drive failure on {crane.id}; gantry locked out."
        engine.push_event(
            category="crane",
            severity="critical",
            title=title,
            detail=detail,
            entity_id=crane.id,
        )
        return "crane", title

    if dtype == "resource_maintenance_conflict":
        crane = next((c for c in engine.bundle.cranes if c.id == target_id), None)
        if crane is None:
            raise HTTPException(status_code=404, detail=f"Crane {target_id} not found.")
        crane.maintenance = True
        engine.committed_crane_ship.pop(crane.id, None)
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"{crane.id} unscheduled maintenance conflict"
        detail = req.reason or f"Maintenance window triggered on {crane.id} at {crane.berth_id}."
        engine.push_event(
            category="crane",
            severity="warning",
            title=title,
            detail=detail,
            entity_id=crane.id,
        )
        return "crane", title

    if dtype == "berth_unavailable":
        berth = next((b for b in engine.bundle.berths if b.id == target_id), None)
        if berth is None:
            raise HTTPException(status_code=404, detail=f"Berth {target_id} not found.")
        berth.status = "Unavailable"
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"{berth.id} marked Unavailable"
        detail = req.reason or f"Simulated berth closure at {berth.name}."
        engine.push_event(
            category="ship",
            severity="critical",
            title=title,
            detail=detail,
            entity_id=berth.id,
        )
        return "berth", title

    if dtype == "vessel_arrival_delay":
        ship = next((s for s in engine.bundle.ships if s.id == target_id), None)
        if ship is None:
            raise HTTPException(status_code=404, detail=f"Vessel {target_id} not found.")
        ship.delayed = True
        ship.delay_min += delay
        if ship.status in ("Scheduled", "Approaching"):
            ship.hold_at = t
            ship.resume_at = t + delay
            ship.berthed_at += delay
            ship.loading_start += delay
            ship.completion_at += delay
            if ship.departed_at is not None:
                ship.departed_at += delay
        else:
            ship.completion_at += delay
            if ship.departed_at is not None:
                ship.departed_at += delay
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"{ship.name} delayed +{delay:.0f} min"
        detail = req.reason or f"Simulated arrival/turnaround delay on {ship.id}."
        engine.push_event(
            category="ship",
            severity="warning",
            title=title,
            detail=detail,
            entity_id=ship.id,
        )
        return "ship", title

    if dtype == "tractor_breakdown":
        truck = next((v for v in engine.bundle.trucks if v.id == target_id), None)
        if truck is None:
            raise HTTPException(status_code=404, detail=f"Tractor {target_id} not found.")
        truck.fuel = min(truck.fuel, 10.0)
        engine.set_truck_maintenance(truck.id, True)
        title = f"{truck.id} breakdown injected"
        return "truck", title

    if dtype == "driver_unavailable":
        driver = next((d for d in engine.bundle.drivers if d.id == target_id), None)
        if driver is None:
            raise HTTPException(status_code=404, detail=f"Driver {target_id} not found.")
        driver.status = "Absent"
        driver.task = "Absent — disrupted"
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"Driver {driver.name} unavailable"
        detail = req.reason or f"Simulated absence for driver {driver.id}."
        engine.push_event(
            category="vehicle",
            severity="warning",
            title=title,
            detail=detail,
            entity_id=driver.id,
        )
        return "driver", title

    if dtype == "warehouse_congestion":
        wh = next((w for w in engine.bundle.warehouses if w.id == target_id), None)
        if wh is None:
            raise HTTPException(status_code=404, detail=f"Warehouse {target_id} not found.")
        target_occ = max(wh.occupancy_teu, int(wh.capacity_teu * 0.96))
        delta = target_occ - wh.occupancy_teu
        wh.base_occupancy_teu = min(wh.capacity_teu, wh.base_occupancy_teu + delta)
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"{wh.id} congestion spike injected"
        detail = req.reason or f"Simulated surge raised {wh.name} near full capacity."
        engine.push_event(
            category="container",
            severity="critical",
            title=title,
            detail=detail,
            entity_id=wh.id,
        )
        return "warehouse", title

    if dtype == "container_processing_delay":
        box = next((c for c in engine.bundle.containers if c.id == target_id), None)
        if box is None:
            raise HTTPException(status_code=404, detail=f"Container {target_id} not found.")
        box.delayed = True
        box.timeline.load_at += delay
        box.timeline.yard_at += delay
        box.timeline.dispatch_at += delay
        box.timeline.deliver_at += delay
        box.eta += delay
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"Container {box.id} processing delayed +{delay:.0f} min"
        detail = req.reason or f"Simulated customs/handling delay on {box.id}."
        engine.push_event(
            category="container",
            severity="warning",
            title=title,
            detail=detail,
            entity_id=box.id,
        )
        return "container", title

    if dtype == "rail_departure_delay":
        if target_id != engine.bundle.train.id and target_id != "TR-204":
            raise HTTPException(status_code=404, detail=f"Train {target_id} not found.")
        engine.bundle.train.status = "Delayed"
        for c in engine.bundle.containers:
            if c.yard_bay.startswith("R") and t < c.timeline.deliver_at:
                c.timeline.dispatch_at += delay
                c.timeline.deliver_at += delay
                c.eta += delay
                c.delayed = True
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = f"Rail service {engine.bundle.train.id} delayed +{delay:.0f} min"
        detail = req.reason or "Simulated rail departure slot delay."
        engine.push_event(
            category="rail",
            severity="warning",
            title=title,
            detail=detail,
            entity_id=engine.bundle.train.id,
        )
        return "train", title

    if dtype == "road_dispatch_congestion":
        engine.road_congestion_factor = 0.5
        for tr in engine.bundle.trucks:
            tr.speed_factor = round(max(0.35, tr.speed_factor * 0.65), 2)
        for c in engine.bundle.containers:
            if not c.yard_bay.startswith("R") and t < c.timeline.dispatch_at:
                c.timeline.dispatch_at += delay * 0.5
                c.timeline.deliver_at += delay * 0.5
                c.eta += delay * 0.5
        engine.bundle = derive_entities(engine.bundle, t, engine.committed_crane_ship)
        engine.state_version += 1
        title = "Road loop congestion injected (50% speed reduction)"
        detail = req.reason or "Simulated terminal road congestion slowing drayage."
        engine.push_event(
            category="vehicle",
            severity="warning",
            title=title,
            detail=detail,
            entity_id="ROAD-LOOP",
        )
        return "road", title

    raise HTTPException(status_code=422, detail=f"Unsupported disruption type: {dtype}")
