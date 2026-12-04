# PortSync — API Contract (`/api/v1`)

This contract defines the authoritative HTTP + WebSocket API implemented by the **FastAPI / SimPy / Pydantic v2 / SQLite** backend in `portsync-backend/` alongside `src/types/index.ts`.

> **Simulation Notice:** All operational states, resource recommendations, recovery projections, alerts, and reports served by this API are **SIMULATED** (`"source": "SIMULATED"`). No live AIS, GPS, RFID, IoT, or external terminal operating system (TOS) integration is claimed or connected.

---

## Global Conventions

- **Base URL:** `/api/v1` (root alias `/health` and interactive OpenAPI docs at `/docs`, `/redoc`, `/openapi.json` are also served).
- **Time Units:** All simulation timestamps (`simTime`, `berthedAt`, `detectedAt`, etc.) are **simulated minutes** since simulation start (`t = 0` corresponds to `06:00` Day 1).
- **JSON Casing:** Requests and responses use `camelCase` (`CamelModel`).
- **Source Attribution:** Responses include `"source": "SIMULATED"`; CSV exports include `"source"` column `"SIMULATED"` and HTTP header `X-PortSync-Source: SIMULATED`.
- **Error Envelope:**
  ```json
  {
    "error": {
      "code": "HTTP_404 | HTTP_409 | HTTP_422 | VALIDATION_ERROR | INTERNAL_ERROR",
      "message": "Human-readable explanation"
    }
  }
  ```

---

## 1. Health & Metadata

- **`GET /api/v1/health`** (and **`GET /health`**): Returns `{ service, version, source, database, simTime, mode, speed, seed, scenarioId }`.

---

## 2. Simulation Control & Snapshots

### `GET /api/v1/simulation/state`

Returns the complete `SimulationState` snapshot:
```json
{
  "source": "SIMULATED",
  "simTime": 42.5,
  "mode": "running",
  "speed": 1.0,
  "seed": 20260214,
  "scenarioId": "goes-demo-01",
  "stateVersion": 3,
  "ships": [],
  "berths": [],
  "cranes": [],
  "trucks": [],
  "drivers": [],
  "containers": [],
  "warehouses": [],
  "train": {},
  "events": [],
  "poses": {
    "ships": [],
    "berths": [],
    "cranes": [],
    "trucks": [],
    "containers": [],
    "warehouses": [],
    "train": {}
  }
}
```

### `POST /api/v1/simulation/control`

Body:
```json
{
  "action": "start" | "play" | "pause" | "resume" | "speed" | "step",
  "speed": 0.5 | 1 | 2 | 4,
  "stepMinutes": 1.0
}
```
- `action: "speed"` requires `speed` in `{0.5, 1, 2, 4}` (`422` otherwise).
- Returns updated `SimulationState` and broadcasts WebSocket snapshot + `control_event`.

### `POST /api/v1/simulation/reset`

Optional body `{ "seed": 20260214 }`. Resets SimPy clock to `t = 0`, clears transient session decisions/disruptions/alerts/resource history, persists reset state to SQLite, and returns deterministic `SimulationState`.

### `GET /api/v1/simulation/events`

Returns `{ source, simTime, events }`.

---

## 3. Core Entity Shapes (Matches `src/types/index.ts`)

- **Ship:** `{ id, name, imo, voyage, flag, berthId, priority ("Critical"|"High"|"Standard"), cargoTEU, loa, loaMaxDraftM, approachStart, berthedAt, loadingStart, completionAt, [departedAt], [holdAt], [resumeAt], status ("Scheduled"|"Approaching"|"Arrived"|"Berthed"|"Loading"|"Completed"|"Delayed"), delayed, delayMin, livery, decks: { rows, tiers } }`
  - Optional time keys (`departedAt`, `holdAt`, `resumeAt`) are omitted when unset (`None`).
- **Berth:** `{ id, name, code, x, lengthM, depthM, maxDraftM, craneIds, status ("Available"|"Occupied"|"Reserved"|"Maintenance"|"Unavailable"), vesselId, note }`
- **Crane:** `{ id, berthId, x, kind ("Ship-to-Shore Gantry"), status ("Working"|"Idle"|"Maintenance"|"Failed"), health, utilization, maintenance, failed, cycleOffset, period, lastService, assignedShipId, movesToday }`
- **Truck:** `{ id, plate, type ("Terminal Tractor"|"Port Truck"), driverId, status ("Available"|"Assigned"|"Loading"|"In Transit"|"Maintenance"), fuel, maintenance, offset, speedFactor, odometerKm, currentJob }`
- **Driver:** `{ id, name, status ("On Duty"|"Break"|"Rest"|"Absent"), assignedVehicleId, shift, hoursInShift, task }`
- **Container:** `{ id, booking, bl, iso, status ("Waiting"|"Allocated"|"Loading"|"In Transit"|"Yard"|"Rail Dispatch"|"Road Dispatch"|"Delivered"), priority, shipId, craneId, truckId, yardBay, warehouseId, eta, delayed, weightT, timeline: { loadAt, yardAt, dispatchAt, deliverAt } }`
- **Warehouse:** `{ id, name, capacityTEU, baseOccupancyTEU, occupancyTEU, zones, congestionThreshold }`
- **Train:** `{ id, name, status ("Loading"|"Ready"|"Departed"|"Delayed"), cars: [{ id, containerId }], departureAt, destination }`
- **PortEvent:** `{ id, t, category ("ship"|"crane"|"vehicle"|"container"|"rail"|"system"), severity ("info"|"success"|"warning"|"critical"), title, detail, [entityId] }`

