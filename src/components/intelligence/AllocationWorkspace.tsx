import { useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  CheckCircle2,
  Container as ContainerIcon,
  Gauge,
  History,
  Info,
  Ship,
  Sparkles,
  Tractor,
  Warehouse,
  XCircle,
} from 'lucide-react'
import { Badge, Button, Divider, EmptyState, Panel, PanelHeader, TONE_STYLES } from '@/components/ui/Primitives'
import { SectionLabel } from '@/components/ui/Primitives'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { useIntelligenceStore } from '@/store/useIntelligenceStore'
import { ConnectedAllocationWorkspace } from './ConnectedAllocationWorkspace'
import { deriveAllocation, type AllocationCategory, type AllocationCandidate, type AllocationCategoryId } from '@/simulation/allocation'
import type { SimSnapshot } from '@/simulation/kpis'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'
import { ConfirmDialog, ConstraintRow, scoreTone, ScoreBadge, ScoreBar, StatRow } from './Shared'

const CATEGORY_ICON: Record<AllocationCategoryId, typeof Ship> = {
  berth: Ship,
  crane: Gauge,
  tractor: Tractor,
  warehouse: Warehouse,
  dispatch: ContainerIcon,
}

const STATUS_TONE = {
  ready: 'positive',
  blocked: 'critical',
  idle: 'inactive',
} as const

type Flash = { tone: 'positive' | 'critical'; message: string } | null

type PendingCommit = {
  categoryId: AllocationCategoryId
  taskId: string
  candidateId: string
  label: string
  willMutate: boolean
}

function actionWillMutate(category: AllocationCategory, s: SimSnapshot): boolean {
  const apply = category.apply
  if (apply.kind === 'reassignBerth') {
    const ship = s.ships.find((v) => v.id === apply.shipId)
    return Boolean(ship && ship.berthId !== apply.berthId)
  }
  if (apply.kind === 'assignDriver') {
    const truck = s.trucks.find((v) => v.id === apply.truckId)
    return Boolean(truck && truck.driverId !== (apply.driverId ?? null))
  }
  return false
}

function previousAssignment(category: AllocationCategory, s: SimSnapshot): string {
  switch (category.id) {
    case 'berth': {
      const ship = s.ships.find((v) => v.id === category.task.id)
      return ship?.berthId ? `${ship.name} · ${ship.berthId}` : 'No berth allocated'
    }
    case 'crane': {
      const crane = s.cranes.find((c) => c.id === category.recommended?.id)
      return crane ? `${crane.id} · ${crane.status.toLowerCase()}` : 'No gantry assigned'
    }
    case 'tractor': {
      const [truckId] = (category.recommended?.id ?? ':').split(':')
      const truck = s.trucks.find((v) => v.id === truckId)
      const driver = truck?.driverId ? s.drivers.find((d) => d.id === truck.driverId) : null
      return truck ? `${truck.id} · ${driver ? driver.name : 'no driver'}` : 'No pairing'
    }
    case 'warehouse': {
      const box = s.containers.find((c) => c.id === category.task.id)
      return box ? `${box.id} · ${box.warehouseId}` : 'No shed booked'
    }
    case 'dispatch':
      return 'Current window sequence'
    default:
      return '—'
  }
}

/** Factor table for one candidate — the "Explain why" panel. */
function ExplainFactors({ candidate }: { candidate: AllocationCandidate }) {
  if (!candidate.factors.length) {
    return (
      <p className="px-3.5 py-4 text-[10.5px] leading-relaxed text-muted/70">
        This candidate carries no weighted factors — it is listed for comparison only.
      </p>
    )
  }
  return (
    <div className="divide-y divide-white/[0.045]">
      <div className="flex items-center justify-between px-3.5 py-1.5">
        <span className="hud-label">Factor</span>
        <span className="hud-label">Weighted contribution</span>
      </div>
      {candidate.factors.map((factor) => (
        <div key={factor.key} className="px-3.5 py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-medium text-ink/90">{factor.label}</span>
            <span className="font-mono text-[9.5px] tabular-nums text-muted/70">
              {Math.round(factor.weight * 100)}% weight · +{factor.points.toFixed(1)}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className={cn('h-full rounded-full', TONE_STYLES[scoreTone(factor.value * 100)].dot)}
                style={{ width: `${Math.max(2, factor.value * 100)}%` }}
              />
            </div>
            <span className="w-9 shrink-0 text-right font-mono text-[9px] text-muted/60">
              {Math.round(factor.value * 100)}%
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-muted/75">{factor.explanation}</p>
        </div>
      ))}
      <div className="flex items-center justify-between px-3.5 py-2">
        <span className="text-[10px] uppercase tracking-[0.12em] text-muted/60">Weighted total</span>
        <ScoreBadge score={candidate.score} size={12} />
      </div>
    </div>
  )
}

