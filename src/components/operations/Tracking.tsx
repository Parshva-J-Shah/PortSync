import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight, Boxes, Container as ContainerIcon, Search, X } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { Badge, Button, EmptyState, KeyValue, Panel, PanelHeader, StatusDot } from '@/components/ui/Primitives'
import { SelectField, StageTrack } from './Shared'
import { formatMinutes, formatNumber, formatSimClock } from '@/utils/format'
import { containerStatusAt } from '@/simulation/model'
import {
  EMPTY_FILTERS,
  containerJourney,
  filterContainers,
  type StatusFilter,
  type TrackingFilters,
} from '@/simulation/workflows'
import type { ContainerStatus } from '@/types'
import { cn } from '@/utils/math'

const STATUSES: ContainerStatus[] = [
  'Allocated',
  'Loading',
  'Yard',
  'Rail Dispatch',
  'Road Dispatch',
  'Delivered',
]

const STATUS_TONE: Record<ContainerStatus, 'active' | 'positive' | 'warning' | 'inactive'> = {
  Waiting: 'warning',
  Allocated: 'inactive',
  Loading: 'active',
  'In Transit': 'active',
  Yard: 'warning',
  'Rail Dispatch': 'active',
  'Road Dispatch': 'active',
  Delivered: 'positive',
}

const PRIORITY_TONE = { Critical: 'critical', High: 'warning', Standard: 'inactive' } as const

