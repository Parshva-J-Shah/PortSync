/**
 * PortSync — Phase 4 operational workflow derivations.
 *
 * Everything a workflow page shows is computed here from the same live
 * snapshot the Command Center uses. This module contains no React and no
 * seeded constants of its own: it reads entity state and simulation time.
 *
 * Constraint checks (berth eligibility, driver assignment) are real rules
 * applied to that state — they are not decorative. Where a rule is a
 * simplification it is named in the comment beside it.
 */

import type { Berth, Container, ContainerStatus, Crane, Driver, Ship, Truck, Warehouse } from '@/types'
import { clamp, clamp01 } from '@/utils/math'
import { containerStatusAt, containerTEU } from './model'

/**
 * Simulated minutes a completed vessel keeps its berth occupied for mooring
 * clearance before the hull is cast off. Simplified: real unmooring depends on
 * tugs and pilotage, which this prototype does not model.
 */
export const MOORING_CLEARANCE = 18

/** Minimum clearance between two vessels' berth windows (simulated minutes). */
export const BERTH_WINDOW_BUFFER = 20

/** Departure time of a vessel: explicit cast-off, else completion + clearance. */
export function shipDepartureAt(ship: Ship) {
  return ship.departedAt ?? ship.completionAt + MOORING_CLEARANCE
}

/* ------------------------------------------------------------------ */
/* Journey timelines (shared by vessels and containers)               */
/* ------------------------------------------------------------------ */

export type StageState = 'done' | 'current' | 'upcoming'

export interface JourneyStage {
  key: string
  label: string
  /** Simulated minute this stage opens. */
  at: number
  state: StageState
  caption: string
}

function buildJourney(
  stages: { key: string; label: string; at: number; caption: string }[],
  t: number,
): JourneyStage[] {
  return stages.map((stage, i) => {
    // A milestone is an instant, so the final stage is treated as done one
    // simulated minute after it opens rather than staying "current" forever.
    const next = stages[i + 1]?.at ?? stage.at + 1
    const state: StageState = t >= next ? 'done' : t >= stage.at ? 'current' : 'upcoming'
    return { ...stage, state }
  })
}

export interface VesselJourney {
  ship: Ship
  stages: JourneyStage[]
  /** 0..1 across the whole record. */
  progress: number
  departureAt: number
  anchored: boolean
}

export function vesselJourney(ship: Ship, t: number): VesselJourney {
  const departureAt = shipDepartureAt(ship)
  const stages = [
    { key: 'approach', label: 'Approach', at: ship.approachStart, caption: 'Channel entry and pilot boarding' },
    { key: 'berth', label: 'Alongside', at: ship.berthedAt, caption: `Mooring at ${ship.berthId ?? 'unallocated berth'}` },
    { key: 'cargo', label: 'Cargo ops', at: ship.loadingStart, caption: `${ship.cargoTEU.toLocaleString('en-US')} TEU service window` },
    { key: 'complete', label: 'Complete', at: ship.completionAt, caption: 'Cargo operations closed out' },
    { key: 'depart', label: 'Cast off', at: departureAt, caption: 'Hull clears the quay' },
  ]
  const span = Math.max(1, departureAt - ship.approachStart)
  return {
    ship,
    stages: buildJourney(stages, t),
    progress: clamp01((t - ship.approachStart) / span),
    departureAt,
    anchored: ship.status === 'Delayed',
  }
}

export interface ContainerJourney {
  container: Container
  status: ContainerStatus
  teu: number
  mode: 'rail' | 'road'
  stages: JourneyStage[]
  /** Minutes from cargo opening to the box starting its transfer, or null. */
  queueMin: number | null
  /** Minutes in the shed so far (yardAt → dispatch or now), or null. */
  dwellMin: number | null
  progress: number
}

