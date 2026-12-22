import { screenTarget } from '../../core/screenTarget'
import type { KeyboardEvent, MouseEvent } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, resolveWidgetIcon, styleData } from '../_shared/style'
import '../_shared/widgets.css'

const variants = ['primary', 'danger', 'neutral'] as const
const actions = ['write', 'navigate', 'open-popup'] as const

/**
 * 命令按钮外观。
 *
 * - `action === 'write'` 且 `directConfirm === false`（默认）：由画布双击打开受控 `command-panel`；
 * - `action === 'write'` 且 `directConfirm === true`：运行态单击直接打开受控 `command-panel` 的显式确认屏，
 *   单击本身不发任何写请求，完整复用屏幕范围、版本凭据、联锁与权限校验；
 * - `action === 'open-popup'` / `'navigate'`：运行态派发 `hmi:open-popup` / `hmi:navigate`。
 */
export default function PushButton({ nodeId, props, values, mode, onOpenFaceplate, controlCatalog }: WidgetRenderProps) {
  const label = text(props, 'label', '启动')
  const variant = oneOf(props, 'variant', variants, 'primary')
  const action = oneOf(props, 'action', actions, 'write')
  const targetScreen = screenTarget(props.targetScreen)
  const targetPopup = screenTarget(props.targetPopup)
  const directConfirm = booleanValue(props, 'directConfirm', false)

  const feedback = values.feedback
  const reliable = feedback !== undefined && isQualityReliable(feedback.quality)
  const on = reliable && feedback.value === true
  const state = feedback === undefined ? 'unbound' : !reliable ? 'unknown' : on ? 'on' : 'off'
  const feedbackText = feedback === undefined
    ? '未绑定反馈'
    : !reliable
      ? '反馈未知'
      : on ? '已动作' : '未动作'
  const style = readStyle(props)
  const icon = resolveWidgetIcon(props.icon)

  const navTargetId = action === 'open-popup'
    ? (targetPopup || targetScreen)
    : action === 'navigate'
      ? targetScreen
      : ''
  const isNavAction = mode === 'run' && action !== 'write'
  const isDirectWritePanel = mode === 'run' && action === 'write' && directConfirm
  const handleCustomAction = isNavAction || isDirectWritePanel

  function triggerAction() {
    if (action === 'open-popup') {
      if (navTargetId) window.dispatchEvent(new CustomEvent('hmi:open-popup', { detail: { screenId: navTargetId } }))
      return
    }
    if (action === 'navigate') {
      if (navTargetId) window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: navTargetId } }))
      return
    }
    if (action === 'write' && directConfirm) {
      // 仅打开受控命令面板（显式确认屏），绝不在按钮单击时直接发送写指令。
      onOpenFaceplate('command-panel', nodeId)
    }
  }

  function onClick(event: MouseEvent) {
    if (!handleCustomAction) return
    event.stopPropagation()
    triggerAction()
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!isNavAction) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    triggerAction()
  }

  const ariaLabel = action === 'write'
    ? `${label}，反馈：${feedbackText}`
    : navTargetId
      ? `${label}，${action === 'open-popup' ? '打开弹窗' : '跳转到'} ${controlCatalog?.screenNames?.get(navTargetId) ?? navTargetId}`
      : `${label}，未配置目标`

  return (
    <div
      className="hmi-widget hmi-push-button" data-variant={variant} data-run={mode === 'run'}
      data-feedback={state} aria-label={ariaLabel}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
      data-direct-action={handleCustomAction ? 'true' : undefined}
      role={isNavAction ? 'button' : undefined}
      tabIndex={isNavAction ? 0 : undefined}
      aria-disabled={isNavAction && !navTargetId ? 'true' : undefined}
      onClick={handleCustomAction ? onClick : undefined}
      onKeyDown={isNavAction ? onKeyDown : undefined}
      {...styleData(style, ['variant'])}
    >
      <span className="hmi-push-button-face">
        {icon.kind === 'asset' && <img className="hmi-generic-icon" src={icon.url} alt="" draggable={false} />}
        {icon.kind === 'glyph' && (
          <svg className="hmi-generic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            {icon.paths.map((path) => (
              <path key={path} d={path} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
            ))}
          </svg>
        )}
        <span className="hmi-push-button-text">{label}</span>
        {mode === 'run' && action === 'write' && (
          <span
            className="hmi-push-button-feedback" data-state={state}
            title={feedbackText} aria-label={`反馈：${feedbackText}`}
          />
        )}
      </span>
    </div>
  )
}