export function Tracking() {
  const navigate = useNavigate()
  const simTime = usePortStore((s) => s.simTime)
  const containers = usePortStore((s) => s.containers)
  const ships = usePortStore((s) => s.ships)
  const warehouses = usePortStore((s) => s.warehouses)
  const focusObject = usePortStore((s) => s.focusObject)

  const appMode = useBackendStore((s) => s.appMode)
  const isConnected = appMode === 'connected'
  const containerTracking = useBackendStore((s) => s.containerTracking)
  const containerDetail = useBackendStore((s) => s.containerDetail)
  const fetchContainers = useBackendStore((s) => s.fetchContainers)
  const fetchContainerDetail = useBackendStore((s) => s.fetchContainerDetail)

  const [filters, setFilters] = useState<TrackingFilters>(EMPTY_FILTERS)
  const [pickedId, setPickedId] = useState<string | null>(null)

  useEffect(() => {
    if (!isConnected) return
    const timer = window.setTimeout(() => {
      void fetchContainers({
        q: filters.query.trim() || undefined,
        status: filters.status === 'all' ? undefined : filters.status,
        priority: filters.priority === 'all' ? undefined : filters.priority,
        warehouseId: filters.warehouseId === 'all' ? undefined : filters.warehouseId,
        shipId: filters.shipId === 'all' ? undefined : filters.shipId,
        limit: 150,
      })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [isConnected, filters, fetchContainers])

  const filtered =
    isConnected && containerTracking
      ? containerTracking.items.map((item) => item.container)
      : filterContainers(containers, filters)
  const selected = filtered.find((container) => container.id === pickedId) ?? filtered[0] ?? null

  useEffect(() => {
    if (!isConnected || !selected) return
    void fetchContainerDetail(selected.id)
  }, [isConnected, selected?.id, fetchContainerDetail])

  const ship = selected ? ships.find((s) => s.id === selected.shipId) ?? null : null
  const journey = selected
    ? containerJourney(selected, simTime, ship?.loadingStart)
    : null
  const activeDetail =
    isConnected && containerDetail?.container.id === selected?.id ? containerDetail : null

  const set = <K extends keyof TrackingFilters>(key: K, value: TrackingFilters[K]) =>
    setFilters((current) => ({ ...current, [key]: value }))

  const dirty =
    filters.query !== '' ||
    filters.status !== 'all' ||
    filters.priority !== 'all' ||
    filters.warehouseId !== 'all' ||
    filters.shipId !== 'all'

  const delivered = containers.filter((c) => containerStatusAt(c, simTime) === 'Delivered').length

  return (
    <div className="space-y-3">
      <Panel className="p-2.5">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-[220px] flex-1 flex-col gap-1">
            <span className="hud-label">Search</span>
            <span className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted/60" strokeWidth={2} />
              <input
                value={filters.query}
                onChange={(event) => set('query', event.target.value)}
                placeholder="Container ID, booking, B/L, vessel, bay…"
                className="h-8 w-full rounded-md border border-white/10 bg-white/[0.03] pl-7 pr-2 text-[11px] text-ink placeholder:text-muted/50 outline-none transition-colors focus:border-cyan/40"
              />
            </span>
          </label>

          <SelectField
            label="Lifecycle state"
            className="w-[150px]"
            value={filters.status}
            onChange={(value) => set('status', value as StatusFilter)}
            options={[
              { value: 'all', label: 'All states' },
              ...STATUSES.map((status) => ({ value: status, label: status })),
            ]}
          />
          <SelectField
            label="Priority"
            className="w-[128px]"
            value={filters.priority}
            onChange={(value) => set('priority', value as TrackingFilters['priority'])}
            options={[
              { value: 'all', label: 'All priorities' },
              { value: 'Critical', label: 'Critical' },
              { value: 'High', label: 'High' },
              { value: 'Standard', label: 'Standard' },
            ]}
          />
          <SelectField
            label="Warehouse"
            className="w-[168px]"
            value={filters.warehouseId}
            onChange={(value) => set('warehouseId', value)}
            options={[
              { value: 'all', label: 'All sheds' },
              ...warehouses.map((warehouse) => ({ value: warehouse.id, label: `${warehouse.id} · ${warehouse.name}` })),
            ]}
          />
          <SelectField
            label="Vessel"
            className="w-[190px]"
            value={filters.shipId}
            onChange={(value) => set('shipId', value)}
            options={[
              { value: 'all', label: 'All vessels' },
              ...ships.map((vessel) => ({ value: vessel.id, label: `${vessel.id} · ${vessel.name.replace('MV ', '')}` })),
            ]}
          />
          {dirty ? (
            <Button size="sm" variant="ghost" icon={X} onClick={() => setFilters(EMPTY_FILTERS)}>
              Clear
            </Button>
          ) : null}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] pt-2 text-[10px] text-muted/70">
          <span className="flex items-center gap-1.5">
            <Boxes className="h-3 w-3 text-cyan/70" />
            {filtered.length} of {containers.length} tracked boxes
          </span>
          <span>Delivered this session: {delivered}</span>
          <span>TEU in view: {filtered.reduce((sum, c) => sum + (c.iso.startsWith('2') ? 1 : 2), 0)}</span>
          <span className="ml-auto font-mono text-[9px] uppercase tracking-[0.12em] text-muted/45">
            Tracked manifest, not a full inventory
          </span>
        </div>
      </Panel>

      <div className="grid gap-3 xl:grid-cols-12">
        <Panel className="flex min-h-[420px] flex-col overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Tracked containers"
            eyebrow="Lifecycle position from vessel opening to delivery"
            icon={ContainerIcon}
            right={<Badge tone={filtered.length ? 'active' : 'inactive'}>{filtered.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
            {filtered.length === 0 ? (
              <EmptyState
                icon={ContainerIcon}
                title="No containers match"
                description="Adjust the search text or filters to widen the tracked manifest."
              />
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="sticky top-0 z-10 border-b border-white/[0.06] bg-[#081722]">
                    <th className="hud-label px-3 py-1.5 font-semibold">Container</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Vessel</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Shed</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">State</th>
                    <th className="hud-label px-3 py-1.5 text-right font-semibold">Next milestone</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((container) => {
                    const active = selected?.id === container.id
                    const tone = STATUS_TONE[container.status]
                    const next = container.timeline.yardAt > simTime
                      ? { label: 'Yard', at: container.timeline.yardAt }
                      : container.timeline.dispatchAt > simTime
                        ? { label: 'Dispatch', at: container.timeline.dispatchAt }
                        : { label: 'Delivered', at: container.timeline.deliverAt }
                    return (
                      <tr
                        key={container.id}
                        onClick={() => setPickedId(container.id)}
                        className={cn(
                          'cursor-pointer border-b border-white/[0.035] transition-colors last:border-0',
                          active ? 'bg-cyan/[0.055]' : 'hover:bg-white/[0.04]',
                        )}
                      >
                        <td className="px-3 py-1.5">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={tone} />
                            <div className="min-w-0">
                              <p className="truncate font-mono text-[10.5px] text-ink">{container.id}</p>
                              <p className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-muted/55">
                                {container.iso} · {container.iso.startsWith('2') ? '1' : '2'} TEU
                                {container.delayed ? ' · delayed' : ''}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-1.5 font-mono text-[10px] text-muted">{container.shipId}</td>
                        <td className="px-2 py-1.5 font-mono text-[10px] text-muted">{container.warehouseId}</td>
                        <td className="px-2 py-1.5">
                          <Badge tone={tone}>{container.status}</Badge>
                        </td>
                        <td className="px-3 py-1.5 text-right">
                          <span className="font-mono text-[10px] text-ink/85">{formatSimClock(next.at)}</span>
                          <span className="block font-mono text-[8.5px] text-muted/60">{next.label}</span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </Panel>

        <Panel className="flex min-h-[420px] flex-col overflow-hidden xl:col-span-5">
          <PanelHeader
            title="Lifecycle detail"
            eyebrow={selected ? `${selected.booking} · ${selected.bl}` : 'Select a container'}
            icon={ContainerIcon}
            right={
              selected ? (
                <Button
                  size="xs"
                  variant="secondary"
                  icon={ArrowUpRight}
                  onClick={() => {
                    focusObject({ kind: 'container', id: selected.id })
                    navigate('/digital-twin')
                  }}
                >
                  Inspect
                </Button>
              ) : null
            }
          />
          {!selected || !journey ? (
            <EmptyState icon={ContainerIcon} title="No container selected" description="Pick a row to see its milestone timeline." />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2 scroll-thin">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="truncate font-mono text-[13px] font-semibold text-ink">{selected.id}</h4>
                  <p className="mt-0.5 text-[10px] text-muted">
                    {selected.iso} · {journey.teu} TEU · {selected.weightT} t gross
                  </p>
                </div>
                <Badge tone={PRIORITY_TONE[selected.priority]}>{selected.priority}</Badge>
              </div>

              <div className="mt-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
                <StageTrack stages={journey.stages} />
              </div>

              <div className="mt-2.5 divide-y divide-white/[0.045]">
                <KeyValue label="State" value={selected.status} tone={journey.status === 'Delivered' ? 'positive' : 'active'} />
                <KeyValue label="Vessel" value={activeDetail?.ship?.name ?? ship?.name ?? selected.shipId} />
                <KeyValue label="Shed / zone" value={`${selected.warehouseId} · ${selected.yardBay}`} />
                <KeyValue
                  label="Queue before transfer"
                  value={
                    activeDetail
                      ? formatMinutes(activeDetail.queueWaitMin)
                      : journey.queueMin === null
                        ? 'Not queued yet'
                        : formatMinutes(journey.queueMin)
                  }
                />
                <KeyValue
                  label="Time in shed"
                  value={
                    activeDetail
                      ? formatMinutes(activeDetail.yardDwellMin)
                      : journey.dwellMin === null
                        ? '—'
                        : formatMinutes(journey.dwellMin)
                  }
                />
                <KeyValue
                  label="Outbound mode"
                  value={
                    activeDetail
                      ? `${activeDetail.dispatchMode}${activeDetail.railCarId ? ` · ${activeDetail.railCarId}` : ''}`
                      : journey.mode === 'rail'
                        ? 'Rail'
                        : 'Road'
                  }
                />
                <KeyValue
                  label="Scenario flag"
                  value={selected.delayed ? 'Flagged delayed' : 'On plan'}
                  tone={selected.delayed ? 'warning' : 'positive'}
                />
              </div>

              {activeDetail?.lifecycle?.length ? (
                <div className="mt-2 flex flex-wrap gap-1">
                  {activeDetail.lifecycle.map((lc) => (
                    <span
                      key={lc.stage}
                      className={cn(
                        'rounded border px-1.5 py-0.5 font-mono text-[8.5px] uppercase',
                        lc.active
                          ? 'border-cyan/40 bg-cyan/[0.1] text-cyan'
                          : lc.reached
                            ? 'border-positive/25 bg-positive/[0.08] text-positive'
                            : 'border-white/10 bg-white/[0.02] text-muted/60',
                      )}
                    >
                      {lc.stage} {lc.clock ? `· ${lc.clock}` : ''}
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="mt-3">
                <div className="hud-label mb-1.5">Milestones</div>
                <ul className="space-y-1">
                  {journey.stages.map((stage) => (
                    <li
                      key={stage.key}
                      className="flex items-start justify-between gap-2 rounded-md border border-white/[0.05] bg-white/[0.015] px-2 py-1.5"
                    >
                      <div className="min-w-0">
                        <p
                          className={cn(
                            'text-[10.5px]',
                            stage.state === 'upcoming' ? 'text-muted/65' : 'text-ink/90',
                          )}
                        >
                          {stage.label}
                        </p>
                        <p className="truncate text-[9px] text-muted/60">{stage.caption}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <span className="font-mono text-[10px] text-ink/85">{formatSimClock(stage.at)}</span>
                        <span
                          className={cn(
                            'block font-mono text-[8.5px] uppercase tracking-[0.1em]',
                            stage.state === 'done' ? 'text-positive/80' : stage.state === 'current' ? 'text-cyan/80' : 'text-muted/45',
                          )}
                        >
                          {stage.state === 'done' ? 'Done' : stage.state === 'current' ? 'Current' : 'Planned'}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <p className="mt-2.5 text-[9px] leading-relaxed text-muted/55">
                Milestones come from the seeded container record. {formatNumber(containers.length)} boxes are tracked;
                the yard mesh and shed fill also draw on generated stock.
              </p>
            </div>
          )}
        </Panel>
      </div>
    </div>
  )
}
