import { useState } from 'react'
import { Construction, RotateCcw, Truck, UserRound, Wrench } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { Badge, Button, KeyValue, Meter, Panel, PanelHeader, StatusDot } from '@/components/ui/Primitives'
import { CountTile, MiniLabel } from './Shared'
import { formatNumber } from '@/utils/format'
import { craneTone, truckTone } from '@/simulation/model'
import { driverRoster, gantryRoster, truckRoster } from '@/simulation/workflows'
import type { DriverStatus } from '@/types'
import { cn } from '@/utils/math'

const DRIVER_TONE: Record<DriverStatus, 'positive' | 'warning' | 'inactive' | 'critical'> = {
  'On Duty': 'positive',
  Break: 'warning',
  Rest: 'inactive',
  Absent: 'critical',
}

export function Resources() {
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const drivers = usePortStore((s) => s.drivers)
  const ships = usePortStore((s) => s.ships)
  const setCraneMaintenance = usePortStore((s) => s.setCraneMaintenance)
  const setTruckMaintenance = usePortStore((s) => s.setTruckMaintenance)
  const assignDriver = usePortStore((s) => s.assignDriver)

  const appMode = useBackendStore((s) => s.appMode)
  const isConnected = appMode === 'connected'
  const driversRoster = useBackendStore((s) => s.driversRoster)
  const setCraneMaintBackend = useBackendStore((s) => s.setCraneMaintenance)
  const setTruckMaintBackend = useBackendStore((s) => s.setTruckMaintenance)
  const assignDriverBackend = useBackendStore((s) => s.assignDriverToTruck)
  const releaseDriverBackend = useBackendStore((s) => s.releaseTruckDriver)
  const acceptDriverJob = useBackendStore((s) => s.acceptDriverJob)
  const arriveDriverJob = useBackendStore((s) => s.arriveDriverJob)

  const [opError, setOpError] = useState<string | null>(null)
  const [opBusy, setOpBusy] = useState(false)

  const runOp = async (fn: () => Promise<void> | void) => {
    setOpError(null)
    setOpBusy(true)
    try {
      await fn()
    } catch (err) {
      setOpError(err instanceof Error ? err.message : 'Resource operation failed')
    } finally {
      setOpBusy(false)
    }
  }

  const gantries = gantryRoster(cranes, ships)
  const tractors = truckRoster(trucks, drivers)
  const roster = driverRoster(drivers, trucks)

  const working = cranes.filter((c) => c.status === 'Working').length
  const availableCranes = cranes.filter((c) => c.status === 'Idle').length
  const inPool = trucks.filter((truck) => !truck.maintenance).length
  const onDuty = drivers.filter((driver) => driver.status === 'On Duty').length

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountTile label="Gantries in a cycle" value={working} unit={`of ${cranes.length}`} tone="active" />
        <CountTile label="Gantries idle" value={availableCranes} unit="ready" tone="positive" />
        <CountTile label="Tractors in pool" value={inPool} unit={`of ${trucks.length}`} tone={inPool >= 10 ? 'positive' : 'warning'} />
        <CountTile label="Drivers on duty" value={onDuty} unit={`of ${drivers.length}`} tone={onDuty >= 9 ? 'positive' : 'warning'} />
      </div>

      <Panel className="flex flex-col overflow-hidden">
        <PanelHeader
          title="Gantry roster"
          eyebrow="Ship-to-shore cranes · duty state and workshop control"
          icon={Construction}
          right={
            <div className="flex gap-1.5">
              <Badge tone="critical">{cranes.filter((c) => c.status === 'Failed').length} failed</Badge>
              <Badge tone="warning">{cranes.filter((c) => c.maintenance).length} in service</Badge>
            </div>
          }
        />
        <div className="overflow-x-auto scroll-thin">
          <table className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr className="border-y border-white/[0.06]">
                <th className="hud-label px-3 py-1.5 font-semibold">Unit</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Berth</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Duty state</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Assigned vessel</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Current duty</th>
                <th className="hud-label px-2 py-1.5 font-semibold">Health</th>
                <th className="hud-label px-3 py-1.5 text-right font-semibold">Roster action</th>
              </tr>
            </thead>
            <tbody>
              {gantries.map((entry) => {
                const crane = entry.crane
                const tone = craneTone(crane)
                return (
                  <tr key={crane.id} className="border-b border-white/[0.035] last:border-0 hover:bg-white/[0.03]">
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <StatusDot tone={tone} pulse={crane.status === 'Working'} />
                        <div>
                          <p className="font-mono text-[11px] text-ink">{crane.id}</p>
                          <p className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-muted/55">
                            {formatNumber(crane.movesToday)} moves today
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 font-mono text-[10.5px] text-muted">{crane.berthId}</td>
                    <td className="px-2 py-2">
                      <Badge tone={tone}>{crane.status}</Badge>
                    </td>
                    <td className="px-2 py-2 text-[10.5px] text-ink/85">
                      {entry.ship ? entry.ship.name : <span className="text-muted/60">—</span>}
                    </td>
                    <td className="max-w-[220px] px-2 py-2 text-[10px] leading-snug text-muted/80">{entry.duty}</td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2">
                        <Meter
                          value={crane.health}
                          tone={crane.health < 50 ? 'critical' : crane.health < 80 ? 'warning' : 'positive'}
                          height={4}
                          className="w-16"
                        />
                        <span className="font-mono text-[9.5px] text-muted">{crane.health}%</span>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {entry.action === 'locked' ? (
                        <span className="text-[9.5px] text-critical/80">Engineering hold</span>
                      ) : entry.action === 'return' ? (
                        <Button
                          size="xs"
                          variant="outline"
                          icon={RotateCcw}
                          disabled={opBusy}
                          onClick={() =>
                            void runOp(() =>
                              isConnected ? setCraneMaintBackend(crane.id, false) : setCraneMaintenance(crane.id, false),
                            )
                          }
                        >
                          Return to service
                        </Button>
                      ) : (
                        <Button
                          size="xs"
                          variant="secondary"
                          icon={Wrench}
                          disabled={opBusy}
                          onClick={() =>
                            void runOp(() =>
                              isConnected ? setCraneMaintBackend(crane.id, true) : setCraneMaintenance(crane.id, true),
                            )
                          }
                        >
                          Send to service
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {opError ? (
          <div className="border-t border-critical/30 bg-critical/[0.08] px-3 py-2 text-[11px] text-critical">
            {opError}
          </div>
        ) : null}
        <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
          {isConnected
            ? 'Connected crane & workshop controls persist to the FastAPI SimPy engine. Failed units require recovery or engineering intervention.'
            : 'Moving a gantry into maintenance removes it from observed utilisation and from the working pool immediately; use Disruption Recovery in the Intelligence workspace to repair C-08.'}
        </p>
      </Panel>

      <div className="grid gap-3 xl:grid-cols-12">
        <Panel className="flex flex-col overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Tractor roster"
            eyebrow="Driver pairing and workshop control"
            icon={Truck}
            right={<Badge tone="inactive">{inPool} in pool</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-y border-white/[0.06]">
                  <th className="hud-label px-3 py-1.5 font-semibold">Unit</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Driver</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">State</th>
                  <th className="hud-label px-2 py-1.5 font-semibold">Fuel</th>
                  <th className="hud-label px-3 py-1.5 text-right font-semibold">Roster</th>
                </tr>
              </thead>
              <tbody>
                {tractors.map((entry) => {
                  const truck = entry.truck
                  const tone = truckTone(truck)
                  return (
                    <tr key={truck.id} className="border-b border-white/[0.035] last:border-0 hover:bg-white/[0.03]">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <StatusDot tone={tone} />
                          <div>
                            <p className="font-mono text-[11px] text-ink">{truck.id}</p>
                            <p className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-muted/55">
                              {truck.plate}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={truck.driverId ?? ''}
                          disabled={truck.maintenance || opBusy}
                          onChange={(event) => {
                            const nextDriver = event.target.value || null
                            void runOp(() => {
                              if (!isConnected) return assignDriver(truck.id, nextDriver)
                              if (!nextDriver) return releaseDriverBackend(truck.id)
                              return assignDriverBackend(nextDriver, truck.id)
                            })
                          }}
                          className={cn(
                            'h-7 w-full max-w-[150px] rounded-md border border-white/10 bg-[#0a1925] px-1.5 text-[10.5px] outline-none transition-colors focus:border-cyan/40',
                            truck.maintenance ? 'cursor-not-allowed text-muted/40' : 'text-ink',
                          )}
                          aria-label={`Driver for ${truck.id}`}
                        >
                          <option value="">Unassigned</option>
                          {drivers.map((driver) => (
                            <option
                              key={driver.id}
                              value={driver.id}
                              disabled={driver.status !== 'On Duty'}
                            >
                              {driver.name} · {driver.status}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <Badge tone={tone}>{truck.status}</Badge>
                        <p className="mt-0.5 max-w-[150px] truncate text-[9px] text-muted/65">{entry.duty}</p>
                      </td>
                      <td className="px-2 py-2">
                        <div className="flex items-center gap-2">
                          <Meter
                            value={truck.fuel}
                            tone={truck.fuel < 20 ? 'critical' : truck.fuel < 40 ? 'warning' : 'positive'}
                            height={4}
                            className="w-12"
                          />
                          <span className="font-mono text-[9.5px] text-muted">{truck.fuel}%</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          size="xs"
                          variant={truck.maintenance ? 'outline' : 'secondary'}
                          icon={truck.maintenance ? RotateCcw : Wrench}
                          disabled={opBusy}
                          onClick={() =>
                            void runOp(() =>
                              isConnected
                                ? setTruckMaintBackend(truck.id, !truck.maintenance)
                                : setTruckMaintenance(truck.id, !truck.maintenance),
                            )
                          }
                        >
                          {truck.maintenance ? 'Return' : 'Workshop'}
                        </Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
            Only drivers in <span className="text-ink/80">On Duty</span> state can take a seat. Withdrawing a tractor
            releases its driver back to the roster and removes the unit from fleet availability.
          </p>
        </Panel>

        <Panel className="flex flex-col overflow-hidden xl:col-span-5">
          <PanelHeader title="Driver roster" eyebrow="Duty state, shift and current seat" icon={UserRound} />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
            <ul className="space-y-1">
              {roster.map((entry) => {
                const driver = entry.driver
                const bInfo = isConnected
                  ? driversRoster?.drivers.find((item) => item.driver.id === driver.id)
                  : undefined
                return (
                  <li key={driver.id} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[11.5px] text-ink">{driver.name}</span>
                          <span className="font-mono text-[8.5px] uppercase tracking-[0.1em] text-muted/55">
                            {driver.id}
                          </span>
                          {bInfo ? (
                            <span className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[8px] uppercase text-cyan/85">
                              {bInfo.workflowState}
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate text-[9.5px] text-muted/70">
                          {driver.shift} · {driver.hoursInShift} h in shift
                        </p>
                      </div>
                      <Badge tone={DRIVER_TONE[driver.status]}>{driver.status}</Badge>
                    </div>
                    <div className="mt-1 flex items-baseline justify-between gap-2">
                      <span className="truncate text-[9.5px] text-muted/70">{driver.task}</span>
                      <span className="shrink-0 font-mono text-[9.5px] text-ink/80">
                        {entry.truck ? entry.truck.id : '—'}
                      </span>
                    </div>
                    {isConnected && entry.truck && driver.status === 'On Duty' ? (
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={opBusy || bInfo?.workflowState === 'accepted' || bInfo?.workflowState === 'arrived'}
                          onClick={() => void runOp(() => acceptDriverJob(driver.id))}
                        >
                          Accept job
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={opBusy || bInfo?.workflowState === 'arrived'}
                          onClick={() => void runOp(() => arriveDriverJob(driver.id))}
                        >
                          Arrive
                        </Button>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </div>
          <div className="border-t border-white/[0.05] px-3 py-2">
            <MiniLabel className="mb-1">Coverage</MiniLabel>
            <div className="divide-y divide-white/[0.045]">
              <KeyValue label="On duty" value={`${onDuty} of ${drivers.length}`} tone="positive" />
              <KeyValue label="On break" value={String(drivers.filter((d) => d.status === 'Break').length)} tone="warning" />
              <KeyValue label="Absent" value={String(drivers.filter((d) => d.status === 'Absent').length)} tone="critical" />
              <KeyValue label="Seats filled" value={`${trucks.filter((t) => t.driverId).length} of ${trucks.length}`} />
            </div>
          </div>
        </Panel>
      </div>
    </div>
  )
}
