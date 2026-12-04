import { Box, Layers, Maximize2, Minimize2, Monitor, Ship, Truck, Construction, AlertTriangle } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { Badge, IconButton, Segmented, Tip } from '@/components/ui/Primitives'
import { cn } from '@/utils/math'

function CountChip({
  icon: Icon,
  label,
  value,
  tone = 'default',
}: {
  icon: typeof Ship
  label: string
  value: string
  tone?: 'default' | 'warning' | 'critical'
}) {
  return (
    <div className="flex items-center gap-2 px-2 first:pl-0">
      <Icon
        className={cn(
          'h-3.5 w-3.5',
          tone === 'warning' ? 'text-amber' : tone === 'critical' ? 'text-critical' : 'text-muted/80',
        )}
        strokeWidth={1.9}
      />
      <div className="leading-none">
        <div className="font-mono text-[12px] font-medium tabular-nums text-ink">{value}</div>
        <div className="mt-0.5 text-[8.5px] uppercase tracking-[0.16em] text-muted/70">{label}</div>
      </div>
    </div>
  )
}

export function TwinHud({
  onOpenLayers,
  layersOpen,
}: {
  onOpenLayers: () => void
  layersOpen: boolean
}) {
  const ships = usePortStore((s) => s.ships)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const view = usePortStore((s) => s.view)
  const setView = usePortStore((s) => s.setView)
  const quality = usePortStore((s) => s.quality)
  const setQuality = usePortStore((s) => s.setQuality)

  const activeVessels = ships.filter((s) =>
    ['Approaching', 'Arrived', 'Berthed', 'Loading', 'Delayed'].includes(s.status),
  ).length
  const workingCranes = cranes.filter((c) => c.status === 'Working').length
  const movingTrucks = trucks.filter((t) =>
    ['In Transit', 'Loading', 'Assigned'].includes(t.status),
  ).length
  const alerts =
    ships.filter((s) => s.status === 'Delayed').length +
    cranes.filter((c) => c.status === 'Failed' || c.status === 'Maintenance').length

  return (
    <>
      <div className="pointer-events-auto flex flex-wrap items-center gap-0 rounded-xl border border-white/10 bg-[#04121c]/82 px-3 py-2 shadow-hud backdrop-blur-xl">
        <div className="mr-3 flex items-center gap-2 pr-3">
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-positive opacity-70" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-positive" />
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/90">
            Live twin
          </span>
        </div>
        <div className="flex items-center divide-x divide-white/[0.07]">
          <CountChip icon={Ship} label="Vessels" value={String(activeVessels)} />
          <CountChip icon={Construction} label="Gantries" value={`${workingCranes}/${cranes.length}`} />
          <CountChip icon={Truck} label="Vehicles" value={String(movingTrucks)} />
          <CountChip
            icon={AlertTriangle}
            label="Attention"
            value={String(alerts)}
            tone={alerts > 1 ? 'warning' : 'default'}
          />
        </div>
      </div>

      <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#04121c]/82 p-1.5 shadow-hud backdrop-blur-xl">
        <Segmented
          value={view}
          onChange={(v) => setView(v)}
          options={[
            { value: '3d', label: <span className="flex items-center gap-1"><Box className="h-3 w-3" /> 3D</span> },
            { value: '2d', label: <span className="flex items-center gap-1"><Monitor className="h-3 w-3" /> 2D</span> },
          ]}
        />
        <Tip label="Render quality. Lower presets improve frame rate on integrated graphics." align="end">
          <Segmented
            value={quality}
            onChange={(q) => setQuality(q)}
            options={[
              { value: 'high' as const, label: 'High', title: 'Shadows, full ocean detail' },
              { value: 'medium' as const, label: 'Med', title: 'Balanced' },
              { value: 'low' as const, label: 'Low', title: 'Best performance' },
            ]}
          />
        </Tip>
        <IconButton
          icon={Layers}
          label="Layers and search"
          active={layersOpen}
          onClick={onOpenLayers}
          className="lg:hidden"
        />
        <span className="hidden lg:block">
          <Badge tone="inactive" className="mx-1 font-mono">
            {view === '3d' ? 'WEBGL' : 'SVG'}
          </Badge>
        </span>
      </div>
    </>
  )
}

export function FullscreenButton({ onToggle, active }: { onToggle: () => void; active: boolean }) {
  return (
    <IconButton
      icon={active ? Minimize2 : Maximize2}
      label={active ? 'Exit full screen' : 'Full screen twin'}
      onClick={onToggle}
    />
  )
}

