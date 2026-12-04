import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mulberry32 } from '@/simulation/rng'

const BUOY_BASE_GEO = new THREE.CylinderGeometry(1.5, 2.2, 2.4, 8)
const BUOY_MAST_GEO = new THREE.CylinderGeometry(0.35, 0.55, 2.4, 6)
const BUOY_LAMP_GEO = new THREE.SphereGeometry(0.55, 8, 8)
const BUOY_HALO_GEO = new THREE.SphereGeometry(1.45, 8, 8)
const BUOY_BASE_MAT = new THREE.MeshStandardMaterial({ color: '#2b3c48', roughness: 0.8, metalness: 0.2 })
const BUOY_MAST_MAT = new THREE.MeshStandardMaterial({ color: '#3a4d59', roughness: 0.7 })

function Buoy({ position, color, phase }: { position: [number, number, number]; color: string; phase: number }) {
  const light = useRef<THREE.Mesh>(null)
  const halo = useRef<THREE.MeshBasicMaterial>(null)
  useFrame(() => {
    if (!light.current) return
    const t = performance.now() / 1000
    const on = Math.sin(t * 1.6 + phase) > 0.15
    const mat = light.current.material as THREE.MeshBasicMaterial
    mat.opacity = on ? 1 : 0.12
    if (halo.current) halo.current.opacity = on ? 0.22 : 0.03
  })
  return (
    <group position={position}>
      <mesh position={[0, 0.2, 0]} geometry={BUOY_BASE_GEO} material={BUOY_BASE_MAT} castShadow />
      <mesh position={[0, 2.6, 0]} geometry={BUOY_MAST_GEO} material={BUOY_MAST_MAT} />
      <mesh ref={light} position={[0, 4.2, 0]} geometry={BUOY_LAMP_GEO}>
        <meshBasicMaterial color={color} transparent />
      </mesh>
      <mesh position={[0, 4.2, 0]} geometry={BUOY_HALO_GEO}>
        <meshBasicMaterial ref={halo} color={color} transparent opacity={0.2} depthWrite={false} blending={THREE.AdditiveBlending} />
      </mesh>
    </group>
  )
}

function Breakwater() {
  const rocksRef = useRef<THREE.InstancedMesh>(null)
  const rocks = useMemo(() => {
    const rng = mulberry32(77)
    return Array.from({ length: 110 }, (_, i) => {
      const t = i / 110
      return {
        position: [-760 + t * 470 + (rng() - 0.5) * 22, 0.4 + rng() * 2.4, -168 + (rng() - 0.5) * 46] as [
          number,
          number,
          number,
        ],
        scale: [3 + rng() * 7, 2.5 + rng() * 5, 3 + rng() * 6] as [number, number, number],
        rotation: [rng() * Math.PI, rng() * Math.PI, rng() * Math.PI] as [number, number, number],
        color: i % 3 === 0 ? '#39454c' : '#2a343a',
      }
    })
  }, [])

  useLayoutEffect(() => {
    const inst = rocksRef.current
    if (!inst) return
    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    rocks.forEach((rock, i) => {
      dummy.position.set(...rock.position)
      dummy.rotation.set(...rock.rotation)
      dummy.scale.set(...rock.scale)
      dummy.updateMatrix()
      inst.setMatrixAt(i, dummy.matrix)
      inst.setColorAt(i, col.set(rock.color))
    })
    inst.instanceMatrix.needsUpdate = true
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true
  }, [rocks])

  return (
    <group>
      <instancedMesh ref={rocksRef} args={[undefined, undefined, rocks.length]} castShadow>
        <dodecahedronGeometry args={[1, 0]} />
        <meshStandardMaterial roughness={0.95} />
      </instancedMesh>
      {/* Breakwater light */}
      <group position={[-290, 3, -168]}>
        <mesh position={[0, 6, 0]} castShadow>
          <cylinderGeometry args={[1.2, 1.8, 12, 8]} />
          <meshStandardMaterial color="#3b4a54" roughness={0.8} />
        </mesh>
        <mesh position={[0, 12.6, 0]}>
          <cylinderGeometry args={[1.9, 1.9, 1.4, 8]} />
          <meshStandardMaterial color="#27343c" roughness={0.6} metalness={0.4} />
        </mesh>
        <mesh position={[0, 13.8, 0]}>
          <sphereGeometry args={[0.7, 8, 8]} />
          <meshBasicMaterial color="#48D69A" />
        </mesh>
      </group>
    </group>
  )
}

const BUOYS: { position: [number, number, number]; color: string; phase: number }[] = [
  { position: [-520, 0, -300], color: '#48D69A', phase: 0 },
  { position: [-430, 0, -380], color: '#FF555F', phase: 1.6 },
  { position: [-330, 0, -460], color: '#48D69A', phase: 0.8 },
  { position: [-150, 0, -250], color: '#FF555F', phase: 2.4 },
  { position: [40, 0, -300], color: '#48D69A', phase: 1.1 },
  { position: [230, 0, -360], color: '#FF555F', phase: 3.2 },
  { position: [420, 0, -290], color: '#48D69A', phase: 2.0 },
]

export const NavigationLights = memo(function NavigationLights() {
  return (
    <group>
      <Breakwater />
      {BUOYS.map((buoy, i) => (
        <Buoy key={i} {...buoy} />
      ))}
    </group>
  )
})
