import { memo, type ReactNode } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Panel, PanelHeader } from '@/components/ui/Primitives'
import { formatSimClock } from '@/utils/format'
import { cn } from '@/utils/math'

export const CHART_COLORS = {
  cyan: '#26D9FF',
  ocean: '#167DAD',
  positive: '#48D69A',
  amber: '#FFC15C',
  critical: '#FF555F',
  muted: '#91A5B5',
} as const

const AXIS_TICK = { fill: '#8098a9', fontSize: 9.5 } as const
const GRID_STROKE = 'rgba(255,255,255,0.06)'

type Row = Record<string, number>

/* ------------------------------------------------------------------ */
/* Sparkline                                                          */
/* ------------------------------------------------------------------ */

export function Sparkline({
  values,
  color = CHART_COLORS.cyan,
  height = 26,
  className,
  area = false,
}: {
  values: number[]
  color?: string
  height?: number
  className?: string
  /** Fill beneath the line — used by the KPI band for a denser read. */
  area?: boolean
}) {
  const data = values.slice(-36)
  if (data.length < 2) {
    return <div style={{ height }} className={cn('flex items-end', className)} aria-hidden />
  }
  const min = Math.min(...data)
  const max = Math.max(...data)
  const flat = max - min < 1e-6
  const span = max - min || 1
  const points = data
    .map((value, i) => {
      const x = (i / (data.length - 1)) * 100
      const y = flat ? 50 : 100 - ((value - min) / span) * 84 - 8
      return `${x.toFixed(2)},${y.toFixed(2)}`
    })
    .join(' ')
  const gradientId = `spark-${color.replace(/[^a-z0-9]/gi, '')}`

  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ height, width: '100%' }}
      className={className}
      aria-hidden
    >
      {area ? (
        <>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.24} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <polygon points={`0,100 ${points} 100,100`} fill={`url(#${gradientId})`} />
        </>
      ) : null}
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        opacity={0.85}
      />
    </svg>
  )
}

/* ------------------------------------------------------------------ */
/* Frame                                                              */
/* ------------------------------------------------------------------ */

export function ChartPanel({
  title,
  eyebrow,
  right,
  legend,
  children,
  className,
  footnote,
}: {
  title: string
  eyebrow: string
  right?: ReactNode
  legend?: ReactNode
  children: ReactNode
  className?: string
  footnote?: string
}) {
  return (
    <Panel className={cn('flex flex-col overflow-hidden', className)}>
      <PanelHeader title={title} eyebrow={eyebrow} right={right ?? legend} />
      {/* Absolutely positioned so a percentage-height chart always resolves */}
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-x-2 bottom-2 top-1">{children}</div>
      </div>
      {footnote ? (
        <p className="border-t border-white/[0.05] px-3 py-1.5 text-[9px] leading-relaxed text-muted/55">
          {footnote}
        </p>
      ) : null}
    </Panel>
  )
}

function ChartTooltip({
  active,
  payload,
  label,
  unit = '',
  digits = 0,
  timeAxis = true,
}: {
  active?: boolean
  payload?: { value: number; name?: string; color?: string }[]
  label?: string | number
  unit?: string
  digits?: number
  timeAxis?: boolean
}) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border border-white/12 bg-[#04121c] px-2.5 py-1.5 shadow-xl">
      <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted/70">
        {timeAxis && typeof label === 'number' ? `SIM ${formatSimClock(label)}` : label}
      </p>
      {payload.map((entry) => (
        <p key={String(entry.name)} className="mt-1 flex items-center gap-1.5 text-[11px] text-ink">
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ background: entry.color ?? CHART_COLORS.cyan }}
          />
          <span className="font-mono tabular-nums">
            {Number(entry.value).toFixed(digits)}
            {unit}
          </span>
        </p>
      ))}
    </div>
  )
}

