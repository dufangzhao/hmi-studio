import { useEffect, useRef, useState } from 'react'
import type { DataSourceMode, ScreenIndexEntry } from '../contracts'
import type { AuthState } from '../services/authStore'
import type { ConnectionStatus } from '../services/wsClient'
import { roleAllows } from '../contracts'
import { roleLabel } from '../panels/format'
import {
  IconAudit, IconBell, IconEdit, IconError, IconGrid, IconLogo, IconMoon, IconMute, IconPulse,
  IconSliders, IconSound, IconSparkle, IconSun, IconUser, IconWarning,
} from './icons'

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connected: '已连接',
  connecting: '连接中…',
  reconnecting: '重连中…',
  disconnected: '已断开',
}

const STATUS_TONE: Record<ConnectionStatus, string> = {
  connected: 'good',
  connecting: 'unknown',
  reconnecting: 'unknown',
  disconnected: 'bad',
}

export interface TopBarProps {
  projectName: string
  screens: readonly ScreenIndexEntry[]
  activeScreenId: string
  status: ConnectionStatus
  dataSourceMode: DataSourceMode
  theme: 'engineering-light' | 'control-dark'
  editing: boolean
  canEdit: boolean
  simulatorAvailable: boolean
  simulatorOpen: boolean
  diagnosticErrors: number | null
  switching: boolean
  saving: boolean
  /* ---- Phase 2A · 报警与认证 ---- */
  auth: AuthState
  /** 未确认报警总数（`active_unack` + `returned_unack`）。 */
  unacknowledgedAlarms: number
  /** 存在未确认 `critical`/`high`：铃铛高对比高亮。 */
  urgentAlarms: boolean
  muted: boolean
  alarmDrawerOpen: boolean
  auditDrawerOpen: boolean
  /* ---- Phase 2B · AI 助手入口 ---- */
  /** `!embedOrReadonly && devMode && hasEditRole(auth)`：AI 仅对 dev + 工程师/管理员开放。 */
  aiAvailable: boolean
  aiOpen: boolean
  onToggleAi: () => void
  onOpenTagManager?: () => void
  onSelectScreen: (screenId: string) => void
  onToggleTheme: () => void
  onToggleEdit: () => void
  onToggleSimulator: () => void
  onOpenDiagnostics: () => void
  onToggleAlarmDrawer: () => void
  onToggleMute: () => void
  onOpenAudit: () => void
  onOpenLogin: () => void
  onOpenUsers: () => void
  onLogout: () => void
  lastSyncLabel: string
}

