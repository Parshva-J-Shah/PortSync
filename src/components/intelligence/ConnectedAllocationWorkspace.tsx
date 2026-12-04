import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  History,
  RefreshCw,
  Scale,
  Sliders,
  Sparkles,
  XCircle,
} from 'lucide-react'
import { ApiError, type BackendAllocationKind, type WeightConfig } from '@/api/contracts'
import { useBackendStore } from '@/store/useBackendStore'
import { usePortStore } from '@/store/usePortStore'
import { Badge, Button, KeyValue, Meter, Panel, PanelHeader } from '@/components/ui/Primitives'
import { CountTile, MiniLabel } from '@/components/operations/Shared'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'

const KIND_TABS: Array<{ id: BackendAllocationKind | 'all'; label: string }> = [
  { id: 'all', label: 'All resources' },
  { id: 'berth', label: 'Berth' },
  { id: 'crane', label: 'Crane' },
  { id: 'truck', label: 'Tractor' },
  { id: 'driver', label: 'Driver' },
  { id: 'warehouse', label: 'Warehouse' },
  { id: 'dispatch', label: 'Dispatch / Rail' },
]

const WEIGHT_FIELDS: Array<{ key: keyof WeightConfig; label: string }> = [
  { key: 'availability', label: 'Availability' },
  { key: 'proximity', label: 'Proximity' },
  { key: 'health', label: 'Health' },
  { key: 'operatingCondition', label: 'Condition' },
  { key: 'priority', label: 'Priority' },
  { key: 'capacitySuitability', label: 'Capacity match' },
  { key: 'deadlineCompatibility', label: 'Deadline fit' },
  { key: 'workload', label: 'Workload balance' },
]

