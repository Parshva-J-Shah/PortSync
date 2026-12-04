/**
 * PortSync — world layout constants.
 *
 * Units are metres. The quay runs along the X axis, the water lies on the
 * negative-Z side, the yard and warehouses are on positive Z.
 */

export const LAYOUT = {
  waterY: 0,
  quayY: 3.2,
  quayFrontZ: 0,
  quayDepth: 46,
  quayHalfLength: 340,
  shipCenterZ: -20,
  shipDeckY: 12,
  shipHullHalfBeam: 14,
  craneRailZ: [6, 34] as const,
  boomY: 33,
  boomStartZ: -46,
  boomEndZ: 24,
  trolleyShipZ: -20,
  trolleyLandZ: 17,
  spreaderShipY: 24.6,
  spreaderLandY: 5.6,
  yard: { x0: -296, x1: 296, z0: 76, z1: 206 },
  warehouseZ: 238,
  railZ: 348,
  roadZ: 18,
  gateZ: 268,
  gateX: -318,
  anchorage: { x: -300, z: -430 },
} as const

export const BERTH_X: Record<string, number> = {
  B1: -240,
  B2: -80,
  B3: 80,
  B4: 240,
}

export const YARD_BAYS = [
  { id: 'YA', label: 'Yard A · Import', x0: -292, x1: -152, z0: 80, z1: 132 },
  { id: 'YB', label: 'Yard B · Export', x0: -142, x1: 2, z0: 80, z1: 132 },
  { id: 'YC', label: 'Yard C · Transhipment', x0: 12, x1: 152, z0: 80, z1: 132 },
  { id: 'YD', label: 'Yard D · Empty / Reefer', x0: 162, x1: 292, z0: 80, z1: 132 },
  { id: 'YE', label: 'Yard E · Rail buffer', x0: -292, x1: 292, z0: 150, z1: 204 },
] as const

export const WAREHOUSE_X = [-200, 0, 200] as const

export const SHIP_LANES = [-240, -80, 80, 240].map((x) => ({ x }))
