import { memo, useEffect, useRef, useState } from 'react'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Crane, EnvironmentMode } from '@/types'
import { cranePose, craneTone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'

const BOOM_Y = LAYOUT.boomY
const LEG_A = LAYOUT.craneRailZ[0]
const LEG_B = LAYOUT.craneRailZ[1]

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
    const cp = backend.appMode !== 'demo' ? backend.poses?.cranes.find((c) => c.id === crane.id) : undefined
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
      {/* Portal legs */}
      {[LEG_A, LEG_B].map((z) =>
        [-8.4, 8.4].map((x) => (
          <mesh key={`leg-${z}-${x}`} position={[x, LAYOUT.quayY + 11.9, z]} castShadow>
            <boxGeometry args={[1.5, 23.8, 1.5]} />
            <meshStandardMaterial
              ref={z === LEG_A && x === -8.4 ? structure : undefined}
              color={hovered || selected ? '#a8c0cd' : PALETTE.steel}
              roughness={0.55}
              metalness={0.45}
            />
          </mesh>
        )),
      )}

      {/* Sill beams */}
      {[-8.4, 8.4].map((x) => (
        <mesh key={`sill-${x}`} position={[x, LAYOUT.quayY + 23, (LEG_A + LEG_B) / 2]} castShadow>
          <boxGeometry args={[1.1, 1.3, LEG_B - LEG_A]} />
          <meshStandardMaterial color={PALETTE.steelDark} roughness={0.6} metalness={0.5} />
        </mesh>
      ))}

      {/* Cross beams at leg tops */}
      {[LEG_A, LEG_B].map((z) => (
        <mesh key={`cross-${z}`} position={[0, LAYOUT.quayY + 23.6, z]} castShadow>
          <boxGeometry args={[18.6, 1.4, 1.2]} />
          <meshStandardMaterial color={PALETTE.steelDark} roughness={0.6} metalness={0.5} />
        </mesh>
      ))}

      {/* A-frame towers up to the boom */}
      {[LEG_A, LEG_B].map((z) =>
        [-6.2, 6.2].map((x) => (
          <mesh
            key={`tower-${z}-${x}`}
            position={[x, (LAYOUT.quayY + 24 + BOOM_Y) / 2, z]}
            castShadow
          >
            <boxGeometry args={[0.9, BOOM_Y - LAYOUT.quayY - 24, 0.9]} />
            <meshStandardMaterial color={PALETTE.steel} roughness={0.55} metalness={0.45} />
          </mesh>
        )),
      )}

      {/* Boom */}
      <mesh position={[0, BOOM_Y, (LAYOUT.boomStartZ + LAYOUT.boomEndZ) / 2]} castShadow>
        <boxGeometry args={[2.4, 1.6, LAYOUT.boomEndZ - LAYOUT.boomStartZ]} />
        <meshStandardMaterial color={PALETTE.steel} roughness={0.5} metalness={0.55} />
      </mesh>
      <mesh position={[0, BOOM_Y + 1.5, (LAYOUT.boomStartZ + LAYOUT.boomEndZ) / 2]}>
        <boxGeometry args={[0.9, 0.6, LAYOUT.boomEndZ - LAYOUT.boomStartZ]} />
        <meshStandardMaterial color={PALETTE.steelDark} roughness={0.6} metalness={0.5} />
      </mesh>

      {/* Machinery house */}
      <mesh position={[0, BOOM_Y + 3.2, 15]} castShadow>
        <boxGeometry args={[6, 4.4, 9]} />
        <meshStandardMaterial color={PALETTE.steelDark} roughness={0.65} metalness={0.35} />
      </mesh>

      {/* Trolley (moves along the boom) */}
      <group ref={trolley} position={[0, BOOM_Y, LAYOUT.trolleyShipZ]}>
        <mesh position={[0, -1.2, 0]} castShadow>
          <boxGeometry args={[3.4, 1.6, 4.6]} />
          <meshStandardMaterial color={PALETTE.steelDark} roughness={0.55} metalness={0.5} />
        </mesh>
        <mesh position={[-2.6, -3.2, -1.4]} castShadow>
          <boxGeometry args={[2.2, 2.6, 2.6]} />
          <meshStandardMaterial
            color={PALETTE.glass}
            emissive={mode === 'night' ? '#1b5f7d' : '#0c2431'}
            emissiveIntensity={mode === 'night' ? 0.8 : 0.2}
            roughness={0.25}
            metalness={0.4}
          />
        </mesh>
      </group>

      {/* Hoist cables (unit height, scaled each frame) */}
      <group ref={cables} position={[0, BOOM_Y - 4, LAYOUT.trolleyShipZ]}>
        {[-1.1, 1.1].map((z) => (
          <mesh key={z} position={[0, 0, z]}>
            <boxGeometry args={[0.1, 1, 0.1]} />
            <meshStandardMaterial color="#b9c7cf" metalness={0.7} roughness={0.3} />
          </mesh>
        ))}
        <mesh>
          <boxGeometry args={[2.4, 1, 0.1]} />
          <meshStandardMaterial color="#6c7f8a" metalness={0.6} roughness={0.4} />
        </mesh>
      </group>

      {/* Spreader and carried container */}
      <group ref={spreader} position={[0, BOOM_Y - 4.2, LAYOUT.trolleyShipZ]}>
        <mesh castShadow>
          <boxGeometry args={[12.4, 0.7, 2.8]} />
          <meshStandardMaterial color={accent} metalness={0.5} roughness={0.4} />
        </mesh>
        <group ref={load} position={[0, -1.75, 0]} visible={false}>
          <mesh castShadow>
            <boxGeometry args={[12.2, 2.6, 2.44]} />
            <meshStandardMaterial color="#2f6fa8" roughness={0.78} metalness={0.18} />
          </mesh>
        </group>
      </group>

      {/* Beacon */}
      <mesh position={[0, BOOM_Y + 6.4, 12]}>
        <sphereGeometry args={[0.55, 8, 8]} />
        <meshBasicMaterial ref={beacon} color={accent} transparent />
      </mesh>

      {/* Rail trucks */}
      {[LEG_A, LEG_B].map((z) =>
        [-8.4, 8.4].map((x) => (
          <mesh key={`truck-${z}-${x}`} position={[x, LAYOUT.quayY + 0.6, z]}>
            <boxGeometry args={[2.4, 1.2, 2.8]} />
            <meshStandardMaterial color="#1b262e" roughness={0.7} metalness={0.4} />
          </mesh>
        )),
      )}

      {selected || hovered ? (
        <mesh position={[0, LAYOUT.quayY + 0.05, 20]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[15, 17, 32]} />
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
