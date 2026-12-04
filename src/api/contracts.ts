/**
 * PortSync — typed backend integration boundary (Phase 5/6).
 *
 * The Python/FastAPI backend (Stages 2–8, `portsync-backend/`) already exposes
 * the routes described in API_CONTRACT.md. This module is the ONLY place the
 * frontend is allowed to talk to it. It is intentionally not wired into the UI
 * yet: the local simulation adapter still owns state, and switching over is a
 * separate integration task.
 *
 * Rules this boundary encodes, so the future integration cannot drift:
 *   - the UI never receives raw provider payloads, only these shapes;
 *   - commit calls carry `expectedStateVersion` so a stale plan is rejected;
 *   - automatic recovery requires `allowAutomatic` AND an armed client mode;
 *   - every response stays labelled as simulated on the surface.
 */

import type {
  AllocationCategoryId,
  AllocationFactor,
} from '@/simulation/allocation'
import type { KpiValues } from '@/simulation/kpis'
import type { DisruptionType } from '@/simulation/recovery'

/* ------------------------------------------------------------------ */
/* Transport                                                          */
/* ------------------------------------------------------------------ */

export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? ''

/** True when a backend base URL has been configured for this build. */
export const isBackendConfigured = () => API_BASE_URL.length > 0

export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown

  constructor(status: number, message: string, detail?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (!isBackendConfigured()) {
    throw new ApiError(0, 'Backend not configured — the frontend is running on the local simulation adapter.')
  }
  const response = await fetch(`${API_BASE_URL}/api/v1${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  if (!response.ok) {
    let detail: unknown = null
    try {
      detail = await response.json()
    } catch {
      detail = await response.text().catch(() => null)
    }
    throw new ApiError(response.status, `Request failed: ${response.status} ${response.statusText}`, detail)
  }
  return (await response.json()) as T
}

const get = <T>(path: string) => request<T>(path)
const post = <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) })

/* ------------------------------------------------------------------ */
/* Shared envelopes                                                   */
/* ------------------------------------------------------------------ */

export interface HealthResponse {
  service: string
  version: string
  source: string
  database: string
  simTime: number
  mode: 'running' | 'paused'
  speed: number
  seed: number
  scenarioId: string
}

export interface SimulationStateResponse {
  source: string
  simTime: number
  stateVersion: number
  kpis: KpiValues
}

/* ------------------------------------------------------------------ */
/* Allocations                                                        */
/* ------------------------------------------------------------------ */

export interface AllocationFactorDto extends AllocationFactor {}

export interface AllocationCandidateDto {
  resourceId: string
  resourceLabel: string
  totalScore: number
  eligible: boolean
  rejectedReason?: string
  estimatedWaitMin: number | null
  factors: AllocationFactorDto[]
}

export interface AllocationRecommendationDto {
  id: string
  category: AllocationCategoryId
  taskId: string
  taskLabel: string
  recommended: AllocationCandidateDto | null
  candidates: AllocationCandidateDto[]
  stateVersion: number
  generatedAt: number
}

export interface AllocationCommitRequest {
  recommendationId: string
  resourceId: string
  reason: string
  /** Rejected with 409 when the plan was built against an older state. */
  expectedStateVersion: number
}

export interface AllocationCommitResponse {
  decisionId: string
  status: 'committed' | 'rejected'
  stateVersion: number
  committedAt: number
}

export interface AllocationHistoryEntryDto {
  decisionId: string
  category: AllocationCategoryId
  resourceId: string
  previousResourceId: string | null
  reason: string
  mode: 'advisory' | 'automatic'
  status: 'committed' | 'rejected'
  decidedAt: number
  stateVersion: number
}

export const allocations = {
  overview: () => get<{ categories: AllocationRecommendationDto[] }>('/allocations'),
  recommendations: (category: AllocationCategoryId, targetId?: string) =>
    get<AllocationRecommendationDto>(
      `/allocations/recommendations?resourceKind=${encodeURIComponent(category)}${targetId ? `&targetId=${encodeURIComponent(targetId)}` : ''}`,
    ),
  preview: (body: { category: AllocationCategoryId; taskId: string }) =>
    post<AllocationRecommendationDto>('/allocations/preview', body),
  commit: (body: AllocationCommitRequest) => post<AllocationCommitResponse>('/allocations/commit', body),
  history: (limit = 50) => get<{ entries: AllocationHistoryEntryDto[] }>(`/allocations/history?limit=${limit}`),
}

/* ------------------------------------------------------------------ */
/* Recovery                                                           */
/* ------------------------------------------------------------------ */

export interface DisruptionDto {
  id: string
  kind: DisruptionType
  label: string
  targetId: string | null
  severity: number
  detectedAt: number
  status: 'active' | 'resolved'
}

export interface RecoveryPlanDto {
  id: string
  disruptionId: string
  title: string
  reason: string
  feasibility: number
  expectedImpact: string
  actions: { kind: string; label: string; detail: string }[]
  mode: 'advisory' | 'automatic'
}

export interface RecoveryExecuteRequest {
  planId: string
  mode: 'advisory' | 'automatic'
  /** Automatic execution is refused unless this is explicitly true. */
  allowAutomatic: boolean
  expectedStateVersion: number
}

export interface WhatIfRequest {
  disruptionId: string
  planId?: string
  alternativePlanId?: string
}

export interface WhatIfStrategyDto {
  id: 'baseline' | 'current' | 'recovery' | 'what_if'
  label: string
  estimated: boolean
  metrics: Partial<KpiValues>
}

export const recovery = {
  list: () => get<{ disruptions: DisruptionDto[] }>('/recovery/disruptions'),
  detail: (id: string) => get<{ disruption: DisruptionDto; plans: RecoveryPlanDto[] }>(`/recovery/disruptions/${id}`),
  inject: (body: { disruptionType: DisruptionType; targetId?: string; delayMinutes?: number; reason?: string }) =>
    post<{ disruption: DisruptionDto }>('/recovery/detect', { inject: body }),
  plan: (disruptionId: string) =>
    post<{ plans: RecoveryPlanDto[] }>('/recovery/plan', { disruptionId }),
  execute: (body: RecoveryExecuteRequest) => post<{ status: string; stateVersion: number }>('/recovery/execute', body),
  whatIf: (body: WhatIfRequest) => post<{ strategies: WhatIfStrategyDto[] }>('/recovery/what-if', body),
  config: {
    read: () => get<{ automaticModeEnabled: boolean }>('/recovery/config'),
    write: (automaticModeEnabled: boolean) =>
      request<{ automaticModeEnabled: boolean }>('/recovery/config', {
        method: 'PUT',
        body: JSON.stringify({ automaticModeEnabled }),
      }),
  },
}

/* ------------------------------------------------------------------ */
/* Race view                                                          */
/* ------------------------------------------------------------------ */

export interface RaceMetricDto {
  key: string
  label: string
  unit: string
  value: number
  estimated: boolean
}

export interface RaceCompareResponse {
  strategies: { id: string; label: string; metrics: RaceMetricDto[] }[]
  deltasVsBaseline: { key: string; delta: number }[]
  metricDefinitions: Record<string, string>
}

export const race = {
  compare: (body: { seed?: number; includeWhatIf?: boolean }) => post<RaceCompareResponse>('/race/compare', body),
}

/* ------------------------------------------------------------------ */
/* Health check                                                       */
/* ------------------------------------------------------------------ */

export const health = () => get<HealthResponse>('/health')
