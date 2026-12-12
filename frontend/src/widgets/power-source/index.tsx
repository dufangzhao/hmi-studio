import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { text } from '../_shared/props'
import '../_shared/widgets.css'

/**
 * 电源根节点：顶部标签 + 圆环内交流波形 + 下引线直连 out 端口。
 * 拓扑未知或已绑定 active 数据不可用时呈现未知态。
 * 拓扑已知且未绑定 active 时，电源默认启用。
 */
export default function PowerSource({ props, values, topology }: WidgetRenderProps) {
  const bound = Object.hasOwn(values, 'active')
  const unknown = topology.state === 'unknown' || (bound && isUnreliable(values.active))
  const active = unknown ? undefined : !bound || values.active?.value === true
  const state = active === undefined ? 'unknown' : active ? 'energized' : 'deenergized'
  const color = colorOf(state)
  const label = text(props, 'label', '35kV 电源')
  const voltageLevel = text(props, 'voltageLevel')

  return (
    <div className="hmi-widget" title={voltageLevel || label}>
      <svg
        className="hmi-switch-svg" viewBox="0 0 64 48" preserveAspectRatio="none"
        role="img" aria-hidden="true" focusable="false"
      >
        <circle
          className="hmi-power-source-body"
          cx={32} cy={20} r={13} stroke={color} strokeWidth={2.5}
          fill={active === true
            ? 'color-mix(in srgb, var(--hmi-energized) 12%, transparent)'
            : active === false ? 'none' : 'color-mix(in srgb, var(--hmi-unknown) 12%, transparent)'}
          strokeDasharray={active === undefined ? '4 3' : undefined}
        />
        <path
          d="M24 20 Q28 13 32 20 T40 20" fill="none" stroke={color} strokeWidth={2}
          strokeLinecap="round" strokeDasharray={dashOf(state)}
        />
        <line x1={32} y1={33} x2={32} y2={48} stroke={color} strokeWidth={2.5} strokeDasharray={dashOf(state)} />
        {active === undefined && <g>
          <circle cx={50} cy={7} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
          <text
            x={50} y={7} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
            fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
          >?</text>
        </g>}
      </svg>
      {label && <span className="hmi-power-source-label">{label}</span>}
    </div>
  )
}
