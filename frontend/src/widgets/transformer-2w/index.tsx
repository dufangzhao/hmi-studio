import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const UNIT = 96

/**
 * 双绕组变压器 / 三绕组 PT（GB/T 4728.6 空心相交双环 / 三环画法）。
 *
 * 绕组描边只跟随 `status` 绑定点：可靠真值为带电色、可靠假值为失电色、
 * 未绑定或质量异常为琥珀色虚线并标注 `?`，绝不把未知态画成确定状态。
 * 相交绕组圆均采用 `fill="none"`，避免后绘圆遮挡前绘圆圆弧。
 */
export default function Transformer2W({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const ratio = text(props, 'ratio')
  const rating = text(props, 'rating')
  const variant = oneOf(props, 'variant', ['transformer', 'pt'] as const, 'transformer')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'top')
  const status = values.status
  const reliable = status !== undefined && !isUnreliable(status)
  const energized = reliable && status.value === true
  const color = reliable
    ? (energized ? 'var(--hmi-energized)' : 'var(--hmi-deenergized)')
    : 'var(--hmi-unknown)'
  const dash = reliable ? undefined : '4 3'
  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const statusText = reliable ? (energized ? '带电' : '失电') : '状态未知'

  const w = width > 0 ? width : UNIT
  const h = height > 0 ? height : UNIT
  const scale = Math.min(w, h) / UNIT
  const cx = w / 2
  const cy = h / 2
  const bodyTop = variant === 'pt' ? 10 : 18
  const bodyBottom = variant === 'pt' ? 86 : 78
  const topLeadEnd = cy + (bodyTop - UNIT / 2) * scale
  const bottomLeadStart = cy + (bodyBottom - UNIT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-transformer"
      data-variant={variant}
      data-edit={mode === 'edit' ? 'true' : undefined}
    >
      <svg
        className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '变压器'} ${statusText}`.trim()}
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
          {variant === 'pt'
            ? [24, 48, 72].map((ringY) => (
                <g key={ringY}>
                  <circle
                    cx={48} cy={ringY} r={14} fill="none" stroke={color}
                    strokeWidth={2.2} strokeDasharray={dash}
                  />
                </g>
              ))
            : (
                <g>
                  {/* 纵向相交空心双环：上下引线直连外圆顶点，两圆完整可见 */}
                  <circle
                    cx={48} cy={36} r={18} fill="none" stroke={color}
                    strokeWidth={2.4} strokeDasharray={dash}
                  />
                  <circle
                    cx={48} cy={60} r={18} fill="none" stroke={color}
                    strokeWidth={2.4} strokeDasharray={dash}
                  />
                  {/* 上 Y / 下 △ 简洁接线标识 */}
                  <path
                    d="M 48 25 L 48 32 M 48 32 L 43 37 M 48 32 L 53 37"
                    fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeDasharray={dash}
                  />
                  <polygon
                    points="48,58 42,69 54,69"
                    fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeDasharray={dash}
                  />
                </g>
              )}

          {!reliable && (
            <g>
              <circle
                cx={76} cy={20} r={7} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5}
              />
              <text
                x={76} y={20} textAnchor="middle" dominantBaseline="central"
                fill="var(--hmi-unknown)" fontFamily="var(--hmi-font-mono)" fontSize={9} fontWeight={700}
              >?</text>
            </g>
          )}
        </g>
      </svg>

      {(ratio || rating) && (
        <span className="hmi-symbol-caption">
          {ratio}{ratio && rating ? ' · ' : ''}{rating}
        </span>
      )}
      {showLabel && label && (
        <span
          className="hmi-symbol-label"
          data-position={labelPosition}
          data-label-key="label"
          style={labelStyle(props, 'label')}
        >{label}</span>
      )}
    </div>
  )
}
