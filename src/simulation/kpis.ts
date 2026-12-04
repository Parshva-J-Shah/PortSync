/**
 * PortSync — operational KPI derivation.
 *
 * Every figure here is computed from the live simulation snapshot (and, where
 * cumulative, from accrued observation time). Nothing is hard-coded and no
 * figure is presented as a real-world measurement.
 *
 * Definitions are documented in the `tooltip` of each KPI and repeated in
 * SIMULATION_METHODOLOGY.md.
 */

import type { Berth, Container, Crane, Driver, Ship, Train, Truck, Warehouse } from '@/types'
import { clamp } from '@/utils/math'

/** Each engaged gantry completes this many modelled moves per simulated minute. */
export const MOVES_PER_CRANE_MINUTE = 0.9
/** Modelled TEU per crane move (one 40ft box or two 20ft boxes). */
export const TEU_PER_MOVE = 2

export interface SimSnapshot {
  simTime: number
  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  drivers: Driver[]
  containers: Container[]
  warehouses: Warehouse[]
  train: Train
}

/** Cumulative observation needed for time-weighted utilisation. */
export interface Accrual {
  craneWorking: Record<string, number>
  craneObserved: Record<string, number>
  berthOccupied: Record<string, number>
  berthObserved: Record<string, number>
  moves: number
  elapsed: number
}

export const emptyAccrual = (): Accrual => ({
  craneWorking: {},
  craneObserved: {},
  berthOccupied: {},
  berthObserved: {},
  moves: 0,
  elapsed: 0,
})

export type KpiKey =
  | 'activeShips'
  | 'availableBerths'
  | 'craneUtilization'
  | 'availableVehicles'
  | 'throughputTEU'
  | 'avgTurnaround'
  | 'avgContainerWait'
  | 'warehouseOccupancy'
  | 'fleetAvailability'
  | 'healthScore'

export interface KpiValues {
  activeShips: number
  availableBerths: number
  craneUtilization: number
  availableVehicles: number
  throughputTEU: number
  avgTurnaround: number
  avgContainerWait: number
  warehouseOccupancy: number
  fleetAvailability: number
  healthScore: number
}

export interface Sample extends KpiValues {
  t: number
  vehicleUtilization: number
  dockOccupancy: number
}

export interface KpiDef {
  key: KpiKey
  label: string
  short: string
  tooltip: string
  lowerIsBetter: boolean
}

export const KPI_DEFS: KpiDef[] = [
  {
    key: 'activeShips',
    label: 'Active vessels',
    short: 'Active',
    tooltip:
      'Vessels approaching the channel, mooring, alongside or in cargo operations. Scheduled and completed vessels are excluded.',
    lowerIsBetter: false,
  },
  {
    key: 'availableBerths',
    label: 'Available berths',
    short: 'Berths free',
    tooltip:
      'Berths currently free for allocation, out of four. A berth is unavailable while a vessel is alongside or under maintenance.',
    lowerIsBetter: false,
  },
  {
    key: 'craneUtilization',
    label: 'Crane utilisation',
    short: 'Crane util.',
    tooltip:
      'Share of observed gantry-minutes spent executing a hoist cycle, excluding failed and maintenance gantries. Accumulated since simulation start.',
    lowerIsBetter: false,
  },
  {
    key: 'availableVehicles',
    label: 'Available vehicles',
    short: 'Vehicles free',
    tooltip:
      'Terminal tractors currently in the Available state — not assigned, loading, in transit or withdrawn for service.',
    lowerIsBetter: false,
  },
  {
    key: 'throughputTEU',
    label: 'Container throughput',
    short: 'Throughput',
    tooltip:
      'Modelled cumulative moves × 2 TEU. Each engaged gantry contributes 0.9 moves per simulated minute (≈ 54 moves per hour).',
    lowerIsBetter: false,
  },
  {
    key: 'avgTurnaround',
    label: 'Avg ship turnaround',
    short: 'Turnaround',
    tooltip:
      'Mean berth occupancy — berthing to cargo completion — for vessels completed in this session. Lower is better.',
    lowerIsBetter: true,
  },
  {
    key: 'avgContainerWait',
    label: 'Avg container wait',
    short: 'Box wait',
    tooltip:
      'Mean queue time from a vessel opening cargo operations to each tracked box starting its quay transfer. Boxes still queued count their wait to date. Lower is better.',
    lowerIsBetter: true,
  },
  {
    key: 'warehouseOccupancy',
    label: 'Warehouse occupancy',
    short: 'Shed fill',
    tooltip:
      'Total occupied TEU across the three sheds divided by total capacity. Fill is live: the seeded baseline plus tracked boxes yarded, minus boxes dispatched. Above each shed threshold, congestion is flagged.',
    lowerIsBetter: true,
  },
  {
    key: 'fleetAvailability',
    label: 'Fleet availability',
    short: 'Fleet avail.',
    tooltip: 'Vehicles not withdrawn for maintenance, as a share of the 12-vehicle terminal fleet.',
    lowerIsBetter: false,
  },
  {
    key: 'healthScore',
    label: 'Operational health',
    short: 'Health',
    tooltip:
      'Composite 0–100: failed gantries −9 each, maintenance gantries −4, delayed vessels −6, vehicles in workshop −3, warehouse occupancy above threshold −0.5 per point. A prototype indicator, not a validated port index.',
    lowerIsBetter: false,
  },
]

