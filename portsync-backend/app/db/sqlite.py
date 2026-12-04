"""SQLite connection management and schema initialization."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS simulation_sessions (
    id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL,
    seed INTEGER NOT NULL,
    sim_time REAL NOT NULL,
    mode TEXT NOT NULL,
    speed REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'SIMULATED',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS port_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    t REAL NOT NULL,
    category TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    entity_id TEXT,
    source TEXT NOT NULL DEFAULT 'SIMULATED',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (session_id) REFERENCES simulation_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_port_events_session_t
    ON port_events (session_id, t DESC, seq DESC);

CREATE TABLE IF NOT EXISTS simulation_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    sim_time REAL NOT NULL,
    reason TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'SIMULATED',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (session_id) REFERENCES simulation_sessions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS allocation_decisions (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    recommendation_id TEXT,
    resource_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    resource_id TEXT NOT NULL,
    task_label TEXT NOT NULL,
    outcome TEXT NOT NULL,
    total_score REAL NOT NULL,
    explanation TEXT NOT NULL,
    rejected_reason TEXT,
    sim_time REAL NOT NULL,
    source TEXT NOT NULL DEFAULT 'SIMULATED',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (session_id) REFERENCES simulation_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_allocation_decisions_session
    ON allocation_decisions (session_id, seq DESC);

CREATE TABLE IF NOT EXISTS allocation_weights (
    session_id TEXT PRIMARY KEY,
    weights_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (session_id) REFERENCES simulation_sessions(id) ON DELETE CASCADE
);
"""


class SQLiteDatabase:
    """Thread-safe SQLite database wrapper configured in WAL mode."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self._lock = threading.Lock()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, check_same_thread=False, timeout=15.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        return conn

    @contextmanager
    def session(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = self._connect()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    def initialize(self) -> None:
        with self.session() as conn:
            conn.executescript(SCHEMA_SQL)

    def ping(self) -> bool:
        with self.session() as conn:
            row = conn.execute("SELECT 1 AS ok;").fetchone()
            return bool(row and row["ok"] == 1)
