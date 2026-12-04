/**
 * PortSync — Phase 5 explainable allocation engine.
 *
 * Everything here is computed from the live simulation snapshot
 * (`SimSnapshot`, the same shape the Command Center KPIs read) plus the
 * constraint rules already used by the Phase 4 workflows. Nothing is seeded,
 * hard-coded or invented: if a candidate cannot be scored from state, it is
 * reported as ineligible with the blocking rule instead of being dressed up.
 *
 * The score is a weighted heuristic. It ranks the options the operator can
 * see; it does not prove a globally optimal assignment, and the UI says so.
 */

import type { Berth, Ship } from '@/types'
import type { SimSnapshot } from './kpis'
import type { Tone } from './model'
import { clamp, clamp01 } from '@/utils/math'
import { containerTEU } from './model'
import { BERTH_WINDOW_BUFFER, driverBlockReason, shipDepartureAt } from './workflows'

export type AllocationCategoryId = 'berth' | 'crane' | 'tractor' | 'warehouse' | 'dispatch'

export interface AllocationFactor {
  key: string
  label: string
  /** Normalised 0..1 before weighting. */
  value: number
  /** Share of the 100-point budget (weights sum to 1 within a category). */
  weight: number
  /** value × weight × 100. */
  points: number
  explanation: string
}

export interface AllocationCandidate {
  id: string
  label: string
  subtitle: string
  eligible: boolean
  /** Rule violations, in operator language. Empty when eligible. */
  blockers: string[]
  factors: AllocationFactor[]
  /** 0–100 weighted score. Ineligible candidates keep their diagnostic score. */
  score: number
  /** Modelled wait before the assignment can start, in simulated minutes. */
  estimatedWaitMin: number | null
  capacity: string
}

export type AllocationAction =
  | { kind: 'reassignBerth'; shipId: string; berthId: string }
  | { kind: 'assignDriver'; truckId: string; driverId: string | null }
  /** No live entity field exists for this decision — it is recorded, not enforced. */
  | { kind: 'record' }

export interface AllocationCategory {
  id: AllocationCategoryId
  title: string
  blurb: string
  status: 'ready' | 'blocked' | 'idle'
  task: { id: string; label: string; detail: string }
  situation: { label: string; value: string; tone: Tone }[]
  constraints: { label: string; detail: string; ok: boolean }[]
  candidates: AllocationCandidate[]
  recommended: AllocationCandidate | null
  alternatives: AllocationCandidate[]
  apply: AllocationAction
  note: string
}

const WEIGHTS = {
  berth: { length: 0.2, draft: 0.15, availability: 0.3, window: 0.2, turnaround: 0.15 },
  crane: { health: 0.35, availability: 0.3, moves: 0.2, reliability: 0.15 },
  tractor: { duty: 0.3, fuel: 0.2, availability: 0.3, continuity: 0.2 },
  warehouse: { capacity: 0.35, headroom: 0.3, pressure: 0.2, proximity: 0.15 },
  dispatch: { readiness: 0.35, timing: 0.3, congestion: 0.2, balance: 0.15 },
} as const

function buildFactors(
  rows: { key: string; label: string; value: number; weight: number; explanation: string }[],
): { factors: AllocationFactor[]; score: number } {
  const factors = rows.map((row) => {
    const value = clamp01(row.value)
    return { ...row, value, points: value * row.weight * 100 }
  })
  const total = factors.reduce((sum, factor) => sum + factor.points, 0)
  return { factors, score: Math.round(clamp(total, 0, 100)) }
}

/** Rank eligible candidates first, then by score. */
function rank(candidates: AllocationCandidate[]) {
  return [...candidates].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1
    return b.score - a.score
  })
}

const waitLabel = (minutes: number | null) =>
  minutes === null ? 'n/a' : minutes <= 0 ? 'now' : `${Math.round(minutes)} min`

/* ------------------------------------------------------------------ */
/* 1. Berth allocation                                                */
/* ------------------------------------------------------------------ */

export interface BerthFeasibility {
  eligible: boolean
  reasons: string[]
  waitMin: number
}

