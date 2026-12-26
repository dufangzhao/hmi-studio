import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 56
const UNIT_H = 52
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const groundKinds = ['pe', 'functional', 'chassis', 'star-short'] as const

/**
 * 接地与三相星点短接符号（GB/T 4728.2）：
 * - pe：圆圈内三横线保护接地
 * - functional：经典三横线工作接地
 * - chassis：机壳/车体斜齿接地
 * - star-short：三相短路星点（└┴┘），用于电机短路试验旁路接触器下端
 */
export default function GroundPe({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const groundKind = oneOf(props, 'groundKind', groundKinds, 'pe')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'bottom')

  const state = topology.ports.top ?? topology.state
  const color = colorOf(state)
  const dash = dashOf(state)

  const w = width > 0 ? width : UNIT_W
  const h = height > 0 ? height : UNIT_H
  const scale = Math.min(w / UNIT_W, h / UNIT_H)
  const cx = w / 2
  const cy = h / 2
  const leadEnd = cy + (24 - UNIT_H / 2) * scale

  return (
    <div
      className="hmi-widget hmi-ground-pe"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-ground-kind={groundKind}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || (groundKind === 'star-short' ? '三相短路星点' : '接地')}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={leadEnd} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`} stroke={color} fill="none" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash}>
          {groundKind === 'pe' && (
            <>
              <circle cx={28} cy={31} r={14} strokeWidth={1.8} />
              <line x1={28} y1={22} x2={28} y2={28} strokeWidth={2} />
              <line x1={19} y1={28} x2={37} y2={28} strokeWidth={2} />
              <line x1={22} y1={33} x2={34} y2={33} strokeWidth={2} />
              <line x1={25} y1={38} x2={31} y2={38} strokeWidth={2} />
            </>
          )}
          {groundKind === 'functional' && (
            <>
              <line x1={28} y1={22} x2={28} y2={28} strokeWidth={2.2} />
              <line x1={14} y1={28} x2={42} y2={28} strokeWidth={2.2} />
              <line x1={19} y1={34} x2={37} y2={34} strokeWidth={2.2} />
              <line x1={24} y1={40} x2={32} y2={40} strokeWidth={2.2} />
            </>
          )}
          {groundKind === 'chassis' && (
            <>
              <line x1={28} y1={22} x2={28} y2={29} strokeWidth={2.2} />
              <line x1={15} y1={29} x2={41} y2={29} strokeWidth={2.2} />
              <line x1={18} y1={29} x2={13} y2={39} strokeWidth={2} />
              <line x1={28} y1={29} x2={23} y2={39} strokeWidth={2} />
              <line x1={38} y1={29} x2={33} y2={39} strokeWidth={2} />
            </>
          )}
          {groundKind === 'star-short' && (
            <g data-star-short="true">
              <line x1={14} y1={22} x2={14} y2={36} strokeWidth={2.2} />
              <line x1={28} y1={22} x2={28} y2={36} strokeWidth={2.2} />
              <line x1={42} y1={22} x2={42} y2={36} strokeWidth={2.2} />
              <line x1={14} y1={36} x2={42} y2={36} strokeWidth={2.6} />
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
