# PortSync — The Self-Healing Port Intelligence System

**See every move. Predict every delay. Control every decision.**

PortSync is an intelligent digital twin and resource-optimisation platform for a GOES port. This repository is the
frontend prototype built for **NavUtkarsh × Leo Hackathon 2026, Problem Statement 2**.

> **Simulation disclaimer.** Demonstration uses simulated port operations and synthetic resource data. Real-time
> external port integrations are not currently connected. No number shown in this application is a measured
> real-world port improvement.

---

## What this build contains

**Phase 1 — Foundation (complete)**

- Vite + React 18 + TypeScript + Tailwind design system (navy / cyan mission-control palette, glass panels, HUD
  typography, tone tokens).
- Routing, application shell, header simulation controls, notification log, build-status panel.
- Deterministic simulation store (Zustand) with a seeded scenario and a pure pose/status model.
- Responsive behaviour for desktop, tablet and mobile.

**Phase 2 — 3D digital twin (complete)**

- Procedural Three.js port: four berths, eight ship-to-shore gantries with trolley/spreader hoist cycles, container
  ships with deck cargo, terminal tractors on a road loop, instanced container yard, warehouses, rail terminal with
  freight train, breakwater, buoys, control tower and gate.
- Ocean: four directional swell components with analytic normals, per-pixel chop, waves that flatten into the quay
  wall and breakwater, depth-tinted deep/shallow water, analytic sky reflection with sun/moon glint, crest, wall and
  hull-wake foam, and vessel wakes anchored to the simulation clock so they freeze with the ships on pause. Quality
  presets scale wave count, ripple detail and wake count.
- Every operational movement is a pure function of simulation time and entity state — not a decorative animation.
  Pausing freezes ships, cranes, trucks and the train; reset restores the exact seeded frame.
- Orbit/zoom/pan camera, six presets, object focus and follow, layer toggles, object search, inspection drawer,
  minimap, camera bar, event log, status beacons and selection rings.
- 2D operational map fallback (automatic if WebGL is unavailable, and manual from the view switch).
- Day/night environment, three quality presets, capped device pixel ratio, instanced geometry, memoised entities.

**Phase 3 — Command Center (complete)**

- Ten KPI cards — active vessels, available berths, crane utilisation, available vehicles, container throughput,
  average turnaround, average container wait, warehouse occupancy, fleet availability, operational health — each with
  a session sparkline, a signed delta against the previous window and a definition tooltip.
- Time-weighted analytics: crane/berth observation minutes, modelled moves and elapsed time accrue from the
  simulation and are sampled once per simulated minute, so charts never re-render at frame rate.
- Six Recharts views in one 12-column analytics grid: turnaround trend, cumulative throughput, vehicle utilisation,
  crane utilisation per gantry, dock occupancy per berth, container waiting distribution.
- Container wait and shed occupancy are derived from the live state: wait is the queue between a vessel opening
  cargo operations and each box starting its transfer; shed fill is the seeded baseline plus boxes yarded minus
  boxes dispatched.
- Operational panels: critical alerts (click to inspect in the twin), active vessel table with berth and completion
  ETA, current assignments, upcoming dispatch windows, activity timeline, and resource utilisation meters.
- Embedded 3D preview of the port (ambient orbit, no controls) driven by the same live state as the twin.

**Phase 4 — Operational workflows (complete)**

- `/operations` workspace with four working tabs, all driven by the live simulation state:
  - **Ships & docks** — berth plan with real occupancy windows and next bookings, arrival queue ordered
    anchorage-first, and a five-milestone vessel schedule. Operator actions: hold at anchorage, release a hold, close
    out cargo and cast off, cast off a completed hull, and re-berth a vessel that is still on approach.
  - **Resources** — gantry roster with duty state and a maintenance toggle, tractor roster with per-unit workshop
    control, and a driver roster showing duty state, shift, hours and current seat. Driver pairing is a live dropdown
    restricted to drivers on duty; withdrawing a tractor releases its driver.
  - **Container tracking** — search across ID, booking, B/L, vessel, shed, bay and ISO type with state, priority,
    shed and vessel filters, plus a lifecycle rail and milestone table for the selected box.
  - **Warehouse & dispatch** — per-shed capacity, threshold and zones, live fill, next inbound/outbound windows, a
    dispatch staging table ordered by departure window, and the inbound plan across all three sheds.