---

## 4. Digital Twin 3D Pose Synchronization

- **`GET /api/v1/twin/state`**: Returns `{ source, simTime, mode, speed, stateVersion, poses: TwinPoseBundle, drivers }`.
  - When `mode === "paused"`, entity linear/kinematic velocities (`vx`, `vy`, `vz`) are `0.0`.
  - Ships include world `position`, `headingRad`, `velocity`, `phase`, `waypoints`.
  - Cranes include bridge/trolley/spreader/cable kinematics and explicit animation phase (`idle` | `moving` | `lowering` | `lifting` | `transferring` | `maintenance` | `failed`).

---

## 5. Resource Roster & Operational Controls

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/resources` | Current entity collections snapshot. |
| `GET` | `/api/v1/resources/drivers` | Driver roster, shift state, paired truck, workflow state (`unassigned`, `awaiting_acceptance`, `accepted`, `arrived`). |
| `POST` | `/api/v1/resources/drivers/{driverId}/assign` | `{ "truckId": "V-01" }` — validates `On Duty` & non-maintenance tractor, logs manual assignment (`409` on conflict). |
| `GET` | `/api/v1/resources/drivers/{driverId}/job` | Inspect current paired tractor job & workflow state. |
| `POST` | `/api/v1/resources/drivers/{driverId}/accept` | Driver accepts assigned job. |
| `POST` | `/api/v1/resources/drivers/{driverId}/arrive` | Driver reports arrival (+2 km odometer, event + SQLite history). |
| `GET` | `/api/v1/resources/trucks` | Tractor roster + active jobs. |
| `POST` | `/api/v1/resources/trucks/{truckId}/maintenance` | `{ "maintenance": true\|false }` (auto-releases paired driver). |
| `POST` | `/api/v1/resources/trucks/{truckId}/release-driver` | Release paired driver to On Duty pool. |
| `GET` | `/api/v1/resources/cranes` | STS gantry roster & health. |
| `POST` | `/api/v1/resources/cranes/{craneId}/maintenance` | `{ "maintenance": true\|false }` (`409` if `Failed`). |
| `GET` | `/api/v1/resources/berths` | Berth capacities & occupancy. |
| `POST` | `/api/v1/resources/ships/{shipId}/berth` | `{ "berthId": "B1" }` — feasibility-checked manual berth assignment (`409` on clash/dimension failure). |
| `POST` | `/api/v1/resources/ships/{shipId}/hold` | `{ "durationMin": 15.0 }` — places operational hold (`status: "Delayed"`). |
| `POST` | `/api/v1/resources/ships/{shipId}/release` | Releases active vessel hold. |
| `GET` | `/api/v1/resources/history` | Paginated (`limit`, `offset`, `resourceKind`, `resourceId`) combined SQLite decision & resource operation trail. |

---

## 6. Intelligent Heuristic Allocation (Phase 5)

Allocations use **deterministic, constraint-aware weighted heuristic scoring** (0–100 normalized scale; not a global optimality solver). Hard feasibility rules are enforced prior to scoring and revalidated atomically upon commit.

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/allocations` | Live allocation overview across berths, cranes, fleet, warehouses, rail/road slots. |
| `GET` | `/api/v1/allocations/recommendations` | Query `resourceKind` (`berth\|crane\|truck\|driver\|warehouse\|dispatch`) and optional `targetId`; side-effect-free. |
| `POST` | `/api/v1/allocations/preview` | Preview scored candidates, explanations, and constraint rejections without mutating state. |
| `POST` | `/api/v1/allocations/commit` | Revalidate constraints + `expectedStateVersion`; returns `409 Conflict` if stale or resource unavailable. Batch commits are all-or-nothing. |
| `GET` | `/api/v1/allocations/history` | Persisted SQLite audit log of committed and rejected decisions (`limit`). |
| `GET` / `PUT` | `/api/v1/allocations/weights` | Read or update normalized factor weights (persisted per session in SQLite). |

---

