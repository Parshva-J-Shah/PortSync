import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  Anchor,
  Box,
  ClipboardList,
  Construction,
  Container as ContainerIcon,
  Download,
  Gauge,
  Hourglass,
  Info,
  Ship,
  Timer,
  Truck,
  Warehouse,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import type { ReportDataset } from '@/api/contracts'
import { useAnalyticsStore } from '@/simulation/analytics'
import {
  KPI_DEFS,
  berthOccupancyByBerth,
  computeKpis,
  craneUtilisationByEquipment,
  currentAssignments,
  formatDelta,
  formatKpi,
  operationalAlerts,
  resourceMeters,
  trendFor,
  upcomingDispatches,
  waitingHistogram,
  type KpiKey,
  type KpiValues,
  type OperationalAlert,
  type Sample,
  type SimSnapshot,
} from '@/simulation/kpis'
import { deriveInsights, type Insight } from '@/simulation/insights'
import { KpiCard, type KpiCardData, type KpiStatus } from '@/components/command-center/KpiCard'
import { InsightStrip } from '@/components/command-center/InsightStrip'
import {
  ActiveShipsPanel,
  ActivityTimeline,
  AlertsPanel,
  AssignmentsPanel,
  DispatchesPanel,
  ResourcePanel,
  type AlertActionMeta,
} from '@/components/command-center/Panels'
import { CHART_COLORS, CategoryBars, ChartPanel, LegendChip, TrendChart } from '@/components/charts/ChartKit'
import { PortScene } from '@/digital-twin/scene/PortScene'
import { Badge, Button } from '@/components/ui/Primitives'
import { SimulationClock } from '@/components/SimControls'
import { formatSimClock } from '@/utils/format'
import type { Selection } from '@/types'
import { cn } from '@/utils/math'

const KPI_ICONS: Record<KpiKey, LucideIcon> = {
  activeShips: Ship,
  availableBerths: Anchor,
  craneUtilization: Construction,
  availableVehicles: Truck,
  throughputTEU: ContainerIcon,
  avgTurnaround: Timer,
  avgContainerWait: Hourglass,
  warehouseOccupancy: Warehouse,
  fleetAvailability: Gauge,
  healthScore: Activity,
}

function SectionHeading({ label, hint }: { label: string; hint: string }) {
  return (
    <div className="mt-4 flex items-center gap-2.5 pb-2">
      <span className="hud-label text-ink/65">{label}</span>
      <span className="h-px flex-1 bg-white/[0.07]" />
      <span className="hidden text-[9px] uppercase tracking-[0.14em] text-muted/45 sm:block">{hint}</span>
    </div>
  )
}

const REPORT_DATASETS: Array<{ key: ReportDataset; label: string }> = [
  { key: 'vessels', label: 'Vessels CSV' },
  { key: 'allocations', label: 'Allocations CSV' },
  { key: 'disruptions', label: 'Disruptions CSV' },
  { key: 'recovery', label: 'Recovery CSV' },
  { key: 'containers', label: 'Containers CSV' },
  { key: 'metrics', label: 'Metrics CSV' },
]

function inferEntityKind(entityId?: string | null): OperationalAlert['entityKind'] {
  if (!entityId) return undefined
  if (entityId.startsWith('SH-')) return 'ship'
  if (entityId.startsWith('C-')) return 'crane'
  if (entityId.startsWith('V-')) return 'truck'
  if (entityId.startsWith('WH-')) return 'warehouse'
  return undefined
}