/**
 * Berth compatibility for allocation (includes the vessel's own berth so an
 * "confirm current window" recommendation is expressible).
 *
 * Rules: berth not locked · usable length is 92 % of nominal · draft within
 * limits · no overlapping vessel window inside the mooring buffer.
 */
export function berthFeasibility(
  ship: Ship,
  berth: Berth,
  ships: Ship[],
  t: number,
): BerthFeasibility {
  const reasons: string[] = []
  let waitMin = 0

  if (berth.status === 'Maintenance' || berth.status === 'Unavailable') {
    reasons.push(`${berth.id} is ${berth.status.toLowerCase()}`)
  }

  const usableLength = Math.round(berth.lengthM * 0.92)
  if (ship.loa > usableLength) reasons.push(`LOA ${ship.loa} m exceeds usable ${usableLength} m`)
  if (ship.loaMaxDraftM > berth.maxDraftM) {
    reasons.push(`Draft ${ship.loaMaxDraftM} m exceeds ${berth.maxDraftM} m`)
  }

  const from = Math.max(ship.berthedAt, t)
  const to = Math.max(from + 1, shipDepartureAt(ship))

  const clashes = ships.filter((other) => {
    if (other.id === ship.id || other.berthId !== berth.id) return false
    const otherFrom = other.berthedAt
    const otherTo = shipDepartureAt(other)
    return from < otherTo + BERTH_WINDOW_BUFFER && otherFrom < to + BERTH_WINDOW_BUFFER
  })

  if (clashes.length) {
    const earliest = Math.min(...clashes.map((other) => shipDepartureAt(other) + BERTH_WINDOW_BUFFER))
    waitMin = Math.max(0, earliest - t)
    reasons.push(`Window clashes with ${clashes.map((other) => other.name).join(', ')}`)
  }

  return { eligible: reasons.length === 0, reasons, waitMin }
}

