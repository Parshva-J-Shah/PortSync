# PortSync — API Contract

The frontend currently runs a local deterministic adapter (`src/simulation`). This document defines the HTTP
contract a future **Python / SimPy / FastAPI** backend should implement so the UI can switch to it without a
rewrite. The TypeScript interfaces in `src/types/index.ts` are the source of truth; this file mirrors them on the
wire.

Base URL: `/api`. All timestamps are **simulated minutes since simulation start** (clock begins at 06:00 on Day 1)
unless stated. All responses are JSON. Errors use `{ "error": { "code": string, "message": string } }`.

---

## 1. Simulation state

### `GET /simulation/state`

```json
{
  "simTime": 42.5,
  "mode": "running",
  "speed": 1,
  "seed": 20260214,
  "scenarioId": "goes-demo-01",
  "ships": [],
  "berths": [],
  "cranes": [],
  "trucks": [],
  "drivers": [],
  "containers": [],
  "warehouses": [],
  "train": {},
  "events": []
}
```

### `POST /simulation/control`

```json
{ "action": "play" | "pause", "speed": 1 | 2 | 4 }
```

Returns the updated simulation state (or `204` when streaming instead).

### `POST /simulation/reset`

Rebuilds the seeded scenario at `t = 0`. Returns `200` with a full state snapshot. Must be idempotent for the same
seed.

### `GET /simulation/stream` (optional, SSE)

`text/event-stream` where each `data:` frame is a `SimulationState` snapshot. The frontend can keep its polling
adapter as a fallback; the store shape does not change.

---

## 2. Core entity shapes

```jsonc
// Ship
{
  "id": "SH-1042",
  "name": "MV Kalinga Horizon",
  "imo": "IMO 9432117",
  "voyage": "V. 214 E",
  "flag": "India",
  "berthId": "B1",
  "priority": "High",                 // Critical | High | Standard
  "cargoTEU": 1840,
  "loa": 168,
  "loaMaxDraftM": 12.4,
  "approachStart": -420,
  "berthedAt": -30,
  "loadingStart": 2,
  "completionAt": 132,
  "departedAt": null,
  "holdAt": null,
  "resumeAt": null,
  "status": "Loading",                // Scheduled | Approaching | Arrived | Berthed | Loading | Completed | Delayed
  "delayed": false,
  "delayMin": 0
}

// Berth
{
  "id": "B1", "name": "Berth 1 · West Quay", "code": "B-01", "x": -240,
  "lengthM": 300, "depthM": 15.5, "maxDraftM": 14.5,
  "craneIds": ["C-01", "C-02"], "status": "Occupied", "vesselId": "SH-1042"
}

// Crane
{
  "id": "C-01", "berthId": "B1", "x": -282, "kind": "Ship-to-Shore Gantry",
  "status": "Working",                // Working | Idle | Maintenance | Failed
  "health": 94, "utilization": 86,
  "maintenance": false, "failed": false,
  "assignedShipId": "SH-1042", "movesToday": 412
}

// Truck
{
  "id": "V-01", "plate": "PSX · TR 11", "type": "Terminal Tractor",
  "driverId": "D-01", "status": "In Transit",
  "fuel": 72, "maintenance": false, "currentJob": "Berth 1 → Yard A"
}

// Container
{
  "id": "MSKU 482913-7", "booking": "BK-51422", "bl": "BL-338190", "iso": "42G1",
  "status": "Yard", "priority": "Standard", "shipId": "SH-1042",
  "craneId": "C-01", "truckId": "V-04", "yardBay": "YA-01",
  "warehouseId": "WH-01", "eta": 180, "delayed": false, "weightT": 14.2
}
```

`PortEvent`:

```json
{
  "id": "ev-42",
  "t": 62.4,
  "category": "crane",
  "severity": "critical",
  "title": "C-08 gantry failure at Berth 4",
  "detail": "Drive inverter fault. Gantry locked out.",
  "entityId": "C-08"
}
```

---

## 3. Allocation (Phase 5)

### `POST /allocations/recommend`

```json
{
  "taskId": "TASK-118",
  "resourceKind": "crane",
  "weights": { "availability": 0.25, "distance": 0.2, "health": 0.2, "workload": 0.2, "priority": 0.15 }
}
```

Response:

```json
{
  "id": "REC-0091",
  "taskId": "TASK-118",
  "taskLabel": "Discharge 120 boxes from MV Kalinga Horizon",
  "resourceKind": "crane",
  "recommended": {
    "resourceId": "C-02",
    "resourceLabel": "C-02 · Berth 1",
    "totalScore": 0.84,
    "eligible": true,
    "factors": [
      { "key": "availability", "label": "Availability", "value": 1.0, "weight": 0.25, "points": 0.25,
        "explanation": "Gantry is idle and not in maintenance" }
    ]
  },
  "candidates": [],
  "createdAt": 142.5,
  "committed": false
}
```

Rules the backend must enforce and the frontend expects:

- Ineligible resources are returned with `eligible: false` and a `rejectedReason`; they never win.
- `totalScore` is the weighted sum of normalised factors; it is **not** an optimality proof. The UI presents it as a
  transparent heuristic score.
- A resource may not be returned as `recommended` for two open recommendations covering overlapping windows.

### `POST /allocations/commit`

```json
{ "recommendationId": "REC-0091" }
```

Commits the assignment, updates resource `assignedShipId` / `currentJob`, and returns the updated entities. Must be
rejected with `409 conflict` if the resource became unavailable since the recommendation was produced.

---

## 4. Disruption & recovery (Phase 6)

### `POST /disruptions`

```json
{ "kind": "crane_failure", "targetId": "C-02", "t": 168.0 }
```

Response contains the before/after comparison the UI renders:

```json
{
  "disruption": {
    "id": "DIS-004",
    "kind": "crane_failure",
    "label": "Gantry C-02 failure",
    "appliedAt": 168.0,
    "affectedEntityIds": ["C-02", "SH-1042", "V-03"],
    "recoveryAction": "Reassign discharge to C-01 with extended window"
  },
  "before": { "assignments": {}, "expectedCompletion": 291.0 },
  "after":  { "assignments": {}, "expectedCompletion": 318.0, "recommendation": {} },
  "kpis": []
}
```

---

## 5. KPIs and comparison (Phase 3 / 7)

```jsonc
// GET /kpis?from=0&to=600
[
  {
    "key": "avg_turnaround",
    "label": "Average ship turnaround",
    "value": 214.5,
    "unit": "min",
    "lowerIsBetter": true,
    "format": "duration",
    "baseline": 268.0
  }
]
```

```jsonc
// GET /race?seed=20260214&duration=600
{
  "seed": 20260214,
  "duration": 600,
  "baseline":   { "policy": "fcfs",     "kpis": [], "timeline": [] },
  "portsync":   { "policy": "weighted", "kpis": [], "timeline": [] },
  "identicalInputs": true
}
```

The backend must guarantee both runs consume identical arrivals, initial resources, workload and disruptions before
any comparison is displayed. The UI computes improvement as `(baseline − portsync) / baseline × 100` for
lower-is-better metrics and the inverse sign for higher-is-better metrics, and labels every figure as simulated.

---

## 6. Frontend adapter notes

- `src/simulation/loop.ts` is the only place that advances time; a polling adapter should stop calling
  `stepSimulation` and instead write snapshots into the store.
- Entity arrays are replaced wholesale each tick (no mutation), so a snapshot response can be merged directly.
- Canvas animation reads a local clock. With a backend, positions should either come from the snapshot or be
  interpolated between snapshots; the current pure functions can then be retained as a rendering fallback.
