import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const UNIT = 112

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

  return (
    <div className="hmi-widget hmi-transformer" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '三绕组变压器'} ${reliable ? (energized ? '带电' : '失电') : '未知'}`}
      >
        <line x1={cx} y1={0} x2={cx} y2={cy - 34 * scale} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line x1={w * 0.28} y1={cy + 34 * scale} x2={w * 0.28} y2={h} stroke={colorOf(blState)} strokeDasharray={dashOf(blState)} strokeWidth={2.2} />
        <line x1={w * 0.72} y1={cy + 34 * scale} x2={w * 0.72} y2={h} stroke={colorOf(brState)} strokeDasharray={dashOf(brState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT / 2} ${-UNIT / 2})`}>
          <circle cx={56} cy={38} r={20} fill="var(--hmi-surface)" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <circle cx={40} cy={68} r={20} fill="var(--hmi-surface)" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <circle cx={72} cy={68} r={20} fill="var(--hmi-surface)" stroke={color} strokeWidth={2.3} strokeDasharray={dash} />
          <path d="M 56 30 L 56 38 M 56 38 L 49 44 M 56 38 L 63 44" fill="none" stroke={color} strokeWidth={1.6} />
          <polygon points="40,59 33,73 47,73" fill="none" stroke={color} strokeWidth={1.5} />
          <path d="M 72 60 L 72 68 M 72 68 L 65 74 M 72 68 L 79 74" fill="none" stroke={color} strokeWidth={1.5} />
          {!reliable && (
            <g>
              <circle cx={90} cy={22} r={7} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
              <text x={90} y={22} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)" fontFamily="var(--hmi-font-mono)" fontSize={9} fontWeight={700}>?</text>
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
