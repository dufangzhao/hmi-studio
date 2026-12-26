import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 52
const UNIT_H = 64
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

function reliableBool(sample: TagRuntimeValue | undefined, expectedId?: string): boolean | undefined {
  if (!sample) return undefined
  if (expectedId && sample.id !== expectedId) return undefined
  if (!isQualityReliable(sample.quality) || typeof sample.value !== 'boolean') return undefined
  return sample.value
}

export default function InstrumentTransformer({ props, values, tagBindings, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const kind = oneOf(props, 'kind', ['ct', 'pt', 'hall'] as const, 'ct')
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

  const w = width > 0 ? width : UNIT_W
  const h = height > 0 ? height : UNIT_H
  const scale = Math.min(w / UNIT_W, h / UNIT_H)
  const cx = w / 2
  const cy = h / 2
  const ptTopEnd = cy + (16 - UNIT_H / 2) * scale
  const ptBottomStart = cy + (48 - UNIT_H / 2) * scale

  return (
    <div
      className="hmi-widget hmi-transformer"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-kind={kind}
      data-secondary-state={secondaryState}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || kind.toUpperCase()} 互感器`}
      >
        {kind === 'ct' ? (
          <>
            <line data-lead="through" x1={cx} y1={0} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
              <circle cx={26} cy={32} r={11} fill="none" stroke={secondaryColor} strokeDasharray={dash} strokeWidth={2.1} />
              <line x1={37} y1={32} x2={48} y2={32} stroke={secondaryColor} strokeWidth={1.8} strokeLinecap="round" />
            </g>
          </>
        ) : kind === 'hall' ? (
          <>
            <line data-lead="through" x1={cx} y1={0} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
              <rect
                x={14} y={22} width={24} height={20} rx={2}
                fill="none" stroke={secondaryColor} strokeDasharray={dash} strokeWidth={2}
              />
              <line x1={38} y1={32} x2={48} y2={32} stroke={secondaryColor} strokeWidth={1.8} strokeLinecap="round" />
              <circle cx={48} cy={32} r={1.8} fill={secondaryColor} />
            </g>
          </>
        ) : (
          <>
            <line data-lead="top" x1={cx} y1={0} x2={cx} y2={ptTopEnd} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <line data-lead="bottom" x1={cx} y1={ptBottomStart} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
              {/* 双绕组空心相交圆环（fill="none"），保证上下两个绕组圆弧均完整可见 */}
              <circle cx={26} cy={26} r={10} fill="none" stroke={color} strokeDasharray={dash} strokeWidth={2.1} />
              <circle cx={26} cy={38} r={10} fill="none" stroke={secondaryColor} strokeDasharray={dash} strokeWidth={2.1} />
            </g>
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
