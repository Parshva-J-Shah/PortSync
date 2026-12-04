import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Crane, EnvironmentMode } from '@/types'
import { cranePose, craneTone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { getLatestCranePose, useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'

const BOOM_Y = LAYOUT.boomY
const LEG_A = LAYOUT.craneRailZ[0]
const LEG_B = LAYOUT.craneRailZ[1]

// Shared static geometries & materials across all 8 cranes
const LEG_GEO = new THREE.BoxGeometry(1.5, 23.8, 1.5)
const SILL_GEO = new THREE.BoxGeometry(1.1, 1.3, LEG_B - LEG_A)
const CROSS_GEO = new THREE.BoxGeometry(18.6, 1.4, 1.2)
const TOWER_GEO = new THREE.BoxGeometry(0.9, BOOM_Y - LAYOUT.quayY - 24, 0.9)
const BOOM_GEO = new THREE.BoxGeometry(2.4, 1.6, LAYOUT.boomEndZ - LAYOUT.boomStartZ)
const BOOM_TOP_GEO = new THREE.BoxGeometry(0.9, 0.6, LAYOUT.boomEndZ - LAYOUT.boomStartZ)
const HOUSE_GEO = new THREE.BoxGeometry(6, 4.4, 9)
const TROLLEY_GEO = new THREE.BoxGeometry(3.4, 1.6, 4.6)
const CAB_GEO = new THREE.BoxGeometry(2.2, 2.6, 2.6)
const CABLE_SIDE_GEO = new THREE.BoxGeometry(0.1, 1, 0.1)
const CABLE_CROSS_GEO = new THREE.BoxGeometry(2.4, 1, 0.1)
const SPREADER_GEO = new THREE.BoxGeometry(12.4, 0.7, 2.8)
const LOAD_GEO = new THREE.BoxGeometry(12.2, 2.6, 2.44)
const BEACON_GEO = new THREE.SphereGeometry(0.55, 8, 8)
const RAIL_TRUCK_GEO = new THREE.BoxGeometry(2.4, 1.2, 2.8)
const RING_GEO = new THREE.RingGeometry(15, 17, 32)

const LEG_MAT_BASE = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, metalness: 0.45 })
const BOOM_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steel, roughness: 0.5, metalness: 0.55 })
const STEEL_DARK_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steelDark, roughness: 0.6, metalness: 0.5 })
const HOUSE_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steelDark, roughness: 0.65, metalness: 0.35 })
const TROLLEY_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steelDark, roughness: 0.55, metalness: 0.5 })
const CAB_NIGHT_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.glass, emissive: '#1b5f7d', emissiveIntensity: 0.8, roughness: 0.25, metalness: 0.4 })
const CAB_DAY_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.glass, emissive: '#0c2431', emissiveIntensity: 0.2, roughness: 0.25, metalness: 0.4 })
const CABLE_SIDE_MAT = new THREE.MeshStandardMaterial({ color: '#b9c7cf', metalness: 0.7, roughness: 0.3 })
const CABLE_CROSS_MAT = new THREE.MeshStandardMaterial({ color: '#6c7f8a', metalness: 0.6, roughness: 0.4 })
const LOAD_MAT = new THREE.MeshStandardMaterial({ color: '#2f6fa8', roughness: 0.78, metalness: 0.18 })
const RAIL_TRUCK_MAT = new THREE.MeshStandardMaterial({ color: '#1b262e', roughness: 0.7, metalness: 0.4 })

const NON_SIGNAL_LEGS: ReadonlyArray<[number, number]> = [
  [-8.4, LEG_B],
  [8.4, LEG_A],
  [8.4, LEG_B],
]

