import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Html } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { LAYOUT, YARD_BAYS } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { mulberry32 } from '@/simulation/rng'
import { PALETTE } from '@/digital-twin/palette'
import type { ContainerStatus } from '@/types'

const YARD_LEVEL = LAYOUT.quayY
const CONT_H = 2.6
const CONT_L = 12.2
const CONT_W = 2.44

const BASE_COLORS = ['#2b4a5c', '#455a63', '#3f6a55', '#615433', '#4d5d6b', '#345a6b', '#6a4a44']

export const CONTAINER_STATUS_COLOR: Record<ContainerStatus, string> = {
  Waiting: '#5b6b74',
  Allocated: '#3d7d99',
  Loading: '#26d9ff',
  'In Transit': '#a8812f',
  Yard: '#4a7c59',
  'Rail Dispatch': '#7c6fb0',
  'Road Dispatch': '#8a6a3a',
  Delivered: '#2f6fa8',
}

interface Slot {
  x: number
  y: number
  z: number
  stack: number
  bay: string
}

function buildSlots(): Slot[] {
  const rng = mulberry32(4242)
  const slots: Slot[] = []

  const blocks = YARD_BAYS.filter((b) => b.id !== 'YE')
  blocks.forEach((bay) => {
    for (let row = 0; row < 4; row++) {
      const z = bay.z0 + 10 + row * 11
      for (let x = bay.x0 + 9; x <= bay.x1 - 9; x += 13.4) {
        const height = 1 + Math.floor(rng() * 4)
        for (let tier = 0; tier < height; tier++) {
          slots.push({ x, y: YARD_LEVEL + 1.32 + tier * CONT_H, z, stack: tier, bay: bay.id })
        }
      }
    }
  })

  // Yard E — rail buffer, longer low stacks
  for (let row = 0; row < 3; row++) {
    const z = 158 + row * 15
    for (let x = -290; x <= 290; x += 14.4) {
      const height = 1 + Math.floor(rng() * 3)
      for (let tier = 0; tier < height; tier++) {
        slots.push({ x, y: YARD_LEVEL + 1.32 + tier * CONT_H, z, stack: tier, bay: 'YE' })
      }
    }
  }
  return slots
}

export function ContainerYard({ visible, labels }: { visible: boolean; labels: boolean }) {
  const slots = useMemo(buildSlots, [])
  const mesh = useRef<THREE.InstancedMesh>(null)
  const containers = usePortStore((s) => s.containers)
  const [hovered, setHovered] = useState(false)

  useLayoutEffect(() => {
    if (!mesh.current) return
    const dummy = new THREE.Object3D()
    const color = new THREE.Color()
    const rng = mulberry32(777)
    slots.forEach((slot, i) => {
      dummy.position.set(slot.x, slot.y, slot.z)
      dummy.rotation.set(0, 0, 0)
      dummy.updateMatrix()
      mesh.current!.setMatrixAt(i, dummy.matrix)
      mesh.current!.setColorAt(i, color.set(BASE_COLORS[Math.floor(rng() * BASE_COLORS.length)]))
    })
    mesh.current.instanceMatrix.needsUpdate = true
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  }, [slots])

  // Tracked containers in the front row reflect live lifecycle state.
  useEffect(() => {
    if (!mesh.current) return
    const color = new THREE.Color()
    containers.forEach((container, i) => {
      if (i >= slots.length) return
      mesh.current!.setColorAt(i, color.set(CONTAINER_STATUS_COLOR[container.status]))
    })
    if (mesh.current.instanceColor) mesh.current.instanceColor.needsUpdate = true
  }, [containers, slots.length])

  useFrame((_, delta) => {
    if (!mesh.current) return
    // Subtle ambient shimmer on the emissive-free material is avoided for performance;
    // instead we slowly breathe the whole block's y so the yard reads as alive.
    mesh.current.position.y = Math.sin(performance.now() / 6400) * 0.02 * Math.min(delta, 0.05) * 60
  })

  return (
    <group visible={visible}>
      {/* Yard aprons */}
      {YARD_BAYS.map((bay) => (
        <group key={bay.id}>
          <mesh
            position={[(bay.x0 + bay.x1) / 2, YARD_LEVEL + 0.015, (bay.z0 + bay.z1) / 2]}
            rotation={[-Math.PI / 2, 0, 0]}
            receiveShadow
          >
            <planeGeometry args={[bay.x1 - bay.x0, bay.z1 - bay.z0]} />
            <meshStandardMaterial color={PALETTE.yard} roughness={0.96} />
          </mesh>
          <mesh
            position={[(bay.x0 + bay.x1) / 2, YARD_LEVEL + 0.025, (bay.z0 + bay.z1) / 2]}
            rotation={[-Math.PI / 2, 0, 0]}
          >
            <planeGeometry args={[bay.x1 - bay.x0 - 2, bay.z1 - bay.z0 - 2]} />
            <meshBasicMaterial color={PALETTE.cyan} transparent opacity={0.035} />
          </mesh>
          {labels ? (
            <Html
              position={[(bay.x0 + bay.x1) / 2, YARD_LEVEL + 22, bay.z0 + 4]}
              center
              distanceFactor={420}
              zIndexRange={[5, 0]}
              className="ps-label"
            >
              <div className="rounded border border-white/10 bg-[#061420]/70 px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.16em] text-[#9db6c5]">
                {bay.id} · {bay.label.split('·')[1]?.trim() ?? bay.label}
              </div>
            </Html>
          ) : null}
        </group>
      ))}

      {/* Stacked containers */}
      <instancedMesh
        ref={mesh}
        args={[undefined, undefined, slots.length]}
        castShadow
        receiveShadow
        onPointerOver={() => setHovered(true)}
        onPointerOut={() => setHovered(false)}
      >
        <boxGeometry args={[CONT_L, CONT_H, CONT_W]} />
        <meshStandardMaterial roughness={0.82} metalness={0.14} />
      </instancedMesh>

      {/* Yard edge barriers */}
      {[-292, 292].map((x) => (
        <mesh key={x} position={[x, YARD_LEVEL + 0.9, 142]} castShadow>
          <boxGeometry args={[0.5, 1.6, 140]} />
          <meshStandardMaterial color="#3a4a55" roughness={0.8} metalness={0.3} />
        </mesh>
      ))}

      {hovered ? (
        <mesh position={[0, YARD_LEVEL + 0.04, 142]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[1, 1.4, 16]} />
          <meshBasicMaterial color={PALETTE.cyan} transparent opacity={0.3} />
        </mesh>
      ) : null}
    </group>
  )
}
