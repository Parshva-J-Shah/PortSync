/**
 * PortSync — Central typed HTTP client for the FastAPI / SimPy backend (`/api/v1`).
 *
 * Every schema here mirrors the actual Pydantic v2 camelCase responses served by
 * `portsync-backend/app/`. All operational data stays explicitly labelled `SIMULATED`.
 */

import type {
  Berth,
  Container,
  ContainerStatus,
  Crane,
  Driver,
  PortEvent,
  Priority,
  Ship,
  SimMode,
  Train,
  Truck,
  Warehouse,
} from '@/types'
import type { KpiValues } from '@/simulation/kpis'

/* ------------------------------------------------------------------ */
/* Base URL & Transport                                               */
/* ------------------------------------------------------------------ */

const RAW_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim()
export const DEFAULT_BACKEND_URL = 'http://127.0.0.1:8000'
export const API_BASE_URL = (RAW_BASE && RAW_BASE.length > 0 ? RAW_BASE : DEFAULT_BACKEND_URL).replace(/\/+$/, '')

export function buildWsUrl(path: string): string {
  const wsBase = API_BASE_URL.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:')
  return `${wsBase}/api/v1${path}`
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail: unknown

  constructor(status: number, message: string, code = `HTTP_${status}`, detail?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.detail = detail
  }
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string }
  detail?: unknown
}

async function request<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<T> {
  const { timeoutMs = 8000, ...fetchInit } = init ?? {}
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(`${API_BASE_URL}/api/v1${path}`, {
      ...fetchInit,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(fetchInit.headers ?? {}),
      },
    })

    if (!response.ok) {
      let body: ErrorEnvelope | null = null
      try {
        body = (await response.json()) as ErrorEnvelope
      } catch {
        body = null
      }
      const message =
        body?.error?.message ??
        (typeof body?.detail === 'string' ? body.detail : null) ??
        `Request failed (${response.status} ${response.statusText})`
      const code = body?.error?.code ?? `HTTP_${response.status}`
      throw new ApiError(response.status, message, code, body)
    }

    return (await response.json()) as T
  } catch (err) {
    if (err instanceof ApiError) throw err
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError(0, `Backend request timed out after ${Math.round(timeoutMs / 1000)}s`, 'TIMEOUT')
    }
    throw new ApiError(
      0,
      err instanceof Error ? err.message : 'Unable to reach PortSync backend',
      'NETWORK_ERROR',
      err,
    )
  } finally {
    window.clearTimeout(timer)
  }
}

const get = <T>(path: string, timeoutMs?: number) => request<T>(path, { timeoutMs })
const post = <T>(path: string, body?: unknown, timeoutMs?: number) =>
  request<T>(path, {
    method: 'POST',
    body: body !== undefined ? JSON.stringify(body) : undefined,
    timeoutMs,
  })
const put = <T>(path: string, body: unknown, timeoutMs?: number) =>
  request<T>(path, {
    method: 'PUT',
    body: JSON.stringify(body),
    timeoutMs,
  })

/* ------------------------------------------------------------------ */
/* Core Health, Simulation & 3D Digital Twin Poses                    */
/* ------------------------------------------------------------------ */

export interface HealthResponse {
  status: 'ok'
  service: string
  version: string
  source: 'SIMULATED'
  database: 'ok' | 'error'
  simTime: number
  mode: SimMode
  speed: number
  seed: number
  scenarioId: string
}

export interface Vec3 {
  x: number
  y: number
  z: number
}

export interface Velocity3 {
  vx: number
  vy: number
  vz: number
}

export interface ShipPoseSnapshot {
  id: string
  berthId: string | null
  position: Vec3
  heading: number
  velocity: Velocity3
  operationalStatus: string
  animationPhase:
    | 'scheduled'
    | 'approaching'
    | 'holding_anchorage'
    | 'mooring'
    | 'berthed'
    | 'loading'
    | 'departing'
    | 'completed'
  progress: number
  waypoints: Vec3[]
}

