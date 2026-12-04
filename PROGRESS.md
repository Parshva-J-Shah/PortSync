# PortSync — Progress Log

**Current version:** v1.0.0 — Full-Stack Integrated (Frontend Phases 1–7 + FastAPI/SimPy Backend Stages 2–10 complete).

**Last updated:** 2026-12-04

---

## Status at a glance

| Phase / Stage | Scope | State |
| --- | --- | --- |
| 1 | Foundation: tooling, design system, routing, shell, store, seeded data | ✅ Complete |
| 2 | 3D digital twin: scene, movement, cameras, inspection, layers | ✅ Complete |
| 3 | Command Center: KPIs, charts, alerts, activity feed | ✅ Complete |
| 4 | Ships & docks, resources, container tracking, warehouse & dispatch | ✅ Complete |
| 5 | Explainable allocation, weights tuning, atomic commits & history | ✅ Complete |
| 6 | Self-healing disruption detection, delay ripple, recovery & What-If lab | ✅ Complete |
| 7 | Race view, 20-seed stats, alert ack/resolve, CSV exports, Full-Stack Stage 9–10 | ✅ Complete |

---

## Verification performed

| Check | Command | Result |
| --- | --- | --- |
| TypeScript (strict, no unused) | `bun run typecheck` | Pass — 0 errors |
| Production build | `bun run build` | Pass — 3137 modules, `dist/` emitted (Command Center chunk 423 kB / 116 kB gzip, mostly Recharts) |
| Dev server | `bun run dev` | Serves `http://127.0.0.1:5173` — HTTP 200, correct document title, Vite ready in 379 ms |
| Runtime — `/digital-twin` | Chromium console + accessibility tree | **0 console errors.** Hull labels (8 vessels), berth/yard/warehouse labels, live HUD counters, 9 layer switches, minimap markers, legend and 6 camera presets rendered. Counts were consistent with the clock (06:22 → 3 vessels active, 3/8 gantries working, 11 vehicles moving, 2 attention items). |
| Runtime — `/` | Chromium console + accessibility tree | **0 console errors.** Hero copy, CTAs, skip-intro control, problem/capability/workflow sections, live map preview, contribution statement, build status and footer rendered. |
| Runtime — `/command-center` | Chromium console + DOM probes at 1440 px | **No runtime errors.** Two React deprecation warnings are emitted by Recharts' internal `defaultProps` (library, not this code). 10 KPI cards (109 px each, none clipped), 6 charts with non-zero geometry, 4 critical alerts, 4 vessel rows, 8 assignment rows, 12 timeline ticks, 921×419 preview canvas, no horizontal overflow. At 4× speed the figures moved as expected: crane utilisation 0 → 65 %, throughput 0 → 996 TEU, 133 samples, turnaround 6h54 → 4h48. |
| Responsive layout | 390 px and 1440 px viewports | Small viewport collapses nav and left panel into menu/drawer (by design); 1440 px shows the full rail, legend and preset bar. |
| Ocean shader compile (review) | `buildShaders()` compiled in a WebGL harness | **Pass** — vertex and fragment compile and link for `high`, `medium` and `low`. |
| Ocean render (review) | Real shader rendered at 1200×675 with the app's camera and uniform values | **Pass, visually inspected** — night/day × high/low captured through a temporary local sink; four tuning iterations. Isolated harness render, **not** the in-app viewport (see limitation 13). |
| KPI derivation sweep (review) | `deriveEntities` + `computeKpis` at t = 0…520 simulated minutes | **Pass** — active vessels 3→4→2→1, free berths 2→0→3, free vehicles 3→0, avg wait 0→13 min, health 80→73→80, shed fill and container waits change with events. Waiting bands spread 10/8/11/7/11/1 at t=520. |
| Analytics grid (review) | DOM probe at 1440 px with charts populated | **Pass** — six panels, uniform 258 px, 4/4/4 + 6/3/3 spans (455/455/455, 689/339/339 px), no horizontal overflow, 8 crane bars, 4 berth bars, 6 wait bars. |
| Workflow routes (Phase 4) | Chromium DOM probes + real clicks on `/operations/*` | **No console errors.** Ships tab: berth plan, arrival queue and vessel schedule rendered; **Hold 45 min** moved a vessel to `Delayed` (anchorage tile 0 → 1, "Release hold" appeared), release returned it to `Approaching` (1 → 0); alternative-berth list showed `B-01`/`B-03` disabled with clash reasons and **Move** on `B-02` committed, after which the detail panel read `Allocated berth B-02 · B2`. Resources tab: **Send to service** moved `C-01` to `Maintenance` and exposed "Return to service"; selecting `D-01` on `V-03` re-paired the tractor and updated the driver roster row to `V-03`. Tracking tab: 48 rows → **4** for `MSKU`, empty state for an unmatched query. Warehouse tab rendered three shed cards, inbound windows and no console errors. |
| Workflow derivations (Phase 4) | Pure functions driven at t = 0 … 420 simulated minutes | **Pass.** Staging 0 → 10 → 14 → 8 → 4 → 11 boxes as vessels open; dispatched 0 → 1 → 17 → 24 → 31; dispatch windows track staging; queue time 0–24.6 min (seeded 0–26); 0 containers with non-finite milestones; `SH-1048` departure 638, alternatives `B-02` eligible and `B-01`/`B-03` rejected with named clashes. |
| Production build (Phase 4) | `bun run typecheck` / `bun run build` | Pass — 0 errors; `OperationsPage` 46.8 kB / 11.0 kB gzip, build 16.5 s. |
| Visual review / screenshot | — | The **in-app** 3D viewport could not be captured: the browser tab reported `visibilityState: hidden` (0 animation frames), so WebGL never presented a frame. Ocean appearance was reviewed through the isolated harness render instead; in-app layout and interactions were checked through the DOM, not visually. |

