/**
 * Authoritative Connected Mode coordinator & backend state store.
 *
 * Strictly separates:
 *   - LOCAL DEMO (`appMode === 'demo'`): preserves local Zustand simulation & clock.
 *   - BACKEND CONNECTED (`appMode === 'connected'`): FastAPI/SimPy owns clock & state.
 *   - CONNECTION LOST (`appMode === 'connection_lost'`): warns user explicitly;
 *     never silently switches to fake local data while claiming connected state.
 */

import { create } from 'zustand'
import type {
  AlertListResponse,
  AllocationHistoryResponse,
  AllocationOverviewResponse,
  AllocationPreviewResponse,
  AnalyticsResponse,
  BackendAllocationKind,
  ContainerDetailResponse,
  ContainerListResponse,
  DelayRippleResponse,
  DisruptionRecordDto,
  DriverListResponse,
  HealthResponse,
  MultiSeedRaceResponse,
  RaceCompareResponse,
  RecoveryConfigResponse,
  RecoveryExecutionRecordDto,
  RecoveryPlanDto,
  ReportDataset,
  SimulationStateDto,
  TwinPoseBundle,
  WeightConfig,
  WhatIfScenarioResponse,
} from '@/api/contracts'
import * as api from '@/api/contracts'
import { wsClient, type BackendWsMessage } from '@/api/wsClient'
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
import { usePortStore } from './usePortStore'

export type AppConnectionMode = 'demo' | 'connecting' | 'connected' | 'connection_lost'

interface DemoSnapshotBackup {
  simTime: number
  mode: SimMode
  speed: number
  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  drivers: Driver[]
  containers: Container[]
  warehouses: Warehouse[]
  train: Train
  events: PortEvent[]
}

interface ClockAnchor {
  simTime: number
  wallMs: number
  mode: SimMode
  speed: number
}

let clockAnchor: ClockAnchor = {
  simTime: 0,
  wallMs: typeof performance !== 'undefined' ? performance.now() : 0,
  mode: 'running',
  speed: 1,
}

let demoBackup: DemoSnapshotBackup | null = null
let bootChecked = false
let lastTelemetryFetchMs = 0

interface BackendPoseIndex {
  ships: Map<string, TwinPoseBundle['ships'][number]>
  cranes: Map<string, TwinPoseBundle['cranes'][number]>
  trucks: Map<string, TwinPoseBundle['trucks'][number]>
  train: TwinPoseBundle['train'] | null
}

const emptyPoseIndex = (): BackendPoseIndex => ({
  ships: new Map(),
  cranes: new Map(),
  trucks: new Map(),
  train: null,
})

let latestPosesBundle: TwinPoseBundle | null = null
let latestPoseIndex: BackendPoseIndex = emptyPoseIndex()

function setLatestPoses(poses: TwinPoseBundle | null) {
  latestPosesBundle = poses
  if (!poses) {
    latestPoseIndex = emptyPoseIndex()
    return
  }
  latestPoseIndex = {
    ships: new Map(poses.ships.map((s) => [s.id, s])),
    cranes: new Map(poses.cranes.map((c) => [c.id, c])),
    trucks: new Map(poses.trucks.map((t) => [t.id, t])),
    train: poses.train ?? null,
  }
}

export function getLatestShipPose(id: string) {
  return latestPoseIndex.ships.get(id)
}

export function getLatestCranePose(id: string) {
  return latestPoseIndex.cranes.get(id)
}

export function getLatestTruckPose(id: string) {
  return latestPoseIndex.trucks.get(id)
}

export function getLatestTrainPose() {
  return latestPoseIndex.train
}

export function getLatestPosesBundle() {
  return latestPosesBundle
}

export function captureDemoBackup() {
  const s = usePortStore.getState()
  demoBackup = {
    simTime: s.simTime,
    mode: s.mode,
    speed: s.speed,
    ships: s.ships,
    berths: s.berths,
    cranes: s.cranes,
    trucks: s.trucks,
    drivers: s.drivers,
    containers: s.containers,
    warehouses: s.warehouses,
    train: s.train,
    events: s.events,
  }
}

