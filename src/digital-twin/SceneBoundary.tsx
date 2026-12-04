import { Component, type ErrorInfo, type ReactNode } from 'react'
import { MonitorX } from 'lucide-react'
import { Button } from '@/components/ui/Primitives'

interface Props {
  children: ReactNode
  onFallback: () => void
}

interface State {
  failed: boolean
}

/**
 * If WebGL is unavailable (or the GPU context is lost) the twin degrades to the
 * 2D operational map instead of showing a blank screen.
 */
export class SceneBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[PortSync] 3D scene failed, switching to 2D fallback', error, info.componentStack)
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#040b12] px-6 text-center">
          <MonitorX className="h-6 w-6 text-amber" strokeWidth={1.7} />
          <p className="text-sm font-medium text-ink">3D rendering is unavailable on this device</p>
          <p className="max-w-[380px] text-xs leading-relaxed text-muted">
            The operational twin is still fully readable in the 2D map. No simulation data is lost.
          </p>
          <Button variant="primary" size="sm" onClick={this.props.onFallback}>
            Open 2D operational map
          </Button>
        </div>
      )
    }
    return this.props.children
  }
}

export function webglAvailable() {
  if (typeof window === 'undefined') return true
  try {
    const canvas = document.createElement('canvas')
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl2') || canvas.getContext('webgl')),
    )
  } catch {
    return false
  }
}
