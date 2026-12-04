"""Deterministic PRNG matching the frontend's mulberry32 implementation."""

from __future__ import annotations

import math
from collections.abc import Callable, Sequence
from typing import TypeVar

T = TypeVar("T")
Rng = Callable[[], float]


def mulberry32(seed: int) -> Rng:
    """Return a deterministic [0, 1) float generator identical to JS mulberry32."""
    a = seed & 0xFFFFFFFF

    def _next() -> float:
        nonlocal a
        a = (a + 0x6D2B79F5) & 0xFFFFFFFF
        t = ((a ^ (a >> 15)) * (a | 1)) & 0xFFFFFFFF
        t = ((t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) ^ t) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return _next


def rng_range(rng: Rng, min_val: float, max_val: float) -> float:
    return min_val + rng() * (max_val - min_val)


def int_range(rng: Rng, min_val: int, max_val: int) -> int:
    return math.floor(rng_range(rng, min_val, max_val + 1))


def pick(rng: Rng, items: Sequence[T]) -> T:
    idx = math.floor(rng() * len(items)) % len(items)
    return items[idx]


def js_round(value: float) -> int:
    """Match JavaScript Math.round() half-toward-+infinity behavior for non-negative values."""
    return math.floor(value + 0.5)


def js_to_fixed(value: float, digits: int) -> float:
    """Match JavaScript Number(value.toFixed(digits)) formatting."""
    return float(f"{value:.{digits}f}")