export function containerJourney(container: Container, t: number, cargoOpen?: number): ContainerJourney {
  const tl = container.timeline
  const open = cargoOpen ?? tl.loadAt
  const stages = [
    { key: 'queued', label: 'Queued', at: open, caption: 'Vessel opens cargo operations' },
    { key: 'transfer', label: 'Transfer', at: tl.loadAt, caption: 'Quay to yard move starts' },
    { key: 'shed', label: 'In shed', at: tl.yardAt, caption: `Yarded into ${container.warehouseId}` },
    { key: 'dispatch', label: 'Dispatch', at: tl.dispatchAt, caption: container.yardBay.startsWith('R') ? 'Rail departure window' : 'Road departure window' },
    { key: 'delivered', label: 'Delivered', at: tl.deliverAt, caption: 'Departed the terminal' },
  ]

  const queueMin = t > open ? Math.max(0, Math.min(t, tl.loadAt) - open) : null
  const dwellStart = tl.yardAt
  const dwellEnd = t >= tl.dispatchAt ? tl.dispatchAt : t >= dwellStart ? t : null
  const dwellMin = dwellEnd === null ? null : Math.max(0, dwellEnd - dwellStart)

  return {
    container,
    status: containerStatusAt(container, t),
    teu: containerTEU(container),
    mode: container.yardBay.startsWith('R') ? 'rail' : 'road',
    stages: buildJourney(stages, t),
    queueMin,
    dwellMin,
    progress: clamp01((t - open) / Math.max(1, tl.deliverAt - open)),
  }
}

/* ------------------------------------------------------------------ */
/* Ships & docks                                                      */
/* ------------------------------------------------------------------ */

export interface ArrivalQueueEntry {
  ship: Ship
  /** True while held at the anchorage. */
  anchored: boolean
  /** Minutes until the berth window opens (negative once alongside). */
  untilBerth: number
  berth: Berth | null
}

const QUEUE_STATUSES = ['Scheduled', 'Approaching', 'Delayed', 'Arrived']

/** Vessels not yet in cargo operations, ordered anchorage first, then ETA. */
export function arrivalQueue(ships: Ship[], berths: Berth[], t: number): ArrivalQueueEntry[] {
  return ships
    .filter((ship) => QUEUE_STATUSES.includes(ship.status))
    .map((ship) => ({
      ship,
      anchored: ship.status === 'Delayed',
      untilBerth: ship.berthedAt - t,
      berth: berths.find((berth) => berth.id === ship.berthId) ?? null,
    }))
    .sort((a, b) => {
      if (a.anchored !== b.anchored) return a.anchored ? -1 : 1
      return a.ship.berthedAt - b.ship.berthedAt
    })
}

export interface BerthWindow {
  ship: Ship
  /** Cargo window: alongside to cargo completion — the window the berth is booked for. */
  from: number
  to: number
  /** Moment the hull actually clears the quay (completion + clearance, or a cast-off). */
  clearsAt: number
  state: 'current' | 'upcoming' | 'past'
}

/**
 * Berth occupancy windows. The booking window ends at cargo completion, which is
 * when the berth is released (the Phase 3 rule); the hull is listed separately
 * until it is cast off.
 */
export function berthWindows(ships: Ship[], berthId: string, t: number): BerthWindow[] {
  return ships
    .filter((ship) => ship.berthId === berthId)
    .map((ship) => {
      const from = ship.berthedAt
      const to = ship.completionAt
      const state: BerthWindow['state'] = t >= to ? 'past' : t >= from ? 'current' : 'upcoming'
      return { ship, from, to, clearsAt: shipDepartureAt(ship), state }
    })
    .sort((a, b) => a.from - b.from)
}

export interface BerthOption {
  berth: Berth
  eligible: boolean
  reasons: string[]
}

/**
 * Berth compatibility for a manual reassignment.
 *
 * Rules (all applied to live state):
 *  - the berth must not be locked (maintenance / unavailable);
 *  - usable quay length is 92 % of nominal (mooring margins are not modelled);
 *  - vessel draft must not exceed the berth's maximum draft;
 *  - the vessel's [berth, cast-off] window must not overlap another vessel's,
 *    including a fixed clearance buffer.
 */
