/**
 * PortSync — deterministic operational model.
 *
 * Everything positional in the digital twin is a pure function of
 * (entity, simulation time). That guarantees three properties the demo needs:
 *   1. Pausing the simulation freezes every operational movement.
 *   2. Reset restores the exact starting frame.
 *   3. Two runs with the same seed are identical (required by Race View later).
 *
 * The future SimPy backend replaces this module behind the same interface.
 */

import type { Container, ContainerStatus, Crane, Ship, ShipStatus, Truck } from '@/types'
import { clamp01, easeInOut, fract, lerp, smoothstep, track } from '@/utils/math'
import { BERTH_X, LAYOUT } from './layout'

export interface Pose {
  x: number
  y: number
  z: number
  /** Rotation about Y so that the object's local +X points along its travel. */
  heading: number
}

const headingFromVector = (dx: number, dz: number) => Math.atan2(-dz, dx)

/* ------------------------------------------------------------------ */
/* Ships                                                              */
/* ------------------------------------------------------------------ */

const HOLD_PROGRESS = 0.42

export function shipStatusAt(ship: Ship, t: number): ShipStatus {
  if (ship.holdAt !== undefined && ship.resumeAt !== undefined) {
    if (t >= ship.holdAt && t < ship.resumeAt) return 'Delayed'
  }
  if (t < ship.approachStart) return 'Scheduled'
  if (t < ship.berthedAt) return 'Approaching'
  if (t < ship.berthedAt + 9) return 'Arrived'
  if (t < ship.loadingStart) return 'Berthed'
  if (t < ship.completionAt) return 'Loading'
  return 'Completed'
}

const approachProgress = (ship: Ship, t: number) => {
  const span = Math.max(1e-3, ship.berthedAt - ship.approachStart)
  if (ship.holdAt !== undefined && ship.resumeAt !== undefined) {
    const holdSpan = Math.max(1e-3, ship.holdAt - ship.approachStart)
    const resumeSpan = Math.max(1e-3, ship.berthedAt - ship.resumeAt)
    if (t <= ship.holdAt) return easeInOut(clamp01((t - ship.approachStart) / holdSpan)) * HOLD_PROGRESS
    if (t <= ship.resumeAt) return HOLD_PROGRESS
    return lerp(HOLD_PROGRESS, 1, easeInOut(clamp01((t - ship.resumeAt) / resumeSpan)))
  }
  return easeInOut(clamp01((t - ship.approachStart) / span))
}

function cubic(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
) {
  const mt = 1 - t
  const a = mt * mt * mt
  const b = 3 * mt * mt * t
  const c = 3 * mt * t * t
  const d = t * t * t
  return {
    x: a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
    z: a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
  }
}

function cubicDerivative(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
) {
  const mt = 1 - t
  return {
    x: 3 * mt * mt * (p1[0] - p0[0]) + 6 * mt * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    z: 3 * mt * mt * (p1[1] - p0[1]) + 6 * mt * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  }
}

export function shipPose(ship: Ship, t: number): Pose {
  const bx = ship.berthId ? BERTH_X[ship.berthId] ?? 0 : 0
  const berth: [number, number] = [bx, LAYOUT.shipCenterZ]

  // Underway departure
  if (ship.departedAt !== undefined && t >= ship.departedAt) {
    const d = clamp01((t - ship.departedAt) / 150)
    const p0: [number, number] = berth
    const p1: [number, number] = [bx + 190, -34]
    const p2: [number, number] = [bx + 430, -300]
    const p3: [number, number] = [bx + 760, -760]
    const pos = cubic(p0, p1, p2, p3, easeInOut(d))
    const dir = cubicDerivative(p0, p1, p2, p3, easeInOut(d))
    return { x: pos.x, y: 0, z: pos.z, heading: headingFromVector(dir.x, dir.z) }
  }

  // Alongside the berth
  if (t >= ship.berthedAt) {
    return { x: bx, y: 0, z: LAYOUT.shipCenterZ, heading: 0 }
  }

  // Inbound approach
  const p = approachProgress(ship, t)
  const p0: [number, number] = [bx - 560, -600]
  const p1: [number, number] = [bx - 330, -300]
  const p2: [number, number] = [bx - 170, -26]
  const p3: [number, number] = berth
  const pos = cubic(p0, p1, p2, p3, p)
  const dir = cubicDerivative(p0, p1, p2, p3, p)
  return { x: pos.x, y: 0, z: pos.z, heading: headingFromVector(dir.x, dir.z) }
}

