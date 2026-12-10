import type { ScreenIndexEntry } from '../contracts'
import type { ConnectionStatus } from '../services/wsClient'
import {
  IconEdit, IconError, IconLogo, IconMoon, IconPulse, IconSliders, IconSun, IconWarning,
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
  theme: 'engineering-light' | 'control-dark'
  editing: boolean
  canEdit: boolean
  simulatorAvailable: boolean
  simulatorOpen: boolean
  diagnosticErrors: number | null
  switching: boolean
  saving: boolean
  onSelectScreen: (screenId: string) => void
  onToggleTheme: () => void
  onToggleEdit: () => void
  onToggleSimulator: () => void
  onOpenDiagnostics: () => void
  lastSyncLabel: string
}

export function TopBar(props: TopBarProps) {
  const {
    projectName, screens, activeScreenId, status, theme, editing, canEdit,
    simulatorAvailable, simulatorOpen, diagnosticErrors, switching, saving,
  } = props
  const diagnosticsTone = diagnosticErrors === null
    ? 'muted'
    : diagnosticErrors > 0 ? 'bad' : 'good'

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
          title={`WebSocket ${STATUS_TEXT[status]} · 最近同步 ${props.lastSyncLabel}`}
        >
          <span className="hmi-status-pill__dot" aria-hidden="true" />
          {STATUS_TEXT[status]}
        </span>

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
          className="hmi-btn hmi-btn--ghost"
          onClick={props.onToggleTheme}
          title="切换 engineering-light / control-dark"
        >
          {theme === 'control-dark' ? <IconSun size={14} /> : <IconMoon size={14} />}
          <span>{theme === 'control-dark' ? '浅蓝' : '暗色'}</span>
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
      </div>
    </header>
  )
}