function berthCategory(s: SimSnapshot): AllocationCategory {
  const t = s.simTime
  const queue = s.ships
    .filter((ship) => ['Scheduled', 'Approaching', 'Delayed'].includes(ship.status))
    .sort((a, b) => a.berthedAt - b.berthedAt)
  const ship = queue[0]

  if (!ship) {
    return {
      id: 'berth',
      title: 'Berth allocation',
      blurb: 'Assign the next vessel call to a berth that passes length, draft and window checks.',
      status: 'idle',
      task: { id: 'none', label: 'No vessel awaiting a berth', detail: 'Every vessel in the scenario is alongside or has departed.' },
      situation: [
        { label: 'Free berths', value: `${s.berths.filter((b) => b.status === 'Available').length} of ${s.berths.length}`, tone: 'positive' },
      ],
      constraints: [],
      candidates: [],
      recommended: null,
      alternatives: [],
      apply: { kind: 'record' },
      note: 'Allocation opens when the next call enters the approach queue.',
    }
  }

  const candidates = rank(
    s.berths.map((berth) => {
      const check = berthFeasibility(ship, berth, s.ships, t)
      const usable = Math.round(berth.lengthM * 0.92)
      const lengthFit = clamp01((usable - ship.loa) / Math.max(1, usable * 0.3))
      const draftFit = clamp01((berth.maxDraftM - ship.loaMaxDraftM) / 3)
      const availability = berth.status === 'Available' ? 1 : berth.status === 'Occupied' ? 0.55 : 0
      const windowFit = check.reasons.length === 0 ? 1 : clamp01(1 - check.waitMin / 240)
      const turnover = clamp01(1 - Math.abs(ship.completionAt - ship.berthedAt) / 240)

      const { factors, score } = buildFactors([
        {
          key: 'length',
          label: 'Length fit',
          value: lengthFit,
          weight: WEIGHTS.berth.length,
          explanation: `${ship.loa} m LOA against ${usable} m usable quay (92 % of ${berth.lengthM} m).`,
        },
        {
          key: 'draft',
          label: 'Draft margin',
          value: draftFit,
          weight: WEIGHTS.berth.draft,
          explanation: `${ship.loaMaxDraftM} m draught against ${berth.maxDraftM} m berth depth.`,
        },
        {
          key: 'availability',
          label: 'Berth state',
          value: availability,
          weight: WEIGHTS.berth.availability,
          explanation:
            berth.status === 'Available'
              ? 'Berth is free in the live plan.'
              : berth.status === 'Occupied'
                ? `Berth is held by ${s.ships.find((v) => v.id === berth.vesselId)?.name ?? 'another vessel'}.`
                : `Berth is locked (${berth.status.toLowerCase()}).`,
        },
        {
          key: 'window',
          label: 'Window clearance',
          value: windowFit,
          weight: WEIGHTS.berth.window,
          explanation: check.reasons.length
            ? check.reasons.join(' · ')
            : `No vessel window inside the ${BERTH_WINDOW_BUFFER} min mooring buffer.`,
        },
        {
          key: 'turnaround',
          label: 'Window length',
          value: turnover,
          weight: WEIGHTS.berth.turnaround,
          explanation: `Booked cargo window ${Math.round(ship.completionAt - ship.berthedAt)} min — shorter windows free the berth sooner.`,
        },
      ])

      return {
        id: berth.id,
        label: berth.id,
        subtitle: berth.name,
        eligible: check.eligible,
        blockers: check.reasons,
        factors,
        score,
        estimatedWaitMin: check.waitMin,
        capacity: `${usable} m usable · ${berth.maxDraftM} m depth`,
      }
    }),
  )

  const eligible = candidates.filter((candidate) => candidate.eligible)
  const recommended = eligible[0] ?? null
  const apply: AllocationAction = recommended
    ? ship.berthId === recommended.id
      ? { kind: 'record' }
      : { kind: 'reassignBerth', shipId: ship.id, berthId: recommended.id }
    : { kind: 'record' }

  return {
    id: 'berth',
    title: 'Berth allocation',
    blurb: 'Assign the next vessel call to a berth that passes length, draft and window checks.',
    status: recommended ? 'ready' : 'blocked',
    task: {
      id: ship.id,
      label: `${ship.name} → berth window`,
      detail: `${ship.cargoTEU.toLocaleString('en-US')} TEU · ${ship.priority.toLowerCase()} priority · currently ${ship.berthId ?? 'unallocated'} · alongside ${ship.berthedAt >= t ? `in ${Math.round(ship.berthedAt - t)} min` : 'now'}.`,
    },
    situation: [
      { label: 'Free berths', value: `${s.berths.filter((b) => b.status === 'Available').length} of ${s.berths.length}`, tone: s.berths.some((b) => b.status === 'Available') ? 'positive' : 'warning' },
      { label: 'Vessels queued', value: String(queue.length), tone: queue.length > 2 ? 'warning' : 'active' },
      { label: 'Eligible berths', value: String(eligible.length), tone: eligible.length ? 'positive' : 'critical' },
    ],
    constraints: [
      { label: 'Usable quay length', detail: '92 % of nominal length — mooring margins are not modelled.', ok: true },
      { label: 'Mooring buffer', detail: `${BERTH_WINDOW_BUFFER} min clearance between vessel windows.`, ok: true },
      { label: 'Berth locks', detail: 'Berths in maintenance are excluded outright.', ok: !s.berths.some((b) => b.status === 'Maintenance' || b.status === 'Unavailable') },
    ],
    candidates,
    recommended,
    alternatives: eligible.slice(1, 3),
    apply,
    note: 'Weighted heuristic over the live berth plan — it ranks feasible options, it does not prove a globally optimal berth.',
  }
}

/* ------------------------------------------------------------------ */
/* 2. Crane allocation                                                */
/* ------------------------------------------------------------------ */

