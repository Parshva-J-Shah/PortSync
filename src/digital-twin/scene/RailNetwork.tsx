import { useMemo, useRef, useState } from 'react'
import { Html } from '@react-three/drei'
import { useFrame, type ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { Train } from '@/types'
import { trainPose } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { PALETTE } from '@/digital-twin/palette'
import { mulberry32 } from '@/simulation/rng'

const RAIL_Y = LAYOUT.quayY + 0.35

function Sleepers() {
  const count = 220
  const positions = useMemo(
    () => Array.from({ length: count }, (_, i) => -720 + i * 6.56),
    [count],
  )
  return (
    <group>
      {positions.map((x) => (
        <mesh key={x} position={[x, RAIL_Y + 0.05, 0]} rotation={[0, Math.PI / 2, 0]}>
          <boxGeometry args={[0.35, 0.22, 3.4]} />
          <meshStandardMaterial color="#3b2f26" roughness={0.95} />
        </mesh>
      ))}
    </group>
  )
}

function TrainUnit({ train, selected, labels }: { train: Train; selected: boolean; labels: boolean }) {
  const group = useRef<THREE.Group>(null)
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)

  const carColors = useMemo(() => {
    const rng = mulberry32(555)
    const palette = ['#2f6fa8', '#a8812f', '#4a7c59', '#8a3b3b', '#5b656d']
    return train.cars.map(() => palette[Math.floor(rng() * palette.length)])
  }, [train.cars])

  const poseInit = useRef(false)

  useFrame((_, delta) => {
    if (!group.current) return
    const backend = useBackendStore.getState()
    const running = usePortStore.getState().mode === 'running'
    const bt = backend.appMode !== 'demo' ? backend.poses?.train : undefined
    const targetX = bt ? bt.position.x : trainPose(train.offset, train.speedFactor, simClock.t).x

    if (!bt || !running || backend.appMode === 'connection_lost' || !poseInit.current) {
      group.current.position.x = targetX
      poseInit.current = true
    } else {
      const dx = targetX - group.current.position.x
      if (Math.abs(dx) > 120) {
        group.current.position.x = targetX
      } else {
        group.current.position.x += dx * Math.min(1, delta * 10)
      }
    }
    group.current.position.z = 0
  })

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    select({ kind: 'train', id: train.id })
  }

  return (
    <group ref={group} position={[0, RAIL_Y, 0]} onClick={onClick} onPointerOver={() => setHovered(true)} onPointerOut={() => setHovered(false)}>
      {train.cars.map((car, i) => {
        const x = -i * 34
        return (
          <group key={car.id} position={[x, 0, 0]}>
            {/* Flat wagon */}
            <mesh position={[0, 1.25, 0]} castShadow>
              <boxGeometry args={[31, 0.75, 3]} />
              <meshStandardMaterial
                color={hovered || selected ? '#5c6f7b' : '#3c4a54'}
                roughness={0.8}
                metalness={0.3}
              />
            </mesh>
            {[-1, 1].map((side) => (
              <mesh key={side} position={[side * 11.2, 0.6, 0]}>
                <boxGeometry args={[3.1, 0.8, 2.6]} />
                <meshStandardMaterial color="#1b262e" roughness={0.85} metalness={0.35} />
              </mesh>
            ))}
            {/* Two 40ft boxes per wagon */}
            {[0, 1].map((slot) => (
              <mesh key={slot} position={[-6.2 + slot * 12.4, 2.95, 0]} castShadow>
                <boxGeometry args={[12.2, 2.6, 2.44]} />
                <meshStandardMaterial
                  color={carColors[i]}
                  roughness={0.8}
                  metalness={0.16}
                  emissive={selected ? PALETTE.cyan : '#000'}
                  emissiveIntensity={selected ? 0.12 : 0}
                />
              </mesh>
            ))}
          </group>
        )
      })}
      {labels ? (
        <Html position={[-40, 9, 0]} center distanceFactor={520} zIndexRange={[6, 0]} className="ps-label">
          <div className="rounded border border-white/10 bg-[#061420]/75 px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.14em] text-[#9db6c5]">
            {train.name}
          </div>
        </Html>
      ) : null}
    </group>
  )
}

export function RailNetwork({
  train,
  selectedId,
  labels,
  visible,
}: {
  train: Train
  selectedId: string | null
  labels: boolean
  visible: boolean
}) {
  return (
    <group visible={visible} position={[0, 0, LAYOUT.railZ]}>
      {/* Ballast */}
      <mesh position={[0, LAYOUT.quayY + 0.05, 0]} receiveShadow>
        <boxGeometry args={[1440, 0.3, 16]} />
        <meshStandardMaterial color="#2a3036" roughness={1} />
      </mesh>
      {[LAYOUT.railZ - 3.6, LAYOUT.railZ + 3.6].map((z, i) => (
        <mesh key={i} position={[0, RAIL_Y + 0.18, (z - LAYOUT.railZ) / 1]} castShadow>
          <boxGeometry args={[1440, 0.22, 0.22]} />
          <meshStandardMaterial color="#93a4ae" metalness={0.85} roughness={0.35} />
        </mesh>
      ))}
      <Sleepers />
      <TrainUnit train={train} selected={selectedId === train.id} labels={labels} />
    </group>
  )
}