export function berthOptions(ship: Ship, berths: Berth[], ships: Ship[], t: number): BerthOption[] {
  const from = Math.max(ship.berthedAt, t)
  // Planning uses the full physical occupation (until the hull is cast off),
  // which is stricter than the booked cargo window.
  const to = Math.max(from + 1, shipDepartureAt(ship))

  return berths
    .filter((berth) => berth.id !== ship.berthId)
    .map((berth) => {
      const reasons: string[] = []
      if (berth.status === 'Maintenance' || berth.status === 'Unavailable') {
        reasons.push(`${berth.id} is ${berth.status.toLowerCase()}`)
      }
      const usableLength = Math.round(berth.lengthM * 0.92)
      if (ship.loa > usableLength) {
        reasons.push(`LOA ${ship.loa} m exceeds usable ${usableLength} m`)
      }
      if (ship.loaMaxDraftM > berth.maxDraftM) {
        reasons.push(`Draft ${ship.loaMaxDraftM} m exceeds ${berth.maxDraftM} m`)
      }
      const clash = ships.find((other) => {
        if (other.id === ship.id || other.berthId !== berth.id) return false
        const otherFrom = Math.max(other.berthedAt, Number.NEGATIVE_INFINITY)
        const otherTo = shipDepartureAt(other)
        return from < otherTo + BERTH_WINDOW_BUFFER && otherFrom < to + BERTH_WINDOW_BUFFER
      })
      if (clash) {
        reasons.push(`Window clashes with ${clash.name}`)
      }
      return { berth, eligible: reasons.length === 0, reasons }
    })
}

/** True when a vessel can still be re-berth-ed (not yet in cargo operations). */
export function canReassignBerth(ship: Ship) {
  return ['Scheduled', 'Approaching', 'Delayed'].includes(ship.status)
}

/** True when the vessel can be released from the berth by the operator. */
export function canEndCargo(ship: Ship) {
  return ['Arrived', 'Berthed', 'Loading'].includes(ship.status)
}

/* ------------------------------------------------------------------ */
/* Resources                                                          */
/* ------------------------------------------------------------------ */

export type GantryAction = 'maintenance' | 'return' | 'locked'

export interface GantryDuty {
  crane: Crane
  ship: Ship | null
  duty: string
  action: GantryAction
}

export function gantryRoster(cranes: Crane[], ships: Ship[]): GantryDuty[] {
  return cranes.map((crane) => {
    const ship = crane.assignedShipId ? ships.find((s) => s.id === crane.assignedShipId) ?? null : null
    const duty =
      crane.status === 'Working'
        ? ship
          ? `Hoist cycles · ${ship.name}`
          : 'Hoist cycles'
        : crane.status === 'Maintenance'
          ? 'Workshop window — excluded from observed time'
          : crane.status === 'Failed'
            ? 'Locked out — engineering release required'
            : 'Parked landside · available'
    return {
      crane,
      ship,
      duty,
      action: crane.failed ? 'locked' : crane.maintenance ? 'return' : 'maintenance',
    }
  })
}

export interface TractorDuty {
  truck: Truck
  driver: Driver | null
  duty: string
}

export function truckRoster(trucks: Truck[], drivers: Driver[]): TractorDuty[] {
  return trucks.map((truck) => {
    const driver = truck.driverId ? drivers.find((d) => d.id === truck.driverId) ?? null : null
    const duty = truck.maintenance
      ? 'Workshop — removed from dispatch pool'
      : truck.status === 'Loading'
        ? 'At the berth apron'
        : truck.status === 'In Transit'
          ? 'En route on the road loop'
          : truck.status === 'Assigned'
            ? 'Assigned · staging'
            : 'Available for dispatch'
    return { truck, driver, duty }
  })
}

export interface DriverDuty {
  driver: Driver
  truck: Truck | null
  available: boolean
  blockReason?: string
}

export function driverRoster(drivers: Driver[], trucks: Truck[]): DriverDuty[] {
  return drivers.map((driver) => {
    const truck = driver.assignedVehicleId
      ? trucks.find((v) => v.id === driver.assignedVehicleId) ?? null
      : null
    const available = driver.status === 'On Duty'
    const blockReason = available ? undefined : `Duty status is ${driver.status.toLowerCase()}`
    return { driver, truck, available, blockReason }
  })
}

/** Rules for pairing a driver with a tractor (manual reassignment). */
export function driverBlockReason(driver: Driver, truck: Truck): string | null {
  if (truck.maintenance) return `${truck.id} is withdrawn for service`
  if (driver.status !== 'On Duty') return `${driver.name} is ${driver.status.toLowerCase()}`
  if (driver.assignedVehicleId === truck.id) return null
  return null
}

/* ------------------------------------------------------------------ */
/* Container tracking                                                 */
/* ------------------------------------------------------------------ */

