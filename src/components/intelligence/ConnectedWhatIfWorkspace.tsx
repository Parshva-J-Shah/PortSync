import { useEffect, useState } from 'react'
import { BarChart3, FlaskConical, Play, ShieldCheck, Trophy } from 'lucide-react'
import { Line, LineChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, Legend } from 'recharts'
import type { BackendDisruptionType } from '@/api/contracts'
import { useBackendStore } from '@/store/useBackendStore'
import { usePortStore } from '@/store/usePortStore'
import { Badge, Button, KeyValue, Panel, PanelHeader } from '@/components/ui/Primitives'
import { CountTile, MiniLabel } from '@/components/operations/Shared'
import { CHART_COLORS } from '@/components/charts/ChartKit'

const WHATIF_TYPES: Array<{ id: BackendDisruptionType; label: string }> = [
  { id: 'crane_failure', label: 'Crane failure' },
  { id: 'tractor_breakdown', label: 'Tractor breakdown' },
  { id: 'berth_unavailable', label: 'Berth unavailable' },
  { id: 'vessel_arrival_delay', label: 'Vessel arrival delay' },
  { id: 'warehouse_congestion', label: 'Warehouse congestion' },
  { id: 'rail_departure_delay', label: 'Rail departure delay' },
]

export function ConnectedWhatIfWorkspace() {
  const cranes = usePortStore((s) => s.cranes)
  const trucks = usePortStore((s) => s.trucks)
  const berths = usePortStore((s) => s.berths)
  const ships = usePortStore((s) => s.ships)
  const warehouses = usePortStore((s) => s.warehouses)
  const train = usePortStore((s) => s.train)

  const whatIfResult = useBackendStore((s) => s.whatIfResult)
  const raceResult = useBackendStore((s) => s.raceResult)
  const multiSeedResult = useBackendStore((s) => s.multiSeedResult)
  const runWhatIf = useBackendStore((s) => s.runWhatIf)
  const runRaceCompare = useBackendStore((s) => s.runRaceCompare)
  const runMultiSeedRace = useBackendStore((s) => s.runMultiSeedRace)

  const [disruptionType, setDisruptionType] = useState<BackendDisruptionType>('crane_failure')
  const [targetId, setTargetId] = useState('C-01')
  const [delayMinutes, setDelayMinutes] = useState(30)
  const [horizonMinutes, setHorizonMinutes] = useState(90)
  const [applyRecovery, setApplyRecovery] = useState(true)
  const [seedCount, setSeedCount] = useState(20)
  const [busy, setBusy] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const targetOptions = (() => {
    switch (disruptionType) {
      case 'crane_failure':
        return cranes.map((c) => c.id)
      case 'tractor_breakdown':
        return trucks.map((t) => t.id)
      case 'berth_unavailable':
        return berths.map((b) => b.id)
      case 'vessel_arrival_delay':
        return ships.map((s) => s.id)
      case 'warehouse_congestion':
        return warehouses.map((w) => w.id)
      default:
        return [train.id]
    }
  })()

  useEffect(() => {
    if (targetOptions.length > 0 && !targetOptions.includes(targetId)) {
      setTargetId(targetOptions[0])
    }
  }, [disruptionType, targetOptions, targetId])

  const execute = async (tag: string, fn: () => Promise<unknown>) => {
    setErrorMsg(null)
    setBusy(tag)
    try {
      await fn()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Simulation lab call failed')
    } finally {
      setBusy(null)
    }
  }

  // Merge keyframes from Race tracks for Recharts chart
  const chartData = (() => {
    if (!raceResult) return []
    const tracks = Object.values(raceResult.tracks)
    if (tracks.length === 0) return []
    const len = Math.max(...tracks.map((t) => t.keyframes.length))
    const rows: Array<Record<string, number | string>> = []
    for (let i = 0; i < len; i += 1) {
      const first = tracks.find((t) => t.keyframes[i])?.keyframes[i]
      const row: Record<string, number | string> = {
        clock: first?.clock ?? String(i),
      }
      for (const tr of tracks) {
        const kf = tr.keyframes[i]
        if (kf) {
          row[`${tr.track}_teu`] = kf.throughputTEU
          row[`${tr.track}_wait`] = kf.avgContainerWaitMin
        }
      }
      rows.push(row)
    }
    return rows
  })()

  return (
    <div className="space-y-3">
      {/* Control Banner */}
      <Panel className="p-3">
        <div className="flex flex-wrap items-end gap-2.5">
          <label className="flex min-w-[165px] flex-col gap-1">
            <span className="hud-label">Scenario</span>
            <select
              value={disruptionType}
              onChange={(e) => setDisruptionType(e.target.value as BackendDisruptionType)}
              className="h-8 rounded-md border border-white/10 bg-[#0a1925] px-2 text-[11px] text-ink outline-none"
            >
              {WHATIF_TYPES.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-[130px] flex-col gap-1">
            <span className="hud-label">Target</span>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="h-8 rounded-md border border-white/10 bg-[#0a1925] px-2 font-mono text-[11px] text-ink outline-none"
            >
              {targetOptions.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>

          <label className="flex w-[95px] flex-col gap-1">
            <span className="hud-label">Delay (m)</span>
            <input
              type="number"
              min={5}
              max={180}
              value={delayMinutes}
              onChange={(e) => setDelayMinutes(Number(e.target.value) || 30)}
              className="h-8 rounded-md border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-ink"
            />
          </label>

          <label className="flex w-[105px] flex-col gap-1">
            <span className="hud-label">Horizon (m)</span>
            <input
              type="number"
              min={30}
              max={240}
              step={15}
              value={horizonMinutes}
              onChange={(e) => setHorizonMinutes(Number(e.target.value) || 90)}
              className="h-8 rounded-md border border-white/10 bg-white/[0.04] px-2 font-mono text-[11px] text-ink"
            />
          </label>

          <label className="flex items-center gap-1.5 pb-1.5 text-[10.5px] text-ink/90">
            <input
              type="checkbox"
              checked={applyRecovery}
              onChange={(e) => setApplyRecovery(e.target.checked)}
              className="accent-cyan"
            />
            Apply recovery
          </label>

          <Button
            size="sm"
            variant="primary"
            icon={FlaskConical}
            disabled={busy !== null}
            onClick={() =>
              void execute('whatif', () =>
                runWhatIf({
                  disruption: { disruptionType, targetId, delayMinutes },
                  horizonMinutes,
                  applyRecovery,
                }),
              )
            }
          >
            {busy === 'whatif' ? 'Running…' : 'Run isolated What-If'}
          </Button>

          <Button
            size="sm"
            variant="outline"
            icon={Trophy}
            disabled={busy !== null}
            onClick={() =>
              void execute('race', () =>
                runRaceCompare({
                  horizonMinutes,
                  stepMinutes: 15,
                  useCurrentState: true,
                  injectDisruption: { disruptionType, targetId, delayMinutes },
                }),
              )
            }
          >
            {busy === 'race' ? 'Racing…' : 'Run 4-Track Race'}
          </Button>
        </div>
        {errorMsg ? (
          <div className="mt-2 rounded-lg border border-critical/30 bg-critical/[0.08] px-3 py-2 text-[11px] text-critical">
            {errorMsg}
          </div>
        ) : null}
      </Panel>

      {/* Isolated What-If Results */}
      <Panel className="p-3">
        <PanelHeader
          title="Isolated What-If comparison"
          eyebrow="Cloned SimPy engine · Live state never modified · Modelled estimate"
          icon={ShieldCheck}
          right={
            whatIfResult ? (
              <div className="flex items-center gap-1.5">
                <Badge tone="positive">isolated: {String(whatIfResult.isolated)}</Badge>
                <Badge tone="active">liveStateMutated: {String(whatIfResult.liveStateMutated)}</Badge>
              </div>
            ) : null
          }
        />
        {!whatIfResult ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">
            Click &ldquo;Run isolated What-If&rdquo; to simulate baseline vs disrupted vs recovered trajectories over a {horizonMinutes}-minute horizon.
          </p>
        ) : (
          <div className="mt-2 grid gap-3 md:grid-cols-3">
            {[
              { title: 'Baseline (no fault)', m: whatIfResult.baselineMetrics, tone: 'inactive' as const },
              { title: 'Disrupted (unmitigated)', m: whatIfResult.disruptedMetrics, tone: 'critical' as const },
              ...(whatIfResult.recoveredMetrics
                ? [{ title: 'With recovery plan', m: whatIfResult.recoveredMetrics, tone: 'positive' as const }]
                : []),
            ].map((col) => (
              <div key={col.title} className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <MiniLabel>{col.title}</MiniLabel>
                  <Badge tone={col.tone}>Health {col.m.healthScore.toFixed(1)}</Badge>
                </div>
                <div className="divide-y divide-white/[0.045]">
                  <KeyValue label="Avg turnaround" value={`${col.m.avgTurnaroundMin.toFixed(1)} min`} />
                  <KeyValue label="Avg container wait" value={`${col.m.avgContainerWaitMin.toFixed(1)} min`} />
                  <KeyValue label="Throughput" value={`${col.m.throughputTEU} TEU`} />
                  <KeyValue label="Crane utilisation" value={`${col.m.craneUtilizationPct.toFixed(1)}%`} />
                  <KeyValue label="Delayed vessels" value={String(col.m.delayedShips)} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      {/* Race View */}
      <Panel className="p-3">
        <PanelHeader
          title="Race View — Strategy comparison"
          eyebrow={raceResult ? `${raceResult.horizonMinutes}m horizon · ${raceResult.comparisonMethod}` : 'FCFS Baseline vs Current vs Recovery vs What-If · Simulated'}
          icon={Trophy}
        />
        {!raceResult ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">
            Click &ldquo;Run 4-Track Race&rdquo; to compare Baseline FCFS, Current Strategy, Self-Healing Recovery, and What-If side by side.
          </p>
        ) : (
          <div className="mt-2 space-y-3">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {Object.values(raceResult.tracks).map((tr) => (
                <div key={tr.track} className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11.5px] font-semibold text-ink">{tr.label}</span>
                    <Badge tone={tr.track === 'recovery' ? 'positive' : tr.track === 'baseline_fcfs' ? 'warning' : 'active'}>
                      {tr.actionsTaken} actions
                    </Badge>
                  </div>
                  <div className="mt-2 divide-y divide-white/[0.045]">
                    <KeyValue label="Throughput" value={`${tr.metrics.throughputTEU} TEU`} />
                    <KeyValue label="Container wait" value={`${tr.metrics.avgContainerWaitMin.toFixed(1)}m`} />
                    <KeyValue label="Avg turnaround" value={`${tr.metrics.avgTurnaroundMin.toFixed(1)}m`} />
                    <KeyValue label="Delayed ops" value={String(tr.metrics.delayedOperations)} />
                    <KeyValue label="Health" value={tr.metrics.healthScore.toFixed(1)} />
                  </div>
                </div>
              ))}
            </div>

            {chartData.length > 0 ? (
              <div className="h-[230px] rounded-lg border border-white/[0.07] bg-white/[0.015] p-2">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData}>
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" />
                    <XAxis dataKey="clock" tick={{ fill: '#8098a9', fontSize: 10 }} />
                    <YAxis tick={{ fill: '#8098a9', fontSize: 10 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#04121c',
                        borderColor: 'rgba(255,255,255,0.12)',
                        fontSize: '11px',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '10px' }} />
                    <Line type="monotone" dataKey="baseline_fcfs_wait" name="FCFS Wait (m)" stroke={CHART_COLORS.amber} dot={false} />
                    <Line type="monotone" dataKey="current_wait" name="Current Wait (m)" stroke={CHART_COLORS.cyan} dot={false} />
                    <Line type="monotone" dataKey="recovery_wait" name="Recovery Wait (m)" stroke={CHART_COLORS.positive} dot={false} />
                    <Line type="monotone" dataKey="what_if_wait" name="What-If Wait (m)" stroke={CHART_COLORS.critical} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : null}
          </div>
        )}
      </Panel>

      {/* Multi-Seed Benchmark */}
      <Panel className="p-3">
        <PanelHeader
          title="Multi-seed statistical evaluation"
          eyebrow="Deterministic seed sweep (mean · min · max bounds) · Modelled simulation output"
          icon={BarChart3}
          right={
            <div className="flex items-center gap-2">
              <select
                value={seedCount}
                onChange={(e) => setSeedCount(Number(e.target.value))}
                className="h-7 rounded border border-white/10 bg-[#0a1925] px-1.5 font-mono text-[10px] text-ink"
              >
                <option value={5}>5 seeds</option>
                <option value={10}>10 seeds</option>
                <option value={20}>20 seeds</option>
              </select>
              <Button
                size="xs"
                variant="primary"
                icon={Play}
                disabled={busy !== null}
                onClick={() =>
                  void execute('multiseed', () =>
                    runMultiSeedRace({
                      seedCount,
                      horizonMinutes,
                      stepMinutes: 15,
                      injectDisruption: { disruptionType, targetId, delayMinutes },
                    }),
                  )
                }
              >
                {busy === 'multiseed' ? 'Running sweep…' : `Run ${seedCount}-seed suite`}
              </Button>
            </div>
          }
        />

        {!multiSeedResult ? (
          <p className="px-2 py-6 text-center text-[11px] text-muted">
            Run the multi-seed suite to compute observed mean, min and max statistics across {seedCount} deterministic simulation seeds.
          </p>
        ) : (
          <div className="mt-2 space-y-2.5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <CountTile label="Seeds tested" value={multiSeedResult.seedCount} unit={`base ${multiSeedResult.baseSeed}`} tone="active" />
              <CountTile label="Horizon" value={`${multiSeedResult.horizonMinutes}m`} />
              <CountTile
                label="Recovery wait Δ vs FCFS"
                value={`${(multiSeedResult.recoveryMinusBaselineMean.avgContainerWaitMin ?? 0).toFixed(1)}m`}
                tone={(multiSeedResult.recoveryMinusBaselineMean.avgContainerWaitMin ?? 0) <= 0 ? 'positive' : 'warning'}
              />
              <CountTile
                label="Recovery health Δ vs FCFS"
                value={`${(multiSeedResult.recoveryMinusBaselineMean.healthScore ?? 0) >= 0 ? '+' : ''}${(multiSeedResult.recoveryMinusBaselineMean.healthScore ?? 0).toFixed(1)}`}
                tone={(multiSeedResult.recoveryMinusBaselineMean.healthScore ?? 0) >= 0 ? 'positive' : 'warning'}
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[10.5px]">
                <thead>
                  <tr className="border-b border-white/[0.08]">
                    <th className="hud-label px-2 py-1.5">Track</th>
                    <th className="hud-label px-2 py-1.5">Throughput TEU (mean / min–max)</th>
                    <th className="hud-label px-2 py-1.5">Wait min (mean / min–max)</th>
                    <th className="hud-label px-2 py-1.5">Turnaround (mean / min–max)</th>
                    <th className="hud-label px-2 py-1.5">Health (mean / min–max)</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.values(multiSeedResult.tracks).map((tr) => {
                    const fmt = (k: string, d = 1) => {
                      const s = tr.metrics[k]
                      return s ? `${s.mean.toFixed(d)} (${s.min.toFixed(d)}–${s.max.toFixed(d)})` : '—'
                    }
                    return (
                      <tr key={tr.track} className="border-b border-white/[0.04] last:border-0">
                        <td className="px-2 py-1.5 font-semibold text-ink">{tr.label}</td>
                        <td className="px-2 py-1.5 font-mono text-ink/90">{fmt('throughputTEU', 0)}</td>
                        <td className="px-2 py-1.5 font-mono text-ink/90">{fmt('avgContainerWaitMin')}</td>
                        <td className="px-2 py-1.5 font-mono text-ink/90">{fmt('avgTurnaroundMin')}</td>
                        <td className="px-2 py-1.5 font-mono text-ink/90">{fmt('healthScore')}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[9.5px] text-muted">{multiSeedResult.comparisonMethod}</p>
          </div>
        )}
      </Panel>
    </div>
  )
}
