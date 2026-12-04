"""Pure 3D pose, waypoint, velocity, and animation phase derivation for Digital Twin sync.

Mirrors the coordinate frame of src/simulation/model.ts and src/simulation/layout.ts
so backend snapshots can drive the Three.js scene directly or interpolate smoothly.
"""

from __future__ import annotations

import math
from typing import Literal

from app.schemas.common import CamelModel, SimSource
from app.schemas.entities import (
    Container,
    Crane,
    Driver,
    Ship,
    SimMode,
    Train,
    Truck,
    Warehouse,
)
from app.simulation.layout import BERTH_X, LAYOUT, ROAD_LOOP, TRAIN_LOOP, WAREHOUSE_X
from app.simulation.rng import mulberry32
from app.simulation.scenario import ScenarioBundle

HOLD_PROGRESS = 0.42


class Vec3(CamelModel):
    x: float
    y: float
    z: float


class Velocity3(CamelModel):
    vx: float
    vy: float
    vz: float


class Waypoint(CamelModel):
    x: float
    y: float
    z: float


class ShipPoseSnapshot(CamelModel):
    id: str
    berth_id: str | None = None
    position: Vec3
    heading: float
    velocity: Velocity3
    operational_status: str
    animation_phase: Literal[
        "scheduled",
        "approaching",
        "holding_anchorage",
        "mooring",
        "berthed",
        "loading",
        "departing",
        "completed",
    ]
    progress: float
    waypoints: list[Waypoint]


class BerthPoseSnapshot(CamelModel):
    id: str
    code: str
    position: Vec3
    operational_status: str
    vessel_id: str | None = None
    crane_ids: list[str]


class CranePoseSnapshot(CamelModel):
    id: str
    berth_id: str
    position: Vec3
    trolley_z: float
    spreader_y: float
    cable_length: float
    carrying: bool
    extension: float
    operational_status: str
    animation_phase: Literal[
        "idle",
        "moving",
        "lowering",
        "lifting",
        "transferring",
        "maintenance",
        "failed",
    ]
    assigned_ship_id: str | None = None


class TruckPoseSnapshot(CamelModel):
    id: str
    position: Vec3
    heading: float
    velocity: Velocity3
    segment: int
    carrying: bool
    operational_status: str
    animation_phase: Literal[
        "maintenance",
        "loading",
        "in_transit",
        "assigned",
        "available",
    ]
    driver_id: str | None = None
    driver_status: str | None = None
    current_job: str
    waypoints: list[Waypoint]


class ContainerPoseSnapshot(CamelModel):
    id: str
    position: Vec3
    yard_bay: str
    warehouse_id: str
    operational_status: str
    animation_phase: Literal[
        "waiting",
        "allocated",
        "loading",
        "in_transit",
        "yard",
        "dispatching",
        "delivered",
    ]
    ship_id: str
    crane_id: str | None = None
    truck_id: str | None = None


class WarehousePoseSnapshot(CamelModel):
    id: str
    name: str
    position: Vec3
    occupancy_teu: int
    capacity_teu: int
    fill_pct: float
    operational_status: Literal["normal", "congested"]


class TrainPoseSnapshot(CamelModel):
    id: str
    name: str
    position: Vec3
    heading: float
    velocity: Velocity3
    u: float
    operational_status: str
    animation_phase: Literal["loading", "ready", "departed", "delayed"]


class TwinPoseBundle(CamelModel):
    timestamp: float
    mode: SimMode
    speed: float
    ships: list[ShipPoseSnapshot]
    berths: list[BerthPoseSnapshot]
    cranes: list[CranePoseSnapshot]
    trucks: list[TruckPoseSnapshot]
    containers: list[ContainerPoseSnapshot]
    warehouses: list[WarehousePoseSnapshot]
    train: TrainPoseSnapshot


