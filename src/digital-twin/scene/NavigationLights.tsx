import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mulberry32 } from '@/simulation/rng'

function Buoy({ position, color, phase }: { position: [number, number, number]; color: string; phase: number }) {
  const light = useRef<THREE.Mesh>(null)
  useFrame(() => {
    if (!light.current) return
    const t = performance.now() / 1000
    const on = Math.sin(t * 1.6 + phase) > 0.15
    const mat = light.current.material as THREE.MeshBasicMaterial
    mat.opacity = on ? 1 : 0.12
  })
  return (
    <group position={position}>
      <mesh position={[0, 0.2, 0]} castShadow>
        <cylinderGeometry args={[1.5, 2.2, 2.4, 8]} />
        <meshStandardMaterial color="#2b3c48" roughness={0.8} metalness={0.2} />
      </mesh>
      <mesh position={[0, 2.6, 0]}>
        <cylinderGeometry args={[0.35, 0.55, 2.4, 6]} />
        <meshStandardMaterial color="#3a4d59" roughness={0.7} />
      </mesh>
      <mesh ref={light} position={[0, 4.2, 0]}>
        <sphereGeometry args={[0.55, 8, 8]} />
        <meshBasicMaterial color={color} transparent />
      </mesh>
      <pointLight position={[0, 4.2, 0]} color={color} intensity={9} distance={34} decay={2} />
    </group>
  )
}

function Breakwater() {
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
      }
    })
  }, [])

  return (
    <group>
      {rocks.map((rock, i) => (
        <mesh key={i} position={rock.position} rotation={rock.rotation} scale={rock.scale} castShadow>
          <dodecahedronGeometry args={[1, 0]} />
          <meshStandardMaterial color={i % 3 === 0 ? '#39454c' : '#2a343a'} roughness={0.95} />
        </mesh>
      ))}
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

export function NavigationLights() {
  const buoys: { position: [number, number, number]; color: string; phase: number }[] = [
    { position: [-520, 0, -300], color: '#48D69A', phase: 0 },
    { position: [-430, 0, -380], color: '#FF555F', phase: 1.6 },
    { position: [-330, 0, -460], color: '#48D69A', phase: 0.8 },
    { position: [-150, 0, -250], color: '#FF555F', phase: 2.4 },
    { position: [40, 0, -300], color: '#48D69A', phase: 1.1 },
    { position: [230, 0, -360], color: '#FF555F', phase: 3.2 },
    { position: [420, 0, -290], color: '#48D69A', phase: 2.0 },
  ]

  return (
    <group>
      <Breakwater />
      {buoys.map((buoy, i) => (
        <Buoy key={i} {...buoy} />
      ))}
    </group>
  )
}
