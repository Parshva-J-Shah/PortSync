import { PackageCheck, PackageOpen, TrainFront, Truck, Warehouse as WarehouseIcon } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { Badge, EmptyState, Meter, Panel, PanelHeader, StatusDot } from '@/components/ui/Primitives'
import { CountTile } from './Shared'
import { formatMinutes, formatNumber, formatSimClock } from '@/utils/format'
import { shedFlow, stagingTotals, type ShedFlow } from '@/simulation/workflows'
import { cn } from '@/utils/math'

const PRIORITY_TONE = { Critical: 'critical', High: 'warning', Standard: 'inactive' } as const

function ShedCard({ flow }: { flow: ShedFlow }) {
  const { shed } = flow
  const tone = flow.fill >= 95 ? 'critical' : flow.congested ? 'warning' : 'positive'

  return (
    <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11.5px] font-medium text-ink">{shed.name}</p>
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/60">
            {shed.id} · {shed.zones.length} zones
          </p>
        </div>
        <Badge tone={tone}>{flow.congested ? 'Congested' : 'Normal'}</Badge>
      </div>

      <div className="mt-2 flex items-baseline justify-between">
        <span className="font-mono text-[17px] leading-none text-ink">{flow.fill.toFixed(0)}%</span>
        <span className="font-mono text-[9.5px] text-muted">
          {formatNumber(flow.occupiedTEU)} / {formatNumber(shed.capacityTEU)} TEU
        </span>
      </div>
      <Meter value={flow.fill} tone={tone} height={5} className="mt-1.5" />
      <div className="mt-1 flex items-center justify-between text-[9.5px] text-muted/70">
        <span>{formatNumber(flow.freeTEU)} TEU free</span>
        <span>threshold {shed.congestionThreshold}%</span>
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1.5 border-t border-white/[0.05] pt-2">
        <div>
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/50">Staged</p>
          <p className="font-mono text-[12px] text-ink">{flow.staging.length}</p>
        </div>
        <div>
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/50">Inbound</p>
          <p className="font-mono text-[12px] text-ink">{flow.inbound.length}</p>
        </div>
        <div>
          <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/50">Left</p>
          <p className="font-mono text-[12px] text-ink">{flow.dispatched}</p>
        </div>
      </div>

      <div className="mt-1.5 space-y-0.5 text-[9.5px]">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted/60">Next inbound</span>
          <span className="font-mono text-ink/80">
            {flow.nextInbound ? formatSimClock(flow.nextInbound.at) : '—'}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted/60">Next outbound</span>
          <span className="font-mono text-ink/80">
            {flow.nextOutbound ? formatSimClock(flow.nextOutbound.at) : '—'}
          </span>
        </div>
      </div>

      <div className="mt-1.5 flex flex-wrap gap-1">
        {shed.zones.map((zone) => (
          <span
            key={zone}
            className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[8.5px] text-muted/75"
          >
            {zone}
          </span>
        ))}
      </div>
    </div>
  )
}

