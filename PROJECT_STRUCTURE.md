# PortSync — Project Structure

```
PortSync/
├─ index.html                 Vite entry document
├─ package.json               Dependencies and scripts (dev / typecheck / build)
├─ vite.config.ts             React plugin, `@` alias → /src, loopback dev host
├─ tailwind.config.js         Design tokens: navy/graphite/cyan/amber/critical/positive
├─ postcss.config.js
├─ tsconfig.json              Strict TS, no unused locals, bundler resolution
├─ public/fonts/              Vendored Inter + JetBrains Mono (variable, latin)
│
└─ src/
   ├─ main.tsx                React root
   ├─ App.tsx                 Router + lazy page loading + boot screen
   ├─ index.css               Design system: panels, HUD labels, scrollbars, fonts
   │
   ├─ types/
   │  └─ index.ts             Domain contracts shared with a future backend:
   │                          Ship, Berth, Crane, Truck, Driver, Container,
   │                          Warehouse, Train, PortEvent, Selection,
   │                          AllocationRecommendation, DisruptionEvent, KpiResult
   │
   ├─ simulation/
   │  ├─ rng.ts               mulberry32 deterministic PRNG helpers
   │  ├─ layout.ts            World layout constants (quay, yard, rail, berth X, warehouses)
   │  ├─ scenario.ts          Seeded scenario: 8 ships, 4 berths, 8 cranes, 12 trucks,
   │  │                        12 drivers, 48 tracked containers, 3 warehouses, 1 rail service
   │  ├─ model.ts             Pure operational model:
   │  │                        shipStatusAt / shipPose (approach → berth → departure)
   │  │                        cranePose (trolley, hoist, carry)
   │  │                        ROAD_LOOP / truckPose / truckStatusAt
   │  │                        trainPose, containerStatusAt, tone helpers
   │  ├─ kpis.ts              KPI derivation (10 metrics), KPI_DEFS tooltips, trend windows,
   │  │                        crane/berth utilisation series, waiting histogram,
   │  │                        alerts, current assignments, dispatches, resource meters
   │  ├─ analytics.ts         Time-weighted accrual + rolling samples (1 per simulated
   │  │                        minute, cap 360) published through useAnalyticsStore
   │  ├─ workflows.ts         Phase 4 derivations and constraint checks: vessel and
   │  │                        container journeys, arrival queue, berth windows and
   │  │                        eligibility (length, draft, clash), container filters,
   │  │                        shed flow/staging, gantry/tractor/driver rosters
   │  └─ loop.ts              simClock + stepSimulation + resetSimulation (+ recordTick)
   │
   ├─ store/
   │  └─ usePortStore.ts      Zustand store: entities, layers, selection, follow,
   │                          camera requests, events, play/pause/speed/env/quality
   │
   ├─ components/
   │  ├─ Brand.tsx            SVG mark + wordmark
   │  ├─ SimControls.tsx      Play/pause, speed, reset (confirmed), env toggle, clock
   │  ├─ ui/Primitives.tsx    Button, IconButton, Panel, Badge, Tone tokens, Toggle,
   │  │                       Segmented, Meter, KeyValue, Popover, Tip, EmptyState
   │  ├─ charts/ChartKit.tsx  Memoised Recharts wrappers (trend line/area, category bars,
   │  │                       horizontal bars), Sparkline, chart panel frame, tooltip
   │  ├─ command-center/
   │  │  ├─ KpiCard.tsx       KPI card: value, unit, sparkline, delta, definition tooltip
   │  │  └─ Panels.tsx        Alerts, active vessels, assignments, dispatches, resource
   │  │                       meters, activity timeline
   │  ├─ operations/
   │  │  ├─ Shared.tsx         Milestone rail, count tile, filter select, mini label
   │  │  ├─ ShipsDocks.tsx     Berth plan, arrival queue, vessel schedule, dock actions
   │  │  ├─ Resources.tsx      Gantry / tractor / driver rosters with live reassignment
   │  │  ├─ Tracking.tsx       Tracked manifest search, filters and lifecycle detail
   │  │  └─ WarehouseDispatch.tsx  Shed capacity, staging, inbound and outbound windows
   │  └─ landing/IntroScene.tsx  Cinematic three.js intro: holographic globe,
   │                             route arcs, breakwater skyline, camera dolly
   │
   ├─ digital-twin/
   │  ├─ palette.ts           Shared 3D palette, night/day environment colours
   │  ├─ anchors.ts           World anchor + selection ring geometry per entity kind
   │  ├─ SceneBoundary.tsx    Error boundary + WebGL capability probe → 2D fallback
   │  ├─ PortMap.tsx          SVG top-down map (minimap + full 2D fallback, live positions)
   │  ├─ Twin2DView.tsx       Full-page 2D operational view
   │  ├─ scene/
   │  │  ├─ PortScene.tsx     Canvas assembly + simulation driver (`variant` = full | preview)
   │  │  ├─ Environment.tsx   Sky dome, fog, sun/ambient/hemisphere, stars, quay lights
   │  │  ├─ Ocean.tsx         Water shader: vertex swell + per-pixel chop, depth/shore tint, sky
   │  │  │                    reflection, glint, foam, sim-clock-driven hull wakes
   │  │  ├─ Quay.tsx          Deck, land mass, rails, markings, bollards, gate,
   │  │  │                    control tower, flood masts, berth markers
   │  │  ├─ Ship.tsx          Extruded hull, superstructure, instanced deck cargo,
   │  │  │                    nav lights, status strip, label
   │  │  ├─ GantryCrane.tsx   Portal, boom, trolley, cables, spreader, carried box
   │  │  ├─ TruckFleet.tsx    Tractors with trailer, container load, beacons
   │  │  ├─ ContainerYard.tsx Instanced yard stacks, live tracked-container colours
   │  │  ├─ Warehouses.tsx    Sheds, docks, occupancy labels
   │  │  ├─ RailNetwork.tsx   Ballast, rails, sleepers, freight train
   │  │  ├─ NavigationLights.tsx  Breakwater, buoys, channel lights
   │  │  ├─ CameraRig.tsx     OrbitControls, presets, object focus/follow
   │  │  ├─ SelectionOverlay.tsx  Selection rings + floating label
   │  │  └─ StatusBeacons.tsx  Failed / maintenance / delayed event markers
   │  └─ panels/
   │     ├─ TwinHud.tsx       Live counters, view/quality switches, fullscreen
   │     ├─ LayersPanel.tsx   Search, layer toggles, minimap, view reset
   │     ├─ ObjectDrawer.tsx  Per-object inspection with linked resources + activity
   │     └─ TwinBottomBar.tsx Legend, camera presets, follow chip, event log
   │
   ├─ layouts/
   │  └─ AppShell.tsx         Header, nav, simulation controls, event bell, profile,
   │                          build-status popover, mobile menu
   │
   ├─ pages/
   │  ├─ LandingPage.tsx      Cinematic hero, problem, capabilities, workflow,
   │  │                       live map preview, contribution, build status, footer
   │  ├─ CommandCenterPage.tsx  KPI band, 3D preview, six charts, alerts, vessels,
   │  │                        assignments, dispatches, activity, resource meters
   │  ├─ OperationsPage.tsx   Tabbed workflow workspace (ships / resources /
   │  │                        tracking / warehouse) with live operator actions
   │  └─ DigitalTwinPage.tsx  Full-screen twin with HUD, panels, keyboard shortcuts
   │
   └─ utils/
      ├─ math.ts              clamp/lerp/easing/smoothstep/track/cn
      └─ format.ts            Simulated clock, durations, numbers, percentages
```

