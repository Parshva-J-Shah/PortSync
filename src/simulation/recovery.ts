/**
 * PortSync — Phase 6 self-healing engine.
 *
 * A disruption is injected into the SAME entity fields the Phase 4 workflows
 * use, so the twin, KPIs and charts react to it. Impact, recovery options and
 * projections are then derived from that live snapshot — never from stored
 * history or invented numbers.
 *
 * Projections are labelled estimates: they re-run the existing KPI formulas on
 * a hypothetical snapshot with the recovery applied. They are not measured
 * outcomes and they never promise a guaranteed recovery.
 */

import type { Berth, Container, Crane, Driver, Ship, Truck } from '@/types'
import {
  MOVES_PER_CRANE_MINUTE,
  TEU_PER_MOVE,
  avgContainerWait,
  avgTurnaround,
  craneUtilisation,
  emptyAccrual,
  healthScore,
  warehouseOccupancy,
  type KpiValues,
  type SimSnapshot,
} from './kpis'
import { containerTEU, containerStatusAt } from './model'
import { berthFeasibility, type AllocationCandidate } from './allocation'
import { canReassignBerth } from './workflows'
import { deriveEntities } from '@/store/usePortStore'
import { clamp01 } from '@/utils/math'

/* ------------------------------------------------------------------ */
/* Catalogue                                                          */
/* ------------------------------------------------------------------ */

export type DisruptionType =
  | 'crane_failure'
  | 'tractor_breakdown'
  | 'driver_unavailable'
  | 'berth_unavailable'
  | 'vessel_delay'
  | 'warehouse_overflow'
  | 'dispatch_delay'
  | 'severe_weather'

export type DisruptionTargetKind = 'crane' | 'truck' | 'driver' | 'berth' | 'ship' | 'warehouse' | 'none'

export interface DisruptionSpec {
  kind: DisruptionType
  label: string
  summary: string
  targetKind: DisruptionTargetKind
  /** Suggested hold for the delay-style disruptions (simulated minutes). */
  defaultMinutes?: number
}

export const DISRUPTIONS: DisruptionSpec[] = [
  {
    kind: 'crane_failure',
    label: 'Crane breakdown',
    summary: 'A gantry drops out of the working pool mid-window.',
    targetKind: 'crane',
  },
  {
    kind: 'tractor_breakdown',
    label: 'Tractor breakdown',
    summary: 'A terminal tractor leaves the dispatch pool for the workshop.',
    targetKind: 'truck',
  },
  {
    kind: 'driver_unavailable',
    label: 'Driver unavailable',
    summary: 'A driver goes off duty and releases their seat.',
    targetKind: 'driver',
  },
  {
    kind: 'berth_unavailable',
    label: 'Berth unavailable',
    summary: 'A berth is withdrawn from the allocation pool.',
    targetKind: 'berth',
  },
  {
    kind: 'vessel_delay',
    label: 'Vessel arrival delay',
    summary: 'An inbound vessel is held at the anchorage.',
    targetKind: 'ship',
    defaultMinutes: 30,
  },
  {
    kind: 'warehouse_overflow',
    label: 'Warehouse capacity exceeded',
    summary: 'A shed passes its congestion threshold during an inbound surge.',
    targetKind: 'warehouse',
  },
  {
    kind: 'dispatch_delay',
    label: 'Dispatch delay',
    summary: 'An outbound window slips, holding staged boxes in the shed.',
    targetKind: 'warehouse',
    defaultMinutes: 25,
  },
  {
    kind: 'severe_weather',
    label: 'Severe weather',
    summary: 'Quay operations are suspended and arrivals are held offshore.',
    targetKind: 'none',
    defaultMinutes: 20,
  },
]

export const DISRUPTION_BY_KIND: Record<DisruptionType, DisruptionSpec> = DISRUPTIONS.reduce(
  (acc, spec) => {
    acc[spec.kind] = spec
    return acc
  },
  {} as Record<DisruptionType, DisruptionSpec>,
)

export interface DisruptionRecord {
  id: string
  kind: DisruptionType
  label: string
  targetId: string | null
  /** Pre-injection tractor paired to an unavailable driver (retained after seat release). */
  affectedTruckId?: string | null
  minutes: number
  appliedAt: number
  /** KPI snapshot captured immediately before the injection — the original plan. */
  baseline: KpiValues
  note: string
}

/* ------------------------------------------------------------------ */
/* Impact analysis                                                    */
/* ------------------------------------------------------------------ */

export interface ImpactAnalysis {
  headline: string
  affectedVessel: Ship | null
  affectedBerth: Berth | null
  cranes: Crane[]
  tractors: Truck[]
  drivers: Driver[]
  containers: Container[]
  bottlenecks: { label: string; detail: string; severity: 'critical' | 'warning' }[]
  /** Modelled minutes of work displaced by the disruption. */
  estimatedDelayMin: number | null
  delayBasis: string
  unaffected: string[]
}

function vesselsAtBerth(s: SimSnapshot, berthId: string) {
  return s.ships.filter(
    (ship) => ship.berthId === berthId && ['Arrived', 'Berthed', 'Loading'].includes(ship.status),
  )
}

function containersOf(s: SimSnapshot, shipIds: string[]) {
  return s.containers.filter((container) => shipIds.includes(container.shipId))
}

/**
 * Modelled extra minutes for a vessel's remaining cargo when gantry coverage
 * drops. Remaining work scales by (full coverage ÷ remaining coverage), so the
 * displaced time is `remaining × (full / left − 1)`. An estimate, not a promise.
 */
function modelledClearance(ship: Ship, berthCranes: Crane[], lostIds: string[], t: number) {
  const full = berthCranes.length
  const left = berthCranes.filter(
    (crane) => !lostIds.includes(crane.id) && crane.status !== 'Failed' && crane.status !== 'Maintenance',
  ).length
  const remaining = Math.max(0, ship.completionAt - Math.max(t, ship.loadingStart))
  if (!full || !left) return { minutes: Math.round(remaining), cranes: left, stalled: true }
  return { minutes: Math.round(remaining * (full / left - 1)), cranes: left, stalled: false }
}

