/**
 * Analytics accrual.
 *
 * Time-weighted utilisation and modelled throughput need observation over time,
 * not just an instantaneous snapshot. Accrual is mutated outside React (cheap)
 * and published to subscribers at most once per simulated minute, so Recharts
 * never re-renders at frame rate.
 */

import { create } from 'zustand'
import {
  MOVES_PER_CRANE_MINUTE,
  computeKpis,
  dockOccupancy,
  emptyAccrual,
  vehicleUtilisation,
  type Accrual,
  type Sample,
  type SimSnapshot,
} from '@/simulation/kpis'

export const SAMPLE_INTERVAL_MIN = 1
const MAX_SAMPLES = 360

interface AnalyticsState {
  samples: Sample[]
  accrual: Accrual
  version: number
}

const live: Accrual = emptyAccrual()
let samples: Sample[] = []
let lastSampleT = Number.NEGATIVE_INFINITY
let version = 0

const snapshotAccrual = (): Accrual => ({
  craneWorking: { ...live.craneWorking },
  craneObserved: { ...live.craneObserved },
  berthOccupied: { ...live.berthOccupied },
  berthObserved: { ...live.berthObserved },
  moves: live.moves,
  elapsed: live.elapsed,
})

export const useAnalyticsStore = create<AnalyticsState>()(() => ({
  samples: [],
  accrual: emptyAccrual(),
  version: 0,
}))

/**
 * Called once per simulation tick (≈ 5 Hz) with the freshly-advanced state and
 * the simulated minutes elapsed since the previous tick.
 */
export function recordTick(state: SimSnapshot, dt: number) {
  if (dt <= 0) return

  for (const crane of state.cranes) {
    if (crane.status === 'Failed' || crane.status === 'Maintenance') continue
    live.craneObserved[crane.id] = (live.craneObserved[crane.id] ?? 0) + dt
    if (crane.status === 'Working') {
      live.craneWorking[crane.id] = (live.craneWorking[crane.id] ?? 0) + dt
    }
  }

  for (const berth of state.berths) {
    live.berthObserved[berth.id] = (live.berthObserved[berth.id] ?? 0) + dt
    if (berth.status === 'Occupied') {
      live.berthOccupied[berth.id] = (live.berthOccupied[berth.id] ?? 0) + dt
    }
  }

  const workingCranes = state.cranes.filter((crane) => crane.status === 'Working').length
  live.moves += workingCranes * dt * MOVES_PER_CRANE_MINUTE
  live.elapsed += dt

  if (state.simTime - lastSampleT < SAMPLE_INTERVAL_MIN) return
  lastSampleT = state.simTime

  const kpis = computeKpis(state, live)
  const sample: Sample = {
    t: state.simTime,
    ...kpis,
    vehicleUtilization: vehicleUtilisation(state),
    dockOccupancy: dockOccupancy(state),
  }

  samples = [...samples, sample].slice(-MAX_SAMPLES)
  version += 1
  useAnalyticsStore.setState({ samples, accrual: snapshotAccrual(), version })
}

export function resetAnalytics() {
  Object.assign(live, emptyAccrual())
  live.craneWorking = {}
  live.craneObserved = {}
  live.berthOccupied = {}
  live.berthObserved = {}
  samples = []
  lastSampleT = Number.NEGATIVE_INFINITY
  version = 0
  useAnalyticsStore.setState({ samples, accrual: emptyAccrual(), version })
}