export interface BerthPoseSnapshot {
  id: string
  code: string
  position: Vec3
  operationalStatus: string
  vesselId: string | null
  craneIds: string[]
}

export interface CranePoseSnapshot {
  id: string
  berthId: string
  position: Vec3
  trolleyZ: number
  spreaderY: number
  cableLength: number
  carrying: boolean
  extension: number
  operationalStatus: string
  animationPhase: 'idle' | 'moving' | 'lowering' | 'lifting' | 'transferring' | 'maintenance' | 'failed'
  assignedShipId: string | null
}

export interface TruckPoseSnapshot {
  id: string
  position: Vec3
  heading: number
  velocity: Velocity3
  segment: number
  carrying: boolean
  operationalStatus: string
  animationPhase: 'maintenance' | 'loading' | 'in_transit' | 'assigned' | 'available'
  driverId: string | null
  driverStatus: string | null
  currentJob: string
  waypoints: Vec3[]
}

export interface ContainerPoseSnapshot {
  id: string
  position: Vec3
  yardBay: string
  warehouseId: string
  operationalStatus: string
  animationPhase: 'waiting' | 'allocated' | 'loading' | 'in_transit' | 'yard' | 'dispatching' | 'delivered'
  shipId: string
  craneId: string | null
  truckId: string | null
}

export interface WarehousePoseSnapshot {
  id: string
  name: string
  position: Vec3
  occupancyTeu?: number
  occupancyTEU?: number
  capacityTeu?: number
  capacityTEU?: number
  fillPct: number
  operationalStatus: 'normal' | 'congested'
}

export interface TrainPoseSnapshot {
  id: string
  name: string
  position: Vec3
  heading: number
  velocity: Velocity3
  u: number
  operationalStatus: string
  animationPhase: 'loading' | 'ready' | 'departed' | 'delayed'
}

export interface TwinPoseBundle {
  timestamp: number
  mode: SimMode
  speed: number
  ships: ShipPoseSnapshot[]
  berths: BerthPoseSnapshot[]
  cranes: CranePoseSnapshot[]
  trucks: TruckPoseSnapshot[]
  containers: ContainerPoseSnapshot[]
  warehouses: WarehousePoseSnapshot[]
  train: TrainPoseSnapshot
}

export interface SimulationStateDto {
  source: 'SIMULATED'
  simTime: number
  mode: SimMode
  speed: number
  seed: number
  scenarioId: string
  stateVersion: number
  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  drivers: Driver[]
  containers: Container[]
  warehouses: Warehouse[]
  train: Train
  events: PortEvent[]
  poses: TwinPoseBundle | null
}

export interface TwinStateResponse {
  source: 'SIMULATED'
  simTime: number
  mode: SimMode
  speed: number
  stateVersion: number
  poses: TwinPoseBundle
  drivers: Driver[]
}

export const health = (timeoutMs = 2500) => get<HealthResponse>('/health', timeoutMs)

export const simulation = {
  state: () => get<SimulationStateDto>('/simulation/state'),
  control: (body: { action: 'start' | 'play' | 'pause' | 'resume' | 'speed' | 'step'; speed?: number; stepMinutes?: number }) =>
    post<SimulationStateDto>('/simulation/control', body),
  reset: (seed?: number) => post<SimulationStateDto>('/simulation/reset', seed ? { seed } : {}),
  events: () => get<{ source: 'SIMULATED'; simTime: number; events: PortEvent[] }>('/simulation/events'),
}

export const twin = {
  state: () => get<TwinStateResponse>('/twin/state'),
}

/* ------------------------------------------------------------------ */
/* Allocations (Phase 5)                                              */
/* ------------------------------------------------------------------ */

export type BackendAllocationKind = 'berth' | 'crane' | 'truck' | 'driver' | 'warehouse' | 'dispatch'

export interface WeightConfig {
  availability: number
  proximity: number
  health: number
  operatingCondition: number
  priority: number
  capacitySuitability: number
  deadlineCompatibility: number
  workload: number
}