## Data flow

```
scenario.ts (seeded entities)
        ↓
usePortStore (entities + UI state)
        ↓  advance(t) at ~5 Hz  ────────►  React panels (statuses, counts, events)
        ↓
simulation/loop.ts  simClock.t  ────────►  useFrame in every 3D object (zero re-renders)
        ↓
model.ts pure poses  ──────────────────►  meshes, camera rig, minimap
```

There is exactly one clock. Nothing in the scene keeps its own time, so pause/reset/speed affect ships, cranes,
trucks, trains and the map together.

Analytics branch off the same advance:

```
advance(t)  ──►  recordTick(state, dt)  ──►  accrual (crane/berth minutes, moves, elapsed)
                                        └──►  sample once per simulated minute  ──►  useAnalyticsStore
                                                                                      ↓
                                              kpis.ts (computeKpis, utilisation series, histograms)
                                                                                      ↓
                                              KPI cards + Recharts (memoised inputs)
```

Accrual is module-level and rides the shared clock, so it accumulates on every route that mounts a scene driver
(landing, digital twin, command centre). The Command Center therefore shows history accumulated since the session
started, not since the page opened. `resetSimulation()` clears accrual with the rest of the state; a browser reload
also starts from zero.

## Extending

- **New object type:** add an interface in `types/`, seed data in `scenario.ts`, a pose/status function in
  `model.ts`, a mesh component in `scene/`, then wire it into `PortScene` and the search/inspector.
- **New page:** add a route under `AppShell` in `App.tsx` and a nav item; keep the page lazy-loaded. Deep-linkable
  workspace tabs use `/operations/:tab` and read the parameter in `OperationsPage`.
- **New operator action:** add the derivation/rule to `simulation/workflows.ts`, expose a store action that mutates
  the base entity and calls `applyPatch` (which re-derives every dependency on the spot), then surface it in the tab.
- **Backend:** replace `simulation/` with an adapter that polls or streams the FastAPI service and writes the same
  store shape. The UI does not import scenario data directly except for static geometry constants.