/** Smooth bounded interpolation between authoritative backend ticks (never advances state). */
export function getConnectedVisualSimTime(): number {
  const mode = useBackendStore.getState().appMode
  if (mode === 'connection_lost' || clockAnchor.mode !== 'running') {
    return clockAnchor.simTime
  }
  const elapsedSec = Math.max(0, (performance.now() - clockAnchor.wallMs) / 1000)
  // Clamp dead reckoning so animations smooth 200ms WS frames without running ahead of SimPy
  return clockAnchor.simTime + Math.min(elapsedSec, 0.35) * clockAnchor.speed
}

function updateClockAnchor(simTime: number, mode: SimMode, speed: number) {
  clockAnchor = {
    simTime,
    wallMs: performance.now(),
    mode,
    speed,
  }
}

function applyBackendSnapshotToPortStore(snap: SimulationStateDto) {
  updateClockAnchor(snap.simTime, snap.mode, snap.speed)
  setLatestPoses(snap.poses)
  usePortStore.setState({
    simTime: snap.simTime,
    mode: snap.mode,
    speed: snap.speed,
    ships: snap.ships,
    berths: snap.berths,
    cranes: snap.cranes,
    trucks: snap.trucks,
    drivers: snap.drivers,
    containers: snap.containers,
    warehouses: snap.warehouses,
    train: snap.train,
    events: snap.events,
  })
}

function applyBackendDeltaToPortStore(
  simTime: number,
  mode: SimMode,
  speed: number,
  poses: TwinPoseBundle | null,
) {
  updateClockAnchor(simTime, mode, speed)
  if (poses) {
    setLatestPoses(poses)
  }
  const cur = usePortStore.getState()
  if (!poses) {
    if (Math.floor(simTime) !== Math.floor(cur.simTime) || mode !== cur.mode || speed !== cur.speed) {
      usePortStore.setState({ simTime, mode, speed })
    }
    return
  }

  let shipsChanged = false
  const ships = cur.ships.map((s) => {
    const p = latestPoseIndex.ships.get(s.id)
    if (!p || !p.operationalStatus || p.operationalStatus === s.status) return s
    shipsChanged = true
    return { ...s, status: p.operationalStatus as Ship['status'] }
  })

  const berthMap = new Map(poses.berths.map((b) => [b.id, b]))
  let berthsChanged = false
  const berths = cur.berths.map((b) => {
    const p = berthMap.get(b.id)
    if (!p || !p.operationalStatus || (p.operationalStatus === b.status && p.vesselId === b.vesselId)) return b
    berthsChanged = true
    return { ...b, status: p.operationalStatus as Berth['status'], vesselId: p.vesselId }
  })

  let cranesChanged = false
  const cranes = cur.cranes.map((c) => {
    const p = latestPoseIndex.cranes.get(c.id)
    if (!p || !p.operationalStatus || (p.operationalStatus === c.status && p.assignedShipId === c.assignedShipId)) return c
    cranesChanged = true
    return {
      ...c,
      status: p.operationalStatus as Crane['status'],
      assignedShipId: p.assignedShipId,
    }
  })

  let trucksChanged = false
  const trucks = cur.trucks.map((t) => {
    const p = latestPoseIndex.trucks.get(t.id)
    if (!p || !p.operationalStatus || (p.operationalStatus === t.status && p.driverId === t.driverId && p.currentJob === t.currentJob)) {
      return t
    }
    trucksChanged = true
    return {
      ...t,
      status: p.operationalStatus as Truck['status'],
      driverId: p.driverId,
      currentJob: p.currentJob,
    }
  })

  const containerMap = new Map(poses.containers.map((c) => [c.id, c]))
  let containersChanged = false
  const containers = cur.containers.map((c) => {
    const p = containerMap.get(c.id)
    if (!p || !p.operationalStatus || p.operationalStatus === c.status) return c
    containersChanged = true
    return { ...c, status: p.operationalStatus as Container['status'] }
  })

  const whMap = new Map(poses.warehouses.map((w) => [w.id, w]))
  let warehousesChanged = false
  const warehouses = cur.warehouses.map((w) => {
    const p = whMap.get(w.id)
    const nextOcc = p?.occupancyTEU ?? p?.occupancyTeu
    if (typeof nextOcc !== 'number' || !Number.isFinite(nextOcc) || nextOcc === w.occupancyTEU) return w
    warehousesChanged = true
    return { ...w, occupancyTEU: nextOcc }
  })

  const nextTrainStatus = poses.train?.operationalStatus
  const trainChanged = Boolean(nextTrainStatus && nextTrainStatus !== cur.train.status)
  const simMinuteChanged = Math.floor(simTime) !== Math.floor(cur.simTime)
  const controlChanged = mode !== cur.mode || speed !== cur.speed
  const anyEntityChanged =
    shipsChanged || berthsChanged || cranesChanged || trucksChanged || containersChanged || warehousesChanged || trainChanged

  if (!simMinuteChanged && !controlChanged && !anyEntityChanged) {
    return
  }

  usePortStore.setState({
    ...(simMinuteChanged || anyEntityChanged || controlChanged ? { simTime } : {}),
    ...(controlChanged ? { mode, speed } : {}),
    ...(shipsChanged ? { ships } : {}),
    ...(berthsChanged ? { berths } : {}),
    ...(cranesChanged ? { cranes } : {}),
    ...(trucksChanged ? { trucks } : {}),
    ...(containersChanged ? { containers } : {}),
    ...(warehousesChanged ? { warehouses } : {}),
    ...(trainChanged ? { train: { ...cur.train, status: nextTrainStatus as Train['status'] } } : {}),
  })
}

