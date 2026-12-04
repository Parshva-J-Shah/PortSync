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
  if (!poses) {
    usePortStore.setState({ simTime, mode, speed })
    return
  }

  const cur = usePortStore.getState()
  const whMap = new Map(poses.warehouses.map((w) => [w.id, w]))
  const berthMap = new Map(poses.berths.map((b) => [b.id, b]))
  const craneMap = new Map(poses.cranes.map((c) => [c.id, c]))
  const shipMap = new Map(poses.ships.map((s) => [s.id, s]))
  const truckMap = new Map(poses.trucks.map((t) => [t.id, t]))

  const ships = cur.ships.map((s) => {
    const p = shipMap.get(s.id)
    if (!p || p.operationalStatus === s.status) return s
    return { ...s, status: p.operationalStatus as Ship['status'] }
  })

  const berths = cur.berths.map((b) => {
    const p = berthMap.get(b.id)
    if (!p || (p.operationalStatus === b.status && p.vesselId === b.vesselId)) return b
    return { ...b, status: p.operationalStatus as Berth['status'], vesselId: p.vesselId }
  })

  const cranes = cur.cranes.map((c) => {
    const p = craneMap.get(c.id)
    if (!p || (p.operationalStatus === c.status && p.assignedShipId === c.assignedShipId)) return c
    return {
      ...c,
      status: p.operationalStatus as Crane['status'],
      assignedShipId: p.assignedShipId,
    }
  })

  const trucks = cur.trucks.map((t) => {
    const p = truckMap.get(t.id)
    if (!p || (p.operationalStatus === t.status && p.driverId === t.driverId && p.currentJob === t.currentJob)) {
      return t
    }
    return {
      ...t,
      status: p.operationalStatus as Truck['status'],
      driverId: p.driverId,
      currentJob: p.currentJob,
    }
  })

  const warehouses = cur.warehouses.map((w) => {
    const p = whMap.get(w.id)
    if (!p || p.occupancyTEU === w.occupancyTEU) return w
    return { ...w, occupancyTEU: p.occupancyTEU }
  })

  usePortStore.setState({
    simTime,
    mode,
    speed,
    ships,
    berths,
    cranes,
    trucks,
    warehouses,
  })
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
  refreshTelemetry: () => Promise<void>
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
    if (bootChecked) return
    bootChecked = true
    try {
      const h = await api.health(1500)
      if (h.status === 'ok') {
        set({ healthInfo: h })
        await get().connectBackend()
      }
    } catch {
      // Backend not running at initial boot — stay safely in LOCAL DEMO mode cleanly
    }
  },

  connectBackend: async () => {
    const prevMode = get().appMode
    if (prevMode === 'demo' && demoBackup === null) {
      captureDemoBackup()
    }
    set({ appMode: 'connecting', connectionError: null, retrying: false })

    try {
      const [h, st] = await Promise.all([api.health(3000), api.simulation.state()])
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
            set({ stateVersion: msg.stateVersion, poses: msg.poses })
          } else if (
            msg.type === 'allocation_event' ||
            msg.type === 'disruption_event' ||
            msg.type === 'recovery_event' ||
            msg.type === 'control_event'
          ) {
            void get().refreshTelemetry()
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

      // Hydrate dashboard & intelligence slices asynchronously after connection is active
      void get().refreshTelemetry()
      void get().refreshAllocations()
      void get().refreshRecovery()
      return true
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect to backend'
      set({
        appMode: 'connection_lost',
        connectionError: msg,
        retrying: false,
      })
      return false
    }
  },

  switchToDemo: () => {
    wsClient.disconnect()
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
    const state = await api.simulation.control({ action, speed, stepMinutes })
    applyBackendSnapshotToPortStore(state)
    set({ stateVersion: state.stateVersion, poses: state.poses })
    void get().refreshTelemetry()
  },

  resetBackend: async (seed) => {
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
  },

  refreshTelemetry: async () => {
    if (get().appMode !== 'connected') return
    if (telemetryRefreshPromise) return telemetryRefreshPromise
    telemetryRefreshPromise = (async () => {
      try {
        const [analyticsRes, alertsRes, driversRes] = await Promise.all([
          api.analytics.get(120),
          api.alerts.list({ limit: 50 }),
          api.resources.drivers(),
        ])
        set({ analytics: analyticsRes, alertsData: alertsRes, driversRoster: driversRes })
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
