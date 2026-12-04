import { useMemo } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ArrowRight, BarChart3, FlaskConical, Gauge, Info, TrendingUp } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Badge, Button, EmptyState, Panel, PanelHeader } from '@/components/ui/Primitives'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { useAnalyticsStore } from '@/simulation/analytics'
import { useIntelligenceStore } from '@/store/useIntelligenceStore'
import { ConnectedWhatIfWorkspace } from './ConnectedWhatIfWorkspace'
import type { SimSnapshot } from '@/simulation/kpis'
import {
  buildProjections,
  buildRecoveryPlans,
  capacityCeiling,
  outcomeMetrics,
  type OutcomeMetrics,
  type Projection,
} from '@/simulation/recovery'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'
import { IntelHeading } from './Shared'

const COLOR: Record<Projection['id'], string> = {
  original: '#91A5B5',
  current: '#FF555F',
  proposed: '#26D9FF',
  alternative: '#FFC15C',
}

interface MetricDef {
  key: keyof OutcomeMetrics
  label: string
  unit: string
  digits: number
  lowerIsBetter: boolean
}

const METRICS: MetricDef[] = [
  { key: 'throughputRate', label: 'Modelled throughput', unit: 'TEU/h', digits: 0, lowerIsBetter: false },
  { key: 'turnaround', label: 'Vessel turnaround', unit: 'min', digits: 0, lowerIsBetter: true },
  { key: 'containerWait', label: 'Container wait', unit: 'min', digits: 0, lowerIsBetter: true },
  { key: 'craneUtilisation', label: 'Crane utilisation', unit: '%', digits: 0, lowerIsBetter: false },
  { key: 'occupancy', label: 'Warehouse fill', unit: '%', digits: 0, lowerIsBetter: true },
  { key: 'health', label: 'Operational health', unit: '/100', digits: 0, lowerIsBetter: false },
]

function valueOf(metrics: OutcomeMetrics | null, key: keyof OutcomeMetrics) {
  return metrics ? metrics[key] : null
}

function formatMetric(metric: MetricDef, value: number | null) {
  if (value === null) return '—'
  return `${value.toFixed(metric.digits)}${metric.unit === '%' ? '%' : ''}`
}

export function WhatIfWorkspace() {
  const appMode = useBackendStore((s) => s.appMode)
  if (appMode === 'connected') return <ConnectedWhatIfWorkspace />
  return <LocalWhatIfWorkspace />
}

