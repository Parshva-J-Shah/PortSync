import { memo, useState } from 'react'
import { Html } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import type { EnvironmentMode, Warehouse } from '@/types'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { PALETTE } from '@/digital-twin/palette'
import { cn } from '@/utils/math'

const WAREHOUSE_X = [-200, 0, 200]
const BUILDING_W = 116
const BUILDING_D = 40
const BUILDING_H = 21

function WarehouseUnit({
  warehouse,
  x,
  selected,
  mode,
  labels,
}: {
  warehouse: Warehouse
  x: number
  selected: boolean
  mode: EnvironmentMode
  labels: boolean
}) {
  const [hovered, setHovered] = useState(false)
  const select = usePortStore((s) => s.select)
  const fill = (warehouse.occupancyTEU / warehouse.capacityTEU) * 100
  const congested = fill >= warehouse.congestionThreshold
  const accent = congested ? PALETTE.amber : PALETTE.cyan

  const onClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation()
    select({ kind: 'warehouse', id: warehouse.id })
  }

  return (
    <group
      position={[x, LAYOUT.quayY, LAYOUT.warehouseZ]}
      onClick={onClick}
      onPointerOver={() => setHovered(true)}
      onPointerOut={() => setHovered(false)}
    >
      {/* Body */}
      <mesh position={[0, BUILDING_H / 2, 0]} castShadow receiveShadow>
        <boxGeometry args={[BUILDING_W, BUILDING_H, BUILDING_D]} />
        <meshStandardMaterial
          color={hovered || selected ? '#64798a' : '#4a5d6b'}
          roughness={0.82}
          metalness={0.12}
          emissive={selected ? accent : '#000000'}
          emissiveIntensity={selected ? 0.16 : 0}
        />
      </mesh>

      {/* Pitched roof */}
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[0, BUILDING_H + 3.4, (side * BUILDING_D) / 4]}
          rotation={[side * 0.44, 0, 0]}
          castShadow
        >
          <boxGeometry args={[BUILDING_W + 2, 0.7, BUILDING_D * 0.62]} />
          <meshStandardMaterial color={PALETTE.steelDark} roughness={0.7} metalness={0.35} />
        </mesh>
      ))}

      {/* Loading doors facing the yard */}
      {[-3, -1, 1, 3].map((slot) => (
        <group key={slot} position={[slot * 22, 0, -BUILDING_D / 2 - 0.1]}>
          <mesh position={[0, 7, 0]}>
            <planeGeometry args={[14, 14]} />
            <meshStandardMaterial color="#2d3c47" roughness={0.9} />
          </mesh>
          <mesh position={[0, 14.2, 0.05]}>
            <planeGeometry args={[14, 1.6]} />
            <meshStandardMaterial
              color={PALETTE.glass}
              emissive={mode === 'night' ? '#2a7fa3' : '#1b4256'}
              emissiveIntensity={mode === 'night' ? 0.9 : 0.25}
            />
          </mesh>
          {/* Dock canopy */}
          <mesh position={[0, 15.6, -2]} castShadow>
            <boxGeometry args={[15, 0.4, 4]} />
            <meshStandardMaterial color={PALETTE.steelDark} roughness={0.7} metalness={0.4} />
          </mesh>
        </group>
      ))}

      {/* Status strip */}
      <mesh position={[0, BUILDING_H + 0.4, -BUILDING_D / 2 - 0.1]}>
        <boxGeometry args={[BUILDING_W - 10, 0.35, 0.2]} />
        <meshBasicMaterial color={accent} transparent opacity={0.8} />
      </mesh>

      {labels ? (
        <Html
          position={[0, BUILDING_H + 10, 0]}
          center
          distanceFactor={430}
          zIndexRange={[8, 0]}
          className="ps-label"
        >
          <div
            className={cn(
              'flex items-center gap-2 rounded border px-2 py-1 backdrop-blur-sm',
              selected ? 'border-cyan/60 bg-[#06202c]/90' : 'border-white/12 bg-[#04121c]/75',
            )}
          >
            <div className="leading-none">
              <div className="text-[9.5px] font-semibold tracking-wide text-[#dceaf3]">{warehouse.name}</div>
              <div className="mt-1 font-mono text-[8px] uppercase tracking-[0.12em] text-[#8fb0c2]">
                {warehouse.id} · {fill.toFixed(0)}% OCC
              </div>
            </div>
            <div className="h-6 w-1 overflow-hidden rounded-full bg-white/10">
              <div
                className="w-full rounded-full"
                style={{ height: `${fill}%`, background: accent, marginTop: `${100 - fill}%` }}
              />
            </div>
          </div>
        </Html>
      ) : null}
    </group>
  )
}

const WarehouseMemo = memo(WarehouseUnit)

export function Warehouses({
  warehouses,
  selectedId,
  mode,
  labels,
}: {
  warehouses: Warehouse[]
  selectedId: string | null
  mode: EnvironmentMode
  labels: boolean
}) {
  return (
    <group>
      {warehouses.map((warehouse, i) => (
        <WarehouseMemo
          key={warehouse.id}
          warehouse={warehouse}
          x={WAREHOUSE_X[i % WAREHOUSE_X.length]}
          selected={selectedId === warehouse.id}
          mode={mode}
          labels={labels}
        />
      ))}
    </group>
  )
}
