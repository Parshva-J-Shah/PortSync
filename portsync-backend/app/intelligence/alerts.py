"""Deduplicated operational alert lifecycle service persisted in SQLite."""

from __future__ import annotations

from typing import Literal

from fastapi import HTTPException

from app.db.repository import SimulationRepository
from app.recovery.models import DisruptionRecord
from app.schemas.common import CamelModel, SimSource
from app.simulation.engine import PortSimulationEngine

AlertSeverity = Literal["critical", "warning", "info", "recovery"]
AlertCategory = Literal[
    "crane",
    "berth",
    "fleet",
    "warehouse",
    "delay",
    "disruption",
    "recovery",
    "system",
]


class OperationalAlert(CamelModel):
    id: str
    dedupe_key: str
    severity: AlertSeverity
    category: AlertCategory
    title: str
    message: str
    entity_id: str | None = None
    disruption_id: str | None = None
    suggested_action: str
    acknowledged: bool = False
    acknowledged_by: str | None = None
    acknowledged_at_sim_time: float | None = None
    resolved: bool = False
    resolved_at_sim_time: float | None = None
    detected_at_sim_time: float
    last_seen_sim_time: float
    occurrence_count: int = 1
    source: SimSource = "SIMULATED"


class AlertSummaryCounts(CamelModel):
    critical: int
    warning: int
    info: int
    recovery: int
    unresolved_total: int
    unacknowledged_total: int


class AlertListResponse(CamelModel):
    sim_time: float
    total: int
    limit: int
    offset: int
    counts: AlertSummaryCounts
    alerts: list[OperationalAlert]
    source: SimSource = "SIMULATED"


class AlertAckRequest(CamelModel):
    acknowledged_by: str = "operator"


class AlertActionResponse(CamelModel):
    alert: OperationalAlert
    source: SimSource = "SIMULATED"


class _ConditionCandidate:
    def __init__(
        self,
        *,
        dedupe_key: str,
        severity: AlertSeverity,
        category: AlertCategory,
        title: str,
        message: str,
        entity_id: str | None,
        suggested_action: str,
        disruption_id: str | None = None,
    ) -> None:
        self.dedupe_key = dedupe_key
        self.severity = severity
        self.category = category
        self.title = title
        self.message = message
        self.entity_id = entity_id
        self.suggested_action = suggested_action
        self.disruption_id = disruption_id