/* ------------------------------------------------------------------ */
/* Cranes                                                             */
/* ------------------------------------------------------------------ */

export interface CranePose {
  trolleyZ: number
  spreaderY: number
  cableLength: number
  carrying: boolean
  /** 0 = parked landside, 1 = fully extended over the vessel. */
  extension: number
}

export function cranePose(crane: Crane, t: number, working: boolean): CranePose {
  const upY = LAYOUT.boomY - 4.2
  const downShipY = LAYOUT.spreaderShipY
  const downLandY = LAYOUT.spreaderLandY

  if (crane.status === 'Failed') {
    return {
      trolleyZ: LAYOUT.trolleyShipZ,
      spreaderY: upY - 9,
      cableLength: 9,
      carrying: false,
      extension: 1,
    }
  }

  if (!working) {
    return {
      trolleyZ: LAYOUT.trolleyLandZ,
      spreaderY: upY,
      cableLength: 4.2,
      carrying: false,
      extension: 0,
    }
  }

  const p = fract(t / crane.period + crane.cycleOffset)
  // Trolley position: 0 = over the vessel, 1 = over the quay apron
  let g: number
  if (p < 0.2) g = 0
  else if (p < 0.5) g = smoothstep(0.2, 0.5, p)
  else if (p < 0.8) g = 1
  else g = 1 - smoothstep(0.8, 1, p)

  // Hoist: 0 = raised, 1 = lowered onto the target
  const h = track(p, [
    [0, 0],
    [0.1, 1],
    [0.2, 1],
    [0.3, 0],
    [0.5, 0],
    [0.6, 1],
    [0.7, 1],
    [0.8, 0],
    [1, 0],
  ])

  const targetY = g > 0.5 ? downLandY : downShipY
  const spreaderY = lerp(upY, targetY, h)

  return {
    trolleyZ: lerp(LAYOUT.trolleyShipZ, LAYOUT.trolleyLandZ, g),
    spreaderY,
    cableLength: LAYOUT.boomY - spreaderY,
    carrying: p >= 0.12 && p < 0.66,
    extension: g,
  }
}

/* ------------------------------------------------------------------ */
/* Road loop                                                          */
/* ------------------------------------------------------------------ */

type LoopPoint = [number, number]

class LoopPath {
  private points: LoopPoint[]
  private durations: number[]
  total: number

  constructor(points: LoopPoint[], speedFactors: number[], baseSpeed = 17) {
    this.points = points
    this.durations = []
    let total = 0
    for (let i = 0; i < points.length; i++) {
      const a = points[i]
      const b = points[(i + 1) % points.length]
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      const dur = len / Math.max(1, baseSpeed * (speedFactors[i] ?? 1))
      this.durations.push(dur)
      total += dur
    }
    this.total = total
  }

  at(u: number): Pose {
    const wrapped = fract(u)
    let target = wrapped * this.total
    for (let i = 0; i < this.points.length; i++) {
      const dur = this.durations[i]
      if (target <= dur || i === this.points.length - 1) {
        const k = clamp01(target / Math.max(1e-6, dur))
        const a = this.points[i]
        const b = this.points[(i + 1) % this.points.length]
        return {
          x: lerp(a[0], b[0], k),
          y: LAYOUT.quayY,
          z: lerp(a[1], b[1], k),
          heading: headingFromVector(b[0] - a[0], b[1] - a[1]),
        }
      }
      target -= dur
    }
    return { x: this.points[0][0], y: LAYOUT.quayY, z: this.points[0][1], heading: 0 }
  }

  /** Segment index the object is currently on (used for job state). */
  segmentAt(u: number): number {
    let target = fract(u) * this.total
    for (let i = 0; i < this.points.length; i++) {
      if (target <= this.durations[i]) return i
      target -= this.durations[i]
    }
    return 0
  }
}