export interface AllocationFactorDto {
  key: string
  label: string
  actualValue: string
  value: number
  weight: number
  points: number
  explanation: string
}

export interface AllocationCandidateDto {
  resourceId: string
  resourceLabel: string
  totalScore: number
  eligible: boolean
  rejectedReason?: string | null
  rejectedReasons: string[]
  estimatedWaitMin?: number | null
  factors: AllocationFactorDto[]
}

export interface AllocationRecommendationDto {
  id: string
  taskId: string
  taskLabel: string
  resourceKind: BackendAllocationKind
  targetId: string
  feasible: boolean
  recommended: AllocationCandidateDto | null
  alternatives: AllocationCandidateDto[]
  candidates: AllocationCandidateDto[]
  estimatedWaitMin?: number | null
  explanation: string
  methodologyNote: string
  decisionTimeMs: number
  createdAt: number
  stateVersion: number
  committed: boolean
  source: 'SIMULATED'
}

export interface AllocationPreviewResponse {
  source: 'SIMULATED'
  simTime: number
  stateVersion: number
  previewOnly: true
  weightsUsed: WeightConfig
  recommendations: AllocationRecommendationDto[]
}

export interface AllocationDecisionRecordDto {
  id: string
  recommendationId?: string | null
  resourceKind: BackendAllocationKind
  targetId: string
  resourceId: string
  taskLabel: string
  outcome: 'committed' | 'rejected'
  totalScore: number
  explanation: string
  rejectedReason?: string | null
  simTime: number
  source: 'SIMULATED'
}

export interface AllocationCommitRequest {
  recommendationId?: string
  resourceKind?: BackendAllocationKind
  targetId?: string
  resourceId?: string
  taskLabel?: string
  assignments?: Array<{
    recommendationId?: string
    resourceKind?: BackendAllocationKind
    targetId?: string
    resourceId?: string
    taskLabel?: string
  }>
}

export interface AllocationCommitResponse {
  source: 'SIMULATED'
  simTime: number
  stateVersion: number
  committed: AllocationDecisionRecordDto[]
  updatedEntities: Record<string, unknown>
}

export interface AllocationOverviewItemDto {
  resourceKind: BackendAllocationKind
  resourceId: string
  targetId?: string | null
  label: string
  status: string
  detail: string
}

export interface AllocationOverviewResponse {
  source: 'SIMULATED'
  simTime: number
  stateVersion: number
  weights: WeightConfig
  berthAssignments: AllocationOverviewItemDto[]
  craneAssignments: AllocationOverviewItemDto[]
  fleetAssignments: AllocationOverviewItemDto[]
  warehouseAllocations: AllocationOverviewItemDto[]
  dispatchSlots: AllocationOverviewItemDto[]
}

export interface AllocationHistoryResponse {
  source: 'SIMULATED'
  count: number
  history: AllocationDecisionRecordDto[]
}

export const allocations = {
  overview: () => get<AllocationOverviewResponse>('/allocations'),
  recommendations: (resourceKind?: BackendAllocationKind, targetId?: string) => {
    const qs = new URLSearchParams()
    if (resourceKind) qs.set('resourceKind', resourceKind)
    if (targetId) qs.set('targetId', targetId)
    const suffix = qs.toString()
    return get<AllocationPreviewResponse>(`/allocations/recommendations${suffix ? `?${suffix}` : ''}`)
  },
  preview: (body: {
    resourceKind?: BackendAllocationKind
    targetId?: string
    taskId?: string
    taskLabel?: string
    weights?: Partial<WeightConfig>
  }) => post<AllocationPreviewResponse>('/allocations/preview', body),
  commit: (body: AllocationCommitRequest) => post<AllocationCommitResponse>('/allocations/commit', body),
  history: (limit = 100) => get<AllocationHistoryResponse>(`/allocations/history?limit=${limit}`),
  getWeights: () => get<{ source: 'SIMULATED'; weights: WeightConfig }>('/allocations/weights'),
  updateWeights: (weights: WeightConfig) => put<{ source: 'SIMULATED'; weights: WeightConfig }>('/allocations/weights', weights),
}