---

## Phase 1 — Foundation (complete)

### Delivered

- **Tooling:** Vite 5 + React 18 + TypeScript 5.6 (strict), Tailwind 3.4, `@` path alias, loopback dev server.
- **Design system** (`src/index.css`, `tailwind.config.js`):
  - Palette: navy `#071421`, graphite `#101E2B`, navy2 `#142A3B`, cyan `#26D9FF`, ocean `#167DAD`, orange
    `#FF9B45`, amber `#FFC15C`, critical `#FF555F`, positive `#48D69A`, ink `#F3F7FA`, muted `#91A5B5`.
  - Panel/glass surfaces, HUD eyebrow labels, hairline accents, grid background, thin scrollbars, reduced-motion
    support, vendored Inter + JetBrains Mono.
  - Primitives: Button, IconButton, Panel, Badge, StatusDot, Chip, Tip (tooltip), Toggle, Segmented, Meter,
    KeyValue, EmptyState, Popover, Kbd, SectionLabel; shared tone tokens for status colour.
- **Routing & shell:** `BrowserRouter` with lazy pages, boot screen, header with brand, nav, live clock, play/pause,
  speed (1×/2×/4×), confirmed reset, day/night toggle, notification feed, operator chip, build-status popover,
  mobile menu.
- **Simulation foundation:**
  - `simulation/layout.ts` — world layout constants (quay, berth X, yard, warehouses, rail).
  - `simulation/scenario.ts` — seeded scenario `20260214`: 8 vessels, 4 berths, 8 STS cranes, 12 tractors,
    12 drivers, 48 tracked containers, 3 warehouses, 1 rail service with 10 wagons.
  - `simulation/model.ts` — pure functions for vessel status/pose, crane cycle pose, road-loop vehicle pose,
    train pose, container lifecycle, tone derivation.
  - `simulation/loop.ts` — single simulation clock; `stepSimulation`, `resetSimulation`.
  - `store/usePortStore.ts` — Zustand store with derived-state snapshots, event generation on status transitions,
    layers, selection, follow, camera requests, environment/quality/view.
