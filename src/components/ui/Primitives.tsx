import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/utils/math'
import type { Tone } from '@/simulation/model'

/* ------------------------------------------------------------------ */
/* Tone tokens                                                        */
/* ------------------------------------------------------------------ */

export const TONE_STYLES: Record<Tone, { text: string; bg: string; border: string; dot: string; hex: string }> = {
  positive: {
    text: 'text-positive',
    bg: 'bg-positive/10',
    border: 'border-positive/25',
    dot: 'bg-positive',
    hex: '#48D69A',
  },
  active: {
    text: 'text-cyan',
    bg: 'bg-cyan/10',
    border: 'border-cyan/25',
    dot: 'bg-cyan',
    hex: '#26D9FF',
  },
  warning: {
    text: 'text-amber',
    bg: 'bg-amber/10',
    border: 'border-amber/25',
    dot: 'bg-amber',
    hex: '#FFC15C',
  },
  critical: {
    text: 'text-critical',
    bg: 'bg-critical/10',
    border: 'border-critical/30',
    dot: 'bg-critical',
    hex: '#FF555F',
  },
  inactive: {
    text: 'text-muted',
    bg: 'bg-white/[0.04]',
    border: 'border-white/10',
    dot: 'bg-muted/60',
    hex: '#91A5B5',
  },
}

/* ------------------------------------------------------------------ */
/* Buttons                                                            */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger'
type ButtonSize = 'xs' | 'sm' | 'md' | 'lg'

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-cyan text-[#04121c] font-semibold hover:bg-[#5ee6ff] shadow-[0_8px_24px_-10px_rgba(38,217,255,0.7)] disabled:bg-cyan/40',
  secondary:
    'bg-white/[0.06] text-ink border border-white/10 hover:bg-white/[0.1] hover:border-white/20',
  ghost: 'text-muted hover:text-ink hover:bg-white/[0.06]',
  outline: 'border border-cyan/35 text-cyan hover:bg-cyan/10',
  danger: 'border border-critical/35 text-critical hover:bg-critical/10',
}

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1.5 rounded-md',
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-md',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
  lg: 'h-12 px-6 text-sm gap-2.5 rounded-lg',
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: LucideIcon
  iconRight?: LucideIcon
}

export function Button({
  variant = 'secondary',
  size = 'sm',
  icon: Icon,
  iconRight: IconRight,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-45',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
    >
      {Icon ? <Icon className={size === 'lg' ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={2} /> : null}
      {children}
      {IconRight ? <IconRight className="h-3.5 w-3.5" strokeWidth={2} /> : null}
    </button>
  )
}

export function IconButton({
  icon: Icon,
  label,
  active,
  className,
  size = 'md',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon
  label: string
  active?: boolean
  size?: 'sm' | 'md'
}) {
  return (
    <button
      {...rest}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex items-center justify-center rounded-lg border transition-colors',
        size === 'md' ? 'h-9 w-9' : 'h-7 w-7',
        active
          ? 'border-cyan/40 bg-cyan/12 text-cyan'
          : 'border-white/10 bg-white/[0.03] text-muted hover:border-white/20 hover:bg-white/[0.08] hover:text-ink',
        className,
      )}
    >
      <Icon className={size === 'md' ? 'h-4 w-4' : 'h-3.5 w-3.5'} strokeWidth={1.9} />
    </button>
  )
}

/* ------------------------------------------------------------------ */
/* Surfaces                                                           */
/* ------------------------------------------------------------------ */

export function Panel({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn('panel', className)}>
      {children}
    </div>
  )
}

export function PanelHeader({
  title,
  eyebrow,
  right,
  icon: Icon,
  className,
}: {
  title: string
  eyebrow?: string
  right?: ReactNode
  icon?: LucideIcon
  className?: string
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3 px-4 pt-3.5', className)}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {Icon ? <Icon className="h-3.5 w-3.5 text-cyan/80" strokeWidth={2} /> : null}
          <h3 className="truncate text-[13px] font-semibold tracking-tight text-ink">{title}</h3>
        </div>
        {eyebrow ? <p className="hud-label mt-1">{eyebrow}</p> : null}
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  )
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-white/[0.07]', className)} />
}

/* ------------------------------------------------------------------ */
/* Badges & dots                                                      */
/* ------------------------------------------------------------------ */

export function Badge({
  tone = 'inactive',
  children,
  icon: Icon,
  pulse,
  className,
}: {
  tone?: Tone
  children: ReactNode
  icon?: LucideIcon
  pulse?: boolean
  className?: string
}) {
  const styles = TONE_STYLES[tone]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium tracking-[0.06em]',
        styles.border,
        styles.bg,
        styles.text,
        className,
      )}
    >
      {pulse ? <span className={cn('h-1.5 w-1.5 rounded-full', styles.dot, 'animate-pulse')} /> : null}
      {Icon ? <Icon className="h-3 w-3" strokeWidth={2} /> : null}
      {children}
    </span>
  )
}

export function StatusDot({ tone = 'inactive', pulse, className }: { tone?: Tone; pulse?: boolean; className?: string }) {
  const styles = TONE_STYLES[tone]
  return (
    <span className={cn('relative inline-flex h-2 w-2 shrink-0', className)}>
      {pulse ? (
        <span className={cn('absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping', styles.dot)} />
      ) : null}
      <span className={cn('relative inline-flex h-2 w-2 rounded-full', styles.dot)} />
    </span>
  )
}

