import { memo, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Truck } from '@/types'
import { truckPose, truckTone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { getLatestTruckPose, useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'

const TONE_HEX = {
  positive: PALETTE.green,
  active: PALETTE.cyan,
  warning: PALETTE.amber,
  critical: PALETTE.red,
  inactive: '#91A5B5',
} as const

// Shared truck geometries & static materials across all 12 vehicles
const CHASSIS_GEO = new THREE.BoxGeometry(13.6, 0.4, 2.5)
const CAB_GEO = new THREE.BoxGeometry(2.9, 2.4, 2.55)
const WINDSCREEN_GEO = new THREE.BoxGeometry(0.12, 1.1, 2.1)
const BEACON_GEO = new THREE.SphereGeometry(0.24, 6, 6)
const TRAILER_GEO = new THREE.BoxGeometry(11.4, 0.32, 2.5)
const CONTAINER_GEO = new THREE.BoxGeometry(11.8, 2.6, 2.42)
const WHEEL_GEO = new THREE.CylinderGeometry(0.6, 0.6, 0.42, 10)

const CHASSIS_MAT = new THREE.MeshStandardMaterial({ color: '#2a3742', roughness: 0.7, metalness: 0.3 })
const CAB_DEFAULT_MAT = new THREE.MeshStandardMaterial({ color: '#3f7f9c', roughness: 0.45, metalness: 0.35 })
const WINDSCREEN_MAT = new THREE.MeshStandardMaterial({ color: '#0f2029', roughness: 0.15, metalness: 0.6 })
const TRAILER_MAT = new THREE.MeshStandardMaterial({ color: '#39464f', roughness: 0.8, metalness: 0.2 })
const CONTAINER_LOADING_MAT = new THREE.MeshStandardMaterial({ color: '#a8812f', roughness: 0.78, metalness: 0.16 })
const CONTAINER_TRANSIT_MAT = new THREE.MeshStandardMaterial({ color: '#2f6fa8', roughness: 0.78, metalness: 0.16 })
const WHEEL_MAT = new THREE.MeshStandardMaterial({ color: '#111a20', roughness: 0.9 })

const WHEEL_POSITIONS: ReadonlyArray<[number, number, number]> = [
  [5.1, 0.6, 1.18],
  [1.6, 0.6, 1.18],
  [-3.4, 0.6, 1.18],
  [-5.2, 0.6, 1.18],
  [5.1, 0.6, -1.18],
  [1.6, 0.6, -1.18],
  [-3.4, 0.6, -1.18],
  [-5.2, 0.6, -1.18],
]

const WHEEL_LOCAL_MATRICES = WHEEL_POSITIONS.map(([x, y, z]) => {
  const m = new THREE.Matrix4()
  m.makeRotationX(Math.PI / 2)
  m.setPosition(x, y, z)
  return m
})

const TMP_WHEEL_MATRIX = new THREE.Matrix4()

function TruckUnit({
  truck,
  index,
  wheelsRef,
  selected,
}: {
  truck: Truck
  index: number
  wheelsRef: React.RefObject<THREE.InstancedMesh>
  selected: boolean
}) {
  const group = useRef<THREE.Group>(null)
  const beacon = useRef<THREE.MeshBasicMaterial>(null)
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)

  const tone = truckTone(truck)
  const accent = TONE_HEX[tone]
  const poseInit = useRef(false)

  useFrame((_, delta) => {
    if (!group.current) return
    const backend = useBackendStore.getState()
    const running = usePortStore.getState().mode === 'running'
    const tp = backend.appMode !== 'demo' ? getLatestTruckPose(truck.id) : undefined

    if (!tp && truck.maintenance) {
      group.current.position.set(-238, LAYOUT.quayY, 214)
      group.current.rotation.y = -0.4
      poseInit.current = true
    } else {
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
    }

    const inst = wheelsRef.current
    if (inst) {
      group.current.updateMatrix()
      const base = index * WHEEL_LOCAL_MATRICES.length
      for (let w = 0; w < WHEEL_LOCAL_MATRICES.length; w += 1) {
        TMP_WHEEL_MATRIX.multiplyMatrices(group.current.matrix, WHEEL_LOCAL_MATRICES[w])
        inst.setMatrixAt(base + w, TMP_WHEEL_MATRIX)
      }
      inst.instanceMatrix.needsUpdate = true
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
      <mesh position={[0, 1.05, 0]} geometry={CHASSIS_GEO} material={CHASSIS_MAT} castShadow />
      {/* Cab */}
      {hovered || selected ? (
        <mesh position={[5.4, 2.1, 0]} geometry={CAB_GEO} castShadow>
          <meshStandardMaterial
            color={accent}
            roughness={0.45}
            metalness={0.35}
            emissive={selected ? accent : '#000'}
            emissiveIntensity={selected ? 0.28 : 0}
          />
        </mesh>
      ) : (
        <mesh position={[5.4, 2.1, 0]} geometry={CAB_GEO} material={CAB_DEFAULT_MAT} castShadow />
      )}
      {/* Windscreen */}
      <mesh position={[6.87, 2.45, 0]} geometry={WINDSCREEN_GEO} material={WINDSCREEN_MAT} />
      {/* Amber beacon */}
      <mesh position={[5.4, 3.45, 0]} geometry={BEACON_GEO}>
        <meshBasicMaterial ref={beacon} color={accent} transparent />
      </mesh>
      {/* Trailer bed */}
      <mesh position={[-2.4, 1.45, 0]} geometry={TRAILER_GEO} material={TRAILER_MAT} castShadow />
      {/* Container on the trailer */}
      {carrying ? (
        <mesh
          position={[-2.4, 2.92, 0]}
          geometry={CONTAINER_GEO}
          material={truck.status === 'Loading' ? CONTAINER_LOADING_MAT : CONTAINER_TRANSIT_MAT}
          castShadow
        />
      ) : null}
    </group>
  )
}

const TruckMemo = memo(TruckUnit, (a, b) => {
  return (
    a.index === b.index &&
    a.truck.status === b.truck.status &&
    a.truck.fuel === b.truck.fuel &&
    a.truck.maintenance === b.truck.maintenance &&
    a.truck.driverId === b.truck.driverId &&
    a.truck.currentJob === b.truck.currentJob &&
    a.selected === b.selected
  )
})

export const TruckFleet = memo(function TruckFleet({
  trucks,
  selectedId,
}: {
  trucks: Truck[]
  selectedId: string | null
}) {
  const wheelsRef = useRef<THREE.InstancedMesh>(null)

  return (
    <group>
      {trucks.map((truck, index) => (
        <TruckMemo
          key={truck.id}
          truck={truck}
          index={index}
          wheelsRef={wheelsRef}
          selected={selectedId === truck.id}
        />
      ))}
      <instancedMesh
        ref={wheelsRef}
        args={[WHEEL_GEO, WHEEL_MAT, Math.max(1, trucks.length * 8)]}
        frustumCulled={false}
      />
    </group>
  )
})
