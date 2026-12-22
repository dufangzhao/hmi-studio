import type { WidgetRenderProps } from '../../contracts'
import { roleAllows } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { useControlChecks } from '../../faceplates/ControlConditions'
import { useAuth } from '../../services/authStore'
import { useConnectionStatus } from '../../services/realtimeStore'
import { booleanValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

/**
 * 分合闸组：合闸/分闸双按钮 + 分合位反馈。
 *
 * 两个动作的确认与联锁判定统一由 `command-panel` 承担，控件只呈现当前状态。
 * 反馈不可信时两键均显示为不可操作，不把未知分合位画成「已分闸」。
 */
export default function SwitchPair({ props, values, mode, controlCatalog, controlReadonly, tagBindings }: WidgetRenderProps) {
  const label = text(props, 'label', '1QF')
  const closeText = text(props, 'closeText', '合闸')
  const openText = text(props, 'openText', '分闸')
  const showStatus = booleanValue(props, 'showStatus', true)
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'status')
  const runtime = values.status
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality) && typeof runtime.value === 'boolean'
  const closed = reliable ? runtime.value === true : undefined
  const state = !bound ? 'unbound' : !reliable ? 'unknown' : closed ? 'closed' : 'open'
  const statusText = closed === true ? '已合闸' : closed === false ? '已分闸' : state === 'unbound' ? '状态未绑定' : '状态未知'
  const auth = useAuth()
  const connected = useConnectionStatus() === 'connected'
  const policy = useControlChecks(tagBindings ?? {}, controlCatalog, auth.user?.role)
  const actionable = mode === 'run' && reliable && !controlReadonly && connected &&
    auth.ready && auth.authenticated && !auth.sessionExpired && roleAllows(auth.user?.role, 'operator') &&
    !isInterlockActive(values.interlock, Object.hasOwn(values, 'interlock'))
  const noClose = !actionable || closed === true || !!policy.cmdClose?.reason || !tagBindings?.cmdClose
  const noOpen = !actionable || closed === false || !!policy.cmdOpen?.reason || !tagBindings?.cmdOpen
  const accent = state === 'unknown' || state === 'unbound'
    ? 'var(--hmi-unknown)'
    : toneColor(style.tone) ?? 'var(--hmi-border)'

  return (
    <div
      className="hmi-widget hmi-switch-pair"
      data-state={state}
      data-run={mode === 'run'}
      {...styleData(style)}
      style={{ borderColor: accent }}
      aria-label={`${label}，${statusText}`}
      title={runtime?.id ? `${runtime.id} · ${runtime.quality}` : statusText}
    >
      <span className="hmi-switch-pair__label" style={{ color: toneColor(style.tone) }}>{label}</span>
      {showStatus && <span className="hmi-switch-pair__status" data-state={state}>{statusText}</span>}
      <span className="hmi-switch-pair__actions" role="group" aria-label={`${label} 分合闸`}>
        <span
          className="hmi-switch-pair__button" data-action="close" data-active={closed === true}
          data-disabled={noClose} aria-disabled={noClose} title={policy.cmdClose?.reason}
        >{closeText}</span>
        <span
          className="hmi-switch-pair__button" data-action="open" data-active={closed === false}
          data-disabled={noOpen} aria-disabled={noOpen} title={policy.cmdOpen?.reason}
        >{openText}</span>
      </span>
    </div>
  )
}
