import { useSyncExternalStore } from 'react'
import type { AuthMeResponse, AuthUser, HmiRole } from '../contracts'
import { roleAllows } from '../contracts'
import { apiClient, HmiApiError, HmiReadConnectionError } from './apiClient'

export interface AuthState {
  /** `/api/auth/me` 是否已完成首次加载；未完成前所有角色门控一律按「未登录」保守处理。 */
  ready: boolean
  authenticated: boolean
  user: AuthUser | null
  /** 仅 `dev` 模式出现。 */
  devQuickAccounts: readonly HmiRole[]
  /** 会话因 WS `1008` 或接口 `401` 失效时的提示，登录成功后清空。 */
  sessionExpired: boolean
  /** 内存中的会话版本，用于结束旧会话的异步操作。 */
  sessionVersion: number
  /** 最近一次 `/api/auth/me` 因网络中断或 502/503/504 未能触达服务端。 */
  unreachable?: boolean
}

const INITIAL: AuthState = {
  ready: false, authenticated: false, user: null, devQuickAccounts: [], sessionExpired: false, sessionVersion: 0, unreachable: false,
}

type Listener = () => void

/**
 * 登录态单一数据源。
 *
 * 会话凭证只存在 `HttpOnly` Cookie 中，前端内存里只保留 `/api/auth/me` 返回的
 * `{ id, username, role }` 展示信息，**不落 `localStorage`**。
 */
export class AuthStore {
  private state: AuthState = INITIAL
  private readonly listeners = new Set<Listener>()
  private inFlight?: Promise<AuthState>

  getState = (): AuthState => this.state
  getRole = (): HmiRole | null => this.state.user?.role ?? null
  get isDev(): boolean { return this.state.devQuickAccounts.length > 0 }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private setState(patch: Partial<AuthState>): void {
    const next = { ...this.state, ...patch }
    if (next.authenticated !== this.state.authenticated || next.user?.id !== this.state.user?.id) {
      next.sessionVersion = this.state.sessionVersion + 1
    }
    if (next.ready === this.state.ready && next.authenticated === this.state.authenticated &&
      next.user === this.state.user && next.devQuickAccounts === this.state.devQuickAccounts &&
      next.sessionExpired === this.state.sessionExpired && next.sessionVersion === this.state.sessionVersion &&
      next.unreachable === this.state.unreachable) return
    this.state = next
    this.listeners.forEach((listener) => listener())
  }

  /** 幂等刷新；并发调用共享同一次请求。失败时收敛为「未登录」而不是阻塞界面。 */
  refresh(): Promise<AuthState> {
    if (this.inFlight) return this.inFlight
    const sessionVersion = this.state.sessionVersion
    this.inFlight = (async () => {
      try {
        const me = await apiClient.getMe()
        if (sessionVersion === this.state.sessionVersion) this.applyMe(me)
      } catch (cause) {
        // 读取登录态失败（服务未就绪 / 网络中断）：按未登录处理，避免误放行写操作；
        // 连接异常或 502/503/504 标记 unreachable，供个人工程启动重试继续等待服务就绪。
        const unreachable = cause instanceof HmiReadConnectionError ||
          (cause instanceof HmiApiError && (cause.status === 502 || cause.status === 503 || cause.status === 504))
        if (sessionVersion === this.state.sessionVersion) {
          this.setState({ ready: true, authenticated: false, user: null, unreachable })
        }
      } finally {
        this.inFlight = undefined
      }
      return this.state
    })()
    return this.inFlight
  }

  private applyMe(me: AuthMeResponse): void {
    this.setState({
      ready: true,
      authenticated: me.authenticated === true && me.user !== null,
      user: me.user ?? null,
      devQuickAccounts: me.devQuickAccounts ?? [],
      unreachable: false,
    })
  }

  async login(username: string, password: string): Promise<AuthUser> {
    const result = await apiClient.login({ username, password })
    // 登录响应已更新 Cookie。同一用户重新登录时也结束前一会话的操作。
    const sessionVersion = this.state.sessionVersion + 1
    this.setState({ ready: true, authenticated: true, user: result.user, sessionExpired: false, sessionVersion, unreachable: false })
    try {
      const me = await apiClient.getMe()
      if (sessionVersion === this.state.sessionVersion) this.applyMe(me)
    } catch {
      // 继续使用此次登录返回的身份。
    }
    return result.user
  }

  async logout(): Promise<void> {
    try {
      await apiClient.logout()
    } finally {
      this.setState({ authenticated: false, user: null, sessionExpired: false, unreachable: false })
    }
  }

  /** WS `1008` 或任意接口返回 `401`：标记失效并重新校准（可能仍是同一账号的有效会话）。 */
  markSessionExpired(): void {
    this.setState({ sessionExpired: true, authenticated: false, user: null, unreachable: false })
    void this.refresh()
  }

  /** 测试与「切换账号」用：直接清空内存态。 */
  reset(): void {
    this.state = { ...INITIAL, sessionVersion: this.state.sessionVersion + 1 }
    this.listeners.forEach((listener) => listener())
  }
}

export const authStore = new AuthStore()

export function useAuth(store = authStore): AuthState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState)
}

/** 当前角色是否达到 `minimum`；未登录恒为 `false`。 */
export function useRoleAllows(minimum: HmiRole, store = authStore): boolean {
  const auth = useAuth(store)
  return roleAllows(auth.user?.role, minimum)
}
