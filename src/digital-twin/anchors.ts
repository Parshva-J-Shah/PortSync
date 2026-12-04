import * as THREE from 'three'
import type { Selection } from '@/types'
import { usePortStore } from '@/store/usePortStore'
import { shipPose, trainPose, truckPose } from '@/simulation/model'
import { BERTH_X, LAYOUT, WAREHOUSE_X } from '@/simulation/layout'

export interface Anchor {
  position: THREE.Vector3
  /** Y height for a selection ring lying on the ground/water. */
  groundY: number
  radius: number
  /** Ring x-stretch — ships read as an ellipse. */
  stretch: number
}

export function entityAnchor(selection: Selection | null, t: number): Anchor | null {
  if (!selection) return null
  const state = usePortStore.getState()

  switch (selection.kind) {
    case 'ship': {
      const ship = state.ships.find((s) => s.id === selection.id)
      if (!ship) return null
      const pose = shipPose(ship, t)
      const radius = ship.loa * 0.42
      return {
        position: new THREE.Vector3(pose.x, 0, pose.z),
        groundY: 0.35,
        radius,
        stretch: 1.6,
      }
    }
    case 'truck': {
      const truck = state.trucks.find((v) => v.id === selection.id)
      if (!truck) return null
      const pose = truckPose(truck, t)
      return {
        position: new THREE.Vector3(pose.x, LAYOUT.quayY, pose.z),
        groundY: LAYOUT.quayY + 0.12,
        radius: 11,
        stretch: 1.3,
      }
    }
    case 'crane': {
      const crane = state.cranes.find((c) => c.id === selection.id)
      if (!crane) return null
      return {
        position: new THREE.Vector3(crane.x, LAYOUT.quayY, 20),
        groundY: LAYOUT.quayY + 0.1,
        radius: 26,
        stretch: 1,
      }
    }
    case 'berth': {
      const x = BERTH_X[selection.id] ?? 0
      return {
        position: new THREE.Vector3(x, LAYOUT.quayY, 18),
        groundY: LAYOUT.quayY + 0.08,
        radius: 46,
        stretch: 0.55,
      }
    }
    case 'warehouse': {
      const idx = state.warehouses.findIndex((w) => w.id === selection.id)
      const x = WAREHOUSE_X[Math.max(0, idx) % WAREHOUSE_X.length]
      return {
        position: new THREE.Vector3(x, LAYOUT.quayY, LAYOUT.warehouseZ),
        groundY: LAYOUT.quayY + 0.1,
        radius: 62,
        stretch: 1,
      }
    }
    case 'train': {
      const pose = trainPose(state.train.offset, state.train.speedFactor, t)
      return {
        position: new THREE.Vector3(pose.x, LAYOUT.quayY, LAYOUT.railZ),
        groundY: LAYOUT.quayY + 0.45,
        radius: 90,
        stretch: 0.5,
      }
    }
    case 'container': {
      return {
        position: new THREE.Vector3(60, LAYOUT.quayY, 150),
        groundY: LAYOUT.quayY + 0.1,
        radius: 34,
        stretch: 1,
      }
    }
    default:
      return null
  }
}

export function entityPosition(selection: Selection | null, t: number) {
  const anchor = entityAnchor(selection, t)
  return anchor ? anchor.position.clone() : new THREE.Vector3(0, 0, 0)
}
