import { useRef } from 'react'
import { Html } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { usePortStore } from '@/store/usePortStore'
import { entityAnchor } from '@/digital-twin/anchors'
import { simClock } from '@/simulation/loop'

const KIND_COLOR: Record<string, string> = {
  ship: '#26D9FF',
  truck: '#26D9FF',
  crane: '#26D9FF',
  berth: '#48D69A',
  warehouse: '#FFC15C',
  train: '#26D9FF',
  container: '#48D69A',
}

export function SelectionOverlay() {
  const selected = usePortStore((s) => s.selected)
  const ring = useRef<THREE.Mesh>(null)
  const inner = useRef<THREE.Mesh>(null)
  const label = useRef<THREE.Group>(null)

  useFrame(() => {
    if (!selected) return
    const anchor = entityAnchor(selected, simClock.t)
    if (!anchor) return
    const pulse = 1 + Math.sin(performance.now() / 420) * 0.035
    if (ring.current) {
      ring.current.position.set(anchor.position.x, anchor.groundY, anchor.position.z)
      ring.current.scale.set(anchor.radius * 1.12 * pulse, anchor.radius * anchor.stretch * 1.12 * pulse, 1)
    }
    if (inner.current) {
      inner.current.position.set(anchor.position.x, anchor.groundY, anchor.position.z)
      inner.current.scale.set(anchor.radius * pulse, anchor.radius * anchor.stretch * pulse, 1)
    }
    if (label.current) {
      label.current.position.set(anchor.position.x, anchor.groundY + 1.2, anchor.position.z)
    }
  })

  if (!selected) return null
  const color = KIND_COLOR[selected.kind] ?? '#26D9FF'
  const state = usePortStore.getState()

  let name: string = selected.id
  let detail: string = selected.kind
  if (selected.kind === 'ship') {
    const ship = state.ships.find((s) => s.id === selected.id)
    if (ship) {
      name = ship.name
      detail = ship.status
    }
  } else if (selected.kind === 'crane') {
    const crane = state.cranes.find((c) => c.id === selected.id)
    if (crane) detail = `${crane.status} · ${crane.berthId}`
  } else if (selected.kind === 'truck') {
    const truck = state.trucks.find((t) => t.id === selected.id)
    if (truck) detail = truck.status
  } else if (selected.kind === 'berth') {
    const berth = state.berths.find((b) => b.id === selected.id)
    if (berth) {
      name = berth.name
      detail = berth.status
    }
  } else if (selected.kind === 'warehouse') {
    const wh = state.warehouses.find((w) => w.id === selected.id)
    if (wh) {
      name = wh.name
      detail = `${Math.round((wh.occupancyTEU / wh.capacityTEU) * 100)}% occupied`
    }
  } else if (selected.kind === 'train') {
    name = state.train.name
    detail = state.train.status
  }

  return (
    <group>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
        <ringGeometry args={[0.92, 1, 64]} />
        <meshBasicMaterial color={color} transparent opacity={0.55} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <mesh ref={inner} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
        <ringGeometry args={[0.78, 0.82, 64]} />
        <meshBasicMaterial color={color} transparent opacity={0.18} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <group ref={label}>
        <Html position={[0, 0, 0]} center distanceFactor={420} zIndexRange={[40, 0]} className="ps-label">
          <div
            className="flex items-center gap-1.5 rounded-full border px-2 py-0.5 backdrop-blur-sm"
            style={{ borderColor: `${color}66`, background: 'rgba(4,18,28,0.9)', color }}
          >
            <span className="h-1 w-1 rounded-full" style={{ background: color }} />
            <span className="text-[9.5px] font-medium tracking-wide">{name}</span>
            <span className="font-mono text-[8px] uppercase tracking-[0.12em] opacity-70">{detail}</span>
          </div>
        </Html>
      </group>
    </group>
  )
}