function LegendChip({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1 text-[9px] uppercase tracking-[0.1em] text-muted/80">
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {label}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Time-series charts                                                 */
/* ------------------------------------------------------------------ */

export const TrendChart = memo(function TrendChart({
  data,
  dataKey,
  color = CHART_COLORS.cyan,
  kind = 'line',
  unit = '',
  digits = 0,
  height = 148,
  yDomain,
  emptyLabel = 'Accumulating simulation history…',
}: {
  data: Row[]
  dataKey: string
  color?: string
  kind?: 'line' | 'area'
  unit?: string
  digits?: number
  height?: number | string
  yDomain?: [number, number]
  emptyLabel?: string
}) {
  if (data.length < 2) {
    return (
      <div className="flex h-full min-h-[120px] items-center justify-center px-4 text-center text-[10.5px] text-muted/60">
        {emptyLabel}
      </div>
    )
  }

  const common = {
    data,
    margin: { top: 8, right: 8, left: -18, bottom: 0 },
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      {kind === 'area' ? (
        <AreaChart {...common}>
          <defs>
            <linearGradient id={`fill-${dataKey}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.28} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="t"
            tick={AXIS_TICK}
            axisLine={false}
            tickLine={false}
            minTickGap={42}
            tickFormatter={(value: number) => formatSimClock(value)}
          />
          <YAxis
            tick={AXIS_TICK}
            axisLine={false}
            tickLine={false}
            width={44}
            domain={yDomain}
            tickFormatter={(value: number) => `${Math.round(value)}`}
          />
          <Tooltip
            content={<ChartTooltip unit={unit} digits={digits} />}
            cursor={{ stroke: 'rgba(38,217,255,0.25)' }}
          />
          <Area
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={1.7}
            fill={`url(#fill-${dataKey})`}
            dot={false}
            activeDot={{ r: 3, strokeWidth: 0 }}
            isAnimationActive={false}
          />
        </AreaChart>
      ) : (
        <LineChart {...common}>
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} vertical={false} />
          <XAxis
            dataKey="t"
            tick={AXIS_TICK}
            axisLine={false}
            tickLine={false}
            minTickGap={42}
            tickFormatter={(value: number) => formatSimClock(value)}
          />
          <YAxis
            tick={AXIS_TICK}
            axisLine={false}
            tickLine={false}
            width={44}
            domain={yDomain}
            tickFormatter={(value: number) => `${Math.round(value)}`}
          />
          <Tooltip
            content={<ChartTooltip unit={unit} digits={digits} />}
            cursor={{ stroke: 'rgba(38,217,255,0.25)' }}
          />
          <Line
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={1.7}
            dot={false}
            activeDot={{ r: 3, strokeWidth: 0 }}
            isAnimationActive={false}
          />
        </LineChart>
      )}
    </ResponsiveContainer>
  )
})

/* ------------------------------------------------------------------ */
/* Category charts                                                    */
/* ------------------------------------------------------------------ */

export const CategoryBars = memo(function CategoryBars({
  data,
  unit = '%',
  height = 160,
  domain = [0, 100],
  color = CHART_COLORS.cyan,
  vertical = false,
  labelWidth = 40,
}: {
  data: { label: string; value: number; tone?: string }[]
  unit?: string
  height?: number | string
  domain?: [number, number]
  color?: string
  vertical?: boolean
  labelWidth?: number
}) {
  const TONE: Record<string, string> = {
    active: CHART_COLORS.cyan,
    warning: CHART_COLORS.amber,
    critical: CHART_COLORS.critical,
    inactive: '#4f6270',
  }

  // Percent panels read as "86%", count panels as a bare number so a row of
  // six labels cannot collide in a narrow column.
  const valueLabel = (value: number) => (unit === '%' ? `${Math.round(value)}%` : `${Math.round(value)}`)

  if (vertical) {
    return (
      <ResponsiveContainer width="100%" height={height}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 30, left: 4, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} horizontal={false} />
          <XAxis type="number" domain={domain} hide />
          <YAxis
            type="category"
            dataKey="label"
            tick={{ ...AXIS_TICK, fontSize: 8.5 }}
            axisLine={false}
            tickLine={false}
            width={labelWidth}
          />
          <Tooltip
            content={<ChartTooltip unit={unit} digits={0} timeAxis={false} />}
            cursor={{ fill: 'rgba(255,255,255,0.04)' }}
          />
          <Bar dataKey="value" radius={[0, 3, 3, 0]} barSize={14} isAnimationActive={false}>
            {data.map((row, i) => (
              <Cell key={i} fill={TONE[row.tone ?? 'active'] ?? color} />
            ))}
            <LabelList
              dataKey="value"
              position="right"
              offset={6}
              fill="#a8bccb"
              fontSize={9}
              formatter={valueLabel}
            />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    )
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 16, right: 6, left: -20, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} vertical={false} />
        <XAxis dataKey="label" tick={{ ...AXIS_TICK, fontSize: 8.5 }} axisLine={false} tickLine={false} />
        <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={40} domain={domain} />
        <Tooltip
          content={<ChartTooltip unit={unit} digits={0} timeAxis={false} />}
          cursor={{ fill: 'rgba(255,255,255,0.04)' }}
        />
        <Bar dataKey="value" radius={[3, 3, 0, 0]} fill={color} isAnimationActive={false} maxBarSize={58}>
          {data.map((row, i) => (
            <Cell key={i} fill={TONE[row.tone ?? 'active'] ?? color} />
          ))}
          <LabelList
            dataKey="value"
            position="top"
            offset={5}
            fill="#a8bccb"
            fontSize={9}
            formatter={valueLabel}
          />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  )
})

export { LegendChip, ChartTooltip }