export type StatusFilter = 'all' | ContainerStatus

export interface TrackingFilters {
  query: string
  status: StatusFilter
  priority: 'all' | Container['priority']
  warehouseId: 'all' | string
  shipId: 'all' | string
}

export const EMPTY_FILTERS: TrackingFilters = {
  query: '',
  status: 'all',
  priority: 'all',
  warehouseId: 'all',
  shipId: 'all',
}

export function filterContainers(containers: Container[], filters: TrackingFilters) {
  const needle = filters.query.trim().toLowerCase()
  return containers.filter((container) => {
    if (filters.status !== 'all' && container.status !== filters.status) return false
    if (filters.priority !== 'all' && container.priority !== filters.priority) return false
    if (filters.warehouseId !== 'all' && container.warehouseId !== filters.warehouseId) return false
    if (filters.shipId !== 'all' && container.shipId !== filters.shipId) return false
    if (!needle) return true
    return [container.id, container.booking, container.bl, container.shipId, container.warehouseId, container.yardBay, container.iso]
      .join(' ')
      .toLowerCase()
      .includes(needle)
  })
}

/* ------------------------------------------------------------------ */
/* Warehouse & dispatch                                               */
/* ------------------------------------------------------------------ */

export interface ShedWindow {
  container: Container
  at: number
}

export interface ShedFlow {
  shed: Warehouse
  fill: number
  occupiedTEU: number
  freeTEU: number
  congested: boolean
  /** Boxes that will enter the shed, soonest first. */
  inbound: ShedWindow[]
  /** Boxes currently in the shed, ordered by departure. */
  staging: ShedWindow[]
  stagingTEU: number
  /** Boxes that already left this shed. */
  dispatched: number
  nextInbound: ShedWindow | null
  nextOutbound: ShedWindow | null
}

export function shedFlow(shed: Warehouse, containers: Container[], t: number): ShedFlow {
  const mine = containers.filter((container) => container.warehouseId === shed.id)
  const inbound = mine
    .filter((container) => t < container.timeline.yardAt)
    .map((container) => ({ container, at: container.timeline.yardAt }))
    .sort((a, b) => a.at - b.at)
  const staging = mine
    .filter((container) => t >= container.timeline.yardAt && t < container.timeline.dispatchAt)
    .map((container) => ({ container, at: container.timeline.dispatchAt }))
    .sort((a, b) => a.at - b.at)
  const dispatched = mine.filter((container) => t >= container.timeline.dispatchAt).length
  const fill = shed.capacityTEU === 0 ? 0 : (shed.occupancyTEU / shed.capacityTEU) * 100

  return {
    shed,
    fill,
    occupiedTEU: shed.occupancyTEU,
    freeTEU: Math.max(0, shed.capacityTEU - shed.occupancyTEU),
    congested: fill >= shed.congestionThreshold,
    inbound,
    staging,
    stagingTEU: staging.reduce((sum, row) => sum + containerTEU(row.container), 0),
    dispatched,
    nextInbound: inbound[0] ?? null,
    nextOutbound: staging[0] ?? null,
  }
}

/** All outbound movements across the terminal inside a time window. */
export function dispatchWindows(containers: Container[], t: number, until: number) {
  return containers
    .filter((container) => {
      const at = container.timeline.dispatchAt
      return at > t && at <= until && t >= container.timeline.yardAt
    })
    .map((container) => ({
      container,
      at: container.timeline.dispatchAt,
      mode: (container.yardBay.startsWith('R') ? 'rail' : 'road') as 'rail' | 'road',
    }))
    .sort((a, b) => a.at - b.at)
}

/** Aggregate staged TEU per shed for the header strip. */
export function stagingTotals(sheds: ShedFlow[]) {
  return {
    stagedBoxes: sheds.reduce((sum, shed) => sum + shed.staging.length, 0),
    stagedTEU: sheds.reduce((sum, shed) => sum + shed.stagingTEU, 0),
    inboundBoxes: sheds.reduce((sum, shed) => sum + shed.inbound.length, 0),
    dispatched: sheds.reduce((sum, shed) => sum + shed.dispatched, 0),
  }
}

/** Clamp helper re-exported for pages that draw bar widths. */
export const fillWidth = (value: number) => `${clamp(value, 0, 100).toFixed(1)}%`
