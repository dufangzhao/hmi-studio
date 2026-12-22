import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import { formatCellReading, resolveReadingTone } from '../telemetry-card'
import '../_shared/widgets.css'

const aligns = ['left', 'center', 'right'] as const
const formats = ['decimal', 'integer', 'hex'] as const
const valueTones = ['auto', 'good', 'accent', 'warn', 'alarm'] as const

const TONE_COLOR: Record<string, string> = {
  good: 'var(--hmi-good)',
  accent: 'var(--hmi-accent)',
  warn: 'var(--hmi-alarm-medium, var(--hmi-alarm-warn))',
  alarm: 'var(--hmi-alarm-high)',
}

/**
 * 遥测数值框：数值格式化与质量判定统一走 `core/quality.ts`。
 * bad/uncertain 强制显示 `----` 弱化态，绝不回退到过期缓存值。
 */
export default function NumericBox({ props, values }: WidgetRenderProps) {
  const runtime = values.value
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const decimals = numberValue(props, 'decimals', 1)
  const format = oneOf(props, 'format', formats, 'decimal')
  const valueTone = oneOf(props, 'valueTone', valueTones, 'auto')
  const display = formatCellReading(runtime, { decimals, format })
  const tone = resolveReadingTone(runtime, {
    valueTone,
    warnHigh: typeof props.warnHigh === 'number' && Number.isFinite(props.warnHigh) ? props.warnHigh : undefined,
    alarmHigh: typeof props.alarmHigh === 'number' && Number.isFinite(props.alarmHigh) ? props.alarmHigh : undefined,
    warnLow: typeof props.warnLow === 'number' && Number.isFinite(props.warnLow) ? props.warnLow : undefined,
    alarmLow: typeof props.alarmLow === 'number' && Number.isFinite(props.alarmLow) ? props.alarmLow : undefined,
  })
  const label = text(props, 'label')
  const unit = text(props, 'unit')
  const valueStyle = reliable && tone !== 'auto' && TONE_COLOR[tone] ? { color: TONE_COLOR[tone] } : undefined

  return (
    <div
      className="hmi-numeric-box"
      data-quality={runtime?.quality ?? 'bad'}
      data-align={oneOf(props, 'align', aligns, 'center')}
      data-compact={booleanValue(props, 'compact', false)}
      data-value-tone={reliable ? tone : 'unknown'}
      title={reliable ? runtime?.id : '通讯中断 / 质量异常'}
    >
      {label && <span className="hmi-numeric-box-label">{label}</span>}
      <span className="hmi-numeric-box-value" style={valueStyle}>
        <span className="hmi-numeric-box-reading">
          <span>{display}</span>
          {unit && <span className="hmi-numeric-box-unit">{unit}</span>}
        </span>
      </span>
    </div>
  )
}