function LocalWhatIfWorkspace() {
  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)
  const samples = useAnalyticsStore((s) => s.samples)

  const disruption = useIntelligenceStore((s) => s.disruption)

  const snapshot = useMemo<SimSnapshot>(
    () => ({ simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train }),
    [simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train],
  )

  const plans = useMemo(() => (disruption ? buildRecoveryPlans(snapshot, disruption) : []), [snapshot, disruption])
  const projections = useMemo(() => buildProjections(snapshot, disruption, plans), [snapshot, disruption, plans])
  const current = outcomeMetrics(snapshot)
  const ceiling = capacityCeiling(snapshot)

  const chartData = samples.slice(-60).map((sample) => ({
    t: sample.t,
    throughput: Math.round(sample.throughputTEU),
  }))

  const raceCards = projections.map((projection) => ({
    ...projection,
    headline: projection.metrics ? Math.round(projection.metrics.health) : null,
    throughput: projection.metrics ? Math.round(projection.metrics.throughputRate) : null,
    wait: projection.metrics ? Math.round(projection.metrics.containerWait) : null,
  }))

  const improvement = (() => {
    const proposed = projections.find((p) => p.id === 'proposed')?.metrics
    if (!proposed) return null
    return {
      health: proposed.health - current.health,
      throughput: proposed.throughputRate - current.throughputRate,
      wait: proposed.containerWait - current.containerWait,
    }
  })()

  if (!disruption) {
    return (
      <div className="space-y-3">
        <Panel className="overflow-hidden">
          <PanelHeader title="What-if comparison" eyebrow="Original vs disrupted vs recovery plans" icon={FlaskConical} />
          <EmptyState
            icon={FlaskConical}
            title="No disruption scenario to compare"
            description="What-if comparison needs a disrupted plan. Inject a disruption in the recovery workspace, then return here to compare the original plan, the disrupted plan and up to two recovery plans."
            action={
              <Link to="/intelligence/recovery">
                <Button size="sm" variant="primary" icon={ArrowRight}>
                  Open recovery workspace
                </Button>
              </Link>
            }
          />
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader title="Live baseline" eyebrow="Current measured state, no disruption applied" icon={Gauge} />
          <div className="grid grid-cols-2 gap-2 px-3 pb-3 pt-1.5 sm:grid-cols-3 lg:grid-cols-6">
            {METRICS.map((metric) => (
              <div key={metric.key} className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
                <p className="hud-label truncate">{metric.label}</p>
                <p className="mt-1 font-mono text-[14px] text-ink">{formatMetric(metric, valueOf(current, metric.key))}</p>
                <p className="text-[9px] text-muted/60">{metric.unit}</p>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <IntelHeading
        eyebrow="What-if lab"
        title={`Recovery comparison · ${disruption.label}`}
        right={<Badge tone="warning">simulated estimates</Badge>}
      />

      {/* 6.5 comparison table */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Plan comparison"
          eyebrow="Original plan · disrupted plan · recovery · alternative recovery"
          icon={BarChart3}
          right={<Badge tone="inactive">modelled</Badge>}
        />
        <div className="overflow-x-auto scroll-thin">
          <table className="w-full min-w-[720px] border-collapse text-left">
            <thead>
              <tr className="border-y border-white/[0.06]">
                <th className="hud-label px-3 py-1.5 font-semibold">Metric</th>
                {projections.map((projection) => (
                  <th key={projection.id} className="hud-label px-2 py-1.5 font-semibold">
                    <span className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: COLOR[projection.id] }} />
                      {projection.label}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {METRICS.map((metric) => {
                const originalValue = valueOf(projections[0].metrics, metric.key)
                const values = projections.map((projection) => valueOf(projection.metrics, metric.key))
                const max = Math.max(1, ...values.filter((value): value is number => value !== null))
                return (
                  <tr key={metric.key} className="border-b border-white/[0.035] last:border-0">
                    <td className="px-3 py-2">
                      <p className="text-[10.5px] text-ink/85">{metric.label}</p>
                      <p className="text-[9px] text-muted/55">
                        {metric.unit} · {metric.lowerIsBetter ? 'lower is better' : 'higher is better'}
                      </p>
                    </td>
                    {projections.map((projection, index) => {
                      const value = values[index]
                      const delta = value !== null && originalValue !== null ? value - originalValue : null
                      const favourable =
                        delta === null || Math.abs(delta) < 0.05 ? null : metric.lowerIsBetter ? delta < 0 : delta > 0
                      return (
                        <td key={projection.id} className="px-2 py-2">
                          <p className="font-mono text-[11px] tabular-nums text-ink">
                            {formatMetric(metric, value)}
                          </p>
                          <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.06]">
                            <div
                              className="h-full rounded-full"
                              style={{ width: `${value === null ? 0 : (value / max) * 100}%`, background: COLOR[projection.id] }}
                            />
                          </div>
                          <p
                            className={cn(
                              'mt-0.5 font-mono text-[9px]',
                              favourable === null
                                ? 'text-muted/45'
                                : favourable
                                  ? 'text-positive/80'
                                  : 'text-critical/80',
                            )}
                          >
                            {delta === null || Math.abs(delta) < 0.05
                              ? 'no change'
                              : `${delta > 0 ? '+' : '−'}${Math.abs(delta).toFixed(metric.digits)} vs original`}
                          </p>
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
          Original and disrupted columns are measured from the simulation. Recovery columns are modelled estimates: the
          existing KPI formulas re-run on the state the plan would produce. They are projections, not measured outcomes.
        </p>
      </Panel>

      <div className="grid gap-3 xl:grid-cols-12">
        {/* 6.6 Race view cards */}
        <Panel className="overflow-hidden xl:col-span-7">
          <PanelHeader title="Race view" eyebrow="Strategy comparison on the live scenario" icon={TrendingUp} />
          <div className="grid gap-2 px-3 pb-3 pt-1.5 sm:grid-cols-2">
            {raceCards.map((card) => (
              <div
                key={card.id}
                className={cn(
                  'rounded-lg border p-2.5',
                  card.id === 'proposed' ? 'border-cyan/30 bg-cyan/[0.05]' : 'border-white/[0.07] bg-white/[0.02]',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[10.5px] font-medium leading-snug text-ink/90">{card.label}</p>
                  <Badge tone={card.estimated ? 'warning' : 'inactive'} className="shrink-0 px-1.5 py-0 text-[8.5px]">
                    {card.estimated ? 'estimate' : 'measured'}
                  </Badge>
                </div>
                <div className="mt-1.5 flex items-baseline gap-1">
                  <span className="font-mono text-[20px] leading-none text-ink">{card.headline ?? '—'}</span>
                  <span className="text-[9px] text-muted/60">health</span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[9.5px] text-muted/70">
                  <span>{card.throughput ?? '—'} TEU/h modelled</span>
                  <span>{card.wait ?? '—'} min wait</span>
                </div>
                <p className="mt-1 text-[9px] leading-snug text-muted/55">{card.detail}</p>
              </div>
            ))}
          </div>
          <div className="border-t border-white/[0.05] px-3 py-2">
            <p className="text-[9px] leading-relaxed text-muted/55">
              Capacity reference for the healthy gantry fleet: <span className="font-mono text-ink/80">{Math.round(ceiling)} TEU/h</span>.
              Baseline strategy figures are the measurements captured when the disruption was injected — nothing is
              reconstructed after the fact.
            </p>
          </div>
        </Panel>

        {/* Throughput trend */}
        <Panel className="overflow-hidden xl:col-span-5">
          <PanelHeader
            title="Throughput trend"
            eyebrow="Measured cumulative TEU from the shared analytics store"
            icon={Gauge}
            right={<Badge tone={chartData.length >= 3 ? 'active' : 'inactive'}>{chartData.length} samples</Badge>}
          />
          <div className="px-2 pb-2 pt-1">
            {chartData.length >= 3 ? (
              <div className="h-[190px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 10, right: 10, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis
                      dataKey="t"
                      tick={{ fill: '#8098a9', fontSize: 9 }}
                      axisLine={false}
                      tickLine={false}
                      minTickGap={36}
                      tickFormatter={(value: number) => formatSimClock(value)}
                    />
                    <YAxis tick={{ fill: '#8098a9', fontSize: 9 }} axisLine={false} tickLine={false} width={40} />
                    <Tooltip
                      contentStyle={{ background: '#04121c', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, fontSize: 11 }}
                      labelFormatter={(value) => `SIM ${formatSimClock(Number(value))}`}
                      formatter={(value: number) => [`${value} TEU`, 'Throughput']}
                    />
                    <ReferenceLine
                      x={disruption.appliedAt}
                      stroke="#FFC15C"
                      strokeDasharray="4 4"
                      label={{ value: 'disruption', fill: '#FFC15C', fontSize: 9, position: 'insideTopRight' }}
                    />
                    <Line type="monotone" dataKey="throughput" stroke="#26D9FF" strokeWidth={1.8} dot={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={Info}
                title="Insufficient data"
                description="The analytics store samples once per simulated minute. Let the clock run for a few minutes to compare measured throughput against the modelled recovery."
              />
            )}
          </div>
          <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
            Only measured samples are plotted. Recovery strategies are not drawn as history because they have not
            happened.
          </p>
        </Panel>
      </div>

      {improvement ? (
        <Panel className="overflow-hidden">
          <PanelHeader title="Recovery performance" eyebrow="Modelled difference between the disrupted state and the recovery plan" icon={TrendingUp} />
          <div className="grid grid-cols-3 gap-2 px-3 pb-3 pt-1.5">
            {[
              { label: 'Health', value: improvement.health, unit: 'pts', good: improvement.health >= 0 },
              { label: 'Modelled throughput', value: improvement.throughput, unit: 'TEU/h', good: improvement.throughput >= 0 },
              { label: 'Container wait', value: improvement.wait, unit: 'min', good: improvement.wait <= 0 },
            ].map((row) => (
              <div key={row.label} className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
                <p className="hud-label truncate">{row.label}</p>
                <p className={cn('mt-1 font-mono text-[15px]', Math.abs(row.value) < 0.05 ? 'text-muted' : row.good ? 'text-positive' : 'text-critical')}>
                  {Math.abs(row.value) < 0.05 ? '0' : `${row.value > 0 ? '+' : '−'}${Math.abs(row.value).toFixed(0)}`}
                </p>
                <p className="text-[9px] text-muted/60">{row.unit} vs disrupted state · estimate</p>
              </div>
            ))}
          </div>
          <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
            A projection of the modelled recovery, not a performance guarantee. PortSync does not claim a measured
            improvement until the recovery has actually run and been observed.
          </p>
        </Panel>
      ) : null}

      {/* Small comparison chart: health by strategy */}
      <Panel className="overflow-hidden">
        <PanelHeader title="Operational health by strategy" eyebrow="Same six KPIs, four plans" icon={BarChart3} right={<Badge tone="warning">modelled</Badge>} />
        <div className="h-[170px] px-2 pb-2 pt-1">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={projections.map((projection) => ({
                label: projection.id === 'original' ? 'Original' : projection.id === 'current' ? 'Disrupted' : projection.id === 'proposed' ? 'Recovery' : 'Alternative',
                id: projection.id,
                health: projection.metrics ? Math.round(projection.metrics.health) : 0,
              }))}
              margin={{ top: 12, right: 8, left: -20, bottom: 0 }}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" vertical={false} />
              <XAxis dataKey="label" tick={{ fill: '#8098a9', fontSize: 9.5 }} axisLine={false} tickLine={false} />
              <YAxis domain={[0, 100]} tick={{ fill: '#8098a9', fontSize: 9 }} axisLine={false} tickLine={false} width={40} />
              <Tooltip
                contentStyle={{ background: '#04121c', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 8, fontSize: 11 }}
                formatter={(value: number) => [`${value}/100`, 'Health']}
              />
              <Bar dataKey="health" radius={[3, 3, 0, 0]} maxBarSize={64}>
                {projections.map((projection) => (
                  <Cell key={projection.id} fill={COLOR[projection.id]} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Panel>
    </div>
  )
}