export const KPI_BY_KEY: Record<KpiKey, KpiDef> = KPI_DEFS.reduce(
  (acc, def) => {
    acc[def.key] = def
    return acc
  },
  {} as Record<KpiKey, KpiDef>,
)

const ACTIVE_STATUSES = ['Approaching', 'Arrived', 'Berthed', 'Loading', 'Delayed'] as const

/* ------------------------------------------------------------------ */
/* Individual metrics                                                 */
/* ------------------------------------------------------------------ */

export function activeShips(s: SimSnapshot) {
  return s.ships.filter((ship) => (ACTIVE_STATUSES as readonly string[]).includes(ship.status)).length
}

export function availableBerths(s: SimSnapshot) {
  return s.berths.filter((berth) => berth.status === 'Available').length
}

export function craneUtilisation(s: SimSnapshot, accrual: Accrual) {
  let working = 0
  let observed = 0
  for (const id of Object.keys(accrual.craneObserved)) {
    observed += accrual.craneObserved[id]
    working += accrual.craneWorking[id] ?? 0
  }
  if (observed > 0) return (working / observed) * 100
  const eligible = s.cranes.filter((c) => c.status !== 'Failed' && c.status !== 'Maintenance')
  if (!eligible.length) return 0
  return (eligible.filter((c) => c.status === 'Working').length / eligible.length) * 100
}

export function availableVehicles(s: SimSnapshot) {
  return s.trucks.filter((truck) => truck.status === 'Available' && !truck.maintenance).length
}

export function throughputTEU(accrual: Accrual) {
  return Math.round(accrual.moves * TEU_PER_MOVE)
}

export function avgTurnaround(s: SimSnapshot) {
  const completed = s.ships.filter(
    (ship) => ship.completionAt <= s.simTime && ship.berthedAt < ship.completionAt,
  )
  if (!completed.length) return 0
  const total = completed.reduce((sum, ship) => sum + (ship.completionAt - ship.berthedAt), 0)
  return total / completed.length
}

/**
 * Container wait, in simulated minutes.
 *
 * Measured from the moment the box's vessel opens cargo operations (`cargoOpen`,
 * its `loadingStart`) to the moment that box begins its own quay-to-yard
 * transfer (`loadAt`). Before `cargoOpen` the box cannot move at all, so it is
 * not queued; after `loadAt` the wait is frozen. A box still queued accrues to
 * `simTime`.
 */
export function containerWait(container: Container, simTime: number, cargoOpen: number) {
  if (simTime <= cargoOpen) return 0
  return Math.max(0, Math.min(simTime, container.timeline.loadAt) - cargoOpen)
}

