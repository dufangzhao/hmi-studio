import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT = 64

/**
 * 热继电器热元件符号（GB/T 4728.7 阶梯式双金属发热元件折线）。
 *
 * `tripped` 只认可靠真值：动作时红色并追加「动作」徽标；
 * 未绑定或质量异常统一琥珀虚线，不显示动作结论。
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
  const bottomLeadStart = cy + (48 - UNIT / 2) * scale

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
          {/* 背景承接通用 variant 表面填充，不干扰阶梯热元件轮廓 */}
          <rect
            className="hmi-symbol-body"
            x={17} y={16} width={30} height={32} rx={3} fill="var(--hmi-surface)"
            stroke="none"
          />
          {/* GB/T 4728.7 经典阶梯方波发热元件 */}
          <path
            data-thermal-element="true"
            d="M32 16 V22 H22 V32 H42 V42 H32 V48"
            fill="none"
            stroke={color}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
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
