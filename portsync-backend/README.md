# PortSync Backend

FastAPI + SimPy + Pydantic v2 + SQLite backend for **PortSync — The Self-Healing Port Intelligence System**.

> **Simulation Disclaimer:** All port entities, schedules, allocation scores, metrics, and events served by this backend are **SIMULATED** (`source: "SIMULATED"`). No live AIS, GPS, RFID, or terminal operating system feeds are connected.

---

## Implemented Stages

### Stage 2 — Backend Foundation
- FastAPI application with OpenAPI docs at `/docs`.
- Configuration via `pydantic-settings` (`PORTSYNC_*` env vars) and CORS for `http://127.0.0.1:5173` / `http://localhost:5173`.
- Pydantic v2 schemas (`camelCase` JSON matching `../src/types/index.ts`).
- SQLite persistence (`portsync.db`, WAL mode) for sessions, events, snapshots, allocation decisions, and tuned weights.
- Deterministic seeded scenario (`seed = 20260214`) + Python `mulberry32` + SimPy `PortSimulationEngine`.
- Live WebSocket snapshot stream at `/api/v1/ws/simulation`.

### Stage 3 — Phase 5: Intelligent Constraint-Aware Allocation
- Explainable **constraint-aware weighted heuristic** engine (0–100 normalized score; does **not** claim global optimality):
  - Ship-to-berth allocation (92% usable quay length, draft/depth, occupancy & 20-min window buffer, wait estimate).
  - Crane-to-ship assignment (berth compatibility, Failed/Maintenance exclusion, no duplicate simultaneous assignment, target crane count).
  - Tractor-to-job & driver-to-tractor allocation (maintenance exclusion, 20% fuel safety floor, `On Duty` driver checks, no duplicate tractor/driver assignment, automatic driver release when tractor enters maintenance).
  - Container-to-warehouse allocation (capacity overflow prevention including pending inbound TEU, reefer plug compatibility, congestion threshold headroom).
  - Dispatch & rail capacity awareness (`TR-204` wagon slot checks vs road gate tractor availability).
- Side-effect-free preview, stale recommendation revalidation (`409 Conflict`), configurable scoring weights, SQLite decision audit history, and live WebSocket broadcast on commit.

Not yet implemented (scheduled in later stages):
- Phase 6: Disruption injection, Delay Ripple, automatic replanning, What-If Lab, and Race View (Stage 5+).
- Frontend integration and Phase 7 evaluation endpoints (Stages 6–10).

---

## Setup & Installation (Windows PowerShell)

```powershell
cd portsync-backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
```

*(Or directly: `pip install fastapi "uvicorn[standard]" "pydantic>=2.7" pydantic-settings simpy numpy websockets pytest pytest-asyncio httpx ruff`)*

---

## Run Commands

Start the server:

```powershell
cd portsync-backend
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Interactive docs & health:
- Swagger UI: `http://127.0.0.1:8000/docs`
- Health check: `http://127.0.0.1:8000/api/v1/health`

Run automated tests and linting:

```powershell
cd portsync-backend
.\.venv\Scripts\python -m pytest -v
.\.venv\Scripts\python -m ruff check .
```

---

## Available Endpoints (`/api/v1`)

| Method / Protocol | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Service, SQLite, clock, and simulation metadata (`source: "SIMULATED"`). |
| `GET` | `/api/v1/simulation/state` | Full `SimulationState` snapshot. |
| `POST` | `/api/v1/simulation/control` | Playback & stepping (`start\|play\|pause\|resume\|speed\|step`, speeds `0.5\|1\|2\|4`). |
| `POST` | `/api/v1/simulation/reset` | Reset clock to `t = 0` and restore initial seeded state & allocations. |
| `GET` | `/api/v1/simulation/events` | Current `PortEvent` log. |
| `GET` | `/api/v1/resources` | Current entity collections. |
| `POST` | `/api/v1/resources/trucks/{truckId}/maintenance` | Toggle tractor maintenance (releases driver when entering maintenance). |
| `POST` | `/api/v1/resources/trucks/{truckId}/release-driver` | Release tractor's driver seat back to On Duty pool. |
| `POST` | `/api/v1/resources/cranes/{craneId}/maintenance` | Toggle crane maintenance (rejects failed cranes). |
| `GET` | `/api/v1/allocations` | Current allocation overview across all resource classes. |
| `GET` | `/api/v1/allocations/recommendations` | Coordinated side-effect-free recommendations. |
| `POST` | `/api/v1/allocations/preview` | Preview scored candidates & explanations without mutating state. |
| `POST` | `/api/v1/allocations/commit` | Revalidate constraints & commit feasible assignments (`409` on conflict/stale). |
| `GET` | `/api/v1/allocations/history` | Persisted committed and rejected allocation decision audit trail. |
| `GET` / `PUT` | `/api/v1/allocations/weights` | Inspect or update configurable scoring weights. |
| `WS` | `/api/v1/ws/simulation` | Streams live `SimulationState` snapshots (`source: "SIMULATED"`). |