/** Vessel id → simulated time its cargo operations open. */
export function cargoOpenTimes(s: SimSnapshot) {
  const open = new Map<string, number>()
  for (const ship of s.ships) open.set(ship.id, ship.loadingStart)
  return open
}

/** Tracked boxes that have entered their queue at `simTime`, with their wait. */
export function queuedContainerWaits(s: SimSnapshot): number[] {
  const open = cargoOpenTimes(s)
  const waits: number[] = []
  for (const container of s.containers) {
    const cargoOpen = open.get(container.shipId)
    if (cargoOpen === undefined || s.simTime <= cargoOpen) continue
    waits.push(containerWait(container, s.simTime, cargoOpen))
  }
  return waits
}

export function avgContainerWait(s: SimSnapshot) {
  const waits = queuedContainerWaits(s)
  if (!waits.length) return 0
  return waits.reduce((sum, wait) => sum + wait, 0) / waits.length
}

export function warehouseOccupancy(s: SimSnapshot) {
  const capacity = s.warehouses.reduce((sum, w) => sum + w.capacityTEU, 0)
  if (!capacity) return 0
  const occupied = s.warehouses.reduce((sum, w) => sum + w.occupancyTEU, 0)
  return (occupied / capacity) * 100
}

export function fleetAvailability(s: SimSnapshot) {
  if (!s.trucks.length) return 0
  return (s.trucks.filter((truck) => !truck.maintenance).length / s.trucks.length) * 100
}

export function vehicleUtilisation(s: SimSnapshot) {
  if (!s.trucks.length) return 0
  const active = s.trucks.filter((truck) =>
    ['Assigned', 'Loading', 'In Transit'].includes(truck.status),
  ).length
  return (active / s.trucks.length) * 100
}

export function dockOccupancy(s: SimSnapshot) {
  if (!s.berths.length) return 0
  return (s.berths.filter((berth) => berth.status === 'Occupied').length / s.berths.length) * 100
}

export function healthScore(s: SimSnapshot) {
  const failed = s.cranes.filter((c) => c.status === 'Failed').length
  const maintenance = s.cranes.filter((c) => c.status === 'Maintenance').length
  const delayed = s.ships.filter((ship) => ship.status === 'Delayed').length
  const workshop = s.trucks.filter((truck) => truck.maintenance).length
  const congestion = s.warehouses.reduce((sum, w) => {
    const fill = (w.occupancyTEU / w.capacityTEU) * 100
    return sum + Math.max(0, fill - w.congestionThreshold)
  }, 0)

  const score = 100 - failed * 9 - maintenance * 4 - delayed * 6 - workshop * 3 - congestion * 0.5
  return clamp(score, 0, 100)
}

export function computeKpis(s: SimSnapshot, accrual: Accrual): KpiValues {
  return {
    activeShips: activeShips(s),
    availableBerths: availableBerths(s),
    craneUtilization: craneUtilisation(s, accrual),
    availableVehicles: availableVehicles(s),
    throughputTEU: throughputTEU(accrual),
    avgTurnaround: avgTurnaround(s),
    avgContainerWait: avgContainerWait(s),
    warehouseOccupancy: warehouseOccupancy(s),
    fleetAvailability: fleetAvailability(s),
    healthScore: healthScore(s),
  }
}

/* ------------------------------------------------------------------ */
/* Formatting                                                         */
/* ------------------------------------------------------------------ */

export function formatKpi(key: KpiKey, value: number): { display: string; unit: string } {
  switch (key) {
    case 'activeShips':
      return { display: String(Math.round(value)), unit: 'vessels' }
    case 'availableBerths':
      return { display: String(Math.round(value)), unit: 'of 4' }
    case 'craneUtilization':
    case 'warehouseOccupancy':
    case 'fleetAvailability':
      return { display: value.toFixed(0), unit: '%' }
    case 'availableVehicles':
      return { display: String(Math.round(value)), unit: 'of 12' }
    case 'throughputTEU':
      return { display: Math.round(value).toLocaleString('en-US'), unit: 'TEU' }
    case 'avgTurnaround':
    case 'avgContainerWait':
      return { display: value > 0 ? formatDuration(value) : '—', unit: '' }
    case 'healthScore':
      return { display: value.toFixed(0), unit: '/ 100' }
    default:
      return { display: String(value), unit: '' }
  }
}

