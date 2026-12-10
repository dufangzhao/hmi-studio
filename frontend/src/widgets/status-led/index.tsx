import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['left', 'right', 'top', 'bottom'] as const
const onColors = ['good', 'alarm', 'warn', 'accent'] as const
const offColors = ['muted', 'good', 'alarm', 'warn'] as const

const onToken = {
  good: 'var(--hmi-good)',
  alarm: 'var(--hmi-alarm-high)',
  warn: 'var(--hmi-alarm-warn)',
  accent: 'var(--hmi-accent)',
} as const

const offToken = {
  muted: 'var(--hmi-deenergized)',
  good: 'var(--hmi-good)',
  alarm: 'var(--hmi-alarm-high)',
  warn: 'var(--hmi-alarm-warn)',
} as const

/** 遥信状态灯：bool 或整型 0/非 0 视为点亮，质量异常一律熄灭 + 琥珀虚线环 + `?`。 */
export default function StatusLed({ props, values }: WidgetRenderProps) {
  const runtime = values.state
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const lit = reliable && (runtime.value === true || (typeof runtime.value === 'number' && runtime.value !== 0))
  const color = lit
    ? onToken[oneOf(props, 'onColor', onColors, 'good')]
    : offToken[oneOf(props, 'offColor', offColors, 'muted')]
  const label = text(props, 'label', '状态')

  return (
    <div className="hmi-status-led" data-position={oneOf(props, 'labelPosition', labelPositions, 'right')}>
      <span
        className="hmi-status-led-lamp"
        data-quality={runtime?.quality ?? 'bad'}
        style={reliable
          ? { background: color, boxShadow: lit ? `0 0 0 2px color-mix(in srgb, ${color} 24%, transparent)` : undefined }
          : undefined}
      >
        {!reliable && <span className="hmi-status-led-mark">?</span>}
      </span>
      {label && <span className="hmi-status-led-text">{label}</span>}
    </div>
  )
}
