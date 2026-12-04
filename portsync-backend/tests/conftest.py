"""Shared pytest fixtures for PortSync backend tests."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


@pytest.fixture
def test_app(tmp_path: Path):
    db_file = tmp_path / "test_portsync.db"
    cfg = Settings(database_path=db_file, tick_interval_seconds=0.05)
    app = create_app(cfg, db_path=db_file, enable_background_ticker=False)
    return app


@pytest.fixture
def client(test_app) -> Iterator[TestClient]:
    with TestClient(test_app) as c:
        yield c
