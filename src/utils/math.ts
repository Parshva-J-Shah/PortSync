import clsx, { type ClassValue } from 'clsx'

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs)
}

export const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v)

export const clamp01 = (v: number) => clamp(v, 0, 1)

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2)

export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

export const fract = (v: number) => v - Math.floor(v)

/** Interpolate between keyframes on a normalised 0..1 progress. */
export function track(p: number, frames: [number, number][]): number {
  if (p <= frames[0][0]) return frames[0][1]
  for (let i = 1; i < frames.length; i++) {
    const [t1, v1] = frames[i]
    const [t0, v0] = frames[i - 1]
    if (p <= t1) {
      const k = (p - t0) / Math.max(1e-6, t1 - t0)
      return lerp(v0, v1, k)
    }
  }
  return frames[frames.length - 1][1]
}
