import { memo } from 'react'
import { ArrowUpRight, Radar } from 'lucide-react'
import { CHART_COLORS } from '@/components/charts/ChartKit'
import { Panel } from '@/components/ui/Primitives'
import type { Insight } from '@/simulation/insights'
import { cn } from '@/utils/math'

const TONE_COLOR: Record<Insight['tone'], string> = {
  critical: CHART_COLORS.critical,
  warning: CHART_COLORS.amber,
  active: CHART_COLORS.cyan,
  positive: CHART_COLORS.positive,
  inactive: CHART_COLORS.muted,
}

/**
 * Four derived situation tiles. Nothing here is hard-coded: each tile falls
 * back to a different real figure when its preferred metric has no observation
 * yet (see `simulation/insights.ts`).
 */
export const InsightStrip = memo(function InsightStrip({
  insights,
  onOpen,
}: {
  insights: Insight[]
  onOpen: (insight: Insight) => void
}) {
  return (
    <Panel className="px-2.5 pb-2.5 pt-2">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-0.5">
        <div className="flex items-center gap-2">
          <Radar className="h-3.5 w-3.5 text-cyan/70" strokeWidth={2} />
          <span className="hud-label text-ink/75">Operational intelligence</span>
        </div>
        <span className="text-[9px] uppercase tracking-[0.14em] text-muted/45">
          Derived from live state · no manual entry
        </span>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {insights.map((insight) => {
          const color = TONE_COLOR[insight.tone]
          const clickable = Boolean(insight.link)
          return (
            <button
              key={insight.id}
              type="button"
              disabled={!clickable}
              onClick={() => onOpen(insight)}
              aria-label={clickable ? `${insight.label}: open related object` : insight.label}
              className={cn(
                'group relative overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.02] py-2 pl-3 pr-2.5 text-left transition-colors',
                clickable ? 'hover:border-white/20 hover:bg-white/[0.045]' : 'cursor-default',
              )}
            >
              <span
                className="absolute inset-y-0 left-0 w-[2px] opacity-70"
                style={{ background: color }}
                aria-hidden
              />
              <div className="flex items-center justify-between gap-2">
                <span className="hud-label truncate">{insight.label}</span>
                {clickable ? (
                  <ArrowUpRight
                    className="h-3 w-3 shrink-0 text-muted/35 transition-colors group-hover:text-cyan"
                    strokeWidth={2}
                  />
                ) : null}
              </div>

              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span
                  className="font-mono text-[20px] leading-none tabular-nums tracking-[-0.01em]"
                  style={{ color }}
                >
                  {insight.value}
                </span>
                {insight.unit ? (
                  <span className="truncate pb-[1px] text-[9px] leading-none text-muted/65">{insight.unit}</span>
                ) : null}
              </div>

              <p className="mt-1.5 line-clamp-2 text-[9.5px] leading-snug text-muted/70">{insight.detail}</p>
            </button>
          )
        })}
      </div>
    </Panel>
  )
})
