import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { oneOf, text } from '../_shared/props'
import { readStyle, resolveWidgetIcon, styleData } from '../_shared/style'
import '../_shared/widgets.css'

const variants = ['primary', 'danger', 'neutral'] as const

/**
 * 命令按钮外观。
 *
 * 按下后的确认弹窗完全由画布 `.hmi-widget-host[data-faceplate]` 打开，
 * 控件内不挂 onClick，避免与画布激活通道重复触发一次弹窗。
 * 运行态只追加动作反馈点，不改变按钮的视觉主色语义。
 */
export default function PushButton({ props, values, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '启动')
  const variant = oneOf(props, 'variant', variants, 'primary')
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

  return (
    <div
      className="hmi-widget hmi-push-button" data-variant={variant} data-run={mode === 'run'}
      data-feedback={state} aria-label={`${label}，反馈：${feedbackText}`}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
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
        {mode === 'run' && (
          <span
            className="hmi-push-button-feedback" data-state={state}
            title={feedbackText} aria-label={`反馈：${feedbackText}`}
          />
        )}
      </span>
    </div>
  )
}