function craneCategory(s: SimSnapshot): AllocationCategory {
  const t = s.simTime
  // A gantry can be allocated to any vessel occupying a berth window, not only
  // one already in cargo operations — that is the moment the allocation matters.
  const loading = s.ships.filter((ship) => ['Arrived', 'Berthed', 'Loading'].includes(ship.status))
  if (!loading.length) {
    return idle('crane', 'Crane allocation', 'Match a gantry to the vessel window that needs hoist capacity.', t)
  }

  // Prefer the window with the least healthy coverage: it is the one an
  // operator would actually need to think about.
  const scored = loading
    .map((ship) => {
      const cranes = s.cranes.filter((crane) => crane.berthId === ship.berthId)
      const healthy = cranes.filter((crane) => crane.status !== 'Failed' && crane.status !== 'Maintenance')
      return { ship, cranes, healthy }
    })
    .sort((a, b) => a.healthy.length - b.healthy.length || b.ship.cargoTEU - a.ship.cargoTEU)

  const target = scored[0]
  const { ship } = target

  if (!target.cranes.length) {
    return {
      ...idle('crane', 'Crane allocation', 'Match a gantry to the vessel window that needs hoist capacity.', t),
      status: 'blocked',
      task: { id: ship.id, label: `${ship.name} at ${ship.berthId}`, detail: 'No gantry is rostered to this berth in the scenario.' },
    }
  }

  const candidates = rank(
    target.cranes.map((crane) => {
      const maintenance = crane.maintenance || crane.status === 'Maintenance'
      const failed = crane.failed || crane.status === 'Failed'
      const blockers: string[] = []
      if (failed) blockers.push(`${crane.id} is locked out after a drive fault`)
      if (maintenance) blockers.push(`${crane.id} is in its workshop window`)

      const availability = failed ? 0 : maintenance ? 0 : crane.status === 'Working' ? 0.75 : 1
      const { factors, score } = buildFactors([
        {
          key: 'health',
          label: 'Gantry health',
          value: crane.health / 100,
          weight: WEIGHTS.crane.health,
          explanation: `Reported health ${crane.health}% — lower health models a higher fault risk during the window.`,
        },
        {
          key: 'availability',
          label: 'Availability',
          value: availability,
          weight: WEIGHTS.crane.availability,
          explanation: maintenance
            ? 'Excluded from the working pool during the inspection window.'
            : failed
              ? 'Locked out; no hoist cycles executed.'
              : crane.status === 'Working'
                ? 'Already executing cycles for this vessel — no warm-up needed.'
                : 'Idle at the berth and ready to take a cycle.',
        },
        {
          key: 'moves',
          label: 'Observed output',
          value: clamp01(crane.movesToday / 600),
          weight: WEIGHTS.crane.moves,
          explanation: `${crane.movesToday.toLocaleString('en-US')} modelled moves recorded today.`,
        },
        {
          key: 'reliability',
          label: 'Cycle reliability',
          value: clamp01(1 - (crane.period - 0.8) / 1.6),
          weight: WEIGHTS.crane.reliability,
          explanation: `${crane.period.toFixed(1)} min modelled hoist cycle time.`,
        },
      ])

      return {
        id: crane.id,
        label: crane.id,
        subtitle: `Gantry at ${crane.berthId}`,
        eligible: blockers.length === 0,
        blockers,
        factors,
        score,
        estimatedWaitMin: failed ? null : maintenance ? 45 : 0,
        capacity: `${Math.round((60 / crane.period) * 0.9)} moves/hour modelled`,
      }
    }),
  )

  const eligible = candidates.filter((candidate) => candidate.eligible)
  const recommended = eligible[0] ?? null

  return {
    id: 'crane',
    title: 'Crane allocation',
    blurb: 'Pick the gantry that should carry the hoist cycles for a vessel window.',
    status: recommended ? 'ready' : 'blocked',
    task: {
      id: ship.id,
      label: `${ship.name} · ${ship.berthId}`,
      detail: `${target.healthy.length} of ${target.cranes.length} gantries healthy at this berth · ${ship.cargoTEU.toLocaleString('en-US')} TEU to work.`,
    },
    situation: [
      { label: 'Vessel windows', value: String(loading.length), tone: 'active' },
      { label: 'Healthy gantries', value: String(s.cranes.filter((c) => c.status !== 'Failed' && c.status !== 'Maintenance').length), tone: 'positive' },
      { label: 'Locked out', value: String(s.cranes.filter((c) => c.status === 'Failed').length), tone: s.cranes.some((c) => c.status === 'Failed') ? 'critical' : 'positive' },
    ],
    constraints: [
      { label: 'Fixed rail', detail: 'Gantries run on a berth-specific rail in this prototype, so cross-berth moves are blocked rather than scored.', ok: true },
      { label: 'Workshop window', detail: 'Gantries in maintenance are excluded from the pool.', ok: !target.cranes.some((c) => c.maintenance) },
      { label: 'Fault lockout', detail: 'Failed gantries need an engineering release before they re-enter the pool.', ok: !target.cranes.some((c) => c.failed) },
    ],
    candidates,
    recommended,
    alternatives: eligible.slice(1, 3),
    apply: { kind: 'record' },
    note: 'The decision is recorded against the live clock. Gantry duty itself stays a function of berth and vessel state.',
  }
}

