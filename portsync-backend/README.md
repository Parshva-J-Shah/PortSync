# PortSync Backend

FastAPI + SimPy + Pydantic v2 + SQLite backend foundation for **PortSync — The Self-Healing Port Intelligence System**.

> **Simulation Disclaimer:** All port entities, schedules, metrics, and events served by this backend are **SIMULATED** (`source: "SIMULATED"`). No live AIS, GPS, RFID, or terminal operating system feeds are connected.

---

## Stage 2 Scope (Current Foundation)

Implemented in Stage 2:
- FastAPI application with OpenAPI documentation at `/docs`.
- Configuration management via `pydantic-settings` (`PORTSYNC_*` environment variables).
- Pydantic v2 domain schemas matching the frontend TypeScript contracts in `../src/types/index.ts` (camelCase JSON serialization, preserving nullable vs. omitted optional fields).
- SQLite persistence (`portsync.db`, WAL mode) storing session metadata, event history, and checkpoint snapshots.
- Deterministic seeded scenario (`seed = 20260214`, matching `mulberry32` in Python) and SimPy-backed `PortSimulationEngine`.
- Versioned `/api/v1/` REST endpoints and WebSocket live snapshot stream (`/api/v1/ws/simulation`).
- CORS configured for the Vite frontend dev origin (`http://127.0.0.1:5173`, `http://localhost:5173`).

Not yet implemented (scheduled in later stages):
- Phase 5: Explainable weighted allocation engine (Stage 3–4).
- Phase 6: Disruption injection, Delay Ripple, automatic replanning, What-If Lab, and Race View (Stage 5).
- Frontend integration and Phase 7 evaluation endpoints (Stages 6–10).

---

## Setup & Installation (Windows PowerShell)

```powershell
cd portsync-backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
```

*(Or without editable install: `pip install fastapi "uvicorn[standard]" "pydantic>=2.7" pydantic-settings simpy numpy websockets pytest pytest-asyncio httpx ruff`)*

---

## Run Commands

Start the development server:

```powershell
cd portsync-backend
.\.venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Interactive API docs and health check:
- Swagger UI: `http://127.0.0.1:8000/docs`
- Health endpoint: `http://127.0.0.1:8000/api/v1/health`

Run automated tests and linting:

```powershell
cd portsync-backend
.\.venv\Scripts\python -m pytest -v
.\.venv\Scripts\python -m ruff check .
```

---

## Available Stage 2 Endpoints

| Method / Protocol | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Service, SQLite database, clock, and simulation metadata (`source: "SIMULATED"`). |
| `GET` | `/health` | Root health alias returning the same payload. |
| `GET` | `/api/v1/simulation/state` | Complete `SimulationState` snapshot matching frontend `src/types/index.ts`. |
| `POST` | `/api/v1/simulation/control` | Control simulation: `action` in `start \| play \| pause \| resume \| speed \| step`, `speed` in `0.5 \| 1 \| 2 \| 4`. |
| `POST` | `/api/v1/simulation/reset` | Reset simulation clock to `t = 0` and rebuild deterministic seeded scenario. |
| `GET` | `/api/v1/simulation/events` | Current simulation `PortEvent` log. |
| `GET` | `/api/v1/resources` | Current ships, berths, cranes, trucks, drivers, containers, warehouses, and train. |
| `WS` | `/api/v1/ws/simulation` | Streams `{"type": "snapshot", "source": "SIMULATED", "data": SimulationState}` and accepts `ping`, `get_state`, `control`. |

---

## Architecture Overview

```text
portsync-backend/
├─ pyproject.toml
├─ README.md
├─ app/
│  ├─ config.py            # Runtime settings (CORS, seed, DB path, tick interval)
│  ├─ main.py              # FastAPI app factory, lifespan, CORS, error envelope
│  ├─ runtime.py           # Async lock coordinator: SimPy engine + SQLite + WS broadcaster
│  ├─ schemas/             # Pydantic v2 camelCase models mirroring ../src/types/index.ts
│  ├─ db/                  # SQLite WAL initialization and repository persistence
│  ├─ simulation/          # Python mulberry32 PRNG, layout, seeded scenario, SimPy engine
│  └─ api/
│     ├─ ws.py             # WebSocket ConnectionManager & /ws/simulation
│     └─ v1/               # Versioned /api/v1 routers (health, simulation, resources)
└─ tests/                  # Pytest unit, API, determinism, SQLite, and WebSocket tests
```