## 7. Self-Healing & Disruption Recovery (Phase 6)

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/recovery/disruptions` | List detected/injected active and resolved disruptions. |
| `GET` | `/api/v1/recovery/disruptions/{disruptionId}` | Combined disruption record, impact analysis, delay ripple graph, and recovery plan. |
| `POST` | `/api/v1/recovery/detect` | Detect disruptions from live state or inject simulated disruption (`{ "inject": { "disruptionType", "targetId", "delayMinutes", "severity", "reason" } }`). |
| `POST` | `/api/v1/recovery/plan` | Generate explainable heuristic recovery plan (`advisory` impact before/after & trade-offs) without mutating live state. |
| `POST` | `/api/v1/recovery/execute` | Execute plan (`mode: "advisory"` default; `"automatic"` requires `allowAutomatic: true` or enabled config, runs atomically with rollback and respects manual overrides). |
| `GET` | `/api/v1/recovery/history` | Persisted recovery execution history in SQLite. |
| `GET` | `/api/v1/recovery/delay-ripple` | Dependency graph nodes, edges, critical path, formulas, and assumptions (`disruptionId` optional). |
| `POST` | `/api/v1/recovery/what-if` | Cloned isolated SimPy evaluation of `baseline` vs `disrupted` vs `recovered` trajectories. |
| `GET` / `PUT` | `/api/v1/recovery/config` | View/toggle automatic recovery permission (`automaticModeEnabled`, disabled by default). |

---

## 8. Race View, Alerts, Analytics, Exports & Containers (Stage 7)

### Race View Comparison
- **`GET /api/v1/race/compare`** & **`POST /api/v1/race/compare`**: Runs identical initial state/seed across `baseline_fcfs` (with `fcfsReactionDelayMin`), `current`, `recovery` (PortSync heuristic), and optional `what_if`. Exposes exact `metricDefinitions` (`avgTurnaroundMin`, `throughputTEU`, `avgContainerWaitMin`, `berthUtilizationPct`, `craneUtilizationPct`, `tractorUtilizationPct`, `warehouseOccupancyPct`, `delayedOperations`, `unresolvedDisruptions`, `healthScore`), keyframes, and `deltasVsBaseline`.
- **`POST /api/v1/race/multi-seed`**: Evaluates multiple consecutive deterministic seeds (default `seedCount: 20`) returning `mean`, `min`, and `max` per metric.

### Operational Alerts
- **`GET /api/v1/alerts`**: Filter by `severity`, `category`, `acknowledged`, `resolved`, `activeOnly`, paginated (`limit`, `offset`), with deduplication and auto-resolution when conditions clear.
- **`POST /api/v1/alerts/{alertId}/acknowledge`** (`{ "acknowledgedBy": "operator" }`) & **`POST /api/v1/alerts/{alertId}/resolve`**.

### Operational Analytics
- **`GET /api/v1/analytics`**: Time-series throughput, utilization curves, ship turnaround distribution, container dwell, delay causes, and recovery effectiveness. Returns explicit `insufficientData: true` (and `insufficientHistoryMetrics`) whenever fewer than 2 telemetry samples have been recorded — never fabricates historical curves.

### CSV Operational Exports
- **`GET /api/v1/reports`**: Lists available CSV export datasets (`vessels`, `allocations`, `disruptions`, `recovery`, `containers`, `metrics`).
- **`GET /api/v1/reports/{dataset}.csv`**: Downloads RFC-4180 CSV (`text/csv; charset=utf-8`, `X-PortSync-Source: SIMULATED`).

### Container Tracking
- **`GET /api/v1/containers`**: Filter by `q` (ID, booking, B/L, yard bay), `shipId`, `warehouseId`, `status`, `priority`, `delayed` with pagination (`limit`, `offset`).
- **`GET /api/v1/containers/{identifier}`**: Lookup by container ID, booking, or B/L with full lifecycle milestones, queue wait, yard dwell, dispatch mode, and audit history.

---

## 9. WebSocket Streams

### `WS /api/v1/ws/simulation`
Query parameters: `?incremental=true&events=true` (optional; defaults to full `"snapshot"` frames for backward compatibility).
- **Client → Server:**
  - `{"type": "ping"}` → responds `{"type": "pong", "simTime", "mode", "stateVersion", "source": "SIMULATED"}`
  - `{"type": "subscribe", "incremental": bool, "events": bool}`
  - `{"type": "sync", "lastVersion": int}` → sends `state_delta` if `stateVersion` matches, otherwise sends full `snapshot`
  - `{"type": "control", "action": "...", "speed": 1|2|4, "stepMinutes": 1}`
- **Server → Client:**
  - `{"type": "snapshot", "source": "SIMULATED", "data": SimulationState}`
  - `{"type": "state_delta", "source": "SIMULATED", "simTime": float, "mode": SimMode, "speed": float, "stateVersion": int, "poses": TwinPoseBundle | null}` (sent at top level when `incremental=true` and `stateVersion` matches)
  - `{"type": "heartbeat", "simTime", "mode", "stateVersion", "source": "SIMULATED"}`
  - Typed domain events (when `events=true`): `allocation_event`, `disruption_event`, `recovery_event`, `control_event` (prompting frontend telemetry refresh via `GET /api/v1/analytics` and `GET /api/v1/alerts`)

### `WS /api/v1/ws/race`
Accepts initial JSON `{ "horizonMinutes": 60, "stepMinutes": 2, "fcfsReactionDelayMin": 12, "seed": 20260214 }` and streams synchronized `race_frame` keyframes followed by `race_complete`.
