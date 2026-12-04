import { AnimatePresence, motion } from 'framer-motion'
import type { ReactNode } from 'react'
import {
  X,
  Crosshair,
  Eye,
  Anchor,
  Ship as ShipIcon,
  Construction,
  Truck,
  Warehouse as WarehouseIcon,
  Container as ContainerIcon,
  TrainFront,
  ArrowUpRight,
  CircleSlash,
} from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { Badge, Button, Divider, KeyValue, Meter, SectionLabel } from '@/components/ui/Primitives'
import { craneTone, shipTone, truckTone, berthTone } from '@/simulation/model'
import { formatMinutes, formatNumber, formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'
import type { EntityKind } from '@/types'
import type { Tone } from '@/simulation/model'

const KIND_META: Record<EntityKind, { label: string; icon: typeof ShipIcon }> = {
  ship: { label: 'Vessel', icon: ShipIcon },
  crane: { label: 'Gantry crane', icon: Construction },
  truck: { label: 'Vehicle', icon: Truck },
  berth: { label: 'Berth', icon: Anchor },
  warehouse: { label: 'Warehouse', icon: WarehouseIcon },
  container: { label: 'Container', icon: ContainerIcon },
  train: { label: 'Rail service', icon: TrainFront },
}

const PRIORITY_TONE: Record<string, Tone> = {
  Critical: 'critical',
  High: 'warning',
  Standard: 'inactive',
}

function LinkButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[10.5px] text-cyan/90 transition-colors hover:border-cyan/35 hover:bg-cyan/10"
    >
      {label}
      <ArrowUpRight className="h-3 w-3" />
    </button>
  )
}

