import { Badge, Button } from '@/components/ui/Primitives'
import { SimulationClock } from '@/components/SimControls'
import { NavLink, useParams } from 'react-router-dom'
import { ArrowUpRight, Info, ShieldCheck, Sparkles } from 'lucide-react'
import { AllocationWorkspace } from '@/components/intelligence/AllocationWorkspace'
import { RecoveryWorkspace } from '@/components/intelligence/RecoveryWorkspace'
import { WhatIfWorkspace } from '@/components/intelligence/WhatIfWorkspace'
import { decisionSummary, useIntelligenceStore } from '@/store/useIntelligenceStore'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { cn } from '@/utils/math'

const TABS = [
  { id: 'allocation', label: 'Allocation intelligence', hint: 'Explainable, weighted allocation across five categories' },
  { id: 'recovery', label: 'Self-healing recovery', hint: 'Disruption simulation, impact, recovery and delay ripple' },
  { id: 'what-if', label: 'What-if & race view', hint: 'Original, disrupted and recovery plans side by side' },
] as const

type TabId = (typeof TABS)[number]['id']

export default function IntelligencePage() {
  const { tab } = useParams<{ tab?: string }>()
  const active: TabId = (TABS.find((entry) => entry.id === tab)?.id ?? 'allocation') as TabId
  const current = TABS.find((entry) => entry.id === active)!

  const decisions = useIntelligenceStore((s) => s.decisions)
  const disruption = useIntelligenceStore((s) => s.disruption)
  const localSummary = decisionSummary(decisions)

  const appMode = useBackendStore((s) => s.appMode)
  const isConnected = appMode === 'connected'
  const allocationHistory = useBackendStore((s) => s.allocationHistory)
  const recoveryHistory = useBackendStore((s) => s.recoveryHistory)
  const backendDisruptions = useBackendStore((s) => s.disruptions)

  const cranes = usePortStore((s) => s.cranes)
  const failed = cranes.filter((crane) => crane.status === 'Failed').length

  const summary = isConnected
    ? {
        committed:
          (allocationHistory?.history.filter((h) => h.outcome === 'committed').length ?? 0) +
          recoveryHistory.filter((r) => r.executed).length,
        advisory: recoveryHistory.filter((r) => !r.executed).length,
        rejected: allocationHistory?.history.filter((h) => h.outcome === 'rejected').length ?? 0,
      }
    : localSummary
  const activeDisruptionCount = isConnected
    ? backendDisruptions.filter((d) => d.operationalStatus !== 'resolved').length
    : disruption
      ? 1
      : 0

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden scroll-thin">
      <div className="mx-auto w-full max-w-[1760px] px-3 pb-8 pt-4 sm:px-4 lg:px-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="label-chip border-cyan/25 bg-cyan/[0.07] text-cyan/90">Intelligence</span>
              <Badge tone="warning" pulse className="px-2 py-1 text-[9px]">
                Simulated data — decisions change live state
              </Badge>
            </div>
            <h1 className="mt-2.5 text-[22px] font-semibold leading-tight tracking-[-0.02em] sm:text-[25px]">
              Allocation & self-healing
            </h1>
            <p className="mt-1.5 max-w-[760px] text-[11.5px] leading-relaxed text-muted sm:text-[12px]">
              Every figure below is derived from the same simulation snapshot the digital twin renders. Allocation scores
              are a transparent weighted heuristic, recovery plans are feasibility-checked options, and any projection is
              labelled as a modelled estimate — never a measured real-world result.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
              <SimulationClock compact />
              <span className="h-6 w-px bg-white/10" />
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{summary.committed}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Committed</div>
              </div>
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{summary.advisory}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Advisory</div>
              </div>
              <div className="leading-none">
                <div className="font-mono text-[11px] text-ink">{summary.rejected}</div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">Rejected</div>
              </div>
              <div className="leading-none">
                <div className={cn('font-mono text-[11px]', activeDisruptionCount > 0 ? 'text-amber' : 'text-ink')}>
                  {activeDisruptionCount > 0 ? String(activeDisruptionCount) : failed ? String(failed) : '0'}
                </div>
                <div className="mt-0.5 text-[8px] uppercase tracking-[0.16em] text-muted/60">
                  {activeDisruptionCount > 0 ? 'Disruptions' : 'Failures'}
                </div>
              </div>
            </div>
            <NavLink to="/command-center">
              <Button variant="secondary" size="sm" icon={ArrowUpRight}>
                Command Center
              </Button>
            </NavLink>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1 rounded-lg border border-white/10 bg-white/[0.025] p-1">
          {TABS.map((entry) => (
            <NavLink
              key={entry.id}
              to={`/intelligence/${entry.id}`}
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
          {active === 'allocation' ? <AllocationWorkspace /> : null}
          {active === 'recovery' ? <RecoveryWorkspace /> : null}
          {active === 'what-if' ? <WhatIfWorkspace /> : null}
        </div>

        <div className="mt-4 flex flex-wrap items-start gap-2 rounded-xl border border-amber/20 bg-amber/[0.05] px-3.5 py-2.5">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber/80" strokeWidth={2} />
          <p className="flex-1 text-[10px] leading-relaxed text-muted">
            <span className="font-medium text-amber/90">Simulated demonstration. </span>
            Disruptions are injected into the local seeded scenario and recovery actions run against the same Zustand
            state the twin, KPIs and charts read. The backend boundary is typed but not connected: no live AIS, GPS, IoT
            or port-authority feed is present, and no allocation or recovery outcome is guaranteed.
          </p>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1 text-[9px] uppercase tracking-[0.12em] text-muted/60">
              <Sparkles className="h-3 w-3" /> explainable
            </span>
            <span className="flex items-center gap-1 text-[9px] uppercase tracking-[0.12em] text-muted/60">
              <ShieldCheck className="h-3 w-3" /> advisory by default
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
