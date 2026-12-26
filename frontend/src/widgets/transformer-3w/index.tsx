import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const UNIT = 112

/**
 * 三绕组变压器（GB/T 4728.6 品字形空心三环相交画法，全部圆弧完整可见）。
 */
export default function Transformer3W({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const ratio = text(props, 'ratio')
  const rating = text(props, 'rating')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'left')
  const status = values.status
  const reliable = status !== undefined && !isUnreliable(status)
  const energized = reliable && status.value === true
  const color = reliable
    ? (energized ? 'var(--hmi-energized)' : 'var(--hmi-deenergized)')
    : 'var(--hmi-unknown)'
  const dash = reliable ? undefined : '4 3'
  const topState = topology.ports.top ?? topology.state
  const blState = topology.ports.bottomLeft ?? topology.state
  const brState = topology.ports.bottomRight ?? topology.state

  const w = width > 0 ? width : UNIT
  const h = height > 0 ? height : UNIT
  const scale = Math.min(w, h) / UNIT
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (18 - UNIT / 2) * scale
  const blLeadX = cx + (38 - UNIT / 2) * scale
  const brLeadX = cx + (74 - UNIT / 2) * scale
  const bottomLeadStart = cy + (88 - UNIT / 2) * scale

  return (
    <div className="hmi-widget hmi-transformer" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '三绕组变压器'} ${reliable ? (energized ? '带电' : '失电') : '未知'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottomLeft" x1={w * 0.28} y1={h} x2={blLeadX} y2={bottomLeadStart} stroke={colorOf(blState)} strokeDasharray={dashOf(blState)} strokeWidth={2.2} />
        <line data-lead="bottomRight" x1={w * 0.72} y1={h} x2={brLeadX} y2={bottomLeadStart} stroke={colorOf(brState)} strokeDasharray={dashOf(brState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT / 2} ${-UNIT / 2})`}>
          <circle cx={56} cy={38} r={20} fill="none" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <circle cx={38} cy={68} r={20} fill="none" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <circle cx={74} cy={68} r={20} fill="none" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <path d="M 56 26 L 56 34 M 56 34 L 50 40 M 56 34 L 62 40" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeDasharray={dash} />
          <polygon points="35,62 29,75 41,75" fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeDasharray={dash} />
          <path d="M 77 62 L 77 70 M 77 70 L 71 75 M 77 70 L 83 75" fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeDasharray={dash} />
          {!reliable && (
            <g>
              <circle cx={92} cy={20} r={7} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
              <text x={92} y={20} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)" fontFamily="var(--hmi-font-mono)" fontSize={9} fontWeight={700}>?</text>
            </g>
          )}
        </g>
      </svg>
      {(ratio || rating) && (
        <span className="hmi-symbol-caption">{ratio}{ratio && rating ? ' · ' : ''}{rating}</span>
      )}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
