import { memo } from 'react'
import { ArrowDownRight, ArrowRight, ArrowUpRight, Info } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Panel, Tip } from '@/components/ui/Primitives'
import { Sparkline, CHART_COLORS } from '@/components/charts/ChartKit'
import type { KpiTrend } from '@/simulation/kpis'
import { cn } from '@/utils/math'

export type KpiStatus = 'critical' | 'warning' | 'positive' | null

export interface KpiCardData {
  key: string
  label: string
  short: string
  tooltip: string
  display: string
  unit: string
  series: number[]
  trend: KpiTrend | null
  deltaLabel: string
  icon: LucideIcon
  lowerIsBetter: boolean
  /** Only set where an operational condition is unambiguous for this metric. */
  status?: KpiStatus
}

const STATUS_COLOR: Record<NonNullable<KpiStatus>, string> = {
  critical: CHART_COLORS.critical,
  warning: CHART_COLORS.amber,
  positive: CHART_COLORS.positive,
}

export const KpiCard = memo(function KpiCard({ data }: { data: KpiCardData }) {
  const { trend, status } = data
  const Icon = data.icon
  const TrendIcon =
    trend === null ? ArrowRight : trend.direction === 'up' ? ArrowUpRight : trend.direction === 'down' ? ArrowDownRight : ArrowRight

  const trendTone =
    trend === null
      ? 'text-muted/50'
      : Math.abs(trend.delta) < 0.05
        ? 'text-muted'
        : trend.favourable
          ? 'text-positive'
          : 'text-amber'

  const sparkColor = trendTone.includes('positive')
    ? CHART_COLORS.positive
    : trendTone.includes('amber')
      ? CHART_COLORS.amber
      : CHART_COLORS.cyan

  return (
    <Panel
      className={cn(
        'group relative overflow-hidden px-3.5 pb-3 pt-3 transition-colors',
        status === 'critical'
          ? 'border-critical/25 hover:border-critical/40'
          : status === 'warning'
            ? 'border-amber/20 hover:border-amber/35'
            : 'hover:border-cyan/20',
      )}
    >
      <span
        className="absolute inset-x-0 top-0 h-px"
        style={{
          background: status
            ? `linear-gradient(90deg, ${STATUS_COLOR[status]}55, ${STATUS_COLOR[status]}00)`
            : 'linear-gradient(90deg, rgba(38,217,255,0.35), transparent)',
        }}
      />

      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            className={cn(
              'h-3.5 w-3.5 shrink-0',
              status === 'critical' ? 'text-critical/80' : status === 'warning' ? 'text-amber/80' : 'text-cyan/70',
            )}
            strokeWidth={1.9}
          />
          <span className="hud-label truncate">{data.label}</span>
          {status ? (
            <span
              className="h-1 w-1 shrink-0 rounded-full"
              style={{ background: STATUS_COLOR[status] }}
              aria-hidden
            />
          ) : null}
        </div>
        <Tip label={data.tooltip} align="end">
          <span className="grid h-4 w-4 place-items-center rounded-full border border-white/10 text-muted/60 transition-colors hover:border-cyan/30 hover:text-cyan">
            <Info className="h-2.5 w-2.5" strokeWidth={2.4} />
          </span>
        </Tip>
      </div>

      <div className="mt-2.5 flex items-baseline gap-1.5 overflow-hidden">
        <span className="truncate font-mono text-[26px] font-medium leading-none tracking-[-0.02em] text-ink tabular-nums">
          {data.display}
        </span>
        {data.unit ? (
          <span className="shrink-0 pb-[1px] text-[10px] leading-none text-muted/75">{data.unit}</span>
        ) : null}
      </div>

      <div className="mt-2.5 flex items-end justify-between gap-2">
        <div className="min-w-0">
          {trend === null ? (
            <p className="truncate py-[3px] text-[9px] uppercase tracking-[0.12em] text-muted/45">
              Awaiting baseline
            </p>
          ) : (
            <>
              <div
                className={cn(
                  'inline-flex items-center gap-0.5 rounded-full px-1.5 py-[1px] text-[10px] font-medium',
                  Math.abs(trend.delta) < 0.05
                    ? 'bg-white/[0.04] text-muted'
                    : trend.favourable
                      ? 'bg-positive/[0.1] text-positive'
                      : 'bg-amber/[0.1] text-amber',
                )}
              >
                <TrendIcon className="h-3 w-3" strokeWidth={2.2} />
                <span className="font-mono tabular-nums">{data.deltaLabel}</span>
              </div>
              <p className="mt-1 truncate text-[8px] uppercase tracking-[0.14em] text-muted/50">
                vs prev {Math.round(trend.window)} min
              </p>
            </>
          )}
        </div>
        <div className="w-[76px] shrink-0 pb-0.5">
          <Sparkline values={data.series} color={sparkColor} height={24} area />
        </div>
      </div>
    </Panel>
  )
})