export function analyseImpact(s: SimSnapshot, d: DisruptionRecord): ImpactAnalysis {
  const t = s.simTime
  const empty: ImpactAnalysis = {
    headline: 'No active disruption',
    affectedVessel: null,
    affectedBerth: null,
    cranes: [],
    tractors: [],
    drivers: [],
    containers: [],
    bottlenecks: [],
    estimatedDelayMin: null,
    delayBasis: '',
    unaffected: [],
  }

  switch (d.kind) {
    case 'crane_failure': {
      const crane = s.cranes.find((c) => c.id === d.targetId)
      if (!crane) return empty
      const berth = s.berths.find((b) => b.id === crane.berthId) ?? null
      const vessels = vesselsAtBerth(s, crane.berthId)
      const ship = vessels[0] ?? null
      const berthCranes = s.cranes.filter((c) => c.berthId === crane.berthId)
      const clearance = ship ? modelledClearance(ship, berthCranes, [crane.id], t) : null
      const boxes = ship ? containersOf(s, [ship.id]) : []
      return {
        headline: `${crane.id} out of service at ${crane.berthId}`,
        affectedVessel: ship,
        affectedBerth: berth,
        cranes: [crane],
        tractors: s.trucks.filter((truck) => ['Assigned', 'Loading', 'In Transit'].includes(truck.status)).slice(0, 3),
        drivers: s.drivers.filter((driver) => driver.assignedVehicleId).slice(0, 3),
        containers: boxes.slice(0, 12),
        bottlenecks: [
          {
            label: `${crane.berthId} lost ${Math.round(100 / berthCranes.length)}% of its gantry capacity`,
            detail: `${berthCranes.length - 1} of ${berthCranes.length} gantries remain available at this berth while ${crane.id} is locked out.`,
            severity: berthCranes.length <= 1 ? 'critical' : 'warning',
          },
          {
            label: 'Quay-to-yard cycle extends',
            detail: ship
              ? `${ship.name} has ${Math.max(0, Math.round(ship.completionAt - t))} min of planned cargo window left; fewer gantries means the same boxes take longer.`
              : 'No vessel is alongside this berth in the current window.',
            severity: 'warning',
          },
        ],
        estimatedDelayMin: clearance ? clearance.minutes : null,
        delayBasis: clearance
          ? clearance.stalled
            ? 'Modelled: no healthy gantry remains at this berth, so the remaining cargo window cannot progress. An estimate.'
            : `Modelled: remaining cargo work is re-spread across ${clearance.cranes} healthy gant${clearance.cranes === 1 ? 'y' : 'ies'} (${MOVES_PER_CRANE_MINUTE} moves/min per gantry), adding ≈${clearance.minutes} min. An estimate, not a measured outcome.`
          : 'No cargo window is open at this berth, so no clearance estimate is produced.',
        unaffected: s.cranes.filter((c) => c.berthId !== crane.berthId).map((c) => c.id),
      }
    }

    case 'tractor_breakdown': {
      const truck = s.trucks.find((v) => v.id === d.targetId)
      if (!truck) return empty
      const boxes = s.containers.filter((container) => container.truckId === truck.id)
      const ship = boxes.length ? s.ships.find((v) => v.id === boxes[0].shipId) ?? null : null
      return {
        headline: `${truck.id} withdrawn from the dispatch pool`,
        affectedVessel: ship,
        affectedBerth: ship ? s.berths.find((b) => b.id === ship.berthId) ?? null : null,
        cranes: s.cranes.filter((c) => c.status === 'Working').slice(0, 2),
        tractors: [truck],
        drivers: s.drivers.filter((driver) => driver.id === truck.driverId),
        containers: boxes,
        bottlenecks: [
          {
            label: `${boxes.length} tracked box${boxes.length === 1 ? '' : 'es'} lost their carrier`,
            detail: boxes.length
              ? `${boxes.map((b) => b.id).slice(0, 4).join(', ')}${boxes.length > 4 ? '…' : ''} must be re-paired before the next yard move.`
              : 'No tracked box is currently assigned to this unit.',
            severity: boxes.length ? 'warning' : 'critical',
          },
          {
            label: 'Driver released to the roster',
            detail: truck.driverId
              ? `${s.drivers.find((dr) => dr.id === truck.driverId)?.name ?? truck.driverId} is free to take another tractor.`
              : 'This unit was running without a driver pairing.',
            severity: 'warning',
          },
        ],
        estimatedDelayMin: boxes.length * 6,
        delayBasis: `Modelled: six simulated minutes of transfer time per displaced box (${boxes.length} box${boxes.length === 1 ? '' : 'es'}). An estimate.`,
        unaffected: s.trucks.filter((v) => v.id !== truck.id && !v.maintenance).map((v) => v.id).slice(0, 8),
      }
    }

    case 'driver_unavailable': {
      const driver = s.drivers.find((dr) => dr.id === d.targetId)
      if (!driver) return empty
      const truckId = d.affectedTruckId ?? driver.assignedVehicleId
      const truck =
        (truckId ? s.trucks.find((v) => v.id === truckId) : null) ??
        s.trucks.find((v) => !v.maintenance && !v.driverId) ??
        null
      const boxes = truck ? s.containers.filter((container) => container.truckId === truck.id) : []
      return {
        headline: `${driver.name} off duty${truck ? ` · ${truck.id} unseated` : ''}`,
        affectedVessel: boxes.length ? s.ships.find((v) => v.id === boxes[0].shipId) ?? null : null,
        affectedBerth: null,
        cranes: [],
        tractors: truck ? [truck] : [],
        drivers: [driver],
        containers: boxes,
        bottlenecks: [
          {
            label: truck ? `${truck.id} has no driver` : 'Seat released',
            detail: truck
              ? `${truck.plate} stays in the pool but cannot move until another on-duty driver is paired.`
              : 'No tractor was paired with this driver.',
            severity: truck ? 'warning' : 'critical',
          },
          {
            label: 'Roster coverage reduced',
            detail: `${s.drivers.filter((dr) => dr.status === 'On Duty').length} of ${s.drivers.length} drivers remain on duty.`,
            severity: 'warning',
          },
        ],
        estimatedDelayMin: boxes.length * 6,
        delayBasis: `Modelled: six simulated minutes of transfer time per displaced box (${boxes.length}). An estimate.`,
        unaffected: s.drivers.filter((dr) => dr.id !== driver.id && dr.status === 'On Duty').map((dr) => dr.name),
      }
    }

    case 'berth_unavailable': {
      const berth = s.berths.find((b) => b.id === d.targetId)
      if (!berth) return empty
      const vessels = vesselsAtBerth(s, berth.id)
      const booked = s.ships.find(
        (sh) => sh.berthId === berth.id && ['Scheduled', 'Approaching', 'Delayed'].includes(sh.status),
      )
      const ship = vessels[0] ?? booked ?? null
      const cranes = s.cranes.filter((c) => c.berthId === berth.id)
      return {
        headline: `${berth.id} withdrawn from the allocation pool`,
        affectedVessel: ship,
        affectedBerth: berth,
        cranes,
        tractors: [],
        drivers: [],
        containers: ship ? containersOf(s, [ship.id]).slice(0, 12) : [],
        bottlenecks: [
          {
            label: `${cranes.length} gantr${cranes.length === 1 ? 'y' : 'ies'} without a berth window`,
            detail: cranes.map((c) => c.id).join(', ') || 'No gantry is rostered to this berth.',
            severity: 'critical',
          },
          {
            label: ship ? `${ship.name} needs a new window` : 'No vessel alongside',
            detail: ship
              ? `${ship.cargoTEU.toLocaleString('en-US')} TEU of planned cargo has no berth until the window is re-planned.`
              : 'The berth was already clear when it was withdrawn.',
            severity: ship ? 'critical' : 'warning',
          },
        ],
        estimatedDelayMin: ship ? Math.max(0, Math.round(ship.completionAt - Math.max(t, ship.loadingStart))) : null,
        delayBasis: ship
          ? 'Modelled: the remaining cargo window cannot start until the berth reopens or the vessel is re-berth-ed. An estimate.'
          : 'No cargo window is affected.',
        unaffected: s.berths.filter((b) => b.id !== berth.id && b.status === 'Available').map((b) => b.id),
      }
    }

    case 'vessel_delay': {
      const ship = s.ships.find((v) => v.id === d.targetId)
      if (!ship) return empty
      return {
        headline: `${ship.name} holding for ${d.minutes} min`,
        affectedVessel: ship,
        affectedBerth: ship.berthId ? s.berths.find((b) => b.id === ship.berthId) ?? null : null,
        cranes: s.cranes.filter((c) => c.berthId === ship.berthId).slice(0, 2),
        tractors: [],
        drivers: [],
        containers: containersOf(s, [ship.id]).slice(0, 12),
        bottlenecks: [
          {
            label: 'Berth window pushed back',
            detail: `${ship.berthId ?? 'Unallocated'} stays reserved while the hull holds at the anchorage; the next vessel in the plan inherits the slip.`,
            severity: ship.priority === 'Critical' ? 'critical' : 'warning',
          },
          {
            label: 'Cargo queue builds',
            detail: `${containersOf(s, [ship.id]).length} tracked boxes cannot start their transfer until cargo operations open.`,
            severity: 'warning',
          },
        ],
        estimatedDelayMin: d.minutes,
        delayBasis: `Direct: the operator injected a ${d.minutes} min hold at the anchorage.`,
        unaffected: s.ships.filter((v) => v.id !== ship.id && v.status !== 'Completed').map((v) => v.name),
      }
    }

    case 'warehouse_overflow': {
      const shed = s.warehouses.find((w) => w.id === d.targetId)
      if (!shed) return empty
      const inbound = s.containers
        .filter((container) => container.warehouseId === shed.id && container.timeline.yardAt > t)
        .slice(0, 12)
      const fill = (shed.occupancyTEU / shed.capacityTEU) * 100
      return {
        headline: `${shed.name} at ${fill.toFixed(0)}% of capacity`,
        affectedVessel: inbound.length ? s.ships.find((v) => v.id === inbound[0].shipId) ?? null : null,
        affectedBerth: null,
        cranes: [],
        tractors: [],
        drivers: [],
        containers: inbound,
        bottlenecks: [
          {
            label: `${Math.max(0, Math.round(fill - shed.congestionThreshold))} points above the congestion threshold`,
            detail: `${shed.capacityTEU - shed.occupancyTEU} TEU free against a ${shed.congestionThreshold}% threshold.`,
            severity: fill >= 95 ? 'critical' : 'warning',
          },
          {
            label: 'Inbound yarding pressure',
            detail: inbound.length
              ? `${inbound.length} tracked box${inbound.length === 1 ? '' : 'es'} are still due into this shed.`
              : 'No further tracked boxes are booked into this shed.',
            severity: 'warning',
          },
        ],
        estimatedDelayMin: inbound.length * 8,
        delayBasis: `Modelled: eight simulated minutes of yarding delay per box that must be re-routed (${inbound.length}). An estimate.`,
        unaffected: s.warehouses.filter((w) => w.id !== shed.id).map((w) => w.id),
      }
    }

    case 'dispatch_delay': {
      const shed = s.warehouses.find((w) => w.id === d.targetId)
      if (!shed) return empty
      const staged = s.containers.filter(
        (container) =>
          container.warehouseId === shed.id &&
          t >= container.timeline.yardAt &&
          t < container.timeline.dispatchAt,
      )
      return {
        headline: `${shed.id} outbound window slipped ${d.minutes} min`,
        affectedVessel: null,
        affectedBerth: null,
        cranes: [],
        tractors: s.trucks.filter((truck) => truck.status === 'Assigned').slice(0, 3),
        drivers: [],
        containers: staged.slice(0, 12),
        bottlenecks: [
          {
            label: `${staged.length} staged box${staged.length === 1 ? '' : 'es'} held in the shed`,
            detail: `${staged.reduce((sum, container) => sum + containerTEU(container), 0)} TEU remain on the shed floor past their planned window.`,
            severity: 'warning',
          },
          {
            label: 'Shed fill rises while boxes wait',
            detail: `Fill is ${((shed.occupancyTEU / shed.capacityTEU) * 100).toFixed(0)}% — every extra minute in the shed works against the congestion threshold.`,
            severity: 'warning',
          },
        ],
        estimatedDelayMin: d.minutes,
        delayBasis: `Direct: the outbound window was slipped by ${d.minutes} min.`,
        unaffected: s.warehouses.filter((w) => w.id !== shed.id).map((w) => w.id),
      }
    }

    case 'severe_weather': {
      const loading = s.ships.filter((ship) => ship.status === 'Loading')
      return {
        headline: `Quay operations suspended for ${d.minutes} min`,
        affectedVessel: loading[0] ?? null,
        affectedBerth: loading[0]?.berthId ? s.berths.find((b) => b.id === loading[0].berthId) ?? null : null,
        cranes: s.cranes.filter((c) => c.status === 'Working'),
        tractors: s.trucks.filter((truck) => ['Loading', 'In Transit'].includes(truck.status)).slice(0, 4),
        drivers: [],
        containers: loading.length
          ? containersOf(s, loading.map((ship) => ship.id))
              .filter((container) => containerStatusAt(container, t) === 'Loading')
              .slice(0, 12)
          : [],
        bottlenecks: [
          {
            label: `${loading.length} cargo window${loading.length === 1 ? '' : 's'} exposed`,
            detail: loading.map((ship) => `${ship.name} (${ship.berthId})`).join(' · ') || 'No vessel in cargo operations.',
            severity: loading.length ? 'critical' : 'warning',
          },
          {
            label: 'Arrivals cannot be worked',
            detail: 'Inbound hulls hold offshore until the suspension is lifted.',
            severity: 'warning',
          },
        ],
        estimatedDelayMin: d.minutes,
        delayBasis: `Direct: quay operations suspended for ${d.minutes} simulated minutes.`,
        unaffected: s.berths.filter((b) => b.status === 'Available').map((b) => b.id),
      }
    }

    default:
      return empty
  }
}

