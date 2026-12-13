import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT = 64

/**
 * 热继电器热元件符号：矩形发热元件 + 斜杠。
 *
 * `tripped` 只认可靠真值：动作时红色并追加「动作」徽标；
 * 未绑定或质量异常统一琥珀虚线，不显示动作结论。
 * 符号本体按 `min(width,height)` 等比缩放并居中，上下引线独立画到外框边缘，
 * 非正方形尺寸下端口仍然对齐，不会把斜杠符号拉扁。
 */
export default function ThermalRelay({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const showLabel = booleanValue(props, 'showLabel', true)
  const tripped = values.tripped
  const reliable = tripped !== undefined && !isUnreliable(tripped)
  const active = reliable && tripped.value === true
  const color = reliable
    ? (active ? 'var(--hmi-alarm-high)' : 'var(--hmi-deenergized)')
    : 'var(--hmi-unknown)'
  const dash = reliable ? undefined : '4 3'
  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const statusText = reliable ? (active ? '已动作' : '未动作') : '状态未知'

  const w = width > 0 ? width : UNIT
  const h = height > 0 ? height : UNIT
  const scale = Math.min(w, h) / UNIT
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (16 - UNIT / 2) * scale
  const bottomLeadStart = cy + (42 - UNIT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-thermal-relay"
      data-tripped={active}
      data-edit={mode === 'edit' ? 'true' : undefined}
    >
      <svg
        className="hmi-thermal-relay-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '热继电器'} ${statusText}`.trim()}
      >
        <line
          data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd}
          stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2}
        />
        <line
          data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h}
          stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2}
        />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT / 2} ${-UNIT / 2})`}>
          <rect
            className="hmi-symbol-body"
            x={20} y={16} width={24} height={26} rx={2} fill="var(--hmi-surface)"
            stroke={color} strokeWidth={2.2} strokeDasharray={dash}
          />
          <line
            x1={15} y1={47} x2={49} y2={11} stroke={color} strokeWidth={2}
            strokeLinecap="round" strokeDasharray={dash}
          />
          <line
            x1={26} y1={25} x2={38} y2={25} stroke={color} strokeWidth={1.6}
            strokeLinecap="round" strokeDasharray={dash}
          />
          <line
            x1={26} y1={33} x2={38} y2={33} stroke={color} strokeWidth={1.6}
            strokeLinecap="round" strokeDasharray={dash}
          />
        </g>
      </svg>

      {active && <span className="hmi-thermal-badge">动作</span>}
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position="bottom"
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
    </div>
  )
}