/** Comparison card for recommended vs alternative allocations. */
function CompareCard({
  candidate,
  role,
  active,
  onSelect,
}: {
  candidate: AllocationCandidate
  role: string
  active: boolean
  onSelect: () => void
}) {
  return (
    <button
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col gap-2 rounded-lg border p-2.5 text-left transition-colors',
        active ? 'border-cyan/35 bg-cyan/[0.06]' : 'border-white/[0.07] bg-white/[0.02] hover:border-white/15',
      )}
      aria-pressed={active}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[8.5px] uppercase tracking-[0.14em] text-muted/60">{role}</p>
          <p className="truncate font-mono text-[11.5px] text-ink">{candidate.label}</p>
          <p className="truncate text-[10px] text-muted/70">{candidate.subtitle}</p>
        </div>
        <Badge tone={candidate.eligible ? scoreTone(candidate.score) : 'critical'} className="shrink-0 px-1.5 py-0 text-[9px]">
          {candidate.eligible ? 'feasible' : 'blocked'}
        </Badge>
      </div>
      <ScoreBar score={candidate.score} />
      <div className="space-y-0.5">
        <StatRow label="Est. wait" value={candidate.estimatedWaitMin === null ? 'n/a' : candidate.estimatedWaitMin <= 0 ? 'now' : `${Math.round(candidate.estimatedWaitMin)} min`} />
        <StatRow label="Capacity" value={candidate.capacity} />
      </div>
      {candidate.blockers.length ? (
        <p className="text-[9.5px] leading-snug text-critical/85">{candidate.blockers[0]}</p>
      ) : (
        <p className="text-[9.5px] leading-snug text-muted/65">Passes every hard constraint for this task.</p>
      )}
    </button>
  )
}

export function AllocationWorkspace() {
  const appMode = useBackendStore((s) => s.appMode)
  if (appMode === 'connected') return <ConnectedAllocationWorkspace />
  return <LocalAllocationWorkspace />
}