/* ------------------------------------------------------------------ */
/* Recovery plans                                                     */
/* ------------------------------------------------------------------ */

export type RecoveryActionKind =
  | 'repairCrane'
  | 'returnTruck'
  | 'assignDriver'
  | 'reassignBerth'
  | 'reopenBerth'
  | 'releaseHold'
  | 'holdArrivals'
  | 'record'

export interface RecoveryAction {
  kind: RecoveryActionKind
  label: string
  detail: string
  craneId?: string
  truckId?: string
  driverId?: string | null
  shipId?: string
  berthId?: string
  minutes?: number
}

export interface RecoveryPlan {
  id: string
  title: string
  reason: string
  /** 0..1 rule coverage: share of the impact the plan addresses. */
  feasibility: number
  feasibilityNote: string
  expectedImpact: string
  risk: string
  actions: RecoveryAction[]
  primary: boolean
}

const bestBerth = (s: SimSnapshot, ship: Ship): AllocationCandidate | null => {
  if (!canReassignBerth(ship)) return null
  const options = s.berths
    .map((berth) => ({ berth, check: berthFeasibility(ship, berth, s.ships, s.simTime) }))
    .filter((row) => row.check.eligible && row.berth.id !== ship.berthId)
    .sort((a, b) => a.check.waitMin - b.check.waitMin)
  const top = options[0]
  if (!top) return null
  return {
    id: top.berth.id,
    label: top.berth.id,
    subtitle: top.berth.name,
    eligible: true,
    blockers: [],
    factors: [],
    score: 0,
    estimatedWaitMin: top.check.waitMin,
    capacity: `${top.berth.lengthM} m · draft ${top.berth.maxDraftM} m`,
  }
}

