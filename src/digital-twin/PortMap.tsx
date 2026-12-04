import { useMemo } from 'react'
import { usePortStore } from '@/store/usePortStore'
import { shipPose, truckPose, trainPose, craneTone } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { BERTH_X, WAREHOUSE_X } from '@/simulation/layout'
import { cn } from '@/utils/math'
import type { Tone } from '@/simulation/model'

const TONE_FILL: Record<Tone, string> = {
  positive: '#48D69A',
  active: '#26D9FF',
  warning: '#FFC15C',
  critical: '#FF555F',
  inactive: '#91A5B5',
}

/**
 * Top-down operational map. Used as the twin minimap and as the full 2D
 * fallback view — same data source, same coordinates.
 */
export function PortMap({
  className,
  variant = 'mini',
  onSelect,
}: {
  className?: string
  variant?: 'mini' | 'full'
  onSelect?: (kind: 'ship' | 'truck' | 'crane', id: string) => void
}) {
  const ships = usePortStore((s) => s.ships)
  const trucks = usePortStore((s) => s.trucks)
  const cranes = usePortStore((s) => s.cranes)
  const train = usePortStore((s) => s.train)

  const W = 340
  const H = 230
  const xMin = -380
  const xMax = 380
  const zMin = -240
  const zMax = 390
  const sx = (x: number) => ((x - xMin) / (xMax - xMin)) * W
  const sz = (z: number) => ((z - zMin) / (zMax - zMin)) * H

  const liveShips = useMemo(
    () =>
      ships
        .filter((s) => s.status !== 'Scheduled' || s.berthId)
        .map((ship) => {
          const pose = shipPose(ship, simClock.t)
          return { ship, pose }
        }),
    [ships],
  )

  const liveTrucks = useMemo(
    () =>
      trucks.map((truck) => {
        const pose = truckPose(truck, simClock.t)
        return { truck, pose }
      }),
    [trucks],
  )

  const trainPoseNow = trainPose(train.offset, train.speedFactor, simClock.t)

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className={cn('h-full w-full', className)}
      role="img"
      aria-label="Top-down port operational map"
    >
      <defs>
        <linearGradient id="pm-water" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#061520" />
          <stop offset="100%" stopColor="#0a2331" />
        </linearGradient>
      </defs>

      <rect width={W} height={H} fill="url(#pm-water)" />
      <rect
        x={0}
        y={sz(46)}
        width={W}
        height={H - sz(46)}
        fill="#101c25"
        stroke="rgba(145,165,181,0.14)"
        strokeWidth={0.6}
      />

      {/* Quay band */}
      <rect x={0} y={sz(0)} width={W} height={sz(46) - sz(0)} fill="#1a2a35" />
      <line x1={0} y1={sz(0)} x2={W} y2={sz(0)} stroke="#26D9FF" strokeOpacity={0.35} strokeWidth={0.8} />

      {/* Berth ticks */}
      {Object.entries(BERTH_X).map(([id, x]) => (
        <g key={id}>
          <line
            x1={sx(x)}
            y1={sz(0)}
            x2={sx(x)}
            y2={sz(46)}
            stroke="#26D9FF"
            strokeOpacity={0.16}
            strokeWidth={0.6}
            strokeDasharray="2 2"
          />
          <text x={sx(x) + 2} y={sz(46) - 2} fill="#5f7d8e" fontSize={5} fontFamily="monospace">
            {id}
          </text>
        </g>
      ))}

      {/* Yard blocks */}
      {[
        [-292, -152],
        [-142, 2],
        [12, 152],
        [162, 292],
      ].map(([x0, x1], i) => (
        <rect
          key={i}
          x={sx(x0)}
          y={sz(80)}
          width={sx(x1) - sx(x0)}
          height={sz(132) - sz(80)}
          fill="#1b2830"
          stroke="rgba(38,217,255,0.1)"
          strokeWidth={0.5}
        />
      ))}
      <rect
        x={sx(-292)}
        y={sz(150)}
        width={sx(292) - sx(-292)}
        height={sz(204) - sz(150)}
        fill="#1b2830"
        stroke="rgba(38,217,255,0.1)"
        strokeWidth={0.5}
      />

      {/* Warehouses */}
      {WAREHOUSE_X.map((x, i) => (
        <rect
          key={i}
          x={sx(x) - 26}
          y={sz(218)}
          width={52}
          height={sz(258) - sz(218)}
          fill="#243743"
          stroke="rgba(145,165,181,0.25)"
          strokeWidth={0.5}
        />
      ))}

      {/* Rail */}
      <line x1={0} y1={sz(348)} x2={W} y2={sz(348)} stroke="#5c7483" strokeWidth={0.8} strokeDasharray="4 2" />
      <rect x={sx(trainPoseNow.x) - 16} y={sz(348) - 2} width={32} height={4} fill="#7c8f9c" rx={1} />

      {/* Cranes */}
      {cranes.map((crane) => {
        const tone = craneTone(crane)
        return (
          <rect
            key={crane.id}
            x={sx(crane.x) - 2}
            y={sz(24) - 2}
            width={4}
            height={4}
            fill={TONE_FILL[tone]}
            onClick={() => onSelect?.('crane', crane.id)}
            style={{ cursor: onSelect ? 'pointer' : 'default' }}
          />
        )
      })}

      {/* Trucks */}
      {liveTrucks.map(({ truck, pose }) => (
        <circle
          key={truck.id}
          cx={sx(pose.x)}
          cy={sz(pose.z)}
          r={1.3}
          fill={truck.maintenance ? '#FF555F' : '#b9d5e4'}
          fillOpacity={0.85}
          onClick={() => onSelect?.('truck', truck.id)}
          style={{ cursor: onSelect ? 'pointer' : 'default' }}
        />
      ))}

      {/* Ships */}
      {liveShips.map(({ ship, pose }) => {
        const tone = ship.delayed ? 'warning' : ship.status === 'Completed' ? 'inactive' : 'active'
        return (
          <g
            key={ship.id}
            transform={`translate(${sx(pose.x)} ${sz(pose.z)}) rotate(${(-pose.heading * 180) / Math.PI})`}
            onClick={() => onSelect?.('ship', ship.id)}
            style={{ cursor: onSelect ? 'pointer' : 'default' }}
          >
            <rect x={-6} y={-1.6} width={12} height={3.2} rx={1} fill={TONE_FILL[tone as Tone]} fillOpacity={0.85} />
          </g>
        )
      })}

      {/* Water label */}
      <text x={6} y={10} fill="#41627a" fontSize={5} fontFamily="monospace" letterSpacing={0.6}>
        APPROACH CHANNEL
      </text>
      {variant === 'full' ? (
        <>
          <text x={W - 6} y={H - 6} fill="#41627a" fontSize={5} fontFamily="monospace" textAnchor="end">
            NOT TO SCALE · SIMULATED
          </text>
          <text x={sx(0)} y={sz(320)} fill="#41627a" fontSize={5} fontFamily="monospace" textAnchor="middle">
            RAIL TERMINAL
          </text>
        </>
      ) : null}
    </svg>
  )
}
