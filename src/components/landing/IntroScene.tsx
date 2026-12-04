import { useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Stars } from '@react-three/drei'
import * as THREE from 'three'
import { stepSimulation } from '@/simulation/loop'
import { smoothstep } from '@/utils/math'

/** Wireframe route arc across the globe. */
function RouteArc({
  from,
  to,
  lift = 2.2,
  color = '#26D9FF',
}: {
  from: THREE.Vector3
  to: THREE.Vector3
  lift?: number
  color?: string
}) {
  const line = useMemo(() => {
    const points: THREE.Vector3[] = []
    const a = from.clone().normalize()
    const b = to.clone().normalize()
    for (let i = 0; i <= 48; i++) {
      const t = i / 48
      const dir = a.clone().lerp(b, t).normalize()
      const r = 6.45 + Math.sin(Math.PI * t) * lift
      points.push(dir.multiplyScalar(r))
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(points)
    const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.55 })
    return new THREE.Line(geometry, material)
  }, [from, to, lift, color])

  return <primitive object={line} />
}

/**
 * Flat harbour floor for the landing backdrop.
 *
 * The landing page deliberately does NOT mount the twin's ocean shader: seen
 * from the intro's low camera, the animated swell and its broad horizon band
 * read as a bright wave field washing across the hero. The twin owns that
 * shader (it is mounted only by PortScene); the landing page gets a single
 * dark, wave-free plane so the skyline still sits on water.
 */
function useHazeTexture() {
  return useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 4
    canvas.height = 256
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    const gradient = ctx.createLinearGradient(0, 0, 0, 256)
    gradient.addColorStop(0, 'rgba(5,16,24,0)')
    gradient.addColorStop(0.4, 'rgba(9,30,42,0.28)')
    gradient.addColorStop(0.72, 'rgba(17,56,76,0.52)')
    gradient.addColorStop(1, 'rgba(24,76,102,0.72)')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 4, 256)
    const texture = new THREE.CanvasTexture(canvas)
    texture.colorSpace = THREE.SRGBColorSpace
    return texture
  }, [])
}

function HarbourFloor() {
  const haze = useHazeTexture()
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -40]}>
        <planeGeometry args={[2600, 1600]} />
        <meshStandardMaterial color="#04121b" roughness={0.46} metalness={0.5} />
      </mesh>

      {/*
       * Harbour haze behind the skyline: a fog-exempt gradient quad so the
       * silhouettes still read at night, with no hard edge where it ends.
       */}
      {haze && (
        <mesh position={[0, 78, -252]}>
          <planeGeometry args={[2600, 240]} />
          <meshBasicMaterial map={haze} transparent depthWrite={false} fog={false} />
        </mesh>
      )}
    </group>
  )
}

function PortSkyline() {
  const group = useRef<THREE.Group>(null)
  const cranes = [-30, -15, 0, 15, 30]

  useFrame(({ clock }) => {
    if (!group.current) return
    group.current.children.forEach((child, i) => {
      if (child instanceof THREE.PointLight) {
        child.intensity = 6 + Math.sin(clock.elapsedTime * 1.4 + i) * 1.2
      }
    })
  })

  return (
    <group position={[0, 0, -96]}>
      {/* Land mass */}
      <mesh position={[0, 1.6, 10]}>
        <boxGeometry args={[400, 3.2, 70]} />
        <meshStandardMaterial color="#07131c" roughness={1} />
      </mesh>

      {/* Crane silhouettes */}
      {cranes.map((x, i) => (
        <group key={x} position={[x, 3.2, 0]}>
          {[-2.6, 2.6].map((legX) => (
            <mesh key={legX} position={[legX, 12, 0]}>
              <boxGeometry args={[0.45, 24, 0.45]} />
              <meshStandardMaterial color="#0b1d27" roughness={0.9} metalness={0.3} />
            </mesh>
          ))}
          <mesh position={[0, 24, 4]}>
            <boxGeometry args={[1.2, 0.7, 24]} />
            <meshStandardMaterial color="#0c1f2a" roughness={0.9} metalness={0.3} />
          </mesh>
          <mesh position={[0, 24.9, 14]}>
            <sphereGeometry args={[0.32, 6, 6]} />
            <meshBasicMaterial color={i % 2 === 0 ? '#FF555F' : '#48D69A'} />
          </mesh>
        </group>
      ))}

      {/* Warehouses */}
      {[-72, -48, 48, 72].map((x) => (
        <mesh key={x} position={[x, 8, 30]}>
          <boxGeometry args={[22, 16, 30]} />
          <meshStandardMaterial color="#0a1822" roughness={0.95} />
        </mesh>
      ))}

      {/* Quay lights */}
      {Array.from({ length: 26 }, (_, i) => -110 + i * 8.8).map((x, i) => (
        <mesh key={x} position={[x, 4.4, -2]}>
          <sphereGeometry args={[0.28, 5, 5]} />
          <meshBasicMaterial color={i % 4 === 0 ? '#9fe4ff' : '#ffd9a0'} />
        </mesh>
      ))}

      <pointLight position={[0, 12, -6]} color="#7fd8ff" intensity={8} distance={160} decay={2} />
    </group>
  )
}

