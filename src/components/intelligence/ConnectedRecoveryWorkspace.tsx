import { useEffect, useState } from 'react'
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  GitBranch,
  History,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react'
import { type BackendDisruptionType } from '@/api/contracts'
import { useBackendStore } from '@/store/useBackendStore'
import { usePortStore } from '@/store/usePortStore'
import { Badge, Button, KeyValue, Panel, PanelHeader } from '@/components/ui/Primitives'
import { CountTile, MiniLabel } from '@/components/operations/Shared'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'

const DISRUPTION_TYPES: Array<{ id: BackendDisruptionType; label: string }> = [
  { id: 'crane_failure', label: 'Crane failure' },
  { id: 'tractor_breakdown', label: 'Tractor breakdown' },
  { id: 'driver_unavailable', label: 'Driver unavailable' },
  { id: 'berth_unavailable', label: 'Berth unavailable' },
  { id: 'vessel_arrival_delay', label: 'Vessel arrival delay' },
  { id: 'warehouse_congestion', label: 'Warehouse congestion' },
  { id: 'container_processing_delay', label: 'Container delay' },
  { id: 'rail_departure_delay', label: 'Rail departure delay' },
  { id: 'road_dispatch_congestion', label: 'Road dispatch congestion' },
  { id: 'resource_maintenance_conflict', label: 'Maintenance conflict' },
]