export default function CommandCenterPage() {
  const navigate = useNavigate()
  const [csvBusy, setCsvBusy] = useState<ReportDataset | null>(null)
  const [csvError, setCsvError] = useState<string | null>(null)

  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)
  const events = usePortStore((s) => s.events)
  const focusObject = usePortStore((s) => s.focusObject)

  const localSamples = useAnalyticsStore((s) => s.samples)
  const accrual = useAnalyticsStore((s) => s.accrual)

  const appMode = useBackendStore((s) => s.appMode)
  const analytics = useBackendStore((s) => s.analytics)
  const alertsData = useBackendStore((s) => s.alertsData)
  const acknowledgeAlert = useBackendStore((s) => s.acknowledgeAlert)
  const resolveAlert = useBackendStore((s) => s.resolveAlert)
  const downloadCsvReport = useBackendStore((s) => s.downloadCsvReport)
  const isConnected = appMode === 'connected'

  useEffect(() => {
    if (!isConnected) return
    void useBackendStore.getState().refreshTelemetry({ includeAnalytics: true })
    const timer = window.setInterval(() => {
      void useBackendStore.getState().refreshTelemetry({ includeAnalytics: true, minIntervalMs: 3500 })
    }, 4000)
    return () => window.clearInterval(timer)
  }, [isConnected])

  const snapshot: SimSnapshot = useMemo(
    () => ({ simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train }),
    [simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train],
  )

  const localKpis = computeKpis(snapshot, accrual)
  const kpis: KpiValues = useMemo(() => {
    if (!isConnected || !analytics?.currentKpis) return localKpis
    const ck = analytics.currentKpis as unknown as Record<string, unknown>
    const num = (k: string, alt?: string, fb = 0) => Number(ck[k] ?? (alt ? ck[alt] : undefined) ?? fb)
    return {
      activeShips: num('activeShips', undefined, localKpis.activeShips),
      availableBerths: num('availableBerths', undefined, localKpis.availableBerths),
      craneUtilization: num('craneUtilization', undefined, localKpis.craneUtilization),
      availableVehicles: num('availableVehicles', undefined, localKpis.availableVehicles),
      throughputTEU: num('throughputTEU', 'throughputTeu', localKpis.throughputTEU),
      avgTurnaround: num('avgTurnaround', undefined, localKpis.avgTurnaround),
      avgContainerWait: num('avgContainerWait', undefined, localKpis.avgContainerWait),
      warehouseOccupancy: num('warehouseOccupancy', undefined, localKpis.warehouseOccupancy),
      fleetAvailability: num('fleetAvailability', undefined, localKpis.fleetAvailability),
      healthScore: num('healthScore', undefined, localKpis.healthScore),
    }
  }, [isConnected, analytics, localKpis])

  const samples: Sample[] = useMemo(() => {
    if (!isConnected) return localSamples
    if (!analytics || analytics.insufficientData) return []
    const ck = analytics.currentKpis as unknown as Record<string, unknown>
    return analytics.throughputOverTime.map((tp, idx) => {
      const ut = analytics.utilizationTimeSeries[idx]
      return {
        t: tp.t,
        activeShips: Number(ck.activeShips ?? 0),
        availableBerths: Number(ck.availableBerths ?? 0),
        craneUtilization: ut?.craneUtilizationPct ?? 0,
        availableVehicles: Number(ck.availableVehicles ?? 0),
        throughputTEU: Number(tp.throughputTEU ?? tp.throughputTeu ?? 0),
        avgTurnaround: tp.avgTurnaroundMin,
        avgContainerWait: tp.avgContainerWaitMin,
        warehouseOccupancy: ut?.warehouseOccupancyPct ?? 0,
        fleetAvailability: Number(ck.fleetAvailability ?? 0),
        healthScore: ut?.healthScore ?? 0,
        vehicleUtilization: ut?.vehicleUtilizationPct ?? 0,
        dockOccupancy: ut?.dockOccupancyPct ?? 0,
      }
    })
  }, [isConnected, analytics, localSamples])

  const { alerts, alertActionMeta } = useMemo(() => {
    if (!isConnected || !alertsData) {
      return { alerts: operationalAlerts(snapshot), alertActionMeta: undefined }
    }
    const meta: Record<string, AlertActionMeta> = {}
    const mapped: OperationalAlert[] = alertsData.alerts
      .filter((a) => !a.resolved)
      .map((a) => {
        meta[a.id] = {
          acknowledged: a.acknowledged,
          resolved: a.resolved,
          occurrenceCount: a.occurrenceCount,
          backendSeverity: a.severity,
          onAck: () => void acknowledgeAlert(a.id),
          onResolve: () => void resolveAlert(a.id),
        }
        return {
          id: a.id,
          severity: a.severity === 'critical' ? 'critical' : 'warning',
          title: a.title,
          detail: a.message,
          entityId: a.entityId ?? undefined,
          entityKind: inferEntityKind(a.entityId),
        }
      })
    return { alerts: mapped, alertActionMeta: meta }
    // When connected, alerts come exclusively from alertsData so simTime/entity ticks do not rebuild closures.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, alertsData, isConnected ? null : snapshot, acknowledgeAlert, resolveAlert])

  const insights = useMemo(() => deriveInsights(snapshot, accrual), [snapshot, accrual])

  const hotSheds = useMemo(
    () =>
      warehouses.filter(
        (warehouse) => (warehouse.occupancyTEU / warehouse.capacityTEU) * 100 >= warehouse.congestionThreshold,
      ),
    [warehouses],
  )
  const delayedVessels = useMemo(() => ships.filter((ship) => ship.status === 'Delayed').length, [ships])
  const criticalAlerts = useMemo(
    () => alerts.filter((alert) => alert.severity === 'critical').length,
    [alerts],
  )

  const kpiCards: KpiCardData[] = useMemo(() => {
    const kpiStatus: Partial<Record<KpiKey, KpiStatus>> = {
      activeShips: delayedVessels ? 'warning' : null,
      availableBerths:
        kpis.availableBerths === 0 ? 'critical' : kpis.availableBerths <= 1 ? 'warning' : 'positive',
      warehouseOccupancy: hotSheds.length
        ? hotSheds.some((shed) => (shed.occupancyTEU / shed.capacityTEU) * 100 >= 95)
          ? 'critical'
          : 'warning'
        : 'positive',
    }
    return KPI_DEFS.map((def) => {
      const value = kpis[def.key]
      const { display, unit } = formatKpi(def.key, value)
      const trend = trendFor(samples, def.key)
      return {
        key: def.key,
        label: def.label,
        short: def.short,
        tooltip: def.tooltip,
        display,
        unit,
        series: samples.map((sample) => sample[def.key]),
        trend,
        deltaLabel: trend ? formatDelta(def.key, trend.delta) : '—',
        icon: KPI_ICONS[def.key],
        lowerIsBetter: def.lowerIsBetter,
        status: kpiStatus[def.key] ?? null,
      }
    })
  }, [kpis, samples, delayedVessels, hotSheds])

  const assignments = useMemo(() => currentAssignments(snapshot), [snapshot])
  const dispatches = useMemo(() => upcomingDispatches(snapshot), [snapshot])
  const meters = useMemo(() => resourceMeters(snapshot, accrual), [snapshot, accrual])

  // Chart inputs are recomputed only when their underlying data can change,
  // so Recharts does not re-render at simulation tick rate.
  const craneSignature = cranes.map((crane) => `${crane.id}:${crane.status}:${crane.utilization}`).join('|')
  const craneData = useMemo(() => {
    if (isConnected && analytics?.resourceUtilization.cranes.length) {
      return analytics.resourceUtilization.cranes.map((row) => {
        const id = String(row.craneId ?? '')
        const berthId = String(row.berthId ?? '')
        const status = String(row.status ?? '')
        const value = Number(row.utilization ?? 0)
        const tone: 'active' | 'warning' | 'critical' | 'inactive' =
          status === 'Failed'
            ? 'critical'
            : status === 'Maintenance'
              ? 'warning'
              : value > 0
                ? 'active'
                : 'inactive'
        return { id, label: `${id} · ${berthId}`, value, tone }
      })
    }
    return craneUtilisationByEquipment(snapshot, accrual)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, analytics, accrual, craneSignature])

  const berthSignature = berths.map((berth) => `${berth.id}:${berth.status}`).join('|')
  const berthData = useMemo(
    () => berthOccupancyByBerth(snapshot, accrual),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accrual, berthSignature],
  )

  const waitKey = Math.floor(simTime / 5)
  const waitData = useMemo(
    () => waitingHistogram(snapshot).map((bucket) => ({ label: bucket.range, value: bucket.count })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [waitKey],
  )
  const waitMax = Math.max(6, ...waitData.map((bucket) => bucket.value))

  const throughputSeries = useMemo(
    () => samples.map((sample) => ({ t: sample.t, throughputTEU: sample.throughputTEU })),
    [samples],
  )
  const turnaroundSeries = useMemo(
    () => samples.map((sample) => ({ t: sample.t, avgTurnaround: sample.avgTurnaround })),
    [samples],
  )
  const vehicleSeries = useMemo(
    () => samples.map((sample) => ({ t: sample.t, vehicleUtilization: sample.vehicleUtilization })),
    [samples],
  )

  const inspect = useCallback(
    (selection: Selection) => {
      focusObject(selection)
      navigate('/digital-twin')
    },
    [focusObject, navigate],
  )

  const openInsight = useCallback(
    (insight: Insight) => {
      const link = insight.link
      if (!link) return
      if (link.kind === 'ship') {
        navigate('/operations/ships')
        return
      }
      if (link.kind === 'container') {
        navigate('/operations/tracking')
        return
      }
      if (link.kind === 'warehouse') {
        navigate('/operations/warehouse')
        return
      }
      inspect({ kind: link.kind, id: link.id })
    },
    [navigate, inspect],
  )

  const activeVessels = ships.filter((ship) =>
    ['Approaching', 'Arrived', 'Berthed', 'Loading', 'Delayed'].includes(ship.status),
  ).length

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden scroll-thin">
      <div className="mx-auto w-full max-w-[1760px] px-3 pb-8 pt-4 sm:px-4 lg:px-5">
        {/* Page header ------------------------------------------------ */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="label-chip border-cyan/25 bg-cyan/[0.07] text-cyan/90">Command centre</span>
              <Badge tone="warning" pulse className="px-2 py-1 text-[9px]">
                {isConnected ? 'Simulated data · backend synced' : 'Simulated data — live updating demonstration'}
              </Badge>
            </div>
            <h1 className="mt-2.5 text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[26px]">
              Port operations overview
            </h1>
            <p className="mt-1.5 max-w-[660px] text-[11.5px] leading-relaxed text-muted sm:text-[12px]">
              Every figure is derived from the seeded scenario engine — no live port feed is connected. Utilisation
              and throughput accrue from observation since simulation start; history is sampled once per simulated
              minute.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
              <SimulationClock compact />
              <span className="h-6 w-px bg-white/10" />
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">
                  {isConnected ? (analytics?.sampleCount ?? samples.length) : samples.length}
                </div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Samples</div>
              </div>
              <span className="h-6 w-px bg-white/10" />
              <div className="flex items-center gap-1.5">
                <AlertTriangle
                  className={cn('h-3.5 w-3.5', criticalAlerts ? 'text-critical' : 'text-muted/45')}
                  strokeWidth={2}
                />
                <div className="leading-none">
                  <div
                    className={cn(
                      'font-mono text-[11px]',
                      criticalAlerts ? 'text-critical' : 'text-ink',
                    )}
                  >
                    {alerts.length}
                  </div>
                  <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Alerts</div>
                </div>
              </div>
              <span className="h-6 w-px bg-white/10" />
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{activeVessels}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Vessels</div>
              </div>
            </div>
            <Link to="/operations">
              <Button variant="secondary" size="sm" icon={ClipboardList}>
                Operations
              </Button>
            </Link>
            <Link to="/digital-twin">
              <Button variant="primary" size="sm" icon={Box}>
                Open twin
              </Button>
            </Link>
          </div>
        </div>

        {/* KPI band -------------------------------------------------- */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-8 xl:grid-cols-10">
          {kpiCards.map((card) => (
            <div key={card.key} className="min-w-0 lg:col-span-2">
              <KpiCard data={card} />
            </div>
          ))}
        </div>

        {/* Operational intelligence ---------------------------------- */}
        <div className="mt-3">
          <InsightStrip insights={insights} onOpen={openInsight} />
        </div>

        {/* Preview + alerts ------------------------------------------ */}
        <div className="mt-3 grid gap-3 xl:grid-cols-12">
          <div className="xl:col-span-8">
            <div className="panel relative h-[320px] overflow-hidden sm:h-[380px] xl:h-[420px]">
              <div className="pointer-events-none absolute inset-0">
                <PortScene variant="preview" />
              </div>
              <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-[#04121c]/92 via-[#04121c]/35 to-transparent" />
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#04121c]/95 via-[#04121c]/40 to-transparent" />

              <div className="pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-3 p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="relative flex h-1.5 w-1.5">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-positive opacity-70" />
                      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-positive" />
                    </span>
                    <span className="hud-label text-ink/80">Digital twin · live</span>
                  </div>
                  <p className="mt-1 text-[12.5px] font-medium text-ink">Berth, gantry and yard state</p>
                </div>
                <div className="pointer-events-auto">
                  <Link to="/digital-twin">
                    <Button size="xs" variant="secondary">
                      Inspect objects
                    </Button>
                  </Link>
                </div>
              </div>

              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-x-4 gap-y-1 p-4 text-[10px] text-muted">
                <span className="flex items-center gap-1.5">
                  <Ship className="h-3 w-3 text-cyan/80" />
                  {activeVessels} vessels active
                </span>
                <span className="flex items-center gap-1.5">
                  <Construction className="h-3 w-3 text-cyan/80" />
                  {cranes.filter((c) => c.status === 'Working').length}/{cranes.length} gantries engaged
                </span>
                <span className="flex items-center gap-1.5">
                  <Truck className="h-3 w-3 text-cyan/80" />
                  {trucks.filter((t) => ['Assigned', 'Loading', 'In Transit'].includes(t.status)).length} tractors moving
                </span>
                <span className="ml-auto hidden font-mono text-[9px] uppercase tracking-[0.14em] text-muted/50 sm:block">
                  Sim {formatSimClock(simTime)}
                </span>
              </div>
            </div>
          </div>

          <div className="xl:col-span-4">
            <div className="h-[320px] sm:h-[380px] xl:h-[420px]">
              <AlertsPanel
                alerts={alerts}
                onInspect={inspect}
                actionMeta={alertActionMeta}
                footerText={
                  isConnected && alertsData
                    ? `Backend alert log · ${alertsData.counts.unresolvedTotal} unresolved (${alertsData.counts.unacknowledgedTotal} unacknowledged) · Simulated`
                    : undefined
                }
              />
            </div>
          </div>
        </div>

        {/* Analytics ------------------------------------------------- */}
        <SectionHeading label="Analytics" hint="Sampled once per simulated minute · six-hour window" />

        {isConnected && analytics?.insufficientData ? (
          <div className="mb-3 rounded-xl border border-amber/25 bg-amber/[0.06] px-3.5 py-2 text-[11px] text-amber/90">
            <span className="font-semibold">Insufficient analytics history: </span>
            {analytics.insufficientDataReason ?? 'Run or step the simulation to record at least 2 backend samples.'}
          </div>
        ) : null}

        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-12">
          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-4"
            title="Ship turnaround trend"
            eyebrow="Berth to cargo completion"
            legend={<LegendChip color={CHART_COLORS.amber} label="minutes" />}
            footnote="Mean across vessels completed in this session. Flat sections mean no vessel completed in that interval."
          >
            <TrendChart
              data={turnaroundSeries}
              dataKey="avgTurnaround"
              color={CHART_COLORS.amber}
              unit=" min"
              height="100%"
            />
          </ChartPanel>

          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-4"
            title="Container throughput"
            eyebrow="Cumulative modelled moves × 2 TEU"
            legend={<LegendChip color={CHART_COLORS.cyan} label="TEU" />}
            footnote="Engaged gantries contribute 0.9 modelled moves per simulated minute."
          >
            <TrendChart
              data={throughputSeries}
              dataKey="throughputTEU"
              color={CHART_COLORS.cyan}
              kind="area"
              unit=" TEU"
              height="100%"
            />
          </ChartPanel>

          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-4"
            title="Vehicle utilisation"
            eyebrow="Tractors assigned, loading or in transit"
            legend={<LegendChip color={CHART_COLORS.positive} label="% of fleet" />}
            footnote="Share of the 12-vehicle fleet doing active work. Workshop vehicles are excluded from moving states."
          >
            <TrendChart
              data={vehicleSeries}
              dataKey="vehicleUtilization"
              color={CHART_COLORS.positive}
              unit="%"
              digits={0}
              yDomain={[0, 100]}
              height="100%"
            />
          </ChartPanel>

          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-6"
            title="Crane utilisation by equipment"
            eyebrow="Observed gantry-minutes in a hoist cycle"
            legend={<LegendChip color={CHART_COLORS.cyan} label="% engaged" />}
            footnote="Failed and maintenance gantries are excluded from observed time; they remain listed for context."
          >
            <CategoryBars data={craneData} vertical labelWidth={70} height="100%" />
          </ChartPanel>

          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-3"
            title="Dock occupancy"
            eyebrow="Berth-minutes occupied"
            legend={<LegendChip color={CHART_COLORS.cyan} label="% of time" />}
            footnote="Occupied share per berth since simulation start."
          >
            <CategoryBars data={berthData} height="100%" />
          </ChartPanel>

          <ChartPanel
            className="min-w-0 h-[258px] xl:col-span-3"
            title="Container waiting distribution"
            eyebrow="Tracked boxes by wait band"
            legend={<LegendChip color={CHART_COLORS.ocean} label="boxes" />}
            footnote="Queue measured from the vessel's cargo-operation start to the box's own transfer start; boxes still queued count to date."
          >
            <CategoryBars
              data={waitData}
              unit=" boxes"
              domain={[0, waitMax]}
              height="100%"
              color={CHART_COLORS.ocean}
            />
          </ChartPanel>
        </div>

        {/* Operational lists ---------------------------------------- */}
        <SectionHeading label="Live operations" hint="Click a row to inspect the object in the twin" />

        <div className="grid gap-3 xl:grid-cols-12">
          <div className="min-h-[300px] xl:col-span-5">
            <ActiveShipsPanel ships={ships} simTime={simTime} onInspect={inspect} />
          </div>
          <div className="min-h-[300px] xl:col-span-4">
            <AssignmentsPanel rows={assignments} />
          </div>
          <div className="min-h-[300px] xl:col-span-3">
            <DispatchesPanel rows={dispatches} simTime={simTime} />
          </div>
        </div>

        {/* Activity + resources -------------------------------------- */}
        <div className="mt-3 grid gap-3 xl:grid-cols-12">
          <div className="min-h-[300px] xl:col-span-7">
            <ActivityTimeline events={events} simTime={simTime} />
          </div>
          <div className="xl:col-span-5">
            <ResourcePanel meters={meters} />
          </div>
        </div>

        {/* CSV Exports & Footer note --------------------------------- */}
        {isConnected ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Download className="h-3.5 w-3.5 text-cyan" />
              <span className="text-[11px] font-medium text-ink">Operational CSV Exports</span>
              <span className="text-[10px] text-muted">Backend SQLite &amp; SimPy logs (simulated)</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {REPORT_DATASETS.map((ds) => (
                <button
                  key={ds.key}
                  type="button"
                  disabled={csvBusy !== null}
                  onClick={() => {
                    setCsvError(null)
                    setCsvBusy(ds.key)
                    void downloadCsvReport(ds.key)
                      .catch((err: unknown) => {
                        setCsvError(err instanceof Error ? err.message : 'Export failed')
                      })
                      .finally(() => setCsvBusy(null))
                  }}
                  className="rounded-md border border-white/12 bg-white/[0.04] px-2 py-1 font-mono text-[9.5px] uppercase tracking-[0.08em] text-ink/90 transition-colors hover:border-cyan/40 hover:text-cyan disabled:opacity-50"
                >
                  {csvBusy === ds.key ? 'Exporting…' : ds.label}
                </button>
              ))}
            </div>
            {csvError ? <p className="w-full text-[10px] text-critical">{csvError}</p> : null}
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-start gap-2 rounded-xl border border-amber/20 bg-amber/[0.05] px-3.5 py-2.5">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber/80" strokeWidth={2} />
          <p className="flex-1 text-[10px] leading-relaxed text-muted">
            <span className="font-medium text-amber/90">Simulated demonstration. </span>
            {isConnected ? (
              <>
                Connected to PortSync FastAPI / SimPy backend. Telemetry, alerts, turnaround trends, and CSV exports
                are computed from seeded simulation state ({hotSheds.length} of {warehouses.length} sheds above
                congestion threshold; {alerts.length} unresolved alerts) — no live AIS, GPS, RFID, or IoT feeds are
                connected.
              </>
            ) : (
              <>
                KPIs are computed from the local seeded scenario, not from a real port. {hotSheds.length} of{' '}
                {warehouses.length} sheds above their congestion threshold; {alerts.length} open alerts.
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  )
}