/** Instanced static structural frame batch shared across all gantry cranes (-170 draw calls). */
export const StaticCraneFrames = memo(function StaticCraneFrames({
  cranes,
  selectedId,
}: {
  cranes: Crane[]
  selectedId: string | null
}) {
  const select = usePortStore((s) => s.select)
  const legRef = useRef<THREE.InstancedMesh>(null)
  const boomRef = useRef<THREE.InstancedMesh>(null)
  const sillRef = useRef<THREE.InstancedMesh>(null)
  const crossRef = useRef<THREE.InstancedMesh>(null)
  const towerRef = useRef<THREE.InstancedMesh>(null)
  const boomTopRef = useRef<THREE.InstancedMesh>(null)
  const houseRef = useRef<THREE.InstancedMesh>(null)
  const truckRef = useRef<THREE.InstancedMesh>(null)

  const n = cranes.length
  const xsKey = cranes.map((c) => `${c.x}:${c.id === selectedId ? 1 : 0}`).join(',')

  useLayoutEffect(() => {
    if (!n) return
    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    let li = 0
    let si = 0
    let ci = 0
    let ti = 0
    let ri = 0
    cranes.forEach((crane, idx) => {
      const cx = crane.x
      col.set(crane.id === selectedId ? '#a8c0cd' : PALETTE.steel)
      for (const [lx, lz] of NON_SIGNAL_LEGS) {
        dummy.position.set(cx + lx, LAYOUT.quayY + 11.9, lz)
        dummy.updateMatrix()
        legRef.current?.setMatrixAt(li, dummy.matrix)
        legRef.current?.setColorAt(li, col)
        li += 1
      }
      dummy.position.set(cx, BOOM_Y, (LAYOUT.boomStartZ + LAYOUT.boomEndZ) / 2)
      dummy.updateMatrix()
      boomRef.current?.setMatrixAt(idx, dummy.matrix)

      for (const lx of [-8.4, 8.4]) {
        dummy.position.set(cx + lx, LAYOUT.quayY + 23, (LEG_A + LEG_B) / 2)
        dummy.updateMatrix()
        sillRef.current?.setMatrixAt(si++, dummy.matrix)
      }
      for (const lz of [LEG_A, LEG_B]) {
        dummy.position.set(cx, LAYOUT.quayY + 23.6, lz)
        dummy.updateMatrix()
        crossRef.current?.setMatrixAt(ci++, dummy.matrix)
      }
      for (const lz of [LEG_A, LEG_B]) {
        for (const lx of [-6.2, 6.2]) {
          dummy.position.set(cx + lx, (LAYOUT.quayY + 24 + BOOM_Y) / 2, lz)
          dummy.updateMatrix()
          towerRef.current?.setMatrixAt(ti++, dummy.matrix)
        }
      }
      dummy.position.set(cx, BOOM_Y + 1.5, (LAYOUT.boomStartZ + LAYOUT.boomEndZ) / 2)
      dummy.updateMatrix()
      boomTopRef.current?.setMatrixAt(idx, dummy.matrix)

      dummy.position.set(cx, BOOM_Y + 3.2, 15)
      dummy.updateMatrix()
      houseRef.current?.setMatrixAt(idx, dummy.matrix)

      for (const lz of [LEG_A, LEG_B]) {
        for (const lx of [-8.4, 8.4]) {
          dummy.position.set(cx + lx, LAYOUT.quayY + 0.6, lz)
          dummy.updateMatrix()
          truckRef.current?.setMatrixAt(ri++, dummy.matrix)
        }
      }
    })
    for (const ref of [legRef, boomRef, sillRef, crossRef, towerRef, boomTopRef, houseRef, truckRef]) {
      if (ref.current) ref.current.instanceMatrix.needsUpdate = true
    }
    if (legRef.current?.instanceColor) legRef.current.instanceColor.needsUpdate = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n, xsKey])

  if (!n) return null
  return (
    <group>
      <instancedMesh
        ref={legRef}
        args={[LEG_GEO, LEG_MAT_BASE, n * 3]}
        castShadow
        onClick={(e) => {
          if (e.instanceId === undefined) return
          e.stopPropagation()
          const c = cranes[Math.floor(e.instanceId / 3)]
          if (c) select({ kind: 'crane', id: c.id })
        }}
      />
      <instancedMesh
        ref={boomRef}
        args={[BOOM_GEO, BOOM_MAT, n]}
        castShadow
        onClick={(e) => {
          if (e.instanceId === undefined) return
          e.stopPropagation()
          const c = cranes[e.instanceId]
          if (c) select({ kind: 'crane', id: c.id })
        }}
      />
      <instancedMesh ref={sillRef} args={[SILL_GEO, STEEL_DARK_MAT, n * 2]} castShadow />
      <instancedMesh ref={crossRef} args={[CROSS_GEO, STEEL_DARK_MAT, n * 2]} castShadow />
      <instancedMesh ref={towerRef} args={[TOWER_GEO, BOOM_MAT, n * 4]} castShadow />
      <instancedMesh ref={boomTopRef} args={[BOOM_TOP_GEO, STEEL_DARK_MAT, n]} />
      <instancedMesh ref={houseRef} args={[HOUSE_GEO, HOUSE_MAT, n]} castShadow />
      <instancedMesh ref={truckRef} args={[RAIL_TRUCK_GEO, RAIL_TRUCK_MAT, n * 4]} />
    </group>
  )
})

interface CraneProps {
  crane: Crane
  selected: boolean
  mode: EnvironmentMode
}