export function buildRecoveryPlans(s: SimSnapshot, d: DisruptionRecord): RecoveryPlan[] {
  const impact = analyseImpact(s, d)
  const plans: RecoveryPlan[] = []

  const push = (plan: Omit<RecoveryPlan, 'primary'>) => plans.push({ ...plan, primary: plans.length === 0 })

  switch (d.kind) {
    case 'crane_failure': {
      const crane = impact.cranes[0]
      if (crane) {
        push({
          id: 'repair',
          title: `Release ${crane.id} back to the working pool`,
          reason: 'The gantry is still physically at the berth; an engineering release restores full gantry coverage for the window.',
          feasibility: clamp01(0.55 + crane.health / 250),
          feasibilityNote: `Condition-based: ${crane.health}% reported health. A release is an operational decision, not a repair guarantee.`,
          expectedImpact: `Restores ${Math.round(100 / Math.max(1, s.cranes.filter((c) => c.berthId === crane.berthId).length))}% of the berth's gantry capacity.`,
          risk: 'A gantry released on a degraded drive may fault again during the window.',
          actions: [{ kind: 'repairCrane', label: `Release ${crane.id}`, detail: 'Clears the lockout flag and returns the gantry to the pool.', craneId: crane.id }],
        })
      }
      const ship = impact.affectedVessel
      const alt = ship ? bestBerth(s, ship) : null
      if (ship && alt) {
        push({
          id: 'reberth',
          title: `Re-berth ${ship.name} at ${alt.label}`,
          reason: `${alt.label} passes length, draft and window checks and has gantry coverage while ${crane?.id ?? 'the gantry'} is out.`,
          feasibility: 0.62,
          feasibilityNote: 'Rule-based: eligibility comes from the same berth feasibility check the operator uses, subject to the mooring buffer.',
          expectedImpact: `Keeps ${ship.cargoTEU.toLocaleString('en-US')} TEU in work instead of waiting on a single gantry.`,
          risk: 'A second berth change may need tug and pilotage capacity this prototype does not model.',
          actions: [{ kind: 'reassignBerth', label: `Move to ${alt.label}`, detail: `${ship.name} → ${alt.label} through the existing re-berth workflow.`, shipId: ship.id, berthId: alt.id }],
        })
      }
      const partner = crane ? s.cranes.filter((c) => c.berthId === crane.berthId && c.id !== crane.id) : []
      if (partner.length) {
        push({
          id: 'single-gantry',
          title: `Run ${crane?.berthId} on ${partner.map((c) => c.id).join(' + ')} only`,
          reason: 'No state change: the window continues with the healthy gantries and an accepted throughput reduction.',
          feasibility: 0.9,
          feasibilityNote: 'Always available — it is the do-nothing baseline with the impact acknowledged.',
          expectedImpact: 'Avoids further disruption but keeps the modelled clearance delay.',
          risk: 'Cargo window overruns if the remaining gantry also faults.',
          actions: [{ kind: 'record', label: 'Acknowledge single-gantry plan', detail: 'Records the decision against the live clock.' }],
        })
      }
      break
    }

    case 'tractor_breakdown': {
      const truck = impact.tractors[0]
      const freeDriver = s.drivers.find((driver) => driver.status === 'On Duty' && !driver.assignedVehicleId)
      const standbyTruck = truck
        ? s.trucks.find((v) => v.id !== truck.id && !v.maintenance && !v.driverId)
        : undefined
      if (truck) {
        push({
          id: 'return-truck',
          title: `Return ${truck.id} to the dispatch pool`,
          reason: 'The unit is still in the terminal; ending the workshop window puts it back in the pool immediately.',
          feasibility: 0.7,
          feasibilityNote: 'Operational release, not a repair guarantee.',
          expectedImpact: 'Restores one tractor to the pool within the same window.',
          risk: 'Recurrence if the underlying fault was not cleared.',
          actions: [{ kind: 'returnTruck', label: `Release ${truck.id}`, detail: 'Clears the maintenance flag on the unit.', truckId: truck.id }],
        })
      }
      if (standbyTruck && freeDriver) {
        push({
          id: 're-pair',
          title: `Seat ${freeDriver.name} on standby ${standbyTruck.id}`,
          reason: `${freeDriver.name} is on duty without a seat and ${standbyTruck.id} is available outside the workshop.`,
          feasibility: 0.84,
          feasibilityNote: 'Uses the existing driver pairing rule: on-duty drivers only, non-maintenance tractor.',
          expectedImpact: `Covers the transfer shift on ${standbyTruck.id} without returning ${truck?.id ?? 'the broken unit'}.`,
          risk: 'Fleet remains one tractor down until workshop release.',
          actions: [{ kind: 'assignDriver', label: `Pair ${freeDriver.name} → ${standbyTruck.id}`, detail: `Assigns the on-duty driver to ${standbyTruck.id}.`, truckId: standbyTruck.id, driverId: freeDriver.id }],
        })
      } else if (truck && freeDriver) {
        push({
          id: 're-pair',
          title: `Return ${truck.id} and seat ${freeDriver.name}`,
          reason: `No empty standby tractor is available; restoring ${truck.id} allows ${freeDriver.name} to take the seat.`,
          feasibility: 0.76,
          feasibilityNote: 'Respects Phase 4 rule blocking drivers from maintenance units by clearing maintenance first.',
          expectedImpact: `Restores carrier capacity and covers ${impact.containers.length} displaced box${impact.containers.length === 1 ? '' : 'es'}.`,
          risk: 'Depends on the workshop check clearing the tractor fault.',
          actions: [
            { kind: 'returnTruck', label: `Release ${truck.id}`, detail: 'Clears the maintenance flag on the unit.', truckId: truck.id },
            { kind: 'assignDriver', label: `Pair ${freeDriver.name}`, detail: `Assigns the on-duty driver to ${truck.id}.`, truckId: truck.id, driverId: freeDriver.id },
          ],
        })
      }
      break
    }

    case 'driver_unavailable': {
      const truck = impact.tractors[0]
      const maintTruckIds = new Set(s.trucks.filter((v) => v.maintenance).map((v) => v.id))
      const freeDriver =
        s.drivers.find((driver) => driver.status === 'On Duty' && !driver.assignedVehicleId) ??
        s.drivers.find(
          (driver) =>
            driver.status === 'On Duty' &&
            driver.assignedVehicleId !== null &&
            maintTruckIds.has(driver.assignedVehicleId),
        )
      if (truck && freeDriver) {
        const parkedOnMaint =
          freeDriver.assignedVehicleId && maintTruckIds.has(freeDriver.assignedVehicleId)
        push({
          id: 'cover-seat',
          title: `Seat ${freeDriver.name} in ${truck.id}`,
          reason: parkedOnMaint
            ? `${freeDriver.name} is on duty on maintenance unit ${freeDriver.assignedVehicleId} and can move to active unit ${truck.id}.`
            : `${freeDriver.name} is on duty and unassigned; the affected unit is otherwise idle.`,
          feasibility: 0.85,
          feasibilityNote: 'Direct application of the Phase 4 driver pairing rules.',
          expectedImpact: 'Returns the unit to the dispatch pool with a qualified driver.',
          risk: 'Shift hours are unchanged — coverage may be short near the end of the rota.',
          actions: [{ kind: 'assignDriver', label: `Pair ${freeDriver.name}`, detail: `Assigns ${freeDriver.name} to ${truck.id}.`, truckId: truck.id, driverId: freeDriver.id }],
        })
      }
      push({
        id: 'accept-understaffed',
        title: 'Run the pool one driver short',
        reason: 'No on-duty driver is free; the shift absorbs the gap and the unit stays unseated.',
        feasibility: 0.35,
        feasibilityNote: 'No state change — this is the accepted-risk baseline.',
        expectedImpact: `Leaves ${impact.containers.length} tracked box${impact.containers.length === 1 ? '' : 'es'} with no carrier.`,
        risk: 'Queue growth concentrated in one vessel window.',
        actions: [{ kind: 'record', label: 'Acknowledge understaffing', detail: 'Records the decision against the live clock.' }],
      })
      break
    }

    case 'berth_unavailable': {
      const berth = impact.affectedBerth
      const ship = impact.affectedVessel
      if (berth) {
        push({
          id: 'reopen',
          title: `Reopen ${berth.id}`,
          reason: 'The berth is structurally unchanged; returning it to the pool restores the planned window.',
          feasibility: 0.74,
          feasibilityNote: 'Operational release; the reason for withdrawal is not modelled.',
          expectedImpact: `Restores a ${berth.lengthM} m berth and ${berth.craneIds.length} gantries to the plan.`,
          risk: 'If the underlying restriction persists, the berth must be withdrawn again.',
          actions: [{ kind: 'reopenBerth', label: `Reopen ${berth.id}`, detail: 'Returns the berth to the allocation pool.', berthId: berth.id }],
        })
      }
      const alt = ship ? bestBerth(s, ship) : null
      if (ship && alt) {
        push({
          id: 'reberth',
          title: `Re-berth ${ship.name} at ${alt.label}`,
          reason: `${alt.label} is free and passes length, draft and window checks.`,
          feasibility: 0.66,
          feasibilityNote: 'Berth feasibility rules only; pilotage and tug capacity are not modelled.',
          expectedImpact: `Keeps ${ship.cargoTEU.toLocaleString('en-US')} TEU in the plan.`,
          risk: 'Berth windows downstream may need re-sequencing.',
          actions: [{ kind: 'reassignBerth', label: `Move to ${alt.label}`, detail: `${ship.name} → ${alt.label}.`, shipId: ship.id, berthId: alt.id }],
        })
      }
      break
    }

    case 'vessel_delay': {
      const ship = impact.affectedVessel
      if (ship) {
        push({
          id: 'release',
          title: `Release ${ship.name} from the anchorage`,
          reason: 'The hold is an operator decision; lifting it restores the planned approach.',
          feasibility: ship.status === 'Delayed' ? 0.95 : 0.4,
          feasibilityNote: ship.status === 'Delayed'
            ? 'The hold window is currently active, so the release applies immediately.'
            : 'The hold window has not started or has already expired.',
          expectedImpact: `Recovers up to ${d.minutes} min of the berth window.`,
          risk: 'Releasing into a berth that is not yet clear would push the delay to the next call.',
          actions: [{ kind: 'releaseHold', label: `Release ${ship.name}`, detail: 'Lifts the anchorage hold through the Phase 4 release action.', shipId: ship.id }],
        })
      }
      const alt = ship ? bestBerth(s, ship) : null
      if (ship && alt) {
        push({
          id: 'reberth',
          title: `Re-plan ${ship.name} into ${alt.label}`,
          reason: `${alt.label} passes the feasibility checks and may be clear before the delayed window.`,
          feasibility: 0.58,
          feasibilityNote: 'Rule-based feasibility; the berth plan downstream is not re-optimised.',
          expectedImpact: 'Removes the dependency on the delayed berth window.',
          risk: 'Two vessels may compete for the same alternative window.',
          actions: [{ kind: 'reassignBerth', label: `Move to ${alt.label}`, detail: `${ship.name} → ${alt.label}.`, shipId: ship.id, berthId: alt.id }],
        })
      }
      break
    }

    case 'warehouse_overflow': {
      const shed = s.warehouses.find((w) => w.id === d.targetId)
      const target = s.warehouses
        .filter((w) => w.id !== shed?.id)
        .sort((a, b) => (a.occupancyTEU / a.capacityTEU) - (b.occupancyTEU / b.capacityTEU))[0]
      if (shed && target) {
        push({
          id: 're-route',
          title: `Re-route inbound boxes from ${shed.id} to ${target.id}`,
          reason: `${target.id} has the lowest fill of the remaining sheds.`,
          feasibility: 0.7,
          feasibilityNote: 'Capacity check only — zone and commodity compatibility are not modelled for a re-route.',
          expectedImpact: `Moves yarding pressure away from a shed at ${((shed.occupancyTEU / shed.capacityTEU) * 100).toFixed(0)}% fill.`,
          risk: 'Extra road moves between sheds are not modelled in the throughput figure.',
          actions: [{ kind: 'record', label: 'Record re-route', detail: 'Shed fill is derived from box flow, so the decision is recorded rather than written into a capacity field.' }],
        })
      }
      push({
        id: 'throttle',
        title: 'Throttle inbound yarding',
        reason: 'Hold yarding until the shed drops below its threshold instead of adding more boxes.',
        feasibility: 0.5,
        feasibilityNote: 'Operational pacing decision; it does not remove capacity.',
        expectedImpact: 'Prevents further fill growth in the affected shed.',
        risk: 'Boxes wait on the quay instead of in the shed.',
        actions: [{ kind: 'record', label: 'Acknowledge throttle', detail: 'Records the decision against the live clock.' }],
      })
      break
    }

    case 'dispatch_delay': {
      const shed = s.warehouses.find((w) => w.id === d.targetId)
      const railBoxes = impact.containers.filter((container) => container.yardBay.startsWith('R')).length
      push({
        id: 'split-window',
        title: `Split the ${shed?.id ?? 'shed'} outbound window`,
        reason: 'Release rail boxes first and keep road boxes for the next window to spread the backlog.',
        feasibility: 0.68,
        feasibilityNote: 'A sequencing decision on the existing plan, not a capacity change.',
        expectedImpact: `Clears ${railBoxes} rail box${railBoxes === 1 ? '' : 'es'} ahead of the road backlog.`,
        risk: 'Road boxes stay on the shed floor for another window.',
        actions: [{ kind: 'record', label: 'Record split window', detail: 'Records the sequencing decision against the live clock.' }],
      })
      push({
        id: 'absorb',
        title: 'Absorb the window slip',
        reason: 'Keep the original sequence and accept the extra shed dwell.',
        feasibility: 0.4,
        feasibilityNote: 'No state change — the accepted-risk baseline.',
        expectedImpact: 'No further handling decisions required.',
        risk: `Shed fill keeps rising for ${d.minutes} min.`,
        actions: [{ kind: 'record', label: 'Acknowledge slip', detail: 'Records the decision against the live clock.' }],
      })
      break
    }

    case 'severe_weather': {
      push({
        id: 'hold-arrivals',
        title: 'Hold all inbound arrivals offshore',
        reason: 'Extends the suspension to arrivals so no hull commits to a quay that cannot work it.',
        feasibility: 0.88,
        feasibilityNote: 'Applies the existing vessel hold action to every approaching call.',
        expectedImpact: 'Keeps the anchorage queue ordered while the suspension runs.',
        risk: 'The inhospitable window may need to be extended, pushing the same delay later.',
        actions: [{ kind: 'holdArrivals', label: 'Hold arrivals', detail: `Holds every approaching vessel for ${d.minutes} min.`, minutes: d.minutes }],
      })
      push({
        id: 'resume-quay',
        title: 'Resume quay operations',
        reason: 'Lift the suspension and continue the exposed cargo windows as soon as the quay is workable.',
        feasibility: 0.45,
        feasibilityNote: 'Assumes the weather window has cleared — this prototype does not model weather data.',
        expectedImpact: 'Stops the delay from growing past the suspension.',
        risk: 'Resuming into unsafe conditions would be an operator error, not a modelled outcome.',
        actions: [{ kind: 'record', label: 'Mark resumed', detail: 'Records the decision against the live clock.' }],
      })
      break
    }
  }

  if (!plans.length) {
    plans.push({
      id: 'monitor',
      title: 'Monitor only',
      reason: 'No recovery action is actionable from the current state.',
      feasibility: 0.3,
      feasibilityNote: 'No state change.',
      expectedImpact: 'Impact is tracked until the situation clears on its own.',
      risk: 'Delay continues to accrue.',
      actions: [{ kind: 'record', label: 'Acknowledge', detail: 'Records the decision against the live clock.' }],
      primary: true,
    })
  }

  return plans.map((plan) => ({ ...plan, actions: plan.actions }))
}

