import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 44
const UNIT_H = 56
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const plugKinds = ['chevron-down', 'chevron-up', 'plug-socket', 'circle-slash'] as const

/**
 * 插头插座 / 电缆快接插件（GB/T 4728.3）。
 * 覆盖馈线出线三角插头（chevron-down/up）、插头插座对（plug-socket）与出柜快接圆斜杠（circle-slash）。
 */
export default function ConnectorPlug({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const plugKind = oneOf(props, 'plugKind', plugKinds, 'chevron-down')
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
  const topLeadEnd = cy + (20 - UNIT_H / 2) * scale
  const bottomLeadStart = cy + (36 - UNIT_H / 2) * scale

  return (
    <div
      className="hmi-widget hmi-connector-plug"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-plug-kind={plugKind}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '快接插件'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
          {plugKind === 'chevron-down' && (
            <>
              <line x1={22} y1={20} x2={22} y2={36} stroke={color} strokeWidth={2.2} strokeDasharray={dash} />
              <path d="M14 23 L22 33 L30 23" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
            </>
          )}
          {plugKind === 'chevron-up' && (
            <>
              <line x1={22} y1={20} x2={22} y2={36} stroke={color} strokeWidth={2.2} strokeDasharray={dash} />
              <path d="M14 33 L22 23 L30 33" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
            </>
          )}
          {plugKind === 'plug-socket' && (
            <>
              <path d="M14 23 L22 30 L30 23" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
              <line x1={22} y1={20} x2={22} y2={26} stroke={color} strokeWidth={2.2} strokeDasharray={dash} />
              <path d="M16 34 L22 28 L28 34" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
              <line x1={22} y1={28} x2={22} y2={36} stroke={color} strokeWidth={2.2} strokeDasharray={dash} />
            </>
          )}
          {plugKind === 'circle-slash' && (
            <>
              <circle cx={22} cy={28} r={8} fill="none" stroke={color} strokeWidth={2} strokeDasharray={dash} />
              <line x1={16} y1={34} x2={28} y2={22} stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={dash} />
            </>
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
