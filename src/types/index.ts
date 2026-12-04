/**
 * PortSync — shared domain types.
 *
 * These interfaces are the contract between the UI, the local simulation
 * adapter (src/simulation) and a future Python/SimPy + FastAPI backend.
 * See API_CONTRACT.md for the matching REST shapes.
 */

export type SimMode = 'running' | 'paused'
export type EnvironmentMode = 'night' | 'day'
export type QualityPreset = 'high' | 'medium' | 'low'
export type ViewMode = '3d' | '2d'

export type Priority = 'Critical' | 'High' | 'Standard'

/* ------------------------------------------------------------------ */
/* Ships                                                              */
/* ------------------------------------------------------------------ */

export type ShipStatus =
  | 'Scheduled'
  | 'Approaching'
  | 'Arrived'
  | 'Berthed'
  | 'Loading'
  | 'Completed'
  | 'Delayed'

export interface Ship {
  id: string
  name: string
  imo: string
  voyage: string
  flag: string
  /** Berth the ship is allocated to. `null` when awaiting allocation. */
  berthId: string | null
  priority: Priority
  /** Cargo volume in TEU. */
  cargoTEU: number
  /** Length overall, metres (used for berth compatibility). */
  loa: number
  loaMaxDraftM: number
  /** Simulated-clock times, in simulated minutes since simulation start. */
  approachStart: number
  berthedAt: number
  loadingStart: number
  completionAt: number
  /** Set when the ship has departed the berth. */
  departedAt?: number
  /** Present when the ship is held at anchorage by a delay. */
  holdAt?: number
  resumeAt?: number
  status: ShipStatus
  delayed: boolean
  delayMin: number
  /** Hull livery accent — keeps ships visually distinct. */
  livery: string
  decks: { rows: number; tiers: number }
}

/* ------------------------------------------------------------------ */
/* Berths                                                             */
/* ------------------------------------------------------------------ */

export type BerthStatus = 'Available' | 'Occupied' | 'Reserved' | 'Maintenance' | 'Unavailable'

export interface Berth {
  id: string
  name: string
  code: string
  /** World x position of the berth centre. */
  x: number
  lengthM: number
  depthM: number
  maxDraftM: number
  craneIds: string[]
  status: BerthStatus
  vesselId: string | null
  note: string
}

/* ------------------------------------------------------------------ */
/* Cranes                                                             */
/* ------------------------------------------------------------------ */

export type CraneStatus = 'Working' | 'Idle' | 'Maintenance' | 'Failed'

export interface Crane {
  id: string
  berthId: string
  /** World x position of the crane portal. */
  x: number
  kind: 'Ship-to-Shore Gantry'
  status: CraneStatus
  /** Percentage 0–100. */
  health: number
  /** Percentage 0–100. */
  utilization: number
  maintenance: boolean
  failed: boolean
  /** Phase offset so cranes are not synchronised. */
  cycleOffset: number
  /** Seconds per simulated hoist cycle. */
  period: number
  lastService: string
  /** Ship this crane is currently serving, derived each tick. */
  assignedShipId: string | null
  movesToday: number
}

/* ------------------------------------------------------------------ */
/* Vehicles & drivers                                                 */
/* ------------------------------------------------------------------ */

export type TruckStatus = 'Available' | 'Assigned' | 'Loading' | 'In Transit' | 'Maintenance'

export interface Truck {
  id: string
  plate: string
  type: 'Terminal Tractor' | 'Port Truck'
  driverId: string | null
  status: TruckStatus
  fuel: number
  maintenance: boolean
  /** Position along the shared road loop, 0..1. */
  offset: number
  speedFactor: number
  odometerKm: number
  currentJob: string
}

export type DriverStatus = 'On Duty' | 'Break' | 'Rest' | 'Absent'

export interface Driver {
  id: string
  name: string
  status: DriverStatus
  assignedVehicleId: string | null
  shift: string
  hoursInShift: number
  task: string
}

/* ------------------------------------------------------------------ */
/* Containers                                                         */
/* ------------------------------------------------------------------ */