function analyticsEquivalent(prev: AnalyticsResponse | null, next: AnalyticsResponse): boolean {
  if (!prev) return false
  if (
    prev.sampleCount !== next.sampleCount ||
    prev.insufficientData !== next.insufficientData ||
    prev.throughputOverTime.length !== next.throughputOverTime.length ||
    prev.utilizationTimeSeries.length !== next.utilizationTimeSeries.length
  ) {
    return false
  }
  const prevLast = prev.throughputOverTime[prev.throughputOverTime.length - 1]
  const nextLast = next.throughputOverTime[next.throughputOverTime.length - 1]
  if (prevLast?.t !== nextLast?.t || prevLast?.throughputTEU !== nextLast?.throughputTEU) {
    return false
  }
  return (
    JSON.stringify(prev.currentKpis) === JSON.stringify(next.currentKpis) &&
    JSON.stringify(prev.resourceUtilization) === JSON.stringify(next.resourceUtilization)
  )
}

function alertsEquivalent(prev: AlertListResponse | null, next: AlertListResponse): boolean {
  if (!prev) return false
  if (
    prev.total !== next.total ||
    prev.alerts.length !== next.alerts.length ||
    prev.counts.critical !== next.counts.critical ||
    prev.counts.warning !== next.counts.warning ||
    prev.counts.info !== next.counts.info ||
    prev.counts.recovery !== next.counts.recovery ||
    prev.counts.unresolvedTotal !== next.counts.unresolvedTotal ||
    prev.counts.unacknowledgedTotal !== next.counts.unacknowledgedTotal
  ) {
    return false
  }
  for (let i = 0; i < prev.alerts.length; i += 1) {
    const a = prev.alerts[i]
    const b = next.alerts[i]
    if (
      a.id !== b.id ||
      a.acknowledged !== b.acknowledged ||
      a.resolved !== b.resolved ||
      a.severity !== b.severity ||
      a.occurrenceCount !== b.occurrenceCount ||
      a.message !== b.message
    ) {
      return false
    }
  }
  return true
}

export interface BackendState {
  appMode: AppConnectionMode
  connectionError: string | null
  retrying: boolean
  stateVersion: number
  healthInfo: HealthResponse | null
  poses: TwinPoseBundle | null
  busyAction: string | null

  // Command Center & Alerts & Analytics
  analytics: AnalyticsResponse | null
  alertsData: AlertListResponse | null

