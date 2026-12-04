import { useState } from 'react'
import { Pause, Play, RotateCcw, Sun, Moon, Gauge, Check } from 'lucide-react'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { resetSimulation } from '@/simulation/loop'
import { formatSimClock } from '@/utils/format'
import { Button, IconButton, Segmented, Popover } from '@/components/ui/Primitives'
import { cn } from '@/utils/math'

export function SimulationClock({ compact = false }: { compact?: boolean }) {
  const simTime = usePortStore((s) => s.simTime)
  const mode = usePortStore((s) => s.mode)
  return (
    <div className="flex items-center gap-2">
      <span className="relative flex h-1.5 w-1.5">
        <span
          className={cn(
            'absolute inline-flex h-full w-full rounded-full',
            mode === 'running' ? 'animate-ping bg-positive opacity-70' : 'bg-amber',
          )}
        />
        <span
          className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', mode === 'running' ? 'bg-positive' : 'bg-amber')}
        />
      </span>
      <div className="leading-none">
        <div className="font-mono text-[13px] font-medium tabular-nums text-ink">{formatSimClock(simTime)}</div>
        {!compact ? (
          <div className="mt-0.5 text-[8.5px] uppercase tracking-[0.18em] text-muted/70">Sim clock</div>
        ) : null}
      </div>
    </div>
  )
}

export function ResetButton({ size = 'md', withLabel = false }: { size?: 'sm' | 'md'; withLabel?: boolean }) {
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const appMode = useBackendStore((s) => s.appMode)
  return (
    <Popover
      width={260}
      trigger={({ toggle }) => (
        <button
          type="button"
          onClick={() => {
            setConfirmed(false)
            toggle()
          }}
          className={cn(
            'inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] text-muted transition-colors hover:border-critical/30 hover:bg-critical/10 hover:text-critical',
            size === 'md' ? 'h-9 px-2.5' : 'h-7 px-2',
          )}
          aria-label="Reset simulation"
          title="Reset simulation"
        >
          <RotateCcw className={size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={1.9} />
          {withLabel ? <span className="text-[11px] font-medium">Reset</span> : null}
        </button>
      )}
    >
      {({ close }) => (
        <div className="p-3.5">
          <p className="text-[12.5px] font-medium text-ink">
            {appMode === 'connected' ? 'Reset backend simulation?' : 'Reset the simulation?'}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted">
            {appMode === 'connected'
              ? 'Resets the backend SimPy clock to 06:00 and clears session decisions and disruption history.'
              : 'All vessels, vehicles and events return to the seeded starting frame at 06:00. This cannot be undone.'}
          </p>
          <div className="mt-3 flex items-center justify-end gap-2">
            <Button size="xs" variant="ghost" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button
              size="xs"
              variant="danger"
              icon={RotateCcw}
              disabled={busy}
              onClick={async () => {
                if (appMode === 'connected') {
                  setBusy(true)
                  try {
                    await useBackendStore.getState().resetBackend()
                    close()
                    setConfirmed(true)
                  } catch {
                    // Handled gracefully by connection_lost state if offline
                  } finally {
                    setBusy(false)
                  }
                } else {
                  resetSimulation()
                  close()
                  setConfirmed(true)
                }
              }}
            >
              {busy ? 'Resetting…' : appMode === 'connected' ? 'Reset backend' : 'Reset demo'}
            </Button>
          </div>
          {confirmed ? (
            <p className="mt-2 flex items-center gap-1 text-[10px] text-positive">
              <Check className="h-3 w-3" /> Restored to seeded state
            </p>
          ) : null}
        </div>
      )}
    </Popover>
  )
}

export function SimulationControls({ withClock = true }: { withClock?: boolean }) {
  const mode = usePortStore((s) => s.mode)
  const speed = usePortStore((s) => s.speed)
  const env = usePortStore((s) => s.env)
  const toggleRun = usePortStore((s) => s.toggleRun)
  const setSpeed = usePortStore((s) => s.setSpeed)
  const setEnv = usePortStore((s) => s.setEnv)
  const appMode = useBackendStore((s) => s.appMode)
  const sendControl = useBackendStore((s) => s.sendControl)
  const [busy, setBusy] = useState(false)

  const handleToggleRun = async () => {
    if (appMode === 'connected') {
      setBusy(true)
      try {
        await sendControl(mode === 'running' ? 'pause' : 'resume')
      } catch {
        // Surfaced via connection_lost state if backend becomes unreachable
      } finally {
        setBusy(false)
      }
      return
    }
    if (appMode === 'demo') toggleRun()
  }

  const handleSpeed = async (nextSpeed: number) => {
    if (appMode === 'connected') {
      setBusy(true)
      try {
        await sendControl('speed', nextSpeed)
      } catch {
        // Surfaced via connection_lost state if backend becomes unreachable
      } finally {
        setBusy(false)
      }
      return
    }
    if (appMode === 'demo') setSpeed(nextSpeed)
  }

  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="sm"
        variant={mode === 'running' ? 'secondary' : 'primary'}
        icon={mode === 'running' ? Pause : Play}
        onClick={() => void handleToggleRun()}
        disabled={busy || appMode === 'connection_lost'}
        className="min-w-[86px]"
      >
        {mode === 'running' ? 'Pause' : 'Resume'}
      </Button>

      <div className="hidden items-center gap-1.5 sm:flex">
        <Segmented
          value={speed}
          onChange={(v) => void handleSpeed(v)}
          options={[
            { value: 1, label: '1×', title: 'Real demonstration pace' },
            { value: 2, label: '2×', title: 'Double simulated speed' },
            { value: 4, label: '4×', title: 'Fast-forward (KPIs update faster)' },
          ]}
        />
      </div>

      <ResetButton />

      <IconButton
        icon={env === 'night' ? Sun : Moon}
        label={env === 'night' ? 'Switch to daylight environment' : 'Switch to night environment'}
        onClick={() => setEnv(env === 'night' ? 'day' : 'night')}
      />

      {withClock ? (
        <div className="ml-1 hidden items-center gap-2 pl-2 lg:flex">
          <span className="h-6 w-px bg-white/10" />
          <SimulationClock />
        </div>
      ) : null}
    </div>
  )
}

export function SpeedBadge() {
  const speed = usePortStore((s) => s.speed)
  const mode = usePortStore((s) => s.mode)
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1 font-mono text-[10px] text-muted">
      <Gauge className="h-3 w-3" strokeWidth={2} />
      {mode === 'paused' ? 'PAUSED' : `${speed}× RUN`}
    </span>
  )
}
