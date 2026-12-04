import { useMemo, useState } from 'react'
import {
  Search,
  Ship,
  Construction,
  Truck,
  Container as ContainerIcon,
  Warehouse as WarehouseIcon,
  TrainFront,
  Anchor,
  Tag,
  Waves,
  RotateCcw,
  X,
  MapPin,
} from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { Toggle, Panel, SectionLabel, Chip } from '@/components/ui/Primitives'
import { PortMap } from '@/digital-twin/PortMap'
import { StatusDot } from '@/components/ui/Primitives'
import { shipTone, craneTone, truckTone, berthTone } from '@/simulation/model'
import type { EntityKind, LayerKey, Selection } from '@/types'
import { cn } from '@/utils/math'

const LAYERS: { key: LayerKey; label: string; description: string; icon: typeof Ship }[] = [
  { key: 'ships', label: 'Vessels', description: 'Hulls, deck cargo, labels', icon: Ship },
  { key: 'cranes', label: 'Gantry cranes', description: 'STS gantries and spreaders', icon: Construction },
  { key: 'trucks', label: 'Vehicles', description: 'Terminal tractors on road loop', icon: Truck },
  { key: 'containers', label: 'Container yard', description: 'Yard stacks and bays', icon: ContainerIcon },
  { key: 'warehouses', label: 'Warehouses', description: 'Transit sheds and reefer yard', icon: WarehouseIcon },
  { key: 'rail', label: 'Rail network', description: 'Track, wagons and freight', icon: TrainFront },
  { key: 'berths', label: 'Berth markings', description: 'Quay markings and bollards', icon: Anchor },
  { key: 'labels', label: 'Labels', description: 'Floating object name tags', icon: Tag },
  { key: 'water', label: 'Ocean surface', description: 'Animated water and swell', icon: Waves },
]

interface SearchHit {
  kind: EntityKind
  id: string
  label: string
  meta: string
  tone: ReturnType<typeof shipTone>
}

const KIND_ICON: Record<EntityKind, typeof Ship> = {
  ship: Ship,
  crane: Construction,
  truck: Truck,
  berth: Anchor,
  warehouse: WarehouseIcon,
  container: ContainerIcon,
  train: TrainFront,
}

