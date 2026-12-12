import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

/**
 * 拨动开关：二态使能/辅助回路的可视状态。
 *
 * 目标值由 `command-panel` 依据当前状态显式选择（开启写 true，关闭写 false），
 * 控件本身不下发指令。状态缺失或质量不可信时显示「未知」，不把开关画成关闭态。
 */
export default function ToggleSwitch({ props, values, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '模式使能')
  const onText = text(props, 'onText', '开启')
  const offText = text(props, 'offText', '关闭')
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'state')
  const runtime = values.state
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality) && typeof runtime.value === 'boolean'
  const on = reliable ? runtime.value === true : undefined
  const state = !bound ? 'unbound' : !reliable ? 'unknown' : on ? 'on' : 'off'
  const statusText = on === true ? onText : on === false ? offText : state === 'unbound' ? '状态未绑定' : '状态未知'
  const accent = state === 'unknown' || state === 'unbound'
    ? 'var(--hmi-unknown)'
    : toneColor(style.tone) ?? 'var(--hmi-border)'

  return (
    <div
      className="hmi-widget hmi-toggle" data-state={state} data-on={on === true}
      data-run={mode === 'run'} {...styleData(style)}
      style={{ borderColor: accent }}
      aria-label={`${label}，${statusText}`}
      title={runtime?.id ? `${runtime.id} · ${runtime.quality}` : statusText}
    >
      <span className="hmi-toggle__label" style={{ color: toneColor(style.tone) }}>{label}</span>
      <span className="hmi-toggle__track" aria-hidden="true"><span className="hmi-toggle__knob" /></span>
      <span className="hmi-toggle__text" data-state={state}>{statusText}</span>
    </div>
  )
}