export function TopBar(props: TopBarProps) {
  const {
    projectName, screens, activeScreenId, status, dataSourceMode, theme, editing, canEdit,
    simulatorAvailable, simulatorOpen, diagnosticErrors, switching, saving, auth,
  } = props
  const diagnosticsTone = diagnosticErrors === null
    ? 'muted'
    : diagnosticErrors > 0 ? 'bad' : 'good'
  const [menuOpen, setMenuOpen] = useState(false)
  const account = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (event: MouseEvent) => {
      if (!account.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  // 账号变化（登录/注销/角色被改）时收起菜单，避免展示过期身份。
  useEffect(() => { setMenuOpen(false) }, [auth.user?.id, auth.user?.role, auth.authenticated])

  const canAudit = roleAllows(auth.user?.role, 'operator')
  const canManageUsers = roleAllows(auth.user?.role, 'admin')
  const role = auth.user?.role

  return (
    <header className="hmi-topbar">
      <div className="hmi-topbar__left">
        <span className="hmi-topbar__logo" aria-hidden="true"><IconLogo size={20} /></span>
        <span className="hmi-topbar__project" title={projectName}>{projectName}</span>
        <span className="hmi-topbar__divider" aria-hidden="true" />
        <nav className="hmi-tabs" aria-label="画面切换">
          {screens.map((screen) => (
            <button
              key={screen.id}
              type="button"
              className="hmi-tab"
              data-active={screen.id === activeScreenId}
              disabled={switching || saving}
              title={screen.title}
              onClick={() => props.onSelectScreen(screen.id)}
            >
              {screen.title}
            </button>
          ))}
        </nav>
      </div>

      <div className="hmi-topbar__right">
        <span
          className="hmi-status-pill"
          data-tone={STATUS_TONE[status]}
          title={`浏览器与上位机服务 · ${STATUS_TEXT[status]} · 最近同步 ${props.lastSyncLabel}`}
        >
          <span className="hmi-status-pill__dot" aria-hidden="true" />
          {STATUS_TEXT[status]}
        </span>
        {dataSourceMode === 'live' ? <span className="hmi-badge">现场只读</span> : null}

        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-topbar__alarm"
          data-urgent={props.urgentAlarms}
          data-active={props.alarmDrawerOpen}
          aria-pressed={props.alarmDrawerOpen}
          aria-label={`报警中心，${props.unacknowledgedAlarms} 条未确认`}
          title={props.unacknowledgedAlarms > 0
            ? `${props.unacknowledgedAlarms} 条未确认报警${props.urgentAlarms ? '（含高优先级）' : ''}`
            : '报警中心（无未确认报警）'}
          onClick={props.onToggleAlarmDrawer}
        >
          <IconBell size={14} />
          {props.unacknowledgedAlarms > 0
            ? <span className="hmi-topbar__alarm-count tabular-nums">{props.unacknowledgedAlarms}</span>
            : <span>报警</span>}
        </button>

        <button
          type="button"
          className="hmi-icon-btn"
          data-active={props.muted}
          aria-pressed={props.muted}
          aria-label={props.muted ? '取消静音告警音' : '静音告警音'}
          title={props.muted ? '告警音已静音（点击恢复）' : '静音告警音'}
          onClick={props.onToggleMute}
        >
          {props.muted ? <IconMute size={14} /> : <IconSound size={14} />}
        </button>

        {canAudit
          ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost"
              data-active={props.auditDrawerOpen}
              onClick={props.onOpenAudit}
              title="查看只读审计日志"
            >
              <IconAudit size={14} />
              <span>审计</span>
            </button>
          )
          : null}

        {simulatorAvailable
          ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost"
              data-active={simulatorOpen}
              onClick={props.onToggleSimulator}
              title="打开仿真点位抽屉"
            >
              <IconPulse size={14} />
              <span>仿真面板</span>
            </button>
          )
          : null}

        {props.onOpenTagManager && (
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost"
            aria-label="点表管理"
            aria-haspopup="dialog"
            title="点表管理"
            disabled={switching || saving}
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true })
              props.onOpenTagManager?.()
            }}
          >
            <IconGrid size={14} />
            <span>点表管理</span>
          </button>
        )}

        {props.aiAvailable
          ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost"
              data-active={props.aiOpen}
              aria-pressed={props.aiOpen}
              onClick={props.onToggleAi}
              title={props.aiOpen ? '关闭 AI 助手侧栏' : '打开 AI 助手侧栏（自然语言建图）'}
            >
              <IconSparkle size={14} />
              <span>AI 助手</span>
            </button>
          )
          : null}

        <button
          type="button"
          className="hmi-btn hmi-btn--ghost"
          data-tone={diagnosticsTone}
          onClick={props.onOpenDiagnostics}
          title="查看当前工程诊断列表"
        >
          {diagnosticErrors !== null && diagnosticErrors > 0
            ? <IconError size={14} />
            : <IconWarning size={14} />}
          <span className="tabular-nums">
            {diagnosticErrors === null ? '诊断' : diagnosticErrors > 0 ? `${diagnosticErrors} 错误` : '0 错误'}
          </span>
        </button>

        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-topbar__theme"
          data-active={theme === 'control-dark'}
          onClick={props.onToggleTheme}
          title="切换明亮 / 暗色主题"
        >
          {theme === 'control-dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
          <span>{theme === 'control-dark' ? '明亮' : '暗色'}</span>
        </button>

        {canEdit
          ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--outline"
              data-active={editing}
              disabled={switching || saving}
              onClick={props.onToggleEdit}
            >
              {editing ? <IconSliders size={14} /> : <IconEdit size={14} />}
              <span>{editing ? '退出编辑' : '编辑画面'}</span>
            </button>
          )
          : null}

        <span className="hmi-topbar__divider" aria-hidden="true" />

        <div className="hmi-account" ref={account}>
          {auth.authenticated && auth.user
            ? (
              <button
                type="button"
                className="hmi-account__pill"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={`${auth.user.username} · ${roleLabel(role)}`}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <IconUser size={12} />
                <span>{auth.user.username}</span>
                <span className="hmi-account__role">· {roleLabel(role)}</span>
              </button>
            )
            : (
              <button
                type="button"
                className="hmi-account__pill"
                onClick={props.onOpenLogin}
                title="登录以启用控制、审计与用户管理"
              >
                <IconUser size={12} />
                <span>登录</span>
              </button>
            )}

          {menuOpen && auth.authenticated
            ? (
              <div className="hmi-account__menu" role="menu">
                <span className="hmi-account__who">
                  {auth.user?.username} · {roleLabel(role)}（{role ?? '—'}）
                </span>
                <div className="hmi-account__sep" />
                <button
                  type="button" role="menuitem" className="hmi-account__item"
                  onClick={() => { setMenuOpen(false); props.onOpenLogin() }}
                >
                  <IconUser size={12} />
                  切换账号 / 重新登录
                </button>
                <button
                  type="button" role="menuitem" className="hmi-account__item"
                  disabled={!canManageUsers}
                  title={canManageUsers ? '管理用户与角色' : '仅管理员可管理用户'}
                  onClick={() => { setMenuOpen(false); props.onOpenUsers() }}
                >
                  <IconSliders size={12} />
                  用户管理
                </button>
                <div className="hmi-account__sep" />
                <button
                  type="button" role="menuitem" className="hmi-account__item hmi-account__item--danger"
                  onClick={() => { setMenuOpen(false); props.onLogout() }}
                >
                  <IconMute size={12} />
                  退出登录
                </button>
              </div>
            )
            : null}
        </div>
      </div>
    </header>
  )
}
