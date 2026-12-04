import { create } from 'zustand'
import type {
  Berth,
  BerthStatus,
  CameraPreset,
  Container,
  Crane,
  CraneStatus,
  Driver,
  DriverStatus,
  EntityKind,
  EnvironmentMode,
  LayerKey,
  PortEvent,
  QualityPreset,
  Selection,
  Ship,
  SimMode,
  Train,
  Truck,
  ViewMode,
  Warehouse,
} from '@/types'
import { buildScenario } from '@/simulation/scenario'
import {
  containerStatusAt,
  containerTEU,
  craneTone,
  shipStatusAt,
  truckStatusAt,
} from '@/simulation/model'
import { berthOptions, canEndCargo, canReassignBerth, driverBlockReason } from '@/simulation/workflows'
import { clamp } from '@/utils/math'
import { formatSimClock } from '@/utils/format'

let eventSeq = 0
const nextEventId = () => `ev-${++eventSeq}`

const ACTIVE_BERTH_STATUSES = ['Arrived', 'Berthed', 'Loading'] as const

export const DEFAULT_LAYERS: Record<LayerKey, boolean> = {
  ships: true,
  berths: true,
  cranes: true,
  trucks: true,
  containers: true,
  warehouses: true,
  rail: true,
  labels: true,
  water: true,
}

export type CameraRequest =
  | { mode: 'preset'; preset: CameraPreset; nonce: number }
  | { mode: 'object'; selection: Selection; nonce: number }

interface DerivedInput {
  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  containers: Container[]
  warehouses: Warehouse[]
}

/** Pure derivation of every status field from simulation time. */
export function deriveEntities(input: DerivedInput, t: number) {
  const ships = input.ships.map((ship) => ({
    ...ship,
    status: shipStatusAt(ship, t),
  }))

  const berths = input.berths.map((berth) => {
    const vessel = ships.find(
      (s) =>
        s.berthId === berth.id &&
        (ACTIVE_BERTH_STATUSES as readonly string[]).includes(s.status),
    )
    const locked = berth.status === 'Maintenance' || berth.status === 'Unavailable'
    return {
      ...berth,
      vesselId: vessel?.id ?? null,
      status: locked ? berth.status : vessel ? ('Occupied' as const) : ('Available' as const),
    }
  })

  const cranes = input.cranes.map((crane) => {
    const candidates = ships
      .filter(
        (s) =>
          s.berthId === crane.berthId &&
          (s.status === 'Loading' || s.status === 'Arrived' || s.status === 'Berthed'),
      )
      .sort((a, b) => b.berthedAt - a.berthedAt)
    const ship = candidates[0] ?? null
    let status: CraneStatus = 'Idle'
    if (crane.failed) status = 'Failed'
    else if (crane.maintenance) status = 'Maintenance'
    else if (ship && ship.status === 'Loading') status = 'Working'
    return {
      ...crane,
      status,
      assignedShipId: status === 'Working' ? ship?.id ?? null : null,
    }
  })

  const trucks = input.trucks.map((truck) => ({
    ...truck,
    status: truckStatusAt(truck, t),
  }))

  const containers = input.containers.map((container) => ({
    ...container,
    status: containerStatusAt(container, t),
  }))

  // Shed fill follows tracked box flow: a box occupies its shed from yarding to
  // dispatch. Recomputed from the baseline every tick, so it is idempotent.
  const warehouses = input.warehouses.map((warehouse) => {
    let flow = 0
    for (const container of input.containers) {
      if (container.warehouseId !== warehouse.id) continue
      const teu = containerTEU(container)
      if (t >= container.timeline.yardAt) flow += teu
      if (t >= container.timeline.dispatchAt) flow -= teu
    }
    return {
      ...warehouse,
      occupancyTEU: clamp(warehouse.baseOccupancyTEU + flow, 0, warehouse.capacityTEU),
    }
  })

  return { ships, berths, cranes, trucks, containers, warehouses }
}

interface PortState {
  simTime: number
  mode: SimMode
  speed: number
  env: EnvironmentMode
  quality: QualityPreset
  view: ViewMode
  layers: Record<LayerKey, boolean>
  selected: Selection | null
  follow: Selection | null
  cameraPreset: CameraPreset
  cameraFocus: Selection | null
  cameraNonce: number
  events: PortEvent[]
  focusedLayer: EntityKind | null

  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  drivers: Driver[]
  containers: Container[]
  warehouses: Warehouse[]
  train: Train

