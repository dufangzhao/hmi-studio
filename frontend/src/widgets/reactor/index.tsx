import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 56
const UNIT_H = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

/**
 * 电抗器 / 电感（GB/T 4728.4 连续半圆线圈 + 可选铁芯竖线）。
 */
export default function Reactor({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const rating = text(props, 'rating')
  const ironCore = booleanValue(props, 'ironCore', true)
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
  const topLeadEnd = cy + (18 - UNIT_H / 2) * scale
  const bottomLeadStart = cy + (54 - UNIT_H / 2) * scale

  return (
    <div className="hmi-widget hmi-reactor" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '电抗器'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
          <path
            data-coil="true"
            d="M28 18 A6 6 0 0 1 28 30 A6 6 0 0 1 28 42 A6 6 0 0 1 28 54"
            fill="none"
            stroke={color}
            strokeWidth={2.3}
            strokeLinecap="round"
            strokeDasharray={dash}
          />
          {ironCore && (
            <line
              data-iron-core="true"
              x1={38} y1={18} x2={38} y2={54}
              stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeDasharray={dash}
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
