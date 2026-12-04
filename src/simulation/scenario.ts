/**
 * PortSync — seeded scenario data.
 *
 * One deterministic scenario (SEED = 20260214) produces the whole port:
 * ships, berths, cranes, vehicles, drivers, containers, warehouses and rail.
 * Times are simulated minutes from simulation start (clock begins at 06:00).
 */

import type {
  Berth,
  Container,
  Crane,
  Driver,
  Ship,
  Train,
  Truck,
  Warehouse,
} from '@/types'
import { BERTH_X, LAYOUT } from './layout'
import { intRange, mulberry32, pick, range, type Rng } from './rng'

export const SCENARIO_SEED = 20260214

/* ------------------------------------------------------------------ */
/* Ships                                                              */
/* ------------------------------------------------------------------ */

export const SHIPS: Ship[] = [
  {
    id: 'SH-1042',
    name: 'MV Kalinga Horizon',
    imo: 'IMO 9432117',
    voyage: 'V. 214 E',
    flag: 'India',
    berthId: 'B1',
    priority: 'High',
    cargoTEU: 1840,
    loa: 168,
    loaMaxDraftM: 12.4,
    approachStart: -420,
    berthedAt: -30,
    loadingStart: 2,
    completionAt: 132,
    departedAt: 150,
    status: 'Loading',
    delayed: false,
    delayMin: 0,
    livery: '#1f4f68',
    decks: { rows: 6, tiers: 4 },
  },
  {
    id: 'SH-1043',
    name: 'MV Digha Trader',
    imo: 'IMO 9578204',
    voyage: 'V. 088 W',
    flag: 'Panama',
    berthId: 'B3',
    priority: 'Standard',
    cargoTEU: 2120,
    loa: 182,
    loaMaxDraftM: 13.1,
    approachStart: -380,
    berthedAt: -22,
    loadingStart: 9,
    completionAt: 168,
    departedAt: 186,
    status: 'Loading',
    delayed: false,
    delayMin: 0,
    livery: '#1c3f57',
    decks: { rows: 7, tiers: 4 },
  },
  {
    id: 'SH-1044',
    name: 'MV Bay Crest',
    imo: 'IMO 9661882',
    voyage: 'V. 311 S',
    flag: 'Singapore',
    berthId: 'B2',
    priority: 'High',
    cargoTEU: 1650,
    loa: 154,
    loaMaxDraftM: 11.8,
    approachStart: -150,
    berthedAt: 34,
    loadingStart: 62,
    completionAt: 214,
    departedAt: 232,
    status: 'Approaching',
    delayed: false,
    delayMin: 0,
    livery: '#235a72',
    decks: { rows: 5, tiers: 4 },
  },
  {
    id: 'SH-1045',
    name: 'MV Sundarban Queen',
    imo: 'IMO 9388910',
    voyage: 'V. 145 N',
    flag: 'Liberia',
    berthId: 'B4',
    priority: 'Critical',
    cargoTEU: 2400,
    loa: 196,
    loaMaxDraftM: 14.2,
    approachStart: 52,
    berthedAt: 118,
    loadingStart: 148,
    completionAt: 306,
    departedAt: 324,
    status: 'Scheduled',
    delayed: false,
    delayMin: 0,
    livery: '#1a445c',
    decks: { rows: 8, tiers: 4 },
  },
  {
    id: 'SH-1039',
    name: 'MV Coral Venture',
    imo: 'IMO 9287411',
    voyage: 'V. 077 E',
    flag: 'Marshall Is.',
    berthId: 'B2',
    priority: 'Standard',
    cargoTEU: 980,
    loa: 142,
    loaMaxDraftM: 10.6,
    approachStart: -760,
    berthedAt: -600,
    loadingStart: -560,
    completionAt: -186,
    departedAt: -168,
    status: 'Completed',
    delayed: false,
    delayMin: 0,
    livery: '#2a6076',
    decks: { rows: 4, tiers: 3 },
  },
  {
    id: 'SH-1046',
    name: 'MV Malacca Star',
    imo: 'IMO 9705321',
    voyage: 'V. 402 E',
    flag: 'Malaysia',
    berthId: 'B1',
    priority: 'Critical',
    cargoTEU: 2260,
    loa: 190,
    loaMaxDraftM: 13.8,
    approachStart: 140,
    holdAt: 196,
    resumeAt: 232,
    berthedAt: 248,
    loadingStart: 276,
    completionAt: 420,
    departedAt: 438,
    status: 'Scheduled',
    delayed: true,
    delayMin: 45,
    livery: '#1d4a63',
    decks: { rows: 7, tiers: 5 },
  },
  {
    id: 'SH-1047',
    name: 'MV Tanjung Pioneer',
    imo: 'IMO 9542108',
    voyage: 'V. 219 W',
    flag: 'India',
    berthId: 'B3',
    priority: 'Standard',
    cargoTEU: 1740,
    loa: 176,
    loaMaxDraftM: 12.9,
    approachStart: 236,
    berthedAt: 300,
    loadingStart: 330,
    completionAt: 470,
    departedAt: 488,
    status: 'Scheduled',
    delayed: false,
    delayMin: 0,
    livery: '#224f66',
    decks: { rows: 6, tiers: 4 },
  },
  {
    id: 'SH-1048',
    name: 'MV Atlantic Meridian',
    imo: 'IMO 9811903',
    voyage: 'V. 512 S',
    flag: 'Greece',
    berthId: 'B4',
    priority: 'High',
    cargoTEU: 1980,
    loa: 186,
    loaMaxDraftM: 13.4,
    approachStart: 392,
    berthedAt: 452,
    loadingStart: 480,
    completionAt: 620,
    departedAt: 638,
    status: 'Scheduled',
    delayed: false,
    delayMin: 0,
    livery: '#1b465e',
    decks: { rows: 7, tiers: 4 },
  },
]

