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

    def upsert_disruption(
        self,
        *,
        session_id: str,
        disruption_id: str,
        dedupe_key: str,
        disruption_type: str,
        severity: str,
        affected_resource_id: str,
        operational_status: str,
        detected_at: float,
        payload: dict[str, Any],
    ) -> None:
        serialized = json.dumps(payload, separators=(",", ":"))
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO disruptions (
                    id, session_id, dedupe_key, disruption_type, severity,
                    affected_resource_id, operational_status, detected_at, payload_json, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED')
                ON CONFLICT(id) DO UPDATE SET
                    severity = excluded.severity,
                    operational_status = excluded.operational_status,
                    payload_json = excluded.payload_json;
                """,
                (
                    disruption_id,
                    session_id,
                    dedupe_key,
                    disruption_type,
                    severity,
                    affected_resource_id,
                    operational_status,
                    detected_at,
                    serialized,
                ),
            )

    def list_disruptions(self, session_id: str) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT payload_json FROM disruptions
                WHERE session_id = ?
                ORDER BY detected_at DESC, id DESC;
                """,
                (session_id,),
            ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    def clear_recovery_session(self, session_id: str) -> None:
        with self.db.session() as conn:
            conn.execute("DELETE FROM disruptions WHERE session_id = ?;", (session_id,))
            conn.execute("DELETE FROM recovery_history WHERE session_id = ?;", (session_id,))

    def save_recovery_execution(
        self,
        *,
        session_id: str,
        execution_id: str,
        disruption_id: str,
        plan_id: str,
        mode: str,
        executed: bool,
        sim_time: float,
        payload: dict[str, Any],
    ) -> None:
        serialized = json.dumps(payload, separators=(",", ":"))
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO recovery_history (
                    id, session_id, disruption_id, plan_id, mode,
                    executed, sim_time, payload_json, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED');
                """,
                (
                    execution_id,
                    session_id,
                    disruption_id,
                    plan_id,
                    mode,
                    1 if executed else 0,
                    sim_time,
                    serialized,
                ),
            )

    def list_recovery_history(self, session_id: str, limit: int = 100) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT payload_json FROM recovery_history
                WHERE session_id = ?
                ORDER BY seq DESC
                LIMIT ?;
                """,
                (session_id, limit),
            ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    def upsert_alert(
        self,
        *,
        session_id: str,
        alert_id: str,
        dedupe_key: str,
        severity: str,
        category: str,
        acknowledged: bool,
        resolved: bool,
        sim_time: float,
        payload: dict[str, Any],
    ) -> None:
        serialized = json.dumps(payload, separators=(",", ":"))
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO operational_alerts (
                    id, session_id, dedupe_key, severity, category,
                    acknowledged, resolved, sim_time, payload_json, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED')
                ON CONFLICT(id) DO UPDATE SET
                    severity = excluded.severity,
                    acknowledged = excluded.acknowledged,
                    resolved = excluded.resolved,
                    sim_time = excluded.sim_time,
                    payload_json = excluded.payload_json;
                """,
                (
                    alert_id,
                    session_id,
                    dedupe_key,
                    severity,
                    category,
                    1 if acknowledged else 0,
                    1 if resolved else 0,
                    sim_time,
                    serialized,
                ),
            )

    def list_alerts(self, session_id: str) -> list[dict[str, Any]]:
        with self.db.session() as conn:
            rows = conn.execute(
                """
                SELECT payload_json FROM operational_alerts
                WHERE session_id = ?
                ORDER BY resolved ASC, sim_time DESC, id DESC;
                """,
                (session_id,),
            ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]

    def clear_alerts(self, session_id: str) -> None:
        with self.db.session() as conn:
            conn.execute("DELETE FROM operational_alerts WHERE session_id = ?;", (session_id,))

    def append_resource_operation(
        self,
        *,
        operation_id: str,
        session_id: str,
        resource_kind: str,
        resource_id: str,
        action: str,
        target_id: str | None,
        detail: str,
        sim_time: float,
    ) -> None:
        with self.db.session() as conn:
            conn.execute(
                """
                INSERT INTO resource_operations (
                    id, session_id, resource_kind, resource_id, action,
                    target_id, detail, sim_time, source
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SIMULATED');
                """,
                (
                    operation_id,
                    session_id,
                    resource_kind,
                    resource_id,
                    action,
                    target_id,
                    detail,
                    sim_time,
                ),
            )

    def list_resource_operations(
        self,
        session_id: str,
        *,
        resource_kind: str | None = None,
        resource_id: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        clauses = ["session_id = ?"]
        params: list[Any] = [session_id]
        if resource_kind is not None:
            clauses.append("resource_kind = ?")
            params.append(resource_kind)
        if resource_id is not None:
            clauses.append("resource_id = ?")
            params.append(resource_id)
        params.append(limit)
        where_sql = " AND ".join(clauses)
        with self.db.session() as conn:
            rows = conn.execute(
                f"""
                SELECT id, resource_kind, resource_id, action, target_id,
                       detail, sim_time, source, created_at
                FROM resource_operations
                WHERE {where_sql}
                ORDER BY seq DESC
                LIMIT ?;
                """,
                tuple(params),
            ).fetchall()
        return [dict(r) for r in rows]

    def clear_resource_operations(self, session_id: str) -> None:
        with self.db.session() as conn:
            conn.execute(
                "DELETE FROM resource_operations WHERE session_id = ?;",
                (session_id,),
            )
