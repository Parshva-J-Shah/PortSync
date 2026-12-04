# PortSync — Simulation Methodology

This document describes exactly what the Phase 1–4 simulation does, what it does not do, and how a future
SimPy/FastAPI backend should replace it without touching the interface layer.

## 1. Scope

PortSync runs either **Connected Mode (`BACKEND CONNECTED`)**, where the authoritative FastAPI + SimPy discrete-event engine (`portsync-backend/`) owns the simulation clock, state transitions, SQLite persistence, allocation/recovery planners, Race View, analytics, alerts, and CSV exports, or **Local Demo Mode (`LOCAL DEMO`)**, preserving the deterministic in-browser Zustand model cleanly offline. Both modes drive a single simulation time base and represent **simulated operations only** — not live AIS, GPS, RFID, IoT, or terminal measurements.

In Connected Mode, automatic self-healing recovery is **disabled by default** (`automaticModeEnabled: false`), requires explicit operator arming, protects manual assignments when requested, and rolls back atomically on validation conflicts. What-If evaluations run inside deep clones (`isolated: true`, `liveStateMutated: false`). Whenever fewer than two backend telemetry samples exist, `/api/v1/analytics` reports `insufficientData: true` rather than fabricating historical charts.

Explicitly **not** claimed in this build:

- Live external port sensor, AIS, GPS, RFID, IoT, or TOS feeds.
- Stochastic weather/tide modelling or global MILP mathematical optimality proofs (allocation & recovery use constraint-checked weighted heuristics on a 0–100 scale).
- Measured real-world port throughput improvements (all comparative Race View & 20-seed mean/min/max statistics compare policies strictly inside the same deterministic simulation).

## 2. Time base

| Concept | Implementation |
| --- | --- |
| Clock | `simClock.t` in simulated minutes, starts at `06:00` Day 1 |
| Mapping | 1 real second at 1× speed = 1 simulated minute |
| Speeds | 1×, 2×, 4× (header selector) |
| Pause | The clock does not advance; all operational movement stops |
| Reset | Clock → 0 and the seeded scenario is rebuilt exactly |

Ambient effects that are explicitly *not* operational (ocean swell, star field, blinking navigation lights) continue
while the simulation is paused. They are decorative and driven by wall-clock or a local shader clock. The one
bridge between the two is the ocean's hull wakes: their anchors are read from `shipPose(ship, simClock.t)`, so they
follow the real track and stop moving when the simulation is paused, while the wave phase keeps breathing.

All positions are computed from `(entity, simClock.t)` by pure functions in `src/simulation/model.ts`. No mesh
integrates its own velocity. This guarantees:

1. **Pause correctness** — no drift while paused.
2. **Reset correctness** — the first frame after reset is identical to the first load.
3. **Reproducibility** — two runs with the same seed produce identical state at the same `t`, which is the
   precondition for the Race View (Phase 7).

## 3. Vessel model

Each ship carries a schedule expressed in simulated minutes:

```
approachStart → berthedAt → loadingStart → completionAt → departedAt
```

Derived status (`shipStatusAt`):

| Window | Status |
| --- | --- |
| `t < approachStart` | Scheduled |
| `holdAt ≤ t < resumeAt` (delayed vessels) | Delayed — held at anchorage |
| `approachStart ≤ t < berthedAt` | Approaching |
| `berthedAt ≤ t < berthedAt + 9` | Arrived (mooring) |
| `berthedAt + 9 ≤ t < loadingStart` | Berthed |
| `loadingStart ≤ t < completionAt` | Loading |
| `t ≥ completionAt` | Completed |

Position comes from a cubic Bézier approach curve from the sea buoy to the berth face, with heading derived from
the curve tangent. After `departedAt`, a mirrored outbound curve is used. Ships are not physically modelled
(turning circles, tugs, mooring lines are not simulated).

`MV Malacca Star` is deliberately delayed: it is held at the anchorage marker between `holdAt` and `resumeAt`, then
progresses to its berth. This is seeded state, not a disruption event.

## 4. Gantry model

Each ship-to-shore gantry has a cycle period (14–18 simulated minutes) and a phase offset. When the crane is
`Working`, the animation follows a fixed hoist cycle:

