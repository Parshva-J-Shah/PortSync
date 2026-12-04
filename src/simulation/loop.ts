/**
 * Simulation driver.
 *
 * A single mutable clock is read inside `useFrame`, so operational animation
 * costs zero React re-renders. Logical state (statuses, events) is pushed into
 * the store a few times per second; time-weighted analytics are accrued from
 * the same tick.
 */

import { usePortStore } from '@/store/usePortStore'
import { recordTick, resetAnalytics } from '@/simulation/analytics'

export const simClock = { t: 0 }

let accumulator = 0

export function stepSimulation(delta: number) {
  const state = usePortStore.getState()
  if (state.mode !== 'running') return

  const dt = Math.min(delta, 0.15) * state.speed
  simClock.t += dt
  accumulator += dt

  if (accumulator >= 0.18) {
    const step = accumulator
    accumulator = 0
    state.advance(simClock.t)
    // Accrue utilisation/throughput from the freshly derived state.
    recordTick(usePortStore.getState(), step)
  }
}

export function resetSimulation() {
  simClock.t = 0
  accumulator = 0
  resetAnalytics()
  usePortStore.getState().reset()
}