  play: () => void
  pause: () => void
  toggleRun: () => void
  setSpeed: (speed: number) => void
  setEnv: (env: EnvironmentMode) => void
  setQuality: (q: QualityPreset) => void
  setView: (v: ViewMode) => void
  toggleLayer: (key: LayerKey) => void
  select: (selection: Selection | null) => void
  setFollow: (selection: Selection | null) => void
  focusPreset: (preset: CameraPreset) => void
  focusObject: (selection: Selection) => void
  setFocusedLayer: (kind: EntityKind | null) => void
  pushEvent: (event: Omit<PortEvent, 'id'>) => void
  advance: (t: number) => void
  reset: () => void

  /* Phase 4 — operator workflow actions. Each mutates the base entity state
   * and re-derives every dependent status at the current simulation time, so
   * the change is visible immediately even while the clock is paused. */
  reassignBerth: (shipId: string, berthId: string) => void
  holdShip: (shipId: string, minutes: number) => void
  releaseShip: (shipId: string) => void
  endCargo: (shipId: string) => void
  castOff: (shipId: string) => void
  setCraneMaintenance: (craneId: string, on: boolean) => void
  setTruckMaintenance: (truckId: string, on: boolean) => void
  assignDriver: (truckId: string, driverId: string | null) => void

  /* Phase 6 — disruption injections. Each mutates the same base entity fields
   * the Phase 4 actions use, so the twin, KPIs and charts react immediately. */
  setCraneFailed: (craneId: string, failed: boolean) => void
  setBerthStatus: (berthId: string, status: BerthStatus) => void
  setDriverStatus: (driverId: string, status: DriverStatus) => void
  delayVessel: (shipId: string, minutes: number) => void
}

/** Re-derive every entity status after a workflow mutation. */
function applyPatch(state: PortState, patch: DerivedPatch): Partial<PortState> {
  const derived = deriveEntities({ ...state, ...patch }, state.simTime)
  return { ...patch, ...derived }
}

type DerivedPatch = Partial<
  Pick<PortState, 'ships' | 'berths' | 'cranes' | 'trucks' | 'drivers' | 'containers' | 'warehouses'>
>

function seedEvents(ships: Ship[], cranes: Crane[]): PortEvent[] {
  const events: PortEvent[] = [
    {
      id: nextEventId(),
      t: -2,
      category: 'system',
      severity: 'info',
      title: 'Digital twin synchronised',
      detail: 'Scenario SEED 20260214 loaded · 8 vessels · 8 STS cranes · 12 vehicles.',
    },
    {
      id: nextEventId(),
      t: -6,
      category: 'crane',
      severity: 'critical',
      title: 'C-08 gantry failure at Berth 4',
      detail: 'Drive inverter fault. Gantry locked out of service pending engineering review.',
      entityId: 'C-08',
    },
    {
      id: nextEventId(),
      t: -14,
      category: 'crane',
      severity: 'warning',
      title: 'C-06 scheduled maintenance',
      detail: 'Boom inspection in progress at Berth 3. Berth served single-crane during window.',
      entityId: 'C-06',
    },
  ]

  const departed = ships.find((s) => s.status === 'Completed')
  if (departed) {
    events.push({
      id: nextEventId(),
      t: -18,
      category: 'ship',
      severity: 'success',
      title: `${departed.name} completed and departed`,
      detail: 'Cargo operations closed out at Berth 2. Berth released to the allocation pool.',
      entityId: departed.id,
    })
  }

  const failed = cranes.find((c) => c.failed)
  if (failed) {
    events.unshift({
      id: nextEventId(),
      t: -1,
      category: 'crane',
      severity: 'warning',
      title: 'Berth 4 operating single-crane',
      detail: 'C-08 remains unavailable. C-07 is the only eligible gantry for Berth 4.',
      entityId: failed.id,
    })
  }

  return events.sort((a, b) => b.t - a.t)
}

const berthOf = (ship: Ship) => ship.berthId ?? 'its berth window'

const initialScenario = buildScenario()
const initialDerived = deriveEntities(initialScenario, 0)

