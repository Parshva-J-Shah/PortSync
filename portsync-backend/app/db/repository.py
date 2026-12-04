"""SQLite repository methods for simulation sessions, events, and snapshots."""

from __future__ import annotations

import json
from typing import Any

from app.db.sqlite import SQLiteDatabase
from app.schemas.entities import PortEvent


class SimulationRepository:
    """Persists simulation metadata, event logs, and checkpoint snapshots."""

    def __init__(self, db: SQLiteDatabase) -> None:
        self.db = db

    def upsert_session(
        self,
        *,
        session_id: str,
        scenario_id: str,
        seed: int,
        sim_time: float,
        mode: str,
        speed: float,
        source: str = "SIMULATED",
    ) -> None:
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO simulation_sessions (
                    id, scenario_id, seed, sim_time, mode, speed, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    scenario_id = excluded.scenario_id,
                    seed = excluded.seed,
                    sim_time = excluded.sim_time,
                    mode = excluded.mode,
                    speed = excluded.speed,
                    source = excluded.source,
                    updated_at = datetime('now');
                """,
                (session_id, scenario_id, seed, sim_time, mode, speed, source),
            )

    def replace_events(self, session_id: str, events: list[PortEvent]) -> None:
        """Store the current session's event timeline cleanly."""
        with self.db.session() as conn:
            conn.execute("DELETE FROM port_events WHERE session_id = ?;", (session_id,))
            conn.executemany(
                """
                INSERT INTO port_events (
                    session_id, event_id, t, category, severity, title, detail, entity_id, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED');
                """,
                [
                    (
                        session_id,
                        ev.id,
                        ev.t,
                        ev.category,
                        ev.severity,
                        ev.title,
                        ev.detail,
                        ev.entity_id,
                    )
                    for ev in reversed(events)
                ],
            )

    def append_events(self, session_id: str, events: list[PortEvent]) -> None:
        if not events:
            return
        with self.db.session() as conn:
            conn.executemany(
                """
                INSERT INTO port_events (
                    session_id, event_id, t, category, severity, title, detail, entity_id, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED');
                """,
                [
                    (
                        session_id,
                        ev.id,
                        ev.t,
                        ev.category,
                        ev.severity,
                        ev.title,
                        ev.detail,
                        ev.entity_id,
                    )
                    for ev in events
                ],
            )

    def list_events(self, session_id: str, limit: int = 90) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT event_id, t, category, severity, title, detail, entity_id, source
                FROM port_events
                WHERE session_id = ?
                ORDER BY t DESC, seq DESC
                LIMIT ?;
                """,
                (session_id, limit),
            ).fetchall()
        return [dict(row) for row in rows]

    def save_snapshot(
        self,
        *,
        session_id: str,
        sim_time: float,
        reason: str,
        payload: dict[str, Any],
        clear_previous: bool = False,
    ) -> None:
        serialized = json.dumps(payload, separators=(",", ":"))
        with self.db.session() as conn:
            if clear_previous:
                conn.execute(
                    "DELETE FROM simulation_snapshots WHERE session_id = ?;",
                    (session_id,),
                )
            conn.execute(
                """
                INSERT INTO simulation_snapshots (
                    session_id, sim_time, reason, payload_json, source
                ) VALUES (?, ?, ?, ?, 'SIMULATED');
                """,
                (session_id, sim_time, reason, serialized),
            )

    def get_session(self, session_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT * FROM simulation_sessions WHERE id = ?;",
                (session_id,),
            ).fetchone()
        return dict(row) if row else None

    def save_allocation_decision(
        self,
        *,
        session_id: str,
        decision_id: str,
        recommendation_id: str | None,
        resource_kind: str,
        target_id: str,
        resource_id: str,
        task_label: str,
        outcome: str,
        total_score: float,
        explanation: str,
        rejected_reason: str | None,
        sim_time: float,
    ) -> None:
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO allocation_decisions (
                    id, session_id, recommendation_id, resource_kind, target_id,
                    resource_id, task_label, outcome, total_score, explanation,
                    rejected_reason, sim_time, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED');
                """,
                (
                    decision_id,
                    session_id,
                    recommendation_id,
                    resource_kind,
                    target_id,
                    resource_id,
                    task_label,
                    outcome,
                    total_score,
                    explanation,
                    rejected_reason,
                    sim_time,
                ),
            )

    def list_allocation_decisions(
        self,
        session_id: str,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT id, recommendation_id, resource_kind, target_id, resource_id,
                       task_label, outcome, total_score, explanation, rejected_reason,
                       sim_time, source
                FROM allocation_decisions
                WHERE session_id = ?
                ORDER BY seq DESC
                LIMIT ?;
                """,
                (session_id, limit),
            ).fetchall()
        return [dict(row) for row in rows]

    def clear_allocation_decisions(self, session_id: str) -> None:
        with self.db.session() as conn:
            conn.execute(
                "DELETE FROM allocation_decisions WHERE session_id = ?;",
                (session_id,),
            )

    def save_weights(self, session_id: str, weights_payload: dict[str, Any]) -> None:
        serialized = json.dumps(weights_payload, separators=(",", ":"))
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO allocation_weights (session_id, weights_json)
                VALUES (?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    weights_json = excluded.weights_json,
                    updated_at = datetime('now');
                """,
                (session_id, serialized),
            )

    def get_weights(self, session_id: str) -> dict[str, Any] | None:
        with self.db.session() as conn:
            row = conn.execute(
                "SELECT weights_json FROM allocation_weights WHERE session_id = ?;",
                (session_id,),
            ).fetchone()
        if row is None:
            return None
        return json.loads(row["weights_json"])
