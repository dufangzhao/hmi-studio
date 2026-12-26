import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { booleanValue, oneOf, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

export default function BusJunction({ props, topology, width, height, mode, visiblePorts }: WidgetRenderProps) {
  const variant = oneOf(props, 'variant', ['junction', 'marker'] as const, 'junction')
  const label = text(props, 'label', 'k1')
  const showLabel = booleanValue(props, 'showLabel', true)
  const color = colorOf(topology.state)
  const dash = dashOf(topology.state)

  const w = width > 0 ? width : defaultSize.width
  const h = height > 0 ? height : defaultSize.height
  const cx = w / 2
  const cy = h / 2
  const r = Math.min(w, h) * 0.38
  const ends = { top: [cx, 0], right: [w, cy], bottom: [cx, h], left: [0, cy] }

  return (
    <div className="hmi-widget hmi-transformer" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={variant === 'marker' ? `回路标识 ${label}` : '电气分支节点'}>
        {Object.entries(ends).map(([id, [x, y]]) => {
          if (visiblePorts && !visiblePorts.some(port => port.id === id)) return null
          return <line key={id} data-lead={id} x1={x} y1={y} x2={cx} y2={cy}
            stroke={color} strokeDasharray={dash} strokeWidth={2} />
        })}
        {variant === 'marker' ? (
          <>
            <circle cx={cx} cy={cy} r={r} fill="var(--hmi-surface)" stroke={color} strokeDasharray={dash} strokeWidth={2} />
            {showLabel && (
              <text
                x={cx} y={cy} textAnchor="middle" dominantBaseline="central"
                fill="var(--hmi-text-primary)" fontFamily="var(--hmi-font-mono)" fontSize={Math.max(9, r * 0.9)} fontWeight={700}
              >
                {label}
              </text>
            )}
          </>
        ) : (
          <circle cx={cx} cy={cy} r={4.5} fill={color} />
        )}
      </svg>
    </div>
  )
}
