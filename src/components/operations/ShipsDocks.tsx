import { useState } from 'react'
import { Anchor, ArrowLeftRight, CircleSlash, Ship as ShipIcon, Waves } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import {
  Badge,
  Button,
  EmptyState,
  KeyValue,
  Meter,
  Panel,
  PanelHeader,
  StatusDot,
} from '@/components/ui/Primitives'
import { CountTile, MiniLabel, StageTrack } from './Shared'
import { formatMinutes, formatNumber, formatSimClock } from '@/utils/format'
import { berthTone, shipTone } from '@/simulation/model'
import {
  arrivalQueue,
  berthOptions,
  berthWindows,
  canEndCargo,
  canReassignBerth,
  shipDepartureAt,
  vesselJourney,
} from '@/simulation/workflows'
import type { Berth, Ship } from '@/types'
import { cn } from '@/utils/math'

const PRIORITY_TONE = { Critical: 'critical', High: 'warning', Standard: 'inactive' } as const

function BerthCard({
  berth,
  ships,
  simTime,
  onPick,
}: {
  berth: Berth
  ships: Ship[]
  simTime: number
  onPick: (id: string) => void
}) {
  const windows = berthWindows(ships, berth.id, simTime)
  const current = windows.find((w) => w.state === 'current')
  // A hull whose cargo window has closed but which has not yet been cast off.
  const clearing = windows.find((w) => w.state === 'past' && simTime < w.clearsAt)
  const upcoming = windows.filter((w) => w.state === 'upcoming').slice(0, 2)
  const tone = berthTone(berth.status)

  return (
    <div className="rounded-lg border border-white/[0.07] bg-white/[0.025] p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <StatusDot tone={tone} pulse={berth.status === 'Occupied'} />
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted">{berth.code}</span>
          </div>
          <p className="mt-0.5 truncate text-[11.5px] font-medium text-ink">{berth.name}</p>
        </div>
        <Badge tone={tone}>{berth.status}</Badge>
      </div>

      <div className="mt-2 min-h-[34px]">
        {current ? (
          <button
            onClick={() => onPick(current.ship.id)}
            className="w-full rounded-md border border-cyan/20 bg-cyan/[0.06] px-2 py-1 text-left transition-colors hover:border-cyan/40"
          >
            <p className="truncate text-[10.5px] text-ink">{current.ship.name}</p>
            <p className="font-mono text-[9px] text-muted/75">
              {formatSimClock(current.from)} → {formatSimClock(current.to)}
            </p>
            <p className="font-mono text-[8.5px] text-muted/55">clears {formatSimClock(current.clearsAt)}</p>
          </button>
        ) : clearing ? (
          <button
            onClick={() => onPick(clearing.ship.id)}
            className="w-full rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 text-left transition-colors hover:border-white/25"
          >
            <p className="truncate text-[10.5px] text-ink/90">{clearing.ship.name}</p>
            <p className="font-mono text-[8.5px] text-muted/60">
              cargo closed · cast off {formatSimClock(clearing.clearsAt)}
            </p>
          </button>
        ) : (
          <p className="rounded-md border border-dashed border-white/10 px-2 py-1.5 text-[10px] text-muted/70">
            No vessel alongside · open for allocation
          </p>
        )}
      </div>

      <div className="mt-2 space-y-0.5 border-t border-white/[0.05] pt-1.5">
        <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/55">Next windows</p>
        {upcoming.length === 0 ? (
          <p className="text-[10px] text-muted/60">No further bookings in the plan</p>
        ) : (
          upcoming.map((window) => (
            <button
              key={window.ship.id}
              onClick={() => onPick(window.ship.id)}
              className="flex w-full items-baseline justify-between gap-2 rounded px-0.5 text-left hover:bg-white/[0.04]"
            >
              <span className="truncate text-[10px] text-ink/85">{window.ship.name}</span>
              <span className="shrink-0 font-mono text-[9px] text-muted/75">{formatSimClock(window.from)}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}

export function ShipsDocks() {
  const simTime = usePortStore((s) => s.simTime)
  const ships = usePortStore((s) => s.ships)
  const berths = usePortStore((s) => s.berths)
  const reassignBerth = usePortStore((s) => s.reassignBerth)
  const holdShip = usePortStore((s) => s.holdShip)
  const releaseShip = usePortStore((s) => s.releaseShip)
  const endCargo = usePortStore((s) => s.endCargo)
  const castOff = usePortStore((s) => s.castOff)

  const appMode = useBackendStore((s) => s.appMode)
  const isConnected = appMode === 'connected'
  const assignShipBerthBackend = useBackendStore((s) => s.assignShipBerth)
  const holdShipBackend = useBackendStore((s) => s.holdShip)
  const releaseShipBackend = useBackendStore((s) => s.releaseShip)

  const [pickedId, setPickedId] = useState<string | null>(null)
  const [opError, setOpError] = useState<string | null>(null)
  const [opBusy, setOpBusy] = useState(false)

  const runShipOp = async (fn: () => Promise<void> | void) => {
    setOpError(null)
    setOpBusy(true)
    try {
      await fn()
    } catch (err) {
      setOpError(err instanceof Error ? err.message : 'Vessel operation failed')
    } finally {
      setOpBusy(false)
    }
  }

  const queue = arrivalQueue(ships, berths, simTime)
  const alongside = ships.filter(
    (ship) =>
      ['Arrived', 'Berthed', 'Loading'].includes(ship.status) ||
      (ship.status === 'Completed' && simTime < shipDepartureAt(ship)),
  )
  const anchored = queue.filter((entry) => entry.anchored).length
  const freeBerths = berths.filter((berth) => berth.status === 'Available').length

  const selected = ships.find((ship) => ship.id === pickedId) ?? queue[0]?.ship ?? alongside[0] ?? null
  const journey = selected ? vesselJourney(selected, simTime) : null
  const options = selected && canReassignBerth(selected) ? berthOptions(selected, berths, ships, simTime) : []
  const currentBerth = selected ? berths.find((berth) => berth.id === selected.berthId) ?? null : null

  return (
    <div className="space-y-3">
      {opError ? (
        <div className="rounded-lg border border-critical/30 bg-critical/[0.08] px-3 py-2 text-[11px] text-critical">
          {opError}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <CountTile label="Alongside" value={alongside.length} unit="vessels" tone="active" />
        <CountTile label="Holding at anchorage" value={anchored} unit="vessels" tone={anchored ? 'warning' : 'positive'} />
        <CountTile label="In arrival queue" value={queue.length} unit="vessels" />
        <CountTile label="Berths free" value={freeBerths} unit={`of ${berths.length}`} tone={freeBerths ? 'positive' : 'warning'} />
      </div>

      <div>
        <MiniLabel>Berth plan · four berths, live occupancy windows</MiniLabel>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {berths.map((berth) => (
            <BerthCard key={berth.id} berth={berth} ships={ships} simTime={simTime} onPick={setPickedId} />
          ))}
        </div>
      </div>

      <div className="grid gap-3 xl:grid-cols-12">
        <Panel className="flex min-h-[300px] flex-col overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Arrival queue"
            eyebrow="Awaiting a berth window · anchorage first"
            icon={Waves}
            right={<Badge tone={queue.length ? 'warning' : 'positive'}>{queue.length} queued</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin">
            {queue.length === 0 ? (
              <EmptyState
                icon={Anchor}
                title="No vessels waiting"
                description="Every vessel in the scenario is either alongside or has completed its call."
              />
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-white/[0.06]">
                    <th className="hud-label px-3 py-1.5 font-semibold">Vessel</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Berth</th>
                    <th className="hud-label px-2 py-1.5 font-semibold">Status</th>
                    <th className="hud-label px-3 py-1.5 text-right font-semibold">Berth window</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.map((entry) => {
                    const tone = shipTone(entry.ship)
                    const active = selected?.id === entry.ship.id
                    return (
                      <tr
                        key={entry.ship.id}
                        onClick={() => setPickedId(entry.ship.id)}
                        className={cn(
                          'cursor-pointer border-b border-white/[0.035] transition-colors last:border-0',
                          active ? 'bg-cyan/[0.055]' : 'hover:bg-white/[0.04]',
                        )}
                      >
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={tone} pulse={entry.anchored} />
                            <div className="min-w-0">
                              <p className="truncate text-[11.5px] text-ink">{entry.ship.name}</p>
                              <p className="font-mono text-[9px] uppercase tracking-[0.1em] text-muted/60">
                                {entry.ship.loa} m · {formatNumber(entry.ship.cargoTEU)} TEU
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-2">
                          <span className="font-mono text-[10.5px] text-muted">{entry.ship.berthId ?? '—'}</span>
                          {entry.berth ? (
                            <span className="block font-mono text-[8.5px] text-muted/50">{entry.berth.code}</span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <Badge tone={tone}>{entry.ship.status}</Badge>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <span className="font-mono text-[10.5px] text-ink/85">{formatSimClock(entry.ship.berthedAt)}</span>
                          <span className="block font-mono text-[9px] text-muted/60">
                            {entry.untilBerth > 0 ? `in ${formatMinutes(entry.untilBerth)}` : 'open'}
                          </span>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </Panel>

        <Panel className="flex min-h-[300px] flex-col overflow-hidden xl:col-span-5 xl:row-span-2">
          <PanelHeader
            title="Vessel plan & dock control"
            eyebrow={selected ? `${selected.imo} · voyage ${selected.voyage}` : 'Select a vessel'}
            icon={ShipIcon}
            right={selected ? <Badge tone={shipTone(selected)}>{selected.status}</Badge> : null}
          />
          {!selected || !journey ? (
            <EmptyState icon={ShipIcon} title="No vessel selected" description="Pick a vessel from the queue or a berth card." />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 pt-2 scroll-thin">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="truncate text-[14px] font-semibold text-ink">{selected.name}</h4>
                  <p className="mt-0.5 text-[10px] text-muted">
                    {selected.flag} flag · {selected.loa} m LOA · max draft {selected.loaMaxDraftM} m
                  </p>
                </div>
                <Badge tone={PRIORITY_TONE[selected.priority]}>{selected.priority}</Badge>
              </div>

              <div className="mt-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5">
                <MiniLabel>Schedule</MiniLabel>
                <StageTrack stages={journey.stages} />
              </div>

              <div className="mt-2.5 divide-y divide-white/[0.045]">
                <KeyValue label="Allocated berth" value={currentBerth ? `${currentBerth.code} · ${selected.berthId}` : selected.berthId ?? 'Unallocated'} />
                <KeyValue label="Berth window" value={`${formatSimClock(selected.berthedAt)} → ${formatSimClock(selected.completionAt)}`} />
                <KeyValue label="Cast off" value={formatSimClock(journey.departureAt)} />
                <KeyValue label="Cargo" value={`${formatNumber(selected.cargoTEU)} TEU`} />
                <KeyValue
                  label="Delay"
                  value={selected.delayMin ? `${selected.delayMin} min` : 'On schedule'}
                  tone={selected.delayMin ? 'warning' : 'positive'}
                />
                <KeyValue
                  label="Usable quay"
                  value={currentBerth ? `${Math.round(currentBerth.lengthM * 0.92)} m · ${currentBerth.maxDraftM} m draft` : '—'}
                />
              </div>

              <div className="mt-3 rounded-lg border border-cyan/15 bg-cyan/[0.04] px-2.5 py-2">
                <div className="hud-label mb-1 text-cyan/70">Next task</div>
                <p className="text-[11px] leading-relaxed text-ink/90">
                  {selected.status === 'Scheduled'
                    ? `Awaiting channel slot · approach begins ${formatSimClock(selected.approachStart)}`
                    : selected.status === 'Approaching'
                      ? journey.anchored
                        ? 'Holding at anchorage until released'
                        : `Manoeuvring to ${selected.berthId} · mooring in ${formatMinutes(Math.max(0, selected.berthedAt - simTime))}`
                      : selected.status === 'Arrived'
                        ? 'Making fast · gangway and mooring checks'
                        : selected.status === 'Berthed'
                          ? 'Waiting for gantry engagement'
                          : selected.status === 'Loading'
                            ? `Cargo operations · ${Math.max(0, Math.round(((simTime - selected.loadingStart) / Math.max(1, selected.completionAt - selected.loadingStart)) * 100))}% of window elapsed`
                            : simTime < journey.departureAt
                              ? `Cargo closed · cast off in ${formatMinutes(journey.departureAt - simTime)}`
                              : 'Cleared the quay'}
                </p>
              </div>

              <div className="mt-3">
                <MiniLabel>Manual dock actions</MiniLabel>
                <div className="flex flex-wrap gap-1.5">
                  {selected.status === 'Approaching' ? (
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={opBusy}
                      onClick={() =>
                        void runShipOp(() =>
                          isConnected ? holdShipBackend(selected.id, 45) : holdShip(selected.id, 45),
                        )
                      }
                    >
                      Hold 45 min
                    </Button>
                  ) : null}
                  {selected.status === 'Delayed' ? (
                    <Button
                      size="xs"
                      variant="outline"
                      icon={CircleSlash}
                      disabled={opBusy}
                      onClick={() =>
                        void runShipOp(() =>
                          isConnected ? releaseShipBackend(selected.id) : releaseShip(selected.id),
                        )
                      }
                    >
                      Release hold
                    </Button>
                  ) : null}
                  {!isConnected && canEndCargo(selected) ? (
                    <Button size="xs" variant="secondary" onClick={() => endCargo(selected.id)}>
                      {selected.status === 'Loading' ? 'Close out & cast off' : 'Abort call & cast off'}
                    </Button>
                  ) : null}
                  {!isConnected && selected.status === 'Completed' && simTime < journey.departureAt ? (
                    <Button size="xs" variant="outline" onClick={() => castOff(selected.id)}>
                      Cast off now
                    </Button>
                  ) : null}
                  {!canReassignBerth(selected) && selected.status !== 'Completed' ? (
                    <p className="text-[10px] leading-relaxed text-muted/65">
                      Vessel is already in dock operations — the berth can only be changed while it is still on approach.
                    </p>
                  ) : null}
                </div>

                {options.length > 0 ? (
                  <div className="mt-2.5 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <ArrowLeftRight className="h-3 w-3 text-muted/70" strokeWidth={2} />
                      <span className="hud-label">Alternative berths</span>
                    </div>
                    {options.map((option) => (
                      <div
                        key={option.berth.id}
                        className={cn(
                          'rounded-md border px-2 py-1.5',
                          option.eligible ? 'border-positive/20 bg-positive/[0.05]' : 'border-white/[0.07] bg-white/[0.02]',
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] text-ink">
                            {option.berth.code} · {option.berth.id}
                          </span>
                          <Button
                            size="xs"
                            variant={option.eligible ? 'outline' : 'secondary'}
                            disabled={!option.eligible || opBusy}
                            onClick={() =>
                              void runShipOp(() =>
                                isConnected
                                  ? assignShipBerthBackend(selected.id, option.berth.id)
                                  : reassignBerth(selected.id, option.berth.id),
                              )
                            }
                          >
                            Move
                          </Button>
                        </div>
                        <p className={cn('mt-0.5 text-[9.5px] leading-snug', option.eligible ? 'text-positive/80' : 'text-muted/70')}>
                          {option.eligible
                            ? 'Length, draft and window checks pass'
                            : option.reasons.join(' · ')}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : null}

                <p className="mt-2.5 text-[9px] leading-relaxed text-muted/55">
                  {isConnected
                    ? 'Connected manual dock override. Validated by the FastAPI backend against berth geometry and occupancy.'
                    : 'Manual operator override. Re-berthing is validated against quay length, draft and the existing window plan — use the Allocation tab for weighted scoring.'}
                </p>
              </div>
            </div>
          )}
        </Panel>

        <Panel className="flex min-h-[220px] flex-col overflow-hidden xl:col-span-7">
          <PanelHeader
            title="Alongside the quay"
            eyebrow="Dock operations in progress"
            icon={Anchor}
            right={<Badge tone={alongside.length ? 'active' : 'inactive'}>{alongside.length}</Badge>}
          />
          <div className="min-h-0 flex-1 overflow-y-auto p-2 scroll-thin">
            {alongside.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px] text-muted">No vessel is currently alongside.</p>
            ) : (
              <ul className="space-y-1">
                {alongside.map((ship) => {
                  const progress =
                    ship.status === 'Loading'
                      ? Math.min(100, Math.max(0, ((simTime - ship.loadingStart) / Math.max(1, ship.completionAt - ship.loadingStart)) * 100))
                      : ship.status === 'Completed'
                        ? 100
                        : 0
                  return (
                    <li key={ship.id} className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-2">
                      <div className="flex items-start justify-between gap-2">
                        <button onClick={() => setPickedId(ship.id)} className="min-w-0 text-left">
                          <div className="flex items-center gap-2">
                            <StatusDot tone={shipTone(ship)} pulse={ship.status === 'Loading'} />
                            <span className="truncate text-[11.5px] text-ink">{ship.name}</span>
                          </div>
                          <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.1em] text-muted/60">
                            {ship.berthId} · {ship.status} · cast off {formatSimClock(shipDepartureAt(ship))}
                          </p>
                        </button>
                        <div className="flex shrink-0 gap-1">
                          {!isConnected && canEndCargo(ship) ? (
                            <Button size="xs" variant="secondary" onClick={() => endCargo(ship.id)}>
                              Close & cast off
                            </Button>
                          ) : !isConnected ? (
                            <Button size="xs" variant="outline" onClick={() => castOff(ship.id)}>
                              Cast off
                            </Button>
                          ) : (
                            <span className="font-mono text-[9px] uppercase text-cyan/75">Backend managed</span>
                          )}
                        </div>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <Meter value={progress} tone={ship.delayed ? 'warning' : 'active'} height={3} className="flex-1" />
                        <span className="font-mono text-[9px] text-muted/70">{Math.round(progress)}%</span>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </Panel>
      </div>
    </div>
  )
}