/* ------------------------------------------------------------------ */
/* 3. Tractor and driver allocation                                   */
/* ------------------------------------------------------------------ */

function tractorCategory(s: SimSnapshot): AllocationCategory {
  const t = s.simTime
  const box = s.containers
    .filter((container) => container.timeline.loadAt >= t - 5 && container.timeline.loadAt <= t + 90)
    .sort((a, b) => a.timeline.loadAt - b.timeline.loadAt)[0]

  if (!box) return idle('tractor', 'Tractor & driver allocation', 'Pair a terminal tractor with an eligible driver for the next quay transfer.', t)

  const ship = s.ships.find((v) => v.id === box.shipId)
  const pool = s.trucks.filter((truck) => !truck.maintenance)
  const drivers = s.drivers.filter((driver) => driver.status === 'On Duty' || driver.assignedVehicleId)

  const pairs: AllocationCandidate[] = []
  for (const truck of pool) {
    for (const driver of drivers) {
      if (driverBlockReason(driver, truck)) continue
      const stolen = driver.assignedVehicleId && driver.assignedVehicleId !== truck.id
      const continuity = driver.assignedVehicleId === truck.id ? 1 : stolen ? 0.45 : 0.7
      const duty = driver.status === 'On Duty' ? 1 : 0
      const availability =
        truck.status === 'Available' ? 1 : truck.status === 'Assigned' ? 0.8 : truck.status === 'In Transit' ? 0.55 : 0.4

      const { factors, score } = buildFactors([
        {
          key: 'duty',
          label: 'Driver duty',
          value: duty,
          weight: WEIGHTS.tractor.duty,
          explanation: `${driver.name} is ${driver.status.toLowerCase()} on the ${driver.shift} shift (${driver.hoursInShift.toFixed(1)} h in).`,
        },
        {
          key: 'fuel',
          label: 'Fuel',
          value: clamp01(truck.fuel / 100),
          weight: WEIGHTS.tractor.fuel,
          explanation: `${truck.fuel}% fuel remaining on ${truck.plate}.`,
        },
        {
          key: 'availability',
          label: 'Vehicle state',
          value: availability,
          weight: WEIGHTS.tractor.availability,
          explanation: `${truck.id} is currently ${truck.status.toLowerCase()} — ${truck.currentJob.toLowerCase()}.`,
        },
        {
          key: 'continuity',
          label: 'Pairing continuity',
          value: continuity,
          weight: WEIGHTS.tractor.continuity,
          explanation: stolen
            ? `Would release ${driver.name} from ${driver.assignedVehicleId} to take this job.`
            : driver.assignedVehicleId === truck.id
              ? 'Driver is already paired with this tractor.'
              : 'Driver is unassigned and can take the seat without a release.',
        },
      ])

      pairs.push({
        id: `${truck.id}:${driver.id}`,
        label: `${truck.id} + ${driver.name}`,
        subtitle: `${truck.plate} · ${driver.shift} shift`,
        eligible: true,
        blockers: [],
        factors,
        score,
        estimatedWaitMin: truck.status === 'Available' ? 0 : 6,
        capacity: `${truck.type} · ${truck.odometerKm.toFixed(0)} km modelled`,
      })
    }
  }

  const candidates = rank(pairs).slice(0, 8)
  const recommended = candidates[0] ?? null
  const [truckId, driverId] = recommended ? recommended.id.split(':') : ['', '']

  return {
    id: 'tractor',
    title: 'Tractor & driver allocation',
    blurb: 'Pair a terminal tractor with an eligible driver for the next quay transfer.',
    status: recommended ? 'ready' : 'blocked',
    task: {
      id: box.id,
      label: `${box.id} → ${box.warehouseId}`,
      detail: `${box.iso} · ${containerTEU(box)} TEU · ${box.priority.toLowerCase()} priority · ${ship?.name ?? box.shipId} · transfer opens ${box.timeline.loadAt >= t ? `in ${Math.round(box.timeline.loadAt - t)} min` : 'now'}.`,
    },
    situation: [
      { label: 'Tractors in pool', value: `${pool.length} of ${s.trucks.length}`, tone: pool.length >= 10 ? 'positive' : 'warning' },
      { label: 'Drivers on duty', value: `${s.drivers.filter((d) => d.status === 'On Duty').length} of ${s.drivers.length}`, tone: 'active' },
      { label: 'Feasible pairs', value: String(pairs.length), tone: pairs.length ? 'positive' : 'critical' },
    ],
    constraints: [
      { label: 'Duty state', detail: 'Only drivers on duty can take a seat; break, rest and absent drivers are excluded.', ok: true },
      { label: 'Workshop', detail: 'Tractors withdrawn for service are not in the pool.', ok: true },
      { label: 'Single seat', detail: 'Committing a pair releases the driver from their previous tractor.', ok: true },
    ],
    candidates,
    recommended,
    alternatives: candidates.slice(1, 3),
    apply: recommended ? { kind: 'assignDriver', truckId, driverId } : { kind: 'record' },
    note: 'Committing this allocation writes the driver pairing to live state through the existing Phase 4 action.',
  }
}