export function formatDuration(minutes: number) {
  const abs = Math.abs(Math.round(minutes))
  if (abs < 60) return `${abs}m`
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

export function formatDelta(key: KpiKey, delta: number) {
  const abs = Math.abs(delta)
  const sign = delta > 0 ? '+' : '−'

  if (key === 'avgTurnaround' || key === 'avgContainerWait') {
    return Math.round(abs) === 0 ? '0m' : `${sign}${formatDuration(abs)}`
  }
  if (
    key === 'throughputTEU' ||
    key === 'activeShips' ||
    key === 'availableBerths' ||
    key === 'availableVehicles'
  ) {
    const rounded = Math.round(abs)
    return rounded === 0 ? '0' : `${sign}${rounded}`
  }
  return abs < 0.05 ? '0.0' : `${sign}${abs.toFixed(1)}`
}

export interface KpiTrend {
  delta: number
  window: number
  direction: 'up' | 'down' | 'flat'
  /** True when the movement is favourable for this metric. */
  favourable: boolean
}

export function trendFor(samples: Sample[], key: KpiKey, window = 30): KpiTrend | null {
  if (samples.length < 3) return null
  const last = samples[samples.length - 1]
  const cutoff = last.t - window
  let previous = samples[0]
  for (const sample of samples) {
    if (sample.t <= cutoff) previous = sample
  }
  const span = last.t - previous.t
  if (span < 0.5) return null
  const delta = last[key] - previous[key]
  const def = KPI_BY_KEY[key]
  const favourable = delta === 0 ? true : def.lowerIsBetter ? delta < 0 : delta > 0
  return {
    delta,
    window: span,
    direction: Math.abs(delta) < 0.05 ? 'flat' : delta > 0 ? 'up' : 'down',
    favourable,
  }
}

/* ------------------------------------------------------------------ */
/* Charts                                                             */
/* ------------------------------------------------------------------ */

export interface WaitingBucket {
  range: string
  count: number
}

/**
 * Waiting distribution across 5-minute bands, over boxes that have entered
 * their queue. The seeded queue offset is 0–26 simulated minutes, so the
 * 25+ band is the tail rather than the whole population.
 */
export function waitingHistogram(s: SimSnapshot): WaitingBucket[] {
  const edges = [5, 10, 15, 20, 25]
  const buckets: WaitingBucket[] = [
    { range: '0–5', count: 0 },
    { range: '5–10', count: 0 },
    { range: '10–15', count: 0 },
    { range: '15–20', count: 0 },
    { range: '20–25', count: 0 },
    { range: '25+', count: 0 },
  ]
  for (const wait of queuedContainerWaits(s)) {
    const index = edges.findIndex((edge) => wait < edge)
    buckets[index === -1 ? buckets.length - 1 : index].count += 1
  }
  return buckets
}

export interface EquipmentUtil {
  id: string
  label: string
  value: number
  tone: 'active' | 'warning' | 'critical' | 'inactive'
}

export function craneUtilisationByEquipment(s: SimSnapshot, accrual: Accrual): EquipmentUtil[] {
  return s.cranes.map((crane) => {
    const observed = accrual.craneObserved[crane.id] ?? 0
    const working = accrual.craneWorking[crane.id] ?? 0
    const value = observed > 0 ? (working / observed) * 100 : crane.status === 'Working' ? 100 : 0
    const tone =
      crane.status === 'Failed'
        ? 'critical'
        : crane.status === 'Maintenance'
          ? 'warning'
          : value > 0
            ? 'active'
            : 'inactive'
    return { id: crane.id, label: `${crane.id} · ${crane.berthId}`, value, tone }
  })
}

export function berthOccupancyByBerth(s: SimSnapshot, accrual: Accrual): EquipmentUtil[] {
  return s.berths.map((berth) => {
    const observed = accrual.berthObserved[berth.id] ?? 0
    const occupied = accrual.berthOccupied[berth.id] ?? 0
    const value = observed > 0 ? (occupied / observed) * 100 : berth.status === 'Occupied' ? 100 : 0
    const tone =
      berth.status === 'Unavailable' || berth.status === 'Maintenance'
        ? 'critical'
        : value > 70
          ? 'active'
          : value > 0
            ? 'warning'
            : 'inactive'
    return { id: berth.id, label: berth.id, value, tone }
  })
}

/* ------------------------------------------------------------------ */
/* Panels: alerts, assignments, dispatches                            */
/* ------------------------------------------------------------------ */

export type AlertSeverity = 'critical' | 'warning'

export interface OperationalAlert {
  id: string
  severity: AlertSeverity
  title: string
  detail: string
  entityId?: string
  entityKind?: 'ship' | 'crane' | 'truck' | 'warehouse'
}

export function operationalAlerts(s: SimSnapshot): OperationalAlert[] {
  const alerts: OperationalAlert[] = []

  s.cranes.forEach((crane) => {
    if (crane.status === 'Failed') {
      alerts.push({
        id: `alert-crane-fail-${crane.id}`,
        severity: 'critical',
        title: `${crane.id} locked out`,
        detail: `Gantry at ${crane.berthId} is failed. ${crane.health}% health — no hoist cycles executed.`,
        entityId: crane.id,
        entityKind: 'crane',
      })
    } else if (crane.status === 'Maintenance') {
      alerts.push({
        id: `alert-crane-maint-${crane.id}`,
        severity: 'warning',
        title: `${crane.id} in maintenance`,
        detail: `${crane.berthId} is operating below full gantry capacity during the inspection window.`,
        entityId: crane.id,
        entityKind: 'crane',
      })
    }
  })

  s.ships.forEach((ship) => {
    if (ship.status === 'Delayed') {
      alerts.push({
        id: `alert-ship-${ship.id}`,
        severity: 'warning',
        title: `${ship.name} holding at anchorage`,
        detail: `${ship.delayMin} min delay recorded against ${ship.berthId ?? 'its berth window'}.`,
        entityId: ship.id,
        entityKind: 'ship',
      })
    }
  })

  s.warehouses.forEach((warehouse) => {
    const fill = (warehouse.occupancyTEU / warehouse.capacityTEU) * 100
    if (fill >= warehouse.congestionThreshold) {
      alerts.push({
        id: `alert-wh-${warehouse.id}`,
        severity: fill >= 95 ? 'critical' : 'warning',
        title: `${warehouse.name} at ${fill.toFixed(0)}%`,
        detail: `${warehouse.capacityTEU - warehouse.occupancyTEU} TEU free — congestion threshold is ${warehouse.congestionThreshold}%.`,
        entityId: warehouse.id,
        entityKind: 'warehouse',
      })
    }
  })

  s.trucks.forEach((truck) => {
    if (truck.fuel < 20) {
      alerts.push({
        id: `alert-truck-fuel-${truck.id}`,
        severity: 'warning',
        title: `${truck.id} low fuel`,
        detail: `${truck.fuel}% remaining on ${truck.currentJob}. Refuelling before the next dispatch is advised.`,
        entityId: truck.id,
        entityKind: 'truck',
      })
    }
  })

  const order: Record<AlertSeverity, number> = { critical: 0, warning: 1 }
  return alerts.sort((a, b) => order[a.severity] - order[b.severity])
}

export interface AssignmentRow {
  id: string
  kind: 'crane' | 'vehicle'
  resource: string
  target: string
  detail: string
}

export function currentAssignments(s: SimSnapshot): AssignmentRow[] {
  const rows: AssignmentRow[] = []

  s.cranes.forEach((crane) => {
    if (!crane.assignedShipId) return
    const ship = s.ships.find((v) => v.id === crane.assignedShipId)
    rows.push({
      id: `assign-${crane.id}`,
      kind: 'crane',
      resource: crane.id,
      target: ship?.name ?? crane.assignedShipId,
      detail: `Hoist cycles at ${crane.berthId}`,
    })
  })

  s.trucks.forEach((truck) => {
    if (truck.maintenance || !truck.driverId) return
    const driver = s.drivers.find((d) => d.id === truck.driverId)
    rows.push({
      id: `assign-${truck.id}`,
      kind: 'vehicle',
      resource: truck.id,
      target: driver?.name ?? truck.driverId,
      detail: truck.currentJob,
    })
  })

  return rows.slice(0, 7)
}

export interface DispatchRow {
  id: string
  label: string
  mode: 'rail' | 'road'
  at: number
  delayed: boolean
  detail: string
}

export function upcomingDispatches(s: SimSnapshot): DispatchRow[] {
  const rows: DispatchRow[] = s.containers
    .filter((container) => container.timeline.dispatchAt > s.simTime)
    .sort((a, b) => a.timeline.dispatchAt - b.timeline.dispatchAt)
    .slice(0, 6)
    .map((container) => ({
      id: container.id,
      label: container.id,
      mode: container.yardBay.startsWith('R') ? 'rail' : 'road',
      at: container.timeline.dispatchAt,
      delayed: container.delayed,
      detail: `${container.warehouseId} · ${container.priority.toLowerCase()} priority`,
    }))

  return rows.slice(0, 6)
}

/* ------------------------------------------------------------------ */
/* Resource utilisation meters                                        */
/* ------------------------------------------------------------------ */

export interface ResourceMeter {
  key: string
  label: string
  value: number
  caption: string
  tone: 'positive' | 'active' | 'warning' | 'critical'
}

export function resourceMeters(s: SimSnapshot, accrual: Accrual): ResourceMeter[] {
  const gantry = craneUtilisation(s, accrual)
  const vehicles = vehicleUtilisation(s)
  const driversOnDuty = s.drivers.filter((driver) => driver.status === 'On Duty').length
  const whOccupancy = warehouseOccupancy(s)

  return [
    {
      key: 'gantry',
      label: 'Gantry fleet',
      value: gantry,
      caption: `${s.cranes.filter((c) => c.status === 'Working').length} of ${s.cranes.length} executing cycles`,
      tone: gantry > 60 ? 'active' : gantry > 25 ? 'positive' : 'warning',
    },
    {
      key: 'vehicles',
      label: 'Vehicle pool',
      value: vehicles,
      caption: `${s.trucks.filter((t) => t.status === 'In Transit').length} in transit · ${s.trucks.filter((t) => t.maintenance).length} in workshop`,
      tone: vehicles > 55 ? 'active' : vehicles > 25 ? 'positive' : 'warning',
    },
    {
      key: 'drivers',
      label: 'Driver coverage',
      value: (driversOnDuty / Math.max(1, s.drivers.length)) * 100,
      caption: `${driversOnDuty} on duty · ${s.drivers.filter((d) => d.status === 'Absent').length} absent`,
      tone: driversOnDuty >= 9 ? 'positive' : 'warning',
    },
    {
      key: 'storage',
      label: 'Storage fill',
      value: whOccupancy,
      caption: `${s.warehouses.filter((w) => (w.occupancyTEU / w.capacityTEU) * 100 >= w.congestionThreshold).length} shed above threshold`,
      tone: whOccupancy >= 90 ? 'critical' : whOccupancy >= 80 ? 'warning' : 'positive',
    },
    {
      key: 'berths',
      label: 'Berth occupancy',
      value: dockOccupancy(s),
      caption: `${s.berths.filter((b) => b.status === 'Occupied').length} of ${s.berths.length} berths occupied`,
      tone: dockOccupancy(s) >= 75 ? 'active' : 'positive',
    },
  ]
}