export function Chip({
  children,
  className,
  icon: Icon,
}: {
  children: ReactNode
  className?: string
  icon?: LucideIcon
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-muted',
        className,
      )}
    >
      {Icon ? <Icon className="h-3 w-3" strokeWidth={2} /> : null}
      {children}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Tooltip                                                            */
/* ------------------------------------------------------------------ */

export function Tip({
  label,
  children,
  className,
  align = 'center',
}: {
  label: ReactNode
  children: ReactNode
  className?: string
  align?: 'center' | 'start' | 'end'
}) {
  return (
    <span className={cn('group/tip relative inline-flex', className)}>
      {children}
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute bottom-full z-[80] mb-2 w-max max-w-[240px] rounded-lg border border-white/10 bg-[#04121c] px-2.5 py-1.5 text-[11px] leading-snug text-ink opacity-0 shadow-xl transition-opacity duration-150 group-hover/tip:opacity-100',
          align === 'center' && 'left-1/2 -translate-x-1/2',
          align === 'start' && 'left-0',
          align === 'end' && 'right-0',
        )}
      >
        {label}
      </span>
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Controls                                                           */
/* ------------------------------------------------------------------ */

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
  tone = 'active',
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  description?: string
  disabled?: boolean
  tone?: Tone
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'group flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left transition-colors',
        disabled ? 'cursor-not-allowed opacity-40' : 'hover:bg-white/[0.05]',
      )}
    >
      <span className="min-w-0">
        <span className="block truncate text-[12px] font-medium text-ink/90">{label}</span>
        {description ? <span className="block truncate text-[10px] text-muted/70">{description}</span> : null}
      </span>
      <span
        className={cn(
          'relative h-[18px] w-[32px] shrink-0 rounded-full border transition-colors',
          checked ? cn(TONE_STYLES[tone].bg, TONE_STYLES[tone].border) : 'border-white/12 bg-white/[0.06]',
        )}
      >
        <span
          className={cn(
            'absolute top-[2px] h-[12px] w-[12px] rounded-full transition-all duration-200',
            checked ? cn('left-[16px]', TONE_STYLES[tone].dot) : 'left-[2px] bg-muted/70',
          )}
        />
      </span>
    </button>
  )
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  size = 'sm',
  className,
}: {
  options: { value: T; label: ReactNode; title?: string }[]
  value: T
  onChange: (value: T) => void
  size?: 'xs' | 'sm'
  className?: string
}) {
  return (
    <div
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg border border-white/10 bg-white/[0.03] p-0.5',
        className,
      )}
      role="group"
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={String(option.value)}
            type="button"
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-[6px] font-medium transition-colors',
              size === 'xs' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]',
              active ? 'bg-cyan/15 text-cyan' : 'text-muted hover:text-ink',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Data display                                                       */
/* ------------------------------------------------------------------ */

export function Meter({
  value,
  tone = 'active',
  height = 4,
  className,
}: {
  value: number
  tone?: Tone
  height?: number
  className?: string
}) {
  const clamped = Math.max(0, Math.min(100, value))
  return (
    <div
      className={cn('w-full overflow-hidden rounded-full bg-white/[0.07]', className)}
      style={{ height }}
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-500', TONE_STYLES[tone].dot)}
        style={{ width: `${clamped}%` }}
      />
    </div>
  )
}

export function KeyValue({
  label,
  value,
  mono = true,
  tone,
}: {
  label: string
  value: ReactNode
  mono?: boolean
  tone?: Tone
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-[5px]">
      <span className="text-[11px] text-muted">{label}</span>
      <span
        className={cn(
          'text-right text-[11.5px] font-medium text-ink',
          mono && 'font-mono tabular-nums',
          tone && TONE_STYLES[tone].text,
        )}
      >
        {value}
      </span>
    </div>
  )
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-8 text-center">
      <div className="grid h-10 w-10 place-items-center rounded-lg border border-white/10 bg-white/[0.03]">
        <Icon className="h-4 w-4 text-muted" strokeWidth={1.8} />
      </div>
      <p className="text-[12.5px] font-medium text-ink">{title}</p>
      <p className="max-w-[260px] text-[11.5px] leading-relaxed text-muted">{description}</p>
      {action}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Popover                                                            */
/* ------------------------------------------------------------------ */

export function Popover({
  trigger,
  children,
  align = 'end',
  width = 320,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode
  children: (props: { close: () => void }) => ReactNode
  align?: 'start' | 'end'
  width?: number
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      {trigger({ open, toggle: () => setOpen((v) => !v) })}
      <AnimatePresence>
        {open ? (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden />
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              style={{ width }}
              className={cn(
                'absolute top-[calc(100%+8px)] z-50 overflow-hidden rounded-xl border border-white/10 bg-[#0a1925] shadow-2xl',
                align === 'end' ? 'right-0' : 'left-0',
              )}
            >
              {children({ close: () => setOpen(false) })}
            </motion.div>
          </>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Misc                                                               */
/* ------------------------------------------------------------------ */

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-white/12 bg-white/[0.06] px-1.5 py-0.5 font-mono text-[10px] text-muted">
      {children}
    </kbd>
  )
}

export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <span className="hud-label">{children}</span>
      <span className="h-px flex-1 bg-white/[0.06]" />
    </div>
  )
}