/* ------------------------------------------------------------------ */
/* Projection (what-if)                                               */
/* ------------------------------------------------------------------ */

export interface OutcomeMetrics {
  throughputRate: number
  turnaround: number
  containerWait: number
  craneUtilisation: number
  occupancy: number
  health: number
}

export interface Projection {
  id: 'original' | 'current' | 'proposed' | 'alternative'
  label: string
  detail: string
  metrics: OutcomeMetrics | null
  estimated: boolean
}

export function outcomeMetrics(s: SimSnapshot): OutcomeMetrics {
  const working = s.cranes.filter((crane) => crane.status === 'Working').length
  return {
    throughputRate: working * MOVES_PER_CRANE_MINUTE * TEU_PER_MOVE * 60,
    turnaround: avgTurnaround(s),
    containerWait: avgContainerWait(s),
    craneUtilisation: craneUtilisation(s, emptyAccrual()),
    occupancy: warehouseOccupancy(s),
    health: healthScore(s),
  }
}

/**
 * Apply a recovery action to a *copy* of the snapshot for projection only.
 * Nothing here writes to the store; executing a plan is a separate operator step.
 */
export function projectSnapshot(s: SimSnapshot, plan: RecoveryPlan | null): SimSnapshot {
  if (!plan) return s
  const next: SimSnapshot = {
    ...s,
    ships: [...s.ships],
    berths: [...s.berths],
    cranes: [...s.cranes],
    trucks: [...s.trucks],
    drivers: [...s.drivers],
    containers: [...s.containers],
    warehouses: [...s.warehouses],
  }

  for (const action of plan.actions) {
    switch (action.kind) {
      case 'repairCrane':
        next.cranes = next.cranes.map((crane) =>
          crane.id === action.craneId
            ? { ...crane, failed: false, maintenance: false, status: 'Idle', assignedShipId: null }
            : crane,
        )
        break
      case 'returnTruck':
        next.trucks = next.trucks.map((truck) =>
          truck.id === action.truckId ? { ...truck, maintenance: false, status: 'Available' } : truck,
        )
        break
      case 'assignDriver':
        next.trucks = next.trucks.map((truck) =>
          truck.id === action.truckId
            ? { ...truck, driverId: action.driverId ?? null }
            : action.driverId && truck.driverId === action.driverId
              ? { ...truck, driverId: null }
              : truck,
        )
        next.drivers = next.drivers.map((driver) =>
          driver.id === action.driverId
            ? { ...driver, assignedVehicleId: action.truckId ?? null }
            : driver.assignedVehicleId === action.truckId
              ? { ...driver, assignedVehicleId: null }
              : driver,
        )
        break
      case 'reassignBerth':
        next.ships = next.ships.map((ship) =>
          ship.id === action.shipId ? { ...ship, berthId: action.berthId ?? ship.berthId } : ship,
        )
        break
      case 'reopenBerth':
        next.berths = next.berths.map((berth) =>
          berth.id === action.berthId ? { ...berth, status: 'Available' } : berth,
        )
        break
      case 'releaseHold':
        next.ships = next.ships.map((ship) =>
          ship.id === action.shipId ? { ...ship, resumeAt: s.simTime, delayed: false } : ship,
        )
        break
      case 'holdArrivals':
        next.ships = next.ships.map((ship) =>
          ship.status === 'Approaching'
            ? {
                ...ship,
                holdAt: s.simTime,
                resumeAt: s.simTime + (action.minutes ?? 20),
                delayed: true,
                delayMin: ship.delayMin + (action.minutes ?? 20),
              }
            : ship,
        )
        break
      default:
        break
    }
  }

  // Re-derive entity statuses and berth/crane linkages using the exact Phase 1–4 engine.
  Object.assign(next, deriveEntities(next, s.simTime))
  return next
}