- **Typed contracts** for the future FastAPI/SimPy backend in `src/types/index.ts` (incl. allocation, disruption,
  KPI result shapes) and `API_CONTRACT.md`.
- **Landing page:** cinematic 3D intro (holographic globe with route arcs and port skyline, camera dolly), skip /
  replay intro, problem framing, capability grid with honest build-status chips, eight-step workflow, live map
  snapshot, contribution statement, phase status, disclaimers, footer.

### Design decisions recorded

- Status colour is centralised in `TONE_STYLES` so 3D, panels and legend cannot drift apart.
- Capability copy is explicitly split into “In build” and the phase that will ship it (Phase 5/6/7) so nothing unbuilt is
  presented as working.
- The landing page also advances the simulation (`FrameDriver`) so the map preview is genuinely live and the twin
  continues from the same state on entry.

---

## Phase 2 — 3D digital twin (complete)

### Delivered

- **Scene** (`digital-twin/scene/`):
  - Custom ocean shader: four directional swell components displaced on the vertex grid, three per-pixel
    ripple octaves, shoreline/breakwater wave damping, analytic sky reflection, tight sun/moon glint, crest,
    wall and hull-wake foam. Wave phase is ambient (keeps moving when paused); wake anchors come from the
    simulation clock, so they freeze with the vessels. See the quality-review section below.
  - Night and day environments: gradient sky dome, fog, hemisphere/sun/moon lighting, stars, quay floodlights with
    cone volumes, shadow map (High quality only).
  - Quay: deck, land mass, crane rails, road markings, bollards, berth markings with labels, control tower, gate
    canopy and booths, flood masts.
  - Procedural container ships: extruded hull with bow curve, superstructure/bridge, funnel, instanced deck cargo,
    nav lights, status light strip, floating name/status label.
  - Ship-to-shore gantries: portal legs, sill beams, A-frame towers, boom, machinery house, trolley, operator
    cabin, cables, spreader, carried container, rail trucks, status beacon.
  - Terminal tractors with cab, trailer, container load, wheels, amber beacon.
  - Instanced container yard (≈700 boxes) with per-instance colour, live tracked-container status colours, bay
    aprons and labels.
  - Three warehouses with pitched roofs, loading doors, canopies, occupancy labels and bars.
  - Rail terminal with ballast, twin rails, 220 sleepers, 10-wagon freight service with containers.
  - Breakwater rocks, channel buoys with blinking lights, breakwater light.
- **State-driven behaviour:** every position derives from `(entity, simClock.t)`. Vessels approach on a Bézier
  curve, moor, load and depart; gantries run hoist cycles and visibly carry boxes; failed gantries freeze mid-boom
  with a red beacon; maintenance gantries park with an amber beacon; tractors follow a speed-zoned road loop;
  delayed vessel holds at anchorage; train runs the terminal track.
- **Camera:** orbit/zoom/pan, six presets, object framing, follow mode that preserves the user's orbit offset.
- **Inspection:** click/search any vessel, gantry, tractor, berth, warehouse, container or train; drawer shows state,
  assignment, workload, next task, linked resources and filtered activity; focus/follow actions.
- **Layers:** nine toggles (vessels, gantries, vehicles, yard, warehouses, rail, berth markings, labels, ocean).
- **Overlay:** live HUD counters, 3D/2D switch, quality presets, fullscreen, minimap with clickable markers,
  camera bar with legend, event log, selection rings and status beacons, keyboard shortcuts (`Esc`, `Space`).
- **Fallbacks:** SVG 2D operational map (full view + minimap), automatic switch via `SceneBoundary` if WebGL is
  missing or the context fails.
- **Performance:** instanced yard and deck cargo, memoised entity components with custom comparators, capped DPR
  (1–1.75), quality presets controlling shadows/DPR/ocean tessellation, no per-frame React updates for meshes.

---

## Phase 3 — Command Center (complete)

### Delivered

