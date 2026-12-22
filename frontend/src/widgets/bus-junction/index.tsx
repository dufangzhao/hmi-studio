import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

export default function BusJunction({ props, topology, width, height, mode }: WidgetRenderProps) {
  const variant = oneOf(props, 'variant', ['junction', 'marker'] as const, 'junction')
  const label = text(props, 'label', 'k1')
  const showLabel = booleanValue(props, 'showLabel', true)
  const color = colorOf(topology.state)
  const dash = dashOf(topology.state)

  const w = width > 0 ? width : 32
  const h = height > 0 ? height : 32
  const cx = w / 2
  const cy = h / 2
  const r = Math.max(8, Math.min(w, h) * 0.38)

  return (
    <div className="hmi-widget hmi-transformer" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={variant === 'marker' ? `回路标识 ${label}` : '电气分支节点'}>
        {variant === 'marker' ? (
          <>
            <line x1={cx} y1={0} x2={cx} y2={cy - r} stroke={color} strokeDasharray={dash} strokeWidth={2} />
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
          <>
            <line x1={cx} y1={0} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2} />
            <line x1={0} y1={cy} x2={w} y2={cy} stroke={color} strokeDasharray={dash} strokeWidth={2} />
            <circle cx={cx} cy={cy} r={4.5} fill={color} />
          </>
        )}
      </svg>
    </div>
  )
}
