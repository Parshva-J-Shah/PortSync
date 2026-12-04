import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  CircleCheck,
  CircleDashed,
  Compass,
  Construction,
  Container as ContainerIcon,
  Gauge,
  Info,
  Layers,
  Network,
  Route,
  ShieldCheck,
  Ship,
  Sparkles,
  TrainFront,
  Truck,
  Warehouse,
  Workflow,
} from 'lucide-react'
import { IntroScene } from '@/components/landing/IntroScene'
import { BrandMark } from '@/components/Brand'
import { Badge, Button, Chip, SectionLabel } from '@/components/ui/Primitives'
import { PortMap } from '@/digital-twin/PortMap'
import { usePortStore } from '@/store/usePortStore'
import { scenarioLabel } from '@/simulation/scenario'
import { cn } from '@/utils/math'

const CAPABILITIES = [
  {
    icon: Layers,
    title: 'State-driven digital twin',
    body: 'Every vessel, gantry, tractor and stack is an object in one simulation. The 3D scene reads that state — it never invents its own motion.',
    live: true,
    phase: 'In build',
  },
  {
    icon: Compass,
    title: 'Inspection at object level',
    body: 'Search the port, follow a vessel, focus a berth, read assignment, workload and next task for any resource in the scene.',
    live: true,
    phase: 'In build',
  },
  {
    icon: Gauge,
    title: 'Deterministic simulation core',
    body: 'A seeded operational model drives vessel schedules, hoist cycles and vehicle loops. Pause freezes operations; reset restores the same frame.',
    live: true,
    phase: 'In build',
  },
  {
    icon: Network,
    title: 'Explainable allocation',
    body: 'Eligibility filters, then a weighted score across availability, distance, health, workload and priority — with the factor breakdown shown.',
    live: true,
    phase: 'In build',
  },
  {
    icon: ShieldCheck,
    title: 'Disruption recovery',
    body: 'Trigger a gantry failure or late arrival, watch the dependency ripple, then inspect advisory or automatic recovery with manual override protection.',
    live: true,
    phase: 'In build',
  },
  {
    icon: Route,
    title: 'Race view',
    body: 'Run first-come-first-served and PortSync policies against the same seed, same arrivals, same disruptions, and compare modelled outcomes.',
    live: true,
    phase: 'In build',
  },
]

const WORKFLOW = [
  { icon: Ship, title: 'Ship arrival', detail: 'Berth request and ETA enter the pool' },
  { icon: Compass, title: 'Dock allocation', detail: 'Berth compatibility and window' },
  { icon: Construction, title: 'Crane assignment', detail: 'Gantry eligibility and work window' },
  { icon: Truck, title: 'Vehicle allocation', detail: 'Tractor, distance and fuel' },
  { icon: Workflow, title: 'Driver assignment', detail: 'Duty status and shift' },
  { icon: ContainerIcon, title: 'Container loading', detail: 'Hoist cycle and slot plan' },
  { icon: Warehouse, title: 'Yard & warehouse', detail: 'Capacity, zones, dwell' },
  { icon: TrainFront, title: 'Rail / road dispatch', detail: 'Deadline and outbound mode' },
]

const PHASES = [
  { phase: 'Phase 1', title: 'Foundation', detail: 'Design system, routing, store, seeded scenario, responsive shell.', state: 'done' },
  { phase: 'Phase 2', title: '3D digital twin', detail: 'State-driven port, cameras, layers, inspection, 2D fallback.', state: 'done' },
  { phase: 'Phase 3', title: 'Command centre', detail: 'KPI band, charts, alerts, activity and allocation feed.', state: 'done' },
  { phase: 'Phase 4', title: 'Workflows', detail: 'Ships & docks, resource rosters, container tracking, shed dispatch.', state: 'done' },
  { phase: 'Phase 5', title: 'Intelligence', detail: 'Weighted allocation, explain-why, weight tuning.', state: 'done' },
  { phase: 'Phase 6', title: 'Recovery', detail: 'What-if lab, reallocation, delay ripple.', state: 'done' },
  { phase: 'Phase 7', title: 'Full-stack & proof', detail: 'Race view, multi-seed evaluation, FastAPI/SimPy backend.', state: 'done' },
]

const FADE = {
  initial: { opacity: 0, y: 14 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: '-80px' },
}