/* ------------------------------------------------------------------ */
/* Berths                                                             */
/* ------------------------------------------------------------------ */

export const BERTHS: Berth[] = [
  {
    id: 'B1',
    name: 'Berth 1 · West Quay',
    code: 'B-01',
    x: BERTH_X.B1,
    lengthM: 300,
    depthM: 15.5,
    maxDraftM: 14.5,
    craneIds: ['C-01', 'C-02'],
    status: 'Occupied',
    vesselId: 'SH-1042',
    note: 'Deep-water berth, twin STS gantry pair',
  },
  {
    id: 'B2',
    name: 'Berth 2 · Central',
    code: 'B-02',
    x: BERTH_X.B2,
    lengthM: 280,
    depthM: 14.2,
    maxDraftM: 13.6,
    craneIds: ['C-03', 'C-04'],
    status: 'Available',
    vesselId: null,
    note: 'Short-turnaround feeder berth',
  },
  {
    id: 'B3',
    name: 'Berth 3 · East Quay',
    code: 'B-03',
    x: BERTH_X.B3,
    lengthM: 320,
    depthM: 15.0,
    maxDraftM: 14.0,
    craneIds: ['C-05', 'C-06'],
    status: 'Occupied',
    vesselId: 'SH-1043',
    note: 'Reefer-capable, dual gantry',
  },
  {
    id: 'B4',
    name: 'Berth 4 · Outer',
    code: 'B-04',
    x: BERTH_X.B4,
    lengthM: 340,
    depthM: 16.4,
    maxDraftM: 15.2,
    craneIds: ['C-07', 'C-08'],
    status: 'Available',
    vesselId: null,
    note: 'ULCV capable — one gantry currently failed',
  },
]

/* ------------------------------------------------------------------ */
/* Cranes                                                             */
/* ------------------------------------------------------------------ */

const craneSeed: Array<Partial<Crane> & { id: string; x: number; berthId: string }> = [
  { id: 'C-01', x: BERTH_X.B1 - 42, berthId: 'B1', health: 94, utilization: 86, cycleOffset: 0.0 },
  { id: 'C-02', x: BERTH_X.B1 + 42, berthId: 'B1', health: 88, utilization: 79, cycleOffset: 0.52 },
  { id: 'C-03', x: BERTH_X.B2 - 42, berthId: 'B2', health: 97, utilization: 12, cycleOffset: 0.24 },
  { id: 'C-04', x: BERTH_X.B2 + 42, berthId: 'B2', health: 91, utilization: 9, cycleOffset: 0.71 },
  { id: 'C-05', x: BERTH_X.B3 - 42, berthId: 'B3', health: 82, utilization: 74, cycleOffset: 0.36 },
  { id: 'C-06', x: BERTH_X.B3 + 42, berthId: 'B3', health: 61, utilization: 0, cycleOffset: 0.12, maintenance: true },
  { id: 'C-07', x: BERTH_X.B4 - 42, berthId: 'B4', health: 79, utilization: 4, cycleOffset: 0.6 },
  { id: 'C-08', x: BERTH_X.B4 + 42, berthId: 'B4', health: 34, utilization: 0, cycleOffset: 0.9, failed: true },
]