export const usePortStore = create<PortState>()((set, get) => ({
  simTime: 0,
  mode: 'running',
  speed: 1,
  env: 'night',
  quality: 'high',
  view: '3d',
  layers: { ...DEFAULT_LAYERS },
  selected: null,
  follow: null,
  cameraPreset: 'overview',
  cameraFocus: null,
  cameraNonce: 0,
  events: seedEvents(initialDerived.ships, initialDerived.cranes),
  focusedLayer: null,

  ships: initialDerived.ships,
  berths: initialDerived.berths,
  cranes: initialDerived.cranes,
  trucks: initialDerived.trucks,
  drivers: initialScenario.drivers,
  containers: initialDerived.containers,
  warehouses: initialDerived.warehouses,
  train: initialScenario.train,

  play: () => set({ mode: 'running' }),
  pause: () => set({ mode: 'paused' }),
  toggleRun: () => set((s) => ({ mode: s.mode === 'running' ? 'paused' : 'running' })),
  setSpeed: (speed) => set({ speed }),
  setEnv: (env) => set({ env }),
  setQuality: (quality) => set({ quality }),
  setView: (view) => set({ view }),
  toggleLayer: (key) =>
    set((s) => ({ layers: { ...s.layers, [key]: !s.layers[key] } })),
  select: (selection) => set({ selected: selection }),
  setFollow: (selection) => set({ follow: selection }),
  focusPreset: (preset) =>
    set((s) => ({ cameraPreset: preset, cameraFocus: null, cameraNonce: s.cameraNonce + 1 })),
  focusObject: (selection) =>
    set((s) => ({ selected: selection, cameraFocus: selection, cameraNonce: s.cameraNonce + 1 })),
  setFocusedLayer: (kind) => set({ focusedLayer: kind }),
  pushEvent: (event) =>
    set((s) => ({ events: [{ ...event, id: nextEventId() }, ...s.events].slice(0, 90) })),

  advance: (t) => {
    const state = get()
    const next = deriveEntities(state, t)
    const newEvents: PortEvent[] = []
    const clock = formatSimClock(t)

    state.ships.forEach((prev, i) => {
      const ship = next.ships[i]
      if (!ship) return
      // Cast-off is a timeline event of its own: the hull only clears the quay
      // `MOORING_CLEARANCE` after cargo closes out (or when an operator casts off).
      if (ship.departedAt !== undefined && state.simTime < ship.departedAt && t >= ship.departedAt) {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'info',
          title: `${ship.name} cast off from ${berthOf(ship)}`,
          detail: 'Mooring released. Hull clearing the quay; berth released for the next window.',
          entityId: ship.id,
        })
      }
      if (prev.status === ship.status) return
      const berth = ship.berthId ?? '—'
      if (ship.status === 'Approaching') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'info',
          title: `${ship.name} entering approach channel`,
          detail: `ETA ${clock} · allocated ${berth} · ${ship.cargoTEU} TEU · ${ship.priority.toLowerCase()} priority.`,
          entityId: ship.id,
        })
      } else if (ship.status === 'Delayed') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'warning',
          title: `${ship.name} holding at anchorage`,
          detail: `Berth window not yet released · ${ship.delayMin} min delay recorded against ${berth}.`,
          entityId: ship.id,
        })
      } else if (ship.status === 'Arrived') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'info',
          title: `${ship.name} arrived at ${berth}`,
          detail: `Mooring operations commenced. ${ship.loa} m LOA secured alongside.`,
          entityId: ship.id,
        })
      } else if (ship.status === 'Loading') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'success',
          title: `${ship.name} cargo operations started`,
          detail: `${ship.cargoTEU} TEU to discharge · gantries assigned at ${berth}.`,
          entityId: ship.id,
        })
      } else if (ship.status === 'Completed') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'ship',
          severity: 'success',
          title: `${ship.name} completed`,
          detail: `Berth ${berth} released back to the allocation pool.`,
          entityId: ship.id,
        })
      }
    })

    state.cranes.forEach((prev, i) => {
      const crane = next.cranes[i]
      if (!crane || prev.status === crane.status) return
      if (crane.status === 'Working') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'crane',
          severity: 'info',
          title: `${crane.id} working ${crane.assignedShipId ?? 'vessel'}`,
          detail: `Gantry engaged at ${crane.berthId} · health ${crane.health}% · cycle ${crane.period.toFixed(1)} min.`,
          entityId: crane.id,
        })
      } else if (crane.status === 'Idle') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'crane',
          severity: 'info',
          title: `${crane.id} released to idle`,
          detail: `No active cargo operation at ${crane.berthId}. Gantry parked landside.`,
          entityId: crane.id,
        })
      }
    })

    state.trucks.forEach((prev, i) => {
      const truck = next.trucks[i]
      if (!truck || prev.status === truck.status) return
      if (truck.status === 'Maintenance') {
        newEvents.push({
          id: nextEventId(),
          t,
          category: 'vehicle',
          severity: 'warning',
          title: `${truck.id} withdrawn for service`,
          detail: 'Vehicle removed from the dispatch pool; driver reassignment pending.',
          entityId: truck.id,
        })
      }
    })

    // Shed fill only moves when a box is yarded or dispatched, so keep the
    // previous array identity on quiet ticks and avoid needless 3D re-renders.
    const warehousesMoved = next.warehouses.some(
      (warehouse, i) => warehouse.occupancyTEU !== state.warehouses[i]?.occupancyTEU,
    )

    set({
      simTime: t,
      ships: next.ships,
      berths: next.berths,
      cranes: next.cranes,
      trucks: next.trucks,
      containers: next.containers,
      warehouses: warehousesMoved ? next.warehouses : state.warehouses,
      events: newEvents.length
        ? [...newEvents.reverse(), ...state.events].slice(0, 90)
        : state.events,
    })
  },

  /* ---------------- Phase 4 workflow actions ---------------- */

  reassignBerth: (shipId, berthId) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || ship.berthId === berthId || !canReassignBerth(ship)) return
    const option = berthOptions(ship, state.berths, state.ships, state.simTime).find(
      (candidate) => candidate.berth.id === berthId,
    )
    if (!option?.eligible) return
    const ships = state.ships.map((s) => (s.id === shipId ? { ...s, berthId } : s))
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t: state.simTime,
      category: 'ship',
      severity: 'warning',
      title: `${ship.name} re-berth-ed to ${berthId}`,
      detail: `Manual override: ${option.berth.name} passes length, draft and window checks against the berth plan.`,
      entityId: shipId,
    })
  },

  holdShip: (shipId, minutes) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || ship.status !== 'Approaching') return
    const ships = state.ships.map((s) =>
      s.id === shipId
        ? { ...s, holdAt: state.simTime, resumeAt: state.simTime + minutes, delayed: true, delayMin: s.delayMin + minutes }
        : s,
    )
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t: state.simTime,
      category: 'ship',
      severity: 'warning',
      title: `${ship.name} ordered to hold at anchorage`,
      detail: `Operator hold for ${minutes} min. Berth ${berthOf(ship)} window retained pending release.`,
      entityId: shipId,
    })
  },

  releaseShip: (shipId) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || ship.holdAt === undefined || ship.resumeAt === undefined) return
    if (state.simTime < ship.holdAt || state.simTime >= ship.resumeAt) return
    const ships = state.ships.map((s) => (s.id === shipId ? { ...s, resumeAt: state.simTime } : s))
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t: state.simTime,
      category: 'ship',
      severity: 'info',
      title: `${ship.name} released from anchorage`,
      detail: `Hold lifted ahead of the planned resume time. Vessel continuing to ${berthOf(ship)}.`,
      entityId: shipId,
    })
  },

  endCargo: (shipId) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || !canEndCargo(ship)) return
    const t = state.simTime
    const ships = state.ships.map((s) =>
      s.id === shipId
        ? {
            ...s,
            // Cargo cannot open after it was closed, so clamp the opening too;
            // otherwise a ship closed out on arrival would read as "Berthed"
            // until its original loading start.
            loadingStart: Math.min(s.loadingStart, t),
            completionAt: Math.min(s.completionAt, t),
            departedAt: t + 6,
          }
        : s,
    )
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t,
      category: 'ship',
      severity: 'warning',
      title: `${ship.name} operations closed out early`,
      detail: `Cargo window closed by the operator at ${berthOf(ship)}; cast off scheduled in 6 min.`,
      entityId: shipId,
    })
  },

  castOff: (shipId) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || ship.status !== 'Completed' || ship.departedAt === undefined) return
    if (state.simTime >= ship.departedAt) return
    const ships = state.ships.map((s) => (s.id === shipId ? { ...s, departedAt: state.simTime } : s))
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t: state.simTime,
      category: 'ship',
      severity: 'info',
      title: `${ship.name} cast off from ${berthOf(ship)}`,
      detail: 'Mooring released early. Berth clear for the next window.',
      entityId: shipId,
    })
  },

  setCraneMaintenance: (craneId, on) => {
    const state = get()
    const crane = state.cranes.find((c) => c.id === craneId)
    if (!crane || crane.failed || crane.maintenance === on) return
    const cranes = state.cranes.map((c) => (c.id === craneId ? { ...c, maintenance: on } : c))
    set(applyPatch(state, { cranes }))
    get().pushEvent({
      t: state.simTime,
      category: 'crane',
      severity: on ? 'warning' : 'success',
      title: `${craneId} ${on ? 'entered' : 'returned from'} maintenance`,
      detail: on
        ? `Removed from the working pool at ${crane.berthId}; excluded from observed utilisation until released.`
        : `Released to the pool at ${crane.berthId}. Eligible for hoist cycles again.`,
      entityId: craneId,
    })
  },

  setTruckMaintenance: (truckId, on) => {
    const state = get()
    const truck = state.trucks.find((v) => v.id === truckId)
    if (!truck || truck.maintenance === on) return
    const trucks = state.trucks.map((v) => (v.id === truckId ? { ...v, maintenance: on, driverId: on ? null : v.driverId } : v))
    const drivers = on
      ? state.drivers.map((d) =>
          d.assignedVehicleId === truckId ? { ...d, assignedVehicleId: null, task: 'Awaiting assignment' } : d,
        )
      : state.drivers
    set(applyPatch(state, { trucks, drivers }))
    get().pushEvent({
      t: state.simTime,
      category: 'vehicle',
      severity: on ? 'warning' : 'success',
      title: `${truckId} ${on ? 'withdrawn for service' : 'returned to the dispatch pool'}`,
      detail: on
        ? `${truck.plate} moved to the workshop; driver released to the roster.`
        : `${truck.plate} re-entered service, currently ${truck.currentJob.toLowerCase()}.`,
      entityId: truckId,
    })
  },

  assignDriver: (truckId, driverId) => {
    const state = get()
    const truck = state.trucks.find((v) => v.id === truckId)
    if (!truck) return
    if (truck.driverId === driverId) return
    const driver = driverId ? state.drivers.find((d) => d.id === driverId) : null
    if (driverId && !driver) return
    if (driver && driverBlockReason(driver, truck)) return

    const trucks = state.trucks.map((v) => {
      if (v.id === truckId) return { ...v, driverId: driverId ?? null }
      if (driverId && v.driverId === driverId) return { ...v, driverId: null }
      return v
    })
    const drivers = state.drivers.map((d) => {
      if (driverId && d.id === driverId) {
        return { ...d, assignedVehicleId: truckId, task: truck.currentJob }
      }
      if (d.assignedVehicleId === truckId) return { ...d, assignedVehicleId: null, task: 'Awaiting assignment' }
      return d
    })
    set(applyPatch(state, { trucks, drivers }))
    get().pushEvent({
      t: state.simTime,
      category: 'vehicle',
      severity: 'info',
      title: driver ? `${driver.name} assigned to ${truckId}` : `${truckId} left without a driver`,
      detail: driver
        ? `${driver.shift} shift · ${truck.currentJob}. Previous pairing released back to the roster.`
        : `Seat cleared on ${truck.plate}; unit stays in the pool unassigned.`,
      entityId: truckId,
    })
  },

  /* ---------------- Phase 6 disruption injections ---------------- */

  setCraneFailed: (craneId, failed) => {
    const state = get()
    const crane = state.cranes.find((c) => c.id === craneId)
    if (!crane || crane.failed === failed) return
    const cranes = state.cranes.map((c) =>
      c.id === craneId ? { ...c, failed, maintenance: failed ? false : c.maintenance } : c,
    )
    set(applyPatch(state, { cranes }))
    get().pushEvent({
      t: state.simTime,
      category: 'crane',
      severity: failed ? 'critical' : 'success',
      title: failed ? `${craneId} failed at ${crane.berthId}` : `${craneId} returned to service`,
      detail: failed
        ? `Injected drive fault. Gantry locked out of the working pool at ${crane.berthId}; no hoist cycles executed.`
        : `Engineering release recorded. Gantry eligible for hoist cycles at ${crane.berthId}.`,
      entityId: craneId,
    })
  },

  setBerthStatus: (berthId, status) => {
    const state = get()
    const berth = state.berths.find((b) => b.id === berthId)
    if (!berth || berth.status === status) return
    const berths = state.berths.map((b) => (b.id === berthId ? { ...b, status } : b))
    set(applyPatch(state, { berths }))
    get().pushEvent({
      t: state.simTime,
      category: 'system',
      severity: status === 'Available' ? 'success' : 'warning',
      title: `${berthId} ${status === 'Available' ? 'reopened' : `marked ${status.toLowerCase()}`}`,
      detail:
        status === 'Available'
          ? 'Berth released back to the allocation pool.'
          : `Berth withdrawn from the allocation pool (${status.toLowerCase()}). Any window must be re-planned.`,
      entityId: berthId,
    })
  },

  setDriverStatus: (driverId, status) => {
    const state = get()
    const driver = state.drivers.find((d) => d.id === driverId)
    if (!driver || driver.status === status) return
    const truckId = driver.assignedVehicleId
    const drivers = state.drivers.map((d) =>
      d.id === driverId
        ? { ...d, status, assignedVehicleId: status === 'On Duty' ? d.assignedVehicleId : null, task: status === 'On Duty' ? d.task : 'Awaiting assignment' }
        : d,
    )
    const trucks =
      status === 'On Duty'
        ? state.trucks
        : state.trucks.map((t) => (t.id === truckId ? { ...t, driverId: null } : t))
    set(applyPatch(state, { drivers, trucks }))
    get().pushEvent({
      t: state.simTime,
      category: 'vehicle',
      severity: status === 'On Duty' ? 'success' : 'warning',
      title: `${driver.name} ${status === 'On Duty' ? 'returned to duty' : `marked ${status.toLowerCase()}`}`,
      detail:
        status === 'On Duty'
          ? 'Driver back on the roster and eligible for pairing.'
          : `Seat released${truckId ? ` on ${truckId}` : ''}. Driver unavailable for pairing until duty state changes.`,
      entityId: driverId,
    })
  },

  delayVessel: (shipId, minutes) => {
    const state = get()
    const ship = state.ships.find((s) => s.id === shipId)
    if (!ship || ship.status === 'Completed' || minutes <= 0) return
    const ships = state.ships.map((s) =>
      s.id === shipId
        ? {
            ...s,
            holdAt: state.simTime,
            resumeAt: state.simTime + minutes,
            delayed: true,
            delayMin: s.delayMin + minutes,
          }
        : s,
    )
    set(applyPatch(state, { ships }))
    get().pushEvent({
      t: state.simTime,
      category: 'ship',
      severity: 'warning',
      title: `${ship.name} held for ${minutes} min`,
      detail: `Arrival delay injected against ${ship.berthId ?? 'its berth window'}. Hull holds at the anchorage until the window reopens.`,
      entityId: shipId,
    })
  },

  reset: () => {
    eventSeq = 0
    const scenario = buildScenario()
    const derived = deriveEntities(scenario, 0)
    set({
      simTime: 0,
      mode: 'running',
      speed: 1,
      layers: { ...DEFAULT_LAYERS },
      selected: null,
      follow: null,
      cameraPreset: 'overview',
      cameraFocus: null,
      cameraNonce: 0,
      focusedLayer: null,
      events: seedEvents(derived.ships, derived.cranes),
      ships: derived.ships,
      berths: derived.berths,
      cranes: derived.cranes,
      trucks: derived.trucks,
      drivers: scenario.drivers,
      containers: derived.containers,
      warehouses: derived.warehouses,
      train: scenario.train,
    })
  },
}))

/* ------------------------------------------------------------------ */
/* Derived selectors                                                  */
/* ------------------------------------------------------------------ */

export const selectActiveShips = (s: PortState) =>
  s.ships.filter((ship) =>
    ['Approaching', 'Arrived', 'Berthed', 'Loading', 'Delayed'].includes(ship.status),
  )

export const selectOperatingCranes = (s: PortState) =>
  s.cranes.filter((c) => c.status === 'Working').length

export const selectCongestedWarehouses = (s: PortState) =>
  s.warehouses.filter((w) => (w.occupancyTEU / w.capacityTEU) * 100 >= w.congestionThreshold)

export const countTones = (cranes: Crane[]) =>
  cranes.reduce<Record<string, number>>((acc, crane) => {
    const tone = craneTone(crane)
    acc[tone] = (acc[tone] ?? 0) + 1
    return acc
  }, {})