/* ------------------------------------------------------------------ */
/* Recovery & Self-Healing (Phase 6)                                  */
/* ------------------------------------------------------------------ */

export type BackendDisruptionType =
  | 'vessel_arrival_delay'
  | 'berth_unavailable'
  | 'crane_failure'
  | 'tractor_breakdown'
  | 'driver_unavailable'
  | 'warehouse_congestion'
  | 'container_processing_delay'
  | 'rail_departure_delay'
  | 'road_dispatch_congestion'
  | 'resource_maintenance_conflict'

export interface DisruptionInjectRequest {
  disruptionType: BackendDisruptionType
  targetId: string
  delayMinutes?: number
  severity?: 'critical' | 'warning' | 'info'
  reason?: string
}

export interface DisruptionRecordDto {
  id: string
  disruptionType: BackendDisruptionType
  severity: 'critical' | 'warning' | 'info'
  affectedResourceId: string
  affectedResourceKind: string
  affectedVessels: string[]
  affectedContainers: string[]
  detectedAt: number
  description: string
  operationalStatus: 'active' | 'recovering' | 'resolved'
  dedupeKey: string
  estimatedDelayMin: number
  source: 'SIMULATED'
}

export interface DetectDisruptionsResponse {
  source: 'SIMULATED'
  simTime: number
  newlyDetected: DisruptionRecordDto[]
  activeDisruptions: DisruptionRecordDto[]
  totalActive: number
}

export interface DependencyNodeDto {
  id: string
  kind: string
  label: string
  status: string
  estimatedDelayMin: number
  isRoot: boolean
  isCriticalPath: boolean
}

export interface DependencyEdgeDto {
  sourceId: string
  targetId: string
  relationship: string
  propagatedDelayMin: number
  isCriticalPath: boolean
}

export interface RippleStepDto {
  stepOrder: number
  entityKind: string
  entityId: string
  operation: string
  estimatedDelayMin: number
  severity: 'critical' | 'warning' | 'info'
  isCriticalPath: boolean
  calculationFormula: string
  assumptions: string
  recoveryActionApplied?: string | null
  remainingImpactMin: number
}

export interface DelayRippleResponse {
  source: 'SIMULATED'
  simTime: number
  rootDisruption: DisruptionRecordDto
  nodes: DependencyNodeDto[]
  edges: DependencyEdgeDto[]
  affectedChain: RippleStepDto[]
  totalPropagatedDelayMin: number
  criticalPath: string[]
  remainingUnresolvedImpactMin: number
}

export interface ImpactSummaryDto {
  shipTurnaroundDeltaMin: number
  berthAvailabilityDelta: number
  craneProductivityDeltaPct: number
  tractorAvailabilityDelta: number
  driverAvailabilityDelta: number
  containerWaitDeltaMin: number
  warehouseOccupancyDeltaPct: number
  dispatchDeadlineRisks: number
  affectedOperations: string[]
  assumptions: string[]
}

export interface ProposedRecoveryActionDto {
  actionId: string
  resourceKind: BackendAllocationKind
  targetId: string
  recommendedResourceId: string
  taskLabel: string
  feasible: boolean
  score: number
  estimatedDelayReductionMin: number
  explanation: string
  manualOverrideProtected: boolean
}

export interface RecoveryPlanDto {
  id: string
  disruptionId: string
  triggeringDisruption: DisruptionRecordDto
  impact: ImpactSummaryDto
  affectedOperations: string[]
  proposedActions: ProposedRecoveryActionDto[]
  feasibilityChecks: string[]
  resourceConflicts: string[]
  estimatedDelayBeforeMin: number
  estimatedDelayAfterMin: number
  recoveryScore: number
  tradeOffs: string[]
  rejectedAlternatives: Array<{ resourceKind: string; targetId: string; candidateId: string; reason: string }>
  recoverable: boolean
  noRecoveryReason?: string | null
  replanningTimeMs: number
  methodologyNote: string
  source: 'SIMULATED'
}

