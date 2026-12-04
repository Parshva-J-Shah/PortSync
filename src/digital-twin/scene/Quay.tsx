import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import { BERTHS } from '@/simulation/scenario'
import { BERTH_X, LAYOUT } from '@/simulation/layout'
import { PALETTE } from '@/digital-twin/palette'
import { usePortStore } from '@/store/usePortStore'
import type { EnvironmentMode } from '@/types'

const HALF = LAYOUT.quayHalfLength
const DEPTH = LAYOUT.quayDepth
const TOP = LAYOUT.quayY

const Bollards = memo(function Bollards() {
  const count = 26
  const meshRef = useRef<THREE.InstancedMesh>(null)
  const positions = useMemo(
    () => Array.from({ length: count }, (_, i) => -HALF + 14 + (i * (HALF * 2 - 28)) / (count - 1)),
    [count],
  )
  useLayoutEffect(() => {
    const inst = meshRef.current
    if (!inst) return
    const dummy = new THREE.Object3D()
    positions.forEach((x, i) => {
      dummy.position.set(x, TOP + 0.55, 2.2)
      dummy.updateMatrix()
      inst.setMatrixAt(i, dummy.matrix)
    })
    inst.instanceMatrix.needsUpdate = true
  }, [positions])

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, count]} castShadow>
      <cylinderGeometry args={[0.55, 0.75, 1.1, 8]} />
      <meshStandardMaterial color="#3d4d58" roughness={0.7} metalness={0.5} />
    </instancedMesh>
  )
})

const RailTracks = memo(function RailTracks() {
  return (
    <group>
      {LAYOUT.craneRailZ.map((z) => (
        <mesh key={z} position={[0, TOP + 0.06, z]} receiveShadow>
          <boxGeometry args={[HALF * 2 - 10, 0.14, 1.15]} />
          <meshStandardMaterial color="#5f7481" roughness={0.45} metalness={0.85} />
        </mesh>
      ))}
    </group>
  )
})

const RoadMarkings = memo(function RoadMarkings() {
  const centerRef = useRef<THREE.InstancedMesh>(null)
  const laneRef = useRef<THREE.InstancedMesh>(null)
  const dashes = useMemo(
    () => Array.from({ length: 44 }, (_, i) => -HALF + 12 + i * 15.4),
    [],
  )
  useLayoutEffect(() => {
    const dummy = new THREE.Object3D()
    if (centerRef.current) {
      dashes.forEach((x, i) => {
        dummy.position.set(x, TOP + 0.03, LAYOUT.roadZ)
        dummy.rotation.set(-Math.PI / 2, 0, 0)
        dummy.updateMatrix()
        centerRef.current!.setMatrixAt(i, dummy.matrix)
      })
      centerRef.current.instanceMatrix.needsUpdate = true
    }
    if (laneRef.current) {
      dashes.slice(0, 20).forEach((x, i) => {
        dummy.position.set(x, TOP + 0.025, LAYOUT.roadZ + 7)
        dummy.rotation.set(-Math.PI / 2, 0, 0)
        dummy.updateMatrix()
        laneRef.current!.setMatrixAt(i, dummy.matrix)
      })
      laneRef.current.instanceMatrix.needsUpdate = true
    }
  }, [dashes])

  return (
    <group>
      <instancedMesh ref={centerRef} args={[undefined, undefined, dashes.length]}>
        <planeGeometry args={[7, 0.34]} />
        <meshBasicMaterial color="#6f8b9b" transparent opacity={0.55} />
      </instancedMesh>
      <instancedMesh ref={laneRef} args={[undefined, undefined, 20]}>
        <planeGeometry args={[0.25, 26]} />
        <meshBasicMaterial color="#45606f" transparent opacity={0.45} />
      </instancedMesh>
    </group>
  )
})

function BerthMarkers({ labels }: { labels: boolean }) {
  const berths = usePortStore((s) => s.berths)
  return (
    <group>
      {BERTHS.map((berth) => {
        const live = berths.find((b) => b.id === berth.id)
        const occupied = live?.status === 'Occupied'
        const color = occupied ? PALETTE.cyan : PALETTE.green
        return (
          <group key={berth.id} position={[BERTH_X[berth.id], TOP + 0.02, 0]}>
            {/* Berth boundary */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 6]}>
              <planeGeometry args={[0.6, DEPTH - 6]} />
              <meshBasicMaterial color={color} transparent opacity={0.32} />
            </mesh>
            {/* Painted berth number bar */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.012, 41]}>
              <planeGeometry args={[16, 3.2]} />
              <meshBasicMaterial color={color} transparent opacity={0.22} />
            </mesh>
            {labels ? (
              <Html
                position={[0, 1.4, 43]}
                center
                distanceFactor={240}
                zIndexRange={[10, 0]}
                eps={2}
                className="ps-label"
              >
                <div className="flex items-center gap-1.5 rounded border border-white/10 bg-[#061420]/90 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-[#cfe6f2]">
                  <span
                    className="h-1 w-1 rounded-full"
                    style={{ background: color, boxShadow: `0 0 6px ${color}` }}
                  />
                  {berth.code}
                </div>
              </Html>
            ) : null}
          </group>
        )
      })}
    </group>
  )
}