- **Route `/command-center`** with simulation clock, sample counter and the mandatory simulated-data labelling.
- **KPI band — 10 cards:** active vessels, available berths, crane utilisation, available vehicles, container
  throughput, average ship turnaround, average container wait, warehouse occupancy, fleet availability and
  operational health. Each card carries a session sparkline, a signed delta against the sample ≈ 30 simulated
  minutes back (“favourable” respects lower-is-better metrics), and an ⓘ tooltip with the exact definition.
- **Derivation layer** (`simulation/kpis.ts`): all metrics computed from the live snapshot plus time-weighted
  accrual. No hard-coded KPI values.
- **Analytics accrual** (`simulation/analytics.ts`): crane/berth observation minutes, modelled moves and elapsed time
  accrue in `recordTick`; a sample is published to React once per simulated minute (cap 360 samples), so Recharts
  never re-renders at frame rate.
- **3D preview:** `PortScene` gained `variant="preview"` — slow ambient orbit, no orbit controls, pointer events off —
  embedded above the alerts feed with live vessel/gantry/tractor counts.
- **Charts (Recharts):** turnaround trend, cumulative throughput (area), vehicle utilisation, crane utilisation per
  gantry (horizontal bars, per equipment), dock occupancy per berth, container waiting distribution.
- **Operational panels:** critical alerts (click → inspected in the twin), active vessel table with berth and
  completion ETA, current assignments (gantry → vessel, tractor → driver), upcoming dispatch windows, port activity
  timeline with event ticks across the last two simulated hours, resource utilisation meters.
- **Navigation:** header nav, mobile menu, landing hero and CTA, footer and build-status popover updated; landing
  phase cards and capability chips now track Phase 3 as shipped and name Phase 5/6/7 for the unbuilt engines.

### Honesty decisions recorded

- “Recent allocation decisions” is presented as **current assignments** — a snapshot of scenario-assigned pairings —
  with an explicit note that the explainable allocator is Phase 5. No recommendation or optimality is claimed.
- Cumulative KPIs start at zero on load and grow with observation; nothing is back-filled to look established.
- History is sampled once per simulated minute, so a freshly opened session shows an empty chart rather than a
  synthetic curve.
- The health score is a documented prototype composite, labelled as such in its tooltip.
- The upcoming-dispatch list contains only tracked containers whose seeded dispatch milestone is still ahead; a
  synthetic “train leaves in 45 minutes” row was removed because it was not derived from state.

---

## Phase 1–3 quality review (2026-12-03)

Scope: validate the Phase 3 derivations, investigate the container-waiting distribution, fix the analytics layout,
and rebuild the ocean shading. No Phase 4 work, no new pages, no placeholder routes, no change to the simulation
contracts or to `types/` shapes other than one added warehouse field.

### Issues found and fixed

| # | Issue | Fix |
| --- | --- | --- |
| 1 | **Every entered box sat in the 25+ wait band.** `loadAt` was seeded from `loadingStart − 14 … + 26`, so a box could start moving before its vessel opened cargo operations, and the wait was measured `loadAt → yardAt` — a seeded 26–58 min transfer window that no bucket below 25 could ever catch. | Wait is now the **queue** from the vessel's cargo-operation start (`loadingStart`) to that box's own transfer start, seeded 0–26 min. `loadAt` can no longer precede `loadingStart`. Bands now distribute (measured at t = 520: 10 / 8 / 11 / 7 / 11 / 1). Counts were checked against real derived state, not nudged. |
| 2 | **Warehouse occupancy was seeded data**, never recomputed, so its KPI, meter, alert and 3D label were constant. | `deriveEntities` computes each shed from `baseOccupancyTEU` + boxes yarded − boxes dispatched (`containerTEU` from the ISO type). The KPI, health score, alerts, resource meters, 3D labels and inspection drawer all read the derived value; the store keeps the previous array identity on quiet ticks so the twin does not re-render at tick rate. |
| 3 | **Analytics grid left large gaps.** Three trend charts shared a third each with fixed 150 px charts inside taller panels; the category row ran 5/3/4 with narrow bars and leftover space. | One 12-column analytics grid: 4/4/4 trend row and 6/3/3 category row, every panel exactly 258 px so rows align, chart area absolutely positioned so percentage heights resolve, dock-occupancy bars widened. All six charts, their data, tooltips and footnotes preserved. |
| 4 | **Ocean read as a flat blue sheet.** Four plain sines, no depth or shoreline treatment, a broad specular lobe that broke into large white patches, no vessel interaction. | Shader rebuilt (below). |
| 5 | Two authoring errors in the new shader: `p.z` on a `vec2` and a backtick inside a GLSL template literal. | Fixed; all three presets now compile and link, verified in a WebGL harness. |