  // Operations
  driversRoster: DriverListResponse | null
  containerTracking: ContainerListResponse | null
  containerDetail: ContainerDetailResponse | null

  // Allocations
  allocationOverview: AllocationOverviewResponse | null
  allocationRecommendations: AllocationPreviewResponse | null
  allocationHistory: AllocationHistoryResponse | null
  allocationWeights: WeightConfig | null

  // Recovery, What-If & Race View
  disruptions: DisruptionRecordDto[]
  activeDisruptionId: string | null
  activePlan: RecoveryPlanDto | null
  delayRipple: DelayRippleResponse | null
  recoveryHistory: RecoveryExecutionRecordDto[]
  recoveryConfig: RecoveryConfigResponse | null
  lastExecutionRecord: RecoveryExecutionRecordDto | null
  whatIfResult: WhatIfScenarioResponse | null
  raceResult: RaceCompareResponse | null
  multiSeedResult: MultiSeedRaceResponse | null

  // Lifecycle actions
  initAutoConnect: () => Promise<void>
  connectBackend: () => Promise<boolean>
  switchToDemo: () => void

  // Simulation controls
  sendControl: (action: 'play' | 'pause' | 'resume' | 'speed' | 'step', speed?: number, stepMinutes?: number) => Promise<void>
  resetBackend: (seed?: number) => Promise<void>

  // Data loaders
  refreshTelemetry: (opts?: { includeAnalytics?: boolean; minIntervalMs?: number }) => Promise<void>
  refreshTwinState: () => Promise<void>
  refreshAllocations: (resourceKind?: BackendAllocationKind, targetId?: string) => Promise<void>
  previewAllocation: (resourceKind: BackendAllocationKind, targetId?: string, weights?: Partial<WeightConfig>) => Promise<AllocationPreviewResponse>
  commitAllocation: (body: api.AllocationCommitRequest) => Promise<api.AllocationCommitResponse>
  updateWeights: (weights: WeightConfig) => Promise<void>

  refreshRecovery: (disruptionId?: string) => Promise<void>
  detectDisruptions: (inject?: api.DisruptionInjectRequest) => Promise<api.DetectDisruptionsResponse>
  planRecovery: (body: { disruptionId?: string; inject?: api.DisruptionInjectRequest }) => Promise<RecoveryPlanDto>
  executeRecovery: (body: {
    disruptionId?: string
    planId?: string
    mode: 'advisory' | 'automatic'
    allowAutomatic?: boolean
    respectManualAssignments?: boolean
  }) => Promise<RecoveryExecutionRecordDto>
  setRecoveryAutomaticMode: (enabled: boolean) => Promise<void>
  setActiveDisruptionId: (id: string | null) => void

  runWhatIf: (body: { disruption: api.DisruptionInjectRequest; horizonMinutes?: number; applyRecovery?: boolean }) => Promise<WhatIfScenarioResponse>
  runRaceCompare: (body?: Parameters<typeof api.race.compare>[0]) => Promise<RaceCompareResponse>
  runMultiSeedRace: (body?: Parameters<typeof api.race.multiSeed>[0]) => Promise<MultiSeedRaceResponse>

  acknowledgeAlert: (alertId: string) => Promise<void>
  resolveAlert: (alertId: string) => Promise<void>

  // Operations actions
  assignShipBerth: (shipId: string, berthId: string) => Promise<void>
  holdShip: (shipId: string, durationMin?: number) => Promise<void>
  releaseShip: (shipId: string) => Promise<void>
  setCraneMaintenance: (craneId: string, maintenance: boolean) => Promise<void>
  setTruckMaintenance: (truckId: string, maintenance: boolean) => Promise<void>
  releaseTruckDriver: (truckId: string) => Promise<void>
  assignDriverToTruck: (driverId: string, truckId: string) => Promise<void>
  acceptDriverJob: (driverId: string) => Promise<void>
  arriveDriverJob: (driverId: string) => Promise<void>
  fetchContainers: (params?: {
    q?: string
    shipId?: string
    warehouseId?: string
    status?: ContainerStatus
    priority?: Priority
    limit?: number
  }) => Promise<void>
  fetchContainerDetail: (identifier: string) => Promise<void>
  downloadCsvReport: (dataset: ReportDataset) => Promise<void>
}