export function ConnectedAllocationWorkspace() {
  const simTime = usePortStore((s) => s.simTime)
  const stateVersion = useBackendStore((s) => s.stateVersion)
  const overview = useBackendStore((s) => s.allocationOverview)
  const preview = useBackendStore((s) => s.allocationRecommendations)
  const history = useBackendStore((s) => s.allocationHistory)
  const savedWeights = useBackendStore((s) => s.allocationWeights)
  const refreshAllocations = useBackendStore((s) => s.refreshAllocations)
  const previewAllocation = useBackendStore((s) => s.previewAllocation)
  const commitAllocation = useBackendStore((s) => s.commitAllocation)
  const updateWeights = useBackendStore((s) => s.updateWeights)

  const [kindFilter, setKindFilter] = useState<BackendAllocationKind | 'all'>('all')
  const [selectedTaskIdx, setSelectedTaskIdx] = useState(0)
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null)
  const [draftWeights, setDraftWeights] = useState<WeightConfig | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)

  useEffect(() => {
    void refreshAllocations(kindFilter === 'all' ? undefined : kindFilter)
  }, [kindFilter, refreshAllocations])

  useEffect(() => {
    if (savedWeights && !draftWeights) {
      setDraftWeights(savedWeights)
    }
  }, [savedWeights, draftWeights])

  const recs = preview?.recommendations ?? []
  const activeRec = recs[selectedTaskIdx] ?? recs[0] ?? null
  const activeCandidate =
    activeRec?.candidates.find((c) => c.resourceId === selectedCandidateId) ??
    activeRec?.recommended ??
    activeRec?.candidates[0] ??
    null

  const handleRefresh = async () => {
    setErrorMsg(null)
    setNoticeMsg(null)
    setBusy('refresh')
    try {
      await refreshAllocations(kindFilter === 'all' ? undefined : kindFilter)
      setSelectedTaskIdx(0)
      setSelectedCandidateId(null)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load backend recommendations')
    } finally {
      setBusy(null)
    }
  }

  const handlePreviewWithWeights = async () => {
    if (!draftWeights) return
    setErrorMsg(null)
    setNoticeMsg(null)
    setBusy('preview')
    try {
      await previewAllocation(
        kindFilter === 'all' ? activeRec?.resourceKind ?? 'berth' : kindFilter,
        activeRec?.targetId,
        draftWeights,
      )
      setNoticeMsg('Trial weight preview computed with zero live state mutation.')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Weight preview failed')
    } finally {
      setBusy(null)
    }
  }

  const handleSaveWeights = async () => {
    if (!draftWeights) return
    setErrorMsg(null)
    setNoticeMsg(null)
    setBusy('weights')
    try {
      await updateWeights(draftWeights)
      setNoticeMsg('Heuristic weights persisted to backend.')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Saving weights failed')
    } finally {
      setBusy(null)
    }
  }

  const handleCommit = async () => {
    if (!activeRec || !activeCandidate) return
    setErrorMsg(null)
    setNoticeMsg(null)
    setBusy('commit')
    try {
      const useRecommendedId =
        activeCandidate.resourceId === activeRec.recommended?.resourceId ? activeRec.id : undefined
      const res = await commitAllocation({
        recommendationId: useRecommendedId,
        resourceKind: activeRec.resourceKind,
        targetId: activeRec.targetId,
        resourceId: activeCandidate.resourceId,
        taskLabel: activeRec.taskLabel,
      })
      const record = res.committed[0]
      setNoticeMsg(
        `Committed ${record?.resourceKind ?? activeRec.resourceKind}: ${record?.resourceId ?? activeCandidate.resourceId} → ${record?.targetId ?? activeRec.targetId} (state v${res.stateVersion})`,
      )
      setSelectedCandidateId(null)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setErrorMsg(`Commit rejected (409 Conflict / Stale State): ${err.message}. Click Refresh to resync.`)
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Allocation commit failed')
      }
    } finally {
      setBusy(null)
    }
  }

  const weights = draftWeights ?? savedWeights ?? preview?.weightsUsed
  const histRows = history?.history ?? []

  return (
    <div className="space-y-3">
      {/* Header stats & kind filter */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountTile label="Active recommendations" value={recs.length} unit="tasks" tone="active" />
        <CountTile
          label="Committed decisions"
          value={histRows.filter((h) => h.outcome === 'committed').length}
          unit="SQLite log"
          tone="positive"
        />
        <CountTile
          label="Rejected / conflict"
          value={histRows.filter((h) => h.outcome === 'rejected').length}
          unit="logged"
          tone="warning"
        />
        <CountTile label="Backend state version" value={`v${stateVersion}`} unit={formatSimClock(simTime)} />
      </div>

      <Panel className="p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {KIND_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setKindFilter(t.id)
                  setSelectedTaskIdx(0)
                  setSelectedCandidateId(null)
                }}
                className={cn(
                  'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  kindFilter === t.id
                    ? 'border-cyan/40 bg-cyan/[0.12] text-cyan'
                    : 'border-white/10 bg-white/[0.03] text-muted hover:text-ink',
                )}
              >
                {t.label}
              </button>
            ))}
          </div>
          <Button size="xs" variant="outline" icon={RefreshCw} disabled={busy !== null} onClick={() => void handleRefresh()}>
            {busy === 'refresh' ? 'Refreshing…' : 'Refresh recommendations'}
          </Button>
        </div>

        {errorMsg ? (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-critical/30 bg-critical/[0.08] px-3 py-2 text-[11px] text-critical">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {errorMsg}
            </span>
            <Button size="xs" variant="secondary" onClick={() => void handleRefresh()}>
              Sync now
            </Button>
          </div>
        ) : null}

        {noticeMsg ? (
          <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-positive/30 bg-positive/[0.08] px-3 py-2 text-[11px] text-positive">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            {noticeMsg}
          </div>
        ) : null}
      </Panel>

      <div className="grid gap-3 xl:grid-cols-12">
        {/* Left: Task recommendations list */}
        <Panel className="flex min-h-[360px] flex-col overflow-hidden xl:col-span-4">
          <PanelHeader
            title="Decision queue"
            eyebrow={preview?.previewOnly ? 'Side-effect-free weighted ranking · Simulated' : 'Backend recommendations'}
            icon={Sparkles}
            right={<Badge tone="active">{recs.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
            {recs.length === 0 ? (
              <p className="px-2 py-8 text-center text-[11px] text-muted">
                No pending recommendations returned for this category.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {recs.map((rec, idx) => {
                  const selected = activeRec?.id === rec.id
                  return (
                    <li key={rec.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedTaskIdx(idx)
                          setSelectedCandidateId(null)
                        }}
                        className={cn(
                          'w-full rounded-lg border p-2.5 text-left transition-colors',
                          selected
                            ? 'border-cyan/40 bg-cyan/[0.08]'
                            : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded bg-white/[0.07] px-1.5 py-0.5 font-mono text-[9px] uppercase text-cyan">
                            {rec.resourceKind}
                          </span>
                          <Badge tone={rec.feasible ? 'positive' : 'critical'}>
                            {rec.feasible ? 'Feasible' : 'Infeasible'}
                          </Badge>
                        </div>
                        <p className="mt-1.5 text-[11.5px] font-medium text-ink">{rec.taskLabel}</p>
                        <div className="mt-1 flex items-center justify-between text-[10px] text-muted">
                          <span>Target: {rec.targetId}</span>
                          <span className="font-mono text-ink/85">
                            {rec.recommended ? `${rec.recommended.resourceId} (${rec.recommended.totalScore.toFixed(1)})` : 'No match'}
                          </span>
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </Panel>

        {/* Middle: Candidate comparison, factors & atomic commit */}
        <Panel className="flex min-h-[360px] flex-col overflow-hidden xl:col-span-5">
          <PanelHeader
            title="Candidate scoring & commit"
            eyebrow={activeRec ? `Explainable breakdown · ${activeRec.decisionTimeMs.toFixed(1)} ms` : 'Select a task'}
            icon={Scale}
            right={activeRec ? <Badge tone="warning">v{activeRec.stateVersion} · Simulated</Badge> : null}
          />
          {!activeRec ? (
            <div className="p-6 text-center text-[11px] text-muted">Pick a task on the left to inspect candidates.</div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3 scroll-thin space-y-3">
              <p className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5 text-[11px] leading-relaxed text-ink/90">
                {activeRec.explanation}
              </p>

              <div>
                <MiniLabel>Ranked candidates</MiniLabel>
                <div className="space-y-1.5">
                  {activeRec.candidates.map((cand) => {
                    const isPicked = activeCandidate?.resourceId === cand.resourceId
                    const isRec = activeRec.recommended?.resourceId === cand.resourceId
                    return (
                      <button
                        key={cand.resourceId}
                        type="button"
                        onClick={() => setSelectedCandidateId(cand.resourceId)}
                        className={cn(
                          'w-full rounded-lg border px-2.5 py-2 text-left transition-colors',
                          isPicked
                            ? 'border-cyan/45 bg-cyan/[0.08]'
                            : cand.eligible
                              ? 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04]'
                              : 'border-critical/20 bg-critical/[0.04]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 font-mono text-[11px] text-ink">
                            {cand.eligible ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-positive" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-critical" />
                            )}
                            {cand.resourceLabel}
                            {isRec ? (
                              <span className="rounded bg-positive/15 px-1 py-0.5 text-[8.5px] uppercase text-positive">
                                Recommended
                              </span>
                            ) : null}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-cyan">
                            {cand.totalScore.toFixed(1)} pts
                          </span>
                        </div>
                        {!cand.eligible && (cand.rejectedReason || cand.rejectedReasons.length > 0) ? (
                          <p className="mt-1 text-[10px] text-critical/90">
                            Rejected: {cand.rejectedReason ?? cand.rejectedReasons.join(' · ')}
                          </p>
                        ) : cand.estimatedWaitMin !== undefined && cand.estimatedWaitMin !== null ? (
                          <p className="mt-0.5 text-[9.5px] text-muted">Estimated wait: {cand.estimatedWaitMin} min</p>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </div>

              {activeCandidate ? (
                <div>
                  <MiniLabel>Factor weights for {activeCandidate.resourceId}</MiniLabel>
                  <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
                    {activeCandidate.factors.map((f) => (
                      <div key={f.key} className="space-y-0.5">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-ink/90">
                            {f.label} <span className="text-muted">({f.actualValue})</span>
                          </span>
                          <span className="font-mono text-cyan">
                            +{f.points.toFixed(1)} pts (w={f.weight.toFixed(2)})
                          </span>
                        </div>
                        <Meter value={Math.min(100, Math.max(0, f.value * 100))} tone="active" height={3} />
                        <p className="text-[9px] text-muted/75">{f.explanation}</p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-2.5">
                <span className="max-w-[300px] text-[9.5px] text-muted">{activeRec.methodologyNote}</span>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!activeCandidate?.eligible || busy !== null}
                  onClick={() => void handleCommit()}
                >
                  {busy === 'commit'
                    ? 'Committing…'
                    : `Commit ${activeCandidate?.resourceId ?? ''} → ${activeRec.targetId}`}
                </Button>
              </div>
            </div>
          )}
        </Panel>

        {/* Right: Weights tuning + Live backend overview */}
        <Panel className="flex min-h-[360px] flex-col overflow-hidden xl:col-span-3">
          <PanelHeader
            title="Heuristic weights"
            eyebrow="Preview before saving"
            icon={Sliders}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-3 scroll-thin space-y-2.5">
            {weights ? (
              <>
                {WEIGHT_FIELDS.map((wf) => (
                  <div key={wf.key} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-ink/85">{wf.label}</span>
                      <span className="font-mono text-cyan">{weights[wf.key].toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={weights[wf.key]}
                      onChange={(e) => {
                        const val = Number(e.target.value)
                        setDraftWeights((cur) => ({ ...(cur ?? weights), [wf.key]: val }))
                      }}
                      className="h-1.5 w-full accent-cyan"
                    />
                  </div>
                ))}
                <div className="flex flex-col gap-1.5 pt-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void handlePreviewWithWeights()}
                  >
                    Preview with trial weights
                  </Button>
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={busy !== null}
                    onClick={() => void handleSaveWeights()}
                  >
                    Save backend weights
                  </Button>
                </div>
              </>
            ) : (
              <p className="text-[11px] text-muted">Loading weights…</p>
            )}

            {overview ? (
              <div className="border-t border-white/[0.07] pt-2.5">
                <MiniLabel>Current allocations snapshot</MiniLabel>
                <div className="divide-y divide-white/[0.045]">
                  <KeyValue label="Berths" value={String(overview.berthAssignments.length)} />
                  <KeyValue label="Cranes" value={String(overview.craneAssignments.length)} />
                  <KeyValue label="Fleet" value={String(overview.fleetAssignments.length)} />
                  <KeyValue label="Warehouses" value={String(overview.warehouseAllocations.length)} />
                  <KeyValue label="Dispatch slots" value={String(overview.dispatchSlots.length)} />
                </div>
              </div>
            ) : null}
          </div>
        </Panel>
      </div>

      {/* Persisted SQLite allocation history */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Persisted allocation history"
          eyebrow="Atomic commits & rejected/conflict attempts from SQLite"
          icon={History}
          right={<Badge tone="inactive">{histRows.length} records</Badge>}
        />
        <div className="max-h-[240px] overflow-y-auto scroll-thin">
          {histRows.length === 0 ? (
            <p className="px-3 py-6 text-center text-[11px] text-muted">
              No backend allocation decisions recorded yet. Commit a recommendation above to test atomic persistence.
            </p>
          ) : (
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="sticky top-0 border-b border-white/[0.06] bg-[#081722]">
                  <th className="hud-label px-3 py-1.5 font-semibold">Time</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Kind</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Assignment</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Outcome</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Score</th>
                  <th className="hud-label px-3 py-1.5 font-semibold">Explanation</th>
                </tr>
              </thead>
              <tbody>
                {histRows.slice(0, 30).map((row) => (
                  <tr key={row.id} className="border-b border-white/[0.035] last:border-0">
                    <td className="px-3 py-1.5 font-mono text-[10px] text-muted">{formatSimClock(row.simTime)}</td>
                    <td className="px-2 py-1.5 font-mono text-[10px] uppercase text-cyan/85">{row.resourceKind}</td>
                    <td className="px-2 py-1.5 font-mono text-[10.5px] text-ink">
                      {row.resourceId} → {row.targetId}
                    </td>
                    <td className="px-2 py-1.5">
                      <Badge tone={row.outcome === 'committed' ? 'positive' : 'critical'}>{row.outcome}</Badge>
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[10.5px] text-ink">{row.totalScore.toFixed(1)}</td>
                    <td className="max-w-[340px] truncate px-3 py-1.5 text-[10px] text-muted">
                      {row.rejectedReason ?? row.explanation}
                    </td>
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