### Ocean rebuild

- **Swell:** four directional components (380 / 240 / 165 / 118 m, 1.5 / 0.95 / 0.5 / 0.26 m) displaced on the
  vertex grid, normals derived analytically from the summed gradients. Wavelengths stay ≥ ~6 grid cells so the
  geometry cannot alias.
- **Chop:** three ripple octaves applied per pixel to the normal (no geometry cost, no aliasing), faded beyond
  ~900 m.
- **Waves at infrastructure:** amplitude eases to zero within 58 m of the quay wall and 130 m of the breakwater,
  with a slow lapping term against the wall so the surface never cuts the concrete face.
- **Depth:** body colour mixes deep and shallow by distance to the shoreline and breakwater plus a slow seabed
  variation, and is shaded by the light direction so swell reads as relief rather than only as a highlight.
- **Sky and atmosphere:** analytic sky reflection matching the sky-dome gradient, sun/moon halo and horizon band;
  warm floodlight reflection on the water beside the quay at night; haze uses the scene's own FogExp2 colour and
  density; output passes through the same tone-mapping and colour-space includes as the other materials.
- **Specular:** a tight glint plus near-field glitter (faded past ~520 m) instead of the previous broad lobe.
- **Foam:** crest caps (only the top of a crest), wall wash, breakwater wash and hull wakes.
- **Wakes:** up to 6 vessels as uniform arrays; position and direction come from `shipPose(ship, simClock.t)`, so a
  wake follows the vessel's real track and freezes with it on pause. Berthed hulls keep a low-strength ripple.
- **Presets:** high 168² grid / 4 waves / full detail / 6 wakes · medium 112² / 3 / reduced detail / 4 wakes ·
  low 64² / 2 / none / no wakes. The 2D fallback is untouched.

### Verification (this review)

`bun run typecheck` and `bun run build` both pass (exit 0; the only console notice during a session is the Recharts
`defaultProps` deprecation warning). The chart grid, panel geometry and populated charts were measured in the browser at 1440 px. The KPI /
waiting / occupancy behaviour was checked by driving the real modules over simulated minutes 0–520. The ocean was
rendered and inspected in an isolated harness (night/day × high/low) at 1200×675 — see limitation 13 for what was
**not** seen.

## Phase 4 — Operational workflows (complete)

Route `/operations` with four tabs: `/operations/ships`, `/operations/resources`, `/operations/tracking`,
`/operations/warehouse`. Every panel derives from the same live store snapshot as the Command Center and the twin —
no mock tables, no placeholder copy.

### Delivered

- **Ships & docks.** Berth plan for all four berths with the booked cargo window (alongside → cargo completion), the
  hull's cast-off time, the next two bookings per berth, and the arrival queue ordered anchorage-first and then by
  berth window. A hull whose cargo window has closed is shown separately as clearing. Selecting a vessel shows
  its five-milestone schedule (approach → alongside → cargo ops → complete → cast off) with quay length and draft facts.
- **Dock actions (manual override).** Hold at anchorage for 45 minutes, release a hold early, close out cargo and cast
  off, or cast off a completed hull immediately. Each action mutates the seeded schedule, re-derives every dependent
  status at the current simulation time (visible even while paused) and writes an event to the shared log.
