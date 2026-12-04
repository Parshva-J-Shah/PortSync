import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertTriangle, X } from 'lucide-react'
import { Button, Meter, TONE_STYLES } from '@/components/ui/Primitives'
import type { Tone } from '@/simulation/model'
import { cn } from '@/utils/math'

/* ------------------------------------------------------------------ */
/* Score presentation                                                 */
/* ------------------------------------------------------------------ */

export function scoreTone(score: number): Tone {
  if (score >= 75) return 'positive'
  if (score >= 55) return 'active'
  if (score >= 35) return 'warning'
  return 'critical'
}

export function ScoreBadge({
  score,
  size = 13,
  className,
}: {
  score: number
  size?: number
  className?: string
}) {
  const tone = scoreTone(score)
  return (
    <div className={cn('inline-flex items-baseline gap-1', className)}>
      <span
        className={cn('font-mono font-semibold tabular-nums', TONE_STYLES[tone].text)}
        style={{ fontSize: size }}
      >
        {score}
      </span>
      <span className="font-mono text-[9px] text-muted/60">/100</span>
    </div>
  )
}

export function ScoreBar({ score, className }: { score: number; className?: string }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Meter value={score} tone={scoreTone(score)} height={5} className="flex-1" />
      <ScoreBadge score={score} size={11} />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Confirmation dialog                                                */
/* ------------------------------------------------------------------ */

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'active',
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  tone?: Tone
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
  children?: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[90] flex items-end justify-center bg-[#040b12]/80 p-3 backdrop-blur-sm sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.99 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="w-full max-w-[460px] overflow-hidden rounded-xl border border-white/12 bg-[#0a1925] shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold text-ink">{title}</p>
                {description ? (
                  <p className="mt-1 text-[11px] leading-relaxed text-muted">{description}</p>
                ) : null}
              </div>
              <button
                onClick={onCancel}
                aria-label="Close dialog"
                className="rounded-md p-1 text-muted transition-colors hover:bg-white/[0.06] hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {children ? <div className="px-4 py-3 text-[11.5px] text-muted">{children}</div> : null}
            <div className="flex items-center justify-end gap-2 border-t border-white/[0.07] px-4 py-3">
              <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
                {cancelLabel}
              </Button>
              <Button
                size="sm"
                variant={tone === 'critical' ? 'danger' : tone === 'warning' ? 'secondary' : 'primary'}
                onClick={onConfirm}
                disabled={busy}
              >
                {busy ? 'Applying…' : confirmLabel}
              </Button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/* ------------------------------------------------------------------ */
/* Small building blocks                                              */
/* ------------------------------------------------------------------ */

export function Callout({
  tone = 'warning',
  title,
  children,
  className,
}: {
  tone?: Tone
  title: string
  children: ReactNode
  className?: string
}) {
  const styles = TONE_STYLES[tone]
  return (
    <div className={cn('rounded-lg border px-3 py-2', styles.border, styles.bg, className)}>
      <div className="flex items-center gap-1.5">
        <AlertTriangle className={cn('h-3 w-3', styles.text)} strokeWidth={2} />
        <p className={cn('text-[10px] font-semibold uppercase tracking-[0.14em]', styles.text)}>{title}</p>
      </div>
      <div className="mt-1 text-[10.5px] leading-relaxed text-muted">{children}</div>
    </div>
  )
}

export function StatRow({
  label,
  value,
  tone = 'inactive',
}: {
  label: string
  value: ReactNode
  tone?: Tone
}) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-[3px]">
      <span className="text-[10.5px] text-muted">{label}</span>
      <span className={cn('font-mono text-[11px] tabular-nums', TONE_STYLES[tone].text)}>{value}</span>
    </div>
  )
}

export function ConstraintRow({
  label,
  detail,
  ok,
}: {
  label: string
  detail: string
  ok: boolean
}) {
  return (
    <div className="flex gap-2 py-1">
      <span
        className={cn(
          'mt-[5px] h-1.5 w-1.5 shrink-0 rounded-full',
          ok ? 'bg-positive' : 'bg-amber',
        )}
      />
      <div className="min-w-0">
        <p className="text-[10.5px] font-medium text-ink/85">{label}</p>
        <p className="text-[10px] leading-snug text-muted/75">{detail}</p>
      </div>
    </div>
  )
}

/** Section heading used across the intelligence workspaces. */
export function IntelHeading({
  eyebrow,
  title,
  right,
}: {
  eyebrow: string
  title: string
  right?: ReactNode
}) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div>
        <p className="hud-label">{eyebrow}</p>
        <h2 className="mt-0.5 text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  )
}
