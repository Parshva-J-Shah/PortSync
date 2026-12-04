import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { Html } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Ship as ShipModel } from '@/types'
import { shipPose, shipTone, type Tone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { usePortStore } from '@/store/usePortStore'
import { getLatestShipPose, useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'
import { mulberry32 } from '@/simulation/rng'
import { cn } from '@/utils/math'

const CONTAINER_COLORS = ['#2f6fa8', '#a8812f', '#4a7c59', '#8a3b3b', '#5b656d', '#2f8f9c', '#7a5a8c']

const TONE_HEX: Record<Tone, string> = {
  positive: PALETTE.green,
  active: PALETTE.cyan,
  warning: PALETTE.amber,
  critical: PALETTE.red,
  inactive: '#91A5B5',
}

// Shared ship geometries & static materials across all 7 vessels
const DECK_MAT = new THREE.MeshStandardMaterial({ color: '#4a5b66', roughness: 0.85, metalness: 0.2 })
const BRIDGE_LOWER_MAT = new THREE.MeshStandardMaterial({ color: '#e3e9ec', roughness: 0.62, metalness: 0.06 })
const BRIDGE_UPPER_MAT = new THREE.MeshStandardMaterial({ color: '#eef3f5', roughness: 0.6 })
const WINDOW_NIGHT_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.window, emissive: '#ffcf8a', emissiveIntensity: 1.4, roughness: 0.3, metalness: 0.3 })
const WINDOW_DAY_MAT = new THREE.MeshStandardMaterial({ color: '#2a4453', emissive: '#0b1a22', emissiveIntensity: 0.1, roughness: 0.3, metalness: 0.3 })
const FUNNEL_TOP_MAT = new THREE.MeshStandardMaterial({ color: '#1b2830', roughness: 0.7 })
const CARGO_BOX_GEO = new THREE.BoxGeometry(12.2, 2.6, 2.44)
const CARGO_BOX_MAT = new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0.15 })
const MAST_GEO = new THREE.CylinderGeometry(0.16, 0.2, 9, 6)
const MAST_MAT = new THREE.MeshStandardMaterial({ color: '#8fa4b1', metalness: 0.6, roughness: 0.5 })
const MAST_LIGHT_GEO = new THREE.SphereGeometry(0.3, 6, 6)
const NAV_LIGHT_GEO = new THREE.SphereGeometry(0.42, 6, 6)
const MAST_LIGHT_MAT = new THREE.MeshBasicMaterial({ color: '#ffffff' })
const PORT_LIGHT_MAT = new THREE.MeshBasicMaterial({ color: '#ff4b4b' })
const STBD_LIGHT_MAT = new THREE.MeshBasicMaterial({ color: '#4bff8a' })

interface ShipProps {
  ship: ShipModel
  selected: boolean
  showLabel: boolean
  mode: 'night' | 'day'
}