function GantryCraneBase({ crane, selected, mode }: CraneProps) {
  const trolley = useRef<THREE.Group>(null)
  const spreader = useRef<THREE.Group>(null)
  const cables = useRef<THREE.Group>(null)
  const load = useRef<THREE.Group>(null)
  const beacon = useRef<THREE.MeshBasicMaterial>(null)
  const structure = useRef<THREE.MeshStandardMaterial>(null)
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)

  const tone = craneTone(crane)
  const accent =
    tone === 'critical'
      ? PALETTE.red
      : tone === 'warning'
        ? PALETTE.amber
        : tone === 'active'
          ? PALETTE.cyan
          : PALETTE.green

  useEffect(() => {
    if (!structure.current) return
    const color =
      crane.status === 'Failed'
        ? PALETTE.red
        : crane.status === 'Maintenance'
          ? PALETTE.amber
          : '#000000'
    structure.current.emissive.set(color)
    structure.current.emissiveIntensity =
      crane.status === 'Failed' ? 0.32 : crane.status === 'Maintenance' ? 0.16 : 0
  }, [crane.status])

  const poseInit = useRef(false)

  useFrame((_, delta) => {
    const backend = useBackendStore.getState()
    const running = usePortStore.getState().mode === 'running'
    const cp = backend.appMode !== 'demo' ? getLatestCranePose(crane.id) : undefined
    const target = cp
      ? { trolleyZ: cp.trolleyZ, spreaderY: cp.spreaderY, carrying: cp.carrying }
      : cranePose(crane, simClock.t, crane.status === 'Working')

    let nextZ = target.trolleyZ
    let nextY = target.spreaderY
    if (cp && running && backend.appMode === 'connected' && poseInit.current && trolley.current && spreader.current) {
      const alpha = Math.min(1, delta * 12)
      nextZ = trolley.current.position.z + (target.trolleyZ - trolley.current.position.z) * alpha
      nextY = spreader.current.position.y + (target.spreaderY - spreader.current.position.y) * alpha
    }
    poseInit.current = true
    const cable = Math.max(0.6, BOOM_Y - nextY)

    if (trolley.current) trolley.current.position.z = nextZ
    if (spreader.current) {
      spreader.current.position.z = nextZ
      spreader.current.position.y = nextY
    }
    if (cables.current) {
      cables.current.position.z = nextZ
      cables.current.position.y = BOOM_Y - cable / 2
      cables.current.scale.y = cable
    }
    if (load.current) load.current.visible = target.carrying
    if (beacon.current) {
      const blink = crane.status === 'Failed' || crane.status === 'Maintenance'
      beacon.current.opacity = blink ? (Math.sin(performance.now() / 220) > 0 ? 1 : 0.15) : 1
    }
  })

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    select({ kind: 'crane', id: crane.id })
  }

  return (
    <group
      position={[crane.x, 0, 0]}
      onClick={onClick}
      onPointerOver={() => setHovered(true)}
      onPointerOut={() => setHovered(false)}
    >
      {/* Signal / fault portal leg (remaining 3 legs & boom rendered in StaticCraneFrames) */}
      <mesh position={[-8.4, LAYOUT.quayY + 11.9, LEG_A]} geometry={LEG_GEO} castShadow>
        <meshStandardMaterial
          ref={structure}
          color={hovered || selected ? '#a8c0cd' : PALETTE.steel}
          roughness={0.55}
          metalness={0.45}
        />
      </mesh>

      {/* Trolley (moves along the boom) */}
      <group ref={trolley} position={[0, BOOM_Y, LAYOUT.trolleyShipZ]}>
        <mesh position={[0, -1.2, 0]} geometry={TROLLEY_GEO} material={TROLLEY_MAT} castShadow />
        <mesh position={[-2.6, -3.2, -1.4]} geometry={CAB_GEO} material={mode === 'night' ? CAB_NIGHT_MAT : CAB_DAY_MAT} />
      </group>

      {/* Hoist cables (unit height, scaled each frame) */}
      <group ref={cables} position={[0, BOOM_Y - 4, LAYOUT.trolleyShipZ]}>
        {[-1.1, 1.1].map((z) => (
          <mesh key={z} position={[0, 0, z]} geometry={CABLE_SIDE_GEO} material={CABLE_SIDE_MAT} />
        ))}
        <mesh geometry={CABLE_CROSS_GEO} material={CABLE_CROSS_MAT} />
      </group>

      {/* Spreader and carried container */}
      <group ref={spreader} position={[0, BOOM_Y - 4.2, LAYOUT.trolleyShipZ]}>
        <mesh geometry={SPREADER_GEO} castShadow>
          <meshStandardMaterial color={accent} metalness={0.5} roughness={0.4} />
        </mesh>
        <group ref={load} position={[0, -1.75, 0]} visible={false}>
          <mesh geometry={LOAD_GEO} material={LOAD_MAT} castShadow />
        </group>
      </group>

      {/* Beacon */}
      <mesh position={[0, BOOM_Y + 6.4, 12]} geometry={BEACON_GEO}>
        <meshBasicMaterial ref={beacon} color={accent} transparent />
      </mesh>

      {selected || hovered ? (
        <mesh position={[0, LAYOUT.quayY + 0.05, 20]} rotation={[-Math.PI / 2, 0, 0]} geometry={RING_GEO}>
          <meshBasicMaterial
            color={accent}
            transparent
            opacity={selected ? 0.35 : 0.18}
            side={THREE.DoubleSide}
          />
        </mesh>
      ) : null}
    </group>
  )
}

export const GantryCrane = memo(GantryCraneBase, (a, b) => {
  return (
    a.crane.status === b.crane.status &&
    a.crane.health === b.crane.health &&
    a.crane.assignedShipId === b.crane.assignedShipId &&
    a.crane.x === b.crane.x &&
    a.crane.berthId === b.crane.berthId &&
    a.selected === b.selected &&
    a.mode === b.mode
  )
})