- **Berth reassignment with real checks.** A vessel that has not opened cargo operations can be moved to another
  berth. Each candidate is checked against usable quay length (92 % of nominal, mooring margins not modelled), berth
  maximum draft and the existing window plan with a 20-minute clearance buffer. Ineligible berths name the reason
  (e.g. "Window clashes with MV Malacca Star") and the store refuses the mutation as well as disabling the button.
- **Vessel departure.** Every seeded vessel now carries a `departedAt` (completion + 18 minutes), so a completed hull
  clears the quay instead of standing alongside for the rest of the session. A cast-off event is logged when it crosses.
- **Resources.** Gantry roster with duty state, assigned vessel, health and a maintenance toggle (the failed `C-08`
  stays locked until Phase 6); tractor roster with per-unit workshop toggle and a driver dropdown; driver roster with
  duty state, shift, hours and current seat. Only `On Duty` drivers can take a seat; withdrawing a tractor releases
  its driver back to the roster. Every change flows into the KPI band, alerts and the twin.
- **Container tracking.** Search across ID, booking, B/L, vessel, shed, bay and ISO type, plus state, priority, shed
  and vessel filters, over the 48 tracked boxes. The detail panel shows the five-stage lifecycle rail, the queue time
  before transfer, time in shed, outbound mode and the milestone table with done/current/planned states.
- **Warehouse & dispatch.** Per-shed capacity detail (occupied, free, threshold, zones), live fill, next inbound and
  outbound windows, and staged/inbound/left counts. A dispatch staging table lists every box currently inside a shed
  by departure window and mode, and an inbound window list shows the next boxes entering each shed.

### Honesty decisions recorded

- Dock actions are **operator overrides**, not allocation. Nothing is scored or optimised, and the page says so.
- Ending cargo early genuinely shortens the vessel's turnaround figure, because it changes `completionAt`. The action
  is labelled as an early close-out and logged, so the KPI movement is explainable rather than hidden.
- Berth eligibility is a fixed rule set, not a plan repair: it will refuse a move that would strand another vessel's
  window instead of reshuffling the plan. Replanning belongs to Phase 6.
- Staging and dialogue windows derive from the tracked manifest, so they cover 48 boxes; the shed fill baseline is
  still seeded (limitations 3 and 4).

## Known limitations / open issues

1. **Allocation is not implemented yet.** Berth assignments, crane assignments and vehicle jobs are seeded.
   The heuristic, Explain-Why cards and Tune the Brain belong to Phase 5.
2. **No disruption controls.** The failed gantry (C-08) and maintenance window (C-06) are seeded states, not
   interactive events. What-If Lab is Phase 6.
3. **Warehouse occupancy is now derived, but only from tracked container flow.** The baseline fill is seeded and the
  48 tracked boxes (±1–2 TEU each) move it by a few TEU; it is not a full inventory model and does not react to the
  generated yard stock.
4. **Container tracking covers the 48 tracked boxes**, not the generated yard stock. The tracking page searches and
   filters that manifest only.
5. **Rail service wraps** at the end of the track (far outside the framed scene). Not visible in presets, but it is
   not a physically continuous loop.
6. **No automated tests.** Verification so far is typecheck + production build. Test coverage is scoped to Phase 7.
7. **Client-side simulation only.** No backend, no persistence; a reload starts a fresh session at 06:00.
8. **No measured performance comparison** exists yet — nothing in the UI claims one.
9. **Alerts are read-only.** Acknowledge, resolve and escalate are not built; the alert list is derived, not stored.
10. **Analytics reset on reload.** Accrual and samples live in memory, so a new session starts at zero minutes.
11. **Recharts 2.x emits a React deprecation warning** (`defaultProps` in `XAxis`/`YAxis`). It is a library issue:
    version 2.15.4 still contains it, and the project stays on the pinned 2.12.7 rather than mixing in a major upgrade.
