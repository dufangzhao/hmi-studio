import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const

export default function InstrumentTransformer({ props, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const kind = oneOf(props, 'kind', ['ct', 'pt'] as const, 'ct')
  const ratio = text(props, 'ratio')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')
  const state = topology.state
  const color = colorOf(state)
  const dash = dashOf(state)

  const w = width > 0 ? width : 52
  const h = height > 0 ? height : 64
  const cx = w / 2
  const cy = h / 2

  return (
    <div className="hmi-widget hmi-transformer" data-edit={mode === 'edit' ? 'true' : undefined}>
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${label || kind.toUpperCase()} 互感器`}>
        {kind === 'ct' ? (
          <>
            <line x1={cx} y1={0} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <circle cx={cx} cy={cy} r={Math.min(w, h) * 0.24} fill="none" stroke={color} strokeDasharray={dash} strokeWidth={2} />
            <line x1={cx + Math.min(w, h) * 0.24} y1={cy} x2={w - 4} y2={cy} stroke={color} strokeWidth={1.6} />
          </>
        ) : (
          <>
            <line x1={cx} y1={0} x2={cx} y2={cy - 14} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <line x1={cx} y1={cy + 14} x2={cx} y2={h} stroke={color} strokeDasharray={dash} strokeWidth={2.2} />
            <circle cx={cx} cy={cy - 6} r={9} fill="var(--hmi-surface)" stroke={color} strokeDasharray={dash} strokeWidth={2} />
            <circle cx={cx} cy={cy + 6} r={9} fill="var(--hmi-surface)" stroke={color} strokeDasharray={dash} strokeWidth={2} />
          </>
        )}
      </svg>
      {ratio && <span className="hmi-symbol-caption">{ratio}</span>}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