export const CRANES: Crane[] = craneSeed.map((c, i): Crane => ({
  id: c.id,
  berthId: c.berthId,
  x: c.x,
  kind: 'Ship-to-Shore Gantry',
  status: c.failed ? 'Failed' : c.maintenance ? 'Maintenance' : i < 4 ? 'Working' : 'Idle',
  health: c.health ?? 90,
  utilization: c.utilization ?? 0,
  maintenance: Boolean(c.maintenance),
  failed: Boolean(c.failed),
  cycleOffset: c.cycleOffset ?? 0,
  period: 14 + (i % 3) * 1.5,
  lastService: ['12 Nov', '03 Nov', '21 Nov', '28 Oct', '09 Nov', '17 Nov', '30 Oct', '02 Oct'][i],
  assignedShipId: null,
  movesToday: [412, 388, 96, 74, 355, 0, 51, 0][i],
}))

/* ------------------------------------------------------------------ */
/* Drivers & vehicles                                                 */
/* ------------------------------------------------------------------ */

const DRIVER_NAMES = [
  'R. Mehta',
  'A. Nayak',
  'S. Patra',
  'K. Das',
  'M. Rao',
  'P. Behera',
  'J. Fernandes',
  'V. Kumar',
  'D. Sahu',
  'T. Mishra',
  'H. Sheikh',
  'N. Prasad',
]

export const DRIVERS: Driver[] = DRIVER_NAMES.map((name, i): Driver => ({
  id: `D-${String(i + 1).padStart(2, '0')}`,
  name,
  status: i === 6 ? 'Absent' : i === 10 ? 'Break' : 'On Duty',
  assignedVehicleId: i === 6 ? null : `V-${String(i + 1).padStart(2, '0')}`,
  shift: i % 3 === 0 ? '06:00 – 14:00' : i % 3 === 1 ? '14:00 – 22:00' : '22:00 – 06:00',
  hoursInShift: Number(range(mulberry32(1000 + i), 0.5, 7.4).toFixed(1)),
  task: [
    'Quay transfer loop',
    'Yard consolidation',
    'Reefer plug-in run',
    'Gate outbound',
    'Rail buffer transfer',
    'Quay transfer loop',
    'Unassigned — absent',
    'Warehouse put-away',
    'Empty repositioning',
    'Hazardous cargo run',
    'On break',
    'Rail loading',
  ][i],
}))

export const TRUCKS: Truck[] = Array.from({ length: 12 }, (_, i): Truck => {
  const rng = mulberry32(2200 + i)
  const offset = i / 12 + range(rng, -0.02, 0.02)
  return {
    id: `V-${String(i + 1).padStart(2, '0')}`,
    plate: `PSX · TR ${String(11 + i * 7)}`,
    type: i % 4 === 0 ? 'Port Truck' : 'Terminal Tractor',
    driverId: i === 6 ? null : `D-${String(i + 1).padStart(2, '0')}`,
    status: 'In Transit',
    fuel: i === 11 ? 34 : i === 8 ? 18 : Math.round(range(rng, 46, 96)),
    maintenance: i === 11,
    offset: offset < 0 ? offset + 1 : offset,
    speedFactor: Number(range(rng, 0.86, 1.14).toFixed(2)),
    odometerKm: Math.round(range(rng, 12400, 48600)),
    currentJob: [
      'Berth 1 → Yard A',
      'Yard B → Warehouse 01',
      'Rail buffer → Yard E',
      'Gate in → Berth 3',
      'Yard C → Gate out',
      'Reefer run → Yard D',
      'Idle at staging',
      'Berth 3 → Yard C',
      'Berth 2 → Yard B',
      'Warehouse 02 → Rail',
      'Gate out → Yard A',
      'Workshop — scheduled service',
    ][i],
  }
})

/* ------------------------------------------------------------------ */
/* Warehouses                                                         */
/* ------------------------------------------------------------------ */

export const WAREHOUSES: Warehouse[] = [
  {
    id: 'WH-01',
    name: 'Transit Shed A',
    capacityTEU: 4200,
    // `occupancyTEU` is recomputed each tick from this baseline plus tracked
    // container flow (yarded − dispatched), so it is never overwritten.
    baseOccupancyTEU: 3186,
    occupancyTEU: 3186,
    zones: ['A1 · Import', 'A2 · Export', 'A3 · Bonded'],
    congestionThreshold: 85,
  },
  {
    id: 'WH-02',
    name: 'Bonded Warehouse B',
    capacityTEU: 2400,
    baseOccupancyTEU: 1812,
    occupancyTEU: 1812,
    zones: ['B1 · Customs', 'B2 · Strip-out'],
    congestionThreshold: 85,
  },
  {
    id: 'WH-03',
    name: 'Reefer Yard C',
    capacityTEU: 1800,
    baseOccupancyTEU: 1692,
    occupancyTEU: 1692,
    zones: ['C1 · Reefer plugs', 'C2 · Cold chain'],
    congestionThreshold: 85,
  },
]