export function ObjectDrawer() {
  const selected = usePortStore((s) => s.selected)
  const ships = usePortStore((s) => s.ships)
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const berths = usePortStore((s) => s.berths)
  const warehouses = usePortStore((s) => s.warehouses)
  const containers = usePortStore((s) => s.containers)
  const train = usePortStore((s) => s.train)
  const events = usePortStore((s) => s.events)
  const simTime = usePortStore((s) => s.simTime)
  const follow = usePortStore((s) => s.follow)
  const select = usePortStore((s) => s.select)
  const setFollow = usePortStore((s) => s.setFollow)
  const focusObject = usePortStore((s) => s.focusObject)

  if (!selected) return <AnimatePresence />

  const meta = KIND_META[selected.kind]
  const Icon = meta.icon
  const isFollowing = follow?.kind === selected.kind && follow?.id === selected.id

  let title = selected.id
  let subtitle = ''
  let tone: Tone = 'inactive'
  let statusLabel = ''
  const facts: { label: string; value: ReactNode; tone?: Tone }[] = []
  const links: { label: string; onClick: () => void }[] = []
  let meter: { label: string; value: number; tone: Tone; caption?: string } | null = null
  let nextTask = ''
  let canFollow = false

  if (selected.kind === 'ship') {
    const ship = ships.find((s) => s.id === selected.id)
    if (ship) {
      title = ship.name
      subtitle = `${ship.imo} · Voyage ${ship.voyage}`
      tone = shipTone(ship)
      statusLabel = ship.delayed ? `${ship.status} · +${ship.delayMin} min` : ship.status
      canFollow = true
      const progress =
        ship.status === 'Loading'
          ? Math.min(100, Math.max(0, ((simTime - ship.loadingStart) / (ship.completionAt - ship.loadingStart)) * 100))
          : ship.status === 'Completed'
            ? 100
            : 0
      meter = {
        label: 'Cargo operation',
        value: progress,
        tone: ship.delayed ? 'warning' : 'active',
        caption: `${Math.round(progress)}% of service window elapsed`,
      }
      facts.push(
        { label: 'Priority', value: ship.priority, tone: PRIORITY_TONE[ship.priority] },
        { label: 'Berth', value: ship.berthId ?? 'Unallocated' },
        { label: 'Cargo', value: `${formatNumber(ship.cargoTEU)} TEU` },
        { label: 'Length overall', value: `${ship.loa} m` },
        { label: 'Max draft', value: `${ship.loaMaxDraftM} m` },
        { label: 'ETA', value: formatSimClock(ship.berthedAt) },
        { label: 'Service completion', value: formatSimClock(ship.completionAt) },
        { label: 'Delay', value: ship.delayMin ? `${ship.delayMin} min` : 'On schedule', tone: ship.delayMin ? 'warning' : 'positive' },
      )
      nextTask =
        ship.status === 'Scheduled'
          ? 'Awaiting berth window release'
          : ship.status === 'Approaching'
            ? `Manoeuvre to ${ship.berthId} · mooring in ${formatMinutes(Math.max(0, ship.berthedAt - simTime))}`
            : ship.status === 'Arrived'
              ? 'Securing mooring lines and gangway'
              : ship.status === 'Berthed'
                ? 'Awaiting gantry engagement'
                : ship.status === 'Loading'
                  ? 'Cargo operation under way'
                  : 'Departure clearance'
      const assignedCranes = cranes.filter((c) => c.assignedShipId === ship.id)
      if (ship.berthId) {
        links.push({ label: `Berth ${ship.berthId}`, onClick: () => focusObject({ kind: 'berth', id: ship.berthId! }) })
      }
      assignedCranes.slice(0, 2).forEach((crane) =>
        links.push({ label: crane.id, onClick: () => focusObject({ kind: 'crane', id: crane.id }) }),
      )
    }
  } else if (selected.kind === 'crane') {
    const crane = cranes.find((c) => c.id === selected.id)
    if (crane) {
      title = crane.id
      subtitle = `${crane.kind} · ${crane.berthId}`
      tone = craneTone(crane)
      statusLabel = crane.status
      facts.push(
        { label: 'Availability', value: crane.status === 'Working' ? 'Engaged' : crane.status, tone: crane.failed ? 'critical' : undefined },
        { label: 'Equipment health', value: `${crane.health}%`, tone: crane.health < 50 ? 'critical' : crane.health < 80 ? 'warning' : 'positive' },
        { label: 'Utilisation', value: `${crane.utilization}%` },
        { label: 'Hoist cycle', value: `${crane.period.toFixed(1)} min` },
        { label: 'Moves today', value: formatNumber(crane.movesToday) },
        { label: 'Last service', value: crane.lastService },
        { label: 'Assigned vessel', value: crane.assignedShipId ?? '—' },
      )
      meter = { label: 'Structural health', value: crane.health, tone: crane.health < 50 ? 'critical' : crane.health < 80 ? 'warning' : 'positive' }
      nextTask =
        crane.status === 'Failed'
          ? 'Locked out — no hoist cycles until engineering release'
          : crane.status === 'Maintenance'
            ? 'Boom and rope inspection in progress'
            : crane.status === 'Working'
              ? `Hoist cycle over ${crane.assignedShipId ?? 'vessel'}`
              : 'Idle — available for allocation'
      if (crane.assignedShipId) {
        links.push({ label: crane.assignedShipId, onClick: () => focusObject({ kind: 'ship', id: crane.assignedShipId! }) })
      }
      links.push({ label: `Berth ${crane.berthId}`, onClick: () => focusObject({ kind: 'berth', id: crane.berthId }) })
    }
  } else if (selected.kind === 'truck') {
    const truck = trucks.find((t) => t.id === selected.id)
    if (truck) {
      title = `${truck.id} · ${truck.plate}`
      subtitle = truck.type
      const driver = drivers.find((d) => d.id === truck.driverId)
      tone = truckTone(truck)
      statusLabel = truck.status
      canFollow = true
      facts.push(
        { label: 'Driver', value: driver?.name ?? 'Unassigned' },
        { label: 'Duty status', value: driver?.status ?? '—' },
        { label: 'Fuel level', value: `${truck.fuel}%`, tone: truck.fuel < 20 ? 'critical' : truck.fuel < 40 ? 'warning' : 'positive' },
        { label: 'Current task', value: truck.currentJob },
        { label: 'Odometer', value: `${formatNumber(truck.odometerKm)} km` },
        { label: 'Shift', value: driver?.shift ?? '—' },
      )
      meter = { label: 'Fuel', value: truck.fuel, tone: truck.fuel < 20 ? 'critical' : truck.fuel < 40 ? 'warning' : 'positive' }
      nextTask =
        truck.status === 'Maintenance'
          ? 'Workshop service — removed from dispatch pool'
          : truck.status === 'Loading'
            ? 'Transfer at berth apron'
            : truck.status === 'In Transit'
              ? 'En route on the terminal road loop'
              : 'Awaiting next dispatch'
      if (driver) {
        links.push({ label: driver.id, onClick: () => focusObject({ kind: 'truck', id: truck.id }) })
      }
    }
  } else if (selected.kind === 'berth') {
    const berth = berths.find((b) => b.id === selected.id)
    if (berth) {
      title = berth.name
      subtitle = `${berth.code} · ${berth.lengthM} m quay`
      tone = berthTone(berth.status)
      statusLabel = berth.status
      facts.push(
        { label: 'Current vessel', value: berth.vesselId ?? 'No vessel' },
        { label: 'Availability', value: berth.status === 'Occupied' ? 'Occupied' : 'Available now', tone: berth.status === 'Occupied' ? 'warning' : 'positive' },
        { label: 'Depth', value: `${berth.depthM} m` },
        { label: 'Max draft', value: `${berth.maxDraftM} m` },
        { label: 'Assigned gantries', value: berth.craneIds.join(' · ') },
      )
      nextTask = berth.status === 'Occupied' ? 'Vessel operations in progress' : 'Open for allocation'
      if (berth.vesselId) {
        links.push({ label: berth.vesselId, onClick: () => focusObject({ kind: 'ship', id: berth.vesselId! }) })
      }
      berth.craneIds.forEach((id) => links.push({ label: id, onClick: () => focusObject({ kind: 'crane', id }) }))
    }
  } else if (selected.kind === 'warehouse') {
    const wh = warehouses.find((w) => w.id === selected.id)
    if (wh) {
      const fill = (wh.occupancyTEU / wh.capacityTEU) * 100
      title = wh.name
      subtitle = `${wh.id} · ${wh.zones.length} zones`
      tone = fill >= wh.congestionThreshold ? 'warning' : 'positive'
      statusLabel = fill >= wh.congestionThreshold ? 'Congested' : 'Normal'
      meter = { label: 'Capacity used', value: fill, tone: fill >= wh.congestionThreshold ? 'warning' : 'positive', caption: `${formatNumber(wh.occupancyTEU)} of ${formatNumber(wh.capacityTEU)} TEU` }
      facts.push(
        { label: 'Capacity', value: `${formatNumber(wh.capacityTEU)} TEU` },
        { label: 'Occupancy', value: `${formatNumber(wh.occupancyTEU)} TEU` },
        { label: 'Available', value: `${formatNumber(wh.capacityTEU - wh.occupancyTEU)} TEU` },
        { label: 'Warning threshold', value: `${wh.congestionThreshold}%` },
        { label: 'Zones', value: wh.zones.join(' · ') },
      )
      nextTask = fill >= wh.congestionThreshold ? 'Divert inbound boxes to alternate shed' : 'Accepting inbound movements'
    }
  } else if (selected.kind === 'container') {
    const container = containers.find((c) => c.id === selected.id)
    if (container) {
      const ship = ships.find((s) => s.id === container.shipId)
      title = container.id
      subtitle = `${container.iso} · Booking ${container.booking}`
      tone = container.delayed ? 'warning' : 'active'
      statusLabel = container.status
      facts.push(
        { label: 'Bill of lading', value: container.bl },
        { label: 'Priority', value: container.priority, tone: PRIORITY_TONE[container.priority] },
        { label: 'Vessel', value: ship?.name ?? '—' },
        { label: 'Yard position', value: container.yardBay },
        { label: 'Warehouse', value: container.warehouseId },
        { label: 'Gross weight', value: `${container.weightT} t` },
        { label: 'ETA to dispatch', value: formatSimClock(container.eta) },
      )
      nextTask = container.delayed ? 'Flagged delayed — recovery pending' : 'Progressing through planned lifecycle'
      if (ship) links.push({ label: ship.name, onClick: () => focusObject({ kind: 'ship', id: ship.id }) })
    }
  } else if (selected.kind === 'train') {
    title = train.name
    subtitle = `${train.cars.length} wagons · rail terminal`
    statusLabel = train.status
    tone = train.status === 'Delayed' ? 'warning' : 'active'
    const loaded = train.cars.filter((c) => c.containerId).length
    facts.push(
      { label: 'Status', value: train.status },
      { label: 'Wagons', value: String(train.cars.length) },
      { label: 'Loaded wagons', value: `${loaded}/${train.cars.length}` },
      { label: 'Service', value: 'Coastal freight · daily' },
    )
    meter = { label: 'Wagon loading', value: (loaded / train.cars.length) * 100, tone: 'active' }
    nextTask = 'Departure once loading is closed out'
  }

  const relatedEvents = events.filter((e) => e.entityId === selected.id).slice(0, 3)

  return (
    <AnimatePresence>
      <motion.aside
        key={`${selected.kind}-${selected.id}`}
        initial={{ opacity: 0, x: 24 }}
        animate={{ opacity: 1, x: 0 }}
        exit={{ opacity: 0, x: 24 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="pointer-events-auto absolute inset-x-3 bottom-[84px] z-30 max-h-[62%] overflow-hidden rounded-xl border border-white/10 bg-[#081722]/95 shadow-hud backdrop-blur-2xl sm:inset-x-auto sm:right-4 sm:top-[76px] sm:bottom-[84px] sm:w-[352px] sm:max-h-none"
      >
        <div className="flex h-full max-h-[inherit] flex-col">
          <div className="relative border-b border-white/[0.07] px-4 pb-3 pt-3.5">
            <div className="absolute inset-x-0 top-0 h-px hairline-top" />
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="hud-label flex items-center gap-1.5">
                  <Icon className="h-3 w-3 text-cyan/70" strokeWidth={2} />
                  {meta.label}
                  <span className="text-muted/40">·</span>
                  <span className="font-mono normal-case tracking-normal text-muted/80">{selected.id}</span>
                </div>
                <h2 className="mt-1.5 truncate text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
                {subtitle ? <p className="mt-0.5 truncate text-[10.5px] text-muted">{subtitle}</p> : null}
              </div>
              <button
                onClick={() => select(null)}
                aria-label="Close inspector"
                className="rounded-md border border-white/10 p-1 text-muted transition-colors hover:border-white/25 hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <Badge tone={tone} pulse={tone === 'active'}>{statusLabel}</Badge>
              {isFollowing ? <Badge tone="active" icon={Eye}>Following</Badge> : null}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 scroll-thin">
            <div className="flex gap-1.5">
              <Button
                size="xs"
                variant="secondary"
                icon={Crosshair}
                onClick={() => focusObject({ kind: selected.kind, id: selected.id })}
              >
                Focus
              </Button>
              {canFollow ? (
                <Button
                  size="xs"
                  variant={isFollowing ? 'outline' : 'secondary'}
                  icon={isFollowing ? CircleSlash : Eye}
                  onClick={() => setFollow(isFollowing ? null : { kind: selected.kind, id: selected.id })}
                >
                  {isFollowing ? 'Stop follow' : 'Follow'}
                </Button>
              ) : null}
            </div>

            {meter ? (
              <div className="mt-3 rounded-lg border border-white/[0.07] bg-white/[0.025] p-2.5">
                <div className="mb-1.5 flex items-baseline justify-between">
                  <span className="hud-label">{meter.label}</span>
                  <span className="font-mono text-[12px] text-ink">{Math.round(meter.value)}%</span>
                </div>
                <Meter value={meter.value} tone={meter.tone} height={5} />
                {meter.caption ? <p className="mt-1.5 text-[10px] text-muted/80">{meter.caption}</p> : null}
              </div>
            ) : null}

            <div className="mt-3">
              <SectionLabel className="mb-1">Operational state</SectionLabel>
              <div className="divide-y divide-white/[0.045]">
                {facts.map((fact) => (
                  <KeyValue key={fact.label} label={fact.label} value={fact.value} tone={fact.tone} />
                ))}
              </div>
            </div>

            <div className="mt-3 rounded-lg border border-cyan/15 bg-cyan/[0.04] px-2.5 py-2">
              <div className="hud-label mb-1 text-cyan/70">Next task</div>
              <p className="text-[11.5px] leading-relaxed text-ink/90">{nextTask || 'No scheduled task'}</p>
            </div>

            {links.length ? (
              <div className="mt-3">
                <SectionLabel className="mb-1.5">Linked resources</SectionLabel>
                <div className="flex flex-wrap gap-1.5">
                  {links.map((link, i) => (
                    <LinkButton key={`${link.label}-${i}`} label={link.label} onClick={link.onClick} />
                  ))}
                </div>
              </div>
            ) : null}

            <div className="mt-3">
              <SectionLabel className="mb-1.5">Recent activity</SectionLabel>
              {relatedEvents.length === 0 ? (
                <p className="rounded-md border border-dashed border-white/10 px-2.5 py-2 text-[10.5px] text-muted/70">
                  No events recorded for this object in the current session.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {relatedEvents.map((event) => (
                    <li key={event.id} className="flex gap-2">
                      <span
                        className={cn(
                          'mt-1 h-1.5 w-1.5 shrink-0 rounded-full',
                          event.severity === 'critical'
                            ? 'bg-critical'
                            : event.severity === 'warning'
                              ? 'bg-amber'
                              : event.severity === 'success'
                                ? 'bg-positive'
                                : 'bg-muted/60',
                        )}
                      />
                      <div className="min-w-0">
                        <p className="truncate text-[11px] text-ink/90">{event.title}</p>
                        <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/70">
                          {formatSimClock(event.t)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <Divider className="my-3" />
            <p className="text-[9.5px] leading-relaxed text-muted/60">
              Simulated object data. Positions and states are generated by the local scenario engine — no live port
              feed is connected.
            </p>
          </div>
        </div>
      </motion.aside>
    </AnimatePresence>
  )
}