let telemetryRefreshPromise: Promise<void> | null = null
let connectInFlightPromise: Promise<boolean> | null = null
let autoConnectPromise: Promise<void> | null = null

function shouldIncludeAnalyticsOnRoute(): boolean {
  if (typeof window === 'undefined') return true
  const path = window.location.pathname
  return path === '/' || path === '/command-center'
}

export const useBackendStore = create<BackendState>()((set, get) => ({
  appMode: 'demo',
  connectionError: null,
  retrying: false,
  stateVersion: -1,
  healthInfo: null,
  poses: null,
  busyAction: null,

  analytics: null,
  alertsData: null,
  driversRoster: null,
  containerTracking: null,
  containerDetail: null,
  allocationOverview: null,
  allocationRecommendations: null,
  allocationHistory: null,
  allocationWeights: null,
  disruptions: [],
  activeDisruptionId: null,
  activePlan: null,
  delayRipple: null,
  recoveryHistory: [],
  recoveryConfig: null,
  lastExecutionRecord: null,
  whatIfResult: null,
  raceResult: null,
  multiSeedResult: null,

  initAutoConnect: async () => {
    if (bootChecked || get().appMode === 'connected') return
    if (autoConnectPromise) return autoConnectPromise
    bootChecked = true
    autoConnectPromise = (async () => {
      try {
        const h = await api.health(3500)
        if (h.status === 'ok') {
          set({ healthInfo: h })
          await get().connectBackend()
        }
      } catch {
        // Backend not running at initial boot — stay safely in LOCAL DEMO mode cleanly
      } finally {
        autoConnectPromise = null
      }
    })()
    return autoConnectPromise
  },

  connectBackend: async () => {
    if (connectInFlightPromise) return connectInFlightPromise
    connectInFlightPromise = (async () => {
      const prevMode = get().appMode
      if (prevMode === 'demo' && demoBackup === null) {
        captureDemoBackup()
      }
      set({ appMode: 'connecting', connectionError: null, retrying: false })

      try {
        const existingHealth = get().healthInfo
        const [h, st] = await Promise.all([
          existingHealth ? Promise.resolve(existingHealth) : api.health(3500),
          api.simulation.state(),
        ])
        applyBackendSnapshotToPortStore(st)
        set({
          appMode: 'connected',
          connectionError: null,
          retrying: false,
          stateVersion: st.stateVersion,
          healthInfo: h,
          poses: st.poses,
        })

        wsClient.connect({
          getLastVersion: () => get().stateVersion,
          onOpen: () => {
            set((cur) =>
              cur.appMode === 'demo'
                ? cur
                : { appMode: 'connected', connectionError: null, retrying: false },
            )
          },
          onMessage: (msg: BackendWsMessage) => {
            if (get().appMode === 'demo') return
            if (msg.type === 'snapshot') {
              applyBackendSnapshotToPortStore(msg.data)
              set({ stateVersion: msg.data.stateVersion, poses: msg.data.poses })
            } else if (msg.type === 'state_delta') {
              const known = get().stateVersion
              if (msg.stateVersion < known) {
                wsClient.requestSync(true)
                return
              }
              applyBackendDeltaToPortStore(msg.simTime, msg.mode, msg.speed, msg.poses)
              if (msg.stateVersion !== known) {
                set({ stateVersion: msg.stateVersion, poses: msg.poses })
              }
            } else if (
              msg.type === 'allocation_event' ||
              msg.type === 'disruption_event' ||
              msg.type === 'recovery_event' ||
              msg.type === 'control_event'
            ) {
              void get().refreshTelemetry({
                includeAnalytics: shouldIncludeAnalyticsOnRoute(),
                minIntervalMs: 1000,
              })
            }
          },
          onDisconnect: (reason, willRetry) => {
            if (get().appMode === 'demo') return
            set({
              appMode: 'connection_lost',
              connectionError: reason,
              retrying: willRetry,
            })
          },
        })

        // Hydrate Command Center & Operations telemetry immediately; defer heavy Intelligence
        // payloads until Allocation / Recovery tabs mount so boot stays lock-free.
        void get().refreshTelemetry({
          includeAnalytics: shouldIncludeAnalyticsOnRoute(),
        })
        return true
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to connect to backend'
        set({
          appMode: 'connection_lost',
          connectionError: msg,
          retrying: false,
        })
        return false
      } finally {
        connectInFlightPromise = null
      }
    })()
    return connectInFlightPromise
  },

  switchToDemo: () => {
    wsClient.disconnect()
    setLatestPoses(null)
    if (demoBackup) {
      usePortStore.setState({
        simTime: demoBackup.simTime,
        mode: demoBackup.mode,
        speed: demoBackup.speed,
        ships: demoBackup.ships,
        berths: demoBackup.berths,
        cranes: demoBackup.cranes,
        trucks: demoBackup.trucks,
        drivers: demoBackup.drivers,
        containers: demoBackup.containers,
        warehouses: demoBackup.warehouses,
        train: demoBackup.train,
        events: demoBackup.events,
      })
      clockAnchor = {
        simTime: demoBackup.simTime,
        wallMs: performance.now(),
        mode: demoBackup.mode,
        speed: demoBackup.speed,
      }
    }
    set({
      appMode: 'demo',
      connectionError: null,
      retrying: false,
      poses: null,
      stateVersion: -1,
    })
  },

  sendControl: async (action, speed, stepMinutes) => {
    try {
      const state = await api.simulation.control({ action, speed, stepMinutes })
      applyBackendSnapshotToPortStore(state)
      set({ stateVersion: state.stateVersion, poses: state.poses })
      void get().refreshTelemetry({
        includeAnalytics: shouldIncludeAnalyticsOnRoute(),
        minIntervalMs: 1000,
      })
    } catch (err) {
      if (err instanceof api.ApiError && err.status === 0 && get().appMode === 'connected') {
        set({ appMode: 'connection_lost', connectionError: err.message, retrying: false })
        return
      }
      throw err
    }
  },

  resetBackend: async (seed) => {
    try {
      const state = await api.simulation.reset(seed)
      applyBackendSnapshotToPortStore(state)
      set({
        stateVersion: state.stateVersion,
        poses: state.poses,
        activeDisruptionId: null,
        activePlan: null,
        delayRipple: null,
        lastExecutionRecord: null,
        whatIfResult: null,
      })
      await Promise.all([
        get().refreshTelemetry(),
        get().refreshAllocations(),
        get().refreshRecovery(),
      ])
    } catch (err) {
      if (err instanceof api.ApiError && err.status === 0 && get().appMode === 'connected') {
        set({ appMode: 'connection_lost', connectionError: err.message, retrying: false })
        return
      }
      throw err
    }
  },

  refreshTelemetry: async (opts) => {
    if (get().appMode !== 'connected') return
    const includeAnalytics = opts?.includeAnalytics ?? true
    const minIntervalMs = opts?.minIntervalMs ?? 0
    if (minIntervalMs > 0 && performance.now() - lastTelemetryFetchMs < minIntervalMs) {
      return
    }
    if (telemetryRefreshPromise) return telemetryRefreshPromise
    telemetryRefreshPromise = (async () => {
      try {
        const calls = includeAnalytics
          ? ([api.analytics.get(120), api.alerts.list({ limit: 50 })] as const)
          : ([Promise.resolve(get().analytics), api.alerts.list({ limit: 50 })] as const)
        const [aRes, alRes] = await Promise.allSettled(calls)
        lastTelemetryFetchMs = performance.now()

        const failedAnalytics = includeAnalytics && aRes.status === 'rejected'
        const primaryFailure =
          alRes.status === 'rejected'
            ? alRes.reason
            : failedAnalytics
              ? aRes.reason
              : null

        if (
          alRes.status === 'rejected' &&
          (!includeAnalytics || aRes.status === 'rejected') &&
          primaryFailure instanceof api.ApiError &&
          primaryFailure.status === 0 &&
          get().appMode === 'connected'
        ) {
          // A heavy GPU/WebGL mount on the main thread can stall a timer past 8s even when the
          // backend is healthy; confirm with WebSocket/health check before marking connection lost.
          if (wsClient.isConnected() && primaryFailure.code === 'TIMEOUT') return
          try {
            const h = await api.health(6000)
            if (h.status === 'ok') return
          } catch {
            // Health confirmation also failed — proceed to connection_lost state below.
          }
          if (get().appMode === 'connected') {
            set({
              appMode: 'connection_lost',
              connectionError: primaryFailure.message,
              retrying: false,
            })
          }
          return
        }
        set((cur) => {
          const nextAnalytics =
            includeAnalytics && aRes.status === 'fulfilled' && aRes.value && !analyticsEquivalent(cur.analytics, aRes.value)
              ? aRes.value
              : cur.analytics
          const nextAlerts =
            alRes.status === 'fulfilled' && !alertsEquivalent(cur.alertsData, alRes.value)
              ? alRes.value
              : cur.alertsData
          if (nextAnalytics === cur.analytics && nextAlerts === cur.alertsData) {
            return cur
          }
          return {
            analytics: nextAnalytics,
            alertsData: nextAlerts,
          }
        })
      } finally {
        telemetryRefreshPromise = null
      }
    })()
    return telemetryRefreshPromise
  },

  refreshTwinState: async () => {
    if (get().appMode !== 'connected') return
    const twinRes = await api.twin.state()
    updateClockAnchor(twinRes.simTime, twinRes.mode, twinRes.speed)
    setLatestPoses(twinRes.poses)
    set({
      stateVersion: Math.max(get().stateVersion, twinRes.stateVersion),
      poses: twinRes.poses,
    })
  },

  refreshAllocations: async (resourceKind, targetId) => {
    if (get().appMode !== 'connected') return
    const [overview, recs, history, weightsRes] = await Promise.all([
      api.allocations.overview(),
      api.allocations.recommendations(resourceKind, targetId),
      api.allocations.history(100),
      api.allocations.getWeights(),
    ])
    set({
      allocationOverview: overview,
      allocationRecommendations: recs,
      allocationHistory: history,
      allocationWeights: weightsRes.weights,
    })
  },

  previewAllocation: async (resourceKind, targetId, weights) => {
    const res = await api.allocations.preview({ resourceKind, targetId, weights })
    set({ allocationRecommendations: res })
    return res
  },

  commitAllocation: async (body) => {
    const res = await api.allocations.commit(body)
    const [st] = await Promise.all([api.simulation.state(), get().refreshAllocations(), get().refreshTelemetry()])
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    return res
  },

  updateWeights: async (weights) => {
    const res = await api.allocations.updateWeights(weights)
    set({ allocationWeights: res.weights })
    await get().refreshAllocations()
  },

  refreshRecovery: async (disruptionId) => {
    if (get().appMode !== 'connected') return
    const [disList, histRes, cfgRes] = await Promise.all([
      api.recovery.disruptions(),
      api.recovery.history(100),
      api.recovery.getConfig(),
    ])
    const targetId =
      disruptionId ??
      get().activeDisruptionId ??
      disList.disruptions.find((d) => d.operationalStatus !== 'resolved')?.id ??
      disList.disruptions[0]?.id ??
      null

    let activePlan: RecoveryPlanDto | null = null
    let delayRipple: DelayRippleResponse | null = null
    if (targetId) {
      try {
        const detail = await api.recovery.detail(targetId)
        activePlan = detail.latestPlan ?? (await api.recovery.plan({ disruptionId: targetId }))
        delayRipple = detail.delayRipple
      } catch {
        activePlan = null
        delayRipple = null
      }
    }

    set({
      disruptions: disList.disruptions,
      activeDisruptionId: targetId,
      activePlan,
      delayRipple,
      recoveryHistory: histRes.history,
      recoveryConfig: cfgRes,
    })
  },

  detectDisruptions: async (inject) => {
    const res = await api.recovery.detect(inject)
    const st = await api.simulation.state()
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    const focusId = res.newlyDetected[0]?.id ?? res.activeDisruptions[0]?.id
    await Promise.all([get().refreshRecovery(focusId), get().refreshTelemetry()])
    return res
  },

  planRecovery: async (body) => {
    const plan = await api.recovery.plan(body)
    const ripple = await api.recovery.delayRipple(plan.disruptionId).catch(() => null)
    const [disList, st] = await Promise.all([api.recovery.disruptions(), api.simulation.state()])
    applyBackendSnapshotToPortStore(st)
    set({
      disruptions: disList.disruptions,
      activeDisruptionId: plan.disruptionId,
      activePlan: plan,
      delayRipple: ripple,
      stateVersion: st.stateVersion,
      poses: st.poses,
    })
    await get().refreshTelemetry()
    return plan
  },

  executeRecovery: async (body) => {
    const record = await api.recovery.execute(body)
    const st = await api.simulation.state()
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses, lastExecutionRecord: record })
    await Promise.all([get().refreshRecovery(record.disruptionId), get().refreshTelemetry(), get().refreshAllocations()])
    return record
  },

  setRecoveryAutomaticMode: async (enabled) => {
    const cfg = await api.recovery.setConfig(enabled)
    set({ recoveryConfig: cfg })
  },

  setActiveDisruptionId: (id) => set({ activeDisruptionId: id }),

  runWhatIf: async (body) => {
    const res = await api.recovery.whatIf(body)
    set({ whatIfResult: res })
    return res
  },

  runRaceCompare: async (body) => {
    const res = await api.race.compare(body ?? {})
    set({ raceResult: res })
    return res
  },

  runMultiSeedRace: async (body) => {
    const res = await api.race.multiSeed(body ?? { seedCount: 20 })
    set({ multiSeedResult: res })
    return res
  },

  acknowledgeAlert: async (alertId) => {
    await api.alerts.acknowledge(alertId)
    await get().refreshTelemetry()
  },

  resolveAlert: async (alertId) => {
    await api.alerts.resolve(alertId)
    await get().refreshTelemetry()
  },

  assignShipBerth: async (shipId, berthId) => {
    const st = await api.resources.assignShipBerth(shipId, berthId)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  holdShip: async (shipId, durationMin = 20) => {
    const st = await api.resources.holdShip(shipId, durationMin)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  releaseShip: async (shipId) => {
    const st = await api.resources.releaseShip(shipId)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  setCraneMaintenance: async (craneId, maintenance) => {
    const st = await api.resources.setCraneMaintenance(craneId, maintenance)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  setTruckMaintenance: async (truckId, maintenance) => {
    const st = await api.resources.setTruckMaintenance(truckId, maintenance)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  releaseTruckDriver: async (truckId) => {
    const st = await api.resources.releaseTruckDriver(truckId)
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  assignDriverToTruck: async (driverId, truckId) => {
    await api.resources.assignDriver(driverId, truckId)
    const st = await api.simulation.state()
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  acceptDriverJob: async (driverId) => {
    await api.resources.acceptDriverJob(driverId)
    await get().refreshTelemetry()
  },

  arriveDriverJob: async (driverId) => {
    await api.resources.arriveDriverJob(driverId)
    const st = await api.simulation.state()
    applyBackendSnapshotToPortStore(st)
    set({ stateVersion: st.stateVersion, poses: st.poses })
    void get().refreshTelemetry()
  },

  fetchContainers: async (params) => {
    if (get().appMode !== 'connected') return
    const res = await api.containers.list(params)
    set({ containerTracking: res })
  },

  fetchContainerDetail: async (identifier) => {
    if (get().appMode !== 'connected') return
    const res = await api.containers.detail(identifier)
    set({ containerDetail: res })
  },

  downloadCsvReport: async (dataset) => {
    await api.reports.downloadCsv(dataset)
  },
}))
