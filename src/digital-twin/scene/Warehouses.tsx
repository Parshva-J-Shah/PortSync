import { memo, useLayoutEffect, useRef, useState } from 'react'
import { Html } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'
import type { EnvironmentMode, Warehouse } from '@/types'
import { LAYOUT } from '@/simulation/layout'
import { usePortStore } from '@/store/usePortStore'
import { PALETTE } from '@/digital-twin/palette'
import { cn } from '@/utils/math'

const WAREHOUSE_X = [-200, 0, 200]
const BUILDING_W = 116
const BUILDING_D = 40
const BUILDING_H = 21

const WH_BODY_GEO = new THREE.BoxGeometry(BUILDING_W, BUILDING_H, BUILDING_D)
const WH_ROOF_GEO = new THREE.BoxGeometry(BUILDING_W + 2, 0.7, BUILDING_D * 0.62)
const WH_DOOR_GEO = new THREE.PlaneGeometry(14, 14)
const WH_GLASS_GEO = new THREE.PlaneGeometry(14, 1.6)
const WH_CANOPY_GEO = new THREE.BoxGeometry(15, 0.4, 4)
const WH_STRIP_GEO = new THREE.BoxGeometry(BUILDING_W - 10, 0.35, 0.2)

const WH_ROOF_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steelDark, roughness: 0.7, metalness: 0.35 })
const WH_DOOR_MAT = new THREE.MeshStandardMaterial({ color: '#2d3c47', roughness: 0.9 })
const WH_CANOPY_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.steelDark, roughness: 0.7, metalness: 0.4 })
const WH_GLASS_NIGHT_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.glass, emissive: '#2a7fa3', emissiveIntensity: 0.9 })
const WH_GLASS_DAY_MAT = new THREE.MeshStandardMaterial({ color: PALETTE.glass, emissive: '#1b4256', emissiveIntensity: 0.25 })

function WarehouseUnit({
  warehouse,
  x,
  selected,
  labels,
}: {
  warehouse: Warehouse
  x: number
  selected: boolean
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
      <mesh position={[0, BUILDING_H / 2, 0]} geometry={WH_BODY_GEO} castShadow receiveShadow>
        <meshStandardMaterial
          color={hovered || selected ? '#64798a' : '#4a5d6b'}
          roughness={0.82}
          metalness={0.12}
          emissive={selected ? accent : '#000000'}
          emissiveIntensity={selected ? 0.16 : 0}
        />
      </mesh>

      {/* Pitched roof, doors, glass, canopies are rendered via shared WarehousesBatch */}

      {/* Status strip */}
      <mesh position={[0, BUILDING_H + 0.4, -BUILDING_D / 2 - 0.1]} geometry={WH_STRIP_GEO}>
        <meshBasicMaterial color={accent} transparent opacity={0.8} />
      </mesh>

      {labels ? (
        <Html
          position={[0, BUILDING_H + 10, 0]}
          center
          distanceFactor={430}
          zIndexRange={[8, 0]}
          eps={2}
          className="ps-label"
        >
          <div className={cn('ps-label-pill', selected && 'border-cyan/60 text-cyan')}>
            {warehouse.id} · {warehouse.name} · {fill.toFixed(0)}%
          </div>
        </Html>
      ) : null}
    </group>
  )
}

const WarehouseMemo = memo(WarehouseUnit)

const WarehousesStaticBatch = memo(function WarehousesStaticBatch({
  count,
  mode,
}: {
  count: number
  mode: EnvironmentMode
}) {
  const roofRef = useRef<THREE.InstancedMesh>(null)
  const doorRef = useRef<THREE.InstancedMesh>(null)
  const glassRef = useRef<THREE.InstancedMesh>(null)
  const canopyRef = useRef<THREE.InstancedMesh>(null)

  useLayoutEffect(() => {
    if (!count) return
    const dummy = new THREE.Object3D()
    let ri = 0
    let di = 0
    for (let i = 0; i < count; i += 1) {
      const wx = WAREHOUSE_X[i % WAREHOUSE_X.length]
      const wy = LAYOUT.quayY
      const wz = LAYOUT.warehouseZ
      for (const side of [-1, 1]) {
        dummy.position.set(wx, wy + BUILDING_H + 3.4, wz + (side * BUILDING_D) / 4)
        dummy.rotation.set(side * 0.44, 0, 0)
        dummy.updateMatrix()
        roofRef.current?.setMatrixAt(ri++, dummy.matrix)
      }
      for (const slot of [-3, -1, 1, 3]) {
        const dx = wx + slot * 22
        const dz = wz - BUILDING_D / 2 - 0.1
        dummy.rotation.set(0, 0, 0)
        dummy.position.set(dx, wy + 7, dz)
        dummy.updateMatrix()
        doorRef.current?.setMatrixAt(di, dummy.matrix)

        dummy.position.set(dx, wy + 14.2, dz + 0.05)
        dummy.updateMatrix()
        glassRef.current?.setMatrixAt(di, dummy.matrix)

        dummy.position.set(dx, wy + 15.6, dz - 2)
        dummy.updateMatrix()
        canopyRef.current?.setMatrixAt(di, dummy.matrix)
        di += 1
      }
    }
    for (const ref of [roofRef, doorRef, glassRef, canopyRef]) {
      if (ref.current) ref.current.instanceMatrix.needsUpdate = true
    }
  }, [count])

  if (!count) return null
  return (
    <group>
      <instancedMesh ref={roofRef} args={[WH_ROOF_GEO, WH_ROOF_MAT, count * 2]} castShadow />
      <instancedMesh ref={doorRef} args={[WH_DOOR_GEO, WH_DOOR_MAT, count * 4]} />
      <instancedMesh ref={glassRef} args={[WH_GLASS_GEO, mode === 'night' ? WH_GLASS_NIGHT_MAT : WH_GLASS_DAY_MAT, count * 4]} />
      <instancedMesh ref={canopyRef} args={[WH_CANOPY_GEO, WH_CANOPY_MAT, count * 4]} castShadow />
    </group>
  )
})

export const Warehouses = memo(function Warehouses({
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
      <WarehousesStaticBatch count={warehouses.length} mode={mode} />
      {warehouses.map((warehouse, i) => (
        <WarehouseMemo
          key={warehouse.id}
          warehouse={warehouse}
          x={WAREHOUSE_X[i % WAREHOUSE_X.length]}
          selected={selectedId === warehouse.id}
          labels={labels}
        />
      ))}
    </group>
  )
})
