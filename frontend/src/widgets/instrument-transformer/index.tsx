import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const

function reliableBool(sample: TagRuntimeValue | undefined, expectedId?: string): boolean | undefined {
  if (!sample) return undefined
  if (expectedId && sample.id !== expectedId) return undefined
  if (!isQualityReliable(sample.quality) || typeof sample.value !== 'boolean') return undefined
  return sample.value
}

export default function InstrumentTransformer({ props, values, tagBindings, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const kind = oneOf(props, 'kind', ['ct', 'pt'] as const, 'ct')
  const ratio = text(props, 'ratio')
  const showStatusBadge = booleanValue(props, 'showStatusBadge', false)
  const rangeLabel = text(props, 'rangeLabel')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')
  const state = topology.state
  const color = colorOf(state)
  const dash = dashOf(state)

  const shortedBound = Boolean(tagBindings?.shorted) || Object.hasOwn(values, 'shorted')
  const measuringBound = Boolean(tagBindings?.measuring) || Object.hasOwn(values, 'measuring')
  const rangeBound = Boolean(tagBindings?.rangeActive) || Object.hasOwn(values, 'rangeActive')
  const shortedVal = shortedBound ? reliableBool(values.shorted, tagBindings?.shorted) : undefined
  const measuringVal = measuringBound ? reliableBool(values.measuring, tagBindings?.measuring) : undefined
  const rangeVal = rangeBound ? reliableBool(values.rangeActive, tagBindings?.rangeActive) : undefined

  const showPills = showStatusBadge || shortedBound || measuringBound || rangeBound
  let secondaryState: 'conflict' | 'shorted' | 'measuring' | 'unconfirmed' | 'unknown' | 'not-measuring' | undefined
  let statusPill: { tone: 'alarm' | 'warning' | 'success' | 'unknown' | 'muted'; text: string } | null = null
  if (shortedBound && measuringBound) {
    if (shortedVal === undefined || measuringVal === undefined) {
      secondaryState = 'unknown'
      statusPill = { tone: 'unknown', text: '状态未知' }
    } else if (shortedVal && measuringVal) {
      secondaryState = 'conflict'
      statusPill = { tone: 'alarm', text: '短接冲突' }
    } else if (shortedVal && !measuringVal) {
      secondaryState = 'shorted'
      statusPill = { tone: 'warning', text: '二次短接' }
    } else if (!shortedVal && measuringVal) {
      secondaryState = 'measuring'
      statusPill = { tone: 'success', text: '测量' }
    } else {
      secondaryState = 'unconfirmed'
      statusPill = { tone: 'unknown', text: '未确认' }
    }
  } else if (shortedBound) {
    if (shortedVal === undefined) {
      secondaryState = 'unknown'
      statusPill = { tone: 'unknown', text: '状态未知' }
    } else if (shortedVal) {
      secondaryState = 'shorted'
      statusPill = { tone: 'warning', text: '二次短接' }
    } else {
      secondaryState = 'measuring'
      statusPill = { tone: 'success', text: '测量' }
    }
  } else if (measuringBound) {
    if (measuringVal === undefined) {
      secondaryState = 'unknown'
      statusPill = { tone: 'unknown', text: '状态未知' }
    } else if (measuringVal) {
      secondaryState = 'measuring'
      statusPill = { tone: 'success', text: '测量' }
    } else {
      secondaryState = 'not-measuring'
      statusPill = { tone: 'muted', text: '未测量' }
    }
  }

  const hasConflict = secondaryState === 'conflict'
  const rangePill = showPills && rangeVal === true && rangeLabel
    ? { tone: 'accent' as const, text: rangeLabel }
    : null

  const secondaryColor = hasConflict ? 'var(--hmi-alarm-high)' : color

  const w = width > 0 ? width : 52
  const h = height > 0 ? height : 64
  const cx = w / 2
  const cy = h / 2

  return (
    <div
      className="hmi-widget hmi-transformer"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-secondary-state={secondaryState}
    >
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${label || kind.toUpperCase()} 互感器`}>
        {kind === 'ct' ? (
          <>
            <line x1={cx} y1={0} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <circle cx={cx} cy={cy} r={Math.min(w, h) * 0.24} fill="none" stroke={secondaryColor} strokeDasharray={dash} strokeWidth={2} />
            <line x1={cx + Math.min(w, h) * 0.24} y1={cy} x2={w - 4} y2={cy} stroke={secondaryColor} strokeWidth={1.6} />
          </>
        ) : (
          <>
            <line x1={cx} y1={0} x2={cx} y2={cy - 14} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <line x1={cx} y1={cy + 14} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <circle cx={cx} cy={cy - 6} r={9} fill="var(--hmi-surface)" stroke={color} strokeDasharray={dash} strokeWidth={2} />
            <circle cx={cx} cy={cy + 6} r={9} fill="var(--hmi-surface)" stroke={secondaryColor} strokeDasharray={dash} strokeWidth={2} />
          </>
        )}
      </svg>
      {(statusPill || rangePill) && (
        <span className="hmi-it-badges">
          {statusPill && <span className="hmi-symbol-badge hmi-symbol-badge--inline" data-tone={statusPill.tone}>{statusPill.text}</span>}
          {rangePill && <span className="hmi-symbol-badge hmi-symbol-badge--inline" data-tone={rangePill.tone}>{rangePill.text}</span>}
        </span>
      )}
      {ratio && <span className="hmi-symbol-caption">{ratio}</span>}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