class AlertService:
    """Evaluates live operational state into deduplicated, persistent alerts."""

    def __init__(self, engine: PortSimulationEngine, repo: SimulationRepository) -> None:
        self.engine = engine
        self.repo = repo
        self._seq = 0
        self._alerts: dict[str, OperationalAlert] = {}
        self._last_persisted_sim_time: dict[str, float] = {}
        self._load_existing()

    def _load_existing(self) -> None:
        rows = self.repo.list_alerts(self.engine.session_id)
        for row in rows:
            alert = OperationalAlert.model_validate(row)
            self._alerts[alert.id] = alert
            if alert.id.startswith("ALT-"):
                with_num = alert.id.split("-", 1)[1]
                if with_num.isdigit():
                    self._seq = max(self._seq, int(with_num))

    def reset_session_state(self) -> None:
        self._seq = 0
        self._alerts.clear()
        self._last_persisted_sim_time.clear()
        self.repo.clear_alerts(self.engine.session_id)

    def _next_id(self) -> str:
        self._seq += 1
        return f"ALT-{self._seq:04d}"

    def _collect_live_conditions(
        self,
        active_disruptions: list[DisruptionRecord],
    ) -> list[_ConditionCandidate]:
        b = self.engine.bundle
        t = self.engine.sim_time
        candidates: list[_ConditionCandidate] = []

        disruption_by_entity = {
            d.affected_resource_id: d.id
            for d in active_disruptions
            if d.operational_status != "resolved"
        }

        for crane in b.cranes:
            if crane.failed:
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"crane_failed:{crane.id}",
                        severity="critical",
                        category="crane",
                        title=f"Gantry {crane.id} failed",
                        message=(
                            f"STS crane {crane.id} at {crane.berth_id} is locked out "
                            f"(health {crane.health:.0f}%)."
                        ),
                        entity_id=crane.id,
                        disruption_id=disruption_by_entity.get(crane.id),
                        suggested_action=(
                            "Run recovery plan or reassign idle berth cranes to preserve quay rate."
                        ),
                    )
                )
            elif crane.maintenance:
                berth_has_active_ship = any(
                    s.berth_id == crane.berth_id and s.status in ("Arrived", "Berthed", "Loading")
                    for s in b.ships
                )
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"crane_maintenance:{crane.id}",
                        severity="warning" if berth_has_active_ship else "info",
                        category="crane",
                        title=f"{crane.id} in maintenance at {crane.berth_id}",
                        message=(
                            f"Crane {crane.id} is offline for scheduled service"
                            + (
                                " while berth hosts an active vessel."
                                if berth_has_active_ship
                                else "."
                            )
                        ),
                        entity_id=crane.id,
                        disruption_id=disruption_by_entity.get(crane.id),
                        suggested_action="Balance load with sibling gantry or defer vessel window.",
                    )
                )

        for berth in b.berths:
            if berth.status in ("Unavailable", "Maintenance"):
                threatened = any(
                    s.berth_id == berth.id
                    and s.status in ("Scheduled", "Approaching", "Arrived", "Delayed")
                    for s in b.ships
                )
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"berth_unavailable:{berth.id}",
                        severity="critical" if threatened else "warning",
                        category="berth",
                        title=f"Berth {berth.code} unavailable ({berth.status})",
                        message=(
                            f"{berth.name} cannot accept vessels "
                            f"({berth.note or berth.status})."
                        ),
                        entity_id=berth.id,
                        disruption_id=disruption_by_entity.get(berth.id),
                        suggested_action=(
                            "Preview berth reallocation for scheduled vessels targeting this berth."
                        ),
                    )
                )

        for truck in b.trucks:
            if not truck.maintenance and truck.fuel < 20.0:
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"low_fuel:{truck.id}",
                        severity="critical" if truck.fuel < 12.0 else "warning",
                        category="fleet",
                        title=f"Low fuel on tractor {truck.id} ({truck.fuel:.0f}%)",
                        message=(
                            f"Vehicle {truck.id} ({truck.plate}) fuel dropped to {truck.fuel:.1f}%."
                        ),
                        entity_id=truck.id,
                        disruption_id=disruption_by_entity.get(truck.id),
                        suggested_action=(
                            "Route tractor for refueling and shift job to standby fleet."
                        ),
                    )
                )
            elif truck.maintenance:
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"truck_maintenance:{truck.id}",
                        severity="info",
                        category="fleet",
                        title=f"Tractor {truck.id} in workshop",
                        message=f"Fleet unit {truck.id} is unavailable in workshop maintenance.",
                        entity_id=truck.id,
                        disruption_id=disruption_by_entity.get(truck.id),
                        suggested_action="Use available standby tractors from the dispatch pool.",
                    )
                )

        for wh in b.warehouses:
            pct = (wh.occupancy_teu / max(1, wh.capacity_teu)) * 100.0
            if pct >= wh.congestion_threshold:
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"warehouse_congestion:{wh.id}",
                        severity="critical" if pct >= 92.0 else "warning",
                        category="warehouse",
                        title=f"{wh.id} approaching capacity ({pct:.1f}%)",
                        message=(
                            f"{wh.name} at {wh.occupancy_teu}/{wh.capacity_teu} TEU "
                            f"(threshold {wh.congestion_threshold}%)."
                        ),
                        entity_id=wh.id,
                        disruption_id=disruption_by_entity.get(wh.id),
                        suggested_action="Redirect incoming yard boxes to lower-occupancy blocks.",
                    )
                )

        for ship in b.ships:
            if ship.status == "Delayed" or ship.delayed:
                candidates.append(
                    _ConditionCandidate(
                        dedupe_key=f"vessel_delayed:{ship.id}",
                        severity="warning" if ship.delay_min < 25.0 else "critical",
                        category="delay",
                        title=f"Vessel {ship.name} delayed ({ship.delay_min:.0f} min)",
                        message=(
                            f"Vessel {ship.id} at {ship.berth_id or 'unassigned'} has "
                            f"{ship.delay_min:.1f} min delay at t={t:.1f}."
                        ),
                        entity_id=ship.id,
                        disruption_id=disruption_by_entity.get(ship.id),
                        suggested_action=(
                            "Evaluate extra STS crane assignment or berth reallocation."
                        ),
                    )
                )

        delayed_boxes = [c for c in b.containers if c.delayed]
        if delayed_boxes:
            candidates.append(
                _ConditionCandidate(
                    dedupe_key="containers_delayed_batch",
                    severity="warning",
                    category="delay",
                    title=f"{len(delayed_boxes)} container(s) flagged delayed",
                    message=(
                        f"{len(delayed_boxes)} tracked containers exceed nominal schedule targets."
                    ),
                    entity_id=delayed_boxes[0].id,
                    suggested_action="Prioritize Critical/High boxes in tractor & rail dispatch.",
                )
            )

        spare_drivers = [
            d for d in b.drivers if d.status == "On Duty" and d.assigned_vehicle_id is None
        ]
        if not spare_drivers:
            candidates.append(
                _ConditionCandidate(
                    dedupe_key="driver_pool_exhausted",
                    severity="warning",
                    category="fleet",
                    title="Zero standby On-Duty drivers",
                    message="All On-Duty drivers are currently paired; new tractor jobs may wait.",
                    entity_id=None,
                    disruption_id=None,
                    suggested_action=(
                        "Release idle drivers from parked tractors or adjust shift pool."
                    ),
                )
            )

        seen_keys = {c.dedupe_key for c in candidates}
        for dis in active_disruptions:
            if dis.operational_status == "resolved":
                continue
            if dis.dedupe_key in seen_keys:
                continue
            sev: AlertSeverity = "critical" if dis.severity == "critical" else "warning"
            candidates.append(
                _ConditionCandidate(
                    dedupe_key=f"disruption:{dis.dedupe_key}",
                    severity=sev,
                    category="disruption",
                    title=f"Disruption {dis.disruption_type} on {dis.affected_resource_id}",
                    message=dis.description,
                    entity_id=dis.affected_resource_id,
                    disruption_id=dis.id,
                    suggested_action="Generate recovery plan via /api/v1/recovery/plan.",
                )
            )

        return candidates

    def record_recovery_alert(
        self,
        *,
        disruption_id: str,
        plan_id: str,
        summary: str,
        entity_id: str | None,
    ) -> OperationalAlert:
        now_t = round(self.engine.sim_time, 4)
        key = f"recovery_executed:{plan_id}"
        alert = OperationalAlert(
            id=self._next_id(),
            dedupe_key=key,
            severity="recovery",
            category="recovery",
            title=f"Recovery executed for {disruption_id}",
            message=summary,
            entity_id=entity_id,
            disruption_id=disruption_id,
            suggested_action="Verify post-recovery KPIs and residual delay ripple.",
            acknowledged=False,
            resolved=True,
            resolved_at_sim_time=now_t,
            detected_at_sim_time=now_t,
            last_seen_sim_time=now_t,
            occurrence_count=1,
        )
        self._alerts[alert.id] = alert
        self._persist(alert)
        return alert

    def _persist(self, alert: OperationalAlert) -> None:
        self._last_persisted_sim_time[alert.id] = alert.last_seen_sim_time
        self.repo.upsert_alert(
            session_id=self.engine.session_id,
            alert_id=alert.id,
            dedupe_key=alert.dedupe_key,
            severity=alert.severity,
            category=alert.category,
            acknowledged=alert.acknowledged,
            resolved=alert.resolved,
            sim_time=alert.last_seen_sim_time,
            payload=alert.model_dump(by_alias=True),
        )

    def sync_and_list(
        self,
        *,
        active_disruptions: list[DisruptionRecord],
        severity: AlertSeverity | None = None,
        category: AlertCategory | None = None,
        acknowledged: bool | None = None,
        resolved: bool | None = None,
        active_only: bool = False,
        limit: int = 50,
        offset: int = 0,
    ) -> AlertListResponse:
        now_t = round(self.engine.sim_time, 4)
        candidates = self._collect_live_conditions(active_disruptions)
        candidate_keys = {c.dedupe_key for c in candidates}

        unresolved_by_key = {
            a.dedupe_key: a
            for a in self._alerts.values()
            if not a.resolved and a.severity != "recovery"
        }

        for cand in candidates:
            existing = unresolved_by_key.get(cand.dedupe_key)
            if existing is not None:
                last_persisted = self._last_persisted_sim_time.get(existing.id, -9999.0)
                changed = (
                    existing.message != cand.message
                    or existing.severity != cand.severity
                    or existing.disruption_id != cand.disruption_id
                    or abs(now_t - last_persisted) >= 2.0
                )
                if (
                    existing.message != cand.message
                    or existing.severity != cand.severity
                    or existing.disruption_id != cand.disruption_id
                ):
                    existing.occurrence_count += 1
                existing.severity = cand.severity
                existing.title = cand.title
                existing.message = cand.message
                existing.suggested_action = cand.suggested_action
                existing.disruption_id = cand.disruption_id
                existing.last_seen_sim_time = now_t
                if changed:
                    self._persist(existing)
            else:
                fresh = OperationalAlert(
                    id=self._next_id(),
                    dedupe_key=cand.dedupe_key,
                    severity=cand.severity,
                    category=cand.category,
                    title=cand.title,
                    message=cand.message,
                    entity_id=cand.entity_id,
                    disruption_id=cand.disruption_id,
                    suggested_action=cand.suggested_action,
                    acknowledged=False,
                    resolved=False,
                    detected_at_sim_time=now_t,
                    last_seen_sim_time=now_t,
                    occurrence_count=1,
                )
                self._alerts[fresh.id] = fresh
                self._persist(fresh)

        # Auto-resolve system condition alerts whose underlying condition cleared
        for key, existing in unresolved_by_key.items():
            if key not in candidate_keys:
                existing.resolved = True
                existing.resolved_at_sim_time = now_t
                existing.last_seen_sim_time = now_t
                self._persist(existing)

        all_alerts = sorted(
            self._alerts.values(),
            key=lambda a: (a.resolved, -a.last_seen_sim_time, a.id),
        )
        counts = AlertSummaryCounts(
            critical=sum(1 for a in all_alerts if not a.resolved and a.severity == "critical"),
            warning=sum(1 for a in all_alerts if not a.resolved and a.severity == "warning"),
            info=sum(1 for a in all_alerts if not a.resolved and a.severity == "info"),
            recovery=sum(1 for a in all_alerts if a.severity == "recovery"),
            unresolved_total=sum(1 for a in all_alerts if not a.resolved),
            unacknowledged_total=sum(
                1 for a in all_alerts if not a.resolved and not a.acknowledged
            ),
        )

        filtered = [
            a
            for a in all_alerts
            if (severity is None or a.severity == severity)
            and (category is None or a.category == category)
            and (acknowledged is None or a.acknowledged == acknowledged)
            and (resolved is None or a.resolved == resolved)
            and (not active_only or not a.resolved)
        ]
        page = filtered[offset : offset + limit]
        return AlertListResponse(
            sim_time=now_t,
            total=len(filtered),
            limit=limit,
            offset=offset,
            counts=counts,
            alerts=page,
        )

    def acknowledge(self, alert_id: str, acknowledged_by: str = "operator") -> AlertActionResponse:
        alert = self._alerts.get(alert_id)
        if alert is None:
            raise HTTPException(status_code=404, detail=f"Alert {alert_id} not found.")
        alert.acknowledged = True
        alert.acknowledged_by = acknowledged_by
        alert.acknowledged_at_sim_time = round(self.engine.sim_time, 4)
        self._persist(alert)
        return AlertActionResponse(alert=alert)

    def resolve(self, alert_id: str) -> AlertActionResponse:
        alert = self._alerts.get(alert_id)
        if alert is None:
            raise HTTPException(status_code=404, detail=f"Alert {alert_id} not found.")
        alert.resolved = True
        alert.resolved_at_sim_time = round(self.engine.sim_time, 4)
        self._persist(alert)
        return AlertActionResponse(alert=alert)