function LocalAllocationWorkspace() {
  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const containers = usePortStore((s) => s.containers)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)
  const reassignBerth = usePortStore((s) => s.reassignBerth)
  const assignDriver = usePortStore((s) => s.assignDriver)
  const pushEvent = usePortStore((s) => s.pushEvent)

  const focus = useIntelligenceStore((s) => s.focus)
  const setFocus = useIntelligenceStore((s) => s.setFocus)
  const decisions = useIntelligenceStore((s) => s.decisions)
  const commitAllocation = useIntelligenceStore((s) => s.commitAllocation)
  const rejectRecommendation = useIntelligenceStore((s) => s.rejectRecommendation)

  const snapshot = useMemo<SimSnapshot>(
    () => ({ simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train }),
    [simTime, ships, berths, cranes, trucks, drivers, containers, warehouses, train],
  )

  const categories = useMemo(() => deriveAllocation(snapshot), [snapshot])
  const active = categories.find((entry) => entry.id === focus) ?? categories[0]

  const [inspectId, setInspectId] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [dialog, setDialog] = useState<'commit' | 'reject' | null>(null)
  const [pendingCommit, setPendingCommit] = useState<PendingCommit | null>(null)
  const [rejectReason, setRejectReason] = useState('Window not confirmed yet')
  const [flash, setFlash] = useState<Flash>(null)

  const compared = [active.recommended, ...active.alternatives].filter(Boolean) as AllocationCandidate[]
  const inspected =
    compared.find((candidate) => candidate.id === inspectId) ?? active.recommended ?? compared[0] ?? null

  const previous = previousAssignment(active, snapshot)
  const willMutate = actionWillMutate(active, snapshot)
  const duplicate = decisions.find(
    (entry) =>
      entry.category === active.id &&
      (entry.taskId === undefined || entry.taskId === active.task.id) &&
      entry.resource === active.recommended?.id &&
      entry.previous === previous &&
      entry.status !== 'rejected',
  )

  const selectCategory = (id: AllocationCategoryId) => {
    setFocus(id)
    setInspectId(null)
    setPreviewing(false)
    setPendingCommit(null)
    setFlash(null)
  }

  const openCommitDialog = () => {
    if (!active.recommended || !active.recommended.eligible) return
    setPendingCommit({
      categoryId: active.id,
      taskId: active.task.id,
      candidateId: active.recommended.id,
      label: active.recommended.label,
      willMutate,
    })
    setDialog('commit')
  }

  const commit = () => {
    const candidate = active.recommended
    if (
      !candidate ||
      !candidate.eligible ||
      (pendingCommit &&
        (active.id !== pendingCommit.categoryId ||
          active.task.id !== pendingCommit.taskId ||
          candidate.id !== pendingCommit.candidateId ||
          willMutate !== pendingCommit.willMutate))
    ) {
      if (candidate) {
        rejectRecommendation({
          category: active,
          candidate,
          reason: 'Stale recommendation: live simulation state changed before confirm',
          at: simTime,
        })
      }
      setFlash({
        tone: 'critical',
        message: 'Recommendation became stale because live simulation state changed before confirmation and was rejected.',
      })
      setPendingCommit(null)
      setDialog(null)
      return
    }

    const apply = active.apply
    let applied = true
    let mutated = false
    let detail = 'Advisory decision recorded against the live clock (no live entity state changed).'

    if (apply.kind === 'reassignBerth' && willMutate) {
      reassignBerth(apply.shipId, apply.berthId)
      const ship = usePortStore.getState().ships.find((v) => v.id === apply.shipId)
      applied = ship?.berthId === apply.berthId
      mutated = applied
      detail = applied
        ? 'Re-berth committed through the Phase 4 workflow (entity berthId updated).'
        : 'The berth workflow rejected this reassignment — constraints changed before commit.'
    } else if (apply.kind === 'assignDriver' && willMutate) {
      assignDriver(apply.truckId, apply.driverId)
      const truck = usePortStore.getState().trucks.find((v) => v.id === apply.truckId)
      applied = truck?.driverId === (apply.driverId ?? null)
      mutated = applied
      detail = applied
        ? 'Driver pairing written to live tractor and driver state.'
        : 'The pairing was rejected by the duty or workshop maintenance rules.'
    } else {
      pushEvent({
        t: simTime,
        category: 'system',
        severity: 'info',
        title: `Advisory decision recorded · ${candidate.label}`,
        detail: `${active.title}: ${candidate.label} logged with score ${candidate.score}/100 (advisory confirmation only; no entity field modified).`,
      })
    }

    if (!applied) {
      rejectRecommendation({
        category: active,
        candidate,
        reason: detail,
        at: simTime,
      })
      setFlash({ tone: 'critical', message: detail })
      setPendingCommit(null)
      setDialog(null)
      return
    }

    commitAllocation({
      category: active,
      candidate,
      previous,
      reason: active.task.detail,
      at: simTime,
      status: mutated ? 'committed' : 'advisory',
    })
    setPendingCommit(null)
    setDialog(null)
    setPreviewing(false)
    setFlash({
      tone: 'positive',
      message: mutated
        ? `${candidate.label} allocated. ${detail}`
        : `${candidate.label} advisory decision recorded. ${detail}`,
    })
  }

  const reject = () => {
    const candidate = active.recommended
    if (!candidate) return
    rejectRecommendation({ category: active, candidate, reason: rejectReason, at: simTime })
    setPendingCommit(null)
    setDialog(null)
    setFlash({ tone: 'critical', message: `Recommendation for ${candidate.label} rejected — ${rejectReason.toLowerCase()}.` })
  }

  const Icon = CATEGORY_ICON[active.id]

  return (
    <div className="space-y-3">
      {/* Category selector */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {categories.map((category) => {
          const CatIcon = CATEGORY_ICON[category.id]
          const selected = category.id === active.id
          const score = category.recommended?.score ?? 0
          return (
            <button
              key={category.id}
              onClick={() => selectCategory(category.id)}
              aria-pressed={selected}
              className={cn(
                'rounded-lg border p-2.5 text-left transition-colors',
                selected
                  ? 'border-cyan/35 bg-cyan/[0.07]'
                  : 'border-white/[0.07] bg-white/[0.02] hover:border-white/15 hover:bg-white/[0.04]',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <CatIcon className={cn('h-3.5 w-3.5 shrink-0', selected ? 'text-cyan' : 'text-muted/70')} strokeWidth={1.9} />
                  <span className="truncate text-[11px] font-medium text-ink/90">{category.title}</span>
                </div>
                <Badge tone={STATUS_TONE[category.status]} className="shrink-0 px-1.5 py-0 text-[8.5px]">
                  {category.status}
                </Badge>
              </div>
              <p className="mt-1.5 truncate text-[10px] text-muted/70">{category.task.label}</p>
              {category.status === 'ready' ? (
                <ScoreBar score={score} className="mt-1.5" />
              ) : (
                <p className="mt-1.5 text-[9.5px] text-muted/50">
                  {category.status === 'blocked' ? 'No feasible option this window' : 'Nothing to allocate'}
                </p>
              )}
            </button>
          )
        })}
      </div>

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
        {/* Situation */}
        <Panel className="flex flex-col overflow-hidden xl:col-span-4">
          <PanelHeader
            title="Current situation"
            eyebrow={active.title}
            icon={Icon}
            right={<Badge tone={STATUS_TONE[active.status]}>{active.status}</Badge>}
          />
          <div className="space-y-2 px-3.5 pb-3 pt-2">
            <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2">
              <p className="text-[11.5px] font-medium leading-snug text-ink">{active.task.label}</p>
              <p className="mt-1 text-[10px] leading-relaxed text-muted/80">{active.task.detail}</p>
            </div>
            <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-1.5">
              {active.situation.map((row) => (
                <StatRow key={row.label} label={row.label} value={row.value} tone={row.tone} />
              ))}
            </div>
            {active.constraints.length ? (
              <>
                <SectionLabel>Constraints</SectionLabel>
                <div>
                  {active.constraints.map((row) => (
                    <ConstraintRow key={row.label} label={row.label} detail={row.detail} ok={row.ok} />
                  ))}
                </div>
              </>
            ) : null}
          </div>
        </Panel>

        {/* Recommendation */}
        <Panel className="flex flex-col overflow-hidden xl:col-span-8">
          <PanelHeader
            title="Recommended allocation"
            eyebrow="Weighted heuristic · explainable, not optimal"
            icon={Sparkles}
            right={
              active.recommended ? (
                <div className="text-right">
                  <ScoreBadge score={active.recommended.score} size={18} />
                  <p className="mt-0.5 text-[8.5px] uppercase tracking-[0.14em] text-muted/60">allocation score</p>
                </div>
              ) : null
            }
          />
          {active.recommended ? (
            <div className="space-y-2.5 px-3.5 pb-3 pt-1.5">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-[13px] text-ink">{active.recommended.label}</p>
                  <p className="text-[10.5px] text-muted/75">{active.recommended.subtitle}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={scoreTone(active.recommended.score)}>
                    {active.recommended.eligible ? 'feasible' : 'blocked'}
                  </Badge>
                  <Badge tone="inactive">
                    wait{' '}
                    {active.recommended.estimatedWaitMin === null
                      ? 'n/a'
                      : active.recommended.estimatedWaitMin <= 0
                        ? 'now'
                        : `${Math.round(active.recommended.estimatedWaitMin)} min`}
                  </Badge>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2">
                  <p className="hud-label">Previous assignment</p>
                  <p className="mt-1 text-[10.5px] leading-snug text-ink/85">{previous}</p>
                </div>
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2">
                  <p className="hud-label">Proposed</p>
                  <p className="mt-1 text-[10.5px] leading-snug text-ink/85">{active.recommended.label}</p>
                </div>
                <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2">
                  <p className="hud-label">Action mode</p>
                  <p className="mt-1 text-[10.5px] leading-snug text-ink/85">
                    {willMutate ? 'Updates live entity state' : 'Advisory log only (no entity change)'}
                  </p>
                </div>
              </div>

              {previewing ? (
                <div className="rounded-lg border border-cyan/20 bg-cyan/[0.05] px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <Info className="h-3 w-3 text-cyan" />
                    <p className="text-[9.5px] font-semibold uppercase tracking-[0.14em] text-cyan/90">Preview</p>
                  </div>
                  <ul className="mt-1.5 space-y-1 text-[10.5px] leading-relaxed text-muted">
                    <li>
                      Previous state: <span className="text-ink/85">{previous}</span>
                    </li>
                    <li>
                      New state: <span className="text-ink/85">{active.recommended.label}</span> · score{' '}
                      <span className="text-ink/85">{active.recommended.score}/100</span>
                    </li>
                    {active.recommended.factors
                      .slice()
                      .sort((a, b) => b.points - a.points)
                      .slice(0, 2)
                      .map((factor) => (
                        <li key={factor.key}>
                          Strongest factor: <span className="text-ink/85">{factor.label}</span> — {factor.explanation}
                        </li>
                      ))}
                    <li>{active.note}</li>
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="secondary" onClick={() => setPreviewing((value) => !value)}>
                  {previewing ? 'Hide preview' : 'Preview recommendation'}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={openCommitDialog}
                  disabled={!active.recommended.eligible || Boolean(duplicate)}
                >
                  {duplicate
                    ? willMutate
                      ? 'Committed this window'
                      : 'Recorded this window'
                    : willMutate
                      ? 'Commit allocation'
                      : 'Record advisory decision'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setDialog('reject')}>
                  Reject
                </Button>
                <span className="ml-auto text-[9.5px] text-muted/55">
                  {willMutate
                    ? 'Committing updates the live entity assignment.'
                    : 'Advisory record only — live entity fields are unchanged.'}
                </span>
              </div>
              {active.status === 'blocked' ? (
                <p className="text-[10px] leading-relaxed text-critical/85">
                  No candidate passes every hard constraint for this window. The engine will not force an infeasible
                  assignment; alternatives stay visible with their blocking rules.
                </p>
              ) : null}
            </div>
          ) : (
            <EmptyState
              icon={Info}
              title="No actionable recommendation"
              description={active.note}
            />
          )}
        </Panel>
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Explain why"
            eyebrow={inspected ? `${inspected.label} · weighted scoring breakdown` : 'No candidate selected'}
            icon={ArrowRightLeft}
            right={<Badge tone="inactive">heuristic</Badge>}
          />
          {inspected ? <ExplainFactors candidate={inspected} /> : null}
          <p className="border-t border-white/[0.05] px-3.5 py-2 text-[9px] leading-relaxed text-muted/55">
            Each factor is normalised to 0–100 % before weighting, so the points add up to the score. Weights are fixed
            per category by the engine and shown above — this is a transparent ranking, not a proof of the optimal
            allocation.
          </p>
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader
            title="Recommendation comparison"
            eyebrow="Recommended vs alternatives on the same task"
            icon={ArrowRightLeft}
            right={<Badge tone="inactive">{compared.length} options</Badge>}
          />
          {compared.length ? (
            <>
              <div className="grid gap-2 px-3 pb-2 pt-1.5 sm:grid-cols-3">
                {compared.slice(0, 3).map((candidate, index) => (
                  <CompareCard
                    key={candidate.id}
                    candidate={candidate}
                    role={index === 0 ? 'Recommended' : `Alternative ${index}`}
                    active={inspected?.id === candidate.id}
                    onSelect={() => setInspectId(candidate.id)}
                  />
                ))}
              </div>
              <div className="px-3 pb-3">
                <Divider className="mb-2" />
                <p className="text-[9.5px] leading-relaxed text-muted/60">
                  {compared.length === 1
                    ? 'Only one feasible option exists for this task, so no meaningful alternative can be offered.'
                    : 'Alternatives are ranked on the same factor set. Selecting a card switches the Explain why breakdown above; only the recommended option can be committed from this panel.'}
                </p>
              </div>
            </>
          ) : (
            <EmptyState icon={Info} title="No alternatives" description="Nothing to compare for this category in the current window." />
          )}
        </Panel>
      </div>

      {/* History */}
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Allocation history"
          eyebrow="Decisions recorded against the simulation clock"
          icon={History}
          right={<Badge tone="inactive">{decisions.length} entries</Badge>}
        />
        {decisions.length ? (
          <div className="overflow-x-auto scroll-thin">
            <table className="w-full min-w-[860px] border-collapse text-left">
              <thead>
                <tr className="border-y border-white/[0.06]">
                  <th className="hud-label px-3 py-1.5 font-semibold">Sim time</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Category</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Resource</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Previous</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Reason</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Score</th>
                  <th className="hud-label px-3 py-1.5 text-right font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((entry) => (
                  <tr key={entry.id} className="border-b border-white/[0.035] last:border-0 hover:bg-white/[0.03]">
                    <td className="px-3 py-1.5 font-mono text-[10px] tabular-nums text-muted">{formatSimClock(entry.at)}</td>
                    <td className="px-2 py-1.5 text-[10.5px] text-ink/85">{entry.categoryLabel}</td>
                    <td className="px-2 py-1.5 font-mono text-[10.5px] text-ink/85">{entry.resourceLabel}</td>
                    <td className="max-w-[190px] truncate px-2 py-1.5 text-[10px] text-muted/80">{entry.previous}</td>
                    <td className="max-w-[280px] px-2 py-1.5 text-[10px] leading-snug text-muted/75">{entry.reason}</td>
                    <td className="px-2 py-1.5">
                      <ScoreBadge score={entry.score} size={10.5} />
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <Badge
                        tone={
                          entry.status === 'committed'
                            ? 'positive'
                            : entry.status === 'advisory'
                              ? 'active'
                              : 'critical'
                        }
                        className="px-1.5 py-0 text-[9px]"
                      >
                        {entry.status === 'committed'
                          ? entry.mode === 'automatic'
                            ? 'auto'
                            : 'committed'
                          : entry.status === 'advisory'
                            ? 'advisory'
                            : 'rejected'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={History}
            title="No allocation decisions yet"
            description="Commit or reject a recommendation and the decision, its previous assignment and its reason appear here with a simulation timestamp."
          />
        )}
        <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
          Simulated decision log. Every entry is derived from live state at the moment of the decision — no historical
          performance figures are stored or implied.
        </p>
      </Panel>

      <ConfirmDialog
        open={dialog === 'commit'}
        title={pendingCommit?.willMutate ? 'Commit this allocation?' : 'Record advisory decision?'}
        description={
          active.recommended
            ? `${active.recommended.label} · score ${active.recommended.score}/100 for ${active.title.toLowerCase()}.`
            : undefined
        }
        confirmLabel={pendingCommit?.willMutate ? 'Commit allocation' : 'Record advisory decision'}
        onConfirm={commit}
        onCancel={() => {
          setPendingCommit(null)
          setDialog(null)
        }}
      >
        <div className="space-y-1.5">
          <p>
            Previous: <span className="text-ink/85">{previous}</span>
          </p>
          <p>
            New: <span className="text-ink/85">{active.recommended?.label ?? '—'}</span>
          </p>
          <p className="text-[10.5px] text-muted/70">
            {pendingCommit?.willMutate
              ? 'This writes the assignment to live simulation state immediately, even while the clock is paused.'
              : 'This recommendation is an advisory confirmation only (no entity assignment field is modified); it logs to decision history and the event timeline.'}
          </p>
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === 'reject'}
        title="Reject this recommendation?"
        description="The recommendation is logged as rejected with your reason. Nothing in the live scenario changes."
        confirmLabel="Reject recommendation"
        tone="critical"
        onConfirm={reject}
        onCancel={() => setDialog(null)}
      >
        <label className="flex flex-col gap-1">
          <span className="hud-label">Reason</span>
          <select
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            className="h-8 w-full rounded-md border border-white/10 bg-[#0a1925] px-2 text-[11px] text-ink outline-none focus:border-cyan/40"
          >
            <option>Window not confirmed yet</option>
            <option>Lower-ranked option preferred</option>
            <option>Awaiting engineering clearance</option>
            <option>Operator override — plan differs</option>
          </select>
        </label>
      </ConfirmDialog>
    </div>
  )
}
