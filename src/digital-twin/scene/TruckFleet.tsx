import { memo, useMemo, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Truck } from '@/types'
import { truckPose, truckTone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'

const TONE_HEX = {
  positive: PALETTE.green,
  active: PALETTE.cyan,
  warning: PALETTE.amber,
  critical: PALETTE.red,
  inactive: '#91A5B5',
} as const

function TruckUnit({ truck, selected }: { truck: Truck; selected: boolean }) {
  const group = useRef<THREE.Group>(null)
  const beacon = useRef<THREE.MeshBasicMaterial>(null)
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)

  const tone = truckTone(truck)
  const accent = TONE_HEX[tone]

  const wheels = useMemo(
    () => [
      [5.1, 0.6],
      [1.6, 0.6],
      [-3.4, 0.6],
      [-5.2, 0.6],
    ],
    [],
  )

  const poseInit = useRef(false)

  useFrame((_, delta) => {
    if (!group.current) return
    const backend = useBackendStore.getState()
    const running = usePortStore.getState().mode === 'running'
    const tp = backend.appMode !== 'demo' ? backend.poses?.trucks.find((t) => t.id === truck.id) : undefined

    if (!tp && truck.maintenance) {
      group.current.position.set(-238, LAYOUT.quayY, 214)
      group.current.rotation.y = -0.4
      poseInit.current = true
      return
    }

    const pose = tp
      ? { x: tp.position.x, z: tp.position.z, heading: tp.heading }
      : truckPose(truck, simClock.t)

    if (!tp || !running || backend.appMode === 'connection_lost' || !poseInit.current) {
      group.current.position.set(pose.x, LAYOUT.quayY + 0.05, pose.z)
      group.current.rotation.y = pose.heading
      poseInit.current = true
    } else {
      const dx = pose.x - group.current.position.x
      const dz = pose.z - group.current.position.z
      if (dx * dx + dz * dz > 1225) {
        group.current.position.set(pose.x, LAYOUT.quayY + 0.05, pose.z)
        group.current.rotation.y = pose.heading
      } else {
        const alpha = Math.min(1, delta * 12)
        group.current.position.set(
          group.current.position.x + dx * alpha,
          LAYOUT.quayY + 0.05,
          group.current.position.z + dz * alpha,
        )
        let dHead = ((pose.heading - group.current.rotation.y + Math.PI) % (Math.PI * 2)) - Math.PI
        if (dHead < -Math.PI) dHead += Math.PI * 2
        group.current.rotation.y += dHead * alpha
      }
    }

    if (beacon.current) {
      const blink = truck.status === 'Loading' ? Math.sin(performance.now() / 260) > 0 : true
      beacon.current.opacity = truck.maintenance ? 0.2 : blink ? 1 : 0.2
    }
  })

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    select({ kind: 'truck', id: truck.id })
  }

  const carrying = !truck.maintenance && truck.status !== 'Available'

  return (
    <group
      ref={group}
      onClick={onClick}
      onPointerOver={() => setHovered(true)}
      onPointerOut={() => setHovered(false)}
    >
      {/* Chassis */}
      <mesh position={[0, 1.05, 0]} castShadow>
        <boxGeometry args={[13.6, 0.4, 2.5]} />
        <meshStandardMaterial color="#2a3742" roughness={0.7} metalness={0.3} />
      </mesh>
      {/* Cab */}
      <mesh position={[5.4, 2.1, 0]} castShadow>
        <boxGeometry args={[2.9, 2.4, 2.55]} />
        <meshStandardMaterial
          color={hovered || selected ? accent : '#3f7f9c'}
          roughness={0.45}
          metalness={0.35}
          emissive={selected ? accent : '#000'}
          emissiveIntensity={selected ? 0.28 : 0}
        />
      </mesh>
      {/* Windscreen */}
      <mesh position={[6.87, 2.45, 0]}>
        <boxGeometry args={[0.12, 1.1, 2.1]} />
        <meshStandardMaterial color="#0f2029" roughness={0.15} metalness={0.6} />
      </mesh>
      {/* Amber beacon */}
      <mesh position={[5.4, 3.45, 0]}>
        <sphereGeometry args={[0.24, 6, 6]} />
        <meshBasicMaterial ref={beacon} color={accent} transparent />
      </mesh>
      {/* Trailer bed */}
      <mesh position={[-2.4, 1.45, 0]} castShadow>
        <boxGeometry args={[11.4, 0.32, 2.5]} />
        <meshStandardMaterial color="#39464f" roughness={0.8} metalness={0.2} />
      </mesh>
      {/* Container on the trailer */}
      {carrying ? (
        <mesh position={[-2.4, 2.92, 0]} castShadow>
          <boxGeometry args={[11.8, 2.6, 2.42]} />
          <meshStandardMaterial
            color={truck.status === 'Loading' ? '#a8812f' : '#2f6fa8'}
            roughness={0.78}
            metalness={0.16}
          />
        </mesh>
      ) : null}
      {/* Wheels */}
      {wheels.map(([x, r], i) => (
        <mesh key={i} position={[x, r, 1.18]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[r, r, 0.42, 10]} />
          <meshStandardMaterial color="#111a20" roughness={0.9} />
        </mesh>
      ))}
      {wheels.map(([x, r], i) => (
        <mesh key={`b-${i}`} position={[x, r, -1.18]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[r, r, 0.42, 10]} />
          <meshStandardMaterial color="#111a20" roughness={0.9} />
        </mesh>
      ))}
    </group>
  )
}

const TruckMemo = memo(TruckUnit, (a, b) => {
  return (
    a.truck.status === b.truck.status &&
    a.truck.fuel === b.truck.fuel &&
    a.truck.maintenance === b.truck.maintenance &&
    a.truck.driverId === b.truck.driverId &&
    a.truck.currentJob === b.truck.currentJob &&
    a.selected === b.selected
  )
})

export function TruckFleet({ trucks, selectedId }: { trucks: Truck[]; selectedId: string | null }) {
  return (
    <group>
      {trucks.map((truck) => (
        <TruckMemo key={truck.id} truck={truck} selected={selectedId === truck.id} />
      ))}
    </group>
  )
}