function HeroHeader({ scrolled }: { scrolled: boolean }) {
  return (
    <header
      className={cn(
        'sticky top-0 z-40 transition-all duration-300',
        scrolled ? 'border-b border-white/[0.07] bg-[#050f18]/92 backdrop-blur-xl' : 'border-b border-transparent',
      )}
    >
      <div className="mx-auto flex h-16 max-w-[1240px] items-center justify-between px-5">
        <Link to="/" className="flex items-center gap-2.5">
          <BrandMark size={30} />
          <div className="leading-none">
            <div className="text-[15px] font-semibold tracking-[0.01em]">
              Port<span className="text-cyan">Sync</span>
            </div>
            <div className="mt-1 hidden text-[8px] uppercase tracking-[0.24em] text-muted/70 sm:block">
              Port intelligence
            </div>
          </div>
        </Link>

        <nav className="hidden items-center gap-6 md:flex">
          <a href="#platform" className="text-[12px] text-muted transition-colors hover:text-ink">
            Platform
          </a>
          <a href="#workflow" className="text-[12px] text-muted transition-colors hover:text-ink">
            Workflow
          </a>
          <a href="#contribution" className="text-[12px] text-muted transition-colors hover:text-ink">
            Contribution
          </a>
          <a href="#build" className="text-[12px] text-muted transition-colors hover:text-ink">
            Build status
          </a>
        </nav>

        <div className="flex items-center gap-2">
          <span className="hidden items-center gap-1.5 rounded-md border border-amber/25 bg-amber/[0.07] px-2 py-1 font-mono text-[9px] uppercase tracking-[0.12em] text-amber/90 sm:flex">
            <span className="h-1 w-1 animate-pulse rounded-full bg-amber" />
            Simulated
          </span>
          <Link to="/digital-twin">
            <Button variant="primary" size="sm" iconRight={ArrowRight}>
              Enter twin
            </Button>
          </Link>
        </div>
      </div>
    </header>
  )
}

