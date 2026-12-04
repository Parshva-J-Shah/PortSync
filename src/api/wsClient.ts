/**
 * Singleton WebSocket client for `/api/v1/ws/simulation`.
 *
 * Uses the existing backend protocol (`snapshot`, `state_delta`, `heartbeat`,
 * `pong`, `sync`, and domain events via `?incremental=true&events=true`).
 */

import { buildWsUrl, type SimulationStateDto, type TwinPoseBundle } from './contracts'
import type { SimMode } from '@/types'

export type BackendWsMessage =
  | { type: 'snapshot'; source: 'SIMULATED'; data: SimulationStateDto }
  | {
      type: 'state_delta'
      source: 'SIMULATED'
      simTime: number
      mode: SimMode
      speed: number
      stateVersion: number
      poses: TwinPoseBundle | null
    }
  | { type: 'heartbeat'; source: 'SIMULATED'; simTime: number; mode: SimMode; stateVersion: number }
  | { type: 'pong'; source: 'SIMULATED'; simTime: number; stateVersion: number }
  | { type: 'subscribed'; source: 'SIMULATED'; incremental: boolean; includeEvents: boolean }
  | { type: 'allocation_event' | 'disruption_event' | 'recovery_event' | 'control_event'; source: 'SIMULATED'; data: Record<string, unknown> }
  | { type: 'error'; source: 'SIMULATED'; error: { code: string; message: string } }

interface WsCallbacks {
  getLastVersion: () => number
  onOpen: () => void
  onMessage: (msg: BackendWsMessage) => void
  onDisconnect: (reason: string, willRetry: boolean) => void
}

const MAX_RECONNECT_ATTEMPTS = 5
const HEARTBEAT_INTERVAL_MS = 8000
const STALE_TIMEOUT_MS = 20000

class SimulationWsManager {
  private socket: WebSocket | null = null
  private callbacks: WsCallbacks | null = null
  private intentionallyClosed = true
  private reconnectTimer: number | null = null
  private heartbeatTimer: number | null = null
  private staleGraceTimer: number | null = null
  private reconnectAttempt = 0
  private lastActivityMs = 0

  isConnected(): boolean {
    return Boolean(this.socket && this.socket.readyState === WebSocket.OPEN)
  }

  connect(callbacks: WsCallbacks, isRetry = false) {
    this.clearTimers()
    this.callbacks = callbacks
    this.intentionallyClosed = false
    if (!isRetry) {
      this.reconnectAttempt = 0
    }

    if (this.socket) {
      try {
        this.socket.onopen = null
        this.socket.onmessage = null
        this.socket.onerror = null
        this.socket.onclose = null
        this.socket.close()
      } catch {
        // Ignore close errors on stale socket
      }
      this.socket = null
    }

    const url = buildWsUrl('/ws/simulation?incremental=true&events=true')
    const ws = new WebSocket(url)
    this.socket = ws
    this.lastActivityMs = performance.now()

    ws.onopen = () => {
      if (this.socket !== ws || this.intentionallyClosed) {
        ws.close()
        return
      }
      this.reconnectAttempt = 0
      this.lastActivityMs = performance.now()
      const knownVer = this.callbacks?.getLastVersion() ?? -1
      if (knownVer >= 0 && isRetry) {
        this.send({ type: 'sync', lastVersion: knownVer })
      }
      this.startHeartbeat()
      this.callbacks?.onOpen()
    }

    ws.onmessage = (event) => {
      if (this.socket !== ws || this.intentionallyClosed) return
      this.lastActivityMs = performance.now()
      if (this.staleGraceTimer !== null) {
        window.clearTimeout(this.staleGraceTimer)
        this.staleGraceTimer = null
      }
      try {
        const parsed = JSON.parse(String(event.data)) as BackendWsMessage
        this.callbacks?.onMessage(parsed)
      } catch {
        // Ignore malformed non-JSON frames cleanly
      }
    }

    ws.onerror = () => {
      // Final handling occurs in onclose
    }

    ws.onclose = (ev) => {
      if (this.socket === ws) {
        this.socket = null
      }
      this.clearTimers()
      if (this.intentionallyClosed) return

      const reason = ev.reason || `WebSocket disconnected (code ${ev.code || 1006})`
      if (this.reconnectAttempt < MAX_RECONNECT_ATTEMPTS && this.callbacks) {
        this.reconnectAttempt += 1
        const delayMs = Math.min(8000, 1000 * 2 ** (this.reconnectAttempt - 1))
        this.callbacks.onDisconnect(reason, true)
        this.reconnectTimer = window.setTimeout(() => {
          if (!this.intentionallyClosed && this.callbacks) {
            this.connect(this.callbacks, true)
          }
        }, delayMs)
      } else {
        this.callbacks?.onDisconnect(reason, false)
      }
    }
  }

  disconnect() {
    this.intentionallyClosed = true
    this.reconnectAttempt = 0
    this.clearTimers()
    if (this.socket) {
      try {
        this.socket.onopen = null
        this.socket.onmessage = null
        this.socket.onerror = null
        this.socket.onclose = null
        this.socket.close()
      } catch {
        // Ignore socket teardown issues
      }
      this.socket = null
    }
    this.callbacks = null
  }

  send(payload: Record<string, unknown>): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false
    try {
      this.socket.send(JSON.stringify(payload))
      return true
    } catch {
      return false
    }
  }

  requestSync(forceFullSnapshot = false) {
    const lastVersion = forceFullSnapshot ? -1 : (this.callbacks?.getLastVersion() ?? -1)
    this.send({ type: 'sync', lastVersion })
  }

  private startHeartbeat() {
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return
      const activeSocket = this.socket
      if (performance.now() - this.lastActivityMs > STALE_TIMEOUT_MS) {
        // Probe once with a bounded awake grace window before closing so tab throttling or
        // heavy GPU/main-thread work does not falsely terminate a healthy WebSocket.
        if (this.staleGraceTimer === null) {
          this.send({ type: 'heartbeat' })
          this.staleGraceTimer = window.setTimeout(() => {
            this.staleGraceTimer = null
            if (
              this.socket === activeSocket &&
              activeSocket.readyState === WebSocket.OPEN &&
              performance.now() - this.lastActivityMs > STALE_TIMEOUT_MS
            ) {
              activeSocket.close(4000, 'Heartbeat timeout')
            }
          }, 5000)
        }
        return
      }
      this.send({ type: 'heartbeat' })
    }, HEARTBEAT_INTERVAL_MS)
  }

  private clearTimers() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    if (this.staleGraceTimer !== null) {
      window.clearTimeout(this.staleGraceTimer)
      this.staleGraceTimer = null
    }
  }
}

export const wsClient = new SimulationWsManager()