function metricsFromKpis(values: KpiValues, s: SimSnapshot): OutcomeMetrics {
  const working = s.cranes.filter((crane) => crane.status === 'Working').length
  return {
    throughputRate: working * MOVES_PER_CRANE_MINUTE * TEU_PER_MOVE * 60,
    turnaround: values.avgTurnaround,
    containerWait: values.avgContainerWait,
    craneUtilisation: values.craneUtilization,
    occupancy: values.warehouseOccupancy,
    health: values.healthScore,
  }
}

export function buildProjections(
  s: SimSnapshot,
  d: DisruptionRecord | null,
  plans: RecoveryPlan[],
): Projection[] {
  const original: Projection = {
    id: 'original',
    label: 'Original plan',
    detail: d ? `Measured at ${Math.round(d.appliedAt)} sim min, before the disruption.` : 'Measured before any disruption.',
    metrics: d ? metricsFromKpis(d.baseline, s) : outcomeMetrics(s),
    estimated: false,
  }

  const current: Projection = {
    id: 'current',
    label: 'Disrupted plan',
    detail: 'Measured from the live state right now.',
    metrics: outcomeMetrics(s),
    estimated: false,
  }

  const proposedPlan = plans[0] ?? null
  const altPlan = plans[1] ?? null

  const proposed: Projection = {
    id: 'proposed',
    label: proposedPlan ? `Recovery · ${proposedPlan.title}` : 'Recovery',
    detail: proposedPlan
      ? 'Modelled estimate: the existing KPI formulas re-run on the state this recovery would produce.'
      : 'No recovery plan is available.',
    metrics: proposedPlan ? outcomeMetrics(projectSnapshot(s, proposedPlan)) : null,
    estimated: true,
  }

  const alternative: Projection = altPlan
    ? {
        id: 'alternative',
        label: `Alternative · ${altPlan.title}`,
        detail: 'Modelled estimate from the alternative recovery, for comparison only.',
        metrics: outcomeMetrics(projectSnapshot(s, altPlan)),
        estimated: true,
      }
    : { id: 'alternative', label: 'Alternative recovery', detail: 'No second actionable plan for this disruption.', metrics: null, estimated: true }

  return [original, current, proposed, alternative]
}