export type ContainerStatus =
  | 'Waiting'
  | 'Allocated'
  | 'Loading'
  | 'In Transit'
  | 'Yard'
  | 'Rail Dispatch'
  | 'Road Dispatch'
  | 'Delivered'

export interface Container {
  id: string
  booking: string
  bl: string
  iso: string
  status: ContainerStatus
  priority: Priority
  shipId: string
  craneId: string | null
  truckId: string | null
  yardBay: string
  warehouseId: string
  eta: number
  delayed: boolean
  weightT: number
  /** Scheduled lifecycle milestones (simulated minutes). */
  timeline: { loadAt: number; yardAt: number; dispatchAt: number; deliverAt: number }
}

/* ------------------------------------------------------------------ */
/* Warehouses, rail, events                                           */
/* ------------------------------------------------------------------ */

export interface Warehouse {
  id: string
  name: string
  capacityTEU: number
  /** Occupied TEU at simulation start — the baseline the live figure is derived from. */
  baseOccupancyTEU: number
  /** Live occupied TEU: baseline plus tracked container flow (see `deriveEntities`). */
  occupancyTEU: number
  zones: string[]
  congestionThreshold: number
}

export interface TrainCar {
  id: string
  containerId: string | null
}

export interface Train {
  id: string
  name: string
  status: 'Loading' | 'Ready' | 'Departed' | 'Delayed'
  cars: TrainCar[]
  /** Position along the rail loop, 0..1. */
  offset: number
  speedFactor: number
}

export type EventSeverity = 'info' | 'success' | 'warning' | 'critical'
export type EventCategory = 'ship' | 'crane' | 'vehicle' | 'container' | 'rail' | 'system'

export interface PortEvent {
  id: string
  /** Simulated-clock time of the event (minutes since simulation start). */
  t: number
  category: EventCategory
  severity: EventSeverity
  title: string
  detail: string
  entityId?: string
}

/* ------------------------------------------------------------------ */
/* Selection & camera                                                 */
/* ------------------------------------------------------------------ */

export type EntityKind = 'ship' | 'berth' | 'crane' | 'truck' | 'warehouse' | 'container' | 'train'

export interface Selection {
  kind: EntityKind
  id: string
}

export type CameraPreset = 'overview' | 'quay' | 'scape' | 'yard' | 'rail' | 'sea'

export type LayerKey =
  | 'ships'
  | 'berths'
  | 'cranes'
  | 'trucks'
  | 'containers'
  | 'warehouses'
  | 'rail'
  | 'labels'
  | 'water'

/* ------------------------------------------------------------------ */
/* Allocation & disruption contracts (engine lands in a later phase)   */
/* ------------------------------------------------------------------ */

export interface AllocationFactor {
  key: string
  label: string
  /** Normalised 0..1 contribution before weighting. */
  value: number
  weight: number
  /** value * weight — the points this factor added to the total. */
  points: number
  explanation: string
}

export interface AllocationCandidate {
  resourceId: string
  resourceLabel: string
  totalScore: number
  eligible: boolean
  rejectedReason?: string
  factors: AllocationFactor[]
}

export interface AllocationRecommendation {
  id: string
  taskId: string
  taskLabel: string
  resourceKind: 'crane' | 'truck' | 'driver' | 'berth'
  recommended: AllocationCandidate | null
  candidates: AllocationCandidate[]
  createdAt: number
  committed: boolean
}

export type DisruptionKind =
  | 'crane_failure'
  | 'ship_early'
  | 'ship_late'
  | 'driver_absent'
  | 'truck_low_fuel'
  | 'warehouse_full'
  | 'dock_unavailable'
  | 'road_congestion'
  | 'rail_delay'

export interface DisruptionEvent {
  id: string
  kind: DisruptionKind
  label: string
  appliedAt: number
  affectedEntityIds: string[]
  recoveryAction: string
}

export interface KpiResult {
  key: string
  label: string
  value: number
  unit: string
  /** True when a smaller number is better (waiting time, turnaround). */
  lowerIsBetter: boolean
  format: 'number' | 'percent' | 'duration' | 'currency'
  baseline?: number
}

export interface SimulationConfig {
  seed: number
  durationMin: number
  speedMultiplier: number
  scenarioId: string
}
