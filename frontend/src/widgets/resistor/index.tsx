import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, fitSymbol } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const resistorKinds = ['fixed', 'variable', 'braking'] as const

/**
 * 电阻器 / 制动电阻 / 负载箱（GB/T 4728.4 标准矩形电阻符号）。
 */
export default function Resistor({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const rating = text(props, 'rating')
  const resistorKind = oneOf(props, 'resistorKind', resistorKinds, 'fixed')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const color = colorOf(topology.state)
  const dash = dashOf(topology.state)

  const { w, h, cx, transform, y } = fitSymbol(width, height, defaultSize, 28, 36)
  const topLeadEnd = y(18)
  const bottomLeadStart = y(54)

  return (
    <div
      className="hmi-widget hmi-resistor"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-resistor-kind={resistorKind}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '电阻器'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2} />

        <g transform={transform}>
          <rect
            className="hmi-symbol-body"
            x={19} y={18} width={18} height={36} rx={1.5}
            fill="var(--hmi-surface)" stroke={color} strokeWidth={2.2} strokeDasharray={dash}
          />
          {resistorKind === 'variable' && (
            <g stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none" strokeDasharray={dash}>
              <line x1={12} y1={48} x2={44} y2={24} />
              <path d="M38 23 L44 24 L42 30" />
            </g>
          )}
          {resistorKind === 'braking' && (
            <path
              d="M23 27 L33 33 L23 39 L33 45"
              fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash}
            />
          )}
        </g>
      </svg>

      {rating && <span className="hmi-symbol-caption">{rating}</span>}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