function ControlTower({ mode }: { mode: EnvironmentMode }) {
  return (
    <group position={[-308, TOP, 44]}>
      <mesh position={[0, 15, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[2.6, 3.4, 30, 10]} />
        <meshStandardMaterial color={PALETTE.concreteDark} roughness={0.8} />
      </mesh>
      <mesh position={[0, 31, 0]} castShadow>
        <cylinderGeometry args={[6, 5.2, 3.2, 10]} />
        <meshStandardMaterial color={PALETTE.steelDark} roughness={0.55} metalness={0.4} />
      </mesh>
      <mesh position={[0, 33.2, 0]}>
        <cylinderGeometry args={[6.3, 6.3, 1.6, 10, 1, true]} />
        <meshStandardMaterial
          color={PALETTE.glass}
          emissive={mode === 'night' ? '#1c5f7a' : '#0d2a38'}
          emissiveIntensity={mode === 'night' ? 0.7 : 0.15}
          roughness={0.2}
          metalness={0.6}
        />
      </mesh>
      <mesh position={[0, 35.4, 0]}>
        <cylinderGeometry args={[6.6, 6.6, 0.6, 10]} />
        <meshStandardMaterial color={PALETTE.steel} roughness={0.5} metalness={0.5} />
      </mesh>
      <mesh position={[0, 39, 0]}>
        <cylinderGeometry args={[0.16, 0.16, 7, 6]} />
        <meshStandardMaterial color={PALETTE.steel} metalness={0.7} roughness={0.4} />
      </mesh>
      <mesh position={[0, 42.6, 0]}>
        <sphereGeometry args={[0.45, 8, 8]} />
        <meshBasicMaterial color={PALETTE.red} />
      </mesh>
    </group>
  )
}

function FloodMasts({ mode }: { mode: EnvironmentMode }) {
  const masts = [-300, -160, -20, 120, 260]
  return (
    <group>
      {masts.map((x) => (
        <group key={x} position={[x, TOP, 42]}>
          <mesh position={[0, 14, 0]} castShadow>
            <cylinderGeometry args={[0.28, 0.42, 28, 6]} />
            <meshStandardMaterial color={PALETTE.steelDark} roughness={0.6} metalness={0.5} />
          </mesh>
          <mesh position={[0, 28.2, 0]} rotation={[0, 0, 0]}>
            <boxGeometry args={[3.4, 0.4, 1.2]} />
            <meshStandardMaterial color={PALETTE.steel} roughness={0.5} metalness={0.6} />
          </mesh>
          <mesh position={[0, 27.9, 0]}>
            <boxGeometry args={[2.8, 0.22, 0.9]} />
            <meshBasicMaterial color={mode === 'night' ? '#ffe4b3' : '#e8f2f8'} />
          </mesh>
          {mode === 'night' ? (
            <mesh position={[-4, 12, -12]} rotation={[0.35, 0, 0.16]}>
              <coneGeometry args={[16, 30, 16, 1, true]} />
              <meshBasicMaterial
                color="#8fd8ff"
                transparent
                opacity={0.035}
                depthWrite={false}
                side={THREE.DoubleSide}
                blending={THREE.AdditiveBlending}
              />
            </mesh>
          ) : null}
        </group>
      ))}
    </group>
  )
}

function Gate() {
  return (
    <group position={[LAYOUT.gateX, TOP, LAYOUT.gateZ]}>
      <mesh position={[0, 4.4, 0]} castShadow>
        <boxGeometry args={[26, 0.7, 16]} />
        <meshStandardMaterial color={PALETTE.steel} roughness={0.6} metalness={0.4} />
      </mesh>
      {[-9, 0, 9].map((x) => (
        <group key={x} position={[x, 0, 0]}>
          <mesh position={[0, 1.8, 0]} castShadow>
            <boxGeometry args={[3.4, 3.6, 4.4]} />
            <meshStandardMaterial color={PALETTE.concreteDark} roughness={0.85} />
          </mesh>
          <mesh position={[0, 2.2, 2.24]}>
            <planeGeometry args={[2.4, 1.6]} />
            <meshStandardMaterial color={PALETTE.glass} emissive="#0e3a4a" emissiveIntensity={0.4} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, 2.2, -8]}>
        <planeGeometry args={[22, 0.5]} />
        <meshBasicMaterial color={PALETTE.amber} transparent opacity={0.6} />
      </mesh>
    </group>
  )
}

export const Quay = memo(function Quay({
  mode,
  labels,
  showBerths,
}: {
  mode: EnvironmentMode
  labels: boolean
  showBerths: boolean
}) {
  return (
    <group>
      {/* Quay deck */}
      <mesh position={[0, TOP / 2, DEPTH / 2]} receiveShadow castShadow>
        <boxGeometry args={[HALF * 2, TOP, DEPTH]} />
        <meshStandardMaterial color={PALETTE.concrete} roughness={0.94} metalness={0.02} />
      </mesh>
      {/* Land mass behind the quay */}
      <mesh position={[0, TOP / 2, 226]} receiveShadow>
        <boxGeometry args={[HALF * 2 + 40, TOP, 360]} />
        <meshStandardMaterial color="#1c2a33" roughness={1} />
      </mesh>
      {/* Quay face shadow line */}
      <mesh position={[0, TOP * 0.55, -0.06]}>
        <boxGeometry args={[HALF * 2, TOP * 0.9, 0.12]} />
        <meshStandardMaterial color={PALETTE.concreteDark} roughness={1} />
      </mesh>
      {/* Asphalt working apron */}
      <mesh position={[0, TOP + 0.015, DEPTH / 2 + 1]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[HALF * 2 - 24, DEPTH - 14]} />
        <meshStandardMaterial color={PALETTE.asphaltLight} roughness={0.96} />
      </mesh>

      <RailTracks />
      <RoadMarkings />
      <Bollards />
      {showBerths ? <BerthMarkers labels={labels} /> : null}
      <ControlTower mode={mode} />
      <FloodMasts mode={mode} />
      <Gate />
    </group>
  )
})