function ShipBase({ ship, selected, showLabel, mode }: ShipProps) {
  const group = useRef<THREE.Group>(null)
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)

  const beam = ship.loa * 0.156
  const hullHeight = 18

  const hullGeometry = useMemo(() => {
    const L = ship.loa
    const B = beam
    const shape = new THREE.Shape()
    shape.moveTo(-L / 2, -B / 2 + 9)
    shape.quadraticCurveTo(-L / 2, -B / 2, -L / 2 + 16, -B / 2)
    shape.lineTo(L / 2 - 36, -B / 2)
    shape.quadraticCurveTo(L / 2 - 12, -B / 2, L / 2, 0)
    shape.quadraticCurveTo(L / 2 - 12, B / 2, L / 2 - 36, B / 2)
    shape.lineTo(-L / 2 + 16, B / 2)
    shape.quadraticCurveTo(-L / 2, B / 2, -L / 2, -B / 2 + 9)
    shape.closePath()

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: hullHeight,
      bevelEnabled: false,
      curveSegments: 10,
    })
    geo.rotateX(-Math.PI / 2)
    geo.translate(0, -6, 0)
    geo.computeVertexNormals()
    return geo
  }, [ship.loa, beam])

  useEffect(() => () => hullGeometry.dispose(), [hullGeometry])

  const deckContainers = useMemo(() => {
    const rng = mulberry32(9000 + ship.loa)
    const startX = -ship.loa / 2 + 54
    const endX = ship.loa / 2 - 40
    const cols = Math.max(3, Math.floor((endX - startX) / 13))
    const rows = ship.decks.rows
    const tiers = ship.decks.tiers
    const items: { pos: [number, number, number]; color: string }[] = []
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const height = Math.max(1, tiers - (c % 3 === 2 ? 1 : 0) - (r === rows - 1 ? 1 : 0))
        for (let tI = 0; tI < height; tI++) {
          if (rng() < 0.06) continue
          items.push({
            pos: [
              startX + c * 13 + 6,
              12 + 1.35 + tI * 2.64,
              (r - (rows - 1) / 2) * 2.62,
            ],
            color: CONTAINER_COLORS[Math.floor(rng() * CONTAINER_COLORS.length)],
          })
        }
      }
    }
    return items
  }, [ship.loa, ship.decks.rows, ship.decks.tiers])

  const instanced = useRef<THREE.InstancedMesh>(null)

  useEffect(() => {
    if (!instanced.current) return
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    deckContainers.forEach((item, i) => {
      dummy.position.set(...item.pos)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      instanced.current!.setMatrixAt(i, dummy.matrix)
      instanced.current!.setColorAt(i, color.set(item.color))
    })
    instanced.current.instanceMatrix.needsUpdate = true
    if (instanced.current.instanceColor) instanced.current.instanceColor.needsUpdate = true
  }, [deckContainers])

  const poseInit = useRef(false)

  // Deterministic motion in demo mode; authoritative backend poses with bounded smoothing when connected.
  useFrame((_, delta) => {
    if (!group.current) return
    const t = simClock.t
    const backend = useBackendStore.getState()
    const running = usePortStore.getState().mode === 'running'
    const bp = backend.appMode !== 'demo' ? getLatestShipPose(ship.id) : undefined

    const targetX = bp ? bp.position.x : shipPose(ship, t).x
    const targetZ = bp ? bp.position.z : shipPose(ship, t).z
    const targetHeading = bp ? bp.heading : shipPose(ship, t).heading

    const inWater =
      targetZ < -4 && (ship.status === 'Approaching' || ship.status === 'Delayed' || ship.status === 'Scheduled' || ship.status === 'Completed')
    const bob = inWater ? Math.sin(t * 0.5 + ship.loa) * 0.16 : Math.sin(t * 0.32 + ship.loa) * 0.05

    if (!bp || !running || backend.appMode === 'connection_lost' || !poseInit.current) {
      group.current.position.set(targetX, bob, targetZ)
      group.current.rotation.y = targetHeading
      poseInit.current = true
    } else {
      const dx = targetX - group.current.position.x
      const dz = targetZ - group.current.position.z
      if (dx * dx + dz * dz > 1225) {
        group.current.position.set(targetX, bob, targetZ)
        group.current.rotation.y = targetHeading
      } else {
        const alpha = Math.min(1, delta * 10)
        group.current.position.set(
          group.current.position.x + dx * alpha,
          bob,
          group.current.position.z + dz * alpha,
        )
        let dHead = ((targetHeading - group.current.rotation.y + Math.PI) % (Math.PI * 2)) - Math.PI
        if (dHead < -Math.PI) dHead += Math.PI * 2
        group.current.rotation.y += dHead * alpha
      }
    }
    group.current.rotation.z = inWater ? Math.sin(t * 0.42 + ship.loa) * 0.006 : 0
  })

  const tone = shipTone(ship)
  const accent = TONE_HEX[tone]
  const night = mode === 'night'

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    select({ kind: 'ship', id: ship.id })
  }

  return (
    <group ref={group} onClick={onClick} onPointerOver={() => setHovered(true)} onPointerOut={() => setHovered(false)}>
      {/* Hull */}
      <mesh geometry={hullGeometry} castShadow receiveShadow>
        <meshStandardMaterial
          color={ship.livery}
          roughness={0.62}
          metalness={0.28}
          emissive={hovered || selected ? accent : '#000000'}
          emissiveIntensity={hovered || selected ? 0.22 : 0}
        />
      </mesh>

      {/* Deck */}
      <mesh position={[0, 12.1, 0]} material={DECK_MAT} castShadow receiveShadow>
        <boxGeometry args={[ship.loa * 0.96, 0.45, beam * 0.94]} />
      </mesh>

      {/* Hull accent stripe */}
      <mesh position={[0, 9.4, 0]}>
        <boxGeometry args={[ship.loa * 0.94, 0.7, beam + 0.12]} />
        <meshStandardMaterial color={ship.livery} roughness={0.5} metalness={0.4} />
      </mesh>

      {/* Superstructure */}
      <group position={[-ship.loa / 2 + 26, 12, 0]}>
        <mesh position={[0, 8.6, 0]} material={BRIDGE_LOWER_MAT} castShadow>
          <boxGeometry args={[22, 17.2, beam * 0.72]} />
        </mesh>
        <mesh position={[0, 15.4, 0]} material={BRIDGE_UPPER_MAT} castShadow>
          <boxGeometry args={[24, 2.4, beam * 0.9]} />
        </mesh>
        {/* Bridge windows */}
        <mesh position={[11.2, 15.5, 0]} material={night ? WINDOW_NIGHT_MAT : WINDOW_DAY_MAT}>
          <boxGeometry args={[0.2, 1.1, beam * 0.78]} />
        </mesh>
        {/* Funnel */}
        <mesh position={[-6, 15.5, 0]} castShadow>
          <cylinderGeometry args={[2.5, 2.8, 7.4, 10]} />
          <meshStandardMaterial color={ship.livery} roughness={0.55} metalness={0.3} />
        </mesh>
        <mesh position={[-6, 19.4, 0]} material={FUNNEL_TOP_MAT}>
          <cylinderGeometry args={[2.62, 2.62, 0.9, 10]} />
        </mesh>
      </group>

      {/* Deck cargo */}
      <instancedMesh
        ref={instanced}
        args={[CARGO_BOX_GEO, CARGO_BOX_MAT, deckContainers.length]}
        castShadow
        receiveShadow
      />

      {/* Bow mast + nav lights */}
      <mesh position={[ship.loa / 2 - 8, 17, 0]} geometry={MAST_GEO} material={MAST_MAT} />
      <mesh position={[ship.loa / 2 - 8, 21.6, 0]} geometry={MAST_LIGHT_GEO} material={MAST_LIGHT_MAT} />
      <mesh position={[-2, 15.6, -beam / 2]} geometry={NAV_LIGHT_GEO} material={PORT_LIGHT_MAT} />
      <mesh position={[-2, 15.6, beam / 2]} geometry={NAV_LIGHT_GEO} material={STBD_LIGHT_MAT} />

      {/* Status hull light strip */}
      <mesh position={[0, 9.4, beam / 2 + 0.1]}>
        <boxGeometry args={[ship.loa * 0.5, 0.16, 0.08]} />
        <meshBasicMaterial color={accent} transparent opacity={0.85} />
      </mesh>

      {showLabel ? (
        <Html position={[0, 34, 0]} center distanceFactor={320} zIndexRange={[20, 0]} eps={2} className="ps-label">
          <div className={cn('ps-label-pill', selected && 'border-cyan/60 text-cyan')}>
            {ship.name.replace('MV ', '')} · {ship.status}
          </div>
        </Html>
      ) : null}
    </group>
  )
}

export const Ship = memo(ShipBase, (a, b) => {
  return (
    a.ship.status === b.ship.status &&
    a.ship.name === b.ship.name &&
    a.ship.berthId === b.ship.berthId &&
    a.ship.delayed === b.ship.delayed &&
    a.ship.loa === b.ship.loa &&
    a.ship.departedAt === b.ship.departedAt &&
    a.ship.holdAt === b.ship.holdAt &&
    a.ship.resumeAt === b.ship.resumeAt &&
    a.ship.delayMin === b.ship.delayMin &&
    a.selected === b.selected &&
    a.showLabel === b.showLabel &&
    a.mode === b.mode
  )
})

