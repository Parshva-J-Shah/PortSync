/**
 * PortSync — Phase 5/6 decision state.
 *
 * This store holds ONLY operator decisions, disruption records and the
 * recovery timeline. Operational entities (ships, berths, cranes, trucks,
 * containers, warehouses) remain owned by `usePortStore`; nothing here
 * duplicates or competes with simulation state.
 */

import { create } from 'zustand'
import type { AllocationCategory, AllocationCategoryId, AllocationCandidate } from '@/simulation/allocation'
import type { DisruptionRecord, DisruptionType, RecoveryPlan } from '@/simulation/recovery'
import { DISRUPTION_BY_KIND } from '@/simulation/recovery'
import type { KpiValues } from '@/simulation/kpis'
import { usePortStore } from '@/store/usePortStore'

export type DecisionStatus = 'committed' | 'advisory' | 'rejected'
export type DecisionMode = 'manual' | 'automatic'

export interface DecisionRecord {
  id: string
  category: AllocationCategoryId
  categoryLabel: string
  taskId?: string
  resource: string
  resourceLabel: string
  previous: string
  reason: string
  score: number
  at: number
  status: DecisionStatus
  mode: DecisionMode
}

export type RecoveryStage = 'detected' | 'analyzed' | 'recommended' | 'approved' | 'executed' | 'stabilized'

export interface RecoveryLogEntry {
  key: RecoveryStage
  label: string
  at: number
  detail: string
}

interface IntelligenceState {
  decisions: DecisionRecord[]
  /** Category currently in focus in the allocation workspace. */
  focus: AllocationCategoryId

  disruption: DisruptionRecord | null
  timeline: RecoveryLogEntry[]
  approvedPlanId: string | null
  executedPlanId: string | null
  /** Advisory by default; automatic recovery must be armed explicitly. */
  autoMode: boolean
  autoArmed: boolean

  setFocus: (id: AllocationCategoryId) => void
  commitAllocation: (args: {
    category: AllocationCategory
    candidate: AllocationCandidate
    previous: string
    reason: string
    at: number
    status?: 'committed' | 'advisory'
    mode?: DecisionMode
  }) => DecisionRecord
  rejectRecommendation: (args: {
    category: AllocationCategory
    candidate: AllocationCandidate
    reason: string
    at: number
  }) => DecisionRecord

  applyDisruption: (args: {
    kind: DisruptionType
    targetId: string | null
    affectedTruckId?: string | null
    minutes: number
    at: number
    baseline: KpiValues
    note: string
  }) => DisruptionRecord
  logRecovery: (stage: RecoveryStage, at: number, detail: string) => void
  approvePlan: (plan: RecoveryPlan, at: number) => void
  markExecuted: (plan: RecoveryPlan, at: number) => void
  markStabilized: (at: number) => void
  setAutoMode: (on: boolean) => void
  clearDisruption: () => void
  reset: () => void
}

export const STAGE_LABEL: Record<RecoveryStage, string> = {
  detected: 'Disruption detected',
  analyzed: 'Impact analysed',
  recommended: 'Recovery recommended',
  approved: 'Recovery approved',
  executed: 'Recovery executed',
  stabilized: 'Operations stabilised',
}

let seq = 0
const nextId = (prefix: string) => `${prefix}-${++seq}`

