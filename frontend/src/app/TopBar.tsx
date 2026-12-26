import { Tooltip } from '../components/Tooltip'
import { useEffect, useRef, useState } from 'react'
import type { DataSourceMode, DeviceHealthSnapshot, ProjectBranding, ScreenIndexEntry } from '../contracts'
import type { AuthState } from '../services/authStore'
import type { ConnectionStatus } from '../services/wsClient'
import { getAssetUrl } from '../services/apiClient'
import { roleAllows } from '../contracts'
import { roleLabel } from '../panels/format'
import { resolveDisplayHealth } from '../tags/dataSourceStatus'
import {
  IconEquipment, IconAudit, IconBell, IconCheck, IconEdit, IconError, IconExitFullscreen, IconFullscreen, IconGrid,
  IconHistory, IconImage, IconInfo, IconLogo, IconMoon, IconMute, IconPulse, IconSidebar, IconSliders, IconSound,
  IconSparkle, IconSun, IconUser,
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

function formatWallClock(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function DisplayClock() {
  const [clock, setClock] = useState(() => formatWallClock(new Date()))
  useEffect(() => {
    const timer = setInterval(() => {
      setClock(formatWallClock(new Date()))
    }, 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <time className="hmi-topbar__clock tabular-nums" aria-label="当前时间">
      {clock}
    </time>
  )
}

function resolveBrandLogoUrl(logo: string | undefined): string | null {
  const trimmed = logo?.trim()
  if (!trimmed) return null
  try {
    return getAssetUrl(trimmed)
  } catch {
    return null
  }
}

export interface TopBarProps {
  projectName: string
  branding?: ProjectBranding
  displayMode?: boolean
  deviceHealth?: DeviceHealthSnapshot | null
  deviceHealthUnavailable?: boolean
  isFullscreen?: boolean
  onToggleFullscreen?: () => void
  screens: readonly ScreenIndexEntry[]
  activeScreenId: string
  status: ConnectionStatus
  dataSourceMode: DataSourceMode
  theme: 'engineering-light' | 'control-dark'
  editing: boolean
  canEdit: boolean
  simulatorAvailable: boolean
  simulatorOpen: boolean
  fieldPaused?: boolean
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
  onOpenEquipment?: () => void
  onOpenTagManager?: () => void
  onOpenAssetManager?: () => void
  workspaceMode?: 'root' | 'draft' | 'published'
  workspaceId?: string | null
  versionId?: string | null
  /** 未打开任何工程的空工作台态：隐藏占位空白工程名、画面标签与工程级工具。 */
  emptyWorkspace?: boolean
  /** 左侧工程目录边栏是否处于展开/聚焦状态。 */
  explorerOpen?: boolean
  onToggleExplorer?: () => void
  onSelectScreen: (screenId: string) => void
  onToggleTheme: () => void
  onToggleEdit: () => void
  onToggleSimulator: () => void
  onOpenDiagnostics: () => void
  onToggleAlarmDrawer: () => void
  onAnalyze?: () => void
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
  const mainScreens = screens.filter((s) => (s.kind ?? 'main') !== 'popup')
  const activeEntry = screens.find((s) => s.id === activeScreenId)
  const editingPopup = activeEntry?.kind === 'popup'
  const emptyWorkspace = props.emptyWorkspace === true
  const displayMode = props.displayMode === true
  const branding = props.branding
  const hidePlatformBrand = branding?.hidePlatformBrand === true
  const logoUrl = !emptyWorkspace ? resolveBrandLogoUrl(branding?.logo) : null
  const showPlatformLogo = !logoUrl && !hidePlatformBrand
  const offline = props.dataSourceMode === 'simulator'
  const modeLabel = offline ? '离线模拟' : props.fieldPaused ? '采集暂停' : '现场模式'
  const modeHint = offline ? '工程正在使用仿真数据' : props.fieldPaused
    ? '当前没有启用的现场设备，未采集 PLC 读数' : '已选择现场数据，实际 PLC 连接状态请查看点表管理'
  const statusLabel = status === 'connected' ? modeLabel : STATUS_TEXT[status]
  const brandTitle = emptyWorkspace
    ? (hidePlatformBrand ? '工程工作台' : 'HMI 组态平台')
    : (branding?.title?.trim() || projectName)
  const brandSubtitle = !emptyWorkspace ? (branding?.subtitle?.trim() || '') : ''

  if (displayMode) {
    const healthIndicator = resolveDisplayHealth(
      status, props.dataSourceMode, props.deviceHealth?.mode === props.dataSourceMode ? props.deviceHealth : null,
      !offline && props.deviceHealthUnavailable,
    )
    const healthToneAttr = healthIndicator.tone === 'ok'
      ? 'good'
      : healthIndicator.tone === 'fault'
        ? 'bad'
        : healthIndicator.tone === 'warn'
          ? 'unknown'
          : healthIndicator.tone === 'sim'
            ? 'sim'
            : 'muted'

    return (
      <header className="hmi-topbar hmi-topbar--display" data-display="true">
        <div className="hmi-topbar__left hmi-topbar__left--display">
          {logoUrl ? (
            <span className="hmi-brand-logo-badge">
              <img className="hmi-brand-logo-img" src={logoUrl} alt={brandTitle} />
            </span>
          ) : showPlatformLogo ? (
            <span className="hmi-topbar__logo" aria-hidden="true"><IconLogo size={20} /></span>
          ) : null}
          <div className="hmi-topbar__titles">
            <span className="hmi-topbar__project hmi-topbar__project--display">{brandTitle}</span>
            {brandSubtitle ? <span className="hmi-topbar__subtitle">{brandSubtitle}</span> : null}
          </div>
        </div>

        <div className="hmi-topbar__center">
          <nav className="hmi-tabs hmi-tabs--display" aria-label="画面切换">
            {mainScreens.map((screen) => (
              <Tooltip key={screen.id} content={screen.title}>
                <button
                  type="button"
                  className="hmi-tab"
                  data-active={screen.id === activeScreenId}
                  aria-current={screen.id === activeScreenId ? 'page' : undefined}
                  disabled={switching}
                  onClick={() => props.onSelectScreen(screen.id)}
                >
                  {screen.title}
                </button>
              </Tooltip>
            ))}
          </nav>
        </div>

        <div className="hmi-topbar__right hmi-topbar__right--display">
          <DisplayClock />
          <Tooltip content={`${healthIndicator.detail} · 最近同步 ${props.lastSyncLabel}`}>
            <span
              className="hmi-status-pill hmi-health-pill"
              data-tone={healthToneAttr}
              aria-label={`通信状态：${healthIndicator.label}`}
            >
              <span className="hmi-status-pill__dot" aria-hidden="true" />
              <span className="hmi-status-pill__text">{healthIndicator.label}</span>
            </span>
          </Tooltip>

          <div className="hmi-topbar__tools">
            <div className="hmi-topbar__cluster" role="group" aria-label="监控工具">
              <Tooltip content={props.unacknowledgedAlarms > 0
                ? `${props.unacknowledgedAlarms} 条未确认报警${props.urgentAlarms ? '（含高优先级）' : ''}`
                : '报警中心（无未确认报警）'}>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__alarm"
                  data-urgent={props.urgentAlarms}
                  data-active={props.alarmDrawerOpen}
                  data-empty={props.unacknowledgedAlarms === 0 || undefined}
                  aria-pressed={props.alarmDrawerOpen}
                  aria-label={`报警中心，${props.unacknowledgedAlarms} 条未确认`}
                  onClick={props.onToggleAlarmDrawer}
                >
                  <IconBell size={15} />
                  {props.unacknowledgedAlarms > 0
                    ? <span className="hmi-topbar__alarm-count tabular-nums">{props.unacknowledgedAlarms}</span>
                    : <span className="hmi-topbar__sr">报警</span>}
                </button>
              </Tooltip>

              <Tooltip content={props.muted ? '告警音已静音（点击恢复）' : '静音告警音'}>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  data-active={props.muted}
                  aria-pressed={props.muted}
                  aria-label={props.muted ? '取消静音告警音' : '静音告警音'}
                  onClick={props.onToggleMute}
                >
                  {props.muted ? <IconMute size={15} /> : <IconSound size={15} />}
                  <span className="hmi-topbar__sr">{props.muted ? '取消静音告警音' : '静音告警音'}</span>
                </button>
              </Tooltip>
            </div>

            <Tooltip content={theme === 'control-dark' ? '切换明亮主题' : '切换暗色主题'}>
              <button
                type="button"
                className="hmi-icon-btn hmi-topbar__theme"
                data-active={theme === 'control-dark'}
                aria-label={theme === 'control-dark' ? '切换明亮主题' : '切换暗色主题'}
                onClick={props.onToggleTheme}
              >
                {theme === 'control-dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
              </button>
            </Tooltip>

            {props.onToggleFullscreen && (
              <Tooltip content={props.isFullscreen ? '退出全屏' : '全屏显示'}>
                <button
                  type="button"
                  className="hmi-icon-btn hmi-topbar__fullscreen"
                  data-active={props.isFullscreen}
                  aria-pressed={props.isFullscreen}
                  aria-label={props.isFullscreen ? '退出全屏' : '全屏显示'}
                  onClick={props.onToggleFullscreen}
                >
                  {props.isFullscreen ? <IconExitFullscreen size={14} /> : <IconFullscreen size={14} />}
                </button>
              </Tooltip>
            )}

            <span className="hmi-topbar__divider" aria-hidden="true" />

            <div className="hmi-account" ref={account}>
              {auth.authenticated && auth.user && !auth.sessionExpired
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
                      <span className="hmi-account__name">{auth.user.username}</span>
                    </button>
                  </Tooltip>
                )
                : (
                  <Tooltip content="登录监控账号">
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

              {menuOpen && auth.authenticated && !auth.sessionExpired
                ? (
                  <div className="hmi-account__menu" role="menu">
                    <span className="hmi-account__who">
                      {auth.user?.username} · {roleLabel(role)}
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
        </div>
      </header>
    )
  }

  return (
    <header className="hmi-topbar" data-empty-workspace={emptyWorkspace ? 'true' : undefined}>
      <div className="hmi-topbar__left">
        {props.onToggleExplorer && (
          <Tooltip content={props.explorerOpen ? '收起工程目录' : '展开工程目录'}>
            <button
              type="button"
              className="hmi-icon-btn hmi-topbar__sidebar-btn"
              data-active={props.explorerOpen}
              aria-pressed={props.explorerOpen}
              aria-label="工程目录"
              disabled={switching || saving}
              onClick={props.onToggleExplorer}
            >
              <IconSidebar size={15} />
            </button>
          </Tooltip>
        )}
        {logoUrl ? (
          <span className="hmi-brand-logo-badge">
            <img className="hmi-brand-logo-img" src={logoUrl} alt={brandTitle} />
          </span>
        ) : showPlatformLogo ? (
          <span className="hmi-topbar__logo" aria-hidden="true"><IconLogo size={20} /></span>
        ) : null}
        {props.onToggleExplorer
          ? (
            <Tooltip content={emptyWorkspace ? '展开左侧工程目录管理工程' : `${brandTitle} · 在左侧工程目录管理工程与画面`}>
              <button
                type="button"
                className="hmi-project-title-btn"
                disabled={switching || saving}
                onClick={props.onToggleExplorer}
              >
                <span className="hmi-topbar__project">{brandTitle}</span>
              </button>
            </Tooltip>
          )
          : (
            <Tooltip content={brandSubtitle ? `${brandTitle} · ${brandSubtitle}` : brandTitle}>
              <span className="hmi-topbar__titles">
                <span className="hmi-topbar__project">{brandTitle}</span>
                {brandSubtitle ? <span className="hmi-topbar__subtitle">{brandSubtitle}</span> : null}
              </span>
            </Tooltip>
          )}
        {!emptyWorkspace && props.workspaceMode === 'published' && (
          <Tooltip content={`只读发布快照${props.versionId ? `（${props.versionId}）` : ''}，禁止编辑、仿真与控制下发`}>
            <span className="hmi-badge hmi-badge--dir hmi-topbar__ws-badge" data-dir="write">只读发布版</span>
          </Tooltip>
        )}
        {!emptyWorkspace && (
          <>
            <span className="hmi-topbar__divider" aria-hidden="true" />
            <nav className="hmi-tabs" aria-label="画面切换">
              {mainScreens.map((screen) => (
                <Tooltip key={screen.id} content={screen.title}>
                  <button
                    type="button"
                    className="hmi-tab"
                    data-active={screen.id === activeScreenId}
                    aria-current={screen.id === activeScreenId ? 'page' : undefined}
                    disabled={switching || saving}
                    onClick={() => props.onSelectScreen(screen.id)}
                  >
                    {screen.title}
                  </button>
                </Tooltip>
              ))}
              {editingPopup && activeEntry && (
                <Tooltip content={`当前正在编辑业务弹窗：${activeEntry.title}`}>
                  <span className="hmi-badge hmi-badge--dir" data-dir="write">
                    弹窗: {activeEntry.title}
                  </span>
                </Tooltip>
              )}
            </nav>
          </>
        )}
      </div>

      <div className="hmi-topbar__right">
        {!emptyWorkspace && (
          <div className="hmi-topbar__signals">
            <Tooltip content={`${modeHint} · 上位机服务${STATUS_TEXT[status]} · 最近同步 ${props.lastSyncLabel}`}>
              <span
                className="hmi-status-pill hmi-source-status"
                data-tone={status !== 'connected' ? STATUS_TONE[status] : offline ? 'sim' : props.fieldPaused ? 'muted' : 'good'}
                aria-label={`${statusLabel}，上位机服务${STATUS_TEXT[status]}`}
              >
                <span className="hmi-status-pill__dot" aria-hidden="true" />
                <span>{statusLabel}</span>
              </span>
            </Tooltip>
          </div>
        )}
        <div className="hmi-topbar__tools">
          {!emptyWorkspace && (
            <>
              <div className="hmi-topbar__cluster" role="group" aria-label="快捷工具">
            {props.onAnalyze && (
              <Tooltip content="历史趋势与多变量分析">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  aria-label="历史趋势分析"
                  onClick={props.onAnalyze}
                >
                  <IconHistory size={15} />
                  <span className="hmi-topbar__sr">历史趋势分析</span>
                </button>
              </Tooltip>
            )}

            <Tooltip content={props.unacknowledgedAlarms > 0
              ? `${props.unacknowledgedAlarms} 条未确认报警${props.urgentAlarms ? '（含高优先级）' : ''}`
              : '报警中心（无未确认报警）'}>
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost hmi-topbar__alarm"
                data-urgent={props.urgentAlarms}
                data-active={props.alarmDrawerOpen}
                data-empty={props.unacknowledgedAlarms === 0 || undefined}
                aria-pressed={props.alarmDrawerOpen}
                aria-label={`报警中心，${props.unacknowledgedAlarms} 条未确认`}
                onClick={props.onToggleAlarmDrawer}
              >
                <IconBell size={15} />
                {props.unacknowledgedAlarms > 0
                  ? <span className="hmi-topbar__alarm-count tabular-nums">{props.unacknowledgedAlarms}</span>
                  : <span className="hmi-topbar__sr">报警</span>}
              </button>
            </Tooltip>

            <Tooltip content={props.muted ? '告警音已静音（点击恢复）' : '静音告警音'}>
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                data-active={props.muted}
                aria-pressed={props.muted}
                aria-label={props.muted ? '取消静音告警音' : '静音告警音'}
                onClick={props.onToggleMute}
              >
                {props.muted ? <IconMute size={15} /> : <IconSound size={15} />}
                <span className="hmi-topbar__sr">{props.muted ? '取消静音告警音' : '静音告警音'}</span>
              </button>
            </Tooltip>

            {props.onOpenTagManager && (
              <Tooltip content="点表管理">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  aria-label="点表管理"
                  aria-haspopup="dialog"
                  disabled={switching || saving}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true })
                    props.onOpenTagManager?.()
                  }}
                >
                  <IconGrid size={15} />
                  <span className="hmi-topbar__sr">点表管理</span>
                </button>
              </Tooltip>
            )}

            {props.onOpenEquipment && (
              <Tooltip content="设备管理 · 共用变量与操作入口">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  aria-label="设备管理"
                  aria-haspopup="dialog"
                  disabled={switching || saving}
                  onClick={props.onOpenEquipment}
                >
                  <IconEquipment size={15} />
                  <span className="hmi-topbar__sr">设备管理</span>
                </button>
              </Tooltip>
            )}

            {props.onOpenAssetManager && (
              <Tooltip content="工程图片素材库">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  aria-label="素材库"
                  aria-haspopup="dialog"
                  disabled={switching || saving}
                  onClick={props.onOpenAssetManager}
                >
                  <IconImage size={15} />
                  <span className="hmi-topbar__sr">素材库</span>
                </button>
              </Tooltip>
            )}

            {simulatorAvailable && (
              <Tooltip content={props.workspaceMode === 'root' ? '仿真面板 · 切换离线模拟与现场模式' : '仿真变量面板'}>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__simulator"
                  data-active={simulatorOpen}
                  aria-label="仿真面板"
                  aria-pressed={simulatorOpen}
                  onClick={props.onToggleSimulator}
                >
                  <IconPulse size={15} />
                  <span>仿真面板</span>
                </button>
              </Tooltip>
            )}

            {canAudit && (
              <Tooltip content="只读审计日志">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__icon-action"
                  data-active={props.auditDrawerOpen}
                  aria-label="审计日志"
                  aria-pressed={props.auditDrawerOpen}
                  onClick={props.onOpenAudit}
                >
                  <IconAudit size={15} />
                  <span className="hmi-topbar__sr">审计</span>
                </button>
              </Tooltip>
            )}

            {props.aiAvailable && (
              <Tooltip content={props.aiOpen ? '关闭 AI 助手' : '打开 AI 助手'}>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-topbar__ai"
                  data-active={props.aiOpen}
                  aria-pressed={props.aiOpen}
                  aria-label="AI 助手"
                  onClick={props.onToggleAi}
                >
                  <IconSparkle size={15} />
                  <span className="hmi-topbar__ai-label">AI 助手</span>
                </button>
              </Tooltip>
            )}
          </div>

          <Tooltip content={`${diagnosticsLabel}。检查已保存的工程配置、画面和变量绑定，不含未保存的草稿和现场报警。`}>
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost hmi-topbar__diag"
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
            </>
          )}

          <Tooltip content={theme === 'control-dark' ? '切换明亮主题' : '切换暗色主题'}>
            <button
              type="button"
              className="hmi-icon-btn hmi-topbar__theme"
              data-active={theme === 'control-dark'}
              aria-label={theme === 'control-dark' ? '切换明亮主题' : '切换暗色主题'}
              onClick={props.onToggleTheme}
            >
              {theme === 'control-dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
            </button>
          </Tooltip>

          {canEdit
            ? (
              <Tooltip content={editing ? '退出编辑回到运行态' : '进入画面编辑态'}>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--outline hmi-topbar__edit"
                  data-active={editing}
                  disabled={switching || saving}
                  onClick={props.onToggleEdit}
                >
                  {editing ? <IconSliders size={14} /> : <IconEdit size={14} />}
                  <span>{editing ? '退出编辑' : '编辑画面'}</span>
                </button>
              </Tooltip>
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
                    <span className="hmi-account__name">{auth.user.username}</span>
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
      </div>
    </header>
  )
}