- Berth reassignment is checked against usable quay length, maximum draft and the existing window plan (with a
  clearance buffer); rejected berths name the clashing vessel instead of silently failing.
- Every dock and roster action re-derives dependent state immediately, works while the clock is paused, and writes to
  the shared event log.

**Not yet built (scheduled, not stubbed):** Explainable Allocation, Tune the Brain, What-If Lab, Race View, Alert
Centre, Judge Mode. See `PROGRESS.md`.

> Cumulative KPIs (crane utilisation, throughput) start at zero in each session and grow with observation. History is
> sampled once per simulated minute, so a freshly opened page shows an empty chart rather than an invented trend.

---

## Run it

```bash
bun install
bun run dev        # http://127.0.0.1:5173
```

Other scripts:

```bash
bun run typecheck  # tsc --noEmit
bun run build      # typecheck + production build
bun run preview    # serve the production build
```

No API keys, paid services or external runtime requests are required. Fonts are vendored in `public/fonts`.

---

## Project map

```
src/
  components/     UI primitives, brand, simulation controls, landing intro scene,
                  charts (Recharts kit), command-center KPI card and panels,
                  operations workflow tabs (ships, resources, tracking, warehouse)
  digital-twin/   3D scene, panels, minimap/2D map, camera rig, anchors
  layouts/        AppShell (header, navigation, mobile menu)
  pages/          LandingPage, CommandCenterPage, DigitalTwinPage
  simulation/     layout constants, seeded scenario, deterministic model, clock loop,
                  KPI derivation, analytics accrual, workflow derivations and
                  constraint checks (berth windows, journeys, shed flow, rosters)
  store/          Zustand port store + derived state
  types/          Domain contracts (ship, berth, crane, vehicle, container, …)
  utils/          math, formatting
```

Full detail: `PROJECT_STRUCTURE.md`. Simulation semantics: `SIMULATION_METHODOLOGY.md`. Backend contract:
`API_CONTRACT.md`. Phase log and known issues: `PROGRESS.md`.

---

## Using it

| Page | What it shows |
| --- | --- |
| `/` | Landing: problem, capabilities with honest build status, workflow, live map snapshot, phase log. |
| `/command-center` | KPI band, port preview, charts, alerts, vessels, assignments, dispatches, activity, resources. |
| `/operations/*` | Ships & docks, resources, container tracking, warehouse & dispatch — with live operator actions. |
| `/digital-twin` | The 3D twin: inspection, cameras, layers, minimap, 2D fallback. |

**In the twin**

| Action | How |
| --- | --- |
| Inspect an object | Click a vessel, gantry, tractor, berth, warehouse or the train |
| Search | Left panel search (name, ID, plate, booking, BL) |
| Follow a vessel or tractor | Select it → **Follow** (or stop from the bottom bar) |
| Camera presets | Bottom bar: Overview, Quay, Gantry line, Yard, Rail, Approach |
| Layers | Left panel toggles (vessels, gantries, vehicles, yard, warehouses, rail, berth markings, labels, ocean) |
| Pause / resume | Header button or `Space` |
| Clear selection | `Esc` |
| Reset | Header reset button → confirm |
| 2D fallback | 3D/2D switch in the top-right HUD |

---

## Design principles

- Operational data is legible first; 3D is the context, not a substitute.
- Status colour is consistent everywhere: green available, cyan active, amber warning, red critical, grey inactive.
- Allocation and recovery results are never claimed as optimal; the heuristic is weighted and explainable.
- Derived metrics start empty and accumulate. No sample, trend or comparison is fabricated to look established.
- Every simulated result is labelled as simulated.
