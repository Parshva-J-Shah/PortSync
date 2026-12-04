import type { ReactNode } from 'react'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'
import type { JourneyStage } from '@/simulation/workflows'
import type { Tone } from '@/simulation/model'
import { TONE_STYLES } from '@/components/ui/Primitives'

/** Five-node milestone rail shared by vessels and containers. */
export function StageTrack({ stages, className }: { stages: JourneyStage[]; className?: string }) {
  return (
    <ol className={cn('flex items-start', className)}>
      {stages.map((stage, i) => {
        const tone: Tone = stage.state === 'done' ? 'positive' : stage.state === 'current' ? 'active' : 'inactive'
        const next = stages[i + 1]
        return (
          <li key={stage.key} className="flex min-w-0 flex-1 items-start">
            <div className="flex min-w-0 flex-1 flex-col items-center gap-1 text-center">
              <span
                className={cn(
                  'h-2 w-2 rounded-full ring-2',
                  TONE_STYLES[tone].dot,
                  stage.state === 'current' ? 'ring-cyan/25' : 'ring-transparent',
                )}
              />
              <span className="font-mono text-[8.5px] tabular-nums text-muted/70">{formatSimClock(stage.at)}</span>
              <span
                className={cn(
                  'w-full truncate text-[9.5px] leading-tight',
                  stage.state === 'upcoming' ? 'text-muted/60' : 'text-ink/90',
                )}
                title={stage.caption}
              >
                {stage.label}
              </span>
            </div>
            {next ? (
              <span
                className={cn(
                  'mt-[3px] h-px w-2 shrink-0 sm:w-3',
                  next.state === 'upcoming' ? 'bg-white/12' : 'bg-cyan/35',
                )}
              />
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

/** Small labelled figure used in the workflow header strips. */
export function CountTile({
  label,
  value,
  unit,
  tone = 'inactive',
  className,
}: {
  label: string
  value: ReactNode
  unit?: string
  tone?: Tone
  className?: string
}) {
  return (
    <div className={cn('rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2', className)}>
      <div className="hud-label truncate">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={cn('font-mono text-[17px] tabular-nums leading-none', TONE_STYLES[tone].text)}>{value}</span>
        {unit ? <span className="text-[9.5px] text-muted/70">{unit}</span> : null}
      </div>
    </div>
  )
}

export function SelectField<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string }[]
  className?: string
}) {
  return (
    <label className={cn('flex min-w-0 flex-col gap-1', className)}>
      <span className="hud-label">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="h-8 w-full rounded-md border border-white/10 bg-[#0a1925] px-2 text-[11px] text-ink outline-none transition-colors focus:border-cyan/40"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Section caption used above lists inside workflow panels. */
export function MiniLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('hud-label mb-1.5', className)}>{children}</div>
}