function HologramGlobe({ skip }: { skip: number }) {
  const group = useRef<THREE.Group>(null)
  const marker = useRef<THREE.Mesh>(null)
  const halo = useRef<THREE.Mesh>(null)
  const routePoints = useMemo(
    () =>
      [
        [new THREE.Vector3(-0.6, 0.5, 0.62), new THREE.Vector3(0.2, 0.28, 0.94)],
        [new THREE.Vector3(0.2, 0.28, 0.94), new THREE.Vector3(0.82, 0.18, -0.54)],
        [new THREE.Vector3(-0.6, 0.5, 0.62), new THREE.Vector3(-0.2, -0.5, -0.84)],
      ] as [THREE.Vector3, THREE.Vector3][],
    [],
  )

  useFrame(({ clock }) => {
    const t = clock.elapsedTime + skip * 8
    if (!group.current) return
    group.current.rotation.y = t * 0.075
    const fade = smoothstep(3.4, 6.4, t)
    const scale = 1 - fade * 0.9
    group.current.scale.setScalar(Math.max(0.05, scale))
    group.current.position.y = 17 + fade * 9

    if (marker.current) {
      marker.current.scale.setScalar(1 + Math.sin(clock.elapsedTime * 3) * 0.18)
    }
    if (halo.current) {
      const mat = halo.current.material as THREE.MeshBasicMaterial
      mat.opacity = (0.06 + Math.sin(clock.elapsedTime * 1.6) * 0.02) * (1 - fade)
    }
  })

  return (
    <group ref={group} position={[0, 17, -12]}>
      <mesh>
        <sphereGeometry args={[6.4, 48, 48]} />
        <meshStandardMaterial color="#06202c" emissive="#0a3a4e" emissiveIntensity={0.55} roughness={0.45} metalness={0.55} />
      </mesh>
      <mesh scale={1.004}>
        <sphereGeometry args={[6.4, 22, 14]} />
        <meshBasicMaterial color="#26D9FF" wireframe transparent opacity={0.12} />
      </mesh>
      <mesh ref={halo} scale={1.12}>
        <sphereGeometry args={[6.4, 24, 24]} />
        <meshBasicMaterial color="#26D9FF" transparent opacity={0.07} side={THREE.BackSide} />
      </mesh>

      {routePoints.map(([from, to], i) => (
        <RouteArc key={i} from={from} to={to} lift={1.6 + i * 0.5} />
      ))}

      <mesh ref={marker} position={[1.3, 1.82, 6.11]}>
        <sphereGeometry args={[0.22, 8, 8]} />
        <meshBasicMaterial color="#FF9B45" />
      </mesh>
      <pointLight position={[0, 0, 8]} color="#167DAD" intensity={20} distance={40} />
    </group>
  )
}

function CameraDirector({ skip }: { skip: number }) {
  const { camera } = useThree()
  useFrame(({ clock }) => {
    const t = clock.elapsedTime + skip * 8
    const k = smoothstep(2.6, 7.4, t)
    camera.position.set(0.5, 9.4 - k * 2.6, 34 - k * 11)
    camera.lookAt(0, 9.5 - k * 5.4, -46)
  })
  return null
}

export function IntroScene({ skip = 0 }: { skip?: number }) {
  return (
    <Canvas
      dpr={[1, 1.5]}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      camera={{ position: [0.5, 9.4, 34], fov: 42, near: 0.5, far: 2400 }}
      className="!absolute inset-0"
    >
      <color attach="background" args={['#040b12']} />
      <fogExp2 attach="fog" args={['#051019', 0.0075]} />
      <ambientLight intensity={0.35} color="#4d7d99" />
      <hemisphereLight color="#173f55" groundColor="#02070b" intensity={0.7} />
      <directionalLight position={[-120, 160, 60]} intensity={0.5} color="#9fc6e8" />

      <Stars radius={400} depth={80} count={1500} factor={6} saturation={0} fade speed={0.2} />
      <HarbourFloor />
      <PortSkyline />
      <HologramGlobe skip={skip} />
      <CameraDirector skip={skip} />
      <FrameDriver />
    </Canvas>
  )
}

/** Keeps the shared simulation alive on the landing page so the preview map moves. */
function FrameDriver() {
  useFrame((_, delta) => stepSimulation(delta))
  return null
}