export default function LandingPage() {
  const [scrolled, setScrolled] = useState(false)
  const [skip, setSkip] = useState(0)
  const [introDone, setIntroDone] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const setView = usePortStore((s) => s.setView)

  const onScroll = () => {
    const top = scrollRef.current?.scrollTop ?? 0
    setScrolled(top > 24)
  }

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="h-full overflow-y-auto overflow-x-hidden bg-navy text-ink scroll-thin"
    >
      <HeroHeader scrolled={scrolled} />

      {/* ---------------------------------------------------------------- */}
      {/* HERO                                                             */}
      {/* ---------------------------------------------------------------- */}
      <section className="relative isolate overflow-hidden">
        <div className="absolute inset-0 z-0">
          <IntroScene skip={skip} />
        </div>
        <div className="pointer-events-none absolute inset-0 z-[1] bg-gradient-to-r from-[#040b12]/94 via-[#040b12]/58 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 top-0 z-[1] h-24 bg-gradient-to-b from-[#040b12]/85 to-transparent" />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-64 bg-gradient-to-t from-[#071421] via-[#071421]/75 to-transparent" />
        <div className="grid-bg pointer-events-none absolute inset-0 z-[1] opacity-[0.35] radial-fade" />

        <div className="relative z-10 mx-auto flex min-h-[88vh] max-w-[1240px] flex-col justify-center px-5 pb-20 pt-10">
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
            className="flex flex-wrap items-center gap-2"
          >
            <span className="label-chip border-cyan/25 bg-cyan/[0.07] text-cyan/90">
              NavUtkarsh × Leo Hackathon 2026
            </span>
            <span className="label-chip">Problem Statement 2 · GOES Port</span>
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 22 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.85, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
            className="mt-6 max-w-[15ch] text-[clamp(32px,5.6vw,66px)] font-semibold leading-[0.98] tracking-[-0.03em]"
          >
            The future of port operations is{' '}
            <span className="text-gradient-cyan">synchronized.</span>
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="mt-5 max-w-[560px] text-[13.5px] leading-relaxed text-muted sm:text-[14.5px]"
          >
            An intelligent digital twin connecting ships, cranes, vehicles and cargo through real-time
            visibility and adaptive resource optimization.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, delay: 0.34 }}
            className="mt-7 flex flex-wrap items-center gap-2.5"
          >
            <Link to="/command-center">
              <Button size="lg" variant="primary" iconRight={ArrowRight}>
                Enter Command Center
              </Button>
            </Link>
            <Link to="/digital-twin" onClick={() => setView('3d')}>
              <Button size="lg" variant="secondary" icon={Compass}>
                Explore Digital Twin
              </Button>
            </Link>
          </motion.div>

          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.8, delay: 0.5 }}
            className="mt-9 flex flex-wrap items-center gap-x-5 gap-y-2 text-[10.5px] text-muted/80"
          >
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-positive" /> Live 3D twin · 4 berths · 8 STS gantries
            </span>
            <span className="flex items-center gap-1.5">
              <Boxes className="h-3 w-3" strokeWidth={2} /> {scenarioLabel()} · deterministic scenario
            </span>
            <span className="flex items-center gap-1.5">
              <Info className="h-3 w-3" strokeWidth={2} /> Simulated operations — not a live port feed
            </span>
          </motion.div>
        </div>

        {!introDone ? (
          <button
            onClick={() => {
              setSkip(1)
              setIntroDone(true)
            }}
            className="absolute bottom-6 right-5 z-20 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#04121c]/70 px-3 py-1.5 text-[10.5px] text-muted backdrop-blur-md transition-colors hover:border-cyan/30 hover:text-cyan"
          >
            <Sparkles className="h-3 w-3" /> Skip intro
          </button>
        ) : (
          <button
            onClick={() => {
              setSkip(0)
              setIntroDone(false)
            }}
            className="absolute bottom-6 right-5 z-20 inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#04121c]/70 px-3 py-1.5 text-[10.5px] text-muted backdrop-blur-md transition-colors hover:border-cyan/30 hover:text-cyan"
          >
            Replay intro
          </button>
        )}
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* PROBLEM                                                          */}
      {/* ---------------------------------------------------------------- */}
      <section id="platform" className="relative border-t border-white/[0.06] py-16 md:py-20">
        <div className="mx-auto max-w-[1240px] px-5">
          <motion.div {...FADE} transition={{ duration: 0.6 }} className="max-w-[720px]">
            <span className="hud-label">The operational problem</span>
            <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
              Ports rarely fail because of one bad decision. They fail because nine systems cannot see each other.
            </h2>
            <p className="mt-4 max-w-[620px] text-[13px] leading-relaxed text-muted">
              Berths, gantries, tractors, drivers, cargo, yard space and dispatch windows are planned in separate
              tools with separate clocks. A delayed vessel silently strands a crane. A failed gantry quietly congests
              a yard two hours later. Nobody sees the chain until it is expensive.
            </p>
          </motion.div>

          <div className="mt-8 grid gap-3.5 md:grid-cols-3">
            {[
              {
                n: '01',
                title: 'Fragmented allocation',
                body: 'Each resource class is assigned on its own spreadsheet or terminal. Conflicts surface as waiting time rather than as a decision anyone can inspect.',
              },
              {
                n: '02',
                title: 'Invisible idle capacity',
                body: 'A healthy gantry with a light workload can sit idle while a neighbouring berth queues, because neither team can see the other’s queue.',
              },
              {
                n: '03',
                title: 'No recovery path',
                body: 'When a resource fails, replanning happens in phone calls. The downstream impact on trucks, containers and rail dispatch is discovered hours later.',
              },
            ].map((item) => (
              <motion.div
                key={item.n}
                {...FADE}
                transition={{ duration: 0.5, delay: 0.05 }}
                className="panel relative overflow-hidden p-5"
              >
                <div className="absolute inset-x-0 top-0 h-px hairline-top" />
                <span className="font-mono text-[10px] tracking-[0.16em] text-cyan/70">{item.n}</span>
                <h3 className="mt-2 text-[14px] font-semibold">{item.title}</h3>
                <p className="mt-2 text-[12px] leading-relaxed text-muted">{item.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* CAPABILITIES                                                     */}
      {/* ---------------------------------------------------------------- */}
      <section className="border-t border-white/[0.06] bg-[#06121b]/60 py-16 md:py-20">
        <div className="mx-auto max-w-[1240px] px-5">
          <motion.div {...FADE} transition={{ duration: 0.6 }} className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-[640px]">
              <span className="hud-label">Platform</span>
              <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
                One operating picture, from approach channel to rail dispatch.
              </h2>
            </div>
            <p className="max-w-[300px] text-[11.5px] leading-relaxed text-muted">
              Capabilities marked <span className="text-positive">in build</span> are running in this application
              today. The rest are scheduled phases, tracked openly.
            </p>
          </motion.div>

          <div className="mt-8 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {CAPABILITIES.map((cap, i) => (
              <motion.div
                key={cap.title}
                {...FADE}
                transition={{ duration: 0.5, delay: i * 0.04 }}
                className="group panel relative overflow-hidden p-5 transition-colors hover:border-cyan/20"
              >
                <div className="flex items-start justify-between">
                  <span className="grid h-9 w-9 place-items-center rounded-lg border border-white/10 bg-white/[0.04]">
                    <cap.icon className="h-4 w-4 text-cyan/90" strokeWidth={1.8} />
                  </span>
                  {cap.live ? (
                    <Badge tone="positive" className="text-[9px]">
                      In build
                    </Badge>
                  ) : (
                    <Badge tone="inactive" className="text-[9px]">
                      {cap.phase}
                    </Badge>
                  )}
                </div>
                <h3 className="mt-3.5 text-[13.5px] font-semibold">{cap.title}</h3>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{cap.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* WORKFLOW                                                         */}
      {/* ---------------------------------------------------------------- */}
      <section id="workflow" className="border-t border-white/[0.06] py-16 md:py-20">
        <div className="mx-auto max-w-[1240px] px-5">
          <motion.div {...FADE} transition={{ duration: 0.6 }} className="max-w-[700px]">
            <span className="hud-label">Operational workflow</span>
            <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
              The chain PortSync models end to end.
            </h2>
            <p className="mt-4 text-[13px] leading-relaxed text-muted">
              Every step below is an object with state, an owner and a next task inside the twin. A delay at any node
              is traceable forward through the chain.
            </p>
          </motion.div>

          <div className="mt-9 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {WORKFLOW.map((step, i) => (
              <motion.div
                key={step.title}
                {...FADE}
                transition={{ duration: 0.45, delay: i * 0.035 }}
                className="relative rounded-xl border border-white/[0.07] bg-white/[0.025] p-3.5"
              >
                <div className="flex items-center justify-between">
                  <step.icon className="h-4 w-4 text-cyan/80" strokeWidth={1.8} />
                  <span className="font-mono text-[9px] tracking-[0.16em] text-muted/50">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                </div>
                <p className="mt-2.5 text-[12px] font-medium text-ink">{step.title}</p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted/80">{step.detail}</p>
                {i < WORKFLOW.length - 1 ? (
                  <ArrowRight className="absolute -right-[7px] top-1/2 hidden h-3 w-3 -translate-y-1/2 text-white/15 lg:block" />
                ) : null}
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* TWIN PREVIEW                                                     */}
      {/* ---------------------------------------------------------------- */}
      <section id="twin" className="border-t border-white/[0.06] bg-[#06121b]/60 py-16 md:py-20">
        <div className="mx-auto grid max-w-[1240px] gap-8 px-5 lg:grid-cols-[1.05fr_0.95fr] lg:items-center">
          <motion.div {...FADE} transition={{ duration: 0.6 }}>
            <span className="hud-label">Digital twin</span>
            <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
              See every move before it becomes a problem.
            </h2>
            <p className="mt-4 text-[13px] leading-relaxed text-muted">
              The twin is not a decorative animation. Vessels run the approach channel to their allocated berth,
              gantries execute hoist cycles over the deck, tractors follow the terminal road loop, and a failed
              gantry stops moving while its partner keeps working.
            </p>
            <ul className="mt-5 space-y-2.5">
              {[
                'Orbit, zoom and pan a full port scene with camera presets and object follow.',
                'Click any vessel, gantry, vehicle, berth or warehouse for live state and next task.',
                'Toggle operational layers, search the port, and drop to a 2D map if the GPU is weak.',
                'Pause the simulation and every operational movement freezes with it.',
              ].map((line) => (
                <li key={line} className="flex gap-2 text-[12px] leading-relaxed text-muted">
                  <CircleCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan/70" strokeWidth={2} />
                  {line}
                </li>
              ))}
            </ul>
            <div className="mt-6 flex flex-wrap gap-2.5">
              <Link to="/digital-twin">
                <Button variant="primary" size="md" iconRight={ArrowUpRight}>
                  Open Digital Twin
                </Button>
              </Link>
              <Link to="/digital-twin">
                <Button variant="secondary" size="md" icon={Compass}>
                  View live port
                </Button>
              </Link>
            </div>
          </motion.div>

          <motion.div {...FADE} transition={{ duration: 0.6, delay: 0.1 }} className="panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="relative flex h-1.5 w-1.5">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-positive opacity-70" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-positive" />
                </span>
                <span className="hud-label">Live state snapshot</span>
              </div>
              <Chip>{scenarioLabel()}</Chip>
            </div>
            <div className="relative aspect-[340/230] w-full bg-[#061520]">
              <div className="absolute inset-0 p-2">
                <PortMap variant="full" />
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-white/[0.07] px-4 py-2">
              <span className="text-[10px] text-muted/70">
                Schematic, not to scale. Enter the twin to inspect objects.
              </span>
              <Link to="/digital-twin" className="text-[10.5px] font-medium text-cyan hover:underline">
                Open
              </Link>
            </div>
          </motion.div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* CONTRIBUTION                                                     */}
      {/* ---------------------------------------------------------------- */}
      <section id="contribution" className="border-t border-white/[0.06] py-16 md:py-20">
        <div className="mx-auto max-w-[1240px] px-5">
          <motion.div {...FADE} transition={{ duration: 0.6 }} className="max-w-[760px]">
            <span className="hud-label">Contribution, stated precisely</span>
            <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
              A prototype contribution — not a claim of global novelty.
            </h2>
            <blockquote className="mt-6 rounded-xl border-l-2 border-cyan/60 bg-cyan/[0.04] px-5 py-4 text-[13px] leading-relaxed text-ink/90">
              PortSync combines end-to-end port resource coordination, explainable heuristic allocation, disruption
              recovery and controlled simulation-based performance comparison in one lightweight digital twin
              prototype.
            </blockquote>
          </motion.div>

          <div className="mt-7 grid gap-3.5 md:grid-cols-3">
            {[
              {
                title: 'What it combines',
                body: 'One object model spanning vessels, berths, gantries, tractors, drivers, containers, yard and rail — with a single simulated clock.',
              },
              {
                title: 'What it does not claim',
                body: 'No assertion of mathematical optimality, and no claim that no other platform handles disruptions. The heuristic is weighted, transparent and explicit about its bounds.',
              },
              {
                title: 'How performance is judged',
                body: 'Only by differences measured inside the same seeded simulation, against the same arrivals and disruptions. No external benchmark numbers are cited.',
              },
            ].map((item) => (
              <motion.div key={item.title} {...FADE} transition={{ duration: 0.5 }} className="rounded-xl border border-white/[0.07] p-4">
                <h3 className="text-[12.5px] font-semibold text-ink">{item.title}</h3>
                <p className="mt-1.5 text-[11.5px] leading-relaxed text-muted">{item.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* BUILD STATUS                                                     */}
      {/* ---------------------------------------------------------------- */}
      <section id="build" className="border-t border-white/[0.06] bg-[#06121b]/60 py-16 md:py-20">
        <div className="mx-auto max-w-[1240px] px-5">
          <motion.div {...FADE} transition={{ duration: 0.6 }} className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <span className="hud-label">Build status</span>
              <h2 className="mt-3 text-[clamp(22px,3.2vw,34px)] font-semibold leading-tight tracking-[-0.02em]">
                Shipped phases, not screenshots of them.
              </h2>
            </div>
            <Chip>v1.0.0 · Full-Stack Ready</Chip>
          </motion.div>

          <div className="mt-8 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {PHASES.map((phase) => (
              <motion.div
                key={phase.phase}
                {...FADE}
                transition={{ duration: 0.45 }}
                className={cn(
                  'relative overflow-hidden rounded-xl border p-4',
                  phase.state === 'done'
                    ? 'border-positive/25 bg-positive/[0.045]'
                    : phase.state === 'next'
                      ? 'border-amber/25 bg-amber/[0.04]'
                      : 'border-white/[0.07] bg-white/[0.02]',
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted/70">{phase.phase}</span>
                  {phase.state === 'done' ? (
                    <CircleCheck className="h-3.5 w-3.5 text-positive" strokeWidth={2} />
                  ) : (
                    <CircleDashed className="h-3.5 w-3.5 text-muted/50" strokeWidth={2} />
                  )}
                </div>
                <p className="mt-2 text-[12.5px] font-semibold text-ink">{phase.title}</p>
                <p className="mt-1 text-[10.5px] leading-relaxed text-muted/85">{phase.detail}</p>
              </motion.div>
            ))}
          </div>

          <div className="mt-6 flex items-start gap-2.5 rounded-xl border border-amber/20 bg-amber/[0.05] p-4">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber/80" strokeWidth={2} />
            <p className="text-[11px] leading-relaxed text-muted">
              <span className="font-medium text-amber/90">Simulation disclaimer. </span>
              Demonstration uses simulated port operations and synthetic resource data. Real-time external port
              integrations are not currently connected, and no result on this page should be read as a measured
              real-world port improvement.
            </p>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* CTA + FOOTER                                                     */}
      {/* ---------------------------------------------------------------- */}
      <section className="relative overflow-hidden border-t border-white/[0.06]">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute inset-0 bg-[radial-gradient(120%_140%_at_15%_-10%,rgba(22,125,173,0.22),transparent_58%)]" />
          <div className="grid-bg absolute inset-0 opacity-40 radial-fade" />
          <div className="absolute -left-24 top-1/2 h-64 w-64 -translate-y-1/2 rounded-full bg-cyan/10 blur-[90px]" />
        </div>
        <div className="relative mx-auto max-w-[1240px] px-5 py-16 md:py-20">
          <span className="hud-label">PortSync</span>
          <h2 className="mt-3 max-w-[680px] text-[clamp(24px,3.6vw,38px)] font-semibold leading-tight tracking-[-0.02em]">
            See every move. Predict every delay. Control every decision.
          </h2>
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link to="/command-center">
              <Button size="lg" variant="primary" iconRight={ArrowRight}>
                Enter Command Center
              </Button>
            </Link>
          </div>
        </div>
      </section>

      <footer className="border-t border-white/[0.06] bg-[#050f18] py-9">
        <div className="mx-auto max-w-[1240px] px-5">
          <div className="flex flex-col gap-6 md:flex-row md:items-start md:justify-between">
            <div className="max-w-[380px]">
              <div className="flex items-center gap-2.5">
                <BrandMark size={26} />
                <span className="text-[13.5px] font-semibold">
                  Port<span className="text-cyan">Sync</span>
                </span>
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-muted/80">
                The self-healing port intelligence system. A digital twin prototype for a GOES port, built for
                NavUtkarsh × Leo Hackathon 2026, Problem Statement 2.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-x-10 gap-y-3 sm:grid-cols-3">
              <div>
                <SectionLabel>Application</SectionLabel>
                <ul className="mt-2 space-y-1.5 text-[11px] text-muted">
                  <li><Link to="/" className="hover:text-ink">Overview</Link></li>
                  <li><Link to="/command-center" className="hover:text-ink">Command centre</Link></li>
                  <li><Link to="/operations" className="hover:text-ink">Operations</Link></li>
                  <li><Link to="/digital-twin" className="hover:text-ink">Digital twin</Link></li>
                  <li><Link to="/intelligence/what-if" className="hover:text-ink">Race view</Link></li>
                </ul>
              </div>
              <div>
                <SectionLabel>Engine</SectionLabel>
                <ul className="mt-2 space-y-1.5 text-[11px] text-muted">
                  <li>React · Three.js · Zustand</li>
                  <li>FastAPI · SimPy · SQLite</li>
                  <li>WebSockets · TypeScript</li>
                  <li>Seeded scenario engine</li>
                </ul>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <SectionLabel>Status</SectionLabel>
                <ul className="mt-2 space-y-1.5 text-[11px] text-muted">
                  <li className="flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-positive" /> Phases 1–7 complete
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span className="h-1.5 w-1.5 rounded-full bg-positive" /> Backend integrated
                  </li>
                  <li className="text-muted/50">Simulated data only</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="mt-8 flex flex-col gap-2 border-t border-white/[0.06] pt-5 text-[10px] text-muted/60 sm:flex-row sm:items-center sm:justify-between">
            <p>
              Demonstration uses simulated port operations and synthetic resource data. Real-time external port
              integrations are not currently connected.
            </p>
            <p className="shrink-0 font-mono uppercase tracking-[0.14em]">Prototype · not for operational use</p>
          </div>
        </div>
      </footer>
    </div>
  )
}
