import { lazy, Suspense, useEffect } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AppShell } from '@/layouts/AppShell'
import { BrandMark } from '@/components/Brand'
import { useBackendStore } from '@/store/useBackendStore'

const LandingPage = lazy(() => import('@/pages/LandingPage'))
const CommandCenterPage = lazy(() => import('@/pages/CommandCenterPage'))
const DigitalTwinPage = lazy(() => import('@/pages/DigitalTwinPage'))
const OperationsPage = lazy(() => import('@/pages/OperationsPage'))
const IntelligencePage = lazy(() => import('@/pages/IntelligencePage'))

function BootScreen() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-[#040b12]">
      <div className="relative">
        <BrandMark size={44} />
        <span className="absolute -inset-3 rounded-2xl border border-cyan/20" />
      </div>
      <div className="text-center">
        <p className="text-[12px] font-medium tracking-[0.18em] text-muted">LOADING PORT STATE</p>
        <p className="mt-1.5 font-mono text-[10px] text-muted/50">initialising twin · seed 20260214</p>
      </div>
      <div className="h-px w-40 overflow-hidden bg-white/10">
        <div className="h-full w-1/2 animate-[shimmer_1.4s_linear_infinite] bg-gradient-to-r from-transparent via-cyan to-transparent" />
      </div>
    </div>
  )
}

export default function App() {
  useEffect(() => {
    void useBackendStore.getState().initAutoConnect()
  }, [])

  return (
    <BrowserRouter>
      <Suspense fallback={<BootScreen />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route element={<AppShell />}>
            <Route path="/command-center" element={<CommandCenterPage />} />
            <Route path="/operations" element={<OperationsPage />} />
            <Route path="/operations/:tab" element={<OperationsPage />} />
            <Route path="/intelligence" element={<IntelligencePage />} />
            <Route path="/intelligence/:tab" element={<IntelligencePage />} />
            <Route path="/digital-twin" element={<DigitalTwinPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
