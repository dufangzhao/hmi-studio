import type { WidgetRenderProps } from '../../contracts'
import { cableTerminalLayout } from '../../core/cableTerminal'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

const positions = ['top', 'left', 'right', 'bottom'] as const

/** 两种形式共用同一条引线。贯通时，出线直接从三角尖端的端口开始。 */
export default function CableTerminal({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const position = oneOf(props, 'labelPosition', positions, 'right')
  const { through, up } = cableTerminalLayout(props)
  const lead = up ? 'bottom' : 'top'
  const state = topology.ports[lead] ?? topology.state
  const w = width > 0 ? width : defaultSize.width
  const h = height > 0 ? height : defaultSize.height
  // 默认宽度与断路器分闸刀臂的水平跨度一致。外框只限制上限，拉长引线不会放大三角。
  const triangleWidth = Math.max(8, numberValue(props, 'triangleWidth', 14))
  const scale = Math.min(triangleWidth / 14, w / 18, h / 20)
  const cx = w / 2
  // 上下端口固定在控件边界，调整三角宽度时只移动底边。
  const tip = up ? 0 : h
  const base = tip + (up ? 12 : -12) * scale
  const cy = (base + tip) / 2
  const half = 7 * scale

  return (
    <div className="hmi-widget hmi-cable-terminal" data-edit={mode === 'edit' ? 'true' : undefined}
      data-terminal-mode={through ? 'through' : 'end'} data-direction={up ? 'up' : 'down'}>
      <svg
        className="hmi-cable-terminal-svg" viewBox={`0 0 ${w} ${h}`} role="img"
        aria-label={label ? `电缆终端头 ${label}` : '电缆终端头'}
        fill="none" stroke={colorOf(state)} strokeDasharray={dashOf(state)} strokeLinejoin="round"
      >
        <line data-lead={lead} x1={cx} y1={up ? h : 0} x2={cx} y2={tip} strokeWidth={2.2} />
        <path d={`M${cx - half} ${base} H${cx + half} L${cx} ${tip} Z`} strokeWidth={1.6} />
      </svg>
      {label && booleanValue(props, 'showLabel', true) && (
        <span
          className="hmi-symbol-label" data-position={position} data-label-key="label"
          style={{ ...labelStyle(props, 'label'), top: position === 'left' || position === 'right' ? cy : undefined }}
        >{label}</span>
      )}
    </div>
  )
}
