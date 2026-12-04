import { useCallback, useEffect, useRef, useState } from 'react'
import { X, MousePointer2 } from 'lucide-react'
import { PortScene } from '@/digital-twin/scene/PortScene'
import { SceneBoundary, webglAvailable } from '@/digital-twin/SceneBoundary'
import { Twin2DView } from '@/digital-twin/Twin2DView'
import { TwinHud, FullscreenButton } from '@/digital-twin/panels/TwinHud'
import { LayersPanel } from '@/digital-twin/panels/LayersPanel'
import { ObjectDrawer } from '@/digital-twin/panels/ObjectDrawer'
import { TwinBottomBar } from '@/digital-twin/panels/TwinBottomBar'
import { usePortStore } from '@/store/usePortStore'
import { useBackendStore } from '@/store/useBackendStore'
import { cn } from '@/utils/math'

export default function DigitalTwinPage() {
  const containerRef = useRef<HTMLDivElement>(null)
  const [layersOpen, setLayersOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [webgl] = useState(() => webglAvailable())

  const view = usePortStore((s) => s.view)
  const setView = usePortStore((s) => s.setView)
  const selected = usePortStore((s) => s.selected)
  const select = usePortStore((s) => s.select)
  const toggleRun = usePortStore((s) => s.toggleRun)
  const appMode = useBackendStore((s) => s.appMode)

  useEffect(() => {
    if (appMode === 'connected') {
      void useBackendStore.getState().refreshTwinState()
    }
  }, [appMode])

  const toggleFullscreen = useCallback(() => {
    const node = containerRef.current
    if (!node) return
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else {
      void node.requestFullscreen?.()
    }
  }, [])

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (event.key === 'Escape') {
        if (document.fullscreenElement) return
        select(null)
        setLayersOpen(false)
      }
      if (event.code === 'Space') {
        event.preventDefault()
        const backend = useBackendStore.getState()
        if (backend.appMode === 'connected') {
          const running = usePortStore.getState().mode === 'running'
          void backend.sendControl(running ? 'pause' : 'resume')
        } else if (backend.appMode === 'demo') {
          toggleRun()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [select, toggleRun])

  const show3d = view === '3d' && webgl

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden bg-[#040b12]">
      <div className="absolute inset-0">
        {show3d ? (
          <SceneBoundary onFallback={() => setView('2d')}>
            <PortScene />
          </SceneBoundary>
        ) : (
          <Twin2DView />
        )}
      </div>

      {/* Scrims keep overlay text legible over the scene */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-[#040b12]/85 via-[#040b12]/30 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-[#040b12]/90 via-[#040b12]/40 to-transparent" />

      {/* Top HUD */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-between gap-2 sm:inset-x-4 sm:top-4">
        <TwinHud onOpenLayers={() => setLayersOpen((v) => !v)} layersOpen={layersOpen} />
      </div>

      {/* Left rail */}
      <div
        className={cn(
          'absolute bottom-[92px] left-3 top-[78px] z-30 w-[286px] flex-col sm:left-4',
          layersOpen ? 'flex' : 'hidden lg:flex',
        )}
      >
        <LayersPanel className="flex-1" />
        <button
          onClick={() => setLayersOpen(false)}
          className="absolute -right-2 -top-2 rounded-full border border-white/15 bg-[#04121c] p-1 text-muted lg:hidden"
          aria-label="Close layers panel"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      {layersOpen ? (
        <div
          className="absolute inset-0 z-20 bg-[#040b12]/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setLayersOpen(false)}
          aria-hidden
        />
      ) : null}

      {/* Inspector */}
      <ObjectDrawer />

      {/* Hint */}
      {!selected && !layersOpen ? (
        <div className="pointer-events-none absolute bottom-[104px] left-1/2 z-10 hidden -translate-x-1/2 md:block">
          <div className="flex items-center gap-2 rounded-full border border-white/10 bg-[#04121c]/70 px-3 py-1.5 backdrop-blur-md">
            <MousePointer2 className="h-3 w-3 text-cyan/80" />
            <span className="text-[10.5px] text-muted">
              Click any vessel, gantry or vehicle to inspect · <span className="font-mono text-muted/70">Esc</span> to
              clear · <span className="font-mono text-muted/70">Space</span> to pause
            </span>
          </div>
        </div>
      ) : null}

      {/* Bottom control bar */}
      <div className="pointer-events-none absolute bottom-3 left-3 right-3 z-20 flex items-end gap-2 sm:bottom-4 sm:left-4 sm:right-4">
        <div className="flex-1">
          <TwinBottomBar />
        </div>
        <div className="pointer-events-auto shrink-0 pb-0.5">
          <FullscreenButton onToggle={toggleFullscreen} active={fullscreen} />
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-[92px] right-4 z-10 hidden font-mono text-[8.5px] uppercase tracking-[0.16em] text-muted/40 xl:block">
        Simulated data · not a live port feed
      </div>
    </div>
  )
}
