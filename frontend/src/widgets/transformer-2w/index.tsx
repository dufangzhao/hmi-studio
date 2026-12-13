import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const UNIT = 96

/**
 * 双绕组变压器 / 三绕组 PT。
 *
 * 绕组填充与描边只跟随 `status` 绑定点：可靠真值为带电色、可靠假值为失电色、
 * 未绑定或质量异常为琥珀色虚线并标注 `?`，绝不把未知态画成确定状态。
 *
 * 符号本体在 `min(width,height)` 的内接正方形里等比缩放；上下引线在独立坐标系里
 * 画到外框上下边缘，因此 96×144 这类非正方形尺寸也不会留空或把本体拉变形。
 * 引线颜色直接跟随拓扑求解器给出的端口状态，与画布外部连线保持一致；
 * 绕组本体仍只表达自身 `status` 遥信，独立反送电时不伪造绕组带电。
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
  const bodyTop = variant === 'pt' ? 12 : 28
  const bodyBottom = variant === 'pt' ? 84 : 68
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
            ? [24, 48, 72].map((cy) => (
                <g key={cy}>
                  <circle
                    cx={48} cy={cy} r={14} fill="var(--hmi-surface)" stroke={color}
                    strokeWidth={2.2} strokeDasharray={dash}
                  />
                  <path
                    d={`M 48 ${cy - 8} a 8 8 0 0 1 0 16`} fill="none" stroke={color}
                    strokeWidth={1.6} strokeDasharray={dash}
                  />
                </g>
              ))
            : (
                <g>
                  {[38, 58].map((windingX, index) => (
                    <g key={windingX}>
                      <circle
                        cx={windingX} cy={48} r={20} fill="var(--hmi-surface)" stroke={color}
                        strokeWidth={2.4} strokeDasharray={dash}
                      />
                      <path
                        d={`M ${windingX} ${38} a 10 10 0 0 ${index === 0 ? 1 : 0} 0 20`}
                        fill="none" stroke={color} strokeWidth={1.8} strokeDasharray={dash}
                      />
                    </g>
                  ))}
                </g>
              )}

          {!reliable && (
            <g>
              <circle
                cx={76} cy={22} r={7} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5}
              />
              <text
                x={76} y={22} textAnchor="middle" dominantBaseline="central"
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
