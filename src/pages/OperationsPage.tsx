import { Info } from 'lucide-react'
import { NavLink, useParams } from 'react-router-dom'
import { Badge, Button } from '@/components/ui/Primitives'
import { SimulationClock } from '@/components/SimControls'
import { ShipsDocks } from '@/components/operations/ShipsDocks'
import { Resources } from '@/components/operations/Resources'
import { Tracking } from '@/components/operations/Tracking'
import { WarehouseDispatch } from '@/components/operations/WarehouseDispatch'
import { usePortStore } from '@/store/usePortStore'
import { cn } from '@/utils/math'

const TABS = [
  { id: 'ships', label: 'Ships & docks', hint: 'Arrival queue, berth windows, dock actions' },
  { id: 'resources', label: 'Resources', hint: 'Gantry, tractor and driver rosters' },
  { id: 'tracking', label: 'Container tracking', hint: 'Search the tracked manifest and its timeline' },
  { id: 'warehouse', label: 'Warehouse & dispatch', hint: 'Shed capacity, inbound and outbound windows' },
] as const

type TabId = (typeof TABS)[number]['id']

export default function OperationsPage() {
  const { tab } = useParams<{ tab?: string }>()
  const active: TabId = (TABS.find((entry) => entry.id === tab)?.id ?? 'ships') as TabId
  const current = TABS.find((entry) => entry.id === active)!

  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)

  const alongside = ships.filter((ship) => ['Arrived', 'Berthed', 'Loading'].includes(ship.status)).length
  const inShed = containers.filter(
    (container) => simTime >= container.timeline.yardAt && simTime < container.timeline.dispatchAt,
  ).length
  const congested = warehouses.filter(
    (shed) => (shed.occupancyTEU / shed.capacityTEU) * 100 >= shed.congestionThreshold,
  ).length

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden scroll-thin">
      <div className="mx-auto w-full max-w-[1760px] px-3 pb-8 pt-4 sm:px-4 lg:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="label-chip border-cyan/25 bg-cyan/[0.07] text-cyan/90">Operational workflows</span>
              <Badge tone="warning" pulse className="px-2 py-1 text-[9px]">
                Simulated data — actions change live state
              </Badge>
            </div>
            <h1 className="mt-2.5 text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[25px]">
              Operations workspace
            </h1>
            <p className="mt-1.5 max-w-[720px] text-[11.5px] leading-relaxed text-muted sm:text-[12px]">
              Ship calls, berth windows, resource rosters, the tracked container manifest and shed dispatch — all read
              from the same simulation state as the digital twin. Dock and roster actions are recorded against the live
              clock and appear in the event log.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
              <SimulationClock compact />
              <span className="h-6 w-px bg-white/10" />
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{alongside}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Alongside</div>
              </div>
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{inShed}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Staged</div>
              </div>
              <div className="leading-none">
                <div className={cn('font-mono text-[11px]', congested ? 'text-amber' : 'text-ink')}>{congested}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Sheds hot</div>
              </div>
            </div>
            <NavLink to="/digital-twin">
              <Button variant="secondary" size="sm">
                Open digital twin
              </Button>
            </NavLink>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1 rounded-lg border border-white/10 bg-white/[0.025] p-1">
          {TABS.map((entry) => (
            <NavLink
              key={entry.id}
              to={`/operations/${entry.id}`}
              className={({ isActive }) =>
                cn(
                  'rounded-md px-2.5 py-1.5 text-[11.5px] font-medium transition-colors',
                  isActive ? 'bg-cyan/12 text-cyan' : 'text-muted hover:bg-white/[0.05] hover:text-ink',
                )
              }
            >
              {entry.label}
            </NavLink>
          ))}
          <span className="ml-auto hidden pr-2 text-[10px] text-muted/55 sm:block">{current.hint}</span>
        </div>

        <div className="mt-3">
          {active === 'ships' ? <ShipsDocks /> : null}
          {active === 'resources' ? <Resources /> : null}
          {active === 'tracking' ? <Tracking /> : null}
          {active === 'warehouse' ? <WarehouseDispatch /> : null}
        </div>

        <div className="mt-4 flex flex-wrap items-start gap-2 rounded-xl border border-amber/20 bg-amber/[0.05] px-3.5 py-2.5">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber/80" strokeWidth={2} />
          <p className="flex-1 text-[10px] leading-relaxed text-muted">
            <span className="font-medium text-amber/90">Simulated demonstration. </span>
            Dock actions, roster changes and dispatch windows operate on the local seeded scenario. Every berth
            reassignment is re-checked against length, draft and the existing window plan; driver pairing respects duty
            state. Explainable allocation and disruption recovery live in the Intelligence workspace, which reads this
            same state.
          </p>
        </div>
      </div>
    </div>
  )
}