/* ------------------------------------------------------------------ */
/* Containers                                                         */
/* ------------------------------------------------------------------ */

const OWNERS = ['MSKU', 'MSCU', 'CMAU', 'HLXU', 'TGHU', 'TCNU', 'OOLU']
const ISO_TYPES = ['22G1', '42G1', '45R1', '22R1', '45G1']
const YARD_BAYS = ['YA-01', 'YB-04', 'YC-02', 'YD-03', 'YE-07', 'R-02', 'R-05']

export function buildContainers(seed = SCENARIO_SEED): Container[] {
  const rng = mulberry32(seed)
  const activeShips = SHIPS.filter((s) => s.id !== 'SH-1039')
  return Array.from({ length: 48 }, (_, i): Container => {
    const ship = activeShips[i % activeShips.length]
    const owner = pick(rng, OWNERS)
    const serial = intRange(rng, 100000, 999999)
    const check = intRange(rng, 0, 9)
    // A box cannot start its quay transfer before its vessel's cargo operations
    // open, so the offset from `loadingStart` is queued ≥ 0. That queue is the
    // container wait metric (see kpis.ts). Transfer itself takes 26–58 min.
    const base = ship.loadingStart
    const loadAt = base + range(rng, 0, 26)
    const yardAt = loadAt + range(rng, 26, 58)
    const dispatchAt = yardAt + range(rng, 55, 140)
    const deliverAt = dispatchAt + range(rng, 40, 120)
    const bay = pick(rng, YARD_BAYS)
    return {
      id: `${owner} ${serial}-${check}`,
      booking: `BK-${intRange(rng, 40000, 99999)}`,
      bl: `BL-${intRange(rng, 200000, 899999)}`,
      iso: pick(rng, ISO_TYPES),
      status: 'Allocated',
      priority: i % 9 === 0 ? 'Critical' : i % 4 === 0 ? 'High' : 'Standard',
      shipId: ship.id,
      craneId: i % 3 === 0 ? null : `C-0${1 + (i % 8)}`,
      truckId: `V-${String(1 + (i % 12)).padStart(2, '0')}`,
      yardBay: bay,
      warehouseId: `WH-0${1 + (i % 3)}`,
      eta: deliverAt,
      delayed: i % 7 === 3,
      weightT: Number(range(rng, 8, 28).toFixed(1)),
      timeline: { loadAt, yardAt, dispatchAt, deliverAt },
    }
  })
}

/* ------------------------------------------------------------------ */
/* Rail                                                               */
/* ------------------------------------------------------------------ */

export const TRAIN: Train = {
  id: 'TR-204',
  name: 'PSX-204 · Coastal Freight',
  status: 'Loading',
  cars: Array.from({ length: 10 }, (_, i) => ({
    id: `CAR-${i + 1}`,
    containerId: i % 4 === 3 ? null : `CARGO-${1000 + i}`,
  })),
  offset: 0,
  speedFactor: 1,
}

/* ------------------------------------------------------------------ */
/* Scenario bundle                                                    */
/* ------------------------------------------------------------------ */

export interface ScenarioBundle {
  ships: Ship[]
  berths: Berth[]
  cranes: Crane[]
  trucks: Truck[]
  drivers: Driver[]
  containers: Container[]
  warehouses: Warehouse[]
  train: Train
}

/** Fresh deep copies so Reset always restores the exact starting frame. */
export function buildScenario(): ScenarioBundle {
  return {
    ships: SHIPS.map((s) => ({ ...s })),
    berths: BERTHS.map((b) => ({ ...b, craneIds: [...b.craneIds] })),
    cranes: CRANES.map((c) => ({ ...c })),
    trucks: TRUCKS.map((v) => ({ ...v })),
    drivers: DRIVERS.map((d) => ({ ...d })),
    containers: buildContainers().map((c) => ({ ...c, timeline: { ...c.timeline } })),
    warehouses: WAREHOUSES.map((w) => ({ ...w, zones: [...w.zones] })),
    train: { ...TRAIN, cars: TRAIN.cars.map((c) => ({ ...c })) },
  }
}

/** Small helper for the UI: a stable, readable seed label. */
export function scenarioLabel() {
  return `SEED ${SCENARIO_SEED}`
}

export type { Rng }
export { LAYOUT }