export const ROAD_LOOP = new LoopPath(
  [
    [-326, 18],
    [302, 18],
    [326, 30],
    [330, 70],
    [330, 238],
    [322, 262],
    [300, 270],
    [-300, 270],
    [-322, 262],
    [-330, 238],
    [-330, 70],
    [-326, 30],
  ],
  [0.38, 0.6, 0.8, 1, 0.8, 0.6, 0.85, 0.6, 0.8, 1, 0.8, 0.6],
)

export function truckPose(truck: Truck, t: number) {
  const u = truck.offset + (t * truck.speedFactor) / ROAD_LOOP.total
  const pose = ROAD_LOOP.at(u)
  const segment = ROAD_LOOP.segmentAt(u)
  return { ...pose, segment }
}

export function truckStatusAt(truck: Truck, t: number): Truck['status'] {
  if (truck.maintenance) return 'Maintenance'
  const { segment } = truckPose(truck, t)
  if (segment === 0) {
    // Slow quay road — working the berths
    const { x } = truckPose(truck, t)
    const nearBerth = Object.values(BERTH_X).some((bx) => Math.abs(x - bx) < 46)
    return nearBerth && truck.fuel > 15 ? 'Loading' : 'In Transit'
  }
  if (segment === 6) return 'Assigned'
  if (segment === 3 || segment === 9) return 'In Transit'
  return 'Available'
}

/* ------------------------------------------------------------------ */
/* Rail                                                               */
/* ------------------------------------------------------------------ */

export const TRAIN_LOOP = new LoopPath(
  [
    [-720, LAYOUT.railZ],
    [720, LAYOUT.railZ],
  ],
  [1, 1],
  9,
)

export function trainPose(offset: number, speedFactor: number, t: number) {
  const u = offset + (t * speedFactor) / TRAIN_LOOP.total
  return { ...TRAIN_LOOP.at(u), u: fract(u) }
}

/* ------------------------------------------------------------------ */
/* Containers                                                         */
/* ------------------------------------------------------------------ */

/** Modelled TEU for a box: 20 ft ISO types are 1 TEU, 40/45 ft types are 2 TEU. */
export function containerTEU(container: Container) {
  return container.iso.startsWith('2') ? 1 : 2
}

export function containerStatusAt(container: Container, t: number): ContainerStatus {
  const tl = container.timeline
  if (t < tl.loadAt) return 'Allocated'
  if (t < tl.yardAt) return 'Loading'
  if (t < tl.dispatchAt) return 'Yard'
  if (t < tl.deliverAt) return container.yardBay.startsWith('R') ? 'Rail Dispatch' : 'Road Dispatch'
  return 'Delivered'
}

/* ------------------------------------------------------------------ */
/* Status → visual tone helpers                                       */
/* ------------------------------------------------------------------ */

export type Tone = 'positive' | 'active' | 'warning' | 'critical' | 'inactive'

export function shipTone(ship: Ship): Tone {
  if (ship.delayed && ship.status !== 'Completed') return 'warning'
  switch (ship.status) {
    case 'Loading':
    case 'Approaching':
    case 'Arrived':
    case 'Berthed':
      return 'active'
    case 'Completed':
      return 'inactive'
    default:
      return 'inactive'
  }
}

export function craneTone(crane: Crane): Tone {
  switch (crane.status) {
    case 'Working':
      return 'active'
    case 'Idle':
      return 'positive'
    case 'Maintenance':
      return 'warning'
    case 'Failed':
      return 'critical'
  }
}

export function truckTone(truck: Truck): Tone {
  if (truck.fuel < 20) return 'warning'
  switch (truck.status) {
    case 'Loading':
    case 'Assigned':
    case 'In Transit':
      return 'active'
    case 'Available':
      return 'positive'
    case 'Maintenance':
      return 'critical'
  }
}

export const berthTone = (status: string): Tone => {
  switch (status) {
    case 'Occupied':
      return 'active'
    case 'Available':
      return 'positive'
    case 'Maintenance':
      return 'critical'
    case 'Unavailable':
      return 'critical'
    default:
      return 'inactive'
  }
}

export function warehouseFill(occupancy: number, capacity: number) {
  return capacity === 0 ? 0 : (occupancy / capacity) * 100
}

export { smoothstep }
