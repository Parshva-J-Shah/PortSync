/**
 * Display formatting helpers. Simulated-clock time is expressed in simulated
 * minutes since simulation start; the clock starts at 06:00 on Day 1.
 */

export const SIM_CLOCK_START_MINUTES = 6 * 60
export const SIM_MINUTES_PER_SECOND = 1

export function simMinutes(simTimeSeconds: number) {
  return simTimeSeconds
}

/** "06:14" style clock label. */
export function formatSimClock(simTimeSeconds: number) {
  const total = Math.round(SIM_CLOCK_START_MINUTES + simTimeSeconds)
  const h = Math.floor(total / 60) % 24
  const m = Math.floor(total % 60)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** "T+02:14" style offset label. */
export function formatOffset(simTimeSeconds: number) {
  const sign = simTimeSeconds < 0 ? '−' : '+'
  const abs = Math.abs(Math.round(simTimeSeconds))
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return `T${sign}${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function formatMinutes(minutes: number) {
  const abs = Math.abs(Math.round(minutes))
  if (abs < 60) return `${abs} min`
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

export function formatNumber(value: number, digits = 0) {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

export function formatPercent(value: number, digits = 0) {
  return `${value.toFixed(digits)}%`
}

export function formatTEU(value: number) {
  return `${formatNumber(value)} TEU`
}

export function toRoman(n: number) {
  const map: [number, string][] = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ]
  let out = ''
  let v = n
  for (const [num, sym] of map) {
    while (v >= num) {
      out += sym
      v -= num
    }
  }
  return out
}
