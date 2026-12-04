import { useId } from 'react'
import { cn } from '@/utils/math'

export function BrandMark({ className, size = 32 }: { className?: string; size?: number }) {
  const gid = useId().replace(/[:]/g, '')
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={cn('shrink-0', className)}
      aria-hidden
    >
      <defs>
        <linearGradient id={`ps-g-${gid}`} x1="4" y1="4" x2="28" y2="30" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7DEBFF" />
          <stop offset="0.55" stopColor="#26D9FF" />
          <stop offset="1" stopColor="#167DAD" />
        </linearGradient>
        <radialGradient id={`ps-r-${gid}`} cx="0" cy="0" r="1" gradientTransform="translate(16 16) rotate(90) scale(18)">
          <stop stopColor="#26D9FF" stopOpacity="0.22" />
          <stop offset="1" stopColor="#26D9FF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="9.25" fill="#08161F" stroke={`url(#ps-g-${gid})`} strokeOpacity="0.55" strokeWidth="1.5" />
      <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="9.25" fill={`url(#ps-r-${gid})`} />
      <path
        d="M16 7.2a6.3 6.3 0 1 1-4.9 2.4"
        stroke={`url(#ps-g-${gid})`}
        strokeWidth="1.7"
        strokeLinecap="round"
        opacity="0.85"
      />
      <circle cx="16" cy="7.2" r="1.75" fill="#26D9FF" />
      <path
        d="M7.6 20.6c2.8 0 2.8-2.7 5.6-2.7s2.8 2.7 5.6 2.7 2.8-2.7 5.6-2.7"
        stroke={`url(#ps-g-${gid})`}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M9.6 24.4c2.2 0 2.2-1.8 4.3-1.8 2.2 0 2.2 1.8 4.3 1.8s2.1-1.8 4.3-1.8"
        stroke="#91A5B5"
        strokeOpacity="0.55"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function Wordmark({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <BrandMark size={compact ? 28 : 32} />
      <div className="leading-none">
        <div className="flex items-baseline gap-[3px]">
          <span className="text-[15px] font-semibold tracking-[0.02em] text-ink">Port</span>
          <span className="text-[15px] font-semibold tracking-[0.02em] text-cyan">Sync</span>
        </div>
        {!compact ? (
          <div className="mt-1 text-[8.5px] font-medium uppercase tracking-[0.28em] text-muted/70">
            Port Intelligence
          </div>
        ) : null}
      </div>
    </div>
  )
}