export function WarehouseDispatch() {
  const simTime = usePortStore((s) => s.simTime)
  const warehouses = usePortStore((s) => s.warehouses)
  const containers = usePortStore((s) => s.containers)

  const flows = warehouses.map((shed) => shedFlow(shed, containers, simTime))
  const totals = stagingTotals(flows)
  const totalCapacity = warehouses.reduce((sum, shed) => sum + shed.capacityTEU, 0)
  const totalOccupied = warehouses.reduce((sum, shed) => sum + shed.occupancyTEU, 0)

  const staging = flows
    .flatMap((flow) => flow.staging.map((row) => ({ ...row, shedId: flow.shed.id, shedName: flow.shed.name })))
    .sort((a, b) => a.at - b.at)
    .slice(0, 14)

  const inbound = flows
    .flatMap((flow) => flow.inbound.map((row) => ({ ...row, shedId: flow.shed.id })))
    .sort((a, b) => a.at - b.at)
    .slice(0, 10)

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountTile label="Terminal fill" value={totalCapacity ? ((totalOccupied / totalCapacity) * 100).toFixed(0) : '0'} unit="%" tone="active" />
        <CountTile label="Staged in sheds" value={totals.stagedBoxes} unit={`boxes · ${totals.stagedTEU} TEU`} tone="warning" />
        <CountTile label="Inbound planned" value={totals.inboundBoxes} unit="boxes" />
        <CountTile label="Dispatched" value={totals.dispatched} unit="boxes this session" tone="positive" />
      </div>

      <div className="grid gap-2 lg:grid-cols-3">
        {flows.map((flow) => (
          <ShedCard key={flow.shed.id} flow={flow} />
        ))}
      </div>

      <div className="grid gap-3 xl:grid-cols-12">
        <Panel className="flex min-h-[320px] flex-col overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Dispatch staging"
            eyebrow="Boxes in a shed, ordered by their departure window"
            icon={PackageCheck}
            right={<Badge tone={staging.length ? 'warning' : 'positive'}>{staging.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
            {staging.length === 0 ? (
              <EmptyState
                icon={PackageCheck}
                title="Nothing staged"
                description="No tracked box is currently waiting inside a shed for its departure window."
              />
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="sticky top-0 z-10 border-b border-white/[0.06] bg-[#081722]">
                    <th className="hud-label px-3 py-1.5 font-semibold">Container</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Shed</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Mode</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Priority</th>
                    <th className="hud-label px-3 py-1.5 text-right font-semibold">Dispatch window</th>
                  </tr>
                </thead>
                <tbody>
                  {staging.map((row) => (
                    <tr key={row.container.id} className="border-b border-white/[0.035] last:border-0 hover:bg-white/[0.03]">
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          <StatusDot tone={row.container.delayed ? 'warning' : 'active'} />
                          <div className="min-w-0">
                            <p className="truncate font-mono text-[10.5px] text-ink">{row.container.id}</p>
                            <p className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-muted/55">
                              {row.container.iso} · {row.container.yardBay}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-1.5 font-mono text-[10px] text-muted">{row.shedId}</td>
                      <td className="px-2 py-1.5">
                        <span className="flex items-center gap-1.5 text-[10px] text-muted/85">
                          {row.container.yardBay.startsWith('R') ? (
                            <TrainFront className="h-3 w-3 text-ocean" strokeWidth={1.9} />
                          ) : (
                            <Truck className="h-3 w-3 text-muted" strokeWidth={1.9} />
                          )}
                          {row.container.yardBay.startsWith('R') ? 'Rail' : 'Road'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5">
                        <Badge tone={PRIORITY_TONE[row.container.priority]}>{row.container.priority}</Badge>
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <span className="font-mono text-[10px] text-ink/85">{formatSimClock(row.at)}</span>
                        <span className="block font-mono text-[8.5px] text-muted/60">
                          in {formatMinutes(Math.max(0, row.at - simTime))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
            Staging is derived: a box is in a shed between its yard and dispatch milestones. Shed fill is the seeded
            baseline plus these movements — it is not a full inventory model.
          </p>
        </Panel>

        <Panel className="flex min-h-[320px] flex-col overflow-hidden xl:col-span-5">
          <PanelHeader
            title="Inbound windows"
            eyebrow="Next boxes entering a shed"
            icon={PackageOpen}
            right={<Badge tone="active">{inbound.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
            {inbound.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px] text-muted">No inbound movements left in the plan.</p>
            ) : (
              <ul className="space-y-1">
                {inbound.map((row) => (
                  <li
                    key={row.container.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-white/[0.06] bg-white/[0.02] px-2 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-[10.5px] text-ink">{row.container.id}</p>
                      <p className="truncate text-[9px] text-muted/65">
                        {row.shedId} · {row.container.shipId} · {row.container.priority.toLowerCase()} priority
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <span className="font-mono text-[10px] text-ink/85">{formatSimClock(row.at)}</span>
                      <span className="block font-mono text-[8.5px] text-muted/60">
                        {row.at - simTime > 0 ? `+${Math.round(row.at - simTime)}m` : 'now'}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="border-t border-white/[0.05] px-3 py-2">
            <div className={cn('flex items-center gap-1.5 text-[9.5px]', 'text-muted/70')}>
              <WarehouseIcon className="h-3 w-3 text-cyan/60" />
              Inbound windows follow the container plan; nothing here is scheduled by the dispatch operator yet.
            </div>
          </div>
        </Panel>
      </div>
    </div>
  )
}