export interface RecoveryExecutionRecordDto {
  id: string
  planId: string
  disruptionId: string
  mode: 'advisory' | 'automatic'
  executed: boolean
  actionsApplied: ProposedRecoveryActionDto[]
  actionsSkipped: string[]
  rollbackTriggered: boolean
  planA: Record<string, number>
  planB: Record<string, number>
  kpiDeltas: Record<string, number>
  simTime: number
  explanation: string
  source: 'SIMULATED'
}

export interface WhatIfMetricsDto {
  simTime: number
  activeShips: number
  delayedShips: number
  avgTurnaroundMin: number
  avgContainerWaitMin: number
  throughputTEU: number
  craneUtilizationPct: number
  warehouseOccupancyPct: number
  healthScore: number
}

export interface WhatIfScenarioResponse {
  source: 'SIMULATED'
  scenarioId: string
  isolated: true
  liveStateMutated: false
  horizonMinutes: number
  disruptionTested: DisruptionRecordDto
  baselineMetrics: WhatIfMetricsDto
  disruptedMetrics: WhatIfMetricsDto
  recoveredMetrics?: WhatIfMetricsDto | null
  metricDeltasDisruptedVsBaseline: Record<string, number>
  metricDeltasRecoveredVsDisrupted?: Record<string, number> | null
  recoveryPlan: RecoveryPlanDto
  delayRipple: DelayRippleResponse
}

export interface RecoveryConfigResponse {
  source: 'SIMULATED'
  automaticModeEnabled: boolean
}

export const recovery = {
  disruptions: () => get<{ source: 'SIMULATED'; simTime: number; disruptions: DisruptionRecordDto[] }>('/recovery/disruptions'),
  detail: (id: string) =>
    get<{
      source: 'SIMULATED'
      disruption: DisruptionRecordDto
      impact: ImpactSummaryDto
      delayRipple: DelayRippleResponse
      latestPlan: RecoveryPlanDto | null
    }>(`/recovery/disruptions/${encodeURIComponent(id)}`),
  detect: (inject?: DisruptionInjectRequest) =>
    post<DetectDisruptionsResponse>('/recovery/detect', inject ? { inject } : {}),
  plan: (body: { disruptionId?: string; inject?: DisruptionInjectRequest }) =>
    post<RecoveryPlanDto>('/recovery/plan', body),
  execute: (body: {
    disruptionId?: string
    planId?: string
    mode: 'advisory' | 'automatic'
    allowAutomatic?: boolean
    respectManualAssignments?: boolean
  }) => post<RecoveryExecutionRecordDto>('/recovery/execute', body),
  history: (limit = 100) =>
    get<{ source: 'SIMULATED'; count: number; history: RecoveryExecutionRecordDto[] }>(
      `/recovery/history?limit=${limit}`,
    ),
  delayRipple: (disruptionId?: string) =>
    get<DelayRippleResponse>(
      `/recovery/delay-ripple${disruptionId ? `?disruptionId=${encodeURIComponent(disruptionId)}` : ''}`,
    ),
  whatIf: (body: { disruption: DisruptionInjectRequest; horizonMinutes?: number; applyRecovery?: boolean }) =>
    post<WhatIfScenarioResponse>('/recovery/what-if', body, 15000),
  getConfig: () => get<RecoveryConfigResponse>('/recovery/config'),
  setConfig: (automaticModeEnabled: boolean) =>
    put<RecoveryConfigResponse>('/recovery/config', { automaticModeEnabled }),
}

/* ------------------------------------------------------------------ */
/* Race View & Multi-Seed Evaluation                                  */
/* ------------------------------------------------------------------ */

