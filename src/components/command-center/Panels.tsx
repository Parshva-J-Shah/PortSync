import { memo } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Construction,
  TrainFront,
  Truck,
  Ship as ShipIcon,
  Radio,
  Gauge,
  CalendarClock,
  UserRound,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { Badge, Meter, Panel, PanelHeader, StatusDot, Tip } from '@/components/ui/Primitives'
import { formatMinutes, formatSimClock } from '@/utils/format'
import { shipTone } from '@/simulation/model'
import type {
  AssignmentRow,
  DispatchRow,
  OperationalAlert,
  ResourceMeter,
} from '@/simulation/kpis'
import type { PortEvent, Selection, Ship } from '@/types'
import { cn } from '@/utils/math'

/* ------------------------------------------------------------------ */
/* Critical alerts                                                    */
/* ------------------------------------------------------------------ */

export interface AlertActionMeta {
  acknowledged: boolean
  resolved: boolean
  occurrenceCount?: number
  backendSeverity?: 'critical' | 'warning' | 'info' | 'recovery'
  onAck?: () => void
  onResolve?: () => void
}

export const AlertsPanel = memo(function AlertsPanel({
  alerts,
  onInspect,
  actionMeta,
  footerText,
}: {
  alerts: OperationalAlert[]
  onInspect: (selection: Selection) => void
  actionMeta?: Record<string, AlertActionMeta>
  footerText?: string
}) {
  const critical = alerts.filter((a) => a.severity === 'critical').length

  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        title="Critical alerts"
        eyebrow={actionMeta ? 'Backend operational alert stream' : 'Derived from live resource state'}
        icon={AlertTriangle}
        right={
          <div className="flex items-center gap-1.5">
            {critical > 0 ? <Badge tone="critical">{critical} critical</Badge> : null}
            <Badge tone={alerts.length ? 'warning' : 'positive'}>{alerts.length} open</Badge>
          </div>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
        {alerts.length === 0 ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">
            No operational alerts. All gantries, sheds and vehicles are within limits.
          </p>
        ) : (
          <ul className="space-y-1">
            {alerts.slice(0, 7).map((alert) => {
              const clickable = Boolean(alert.entityKind && alert.entityId)
              const meta = actionMeta?.[alert.id]
              return (
                <li key={alert.id}>
                  <div
                    role={clickable ? 'button' : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    onClick={() =>
                      clickable && onInspect({ kind: alert.entityKind!, id: alert.entityId! })
                    }
                    onKeyDown={(e) => {
                      if (clickable && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault()
                        onInspect({ kind: alert.entityKind!, id: alert.entityId! })
                      }
                    }}
                    className={cn(
                      'relative w-full overflow-hidden rounded-lg border py-2 pl-3 pr-2.5 text-left transition-colors',
                      alert.severity === 'critical'
                        ? 'border-critical/20 bg-critical/[0.055]'
                        : 'border-amber/15 bg-amber/[0.04]',
                      clickable && 'cursor-pointer hover:border-white/20 hover:bg-white/[0.05]',
                    )}
                  >
                    <span
                      className={cn(
                        'absolute inset-y-0 left-0 w-[2px]',
                        alert.severity === 'critical' ? 'bg-critical/80' : 'bg-amber/70',
                      )}
                      aria-hidden
                    />
                    <div className="flex items-start justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            alert.severity === 'critical' ? 'bg-critical' : 'bg-amber',
                          )}
                        />
                        <span className="truncate text-[11.5px] font-medium text-ink">{alert.title}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        {meta?.occurrenceCount && meta.occurrenceCount > 1 ? (
                          <span className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[8.5px] text-muted">
                            ×{meta.occurrenceCount}
                          </span>
                        ) : null}
                        {clickable ? (
                          <ArrowUpRight className="h-3 w-3 shrink-0 text-muted/60" strokeWidth={2} />
                        ) : null}
                      </div>
                    </div>
                    <p className="mt-1 line-clamp-2 pl-3 text-[10.5px] leading-snug text-muted/85">
                      {alert.detail}
                    </p>
                    {meta ? (
                      <div
                        className="mt-1.5 flex items-center gap-1.5 pl-3"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {meta.acknowledged ? (
                          <span className="rounded border border-cyan/25 bg-cyan/[0.07] px-1.5 py-0.5 font-mono text-[8.5px] uppercase text-cyan/90">
                            Ack
                          </span>
                        ) : meta.onAck ? (
                          <button
                            type="button"
                            onClick={meta.onAck}
                            className="rounded border border-white/15 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[8.5px] uppercase text-ink/85 hover:border-cyan/40 hover:text-cyan"
                          >
                            Acknowledge
                          </button>
                        ) : null}
                        {meta.resolved ? (
                          <span className="rounded border border-positive/25 bg-positive/[0.08] px-1.5 py-0.5 font-mono text-[8.5px] uppercase text-positive">
                            Resolved
                          </span>
                        ) : meta.onResolve ? (
                          <button
                            type="button"
                            onClick={meta.onResolve}
                            className="rounded border border-white/15 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[8.5px] uppercase text-ink/85 hover:border-positive/40 hover:text-positive"
                          >
                            Resolve
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
        {footerText ?? 'Acknowledge, resolve and escalate arrive with the Alert Centre (Phase 10).'}
      </p>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Active vessels                                                     */
/* ------------------------------------------------------------------ */

const SHIP_ORDER: Record<string, number> = {
  Delayed: 0,
  Approaching: 1,
  Arrived: 2,
  Berthed: 3,
  Loading: 4,
}

export const ActiveShipsPanel = memo(function ActiveShipsPanel({
  ships,
  simTime,
  onInspect,
}: {
  ships: Ship[]
  simTime: number
  onInspect: (selection: Selection) => void
}) {
  const active = ships
    .filter((ship) => ship.status !== 'Scheduled' && ship.status !== 'Completed')
    .sort((a, b) => (SHIP_ORDER[a.status] ?? 9) - (SHIP_ORDER[b.status] ?? 9))

  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        title="Active vessels"
        eyebrow={`${active.length} in port or on approach`}
        icon={ShipIcon}
        right={<Badge tone="active">{active.length}</Badge>}
      />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
        {active.length === 0 ? (
          <p className="px-4 py-8 text-center text-[11px] text-muted">No vessels in the port area.</p>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-white/[0.06]">
                <th className="hud-label px-3 py-1.5 font-semibold">Vessel</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Berth</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Status</th>
                <th className="hud-label px-3 py-1.5 text-right font-semibold">Completes</th>
              </tr>
            </thead>
            <tbody>
              {active.map((ship) => {
                const tone = shipTone(ship)
                const remaining = ship.completionAt - simTime
                return (
                  <tr
                    key={ship.id}
                    onClick={() => onInspect({ kind: 'ship', id: ship.id })}
                    className="cursor-pointer border-b border-white/[0.035] transition-colors last:border-0 hover:bg-white/[0.04]"
                  >
                                            <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={tone} pulse={ship.status === 'Loading'} />
                            <div className="min-w-0">
                              <p className="truncate text-[11.5px] text-ink">{ship.name}</p>
                              <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/60">
                                {ship.cargoTEU} TEU · {ship.priority}
                              </p>
                              {ship.status === 'Loading' ? (
                                <div className="mt-1 flex items-center gap-1.5">
                                  <Meter
                                    value={Math.min(
                                      100,
                                      Math.max(
                                        0,
                                        ((simTime - ship.loadingStart) /
                                          Math.max(1, ship.completionAt - ship.loadingStart)) *
                                          100,
                                      ),
                                    )}
                                    tone={ship.delayed ? 'warning' : 'active'}
                                    height={2}
                                    className="w-14"
                                  />
                                  <span className="font-mono text-[8px] text-muted/55">
                                    {Math.round(
                                      Math.min(
                                        100,
                                        Math.max(
                                          0,
                                          ((simTime - ship.loadingStart) /
                                            Math.max(1, ship.completionAt - ship.loadingStart)) *
                                            100,
                                        ),
                                      ),
                                    )}
                                    %
                                  </span>
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>
                    <td className="px-2 py-2 font-mono text-[10.5px] text-muted">{ship.berthId ?? '—'}</td>
                    <td className="px-2 py-2">
                      <Badge tone={tone}>{ship.status}</Badge>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <span className="font-mono text-[10.5px] text-ink/85">{formatSimClock(ship.completionAt)}</span>
                      <span className="block font-mono text-[9px] text-muted/60">
                        {remaining > 0 ? `in ${formatMinutes(remaining)}` : 'due'}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Assignments                                                        */
/* ------------------------------------------------------------------ */

export const AssignmentsPanel = memo(function AssignmentsPanel({ rows }: { rows: AssignmentRow[] }) {
  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        title="Current assignments"
        eyebrow="Gantry → vessel · tractor → driver"
        icon={Gauge}
        right={<Badge tone="inactive">{rows.length}</Badge>}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
        {rows.length === 0 ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">No active assignments.</p>
        ) : (
          <div className="space-y-1">
            {(['crane', 'vehicle'] as const).map((kind) => {
              const group = rows.filter((row) => row.kind === kind)
              if (!group.length) return null
              return (
                <div key={kind}>
                  <div className="hud-label flex items-center gap-1.5 px-1.5 pb-0.5 pt-1">
                    {kind === 'crane' ? (
                      <Construction className="h-3 w-3 text-cyan/60" strokeWidth={2} />
                    ) : (
                      <Truck className="h-3 w-3 text-positive/60" strokeWidth={2} />
                    )}
                    {kind === 'crane' ? 'Gantries' : 'Tractors'}
                    <span className="text-muted/40">{group.length}</span>
                  </div>
                  <ul className="space-y-0.5">
                    {group.map((row) => (
                      <li
                        key={row.id}
                        className="flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-white/[0.04]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-1.5">
                            <span className="font-mono text-[10.5px] text-ink">{row.resource}</span>
                            <span className="text-[9px] text-muted/50">→</span>
                            <span className="truncate text-[10.5px] text-ink/85">{row.target}</span>
                          </div>
                          <p className="truncate text-[9.5px] text-muted/65">{row.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </div>
      <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
        Scenario-assigned pairings. The explainable allocation engine and committed recommendations arrive in Phase 5.
      </p>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Dispatches                                                         */
/* ------------------------------------------------------------------ */

export const DispatchesPanel = memo(function DispatchesPanel({ rows, simTime }: { rows: DispatchRow[]; simTime: number }) {
  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        title="Upcoming dispatches"
        eyebrow="Next outbound movements"
        icon={CalendarClock}
        right={<Badge tone="active">{rows.length}</Badge>}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
        {rows.length === 0 ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">No dispatch windows queued.</p>
        ) : (
          <ul className="space-y-0.5">
            {rows.map((row) => {
              const soon = row.at - simTime
              return (
                <li key={row.id} className="flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-white/[0.04]">
                  {row.mode === 'rail' ? (
                    <Badge tone="active" className="shrink-0 px-1.5 py-0 text-[8px] tracking-[0.08em]">
                      <TrainFront className="h-2.5 w-2.5" strokeWidth={2} />
                      RAIL
                    </Badge>
                  ) : (
                    <Badge tone="inactive" className="shrink-0 px-1.5 py-0 text-[8px] tracking-[0.08em]">
                      <Truck className="h-2.5 w-2.5" strokeWidth={2} />
                      ROAD
                    </Badge>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[10px] text-ink">{row.label}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-muted">{formatSimClock(row.at)}</span>
                    </div>
                    <p className="truncate text-[9.5px] text-muted/65">{row.detail}</p>
                  </div>
                  {row.delayed ? (
                    <Tip label="Flagged delayed in the scenario">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber" />
                    </Tip>
                  ) : null}
                  <span className="shrink-0 font-mono text-[9px] text-muted/60">
                    {soon > 0 ? `+${Math.round(soon)}m` : 'now'}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
        Windows derive from container lifecycle milestones in the seeded scenario.
      </p>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Resource utilisation                                               */
/* ------------------------------------------------------------------ */

const METER_TONE: Record<ResourceMeter['tone'], 'positive' | 'active' | 'warning' | 'critical'> = {
  positive: 'positive',
  active: 'active',
  warning: 'warning',
  critical: 'critical',
}

export const ResourcePanel = memo(function ResourcePanel({ meters }: { meters: ResourceMeter[] }) {
  return (
    <Panel className="flex h-full flex-col overflow-hidden">
      <PanelHeader title="Resource utilisation" eyebrow="Live fleet and storage load" icon={Gauge} />
      <div className="space-y-2.5 px-3 pb-3 pt-1">
        {meters.map((meter) => (
          <div key={meter.key}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="text-[11px] text-ink/90">{meter.label}</span>
              <span className="font-mono text-[11px] tabular-nums text-ink">{Math.round(meter.value)}%</span>
            </div>
            <Meter value={meter.value} tone={METER_TONE[meter.tone]} height={4} />
            <p className="mt-1 truncate text-[9.5px] text-muted/65">{meter.caption}</p>
          </div>
        ))}
      </div>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Activity timeline                                                  */
/* ------------------------------------------------------------------ */

const SEVERITY_BG: Record<string, string> = {
  critical: 'bg-critical',
  warning: 'bg-amber',
  success: 'bg-positive',
  info: 'bg-cyan',
}

const SEVERITY_TEXT: Record<string, string> = {
  critical: 'text-critical',
  warning: 'text-amber',
  success: 'text-positive',
  info: 'text-cyan',
}

export const ActivityTimeline = memo(function ActivityTimeline({
  events,
  simTime,
  windowMinutes = 120,
}: {
  events: PortEvent[]
  simTime: number
  windowMinutes?: number
}) {
  const start = simTime - windowMinutes
  const visible = events.filter((event) => event.t >= start).slice(0, 14)

  return (
    <Panel className="flex h-full min-h-0 flex-col overflow-hidden">
      <PanelHeader
        title="Port activity"
        eyebrow="Last 2 simulated hours"
        icon={Radio}
        right={
          <Link to="/digital-twin" className="text-[10px] text-cyan/80 hover:underline">
            Open twin
          </Link>
        }
      />
      <div className="px-3 pt-1">
        <div className="relative h-8 rounded-md border border-white/[0.06] bg-white/[0.02]">
          <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/[0.08]" />
          {visible.map((event) => {
            const pct = ((event.t - start) / windowMinutes) * 100
            if (pct < 0 || pct > 100) return null
            return (
              <Tip
                key={`tick-${event.id}`}
                label={`${formatSimClock(event.t)} · ${event.title}`}
                align={pct > 80 ? 'end' : pct < 20 ? 'start' : 'center'}
              >
                <span
                  className={cn('absolute top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full', SEVERITY_BG[event.severity])}
                  style={{ left: `calc(${pct}% - 1px)` }}
                />
              </Tip>
            )
          })}
          <span className="absolute bottom-0.5 left-1.5 font-mono text-[8px] text-muted/50">
            {formatSimClock(start)}
          </span>
          <span className="absolute bottom-0.5 right-1.5 font-mono text-[8px] text-muted/50">
            {formatSimClock(simTime)}
          </span>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 scroll-thin">
        {visible.length === 0 ? (
          <p className="px-2 py-4 text-center text-[10.5px] text-muted">No events in this window yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {visible.slice(0, 6).map((event) => (
              <li key={event.id} className="flex gap-2 rounded-md px-1.5 py-1 hover:bg-white/[0.04]">
                <span className={cn('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', SEVERITY_BG[event.severity])} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[10.5px] text-ink/90">{event.title}</p>
                  <p className="truncate text-[9px] text-muted/60">{event.detail}</p>
                </div>
                <span className={cn('shrink-0 font-mono text-[9px]', SEVERITY_TEXT[event.severity])}>
                  {formatSimClock(event.t)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Panel>
  )
})

/* ------------------------------------------------------------------ */
/* Drivers on duty (small utility strip)                              */
/* ------------------------------------------------------------------ */

export function DriverStrip({ onDuty, absent, onBreak }: { onDuty: number; absent: number; onBreak: number }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted">
      <span className="flex items-center gap-1.5">
        <UserRound className="h-3 w-3 text-positive/80" />
        {onDuty} on duty
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full bg-amber" />
        {onBreak} on break
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full bg-critical" />
        {absent} absent
      </span>
    </div>
  )
}