class TwinStateResponse(CamelModel):
    source: SimSource = "SIMULATED"
    sim_time: float
    mode: SimMode
    speed: float
    state_version: int
    poses: TwinPoseBundle
    drivers: list[Driver]


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _ease_in_out(t: float) -> float:
    return 2.0 * t * t if t < 0.5 else 1.0 - math.pow(-2.0 * t + 2.0, 2.0) / 2.0


def _smoothstep(edge0: float, edge1: float, x: float) -> float:
    t = _clamp01((x - edge0) / max(1e-6, edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _fract(v: float) -> float:
    return v - math.floor(v)


def _track(p: float, frames: list[tuple[float, float]]) -> float:
    if p <= frames[0][0]:
        return frames[0][1]
    for i in range(1, len(frames)):
        t1, v1 = frames[i]
        t0, v0 = frames[i - 1]
        if p <= t1:
            k = (p - t0) / max(1e-6, t1 - t0)
            return _lerp(v0, v1, k)
    return frames[-1][1]


def _cubic(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    t: float,
) -> tuple[float, float]:
    mt = 1.0 - t
    a = mt * mt * mt
    b = 3.0 * mt * mt * t
    c = 3.0 * mt * t * t
    d = t * t * t
    return (
        a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
        a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    )


def _cubic_derivative(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    t: float,
) -> tuple[float, float]:
    mt = 1.0 - t
    dx = (
        3.0 * mt * mt * (p1[0] - p0[0])
        + 6.0 * mt * t * (p2[0] - p1[0])
        + 3.0 * t * t * (p3[0] - p2[0])
    )
    dz = (
        3.0 * mt * mt * (p1[1] - p0[1])
        + 6.0 * mt * t * (p2[1] - p1[1])
        + 3.0 * t * t * (p3[1] - p2[1])
    )
    return dx, dz


def _ship_pose_raw(ship: Ship, t: float) -> tuple[float, float, float, float, list[Waypoint]]:
    bx = BERTH_X.get(ship.berth_id or "", 0.0)
    berth = (bx, float(LAYOUT["shipCenterZ"]))

    if ship.departed_at is not None and t >= ship.departed_at:
        d = _clamp01((t - ship.departed_at) / 150.0)
        p0 = berth
        p1 = (bx + 190.0, -34.0)
        p2 = (bx + 430.0, -300.0)
        p3 = (bx + 760.0, -760.0)
        k = _ease_in_out(d)
        px, pz = _cubic(p0, p1, p2, p3, k)
        dx, dz = _cubic_derivative(p0, p1, p2, p3, k)
        heading = math.atan2(-dz, dx)
        wps = [Waypoint(x=pt[0], y=0.0, z=pt[1]) for pt in (p0, p1, p2, p3)]
        return px, pz, heading, d, wps

    if t >= ship.berthed_at:
        wps = [Waypoint(x=bx, y=0.0, z=float(LAYOUT["shipCenterZ"]))]
        return bx, float(LAYOUT["shipCenterZ"]), 0.0, 1.0, wps

    span = max(1e-3, ship.berthed_at - ship.approach_start)
    if ship.hold_at is not None and ship.resume_at is not None:
        hold_span = max(1e-3, ship.hold_at - ship.approach_start)
        resume_span = max(1e-3, ship.berthed_at - ship.resume_at)
        if t <= ship.hold_at:
            p = _ease_in_out(_clamp01((t - ship.approach_start) / hold_span)) * HOLD_PROGRESS
        elif t <= ship.resume_at:
            p = HOLD_PROGRESS
        else:
            p = _lerp(
                HOLD_PROGRESS,
                1.0,
                _ease_in_out(_clamp01((t - ship.resume_at) / resume_span)),
            )
    else:
        p = _ease_in_out(_clamp01((t - ship.approach_start) / span))

    p0 = (bx - 560.0, -600.0)
    p1 = (bx - 330.0, -300.0)
    p2 = (bx - 170.0, -26.0)
    p3 = berth
    px, pz = _cubic(p0, p1, p2, p3, p)
    dx, dz = _cubic_derivative(p0, p1, p2, p3, p)
    heading = math.atan2(-dz, dx)
    wps = [Waypoint(x=pt[0], y=0.0, z=pt[1]) for pt in (p0, p1, p2, p3)]
    return px, pz, heading, p, wps


def compute_ship_pose(ship: Ship, t: float, mode: SimMode) -> ShipPoseSnapshot:
    px, pz, heading, prog, wps = _ship_pose_raw(ship, t)
    if mode == "running":
        eps = 0.05
        nx, nz, _, _, _ = _ship_pose_raw(ship, t + eps)
        vx = round((nx - px) / eps, 4)
        vz = round((nz - pz) / eps, 4)
    else:
        vx, vz = 0.0, 0.0

    if ship.departed_at is not None and t >= ship.departed_at:
        phase = "departing" if t < ship.departed_at + 150.0 else "completed"
    elif ship.status == "Delayed":
        phase = "holding_anchorage"
    elif ship.status == "Scheduled":
        phase = "scheduled"
    elif ship.status == "Approaching":
        phase = "approaching"
    elif ship.status == "Arrived":
        phase = "mooring"
    elif ship.status == "Berthed":
        phase = "berthed"
    elif ship.status == "Loading":
        phase = "loading"
    else:
        phase = "completed"

    return ShipPoseSnapshot(
        id=ship.id,
        berth_id=ship.berth_id,
        position=Vec3(x=round(px, 3), y=0.0, z=round(pz, 3)),
        heading=round(heading, 5),
        velocity=Velocity3(vx=vx, vy=0.0, vz=vz),
        operational_status=ship.status,
        animation_phase=phase,
        progress=round(prog, 4),
        waypoints=wps,
    )


def compute_crane_pose(crane: Crane, t: float, mode: SimMode) -> CranePoseSnapshot:
    boom_y = float(LAYOUT["boomY"])
    up_y = boom_y - 4.2
    down_ship_y = float(LAYOUT["spreaderShipY"])
    down_land_y = float(LAYOUT["spreaderLandY"])
    trolley_ship_z = float(LAYOUT["trolleyShipZ"])
    trolley_land_z = float(LAYOUT["trolleyLandZ"])

    if crane.status == "Failed":
        spreader_y = up_y - 9.0
        return CranePoseSnapshot(
            id=crane.id,
            berth_id=crane.berth_id,
            position=Vec3(x=crane.x, y=float(LAYOUT["quayY"]), z=20.0),
            trolley_z=trolley_ship_z,
            spreader_y=spreader_y,
            cable_length=9.0,
            carrying=False,
            extension=1.0,
            operational_status=crane.status,
            animation_phase="failed",
            assigned_ship_id=crane.assigned_ship_id,
        )

    if crane.status == "Maintenance":
        return CranePoseSnapshot(
            id=crane.id,
            berth_id=crane.berth_id,
            position=Vec3(x=crane.x, y=float(LAYOUT["quayY"]), z=20.0),
            trolley_z=trolley_land_z,
            spreader_y=up_y,
            cable_length=4.2,
            carrying=False,
            extension=0.0,
            operational_status=crane.status,
            animation_phase="maintenance",
            assigned_ship_id=crane.assigned_ship_id,
        )

    if crane.status != "Working":
        return CranePoseSnapshot(
            id=crane.id,
            berth_id=crane.berth_id,
            position=Vec3(x=crane.x, y=float(LAYOUT["quayY"]), z=20.0),
            trolley_z=trolley_land_z,
            spreader_y=up_y,
            cable_length=4.2,
            carrying=False,
            extension=0.0,
            operational_status=crane.status,
            animation_phase="idle",
            assigned_ship_id=crane.assigned_ship_id,
        )

    p = _fract(t / crane.period + crane.cycle_offset)
    if p < 0.2:
        g = 0.0
    elif p < 0.5:
        g = _smoothstep(0.2, 0.5, p)
    elif p < 0.8:
        g = 1.0
    else:
        g = 1.0 - _smoothstep(0.8, 1.0, p)

    h = _track(
        p,
        [
            (0.0, 0.0),
            (0.1, 1.0),
            (0.2, 1.0),
            (0.3, 0.0),
            (0.5, 0.0),
            (0.6, 1.0),
            (0.7, 1.0),
            (0.8, 0.0),
            (1.0, 0.0),
        ],
    )
    target_y = down_land_y if g > 0.5 else down_ship_y
    spreader_y = _lerp(up_y, target_y, h)
    trolley_z = _lerp(trolley_ship_z, trolley_land_z, g)

    # 5-state crane animation phase requested by Stage 6 spec
    if p < 0.10 or (0.50 <= p < 0.60):
        phase: Literal[
            "idle", "moving", "lowering", "lifting", "transferring", "maintenance", "failed"
        ] = "lowering"
    elif (0.10 <= p < 0.20) or (0.60 <= p < 0.70):
        phase = "lifting"
    elif 0.20 <= p < 0.50:
        phase = "transferring"
    elif 0.70 <= p < 0.80:
        phase = "idle"
    else:
        phase = "moving"

    return CranePoseSnapshot(
        id=crane.id,
        berth_id=crane.berth_id,
        position=Vec3(x=crane.x, y=float(LAYOUT["quayY"]), z=20.0),
        trolley_z=round(trolley_z, 3),
        spreader_y=round(spreader_y, 3),
        cable_length=round(max(0.6, boom_y - spreader_y), 3),
        carrying=(0.12 <= p < 0.66),
        extension=round(g, 4),
        operational_status=crane.status,
        animation_phase=phase,
        assigned_ship_id=crane.assigned_ship_id,
    )


def compute_truck_pose(
    truck: Truck,
    drivers_by_id: dict[str, Driver],
    t: float,
    mode: SimMode,
) -> TruckPoseSnapshot:
    quay_y = float(LAYOUT["quayY"])
    driver = drivers_by_id.get(truck.driver_id) if truck.driver_id else None
    wps = [Waypoint(x=pt[0], y=quay_y, z=pt[1]) for pt in ROAD_LOOP.points]

    if truck.maintenance:
        return TruckPoseSnapshot(
            id=truck.id,
            position=Vec3(x=-238.0, y=quay_y, z=214.0),
            heading=-0.4,
            velocity=Velocity3(vx=0.0, vy=0.0, vz=0.0),
            segment=-1,
            carrying=False,
            operational_status=truck.status,
            animation_phase="maintenance",
            driver_id=truck.driver_id,
            driver_status=driver.status if driver else None,
            current_job=truck.current_job,
            waypoints=wps,
        )

    u = truck.offset + (t * truck.speed_factor) / ROAD_LOOP.total
    px, pz, heading, segment = ROAD_LOOP.position_and_segment(u)
    if mode == "running":
        eps = 0.05
        u2 = truck.offset + ((t + eps) * truck.speed_factor) / ROAD_LOOP.total
        nx, nz, _, _ = ROAD_LOOP.position_and_segment(u2)
        vx = round((nx - px) / eps, 4)
        vz = round((nz - pz) / eps, 4)
    else:
        vx, vz = 0.0, 0.0

    phase_map: dict[
        str, Literal["maintenance", "loading", "in_transit", "assigned", "available"]
    ] = {
        "Maintenance": "maintenance",
        "Loading": "loading",
        "In Transit": "in_transit",
        "Assigned": "assigned",
        "Available": "available",
    }

    return TruckPoseSnapshot(
        id=truck.id,
        position=Vec3(x=round(px, 3), y=round(quay_y + 0.05, 3), z=round(pz, 3)),
        heading=round(heading, 5),
        velocity=Velocity3(vx=vx, vy=0.0, vz=vz),
        segment=segment,
        carrying=truck.status != "Available",
        operational_status=truck.status,
        animation_phase=phase_map.get(truck.status, "available"),
        driver_id=truck.driver_id,
        driver_status=driver.status if driver else None,
        current_job=truck.current_job,
        waypoints=wps,
    )


def _yard_slot_positions() -> list[tuple[float, float, float]]:
    """Deterministic yard coordinates matching src/digital-twin/scene/ContainerYard.tsx."""
    rng = mulberry32(4242)
    quay_y = float(LAYOUT["quayY"])
    cont_h = 2.6
    bays = [
        ("YA", -292, -152, 80, 132),
        ("YB", -142, 2, 80, 132),
        ("YC", 12, 152, 80, 132),
        ("YD", 162, 292, 80, 132),
    ]
    slots: list[tuple[float, float, float]] = []
    for _bid, x0, x1, z0, _z1 in bays:
        for row in range(4):
            z = z0 + 10.0 + row * 11.0
            x = float(x0 + 9)
            while x <= x1 - 9:
                height = 1 + math.floor(rng() * 4)
                for tier in range(height):
                    slots.append((
                        round(x, 2),
                        round(quay_y + 1.32 + tier * cont_h, 2),
                        round(z, 2),
                    ))
                x += 13.4
    return slots


_YARD_SLOTS = _yard_slot_positions()


def compute_container_pose(
    container: Container,
    idx: int,
    ships_by_id: dict[str, Ship],
    t: float,
) -> ContainerPoseSnapshot:
    quay_y = float(LAYOUT["quayY"])
    slot = _YARD_SLOTS[idx % len(_YARD_SLOTS)]
    wh_idx = {"WH-01": 0, "WH-02": 1, "WH-03": 2}.get(container.warehouse_id, 0)
    wh_x = float(WAREHOUSE_X[wh_idx])

    ship = ships_by_id.get(container.ship_id)
    bx = BERTH_X.get(ship.berth_id or "", 0.0) if ship else 0.0

    if container.status in ("Waiting", "Allocated"):
        pos = Vec3(x=bx, y=float(LAYOUT["shipDeckY"]), z=float(LAYOUT["shipCenterZ"]))
    elif container.status == "Loading":
        pos = Vec3(x=bx, y=quay_y + 3.0, z=float(LAYOUT["roadZ"]))
    elif container.status == "In Transit":
        pos = Vec3(
            x=(bx + slot[0]) / 2.0,
            y=quay_y + 2.5,
            z=(float(LAYOUT["roadZ"]) + slot[2]) / 2.0,
        )
    elif container.status == "Yard":
        pos = Vec3(x=slot[0], y=slot[1], z=slot[2])
    elif container.status == "Rail Dispatch":
        pos = Vec3(x=slot[0], y=quay_y + 2.0, z=float(LAYOUT["railZ"]))
    elif container.status == "Road Dispatch":
        pos = Vec3(x=wh_x, y=quay_y + 2.0, z=float(LAYOUT["gateZ"]))
    else:
        pos = Vec3(x=float(LAYOUT["gateX"]), y=quay_y + 2.0, z=float(LAYOUT["gateZ"]))

    phase_map: dict[
        str,
        Literal[
            "waiting",
            "allocated",
            "loading",
            "in_transit",
            "yard",
            "dispatching",
            "delivered",
        ],
    ] = {
        "Waiting": "waiting",
        "Allocated": "allocated",
        "Loading": "loading",
        "In Transit": "in_transit",
        "Yard": "yard",
        "Rail Dispatch": "dispatching",
        "Road Dispatch": "dispatching",
        "Delivered": "delivered",
    }

    return ContainerPoseSnapshot(
        id=container.id,
        position=pos,
        yard_bay=container.yard_bay,
        warehouse_id=container.warehouse_id,
        operational_status=container.status,
        animation_phase=phase_map.get(container.status, "allocated"),
        ship_id=container.ship_id,
        crane_id=container.crane_id,
        truck_id=container.truck_id,
    )


def compute_warehouse_pose(wh: Warehouse, idx: int) -> WarehousePoseSnapshot:
    x = float(WAREHOUSE_X[idx % len(WAREHOUSE_X)])
    fill = (wh.occupancy_teu / max(1, wh.capacity_teu)) * 100.0
    return WarehousePoseSnapshot(
        id=wh.id,
        name=wh.name,
        position=Vec3(x=x, y=float(LAYOUT["quayY"]), z=float(LAYOUT["warehouseZ"])),
        occupancy_teu=wh.occupancy_teu,
        capacity_teu=wh.capacity_teu,
        fill_pct=round(fill, 2),
        operational_status="congested" if fill >= wh.congestion_threshold else "normal",
    )


def compute_train_pose(train: Train, t: float, mode: SimMode) -> TrainPoseSnapshot:
    u = _fract(train.offset + (t * train.speed_factor) / TRAIN_LOOP.total)
    px, pz, heading, _ = TRAIN_LOOP.position_and_segment(u)
    if mode == "running":
        eps = 0.05
        u2 = _fract(train.offset + ((t + eps) * train.speed_factor) / TRAIN_LOOP.total)
        nx, nz, _, _ = TRAIN_LOOP.position_and_segment(u2)
        vx = round((nx - px) / eps, 4)
        vz = round((nz - pz) / eps, 4)
    else:
        vx, vz = 0.0, 0.0

    phase_map: dict[str, Literal["loading", "ready", "departed", "delayed"]] = {
        "Loading": "loading",
        "Ready": "ready",
        "Departed": "departed",
        "Delayed": "delayed",
    }
    return TrainPoseSnapshot(
        id=train.id,
        name=train.name,
        position=Vec3(x=round(px, 3), y=round(float(LAYOUT["quayY"]) + 0.35, 3), z=round(pz, 3)),
        heading=round(heading, 5),
        velocity=Velocity3(vx=vx, vy=0.0, vz=vz),
        u=round(u, 5),
        operational_status=train.status,
        animation_phase=phase_map.get(train.status, "loading"),
    )


def compute_twin_poses(
    bundle: ScenarioBundle,
    sim_time: float,
    mode: SimMode,
    speed: float,
) -> TwinPoseBundle:
    """Compute complete 3D digital twin poses and velocities at `sim_time`."""
    ships_by_id = {s.id: s for s in bundle.ships}
    drivers_by_id = {d.id: d for d in bundle.drivers}

    berth_poses = [
        BerthPoseSnapshot(
            id=b.id,
            code=b.code,
            position=Vec3(x=b.x, y=float(LAYOUT["quayY"]), z=18.0),
            operational_status=b.status,
            vessel_id=b.vessel_id,
            crane_ids=b.crane_ids,
        )
        for b in bundle.berths
    ]

    return TwinPoseBundle(
        timestamp=round(sim_time, 4),
        mode=mode,
        speed=speed,
        ships=[compute_ship_pose(s, sim_time, mode) for s in bundle.ships],
        berths=berth_poses,
        cranes=[compute_crane_pose(c, sim_time, mode) for c in bundle.cranes],
        trucks=[compute_truck_pose(tr, drivers_by_id, sim_time, mode) for tr in bundle.trucks],
        containers=[
            compute_container_pose(c, idx, ships_by_id, sim_time)
            for idx, c in enumerate(bundle.containers)
        ],
        warehouses=[
            compute_warehouse_pose(w, idx) for idx, w in enumerate(bundle.warehouses)
        ],
        train=compute_train_pose(bundle.train, sim_time, mode),
    )