export interface RaceMetricsDto {
  avgTurnaroundMin: number
  throughputTEU: number
  avgContainerWaitMin: number
  berthUtilizationPct: number
  craneUtilizationPct: number
  tractorUtilizationPct: number
  warehouseOccupancyPct: number
  delayedOperations: number
  unresolvedDisruptions: number
  healthScore: number
}

export interface RaceTrackResultDto {
  track: 'baseline_fcfs' | 'current' | 'recovery' | 'what_if'
  label: string
  description: string
  actionsTaken: number
  metrics: RaceMetricsDto
  keyframes: Array<{
    simTime: number
    clock: string
    throughputTEU: number
    avgTurnaroundMin: number
    avgContainerWaitMin: number
    craneUtilizationPct: number
    berthUtilizationPct: number
    warehouseOccupancyPct: number
    delayedOperations: number
    healthScore: number
  }>
}

export interface RaceCompareResponse {
  seed: number
  startSimTime: number
  horizonMinutes: number
  fcfsReactionDelayMin: number
  comparisonMethod: string
  metricDefinitions: Record<string, string>
  tracks: Record<string, RaceTrackResultDto>
  deltasVsBaseline: Record<string, Record<string, number>>
  source: 'SIMULATED'
}

export interface MultiSeedStatDto {
  mean: number
  min: number
  max: number
}

export interface MultiSeedRaceResponse {
  baseSeed: number
  seedCount: number
  seeds: number[]
  horizonMinutes: number
  fcfsReactionDelayMin: number
  comparisonMethod: string
  metricDefinitions: Record<string, string>
  tracks: Record<string, { track: string; label: string; metrics: Record<string, MultiSeedStatDto> }>
  recoveryMinusBaselineMean: Record<string, number>
  source: 'SIMULATED'
}

export const race = {
  compare: (body: {
    seed?: number
    useCurrentState?: boolean
    horizonMinutes?: number
    stepMinutes?: number
    fcfsReactionDelayMin?: number
    tracks?: Array<'baseline_fcfs' | 'current' | 'recovery' | 'what_if'>
    injectDisruption?: DisruptionInjectRequest
    whatIfDisruption?: DisruptionInjectRequest
  }) => post<RaceCompareResponse>('/race/compare', body, 15000),
  multiSeed: (body: {
    baseSeed?: number
    seedCount?: number
    horizonMinutes?: number
    stepMinutes?: number
    fcfsReactionDelayMin?: number
    injectDisruption?: DisruptionInjectRequest
  }) => post<MultiSeedRaceResponse>('/race/multi-seed', body, 25000),
}

/* ------------------------------------------------------------------ */
/* Alerts, Analytics, Containers, Resources, CSV Reports              */
/* ------------------------------------------------------------------ */

export interface OperationalAlertDto {
  id: string
  dedupeKey: string
  severity: 'critical' | 'warning' | 'info' | 'recovery'
  category: string
  title: string
  message: string
  entityId?: string | null
  disruptionId?: string | null
  suggestedAction: string
  acknowledged: boolean
  acknowledgedBy?: string | null
  resolved: boolean
  detectedAtSimTime: number
  lastSeenSimTime: number
  occurrenceCount: number
  source: 'SIMULATED'
}

export interface AlertListResponse {
  simTime: number
  total: number
  limit: number
  offset: number
  counts: {
    critical: number
    warning: number
    info: number
    recovery: number
    unresolvedTotal: number
    unacknowledgedTotal: number
  }
  alerts: OperationalAlertDto[]
  source: 'SIMULATED'
}

