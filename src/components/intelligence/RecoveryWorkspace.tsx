import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  CloudLightning,
  Gauge,
  Radar,
  RotateCcw,
  ShieldCheck,
  Ship,
  Tractor,
  UserRound,
  Warehouse,
  Waves,
  XCircle,
  Zap,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import {
  Badge,
  Button,
  EmptyState,
  Meter,
  Panel,
  PanelHeader,
  StatusDot,
} from '@/components/ui/Primitives'
import { SelectField } from '@/components/operations/Shared'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { useAnalyticsStore } from '@/simulation/analytics'
import { STAGE_LABEL, useIntelligenceStore } from '@/store/useIntelligenceStore'
import { ConnectedRecoveryWorkspace } from './ConnectedRecoveryWorkspace'
import { computeKpis, type SimSnapshot } from '@/simulation/kpis'
import {
  DISRUPTIONS,
  DISRUPTION_BY_KIND,
  analyseImpact,
  buildRecoveryPlans,
  buildRipple,
  formatFeasibility,
  type DisruptionType,
  type RecoveryAction,
  type RecoveryPlan,
} from '@/simulation/recovery'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'
import { Callout, ConfirmDialog, StatRow } from './Shared'

const DISRUPTION_ICON: Record<DisruptionType, typeof Gauge> = {
  crane_failure: Gauge,
  tractor_breakdown: Tractor,
  driver_unavailable: UserRound,
  berth_unavailable: Waves,
  vessel_delay: Ship,
  warehouse_overflow: Warehouse,
  dispatch_delay: ArrowRight,
  severe_weather: CloudLightning,
}

type Flash = { tone: 'positive' | 'critical'; message: string } | null

const STAGES = ['detected', 'analyzed', 'recommended', 'approved', 'executed', 'stabilized'] as const

export function RecoveryWorkspace() {
  const appMode = useBackendStore((s) => s.appMode)
  if (appMode === 'connected') return <ConnectedRecoveryWorkspace />
  return <LocalRecoveryWorkspace />
}

