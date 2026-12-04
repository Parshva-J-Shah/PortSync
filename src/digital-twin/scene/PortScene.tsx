import { Suspense } from 'react'
import { Canvas } from '@react-three/fiber'
import { useFrame, useThree } from '@react-three/fiber'
import { usePortStore } from '@/store/usePortStore'
import { stepSimulation } from '@/simulation/loop'
import { PortEnvironment } from './Environment'
import { Ocean } from './Ocean'
import { Quay } from './Quay'
import { NavigationLights } from './NavigationLights'
import { Ship } from './Ship'
import { GantryCrane } from './GantryCrane'
import { TruckFleet } from './TruckFleet'
import { ContainerYard } from './ContainerYard'
import { Warehouses } from './Warehouses'
import { RailNetwork } from './RailNetwork'
import { CameraRig } from './CameraRig'
import { SelectionOverlay } from './SelectionOverlay'
import { StatusBeacons } from './StatusBeacons'

function SimDriver() {
  useFrame((_, delta) => stepSimulation(delta))
  return null
}

/** Slow ambient orbit for the embedded dashboard preview — no user controls. */
function PreviewCamera() {
  const { camera } = useThree()
  useFrame(({ clock }) => {
    const angle = 0.66 + Math.sin(clock.elapsedTime * 0.042) * 0.2
    const radius = 560
    camera.position.set(Math.sin(angle) * radius, 330, Math.cos(angle) * radius + 40)
    camera.lookAt(0, 0, 55)
  })
  return null
}

export function PortScene({ variant = 'full' }: { variant?: 'full' | 'preview' }) {
  const env = usePortStore((s) => s.env)
  const quality = usePortStore((s) => s.quality)
  const layers = usePortStore((s) => s.layers)
  const ships = usePortStore((s) => s.ships)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)
  const selected = usePortStore((s) => s.selected)
  const select = usePortStore((s) => s.select)

  const dpr: [number, number] =
    quality === 'high' ? [1, 1.75] : quality === 'medium' ? [1, 1.4] : [1, 1]

  return (
    <Canvas
      shadows={quality === 'high' ? 'soft' : false}
      dpr={dpr}
      camera={{ position: [420, 320, 470], fov: variant === 'preview' ? 46 : 40, near: 1, far: 4000 }}
      gl={{
        antialias: quality !== 'low',
        powerPreference: 'high-performance',
        alpha: false,
        stencil: false,
      }}
      onPointerMissed={variant === 'full' ? () => select(null) : undefined}
      className="h-full w-full"
    >
      <Suspense fallback={null}>
        <SimDriver />
        <PortEnvironment mode={env} quality={quality} />
        {layers.water ? <Ocean mode={env} quality={quality} /> : null}

        <Quay mode={env} labels={layers.labels} showBerths={layers.berths} />

        {layers.cranes
          ? cranes.map((crane) => (
              <GantryCrane
                key={crane.id}
                crane={crane}
                selected={selected?.kind === 'crane' && selected.id === crane.id}
                mode={env}
              />
            ))
          : null}

        {layers.ships
          ? ships.map((ship) => (
              <Ship
                key={ship.id}
                ship={ship}
                selected={selected?.kind === 'ship' && selected.id === ship.id}
                showLabel={layers.labels && (selected?.id === ship.id || ship.status !== 'Completed' || false)}
                mode={env}
              />
            ))
          : null}

        {layers.trucks ? (
          <TruckFleet
            trucks={trucks}
            selectedId={selected?.kind === 'truck' ? selected.id : null}
          />
        ) : null}

        <ContainerYard visible={layers.containers} labels={layers.labels} />

        {layers.warehouses ? (
          <Warehouses
            warehouses={warehouses}
            selectedId={selected?.kind === 'warehouse' ? selected.id : null}
            mode={env}
            labels={layers.labels}
          />
        ) : null}

        {layers.rail ? (
          <RailNetwork
            train={train}
            selectedId={selected?.kind === 'train' ? selected.id : null}
            labels={layers.labels}
            visible
          />
        ) : null}

        <NavigationLights />
        <SelectionOverlay />
        <StatusBeacons />
        {variant === 'preview' ? <PreviewCamera /> : <CameraRig />}
      </Suspense>
    </Canvas>
  )
}