export const alerts = {
  list: (params?: { activeOnly?: boolean; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams()
    if (params?.activeOnly !== undefined) qs.set('activeOnly', String(params.activeOnly))
    if (params?.limit !== undefined) qs.set('limit', String(params.limit))
    if (params?.offset !== undefined) qs.set('offset', String(params.offset))
    const suffix = qs.toString()
    return get<AlertListResponse>(`/alerts${suffix ? `?${suffix}` : ''}`)
  },
  acknowledge: (alertId: string, acknowledgedBy = 'operator') =>
    post<{ alert: OperationalAlertDto; source: 'SIMULATED' }>(`/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
      acknowledgedBy,
    }),
  resolve: (alertId: string) =>
    post<{ alert: OperationalAlertDto; source: 'SIMULATED' }>(`/alerts/${encodeURIComponent(alertId)}/resolve`, {}),
}

export interface AnalyticsResponse {
  simTime: number
  simClock: string
  sampleCount: number
  insufficientData: boolean
  insufficientDataReason?: string | null
  insufficientHistoryMetrics: string[]
  currentKpis: KpiValues & { vehicleUtilization?: number; dockOccupancy?: number }
  throughputOverTime: Array<{
    t: number
    clock: string
    throughputTeu?: number
    throughputTEU?: number
    avgTurnaroundMin: number
    avgContainerWaitMin: number
  }>
  utilizationTimeSeries: Array<{
    t: number
    clock: string
    craneUtilizationPct: number
    vehicleUtilizationPct: number
    dockOccupancyPct: number
    warehouseOccupancyPct: number
    healthScore: number
  }>
  shipTurnaroundDistribution: {
    completedCount: number
    meanTurnaroundMin?: number | null
    minTurnaroundMin?: number | null
    maxTurnaroundMin?: number | null
    vessels: Array<{
      shipId: string
      name: string
      status: string
      berthId?: string | null
      scheduledDurationMin: number
      actualTurnaroundMin?: number | null
      delayMin: number
      completed: boolean
    }>
  }
  resourceUtilization: {
    berths: Array<Record<string, unknown>>
    cranes: Array<Record<string, unknown>>
    fleet: Array<Record<string, unknown>>
    warehouses: Array<Record<string, unknown>>
  }
  containerDwell: {
    totalContainers: number
    delayedCount: number
    delayedPct: number
    statusCounts: Record<string, number>
    meanQueueWaitMin: number
    maxQueueWaitMin: number
    meanYardDwellMin: number
  }
  delayCauses: Array<{ cause: string; category: string; affectedCount: number; estimatedDelayMin: number }>
  recoveryEffectiveness: {
    insufficientData: boolean
    insufficientReason?: string | null
    totalPlansLogged: number
    executedCount: number
    advisoryCount: number
    rollbackCount: number
    actionSuccessRatePct?: number | null
    meanEstimatedDelaySavedMin?: number | null
  }
  source: 'SIMULATED'
}

export const analytics = {
  get: (limitSamples = 120) => get<AnalyticsResponse>(`/analytics?limitSamples=${limitSamples}`),
}

export interface ContainerListResponse {
  simTime: number
  total: number
  limit: number
  offset: number
  statusCounts: Record<string, number>
  items: Array<{
    container: Container
    teu: number
    shipName?: string | null
    berthId?: string | null
    railCarId?: string | null
    dispatchMode: string
  }>
  source: 'SIMULATED'
}

export interface ContainerDetailResponse {
  simTime: number
  simClock: string
  container: Container
  teu: number
  ship: Ship | null
  crane: Crane | null
  truck: Truck | null
  warehouseName?: string | null
  warehouseOccupancyPct?: number | null
  railCarId?: string | null
  dispatchMode: string
  queueWaitMin: number
  yardDwellMin: number
  lifecycle: Array<{
    stage: string
    reached: boolean
    active: boolean
    timestampMin?: number | null
    clock?: string | null
  }>
  relatedHistory: Array<Record<string, unknown>>
  source: 'SIMULATED'
}

export const containers = {
  list: (params?: {
    q?: string
    shipId?: string
    warehouseId?: string
    status?: ContainerStatus
    priority?: Priority
    limit?: number
    offset?: number
  }) => {
    const qs = new URLSearchParams()
    if (params?.q) qs.set('q', params.q)
    if (params?.shipId) qs.set('shipId', params.shipId)
    if (params?.warehouseId) qs.set('warehouseId', params.warehouseId)
    if (params?.status) qs.set('status', params.status)
    if (params?.priority) qs.set('priority', params.priority)
    if (params?.limit !== undefined) qs.set('limit', String(params.limit))
    if (params?.offset !== undefined) qs.set('offset', String(params.offset))
    const suffix = qs.toString()
    return get<ContainerListResponse>(`/containers${suffix ? `?${suffix}` : ''}`)
  },
  detail: (identifier: string) => get<ContainerDetailResponse>(`/containers/${encodeURIComponent(identifier)}`),
}

export interface DriverJobResponse {
  simTime: number
  driver: Driver
  truck: Truck | null
  job: Record<string, string> | null
  workflowState: string
  source: 'SIMULATED'
}

export interface DriverListResponse {
  simTime: number
  total: number
  onDutyCount: number
  spareOnDutyCount: number
  drivers: Array<{
    driver: Driver
    assignedTruckPlate?: string | null
    assignedTruckStatus?: string | null
    workflowState: string
    eligibleForAssignment: boolean
  }>
  source: 'SIMULATED'
}

export const resources = {
  drivers: () => get<DriverListResponse>('/resources/drivers'),
  assignDriver: (driverId: string, truckId: string) =>
    post<DriverJobResponse>(`/resources/drivers/${encodeURIComponent(driverId)}/assign`, { truckId }),
  driverJob: (driverId: string) => get<DriverJobResponse>(`/resources/drivers/${encodeURIComponent(driverId)}/job`),
  acceptDriverJob: (driverId: string) =>
    post<DriverJobResponse>(`/resources/drivers/${encodeURIComponent(driverId)}/accept`, {}),
  arriveDriverJob: (driverId: string) =>
    post<DriverJobResponse>(`/resources/drivers/${encodeURIComponent(driverId)}/arrive`, {}),
  setTruckMaintenance: (truckId: string, maintenance: boolean) =>
    post<SimulationStateDto>(`/resources/trucks/${encodeURIComponent(truckId)}/maintenance`, { maintenance }),
  releaseTruckDriver: (truckId: string) =>
    post<SimulationStateDto>(`/resources/trucks/${encodeURIComponent(truckId)}/release-driver`, {}),
  setCraneMaintenance: (craneId: string, maintenance: boolean) =>
    post<SimulationStateDto>(`/resources/cranes/${encodeURIComponent(craneId)}/maintenance`, { maintenance }),
  assignShipBerth: (shipId: string, berthId: string) =>
    post<SimulationStateDto>(`/resources/ships/${encodeURIComponent(shipId)}/berth`, { berthId }),
  holdShip: (shipId: string, durationMin = 15) =>
    post<SimulationStateDto>(`/resources/ships/${encodeURIComponent(shipId)}/hold`, { durationMin }),
  releaseShip: (shipId: string) =>
    post<SimulationStateDto>(`/resources/ships/${encodeURIComponent(shipId)}/release`, {}),
}

export type ReportDataset = 'vessels' | 'allocations' | 'disruptions' | 'recovery' | 'containers' | 'metrics'

export const reports = {
  catalog: () =>
    get<{ datasets: Array<{ dataset: ReportDataset; url: string; contentType: string }>; source: 'SIMULATED' }>(
      '/reports',
    ),
  csvUrl: (dataset: ReportDataset) => `${API_BASE_URL}/api/v1/reports/${dataset}.csv`,
  downloadCsv: async (dataset: ReportDataset): Promise<void> => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 10000)
    try {
      const resp = await fetch(reports.csvUrl(dataset), { signal: controller.signal })
      if (!resp.ok) {
        throw new ApiError(resp.status, `CSV download failed (${resp.status})`)
      }
      const text = await resp.text()
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `portsync-${dataset}.csv`
      document.body.appendChild(anchor)
      anchor.click()
      document.body.removeChild(anchor)
      URL.revokeObjectURL(url)
    } finally {
      window.clearTimeout(timer)
    }
  },
}