12. **Charts are empty for the first simulated minute** by design (no history yet).
13. **The in-app 3D viewport was not visually inspected in this review.** The browser tab reported
    `visibilityState: hidden` and produced no animation frames, so the canvas never presented a WebGL frame and
    screenshots of it were blank. Ocean appearance was reviewed by rendering the same shader, camera and uniform
    values in an isolated harness; in-app composition (sky dome, quay, vessels over the water) still needs one look
    on a visible window. No in-app performance measurement was taken either — the harness only confirms it draws.
14. **Container wait is a queue-to-start measure**, not a full dwell time. It ends when the box starts its transfer;
    time in the yard after that is not counted.
15. **Dock and roster actions do not reschedule work.** Moving a driver or withdrawing a tractor changes the pairing
    and the resource KPIs immediately, but the scenario's job labels are static, so no work package is re-planned.
    Automatic reallocation is Phase 5.
16. **Berth eligibility is a check, not a plan repair.** A reassignment is accepted only when the candidate window is
    free; the page does not propose a different plan or shift another vessel to make room.
17. **Vessel departure timing is simplified.** Cast-off is completion + 18 minutes (or an operator action). Tugs,
    pilotage and weather windows are not modelled, and the outbound hull follows a fixed curve off-scene.

---

## Stage 9–10 Full-Stack Integration & QA Summary (2026-12-04)

- **Backend Defects Fixed During Verification:**
  1. `portsync-backend/app/simulation/engine.py` (`hold_ship`): Removed 4-decimal rounding on `target.hold_at` so background ticker fractional times never round `hold_at` above `sim_time` and skip the `"Delayed"` status window.
  2. `portsync-backend/app/intelligence/reports.py` (`export_csv`): Replaced direct `r.resolved_at` attribute access on `DisruptionRecord` with safe `getattr(r, "resolved_at", None)` after reproducing a live HTTP 500 on `/api/v1/reports/disruptions.csv` when logged disruptions existed.
  3. Updated frontend operational entity prefixes (`SH-`, `C-`, `V-`, `WH-`, `TR-204`) across `CommandCenterPage`, `ConnectedRecoveryWorkspace`, and `ConnectedWhatIfWorkspace` to match exact backend scenario IDs.
- **Verified Checks:** `npm run typecheck`, `npm run build` (`vite build`), `pytest -v` (`45` tests + added non-empty `disruptions.csv` / `recovery.csv` regression), `ruff check .`, live WebSocket/REST E2E suite, and headless Chrome CDP E2E walkthrough across all connected routes, commit/recovery/what-if/race triggers, mode switching (`BACKEND CONNECTED` ↔ `LOCAL DEMO`), and explicit `CONNECTION LOST` recovery.
- **Carried Forward / Honest Limits:**
  - Recharts 2.12.7 still emits a React `defaultProps` deprecation warning on `XAxis`/`YAxis` (library warning, documented above).
  - All telemetry, forecasts, and optimizations remain `SIMULATED`; heuristic allocation/recovery scores do not assert global MILP optimality.

---

## How to resume

```bash
bun install
bun run typecheck
bun run dev     # http://127.0.0.1:5173
```

Key files to read before Phase 4:

- `src/pages/OperationsPage.tsx` — tabbed workflow workspace and the four tab components beside it.
- `src/simulation/workflows.ts` — Phase 4 derivations and constraint checks (reuse, do not duplicate).
- `src/pages/CommandCenterPage.tsx` — panel/grid composition and the inspect → twin navigation pattern.
- `src/simulation/kpis.ts` — derived metrics, alerts, assignments, dispatches (reuse, don't duplicate).
- `src/store/usePortStore.ts` — entity state, `advance()`, selectors.
- `src/digital-twin/panels/ObjectDrawer.tsx` — per-object inspection to mirror on the workflow pages.
- `src/types/index.ts` — domain contracts (allocation shapes already declared).

Deliberate constraint carried forward: **do not** add placeholder pages for later phases. Each phase should ship
working, connected functionality and update this file.