/* ------------------------------------------------------------------ */
/* Delay ripple                                                       */
/* ------------------------------------------------------------------ */

export interface RippleNode {
  key: string
  label: string
  state: 'direct' | 'downstream' | 'clear'
  detail: string
  count: number
}

export function buildRipple(d: DisruptionRecord, impact: ImpactAnalysis): RippleNode[] {
  const boxes = impact.containers.length
  const downstream = d.kind !== 'warehouse_overflow' && d.kind !== 'dispatch_delay'

  return [
    {
      key: 'vessel',
      label: 'Vessel',
      state: impact.affectedVessel ? 'direct' : 'clear',
      detail: impact.affectedVessel
        ? `${impact.affectedVessel.name} · ${impact.affectedVessel.cargoTEU.toLocaleString('en-US')} TEU planned`
        : 'No vessel bound to this disruption',
      count: impact.affectedVessel ? 1 : 0,
    },
    {
      key: 'berth',
      label: 'Berth',
      state: impact.affectedBerth ? (d.kind === 'berth_unavailable' ? 'direct' : 'downstream') : 'clear',
      detail: impact.affectedBerth ? impact.affectedBerth.name : 'No berth window affected',
      count: impact.affectedBerth ? 1 : 0,
    },
    {
      key: 'crane',
      label: 'Gantry',
      state: d.kind === 'crane_failure' ? 'direct' : impact.cranes.length ? 'downstream' : 'clear',
      detail: impact.cranes.length ? impact.cranes.map((crane) => crane.id).join(' · ') : 'Gantry coverage unaffected',
      count: impact.cranes.length,
    },
    {
      key: 'tractor',
      label: 'Tractor',
      state: d.kind === 'tractor_breakdown' ? 'direct' : impact.tractors.length ? 'downstream' : 'clear',
      detail: impact.tractors.length ? impact.tractors.map((truck) => truck.id).join(' · ') : 'Tractor pool unaffected',
      count: impact.tractors.length,
    },
    {
      key: 'container',
      label: 'Containers',
      state: boxes ? (downstream ? 'downstream' : 'direct') : 'clear',
      detail: boxes ? `${boxes} tracked box${boxes === 1 ? '' : 'es'} in the affected leg` : 'No tracked box affected',
      count: boxes,
    },
    {
      key: 'warehouse',
      label: 'Warehouse',
      state: d.kind === 'warehouse_overflow' || d.kind === 'dispatch_delay' ? 'direct' : boxes ? 'downstream' : 'clear',
      detail:
        d.kind === 'warehouse_overflow' || d.kind === 'dispatch_delay'
          ? `${d.targetId ?? 'Shed'} congestion`
          : boxes
            ? 'Shed staging inherits the transfer slip'
            : 'Shed flow unaffected',
      count: d.kind === 'warehouse_overflow' || d.kind === 'dispatch_delay' ? 1 : boxes ? 1 : 0,
    },
    {
      key: 'dispatch',
      label: 'Dispatch',
      state: d.kind === 'dispatch_delay' ? 'direct' : boxes ? 'downstream' : 'clear',
      detail: boxes ? 'Outbound windows may slip with the transfer queue' : 'Outbound windows unaffected',
      count: boxes ? 1 : 0,
    },
  ]
}

export function formatFeasibility(value: number) {
  return `${Math.round(value * 100)}%`
}

/** Modelled TEU/hour ceiling for the healthy gantry fleet — chart reference only. */
export function capacityCeiling(s: SimSnapshot) {
  const eligible = s.cranes.filter((crane) => crane.status !== 'Failed' && crane.status !== 'Maintenance').length
  return eligible * MOVES_PER_CRANE_MINUTE * TEU_PER_MOVE * 60
}