function LocalRecoveryWorkspace() {
  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)

  const setCraneFailed = usePortStore((s) => s.setCraneFailed)
  const setTruckMaintenance = usePortStore((s) => s.setTruckMaintenance)
  const setDriverStatus = usePortStore((s) => s.setDriverStatus)
  const setBerthStatus = usePortStore((s) => s.setBerthStatus)
  const delayVessel = usePortStore((s) => s.delayVessel)
  const releaseShip = usePortStore((s) => s.releaseShip)
  const assignDriver = usePortStore((s) => s.assignDriver)
  const reassignBerth = usePortStore((s) => s.reassignBerth)
  const pushEvent = usePortStore((s) => s.pushEvent)

  const disruption = useIntelligenceStore((s) => s.disruption)
  const timeline = useIntelligenceStore((s) => s.timeline)
  const approvedPlanId = useIntelligenceStore((s) => s.approvedPlanId)
  const executedPlanId = useIntelligenceStore((s) => s.executedPlanId)
  const autoMode = useIntelligenceStore((s) => s.autoMode)
  const applyDisruption = useIntelligenceStore((s) => s.applyDisruption)
  const approvePlan = useIntelligenceStore((s) => s.approvePlan)
  const markExecuted = useIntelligenceStore((s) => s.markExecuted)
  const markStabilized = useIntelligenceStore((s) => s.markStabilized)
  const setAutoMode = useIntelligenceStore((s) => s.setAutoMode)
  const clearDisruption = useIntelligenceStore((s) => s.clearDisruption)
  const logRecovery = useIntelligenceStore((s) => s.logRecovery)

  const snapshot = useMemo<SimSnapshot>(
    () => ({ simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train }),
    [simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train],
  )

  const [kind, setKind] = useState<DisruptionType>('crane_failure')
  const [targetId, setTargetId] = useState<string>('')
  const [minutes, setMinutes] = useState(30)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [pendingPlan, setPendingPlan] = useState<RecoveryPlan | null>(null)
  const [autoOpen, setAutoOpen] = useState(false)
  const [flash, setFlash] = useState<Flash>(null)
  const autoTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (autoTimerRef.current !== null) {
        window.clearTimeout(autoTimerRef.current)
      }
    }
  }, [])

  const spec = DISRUPTION_BY_KIND[kind]

  const targets = useMemo(() => {
    switch (spec.targetKind) {
      case 'crane':
        return cranes.map((c) => ({ value: c.id, label: `${c.id} · ${c.berthId} · ${c.status.toLowerCase()}` }))
      case 'truck':
        return trucks.map((t) => ({ value: t.id, label: `${t.id} · ${t.plate} · ${t.status.toLowerCase()}` }))
      case 'driver':
        return drivers.map((d) => ({ value: d.id, label: `${d.name} · ${d.status.toLowerCase()}` }))
      case 'berth':
        return berths.map((b) => ({ value: b.id, label: `${b.id} · ${b.name} · ${b.status.toLowerCase()}` }))
      case 'ship':
        return ships
          .filter((s) => s.status !== 'Completed')
          .map((s) => ({ value: s.id, label: `${s.name} · ${s.status.toLowerCase()}` }))
      case 'warehouse':
        return warehouses.map((w) => ({ value: w.id, label: `${w.id} · ${w.name}` }))
      default:
        return []
    }
  }, [spec.targetKind, cranes, trucks, drivers, berths, ships, warehouses])

  const effectiveTarget = targets.some((row) => row.value === targetId) ? targetId : targets[0]?.value ?? ''

  const impact = useMemo(() => (disruption ? analyseImpact(snapshot, disruption) : null), [snapshot, disruption])
  const plans = useMemo(() => (disruption ? buildRecoveryPlans(snapshot, disruption) : []), [snapshot, disruption])
  const ripple = useMemo(() => (disruption && impact ? buildRipple(disruption, impact) : []), [disruption, impact])

  /** Is the injected failure still present in live state? */
  const outstanding = useMemo(() => {
    if (!disruption) return false
    const id = disruption.targetId
    switch (disruption.kind) {
      case 'crane_failure':
        return cranes.some((c) => c.id === id && c.failed)
      case 'tractor_breakdown':
        return trucks.some((t) => t.id === id && t.maintenance)
      case 'driver_unavailable': {
        const driverOut = drivers.some((d) => d.id === id && d.status !== 'On Duty')
        const truckUncovered = disruption.affectedTruckId
          ? trucks.some((t) => t.id === disruption.affectedTruckId && !t.maintenance && !t.driverId)
          : false
        return driverOut && truckUncovered
      }
      case 'berth_unavailable':
        return berths.some((b) => b.id === id && (b.status === 'Unavailable' || b.status === 'Maintenance'))
      case 'vessel_delay':
        return ships.some((s) => s.id === id && s.status === 'Delayed')
      default:
        return false
    }
  }, [disruption, cranes, trucks, drivers, berths, ships])

  useEffect(() => {
    if (!disruption || !executedPlanId) return
    if (outstanding) return
    markStabilized(simTime)
  }, [disruption, executedPlanId, outstanding, simTime, markStabilized])

  useEffect(() => {
    if (!disruption) return
    if (plans.length) logRecovery('recommended', disruption.appliedAt, `${plans.length} recovery options evaluated.`)
  }, [disruption, plans.length, logRecovery])

  const executeAction = (action: RecoveryAction) => {
    switch (action.kind) {
      case 'repairCrane':
        if (action.craneId) setCraneFailed(action.craneId, false)
        break
      case 'returnTruck':
        if (action.truckId) setTruckMaintenance(action.truckId, false)
        break
      case 'assignDriver':
        if (action.truckId) assignDriver(action.truckId, action.driverId ?? null)
        break
      case 'reassignBerth':
        if (action.shipId && action.berthId) reassignBerth(action.shipId, action.berthId)
        break
      case 'reopenBerth':
        if (action.berthId) setBerthStatus(action.berthId, 'Available')
        break
      case 'releaseHold':
        if (action.shipId) releaseShip(action.shipId)
        break
      case 'holdArrivals':
        usePortStore
          .getState()
          .ships.filter((ship) => ship.status === 'Approaching')
          .forEach((ship) => delayVessel(ship.id, action.minutes ?? 20))
        break
      default:
        pushEvent({
          t: usePortStore.getState().simTime,
          category: 'system',
          severity: 'info',
          title: `Recovery decision recorded · ${useIntelligenceStore.getState().disruption?.label ?? 'disruption'}`,
          detail: `${action.label} — recorded against the live clock. No entity field is enforced for this action.`,
        })
        break
    }
  }

  const verifyActionApplied = (action: RecoveryAction): boolean => {
    const post = usePortStore.getState()
    switch (action.kind) {
      case 'repairCrane':
        return !post.cranes.find((c) => c.id === action.craneId)?.failed
      case 'returnTruck':
        return !post.trucks.find((t) => t.id === action.truckId)?.maintenance
      case 'assignDriver':
        return post.trucks.find((t) => t.id === action.truckId)?.driverId === (action.driverId ?? null)
      case 'reassignBerth':
        return post.ships.find((s) => s.id === action.shipId)?.berthId === action.berthId
      case 'reopenBerth': {
        const b = post.berths.find((x) => x.id === action.berthId)
        return Boolean(b && b.status !== 'Unavailable' && b.status !== 'Maintenance')
      }
      case 'releaseHold':
        return post.ships.find((s) => s.id === action.shipId)?.status !== 'Delayed'
      case 'holdArrivals':
      case 'record':
      default:
        return true
    }
  }

  const executePlan = (plan: RecoveryPlan, mode: 'manual' | 'automatic') => {
    const pre = usePortStore.getState()
    const rollbackState = {
      ships: pre.ships,
      berths: pre.berths,
      cranes: pre.cranes,
      trucks: pre.trucks,
      drivers: pre.drivers,
    }
    const hasStateAction = plan.actions.some((action) => action.kind !== 'record')
    let failedAction: RecoveryAction | null = null

    for (const action of plan.actions) {
      executeAction(action)
      if (!verifyActionApplied(action)) {
        failedAction = action
        break
      }
    }

    const nowT = usePortStore.getState().simTime
    if (failedAction) {
      usePortStore.setState(rollbackState)
      pushEvent({
        t: nowT,
        category: 'system',
        severity: 'critical',
        title: `Recovery rolled back · ${plan.title}`,
        detail: `Action "${failedAction.label}" failed live feasibility validation; pre-execution state restored.`,
      })
      setFlash({
        tone: 'critical',
        message: `Recovery rolled back: "${failedAction.label}" could not be validated against the current state.`,
      })
      setPendingPlan(null)
      return
    }

    approvePlan(plan, nowT)
    markExecuted(plan, nowT)
    setFlash({
      tone: 'positive',
      message: !hasStateAction
        ? `Advisory recovery decision recorded: ${plan.title} (no entity fields modified).`
        : mode === 'automatic'
          ? `Automatic recovery applied: ${plan.title}. Every action is logged in the recovery timeline.`
          : `Recovery executed: ${plan.title}.`,
    })
    if (mode === 'automatic') {
      pushEvent({
        t: nowT,
        category: 'system',
        severity: 'warning',
        title: `Automatic recovery · ${plan.title}`,
        detail: `Armed auto-recovery ${hasStateAction ? 'executed' : 'recorded'} ${plan.actions.length} action${plan.actions.length === 1 ? '' : 's'} after a simulated disruption. Operator-armed mode, fully logged.`,
      })
    }
    setPendingPlan(null)
  }

  const inject = () => {
    if (!disruption && !effectiveTarget && spec.targetKind !== 'none') return
    const target = spec.targetKind === 'none' ? null : effectiveTarget
    if (disruption && disruption.kind === kind && disruption.targetId === target) {
      setConfirmOpen(false)
      setFlash({
        tone: 'critical',
        message: `${spec.label}${target ? ` (${target})` : ''} is already active. Execute a recovery plan or clear the disruption before injecting again.`,
      })
      return
    }

    const baseline = computeKpis(snapshot, useAnalyticsStore.getState().accrual)
    const affectedTruckId =
      kind === 'driver_unavailable' && target
        ? drivers.find((d) => d.id === target)?.assignedVehicleId ?? null
        : null

    switch (kind) {
      case 'crane_failure':
        if (target) setCraneFailed(target, true)
        break
      case 'tractor_breakdown':
        if (target) setTruckMaintenance(target, true)
        break
      case 'driver_unavailable':
        if (target) setDriverStatus(target, 'Absent')
        break
      case 'berth_unavailable':
        if (target) setBerthStatus(target, 'Unavailable')
        break
      case 'vessel_delay':
        if (target) delayVessel(target, minutes)
        break
      default:
        pushEvent({
          t: simTime,
          category: 'system',
          severity: 'warning',
          title: `Simulated disruption · ${spec.label}`,
          detail: `${spec.summary}${target ? ` Target ${target}.` : ''} No entity field is mutated for this scenario; impact is analysed from live state.`,
        })
        break
    }

    const record = applyDisruption({
      kind,
      targetId: target,
      affectedTruckId,
      minutes,
      at: simTime,
      baseline,
      note: spec.summary,
    })
    setConfirmOpen(false)
    setFlash({
      tone: 'positive',
      message: `${spec.label} injected. Impact, recovery options and the ripple chain are derived from the live state.`,
    })

    if (autoMode) {
      const state = usePortStore.getState()
      const next: SimSnapshot = {
        simTime: state.simTime,
        ships: state.ships,
        berths: state.berths,
        cranes: state.cranes,
        trucks: state.trucks,
        drivers: state.drivers,
        containers: state.containers,
        warehouses: state.warehouses,
        train: state.train,
      }
      const autoPlans = buildRecoveryPlans(next, record)
      if (autoPlans[0]) {
        if (autoTimerRef.current !== null) {
          window.clearTimeout(autoTimerRef.current)
        }
        autoTimerRef.current = window.setTimeout(() => {
          autoTimerRef.current = null
          if (useIntelligenceStore.getState().disruption?.id === record.id) {
            executePlan(autoPlans[0], 'automatic')
          }
        }, 400)
      }
    }
  }

  const pendingPrimary = plans[0] ?? null

  return (
    <div className="space-y-3">
      {flash ? (
        <div
          role="status"
          className={cn(
            'flex items-start gap-2 rounded-lg border px-3 py-2',
            flash.tone === 'positive' ? 'border-positive/25 bg-positive/[0.07]' : 'border-critical/25 bg-critical/[0.07]',
          )}
        >
          {flash.tone === 'positive' ? (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-positive" />
          ) : (
            <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-critical" />
          )}
          <p className="flex-1 text-[11px] leading-relaxed text-ink/85">{flash.message}</p>
          <button onClick={() => setFlash(null)} className="text-[10px] text-muted hover:text-ink">
            Dismiss
          </button>
        </div>
      ) : null}

      <div className="grid gap-3 xl:grid-cols-12">
        {/* 6.1 Disruption control */}
        <Panel className="overflow-hidden xl:col-span-5">
          <PanelHeader
            title="Disruption simulation"
            eyebrow="Injected into the live scenario · simulated"
            icon={Zap}
            right={<Badge tone="warning" pulse>simulated</Badge>}
          />
          <div className="space-y-2.5 px-3.5 pb-3 pt-2">
            <div className="grid grid-cols-2 gap-1.5">
              {DISRUPTIONS.map((entry) => {
                const Icon = DISRUPTION_ICON[entry.kind]
                const selected = entry.kind === kind
                return (
                  <button
                    key={entry.kind}
                    onClick={() => setKind(entry.kind)}
                    aria-pressed={selected}
                    className={cn(
                      'flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-left transition-colors',
                      selected
                        ? 'border-amber/40 bg-amber/[0.08]'
                        : 'border-white/[0.07] bg-white/[0.02] hover:border-white/15',
                    )}
                  >
                    <Icon className={cn('mt-[1px] h-3 w-3 shrink-0', selected ? 'text-amber' : 'text-muted/70')} strokeWidth={1.9} />
                    <span className={cn('text-[10.5px] leading-tight', selected ? 'text-ink' : 'text-muted/85')}>
                      {entry.label}
                    </span>
                  </button>
                )
              })}
            </div>

            <p className="text-[10px] leading-relaxed text-muted/70">{spec.summary}</p>

            <div className="grid grid-cols-2 gap-2">
              {spec.targetKind !== 'none' ? (
                <SelectField
                  label="Target resource"
                  value={effectiveTarget}
                  onChange={(value) => setTargetId(value)}
                  options={targets.length ? targets : [{ value: '', label: 'No eligible target' }]}
                />
              ) : (
                <div className="flex flex-col gap-1">
                  <span className="hud-label">Target</span>
                  <div className="flex h-8 items-center rounded-md border border-white/10 bg-white/[0.02] px-2 text-[11px] text-muted">
                    Whole quay
                  </div>
                </div>
              )}
              <label className="flex flex-col gap-1">
                <span className="hud-label">Severity · {minutes} min</span>
                <input
                  type="range"
                  min={5}
                  max={90}
                  step={5}
                  value={minutes}
                  onChange={(event) => setMinutes(Number(event.target.value))}
                  className="mt-2 accent-[#FFC15C]"
                  aria-label="Disruption duration in simulated minutes"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                icon={Zap}
                onClick={() => setConfirmOpen(true)}
                disabled={spec.targetKind !== 'none' && !effectiveTarget}
              >
                Simulate disruption
              </Button>
              {disruption ? (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={RotateCcw}
                  onClick={() => {
                    if (autoTimerRef.current !== null) {
                      window.clearTimeout(autoTimerRef.current)
                      autoTimerRef.current = null
                    }
                    clearDisruption()
                    setFlash(null)
                  }}
                >
                  Clear disruption
                </Button>
              ) : null}
              <span className="ml-auto text-[9px] text-muted/55">
                {autoMode ? 'auto-recovery armed' : 'advisory mode'}
              </span>
            </div>
          </div>
        </Panel>

        {/* 6.2 Impact */}
        <Panel className="overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Impact analysis"
            eyebrow={impact ? impact.headline : 'No disruption in progress'}
            icon={Radar}
            right={
              impact ? (
                <Badge tone={impact.bottlenecks.some((b) => b.severity === 'critical') ? 'critical' : 'warning'}>
                  {impact.bottlenecks.length} bottleneck{impact.bottlenecks.length === 1 ? '' : 's'}
                </Badge>
              ) : (
                <Badge tone="positive">clear</Badge>
              )
            }
          />
          {impact && disruption ? (
            <div className="space-y-2 px-3.5 pb-3 pt-1">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[
                  { label: 'Vessel', value: impact.affectedVessel?.name ?? '—', tone: impact.affectedVessel ? 'critical' : 'positive' },
                  { label: 'Berth', value: impact.affectedBerth?.id ?? '—', tone: impact.affectedBerth ? 'warning' : 'positive' },
                  { label: 'Gantries', value: impact.cranes.map((c) => c.id).join(', ') || '—', tone: impact.cranes.length ? 'critical' : 'positive' },
                  { label: 'Tractors', value: impact.tractors.map((t) => t.id).join(', ') || '—', tone: impact.tractors.length ? 'warning' : 'positive' },
                ].map((cell) => (
                  <div
                    key={cell.label}
                    className={cn(
                      'rounded-lg border px-2 py-1.5',
                      cell.tone === 'critical'
                        ? 'border-critical/25 bg-critical/[0.06]'
                        : cell.tone === 'warning'
                          ? 'border-amber/25 bg-amber/[0.05]'
                          : 'border-white/[0.07] bg-white/[0.02]',
                    )}
                  >
                    <p className="hud-label">{cell.label}</p>
                    <p className="mt-0.5 truncate font-mono text-[10.5px] text-ink/90">{cell.value}</p>
                  </div>
                ))}
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5">
                  <StatRow label="Tracked boxes in the affected leg" value={String(impact.containers.length)} tone={impact.containers.length ? 'warning' : 'positive'} />
                  <StatRow label="Affected drivers" value={String(impact.drivers.length)} tone={impact.drivers.length ? 'warning' : 'positive'} />
                  <StatRow
                    label="Estimated recovery window"
                    value={impact.estimatedDelayMin === null ? 'n/a' : `${impact.estimatedDelayMin} min`}
                    tone="active"
                  />
                </div>
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5">
                  <p className="hud-label mb-1">Unaffected resources</p>
                  <div className="flex flex-wrap gap-1">
                    {impact.unaffected.slice(0, 10).map((id) => (
                      <span key={id} className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[9px] text-muted/80">
                        {id}
                      </span>
                    ))}
                    {!impact.unaffected.length ? <span className="text-[10px] text-muted/60">None identified</span> : null}
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                {impact.bottlenecks.map((bottleneck) => (
                  <div key={bottleneck.label} className="flex items-start gap-2 rounded-md px-1 py-1">
                    <StatusDot tone={bottleneck.severity} className="mt-1" />
                    <div>
                      <p className="text-[10.5px] font-medium text-ink/90">{bottleneck.label}</p>
                      <p className="text-[10px] leading-snug text-muted/75">{bottleneck.detail}</p>
                    </div>
                  </div>
                ))}
              </div>
              <p className="rounded-md border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 text-[9.5px] leading-relaxed text-muted/60">
                {impact.delayBasis}
              </p>
            </div>
          ) : (
            <EmptyState
              icon={Radar}
              title="No disruption injected"
              description="Choose a scenario, target resource and severity, then simulate the disruption to see its impact on the live chain."
            />
          )}
        </Panel>
      </div>

      {/* 6.3 Recovery recommendations */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Self-healing recovery"
          eyebrow="Feasibility, expected impact and alternatives · advisory by default"
          icon={ShieldCheck}
          right={
            <div className="flex items-center gap-1.5">
              <Badge tone={autoMode ? 'warning' : 'inactive'}>{autoMode ? 'automatic armed' : 'advisory'}</Badge>
              <Button
                size="xs"
                variant={autoMode ? 'secondary' : 'outline'}
                icon={autoMode ? RotateCcw : Zap}
                onClick={() => (autoMode ? setAutoMode(false) : setAutoOpen(true))}
              >
                {autoMode ? 'Disarm auto' : 'Arm auto-recovery'}
              </Button>
            </div>
          }
        />
        {disruption && plans.length ? (
          <div className="grid gap-2 px-3 pb-3 pt-1.5 lg:grid-cols-3">
            {plans.slice(0, 3).map((plan, index) => {
              const approved = approvedPlanId === plan.id
              const executed = executedPlanId === plan.id
              return (
                <div
                  key={plan.id}
                  className={cn(
                    'flex flex-col gap-2 rounded-lg border p-2.5',
                    index === 0 ? 'border-cyan/30 bg-cyan/[0.05]' : 'border-white/[0.07] bg-white/[0.02]',
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[8.5px] uppercase tracking-[0.14em] text-muted/60">
                        {index === 0 ? 'Recommended recovery' : `Alternative ${index}`}
                      </p>
                      <p className="text-[11.5px] font-medium leading-snug text-ink">{plan.title}</p>
                    </div>
                    {executed ? <Badge tone="positive">executed</Badge> : approved ? <Badge tone="active">approved</Badge> : null}
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <span className="hud-label">Feasibility</span>
                      <span className="font-mono text-[10px] text-muted">{formatFeasibility(plan.feasibility)}</span>
                    </div>
                    <Meter value={plan.feasibility * 100} tone={plan.feasibility >= 0.7 ? 'positive' : plan.feasibility >= 0.45 ? 'warning' : 'critical'} height={4} className="mt-1" />
                  </div>

                  <p className="text-[10px] leading-snug text-muted/85">{plan.reason}</p>
                  <p className="text-[10px] leading-snug text-muted/75">
                    <span className="text-ink/80">Expected impact: </span>
                    {plan.expectedImpact}
                  </p>
                  <p className="text-[9.5px] leading-snug text-amber/80">Risk: {plan.risk}</p>
                  <p className="text-[9px] leading-snug text-muted/55">{plan.feasibilityNote}</p>

                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
                    {!approved ? (
                      <Button size="xs" variant="secondary" onClick={() => approvePlan(plan, simTime)}>
                        Approve
                      </Button>
                    ) : null}
                    <Button
                      size="xs"
                      variant={index === 0 ? 'primary' : 'outline'}
                      onClick={() => setPendingPlan(plan)}
                      disabled={executed}
                    >
                      {executed ? 'Executed' : 'Execute'}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <EmptyState
            icon={ShieldCheck}
            title="No recovery plan yet"
            description="Recovery options are generated from the affected chain as soon as a disruption is injected."
          />
        )}
        <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
          Recovery never changes assignments silently. Advisory mode records the decision only; executing a plan applies
          its actions to live state, and automatic mode must be armed by the operator first and is logged in full.
        </p>
      </Panel>

      {/* 6.4 Ripple + 6.7 timeline */}
      <div className="grid gap-3 xl:grid-cols-12">
        <Panel className="overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Delay ripple"
            eyebrow="Vessel → berth → gantry → tractor → containers → shed → dispatch"
            icon={Activity}
            right={
              ripple.length ? (
                <div className="flex items-center gap-2">
                  <span className="flex items-center gap-1 text-[9px] text-critical/90"><span className="h-1.5 w-1.5 rounded-full bg-critical" /> direct</span>
                  <span className="flex items-center gap-1 text-[9px] text-amber/90"><span className="h-1.5 w-1.5 rounded-full bg-amber" /> downstream</span>
                  <span className="flex items-center gap-1 text-[9px] text-muted/70"><span className="h-1.5 w-1.5 rounded-full bg-white/25" /> clear</span>
                </div>
              ) : null
            }
          />
          {ripple.length ? (
            <div className="px-3 pb-3 pt-1">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
                {ripple.map((node, index) => (
                  <div key={node.key} className="relative">
                    <div
                      className={cn(
                        'h-full rounded-lg border px-2 py-1.5 transition-colors',
                        node.state === 'direct'
                          ? 'border-critical/35 bg-critical/[0.07]'
                          : node.state === 'downstream'
                            ? 'border-amber/30 bg-amber/[0.05]'
                            : 'border-white/[0.07] bg-white/[0.02]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[8.5px] uppercase tracking-[0.12em] text-muted/60">{index + 1}</span>
                        <StatusDot tone={node.state === 'direct' ? 'critical' : node.state === 'downstream' ? 'warning' : 'inactive'} />
                      </div>
                      <p className="mt-0.5 text-[10.5px] font-medium text-ink/90">{node.label}</p>
                      <p className="mt-0.5 text-[9px] leading-snug text-muted/75">{node.detail}</p>
                      {node.count ? (
                        <p className="mt-1 font-mono text-[9.5px] text-ink/70">{node.count} affected</p>
                      ) : null}
                    </div>
                    {index < ripple.length - 1 ? (
                      <ArrowRight className="absolute -right-[7px] top-1/2 hidden h-3 w-3 -translate-y-1/2 text-white/20 xl:block" />
                    ) : null}
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[9px] leading-relaxed text-muted/55">
                Directly affected stages are shown in red, downstream stages in amber. Propagation is derived from the live
                dependency chain — it is a modelled indication, not a measured delay forecast.
              </p>
            </div>
          ) : (
            <EmptyState icon={Activity} title="No chain to visualise" description="Inject a disruption to highlight the affected dependency chain." />
          )}
        </Panel>

        <Panel className="overflow-hidden xl:col-span-5">
          <PanelHeader title="Recovery timeline" eyebrow="Simulation clock · operator-visible log" icon={CheckCircle2} />
          <div className="px-3.5 pb-3 pt-2">
            <ol className="space-y-0">
              {STAGES.map((stage, index) => {
                const entry = timeline.find((row) => row.key === stage)
                return (
                  <li key={stage} className="relative flex gap-2.5 pb-3 last:pb-0">
                    {index < STAGES.length - 1 ? (
                      <span className={cn('absolute left-[5px] top-3 h-full w-px', entry ? 'bg-cyan/25' : 'bg-white/[0.07]')} />
                    ) : null}
                    <span
                      className={cn(
                        'relative mt-1 h-[11px] w-[11px] shrink-0 rounded-full border-2',
                        entry ? 'border-cyan bg-cyan/30' : 'border-white/15 bg-transparent',
                      )}
                    />
                    <div className="min-w-0">
                      <div className="flex items-baseline gap-2">
                        <p className={cn('text-[11px] font-medium', entry ? 'text-ink' : 'text-muted/50')}>{entry?.label ?? STAGE_LABEL[stage]}</p>
                        <span className="font-mono text-[9px] text-muted/60">{entry ? formatSimClock(entry.at) : '—'}</span>
                      </div>
                      <p className="text-[9.5px] leading-snug text-muted/65">{entry?.detail ?? 'Pending'}</p>
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
          <div className="border-t border-white/[0.05] px-3.5 py-2">
            <p className="text-[9px] leading-relaxed text-muted/55">
              Stabilisation is marked when the injected failure is no longer present in live state — it is not a
              hard-coded success timer.
            </p>
          </div>
        </Panel>
      </div>

      <Callout tone="warning" title="Simulated recovery">
        Disruptions are injected into the local seeded scenario. Recovery actions change the same live state the digital
        twin reads, and every stage is timestamped from the simulation clock. This is not a live port feed and no
        recovery outcome is guaranteed.
      </Callout>

      <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2">
        <p className="text-[10.5px] text-muted">
          {pendingPrimary ? 'Compare the original, disrupted and recovery plans side by side.' : 'Inject a disruption to unlock the what-if comparison.'}
        </p>
        <Link to="/intelligence/what-if">
          <Button size="xs" variant="secondary" icon={ArrowRight}>
            What-if lab
          </Button>
        </Link>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title={`Simulate ${spec.label.toLowerCase()}?`}
        description="This injects a simulated disruption into the live scenario. The label SIMULATED stays visible throughout."
        confirmLabel="Simulate disruption"
        tone="warning"
        onConfirm={inject}
        onCancel={() => setConfirmOpen(false)}
      >
        <div className="space-y-1">
          <p>Scenario: <span className="text-ink/85">{spec.label}</span></p>
          {spec.targetKind !== 'none' ? (
            <p>Target: <span className="text-ink/85">{targets.find((row) => row.value === effectiveTarget)?.label ?? 'none'}</span></p>
          ) : null}
          <p>Duration / severity: <span className="text-ink/85">{minutes} simulated minutes</span></p>
          <p className="text-[10.5px] text-muted/70">{spec.summary}</p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(pendingPlan)}
        title="Execute this recovery?"
        description="The actions below are applied to live simulation state immediately. Nothing is applied until you confirm."
        confirmLabel="Execute recovery"
        tone="warning"
        onConfirm={() => pendingPlan && executePlan(pendingPlan, 'manual')}
        onCancel={() => setPendingPlan(null)}
      >
        {pendingPlan ? (
          <div className="space-y-1.5">
            <p className="text-[11.5px] font-medium text-ink">{pendingPlan.title}</p>
            <ul className="space-y-1">
              {pendingPlan.actions.map((action) => (
                <li key={action.label} className="flex gap-1.5">
                  <span className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-cyan/70" />
                  <span>
                    <span className="text-ink/85">{action.label}</span> — {action.detail}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[10px] text-muted/65">{pendingPlan.feasibilityNote}</p>
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={autoOpen}
        title="Arm automatic recovery?"
        description="Automatic recovery only runs after a disruption you simulate, and only the top-ranked feasible plan."
        confirmLabel="Arm auto-recovery"
        tone="warning"
        onConfirm={() => {
          setAutoMode(true)
          setAutoOpen(false)
          setFlash({
            tone: 'positive',
            message: 'Automatic recovery armed. The next simulated disruption will execute the top feasible plan and log every action.',
          })
        }}
        onCancel={() => setAutoOpen(false)}
      >
        <div className="space-y-1">
          <p>Every automatic action is recorded in the recovery timeline and the simulation event log.</p>
          <p>You can disarm at any time; the toggle never applies to disruptions you did not simulate.</p>
          <p className="text-[10px] text-amber/80">
            PortSync will not change assignments without this explicit activation.
          </p>
        </div>
      </ConfirmDialog>
    </div>
  )
}