| Cycle fraction | Trolley | Hoist |
| --- | --- | --- |
| 0.00 – 0.10 | over vessel | lower onto deck stack |
| 0.10 – 0.20 | over vessel | lift loaded |
| 0.20 – 0.50 | travel to apron | raised, carrying |
| 0.50 – 0.60 | over apron | lower |
| 0.60 – 0.70 | over apron | release and lift |
| 0.70 – 0.80 | over apron | raised |
| 0.80 – 1.00 | travel back to vessel | raised |

Behaviour by state:

- `Working` — cycle runs, a container is visibly carried on the spreader.
- `Idle` — parked landside, hoist raised, no movement.
- `Maintenance` — same parked pose, amber structure tint and pulsing beacon.
- `Failed` — frozen mid-boom with the hoist hanging, red structure tint, pulsing beacon; no cycles are executed.

Crane status is derived each tick from its own flags and whether its berth has a vessel in a cargo operation.

## 5. Vehicle model

Twelve terminal tractors follow one shared closed road loop (quay road → east avenue → warehouse road → west
avenue → gate). Each loop segment has its own speed factor, so vehicles slow on the working apron and run faster on
the avenues. Per-truck offsets and speed factors are seeded, so spacing is stable and reproducible.

Derived status:

- `Maintenance` if the unit is flagged for service (parked at the workshop, removed from the pool).
- `Loading` when on the quay segment within 46 m of a berth centre and fuel > 15 %.
- `Assigned` on the warehouse road, `In Transit` on the avenues, `Available` elsewhere.

Jobs are labels attached to units in the scenario, not scheduled work packages. Loaded/empty visuals are derived
from the segment the tractor is on.

## 6. Containers, yard and rail

- 48 tracked containers have a lifecycle timeline (`loadAt → yardAt → dispatchAt → deliverAt`) derived from their
  vessel's schedule. `containerStatusAt` maps `t` to `Waiting → Allocated → Loading → In Transit → Yard →
  Rail/Road Dispatch → Delivered`; the first 48 instances in the yard mesh are coloured by live status.
- Yard stacks are generated deterministically (seed 4242) into instanced geometry; stack heights are seeded.
- Warehouse occupancy is derived each tick: `baseOccupancyTEU` (seeded) plus the TEU of tracked boxes that have
  been yarded, minus those dispatched out of the shed, clamped to capacity. `containerTEU` reads the ISO type
  (20 ft = 1 TEU, 40/45 ft = 2 TEU). Because the flow is recomputed from the baseline every tick it is idempotent,
  and the derived array is only replaced when a figure actually changes.
- The rail service runs a loop along the terminal track; wagon load state is seeded.

## 7. State derivation loop

```
stepSimulation(delta):
  if paused → return
  dt = min(delta, 0.15) × speed
  simClock.t += dt
  every 0.18 simulated minutes →
      store.advance(simClock.t)
      recordTick(store.getState(), elapsed)   // accrual + 1 sample / simulated minute
