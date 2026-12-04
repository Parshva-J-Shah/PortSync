/**
 * PortSync — Command Center situational insights.
 *
 * Every figure here is derived from the same snapshot, accrual and samples the
 * KPI band uses. If a metric cannot be established from live state (for
 * example, no gantry has been observed yet) the insight falls back to a figure
 * that can be, rather than inventing a number.
 */

import type { Accrual, SimSnapshot } from './kpis'
import { cargoOpenTimes, containerWait, operationalAlerts } from './kpis'
import { formatMinutes } from '@/utils/format'

export type InsightTone = 'critical' | 'warning' | 'active' | 'positive' | 'inactive'

export interface InsightLink {
  kind: 'berth' | 'crane' | 'ship' | 'warehouse' | 'container'
  id: string
}

export interface Insight {
  id: 'berth' | 'gantry' | 'queue' | 'attention'
  label: string
  value: string
  unit?: string
  detail: string
  tone: InsightTone
  link?: InsightLink
}

const observedRatio = (busy: number | undefined, observed: number | undefined) => {
  if (!observed || observed < 1) return null
  return ((busy ?? 0) / observed) * 100
}

/** Berth with the highest time-weighted occupancy, or null before observation. */
function busiestBerth(s: SimSnapshot, accrual: Accrual) {
  let best: { berthId: string; value: number; occupied: number; observed: number } | null = null
  for (const berth of s.berths) {
    const observed = accrual.berthObserved[berth.id] ?? 0
    const ratio = observedRatio(accrual.berthOccupied[berth.id], observed)
    if (ratio === null) continue
    if (!best || ratio > best.value) {
      best = { berthId: berth.id, value: ratio, occupied: accrual.berthOccupied[berth.id] ?? 0, observed }
    }
  }
  return best
}

/** Gantry with the highest time-weighted engagement, or null before observation. */
function busiestGantry(s: SimSnapshot, accrual: Accrual) {
  let best: { craneId: string; value: number; working: number; observed: number } | null = null
  for (const crane of s.cranes) {
    const observed = accrual.craneObserved[crane.id] ?? 0
    const ratio = observedRatio(accrual.craneWorking[crane.id], observed)
    if (ratio === null) continue
    if (!best || ratio > best.value) {
      best = { craneId: crane.id, value: ratio, working: accrual.craneWorking[crane.id] ?? 0, observed }
    }
  }
  return best
}

/** Longest current queue time across boxes whose vessel has opened cargo. */
function longestWait(s: SimSnapshot) {
  const open = cargoOpenTimes(s)
  let best: { containerId: string; wait: number; shipId: string; warehouseId: string } | null = null
  for (const container of s.containers) {
    const cargoOpen = open.get(container.shipId)
    if (cargoOpen === undefined || s.simTime <= cargoOpen) continue
    const wait = containerWait(container, s.simTime, cargoOpen)
    if (!best || wait > best.wait) {
      best = {
        containerId: container.id,
        wait,
        shipId: container.shipId,
        warehouseId: container.warehouseId,
      }
    }
  }
  return best
}

export function deriveInsights(s: SimSnapshot, accrual: Accrual): Insight[] {
  const alerts = operationalAlerts(s)
  const critical = alerts.filter((alert) => alert.severity === 'critical').length
  const warnings = alerts.length - critical

  const berth = busiestBerth(s, accrual)
  const berthRecord = berth ? s.berths.find((b) => b.id === berth.berthId) ?? null : null
  const freeBerths = s.berths.filter((b) => b.status === 'Available').length

  const gantry = busiestGantry(s, accrual)
  const gantryRecord = gantry ? s.cranes.find((c) => c.id === gantry.craneId) ?? null : null
  const working = s.cranes.filter((c) => c.status === 'Working').length

  const wait = longestWait(s)

  const failed = s.cranes.filter((c) => c.status === 'Failed').length
  const servicing = s.cranes.filter((c) => c.status === 'Maintenance').length
  const workshop = s.trucks.filter((t) => t.maintenance).length
  const held = s.ships.filter((ship) => ship.status === 'Delayed').length
  const hotSheds = s.warehouses.filter(
    (w) => (w.occupancyTEU / w.capacityTEU) * 100 >= w.congestionThreshold,
  ).length

  const watchParts = [
    failed ? `${failed} gantry failed` : null,
    servicing ? `${servicing} in service` : null,
    hotSheds ? `${hotSheds} shed${hotSheds > 1 ? 's' : ''} over threshold` : null,
    held ? `${held} vessel${held > 1 ? 's' : ''} held` : null,
    workshop ? `${workshop} tractor${workshop > 1 ? 's' : ''} in workshop` : null,
  ].filter(Boolean) as string[]

  return [
    {
      id: 'berth',
      label: berth && berthRecord ? 'Busiest berth' : 'Berth availability',
      value: berth ? `${berth.value.toFixed(0)}%` : String(freeBerths),
      unit: berth ? 'occupied' : `of ${s.berths.length} free`,
      detail:
        berth && berthRecord
          ? `${berthRecord.code} · ${formatMinutes(berth.occupied)} occupied of ${formatMinutes(berth.observed)} observed`
          : 'No berth observation recorded yet in this session',
      tone: berth ? (berth.value >= 80 ? 'warning' : 'active') : freeBerths === 0 ? 'critical' : 'positive',
      link: berth ? { kind: 'berth', id: berth.berthId } : undefined,
    },
    {
      id: 'gantry',
      label: gantry && gantryRecord ? 'Most engaged gantry' : 'Gantry availability',
      value: gantry ? `${gantry.value.toFixed(0)}%` : `${working}/${s.cranes.length}`,
      unit: gantry ? 'of observed time' : 'in a cycle',
      detail:
        gantry && gantryRecord
          ? `${gantryRecord.id} at ${gantryRecord.berthId} · health ${gantryRecord.health}% · ${gantryRecord.movesToday} moves today`
          : 'Observed utilisation begins with the first simulation tick',
      tone: gantry ? (gantry.value >= 75 ? 'active' : 'positive') : working > 0 ? 'active' : 'warning',
      link: gantry ? { kind: 'crane', id: gantry.craneId } : undefined,
    },
    {
      id: 'queue',
      label: wait && wait.wait > 0 ? 'Longest box queue' : 'Box queue',
      value: wait && wait.wait > 0 ? String(Math.round(wait.wait)) : '0',
      unit: wait && wait.wait > 0 ? 'min' : 'queued',
      detail:
        wait && wait.wait > 0
          ? `${wait.containerId} · ${wait.warehouseId} · ${wait.shipId}`
          : 'No tracked box is waiting on its vessel to open cargo operations',
      tone: wait && wait.wait > 0 ? (wait.wait >= 20 ? 'warning' : 'active') : 'positive',
      link: wait && wait.wait > 0 ? { kind: 'container', id: wait.containerId } : undefined,
    },
    {
      id: 'attention',
      label: 'Watch items',
      value: String(alerts.length),
      unit: alerts.length === 1 ? 'open item' : 'open items',
      detail: watchParts.length ? watchParts.join(' · ') : 'All gantries, sheds and vehicles within limits',
      tone: critical > 0 ? 'critical' : warnings > 0 ? 'warning' : 'positive',
      link: held ? { kind: 'ship', id: s.ships.find((ship) => ship.status === 'Delayed')!.id } : undefined,
    },
  ]
}