export function LayersPanel({ className }: { className?: string }) {
  const [query, setQuery] = useState('')
  const layers = usePortStore((s) => s.layers)
  const toggleLayer = usePortStore((s) => s.toggleLayer)
  const ships = usePortStore((s) => s.ships)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const berths = usePortStore((s) => s.berths)
  const warehouses = usePortStore((s) => s.warehouses)
  const containers = usePortStore((s) => s.containers)
  const focusObject = usePortStore((s) => s.focusObject)
  const focusPreset = usePortStore((s) => s.focusPreset)
  const setFollow = usePortStore((s) => s.setFollow)

  const hits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 1) return []
    const out: SearchHit[] = []
    ships.forEach((s) => {
      if (s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q)) {
        out.push({ kind: 'ship', id: s.id, label: s.name, meta: `${s.status} · ${s.berthId ?? 'unallocated'}`, tone: shipTone(s) })
      }
    })
    cranes.forEach((c) => {
      if (c.id.toLowerCase().includes(q)) {
        out.push({ kind: 'crane', id: c.id, label: c.id, meta: `${c.status} · ${c.berthId}`, tone: craneTone(c) })
      }
    })
    trucks.forEach((t) => {
      if (t.id.toLowerCase().includes(q) || t.plate.toLowerCase().includes(q)) {
        out.push({ kind: 'truck', id: t.id, label: `${t.id} · ${t.plate}`, meta: t.status, tone: truckTone(t) })
      }
    })
    berths.forEach((b) => {
      if (b.name.toLowerCase().includes(q) || b.code.toLowerCase().includes(q)) {
        out.push({ kind: 'berth', id: b.id, label: b.name, meta: b.status, tone: berthTone(b.status) })
      }
    })
    warehouses.forEach((w) => {
      if (w.name.toLowerCase().includes(q) || w.id.toLowerCase().includes(q)) {
        out.push({
          kind: 'warehouse',
          id: w.id,
          label: w.name,
          meta: `${Math.round((w.occupancyTEU / w.capacityTEU) * 100)}% occupied`,
          tone: 'warning',
        })
      }
    })
    containers.slice(0, 48).forEach((c) => {
      if (c.id.toLowerCase().includes(q) || c.booking.toLowerCase().includes(q)) {
        out.push({ kind: 'container', id: c.id, label: c.id, meta: `${c.status} · ${c.iso}`, tone: 'inactive' })
      }
    })
    return out.slice(0, 7)
  }, [query, ships, cranes, trucks, berths, warehouses, containers])

  const onPick = (hit: SearchHit) => {
    focusObject({ kind: hit.kind, id: hit.id })
    setQuery('')
  }

  const onMapSelect = (kind: 'ship' | 'truck' | 'crane', id: string) => {
    const selection: Selection = { kind, id }
    focusObject(selection)
  }

  return (
    <div className={cn('flex min-h-0 flex-col gap-2', className)}>
      <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Search */}
        <div className="border-b border-white/[0.07] p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted/70" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search vessels, gantries, vehicles…"
              className="h-8 w-full rounded-lg border border-white/10 bg-white/[0.04] pl-8 pr-7 text-[11.5px] text-ink placeholder:text-muted/60 focus:border-cyan/40 focus:outline-none focus:ring-1 focus:ring-cyan/20"
            />
            {query ? (
              <button
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          {query ? (
            <div className="mt-2 max-h-[190px] space-y-0.5 overflow-y-auto scroll-thin">
              {hits.length === 0 ? (
                <p className="px-1 py-3 text-center text-[11px] text-muted">
                  No objects match “{query}”.
                </p>
              ) : (
                hits.map((hit) => {
                  const Icon = KIND_ICON[hit.kind]
                  return (
                    <button
                      key={`${hit.kind}-${hit.id}`}
                      onClick={() => onPick(hit)}
                      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-white/[0.06]"
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0 text-muted" strokeWidth={1.8} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11.5px] text-ink">{hit.label}</span>
                        <span className="block truncate text-[9.5px] uppercase tracking-[0.1em] text-muted/70">
                          {hit.meta}
                        </span>
                      </span>
                      <StatusDot tone={hit.tone} />
                    </button>
                  )
                })
              )}
            </div>
          ) : null}
        </div>

        {/* Layers */}
        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5 scroll-thin">
          <SectionLabel className="mb-1.5 px-1">Map layers</SectionLabel>
          <div className="space-y-px">
            {LAYERS.map((layer) => (
              <Toggle
                key={layer.key}
                checked={layers[layer.key]}
                onChange={() => toggleLayer(layer.key)}
                label={layer.label}
                description={layer.description}
              />
            ))}
          </div>

          <SectionLabel className="mb-1.5 mt-3 px-1">Scene</SectionLabel>
          <div className="flex flex-wrap gap-1.5 px-1">
            <Chip>{Object.values(layers).filter(Boolean).length}/9 layers</Chip>
            <Chip>{ships.length} hulls</Chip>
            <Chip>{containers.length} tracked boxes</Chip>
          </div>
        </div>

        {/* Minimap */}
        <div className="border-t border-white/[0.07] p-2.5">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <SectionLabel className="flex-1">Operational overview</SectionLabel>
          </div>
          <div className="relative overflow-hidden rounded-lg border border-white/10 bg-[#061520]">
            <PortMap variant="mini" onSelect={onMapSelect} />
            <div className="pointer-events-none absolute bottom-1 left-2 flex items-center gap-1 text-[8px] uppercase tracking-[0.14em] text-muted/60">
              <MapPin className="h-2.5 w-2.5" /> Click marker to inspect
            </div>
          </div>
        </div>
      </Panel>

      <div className="flex gap-2">
        <button
          onClick={() => focusPreset('overview')}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#04121c]/80 text-[11px] font-medium text-muted backdrop-blur-xl transition-colors hover:border-cyan/30 hover:text-cyan"
        >
          <RotateCcw className="h-3.5 w-3.5" /> Reset view
        </button>
        <button
          onClick={() => setFollow(null)}
          className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#04121c]/80 text-[11px] font-medium text-muted backdrop-blur-xl transition-colors hover:border-cyan/30 hover:text-cyan"
        >
          <Anchor className="h-3.5 w-3.5" /> Release follow
        </button>
      </div>
    </div>
  )
}
