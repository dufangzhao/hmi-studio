import { Tooltip } from '../components/Tooltip'
import { useEffect, useRef, useState } from 'react'
import type { DataSourceMode, ScreenIndexEntry } from '../contracts'
import type { AuthState } from '../services/authStore'
import type { ConnectionStatus } from '../services/wsClient'
import { roleAllows } from '../contracts'
import { roleLabel } from '../panels/format'
import {
  IconAudit, IconBell, IconCheck, IconEdit, IconError, IconGrid, IconInfo, IconLogo, IconMoon, IconMute,
  IconPulse, IconSliders, IconSound, IconSparkle, IconSun, IconUser,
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
    projectName, screens, activeScreenId, status, theme, editing, canEdit,
    simulatorAvailable, simulatorOpen, diagnosticErrors, switching, saving, auth,
  } = props
  const hasErrors = diagnosticErrors !== null && diagnosticErrors > 0
  const diagnosticsLabel = diagnosticErrors === null
    ? '工程检查，暂无结果'
    : hasErrors ? `工程检查，${diagnosticErrors} 项错误` : '工程检查，未发现错误'
  const DiagnosticsIcon = diagnosticErrors === null ? IconInfo : hasErrors ? IconError : IconCheck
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
        <Tooltip content={projectName}><span className="hmi-topbar__project">{projectName}</span></Tooltip>
        <span className="hmi-topbar__divider" aria-hidden="true" />
        <nav className="hmi-tabs" aria-label="画面切换">
          {screens.map((screen) => (
            <Tooltip key={screen.id} content={screen.title}>
              <button
                type="button"
                className="hmi-tab"
                data-active={screen.id === activeScreenId}
                disabled={switching || saving}
                onClick={() => props.onSelectScreen(screen.id)}
              >
                {screen.title}
              </button>
            </Tooltip>
          ))}
        </nav>
      </div>

      <div className="hmi-topbar__right">
        <Tooltip content={`浏览器与上位机服务 · ${STATUS_TEXT[status]} · 最近同步 ${props.lastSyncLabel}`}>
          <span
            className="hmi-status-pill"
            data-tone={STATUS_TONE[status]}
          >
            <span className="hmi-status-pill__dot" aria-hidden="true" />
            {STATUS_TEXT[status]}
          </span>
        </Tooltip>

        <Tooltip content={props.unacknowledgedAlarms > 0
            ? `${props.unacknowledgedAlarms} 条未确认报警${props.urgentAlarms ? '（含高优先级）' : ''}`
            : '报警中心（无未确认报警）'}>
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-topbar__alarm"
            data-urgent={props.urgentAlarms}
            data-active={props.alarmDrawerOpen}
            aria-pressed={props.alarmDrawerOpen}
            aria-label={`报警中心，${props.unacknowledgedAlarms} 条未确认`}
            onClick={props.onToggleAlarmDrawer}
          >
            <IconBell size={14} />
            {props.unacknowledgedAlarms > 0
              ? <span className="hmi-topbar__alarm-count tabular-nums">{props.unacknowledgedAlarms}</span>
              : <span>报警</span>}
          </button>
        </Tooltip>

        <Tooltip content={props.muted ? '告警音已静音（点击恢复）' : '静音告警音'}>
          <button
            type="button"
            className="hmi-icon-btn"
            data-active={props.muted}
            aria-pressed={props.muted}
            aria-label={props.muted ? '取消静音告警音' : '静音告警音'}
            onClick={props.onToggleMute}
          >
            {props.muted ? <IconMute size={14} /> : <IconSound size={14} />}
          </button>
        </Tooltip>

        {canAudit
          ? (
            <Tooltip content="查看只读审计日志">
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost"
                data-active={props.auditDrawerOpen}
                onClick={props.onOpenAudit}
              >
                <IconAudit size={14} />
                <span>审计</span>
              </button>
            </Tooltip>
          )
          : null}

        {simulatorAvailable
          ? (
            <Tooltip content="打开仿真变量面板">
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost"
                data-active={simulatorOpen}
                onClick={props.onToggleSimulator}
              >
                <IconPulse size={14} />
                <span>仿真面板</span>
              </button>
            </Tooltip>
          )
          : null}

        {props.onOpenTagManager && (
          <Tooltip content="点表管理">
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost"
              aria-label="点表管理"
              aria-haspopup="dialog"
              disabled={switching || saving}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true })
                props.onOpenTagManager?.()
              }}
            >
              <IconGrid size={14} />
              <span>点表管理</span>
            </button>
          </Tooltip>
        )}

        {props.aiAvailable
          ? (
            <Tooltip content={props.aiOpen ? '关闭 AI 助手侧栏' : '打开 AI 助手侧栏（自然语言建图）'}>
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost"
                data-active={props.aiOpen}
                aria-pressed={props.aiOpen}
                aria-label="AI 助手"
                onClick={props.onToggleAi}
              >
                <IconSparkle size={14} />
                <span>AI 助手</span>
              </button>
            </Tooltip>
          )
          : null}

        <Tooltip content={`${diagnosticsLabel}。检查已保存的工程配置、画面和变量绑定，不含未保存的草稿和现场报警。`}>
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost"
            data-tone={diagnosticErrors === null ? 'muted' : hasErrors ? 'bad' : 'good'}
            aria-label={diagnosticsLabel}
            aria-haspopup="dialog"
            onClick={props.onOpenDiagnostics}
          >
            <DiagnosticsIcon size={14} />
            {/* 窄屏会隐藏按钮内的 span，优先保留错误数，无错误时保留入口名称。 */}
            {hasErrors
              ? <><span>工程检查</span><strong className="tabular-nums">{diagnosticErrors} 项错误</strong></>
              : '工程检查'}
          </button>
        </Tooltip>

        <Tooltip content="切换明亮 / 暗色主题">
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-topbar__theme"
            data-active={theme === 'control-dark'}
            onClick={props.onToggleTheme}
          >
            {theme === 'control-dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
            <span>{theme === 'control-dark' ? '明亮' : '暗色'}</span>
          </button>
        </Tooltip>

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
              <Tooltip content={`${auth.user.username} · ${roleLabel(role)}`}>
                <button
                  type="button"
                  className="hmi-account__pill"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((open) => !open)}
                >
                  <IconUser size={12} />
                  <span>{auth.user.username}</span>
                  <span className="hmi-account__role">· {roleLabel(role)}</span>
                </button>
              </Tooltip>
            )
            : (
              <Tooltip content="登录以启用控制、审计与用户管理">
                <button
                  type="button"
                  className="hmi-account__pill"
                  onClick={props.onOpenLogin}
                >
                  <IconUser size={12} />
                  <span>登录</span>
                </button>
              </Tooltip>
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
                <Tooltip content={canManageUsers ? '管理用户与角色' : '仅管理员可管理用户'}>
                  <button
                    type="button" role="menuitem" className="hmi-account__item"
                    disabled={!canManageUsers}
                    onClick={() => { setMenuOpen(false); props.onOpenUsers() }}
                  >
                    <IconSliders size={12} />
                    用户管理
                  </button>
                </Tooltip>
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
