"""Structured standard-library logging configuration for PortSync backend."""

from __future__ import annotations

import logging
import sys


def configure_logging(level_name: str = "INFO") -> None:
    """Configure root logger cleanly without duplicating stream handlers."""
    level = getattr(logging, level_name.upper(), logging.INFO)
    root = logging.getLogger("portsync")
    root.setLevel(level)
    if not root.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(
            logging.Formatter(
                fmt="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
                datefmt="%Y-%m-%dT%H:%M:%S",
            )
        )
        root.addHandler(handler)
    root.propagate = False
