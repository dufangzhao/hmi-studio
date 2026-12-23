import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const tones = ['good', 'warn', 'alarm', 'accent'] as const

const toneToken = {
  good: '--hmi-good',
  warn: '--hmi-alarm-warn',
  alarm: '--hmi-alarm-high',
  accent: '--hmi-accent',
} as const

/**
 * 状态徽标：`state` 为可靠真值时展示成立文案与色调，可靠假值展示不成立文案。
 *
 * 未绑定或质量异常统一灰底「未知」，并强制关闭闪烁——
 * 不确定的状态不应该用闪动制造紧迫感。
 */
export default function StatusBadge({ props, values, tagBindings }: WidgetRenderProps) {
  const onText = text(props, 'onText', '允许并网')
  const offText = text(props, 'offText', '禁止并网')
  const unknownText = text(props, 'unknownText', '状态未知')
  const onTone = oneOf(props, 'onTone', tones, 'good')
  const offTone = oneOf(props, 'offTone', tones, 'alarm')
  const blink = booleanValue(props, 'blink', false)
  const showIcon = booleanValue(props, 'showIcon', true)
  const runtime = values.state
  const matchesBinding = !tagBindings?.state || runtime?.id === tagBindings.state
  const reliable = runtime !== undefined && matchesBinding && isQualityReliable(runtime.quality) && typeof runtime.value === 'boolean'
  const on = reliable && runtime.value === true
  const tone = on ? onTone : offTone
  const labelText = reliable ? (on ? onText : offText) : unknownText
  const bgAlpha = tone === 'alarm' ? '14%' : '8%'
  const borderAlpha = tone === 'alarm' ? '55%' : '32%'
  const style = reliable
    ? {
        color: `var(${toneToken[tone]})`,
        background: `color-mix(in srgb, var(${toneToken[tone]}) ${bgAlpha}, var(--hmi-surface))`,
        borderColor: `color-mix(in srgb, var(${toneToken[tone]}) ${borderAlpha}, var(--hmi-border))`,
      }
    : undefined

  return (
    <div
      className="hmi-widget hmi-status-badge" data-tone={reliable ? tone : 'unknown'}
      data-blink={reliable && blink} role="status" aria-label={labelText} style={style}
    >
      {showIcon && <StatusIcon stable={reliable ? on : undefined} />}
      <span className="hmi-status-badge-text">{labelText}</span>
    </div>
  )
}

function StatusIcon({ stable }: { stable: boolean | undefined }) {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      {stable === undefined
        ? <text
            x={6} y={6} textAnchor="middle" dominantBaseline="central" fill="currentColor"
            fontSize={9} fontWeight={700} stroke="none"
          >?</text>
        : <circle
            cx={6} cy={6} r={3.4} fill={stable ? 'currentColor' : 'none'} stroke="currentColor"
            strokeWidth={1.4}
          />}
    </svg>
  )
}