```

`advance(t)` recomputes vessel, berth, crane, vehicle and container statuses, appends an event whenever a status
transition occurs (cap: 90 events), and pushes the snapshot used by React panels. Mesh animation reads
`simClock.t` directly inside `useFrame`, so it costs no React renders.

## 8. Connected SimPy backend architecture

1. `portsync-backend/` runs the authoritative FastAPI + SimPy engine (`PortSimulationEngine`), SQLite WAL persistence, `AllocationService`, `RecoveryService`, `RaceComparisonService`, `AlertService`, `AnalyticsService`, `ReportExportService`, and WebSocket streamer (`/api/v1/ws/simulation?incremental=true&events=true`).
2. `src/api/contracts.ts`, `src/api/wsClient.ts`, and `src/store/useBackendStore.ts` mirror every backend schema and project updates cleanly into `usePortStore` without overwriting local Demo snapshots (`captureDemoBackup()`).
3. In Connected Mode, `src/simulation/loop.ts` derives `simClock.t` solely from bounded interpolation anchored to authoritative backend `simTime` and freezes motion when `mode !== 'running'` or `CONNECTION LOST`.

## 9. KPI and analytics derivation (Phase 3)

Every figure on the Command Center is computed in `src/simulation/kpis.ts` from the current snapshot and, where the
metric is cumulative, from accrued observation in `src/simulation/analytics.ts`. There are no hard-coded KPI values
and no historical back-fill: a fresh session starts every cumulative metric at zero.

### 9.1 Accrual

`recordTick(state, dt)` runs on each store advance (≈ 5 Hz) with the simulated minutes elapsed since the previous
tick.

| Field | Update rule |
| --- | --- |
| `craneObserved[id]` | `+= dt` for every gantry whose status is not `Failed` or `Maintenance` |
| `craneWorking[id]` | `+= dt` while that gantry's status is `Working` |
| `berthObserved[id]` | `+= dt` for all four berths |
| `berthOccupied[id]` | `+= dt` while the berth's status is `Occupied` |
| `moves` | `+= (working gantries) × dt × 0.9` |
| `elapsed` | `+= dt` |

Utilisation is therefore time-weighted observation, not a snapshot ratio:

```
crane utilisation  = Σ craneWorking / Σ craneObserved × 100
berth occupancy    = Σ berthOccupied / Σ berthObserved × 100
```

Failed and maintenance gantries are excluded from observed time, so a broken crane cannot inflate the metric by
sitting idle. The same gantries are still listed by the per-equipment chart for context, where they carry a
critical/warning tone.

### 9.2 Sampling

A sample is published to React when `simTime − lastSample ≥ 1` simulated minute, capped at 360 samples (six simulated
hours of history). Each sample carries all ten KPIs plus instantaneous vehicle utilisation and berth occupancy. Chart
inputs are memoised and only recomputed when a new sample, or a rare status transition, arrives — Recharts never
re-renders at simulation tick rate.

History is in memory only. A reload, or `resetSimulation()`, clears it; the charts then show their empty state
together with the text "Accumulating simulation history…" rather than a synthetic curve.

### 9.3 Metric definitions

| KPI | Definition |
| --- | --- |
| Active vessels | Ships with status `Approaching`, `Arrived`, `Berthed`, `Loading` or `Delayed` |
| Available berths | Berths with status `Available` (out of four) |
| Crane utilisation | Σ working gantry-minutes ÷ Σ observed gantry-minutes |
| Available vehicles | Tractors in `Available` state, not withdrawn for maintenance |
| Container throughput | `round(moves × 2)` TEU, moves accrued from engaged gantries |
| Average ship turnaround | Mean `(completionAt − berthedAt)` over vessels whose `completionAt ≤ t` |
| Average container wait | Mean queue time, `min(t, loadAt) − loadingStart` of the box's vessel, over boxes whose vessel has opened cargo operations |
| Warehouse occupancy | Σ live occupied TEU ÷ Σ capacity TEU across three sheds |
| Fleet availability | Share of the 12 tractors not flagged for maintenance |
| Operational health | `100 − 9·failed − 4·maintenance − 6·delayed − 3·workshop − 0.5·Σ max(0, fill − threshold)`, clamped 0–100 |

Trend deltas on the KPI cards compare the latest sample with the sample at or before `t − 30` simulated minutes
(early in a session that baseline is the first sample, and the card reports the actual span). The arrow colour follows
the metric's direction: for turnaround, container wait and warehouse fill a decrease is favourable; for the others an
increase is.

### 9.4 Panels derived from the same snapshot

- **Critical alerts:** failed gantry, gantry in maintenance, vessel held at anchorage, shed at or above its congestion
  threshold, and tractor fuel below 20 %. Severity is critical for a failed gantry or a shed ≥ 95 %, warning otherwise.
- **Active vessels:** every vessel not `Scheduled` or `Completed`, ordered delayed → approaching → arrived → berthed →
  loading, with berth and completion time from the seeded schedule.
- **Current assignments:** existing gantry → vessel and tractor → driver pairings in the state. This is a snapshot of
  scenario data, not an allocation decision; the explainable allocator is Phase 5.
- **Upcoming dispatches:** tracked containers whose seeded `dispatchAt` milestone is still ahead of `t`.

### 9.5 Assumptions and limits

- **0.9 modelled moves per engaged gantry-minute and 2 TEU per move are assumptions, not measurements.** They exist so
  throughput moves plausibly with gantry activity; they are not calibrated to any terminal.
- Warehouse occupancy moves only by the tracked container flow — a few TEU per shed over a session — so its KPI and
  meter change slowly by design. It is not a full inventory model.
- Container wait is a **queue** measure: it starts when the vessel opens cargo operations and ends when that box
  begins its own quay-to-yard transfer (0–26 simulated minutes in the seeded scenario). Time in the yard afterwards
  is not counted, so this is not total dwell time.
- Berth, crane and vehicle assignments are scenario-assigned; nothing on the page scores or optimises them.
- The operational health score is a prototype composite for demonstration and is labelled as such in its tooltip;
  it is not a validated port index.
- Alerts are read-only. Acknowledge/resolve/escalate belongs to the Alert Centre (Phase 10).

## 10. Operational workflow layer (Phase 4)

The `/operations` workspace adds no new simulation engine. It reads the same snapshot and, where an operator action is
offered, mutates the seeded entity state through the store. Derivation lives in `src/simulation/workflows.ts`.

### 10.1 Action semantics

Every workflow action follows one pattern:

1. Read the base entity (never the derived copy used for display).
2. Reject the action if its precondition fails (wrong status, ineligible berth, off-duty driver).
3. Write a new entity array with the changed field.
4. Re-run `deriveEntities(..., simTime)` and commit both the patch and the derived statuses in one `set`.
5. Log an event with the simulation time.

Because step 4 happens immediately, an action is visible while the clock is paused. `advance()` then continues to
derive from the mutated base record, so the change persists for the rest of the session and is only discarded by
`resetSimulation()` (which rebuilds the seeded scenario).

### 10.2 Vessel departure

Each ship carries `departedAt`. Seeded vessels depart 18 simulated minutes after `completionAt`; the operator can cast
off earlier or close cargo operations out. `shipStatusAt` is unaffected (a departed ship is still `Completed`), but
`shipPose` switches to the outbound Bézier once `t ≥ departedAt`. Berth *bookings* still end at cargo completion —
the Phase 3 rule that a berth is released when cargo closes — while the workflow pages show the cast-off separately
and keep the hull listed as "clearing" until it leaves. Reassignment planning uses the later cast-off time, so a
tight window cannot be booked over a hull that is still moored.

### 10.3 Berth eligibility (manual reassignment)

| Rule | Implementation |
| --- | --- |
| Berth must be operable | `Maintenance` / `Unavailable` berths are rejected |
| Quay length | Vessel LOA ≤ 92 % of nominal berth length (mooring margins are a simplification) |
| Water depth | Vessel maximum draft ≤ berth maximum draft |
| Window | The vessel's `[max(berthedAt, t), departure]` window must not overlap another vessel's, with a 20-minute clearance buffer |

Only vessels that have not opened cargo operations (`Scheduled`, `Approaching`, `Delayed`) may be moved. Rejections
carry the reason string that the UI displays.

### 10.4 Container journey

Five milestones: cargo opens on the vessel (`loadingStart`) → transfer starts (`loadAt`) → yarded into the shed
(`yardAt`) → dispatch window (`dispatchAt`) → delivered (`deliverAt`). A stage is `done` once the next milestone has
passed, `current` between its own milestone and the next, `upcoming` before it; the final stage is treated as done one
minute after it opens. Queue time is `min(t, loadAt) − loadingStart` (the same measure as the Phase 3 KPI). Time in
shed is `min(t, dispatchAt) − yardAt`.

### 10.5 Shed flow and staging

A tracked box is *inbound* before `yardAt`, *staged* between `yardAt` and `dispatchAt`, and *dispatched* after. Shed
fill remains `baseOccupancyTEU` + yarded − dispatched, so staging TEU is a subset of the fill movement, not a second
inventory. Dispatch windows list staged boxes by `dispatchAt`; the outbound mode is rail when the box's yard bay
starts with `R`.

### 10.6 Roster rules

- A gantry may be sent to maintenance or returned unless it has failed; failed gantries stay locked (Phase 6 repairs).
- A tractor may be withdrawn or returned; withdrawal clears its driver pairing and removes it from fleet availability.
- A driver may only take a seat while `On Duty`. Assigning a driver who already holds a seat releases the previous one,
  and the driver's task label follows the tractor's current job.

### 10.7 What this layer does not do

- No allocation, scoring or optimisation: actions are operator overrides and are labelled as such.
- No replanning: a berth move is refused rather than rescheduling another vessel, and no work package is reassigned.
- No repair or disruption injection; the failed gantry and maintenance window remain seeded state.

## 11. Honesty statement

All figures displayed — both in Connected Mode (FastAPI/SimPy) and Local Demo Mode — are simulated. The build makes no claim of global mathematical optimality, no claim about real-world port throughput, and no claim of live external port integrations. All Race View and 20-seed multi-seed evaluations compare policies inside the same seeded simulation and explicitly report horizon length, seed count, method assumptions, and warm-up `insufficientData` states.
