import type { SubscribeAuxFrame, SubscribeScreenFrame, UnsubscribeAuxFrame, WsServerFrame } from '../contracts'
import { appendWorkspaceQuery, readCurrentWorkspaceLocation } from './workspaceScope'

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

type FrameListener = (frame: WsServerFrame) => void
type StatusListener = (status: ConnectionStatus) => void
type ScreenListener = (screenId: string) => void
type SessionExpiredListener = () => void

/** 服务端以 `1008` (Policy Violation) 关闭：会话被吊销或已到期。 */
export const SESSION_EXPIRED_CLOSE_CODE = 1008

function parseFrame(data: unknown): WsServerFrame | undefined {
  if (typeof data !== 'string') return undefined
  let frame
  try {
    frame = JSON.parse(data)
  } catch {
    return undefined
  }
  if (!frame || typeof frame.tsMs !== 'number') return undefined
  switch (frame.type) {
    case 'tag_snapshot':
      return frame.payload?.values && typeof frame.payload.values === 'object' ? frame : undefined
    case 'tag_delta':
      return Array.isArray(frame.payload?.changes) ? frame : undefined
    case 'topology_state':
      return typeof frame.payload?.screenId === 'string' ? frame : undefined
    case 'project_reloaded':
    case 'project_reload_error':
      return frame.payload && typeof frame.payload === 'object' ? frame : undefined
    case 'alarm_snapshot':
      return Array.isArray(frame.payload?.alarms) ? frame : undefined
    case 'alarm_event':
      return frame.payload?.alarm && typeof frame.payload.alarm === 'object' ? frame : undefined
    default:
      return undefined
  }
}

export class WsClient {
  private socket?: WebSocket
  private retryTimer?: ReturnType<typeof setTimeout>
  private reconnectAttempts = 0
  private shouldConnect = false
  private screenId?: string
  private readonly auxScreenIds = new Set<string>()
  private status: ConnectionStatus = 'disconnected'
  private readonly frameListeners = new Set<FrameListener>()
  private readonly statusListeners = new Set<StatusListener>()
  private readonly screenListeners = new Set<ScreenListener>()
  private readonly auxUnsubscribeListeners = new Set<ScreenListener>()
  private readonly sessionExpiredListeners = new Set<SessionExpiredListener>()

  constructor(private readonly url?: string) {}

  get connectionStatus(): ConnectionStatus {
    return this.status
  }

  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener)
    return () => { this.frameListeners.delete(listener) }
  }

  onConnectionStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }

  onScreenSubscription(listener: ScreenListener): () => void {
    this.screenListeners.add(listener)
    return () => { this.screenListeners.delete(listener) }
  }

  onAuxUnsubscribe(listener: ScreenListener): () => void {
    this.auxUnsubscribeListeners.add(listener)
    return () => { this.auxUnsubscribeListeners.delete(listener) }
  }

  /**
   * 会话失效（`1008`）通知：由壳层重新拉取 `/api/auth/me` 并弹出登录框。
   * 这类关闭**不重连**，避免用已吊销的 Cookie 无意义地反复重试。
   */
  onSessionExpired(listener: SessionExpiredListener): () => void {
    this.sessionExpiredListeners.add(listener)
    return () => { this.sessionExpiredListeners.delete(listener) }
  }

  connect(): void {
    if (this.shouldConnect) return
    this.shouldConnect = true
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', this.onOffline)
      window.addEventListener('online', this.onOnline)
    }
    this.open()
  }

  disconnect(): void {
    this.shouldConnect = false
    if (typeof window !== 'undefined') {
      window.removeEventListener('offline', this.onOffline)
      window.removeEventListener('online', this.onOnline)
    }
    this.closeSocket()
    this.reconnectAttempts = 0
    this.setStatus('disconnected')
  }

  private closeSocket(): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }

  private onOffline = (): void => {
    // The browser can report offline while the HMI is still reachable on the LAN.
    // Invalidate stale values now and let the actual connection determine recovery.
    this.closeSocket()
    this.retry()
  }

  private onOnline = (): void => {
    if (!this.shouldConnect || this.socket) return
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    this.open()
  }

  subscribeScreen(screenId: string): void {
    this.screenId = screenId
    this.screenListeners.forEach((listener) => listener(screenId))
    this.sendSubscription()
  }

  subscribeAuxScreen(screenId: string): void {
    if (!screenId) return
    const added = !this.auxScreenIds.has(screenId)
    this.auxScreenIds.add(screenId)
    if (!added || screenId === this.screenId) return
    if (this.screenId !== undefined && this.socket?.readyState === WebSocket.OPEN) {
      const frame: SubscribeAuxFrame = { type: 'subscribe_aux', screenId }
      this.socket.send(JSON.stringify(frame))
    }
  }

  unsubscribeAuxScreen(screenId: string): void {
    if (!this.auxScreenIds.delete(screenId)) return
    if (screenId !== this.screenId) {
      this.auxUnsubscribeListeners.forEach((listener) => listener(screenId))
    }
    if (this.socket?.readyState === WebSocket.OPEN) {
      const frame: UnsubscribeAuxFrame = { type: 'unsubscribe_aux', screenId }
      this.socket.send(JSON.stringify(frame))
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) return
    this.status = status
    this.statusListeners.forEach((listener) => listener(status))
  }

  private sendSubscription(): void {
    if (this.screenId === undefined || this.socket?.readyState !== WebSocket.OPEN) return
    const aux = [...this.auxScreenIds].filter((id) => id !== this.screenId)
    const frame: SubscribeScreenFrame = aux.length > 0
      ? { type: 'subscribe_screen', screenId: this.screenId, auxScreenIds: aux }
      : { type: 'subscribe_screen', screenId: this.screenId }
    this.socket.send(JSON.stringify(frame))
  }

  private retry(): void {
    if (!this.shouldConnect) return
    this.setStatus('reconnecting')
    if (!this.shouldConnect) return
    const delay = Math.min(30_000, 500 * 2 ** this.reconnectAttempts++)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.open()
    }, delay)
  }

  private open(): void {
    this.setStatus(this.reconnectAttempts === 0 ? 'connecting' : 'reconnecting')
    if (!this.shouldConnect) return
    const scope = readCurrentWorkspaceLocation()
    if (scope.kind === 'invalid') {
      this.disconnect()
      return
    }
    const baseUrl = this.url ?? `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`
    const url = appendWorkspaceQuery(baseUrl, scope)
    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      this.retry()
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.reconnectAttempts = 0
      this.sendSubscription()
      this.setStatus('connected')
    }
    socket.onmessage = ({ data }) => {
      if (this.socket !== socket) return
      const frame = parseFrame(data)
      if (
        frame?.type === 'topology_state' &&
        frame.payload.screenId !== this.screenId &&
        !this.auxScreenIds.has(frame.payload.screenId)
      ) return
      if (frame) this.frameListeners.forEach((listener) => listener(frame))
    }
    socket.onerror = () => {
      if (this.socket === socket) socket.close()
    }
    socket.onclose = (event?: CloseEvent) => {
      if (this.socket !== socket) return
      this.socket = undefined
      // 部分测试替身/旧浏览器不传 `CloseEvent`：缺省按普通断开处理，避免读 `code` 抛错。
      if (event?.code === SESSION_EXPIRED_CLOSE_CODE) {
        // 会话失效：停止重连并交由壳层刷新登录态。
        this.disconnect()
        this.sessionExpiredListeners.forEach((listener) => listener())
        return
      }
      this.retry()
    }
  }
}

export const wsClient = new WsClient()