export const useIntelligenceStore = create<IntelligenceState>()((set, get) => ({
  decisions: [],
  focus: 'berth',
  disruption: null,
  timeline: [],
  approvedPlanId: null,
  executedPlanId: null,
  autoMode: false,
  autoArmed: false,

  setFocus: (id) => set({ focus: id }),

  commitAllocation: ({ category, candidate, previous, reason, at, status = 'committed', mode = 'manual' }) => {
    const record: DecisionRecord = {
      id: nextId('alloc'),
      category: category.id,
      categoryLabel: category.title,
      taskId: category.task.id,
      resource: candidate.id,
      resourceLabel: candidate.label,
      previous,
      reason,
      score: candidate.score,
      at,
      status,
      mode,
    }
    set((state) => ({ decisions: [record, ...state.decisions].slice(0, 60) }))
    return record
  },

  rejectRecommendation: ({ category, candidate, reason, at }) => {
    const record: DecisionRecord = {
      id: nextId('alloc'),
      category: category.id,
      categoryLabel: category.title,
      taskId: category.task.id,
      resource: candidate.id,
      resourceLabel: candidate.label,
      previous: '—',
      reason,
      score: candidate.score,
      at,
      status: 'rejected',
      mode: 'manual',
    }
    set((state) => ({ decisions: [record, ...state.decisions].slice(0, 60) }))
    return record
  },

  applyDisruption: ({ kind, targetId, affectedTruckId, minutes, at, baseline, note }) => {
    const spec = DISRUPTION_BY_KIND[kind]
    const record: DisruptionRecord = {
      id: nextId('dis'),
      kind,
      label: spec.label,
      targetId,
      affectedTruckId,
      minutes,
      appliedAt: at,
      baseline,
      note,
    }
    set({
      disruption: record,
      approvedPlanId: null,
      executedPlanId: null,
      timeline: [
        {
          key: 'detected',
          label: STAGE_LABEL.detected,
          at,
          detail: `${spec.label}${targetId ? ` · ${targetId}` : ''} injected into the live scenario.`,
        },
        {
          key: 'analyzed',
          label: STAGE_LABEL.analyzed,
          at,
          detail: 'Dependency chain re-evaluated from the live snapshot.',
        },
      ],
    })
    return record
  },

  logRecovery: (stage, at, detail) =>
    set((state) => {
      if (state.timeline.some((entry) => entry.key === stage)) return state
      return {
        timeline: [...state.timeline, { key: stage, label: STAGE_LABEL[stage], at, detail }],
      }
    }),

  approvePlan: (plan, at) => {
    const state = get()
    if (state.approvedPlanId === plan.id) return
    set({
      approvedPlanId: plan.id,
      timeline: state.timeline.some((entry) => entry.key === 'approved')
        ? state.timeline
        : [
            ...state.timeline,
            {
              key: 'approved',
              label: STAGE_LABEL.approved,
              at,
              detail: `${plan.title} approved by the operator.`,
            },
          ],
    })
  },

  markExecuted: (plan, at) => {
    const state = get()
    if (state.executedPlanId === plan.id) return
    set({
      executedPlanId: plan.id,
      timeline: state.timeline.some((entry) => entry.key === 'executed')
        ? state.timeline
        : [
            ...state.timeline,
            {
              key: 'executed',
              label: STAGE_LABEL.executed,
              at,
              detail: `${plan.actions.map((action) => action.label).join(' · ')} applied to live state.`,
            },
          ],
    })
  },

  markStabilized: (at) =>
    set((state) => {
      if (state.timeline.some((entry) => entry.key === 'stabilized')) return state
      return {
        timeline: [
          ...state.timeline,
          {
            key: 'stabilized',
            label: STAGE_LABEL.stabilized,
            at,
            detail: 'No outstanding impact remains on the affected dependency chain.',
          },
        ],
      }
    }),

  setAutoMode: (on) => set({ autoMode: on, autoArmed: on }),

  clearDisruption: () =>
    set({
      disruption: null,
      timeline: [],
      approvedPlanId: null,
      executedPlanId: null,
    }),

  reset: () =>
    set({
      decisions: [],
      focus: 'berth',
      disruption: null,
      timeline: [],
      approvedPlanId: null,
      executedPlanId: null,
      autoMode: false,
      autoArmed: false,
    }),
}))

// Keep decision & recovery history aligned when the simulation clock resets to t = 0.
usePortStore.subscribe((state, prevState) => {
  if (state.simTime < prevState.simTime && state.simTime === 0) {
    useIntelligenceStore.getState().reset()
  }
})

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

/** Human-readable count for the intelligence header. */
export function decisionSummary(decisions: DecisionRecord[]) {
  const committed = decisions.filter((entry) => entry.status === 'committed')
  const advisory = decisions.filter((entry) => entry.status === 'advisory')
  return {
    total: decisions.length,
    committed: committed.length,
    advisory: advisory.length,
    rejected: decisions.filter((entry) => entry.status === 'rejected').length,
    manual: committed.filter((entry) => entry.mode === 'manual').length,
    automatic: committed.filter((entry) => entry.mode === 'automatic').length,
  }
}
