import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 56
const UNIT_H = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const capacitorKinds = ['standard', 'polarized', 'bank'] as const

/**
 * 电容器（GB/T 4728.4 双平行极板，支持普通/极性直流/并联补偿电容组）。
 */
export default function Capacitor({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const rating = text(props, 'rating')
  const capacitorKind = oneOf(props, 'capacitorKind', capacitorKinds, 'standard')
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
  const topLeadEnd = cy + (31 - UNIT_H / 2) * scale
  const bottomLeadStart = cy + (41 - UNIT_H / 2) * scale

  return (
    <div
      className="hmi-widget hmi-capacitor"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-capacitor-kind={capacitorKind}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '电容器'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`} stroke={color} fill="none" strokeLinecap="round" strokeDasharray={dash}>
          {capacitorKind === 'bank' && (
            <rect x={11} y={20} width={34} height={32} rx={3} strokeWidth={1.6} />
          )}
          <line x1={16} y1={31} x2={40} y2={31} strokeWidth={2.6} />
          <line x1={16} y1={41} x2={40} y2={41} strokeWidth={2.6} />
          {capacitorKind === 'polarized' && (
            <g strokeWidth={1.6}>
              <line x1={38} y1={22} x2={44} y2={22} />
              <line x1={41} y1={19} x2={41} y2={25} />
            </g>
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