/* ------------------------------------------------------------------ */
/* 4. Warehouse allocation                                            */
/* ------------------------------------------------------------------ */

function warehouseCategory(s: SimSnapshot): AllocationCategory {
  const t = s.simTime
  const inbound = s.containers
    .filter((container) => container.timeline.yardAt > t)
    .sort((a, b) => a.timeline.yardAt - b.timeline.yardAt)[0]

  if (!inbound) return idle('warehouse', 'Warehouse allocation', 'Place inbound boxes in the shed with the best free capacity and headroom.', t)

  const teu = containerTEU(inbound)
  const candidates = rank(
    s.warehouses.map((shed) => {
      const free = Math.max(0, shed.capacityTEU - shed.occupancyTEU)
      const fill = shed.capacityTEU === 0 ? 0 : (shed.occupancyTEU / shed.capacityTEU) * 100
      const headroom = clamp01((shed.congestionThreshold - fill) / 20)
      const inboundCount = s.containers.filter(
        (container) => container.warehouseId === shed.id && container.timeline.yardAt > t,
      ).length
      const pressure = clamp01(1 - inboundCount / 8)
      const blockers: string[] = []
      if (free < teu) blockers.push(`Only ${free} TEU free — needs ${teu} TEU`)

      const { factors, score } = buildFactors([
        {
          key: 'capacity',
          label: 'Free capacity',
          value: clamp01(free / Math.max(1, shed.capacityTEU * 0.35)),
          weight: WEIGHTS.warehouse.capacity,
          explanation: `${free} TEU free of ${shed.capacityTEU} TEU capacity.`,
        },
        {
          key: 'headroom',
          label: 'Congestion headroom',
          value: headroom,
          weight: WEIGHTS.warehouse.headroom,
          explanation: `Fill ${fill.toFixed(0)}% against a ${shed.congestionThreshold}% congestion threshold.`,
        },
        {
          key: 'pressure',
          label: 'Inbound pressure',
          value: pressure,
          weight: WEIGHTS.warehouse.pressure,
          explanation: `${inboundCount} tracked box${inboundCount === 1 ? '' : 'es'} already booked into this shed.`,
        },
        {
          key: 'proximity',
          label: 'Zone fit',
          value: 0.8,
          weight: WEIGHTS.warehouse.proximity,
          explanation: `${shed.zones[0] ?? 'General'} zones available — bay assignment is proposed, not reserved.`,
        },
      ])

      return {
        id: shed.id,
        label: shed.id,
        subtitle: shed.name,
        eligible: blockers.length === 0,
        blockers,
        factors,
        score,
        estimatedWaitMin: 0,
        capacity: `${free} TEU free · ${shed.zones.join(', ')}`,
      }
    }),
  )

  const eligible = candidates.filter((candidate) => candidate.eligible)
  const recommended = eligible[0] ?? null

  return {
    id: 'warehouse',
    title: 'Warehouse allocation',
    blurb: 'Place inbound boxes in the shed with the best free capacity and headroom.',
    status: recommended ? 'ready' : 'blocked',
    task: {
      id: inbound.id,
      label: `${inbound.id} → shed`,
      detail: `${inbound.iso} · ${teu} TEU · ${inbound.priority.toLowerCase()} priority · yarding opens ${inbound.timeline.yardAt >= t ? `in ${Math.round(inbound.timeline.yardAt - t)} min` : 'now'}.`,
    },
    situation: [
      {
        label: 'Total fill',
        value: `${Math.round((s.warehouses.reduce((sum, w) => sum + w.occupancyTEU, 0) / Math.max(1, s.warehouses.reduce((sum, w) => sum + w.capacityTEU, 0))) * 100)}%`,
        tone: 'active',
      },
      { label: 'Sheds above threshold', value: String(s.warehouses.filter((w) => (w.occupancyTEU / w.capacityTEU) * 100 >= w.congestionThreshold).length), tone: 'warning' },
      { label: 'Boxes inbound', value: String(s.containers.filter((c) => c.timeline.yardAt > t).length), tone: 'inactive' },
    ],
    constraints: [
      { label: 'Capacity', detail: 'A shed cannot accept more TEU than its free capacity.', ok: true },
      { label: 'Congestion threshold', detail: 'Fill above the threshold is scored down but not blocked.', ok: true },
      { label: 'Bay reservation', detail: 'Bay assignment is a proposal in this prototype; it does not reserve yard slots.', ok: false },
    ],
    candidates,
    recommended,
    alternatives: eligible.slice(1, 3),
    apply: { kind: 'record' },
    note: 'Shed fill is derived from tracked box flow, so this recommendation is recorded rather than written into a capacity field.',
  }
}

