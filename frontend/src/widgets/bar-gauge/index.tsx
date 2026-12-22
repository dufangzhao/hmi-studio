import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import './bar-gauge.css'

export default function BarGauge({ props, values, tagBindings, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const unit = text(props, 'unit')
  const min = numberValue(props, 'min', 0)
  const max = numberValue(props, 'max', 100)
  const decimals = numberValue(props, 'decimals', 1)
  const orientation = oneOf(props, 'orientation', ['horizontal', 'vertical'] as const, 'horizontal')
  const showTicks = booleanValue(props, 'showTicks', true)
  const showPercent = booleanValue(props, 'showPercent', false)

  const warnHigh = typeof props.warnHigh === 'number' && Number.isFinite(props.warnHigh) ? props.warnHigh : undefined
  const alarmHigh = typeof props.alarmHigh === 'number' && Number.isFinite(props.alarmHigh) ? props.alarmHigh : undefined
  const warnLow = typeof props.warnLow === 'number' && Number.isFinite(props.warnLow) ? props.warnLow : undefined
  const alarmLow = typeof props.alarmLow === 'number' && Number.isFinite(props.alarmLow) ? props.alarmLow : undefined

  const runtime = values.value
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality) && typeof runtime.value === 'number' && Number.isFinite(runtime.value)
  const numericVal = reliable ? (runtime.value as number) : null
  const span = max > min ? max - min : 1
  const ratio = numericVal !== null ? Math.max(0, Math.min(1, (numericVal - min) / span)) : 0
  const percent = Math.round(ratio * 100)

  let tone: 'good' | 'warn' | 'alarm' = 'good'
  if (numericVal !== null) {
    if ((alarmHigh !== undefined && numericVal >= alarmHigh) || (alarmLow !== undefined && numericVal <= alarmLow)) {
      tone = 'alarm'
    } else if ((warnHigh !== undefined && numericVal >= warnHigh) || (warnLow !== undefined && numericVal <= warnLow)) {
      tone = 'warn'
    }
  }

  const display = reliable
    ? (showPercent ? `${percent}%` : `${formatTagValue(runtime, { decimals })}${unit ? ` ${unit}` : ''}`)
    : '----'
  const boundTagId = tagBindings?.value || runtime?.id
  const clickable = mode === 'run' && Boolean(boundTagId)

  return (
    <div
      className="hmi-widget hmi-bar-gauge"
      data-orientation={orientation}
      data-clickable={clickable}
      title={reliable ? `${label || boundTagId}: ${display}` : '通讯中断 / 质量异常'}
      onClick={clickable
        ? () => window.dispatchEvent(new CustomEvent('hmi:open-trend', { detail: { tagId: boundTagId } }))
        : undefined}
    >
      <div className="hmi-bar-gauge-head">
        {label && <span className="hmi-bar-gauge-label">{label}</span>}
        <span className="hmi-bar-gauge-val" data-tone={tone} data-unknown={!reliable}>
          {display}
        </span>
      </div>
      <div className="hmi-bar-gauge-track" data-unknown={!reliable}>
        {reliable && (
          <div
            className="hmi-bar-gauge-fill"
            data-tone={tone}
            style={orientation === 'vertical' ? { height: `${percent}%` } : { width: `${percent}%` }}
          />
        )}
      </div>
      {showTicks && orientation === 'horizontal' && (
        <div className="hmi-bar-gauge-ticks">
          <span>{min}</span>
          <span>{Math.round((min + max) / 2)}</span>
          <span>{max}</span>
        </div>
      )}
    </div>
  )
}
