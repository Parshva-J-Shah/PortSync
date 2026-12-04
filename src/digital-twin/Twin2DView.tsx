import { PortMap } from '@/digital-twin/PortMap'
import { usePortStore } from '@/store/usePortStore'
import { MousePointer2 } from 'lucide-react'

export function Twin2DView() {
  const focusObject = usePortStore((s) => s.focusObject)

  return (
    <div className="h-full w-full bg-[#040b12] px-4 pb-[86px] pt-[76px]">
      <div className="panel relative h-full w-full overflow-hidden">
        <div className="grid-bg absolute inset-0 opacity-40" />
        <div className="absolute inset-0 p-4">
          <PortMap
            variant="full"
            onSelect={(kind, id) => focusObject({ kind, id })}
          />
        </div>
        <div className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded-lg border border-white/10 bg-[#04121c]/85 px-2.5 py-1.5">
          <MousePointer2 className="h-3.5 w-3.5 text-cyan" strokeWidth={2} />
          <span className="text-[10.5px] text-ink/90">Operational map · click a marker to inspect</span>
        </div>
        <div className="pointer-events-none absolute bottom-3 right-4 font-mono text-[9px] uppercase tracking-[0.16em] text-muted/60">
          Simulated · schematic
        </div>
      </div>
    </div>
  )
}
