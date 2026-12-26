import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 56
const UNIT_H = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const deviceKinds = ['diode', 'thyristor', 'igbt'] as const
const directions = ['down', 'up'] as const

/**
 * 电力半导体器件（GB/T 4728.5：二极管 VD / 晶闸管 VT / IGBT）。
 */
export default function DiodeRectifier({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const deviceKind = oneOf(props, 'deviceKind', deviceKinds, 'diode')
  const direction = oneOf(props, 'direction', directions, 'down')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const color = colorOf(topology.state)
  const dash = dashOf(topology.state)

  const w = width > 0 ? width : UNIT_W
  const h = height > 0 ? height : UNIT_H
  const scale = Math.min(w / UNIT_W, h / UNIT_H)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (22 - UNIT_H / 2) * scale
  const bottomLeadStart = cy + (50 - UNIT_H / 2) * scale

  return (
    <div
      className="hmi-widget hmi-diode-rectifier"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-device-kind={deviceKind}
      data-direction={direction}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '半导体器件'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) ${direction === 'up' ? 'rotate(180)' : ''} translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
          {deviceKind === 'igbt' ? (
            <g stroke={color} fill="none" strokeWidth={2.1} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash}>
              <circle cx={28} cy={36} r={14} strokeWidth={1.7} />
              <line x1={16} y1={36} x2={22} y2={36} />
              <line x1={22} y1={28} x2={22} y2={44} />
              <line x1={25} y1={27} x2={25} y2={45} />
              <line x1={25} y1={31} x2={34} y2={24} />
              <line x1={34} y1={24} x2={34} y2={22} />
              <line x1={25} y1={41} x2={34} y2={48} />
              <path d="M30 43 L34 48 L29 48" />
            </g>
          ) : (
            <g stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash}>
              <polygon points="18,24 38,24 28,46" fill="none" />
              <line x1={18} y1={46} x2={38} y2={46} />
              <line x1={28} y1={22} x2={28} y2={24} />
              <line x1={28} y1={46} x2={28} y2={50} />
              {deviceKind === 'thyristor' && (
                <path data-gate="true" d="M35 46 L43 52 L47 52" fill="none" strokeWidth={1.8} />
              )}
            </g>
          )}
        </g>
      </svg>

      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