export function ConnectedRecoveryWorkspace() {
  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)

  const disruptions = useBackendStore((s) => s.disruptions)
  const activeDisruptionId = useBackendStore((s) => s.activeDisruptionId)
  const activePlan = useBackendStore((s) => s.activePlan)
  const delayRipple = useBackendStore((s) => s.delayRipple)
  const recoveryHistory = useBackendStore((s) => s.recoveryHistory)
  const recoveryConfig = useBackendStore((s) => s.recoveryConfig)
  const lastExecutionRecord = useBackendStore((s) => s.lastExecutionRecord)

  const refreshRecovery = useBackendStore((s) => s.refreshRecovery)
  const setActiveDisruptionId = useBackendStore((s) => s.setActiveDisruptionId)
  const detectDisruptions = useBackendStore((s) => s.detectDisruptions)
  const planRecovery = useBackendStore((s) => s.planRecovery)
  const executeRecovery = useBackendStore((s) => s.executeRecovery)
  const setRecoveryAutomaticMode = useBackendStore((s) => s.setRecoveryAutomaticMode)

  const [disruptionType, setDisruptionType] = useState<BackendDisruptionType>('crane_failure')
  const [targetId, setTargetId] = useState('C-01')
  const [delayMinutes, setDelayMinutes] = useState(30)
  const [respectManual, setRespectManual] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)

  useEffect(() => {
    void refreshRecovery()
  }, [refreshRecovery])

  const targetOptions = (() => {
    switch (disruptionType) {
      case 'crane_failure':
      case 'resource_maintenance_conflict':
        return cranes.map((c) => ({ id: c.id, label: `${c.id} (${c.berthId} · ${c.status})` }))
      case 'tractor_breakdown':
        return trucks.map((t) => ({ id: t.id, label: `${t.id} (${t.status})` }))
      case 'driver_unavailable':
        return drivers.map((d) => ({ id: d.id, label: `${d.id} · ${d.name}` }))
      case 'berth_unavailable':
        return berths.map((b) => ({ id: b.id, label: `${b.id} (${b.code})` }))
      case 'vessel_arrival_delay':
        return ships.map((s) => ({ id: s.id, label: `${s.name} (${s.status})` }))
      case 'warehouse_congestion':
        return warehouses.map((w) => ({ id: w.id, label: `${w.id} · ${w.name}` }))
      case 'container_processing_delay':
        return containers.slice(0, 20).map((c) => ({ id: c.id, label: `${c.id} (${c.status})` }))
      case 'rail_departure_delay':
        return [{ id: train.id, label: `${train.id} · ${train.name}` }]
      case 'road_dispatch_congestion':
        return [{ id: 'road-gate', label: 'Road Dispatch Gate' }]
    }
  })()

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.some((o) => o.id === targetId)) {
      setTargetId(targetOptions[0].id)
    }
  }, [disruptionType, targetOptions, targetId])

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setErrorMsg(null)
    setNoticeMsg(null)
    setBusy(key)
    try {
      await fn()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Recovery operation failed')
    } finally {
      setBusy(null)
    }
  }

  const autoEnabled = recoveryConfig?.automaticModeEnabled ?? false
  const openCount = disruptions.filter((d) => d.operationalStatus !== 'resolved').length

  return (
    <div className="space-y-3">
      {/* KPI Tiles */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountTile label="Active disruptions" value={openCount} unit={`of ${disruptions.length}`} tone={openCount ? 'critical' : 'positive'} />
        <CountTile
          label="Automatic mode"
          value={autoEnabled ? 'ARMED' : 'ADVISORY'}
          tone={autoEnabled ? 'warning' : 'inactive'}
        />
        <CountTile
          label="Delay propagated"
          value={delayRipple ? `${delayRipple.totalPropagatedDelayMin.toFixed(0)}m` : '—'}
          unit="critical chain"
          tone="warning"
        />
        <CountTile
          label="Logged executions"
          value={recoveryHistory.length}
          unit={formatSimClock(simTime)}
          tone="active"
        />
      </div>

      {/* Inject / Scan + Safety Controls */}
      <Panel className="p-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="flex min-w-[180px] flex-col gap-1">
            <span className="hud-label">Disruption scenario</span>
            <select
              value={disruptionType}
              onChange={(e) => setDisruptionType(e.target.value as BackendDisruptionType)}
              className="h-8 rounded-md border border-white/10 bg-[#0a1925] px-2 text-[11px] text-ink outline-none focus:border-cyan/40"
            >
              {DISRUPTION_TYPES.map((dt) => (
                <option key={dt.id} value={dt.id}>
                  {dt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-[200px] flex-1 flex-col gap-1">
            <span className="hud-label">Target resource</span>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="h-8 rounded-md border border-white/10 bg-[#0a1925] px-2 text-[11px] text-ink outline-none focus:border-cyan/40"
            >
              {targetOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex w-[110px] flex-col gap-1">
            <span className="hud-label">Delay (min)</span>
            <input
              type="number"
              min={5}
              max={180}
              step={5}
              value={delayMinutes}
              onChange={(e) => setDelayMinutes(Number(e.target.value) || 30)}
              className="h-8 rounded-md border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-ink outline-none focus:border-cyan/40"
            />
          </label>

          <Button
            size="sm"
            variant="danger"
            icon={AlertOctagon}
            disabled={busy !== null}
            onClick={() =>
              void runAction('inject', async () => {
                const res = await detectDisruptions({
                  disruptionType,
                  targetId,
                  delayMinutes,
                })
                setNoticeMsg(
                  `Injected & detected ${res.newlyDetected[0]?.disruptionType ?? disruptionType} (${res.totalActive} active).`,
                )
              })
            }
          >
            {busy === 'inject' ? 'Injecting…' : 'Inject disruption'}
          </Button>

          <Button
            size="sm"
            variant="outline"
            icon={RefreshCw}
            disabled={busy !== null}
            onClick={() =>
              void runAction('scan', async () => {
                const res = await detectDisruptions()
                setNoticeMsg(`Scanned live backend state: ${res.totalActive} active disruption(s).`)
              })
            }
          >
            Scan state
          </Button>

          <Button
            size="sm"
            variant={autoEnabled ? 'primary' : 'secondary'}
            icon={autoEnabled ? ShieldCheck : ShieldAlert}
            disabled={busy !== null}
            onClick={() =>
              void runAction('config', async () => {
                await setRecoveryAutomaticMode(!autoEnabled)
                setNoticeMsg(!autoEnabled ? 'Automatic execution ARMED (reversible).' : 'Automatic execution DISARMED (advisory only).')
              })
            }
          >
            {autoEnabled ? 'Auto mode: ARMED' : 'Auto mode: OFF'}
          </Button>
        </div>

        {errorMsg ? (
          <div className="mt-2 rounded-lg border border-critical/30 bg-critical/[0.08] px-3 py-2 text-[11px] text-critical">
            {errorMsg}
          </div>
        ) : null}
        {noticeMsg ? (
          <div className="mt-2 rounded-lg border border-positive/30 bg-positive/[0.08] px-3 py-2 text-[11px] text-positive">
            {noticeMsg}
          </div>
        ) : null}
      </Panel>

      <div className="grid gap-3 xl:grid-cols-12">
        {/* Left: Active & logged disruptions */}
        <Panel className="flex min-h-[380px] flex-col overflow-hidden xl:col-span-4">
          <PanelHeader
            title="Detected disruptions"
            eyebrow="Persisted FastAPI disruption feed · Simulated"
            icon={AlertOctagon}
            right={<Badge tone={openCount ? 'critical' : 'positive'}>{disruptions.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
            {disruptions.length === 0 ? (
              <p className="px-2 py-8 text-center text-[11px] text-muted">
                No disruptions logged yet. Click Scan state or Inject disruption above.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {disruptions.map((d) => {
                  const selected = d.id === activeDisruptionId
                  return (
                    <li key={d.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveDisruptionId(d.id)
                          void refreshRecovery(d.id)
                        }}
                        className={cn(
                          'w-full rounded-lg border p-2.5 text-left transition-colors',
                          selected
                            ? 'border-cyan/40 bg-cyan/[0.08]'
                            : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] uppercase text-cyan">{d.disruptionType}</span>
                          <Badge
                            tone={
                              d.operationalStatus === 'resolved'
                                ? 'positive'
                                : d.severity === 'critical'
                                  ? 'critical'
                                  : 'warning'
                            }
                          >
                            {d.operationalStatus}
                          </Badge>
                        </div>
                        <p className="mt-1 text-[11px] font-medium text-ink">{d.description}</p>
                        <div className="mt-1 flex items-center justify-between text-[9.5px] text-muted">
                          <span>Resource: {d.affectedResourceId}</span>
                          <span className="font-mono">+{d.estimatedDelayMin.toFixed(0)} min</span>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </Panel>

        {/* Middle: Recovery Plan, Trade-offs & Execute */}
        <Panel className="flex min-h-[380px] flex-col overflow-hidden xl:col-span-4">
          <PanelHeader
            title="Self-healing recovery plan"
            eyebrow="Feasibility checked · Manual override guarded"
            icon={Activity}
            right={activePlan ? <Badge tone={activePlan.recoverable ? 'positive' : 'critical'}>Score {activePlan.recoveryScore.toFixed(1)}</Badge> : null}
          />
          {!activePlan ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[11px] text-muted">
              <p>Select a disruption to generate and inspect its recovery plan.</p>
              {activeDisruptionId ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void runAction('plan', async () => { await planRecovery({ disruptionId: activeDisruptionId }) })}
                >
                  Generate recovery plan
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3 scroll-thin space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2">
                  <span className="hud-label">Est. delay before</span>
                  <div className="mt-0.5 font-mono text-[14px] text-amber">{activePlan.estimatedDelayBeforeMin.toFixed(1)} min</div>
                </div>
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2">
                  <span className="hud-label">Est. delay after</span>
                  <div className="mt-0.5 font-mono text-[14px] text-positive">{activePlan.estimatedDelayAfterMin.toFixed(1)} min</div>
                </div>
              </div>

              {!activePlan.recoverable && activePlan.noRecoveryReason ? (
                <div className="rounded-lg border border-critical/30 bg-critical/[0.08] p-2 text-[10.5px] text-critical">
                  {activePlan.noRecoveryReason}
                </div>
              ) : null}

              <div>
                <MiniLabel>Proposed actions ({activePlan.proposedActions.length})</MiniLabel>
                <div className="space-y-1.5">
                  {activePlan.proposedActions.map((act) => (
                    <div
                      key={act.actionId}
                      className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2 text-[10.5px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-cyan">
                          {act.resourceKind}: {act.recommendedResourceId} → {act.targetId}
                        </span>
                        <span className="font-mono text-positive">-{act.estimatedDelayReductionMin.toFixed(0)}m</span>
                      </div>
                      <p className="mt-1 text-[10px] text-muted">{act.explanation}</p>
                      {act.manualOverrideProtected ? (
                        <span className="mt-1 inline-block rounded bg-amber/15 px-1.5 py-0.5 text-[8.5px] text-amber">
                          Manual override protected
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>

              {activePlan.impact ? (
                <div className="divide-y divide-white/[0.045] border-t border-white/[0.07] pt-2">
                  <KeyValue label="Turnaround impact" value={`${activePlan.impact.shipTurnaroundDeltaMin >= 0 ? '+' : ''}${activePlan.impact.shipTurnaroundDeltaMin.toFixed(1)} min`} />
                  <KeyValue label="Container wait delta" value={`${activePlan.impact.containerWaitDeltaMin >= 0 ? '+' : ''}${activePlan.impact.containerWaitDeltaMin.toFixed(1)} min`} />
                  <KeyValue label="Deadline risks" value={String(activePlan.impact.dispatchDeadlineRisks)} tone={activePlan.impact.dispatchDeadlineRisks > 0 ? 'warning' : 'positive'} />
                </div>
              ) : null}

              <label className="flex items-center gap-2 pt-1 text-[10.5px] text-ink/90">
                <input
                  type="checkbox"
                  checked={respectManual}
                  onChange={(e) => setRespectManual(e.target.checked)}
                  className="accent-cyan"
                />
                Respect manual operator assignments (do not overwrite locked entities)
              </label>

              <div className="flex flex-wrap gap-1.5 border-t border-white/[0.07] pt-2">
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('replan', async () => {
                      await planRecovery({ disruptionId: activePlan.disruptionId })
                      setNoticeMsg('Recovery plan recomputed from current backend state.')
                    })
                  }
                >
                  Recompute plan
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction('advisory', async () => {
                      const rec = await executeRecovery({
                        disruptionId: activePlan.disruptionId,
                        planId: activePlan.id,
                        mode: 'advisory',
                        allowAutomatic: false,
                        respectManualAssignments: respectManual,
                      })
                      setNoticeMsg(`Advisory record ${rec.id} logged (executed: ${String(rec.executed)}, state unchanged).`)
                    })
                  }
                >
                  Log advisory only
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  icon={Play}
                  disabled={busy !== null || !autoEnabled}
                  onClick={() =>
                    void runAction('execute', async () => {
                      const rec = await executeRecovery({
                        disruptionId: activePlan.disruptionId,
                        planId: activePlan.id,
                        mode: 'automatic',
                        allowAutomatic: true,
                        respectManualAssignments: respectManual,
                      })
                      setNoticeMsg(
                        rec.rollbackTriggered
                          ? `Execution rolled back automatically (${rec.explanation})`
                          : `Automatic recovery executed (${rec.actionsApplied.length} applied, ${rec.actionsSkipped.length} skipped).`,
                      )
                    })
                  }
                >
                  Execute recovery
                </Button>
              </div>
              {!autoEnabled ? (
                <p className="text-[9.5px] text-amber/85">
                  Automatic execution is OFF. Toggle &ldquo;Auto mode: OFF&rdquo; above to arm automatic commit.
                </p>
              ) : null}
            </div>
          )}
        </Panel>

        {/* Right: Delay Ripple Chain */}
        <Panel className="flex min-h-[380px] flex-col overflow-hidden xl:col-span-4">
          <PanelHeader
            title="Delay ripple propagation"
            eyebrow="Dependency chain & formula trace"
            icon={GitBranch}
            right={
              delayRipple ? (
                <Badge tone="warning">Unresolved {delayRipple.remainingUnresolvedImpactMin.toFixed(0)}m</Badge>
              ) : null
            }
          />
          {!delayRipple ? (
            <div className="p-6 text-center text-[11px] text-muted">
              No delay ripple graph loaded. Select a disruption to trace downstream effects.
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3 scroll-thin space-y-2.5">
              {delayRipple.criticalPath.length > 0 ? (
                <div>
                  <MiniLabel>Critical propagation path</MiniLabel>
                  <div className="flex flex-wrap items-center gap-1 text-[10px]">
                    {delayRipple.criticalPath.map((node, i) => (
                      <span key={`${node}-${i}`} className="flex items-center gap-1">
                        <span className="rounded border border-critical/30 bg-critical/[0.08] px-1.5 py-0.5 font-mono text-ink">
                          {node}
                        </span>
                        {i < delayRipple.criticalPath.length - 1 ? <span className="text-muted">→</span> : null}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div>
                <MiniLabel>Propagated impact chain ({delayRipple.affectedChain.length} steps)</MiniLabel>
                <div className="space-y-1.5">
                  {delayRipple.affectedChain.map((step) => (
                    <div
                      key={`${step.stepOrder}-${step.entityId}`}
                      className={cn(
                        'rounded-lg border p-2 text-[10px]',
                        step.isCriticalPath
                          ? 'border-critical/30 bg-critical/[0.05]'
                          : 'border-white/[0.07] bg-white/[0.02]',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-ink">
                          #{step.stepOrder} {step.entityId} ({step.entityKind})
                        </span>
                        <span className="font-mono text-amber">+{step.estimatedDelayMin.toFixed(1)}m</span>
                      </div>
                      <p className="mt-0.5 text-ink/85">{step.operation}</p>
                      <p className="mt-0.5 font-mono text-[9px] text-cyan/80">{step.calculationFormula}</p>
                      <p className="mt-0.5 text-[9px] text-muted">{step.assumptions}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </Panel>
      </div>

      {/* Execution Outcome & Persisted History */}
      {lastExecutionRecord ? (
        <Panel className="p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[11.5px] font-semibold text-ink">
              <CheckCircle2 className="h-4 w-4 text-positive" />
              Last recovery result ({lastExecutionRecord.id})
            </div>
            <div className="flex items-center gap-1.5">
              <Badge tone={lastExecutionRecord.executed ? 'positive' : 'inactive'}>
                {lastExecutionRecord.executed ? 'EXECUTED' : 'ADVISORY ONLY'}
              </Badge>
              {lastExecutionRecord.rollbackTriggered ? <Badge tone="critical">ROLLBACK TRIGGERED</Badge> : null}
            </div>
          </div>
          <p className="mt-1.5 text-[10.5px] text-muted">{lastExecutionRecord.explanation}</p>
        </Panel>
      ) : null}

      <Panel className="overflow-hidden">
        <PanelHeader
          title="Persisted recovery history"
          eyebrow="Audit trail of advisory recommendations & automatic executions"
          icon={History}
          right={<Badge tone="inactive">{recoveryHistory.length}</Badge>}
        />
        <div className="max-h-[220px] overflow-y-auto scroll-thin">
          {recoveryHistory.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-muted">No recovery decisions recorded yet.</p>
          ) : (
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="sticky top-0 border-b border-white/[0.06] bg-[#081722]">
                  <th className="hud-label px-3 py-1.5 font-semibold">Time</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Mode</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Executed</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Applied / Skipped</th>
                  <th className="hud-label px-3 py-1.5 font-semibold">Summary</th>
                </tr>
              </thead>
              <tbody>
                {recoveryHistory.slice(0, 25).map((rec) => (
                  <tr key={rec.id} className="border-b border-white/[0.035] last:border-0">
                    <td className="px-3 py-1.5 font-mono text-[10px] text-muted">{formatSimClock(rec.simTime)}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px] uppercase text-cyan">{rec.mode}</td>
                    <td className="px-2 py-1.5">
                      <Badge tone={rec.executed ? 'positive' : 'inactive'}>
                        {rec.executed ? 'Live applied' : 'Advisory'}
                      </Badge>
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[10px] text-ink">
                      {rec.actionsApplied.length} / {rec.actionsSkipped.length}
                    </td>
                    <td className="max-w-[380px] truncate px-3 py-1.5 text-[10px] text-muted">{rec.explanation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Panel>
    </div>
  )
}