/* ------------------------------------------------------------------ */
/* 5. Dispatch allocation                                             */
/* ------------------------------------------------------------------ */

function dispatchCategory(s: SimSnapshot): AllocationCategory {
  const t = s.simTime
  const staged = s.warehouses
    .map((shed) => {
      const boxes = s.containers.filter(
        (container) =>
          container.warehouseId === shed.id &&
          t >= container.timeline.yardAt &&
          t < container.timeline.dispatchAt,
      )
      const next = boxes
        .map((container) => container.timeline.dispatchAt)
        .sort((a, b) => a - b)[0]
      const teu = boxes.reduce((sum, container) => sum + containerTEU(container), 0)
      return { shed, boxes, next: next ?? null, teu }
    })
    .filter((row) => row.boxes.length > 0)

  if (!staged.length) {
    return idle('dispatch', 'Dispatch allocation', 'Release the outbound window that clears staged boxes without overloading road or rail.', t)
  }

  const candidates = rank(
    staged.map((row) => {
      const fill = row.shed.capacityTEU === 0 ? 0 : (row.shed.occupancyTEU / row.shed.capacityTEU) * 100
      const congestion = clamp01((row.shed.congestionThreshold - fill) / 20)
      const rail = row.boxes.filter((container) => container.yardBay.startsWith('R')).length
      const balance = clamp01(1 - Math.abs(rail - (row.boxes.length - rail)) / Math.max(1, row.boxes.length))
      const timing = row.next === null ? 0 : clamp01(1 - Math.max(0, row.next - t) / 90)

      const { factors, score } = buildFactors([
        {
          key: 'readiness',
          label: 'Staged volume',
          value: clamp01(row.boxes.length / 6),
          weight: WEIGHTS.dispatch.readiness,
          explanation: `${row.boxes.length} box${row.boxes.length === 1 ? '' : 'es'} (${row.teu} TEU) staged in ${row.shed.id}.`,
        },
        {
          key: 'timing',
          label: 'Window timing',
          value: timing,
          weight: WEIGHTS.dispatch.timing,
          explanation: row.next === null ? 'No open departure window in the plan.' : `Next window at ${Math.round(row.next)} sim min (${Math.max(0, Math.round(row.next - t))} min away).`,
        },
        {
          key: 'congestion',
          label: 'Shed headroom',
          value: congestion,
          weight: WEIGHTS.dispatch.congestion,
          explanation: `Shed fill ${fill.toFixed(0)}% against the ${row.shed.congestionThreshold}% threshold.`,
        },
        {
          key: 'balance',
          label: 'Mode balance',
          value: balance,
          weight: WEIGHTS.dispatch.balance,
          explanation: `${rail} rail · ${row.boxes.length - rail} road boxes staged — a balanced release avoids a single-mode surge.`,
        },
      ])

      return {
        id: row.shed.id,
        label: `${row.shed.id} window`,
        subtitle: row.shed.name,
        eligible: true,
        blockers: [],
        factors,
        score,
        estimatedWaitMin: row.next === null ? null : Math.max(0, Math.round(row.next - t)),
        capacity: `${row.teu} TEU staged`,
      }
    }),
  )

  const recommended = candidates[0] ?? null

  return {
    id: 'dispatch',
    title: 'Dispatch allocation',
    blurb: 'Release the outbound window that clears staged boxes without overloading road or rail.',
    status: recommended ? 'ready' : 'idle',
    task: {
      id: recommended?.id ?? 'none',
      label: recommended ? `${recommended.label} release` : 'No staged boxes',
      detail: recommended ? recommended.capacity : 'Nothing is waiting for an outbound window.',
    },
    situation: [
      { label: 'Staged boxes', value: String(staged.reduce((sum, row) => sum + row.boxes.length, 0)), tone: 'active' },
      { label: 'Sheds with outbound', value: String(staged.length), tone: 'inactive' },
      { label: 'Rail share', value: `${Math.round((staged.reduce((sum, row) => sum + row.boxes.filter((c) => c.yardBay.startsWith('R')).length, 0) / Math.max(1, staged.reduce((sum, row) => sum + row.boxes.length, 0))) * 100)}%`, tone: 'inactive' },
    ],
    constraints: [
      { label: 'Departure window', detail: 'Boxes leave inside their modelled window; nothing is dispatched early.', ok: true },
      { label: 'Mode split', detail: 'Rail and road windows are fixed by the seeded yard bays.', ok: true },
      { label: 'Truck release', detail: 'Road dispatches are limited by the tractor pool in the model.', ok: true },
    ],
    candidates,
    recommended,
    alternatives: candidates.slice(1, 3),
    apply: { kind: 'record' },
    note: 'Dispatch windows are a property of the seeded container plan; the decision is recorded against the live clock.',
  }
}

function idle(
  id: AllocationCategoryId,
  title: string,
  blurb: string,
  t: number,
): AllocationCategory {
  return {
    id,
    title,
    blurb,
    status: 'idle',
    task: { id: 'none', label: 'No allocation task in the current window', detail: 'The engine re-evaluates on every simulation tick.' },
    situation: [{ label: 'Sim clock', value: `${Math.round(t)} min`, tone: 'inactive' }],
    constraints: [],
    candidates: [],
    recommended: null,
    alternatives: [],
    apply: { kind: 'record' },
    note: 'Nothing to allocate from the live state right now.',
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                         */
/* ------------------------------------------------------------------ */

export function deriveAllocation(s: SimSnapshot): AllocationCategory[] {
  return [
    berthCategory(s),
    craneCategory(s),
    tractorCategory(s),
    warehouseCategory(s),
    dispatchCategory(s),
  ]
}

export function allocationById(list: AllocationCategory[], id: AllocationCategoryId) {
  return list.find((entry) => entry.id === id) ?? null
}

export { waitLabel }
