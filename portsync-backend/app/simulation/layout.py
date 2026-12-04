"""Port world geometry, berth coordinates, and road/rail loop paths.

Mirrors src/simulation/layout.ts and src/simulation/model.ts path geometry so
backend state and frontend 3D coordinates remain aligned.
"""

from __future__ import annotations

import math

LAYOUT = {
    "waterY": 0.0,
    "quayY": 3.2,
    "quayFrontZ": 0.0,
    "quayDepth": 46.0,
    "quayHalfLength": 340.0,
    "shipCenterZ": -20.0,
    "shipDeckY": 12.0,
    "shipHullHalfBeam": 14.0,
    "craneRailZ": (6.0, 34.0),
    "boomY": 33.0,
    "boomStartZ": -46.0,
    "boomEndZ": 24.0,
    "trolleyShipZ": -20.0,
    "trolleyLandZ": 17.0,
    "spreaderShipY": 24.6,
    "spreaderLandY": 5.6,
    "yard": {"x0": -296.0, "x1": 296.0, "z0": 76.0, "z1": 206.0},
    "warehouseZ": 238.0,
    "railZ": 348.0,
    "roadZ": 18.0,
    "gateZ": 268.0,
    "gateX": -318.0,
    "anchorage": {"x": -300.0, "z": -430.0},
}

BERTH_X: dict[str, float] = {
    "B1": -240.0,
    "B2": -80.0,
    "B3": 80.0,
    "B4": 240.0,
}

WAREHOUSE_X: tuple[float, ...] = (-200.0, 0.0, 200.0)


class LoopPath:
    """Closed polyline path parameterized on u in [0, 1)."""

    def __init__(
        self,
        points: list[tuple[float, float]],
        speed_factors: list[float],
        base_speed: float = 17.0,
    ) -> None:
        self.points = points
        self.speed_factors = speed_factors
        self.base_speed = base_speed
        self.durations: list[float] = []
        total = 0.0
        n = len(points)
        for i in range(n):
            a = points[i]
            b = points[(i + 1) % n]
            length = math.hypot(b[0] - a[0], b[1] - a[1])
            dur = length / max(1.0, base_speed * speed_factors[i])
            self.durations.append(dur)
            total += dur
        self.total = total

    @staticmethod
    def _fract(v: float) -> float:
        return v - math.floor(v)

    def position_and_segment(self, u: float) -> tuple[float, float, float, int]:
        wrapped = self._fract(u)
        target = wrapped * self.total
        n = len(self.points)
        for i in range(n):
            dur = self.durations[i]
            if target <= dur or i == n - 1:
                k = max(0.0, min(1.0, target / max(1e-6, dur)))
                a = self.points[i]
                b = self.points[(i + 1) % n]
                x = a[0] + (b[0] - a[0]) * k
                z = a[1] + (b[1] - a[1]) * k
                heading = math.atan2(-(b[1] - a[1]), b[0] - a[0])
                return x, z, heading, i
            target -= dur
        return self.points[0][0], self.points[0][1], 0.0, 0


ROAD_LOOP = LoopPath(
    points=[
        (-326.0, 18.0),
        (302.0, 18.0),
        (326.0, 30.0),
        (330.0, 70.0),
        (330.0, 238.0),
        (322.0, 262.0),
        (300.0, 270.0),
        (-300.0, 270.0),
        (-322.0, 262.0),
        (-330.0, 238.0),
        (-330.0, 70.0),
        (-326.0, 30.0),
    ],
    speed_factors=[0.38, 0.6, 0.8, 1.0, 0.8, 0.6, 0.85, 0.6, 0.8, 1.0, 0.8, 0.6],
    base_speed=17.0,
)

TRAIN_LOOP = LoopPath(
    points=[
        (-720.0, float(LAYOUT["railZ"])),
        (720.0, float(LAYOUT["railZ"])),
    ],
    speed_factors=[1.0, 1.0],
    base_speed=9.0,
)
