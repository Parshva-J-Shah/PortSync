import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { usePortStore } from '@/store/usePortStore'
import { simClock } from '@/simulation/loop'
import { shipPose } from '@/simulation/model'
import { LAYOUT } from '@/simulation/layout'

interface BeaconDef {
  id: string
  color: string
  y: number
}

/**
 * Operational event markers. Failed gantries, maintenance windows and vessels
 * held at anchorage get a pulsing marker so issues are visible from any camera.
 */
export function StatusBeacons() {
  const ships = usePortStore((s) => s.ships)
  const cranes = usePortStore((s) => s.cranes)
  const group = useRef<THREE.Group>(null)
  const markers = useRef<Map<string, THREE.Group>>(new Map())

  const beaconDefs: (BeaconDef & { x: number; z: number })[] = []
  cranes.forEach((crane) => {
    if (crane.status === 'Failed' || crane.status === 'Maintenance') {
      beaconDefs.push({
        id: `crane-${crane.id}`,
        color: crane.status === 'Failed' ? '#FF555F' : '#FFC15C',
        y: LAYOUT.quayY + 8,
        x: crane.x,
        z: 20,
      })
    }
  })
  ships.forEach((ship) => {
    if (ship.status === 'Delayed') {
      const pose = shipPose(ship, simClock.t)
      beaconDefs.push({
        id: `ship-${ship.id}`,
        color: '#FFC15C',
        y: 30,
        x: pose.x,
        z: pose.z,
      })
    }
  })

  useFrame(() => {
    const t = simClock.t
    markers.current.forEach((marker) => {
      const pulse = 1 + Math.sin(t * 3 + marker.position.x * 0.04) * 0.12
      marker.scale.setScalar(pulse)
    })
    if (group.current) group.current.visible = true
  })

  return (
    <group ref={group}>
      {beaconDefs.map((def) => (
        <group
          key={def.id}
          position={[def.x, def.y, def.z]}
          ref={(node) => {
            if (node) markers.current.set(def.id, node)
            else markers.current.delete(def.id)
          }}
        >
          <mesh position={[0, 6, 0]}>
            <cylinderGeometry args={[0.35, 0.35, 12, 6, 1, true]} />
            <meshBasicMaterial color={def.color} transparent opacity={0.25} depthWrite={false} />
          </mesh>
          <mesh position={[0, 12.4, 0]}>
            <sphereGeometry args={[1.35, 10, 10]} />
            <meshBasicMaterial color={def.color} transparent opacity={0.92} />
          </mesh>
          <mesh position={[0, 12.4, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[2.2, 3.4, 24]} />
            <meshBasicMaterial color={def.color} transparent opacity={0.35} side={THREE.DoubleSide} depthWrite={false} />
          </mesh>
        </group>
      ))}
    </group>
  )
}
