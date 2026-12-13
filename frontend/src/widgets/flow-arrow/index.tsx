import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const directions = ['auto', 'down', 'up', 'left', 'right'] as const
const ANGLE = { down: 0, up: 180, left: 90, right: -90 } as const
const DIRECTION_TEXT = { down: '向下', up: '向上', left: '向左', right: '向右' } as const

/**
 * 潮流/流向箭头：可旋转四向，按功率正负或带电状态切换方向与颜色。
 *
 * 优先级：`power` 可靠数值 > `status` 可靠布尔 > 拓扑状态。
 * 任一已绑定信号质量异常或断线时按未知态画琥珀虚线 `?`，不猜方向；
 * 功率为 0 显示无流灰色。控件零端口、零拓扑、零写通道，只做潮流标注。
 */
export default function FlowArrow({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const configured = oneOf(props, 'direction', directions, 'auto')
  const showValue = booleanValue(props, 'showValue', false)
  const unit = text(props, 'unit', 'MW')
  const decimals = Math.min(100, Math.max(0, Math.trunc(numberValue(props, 'decimals', 1))))
  const showLabel = booleanValue(props, 'showLabel', false)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const powerBound = Object.hasOwn(values, 'power')
  const power = values.power
  const powerReliable = powerBound && power !== undefined && isQualityReliable(power.quality) &&
    typeof power.value === 'number' && Number.isFinite(power.value)
  const statusBound = Object.hasOwn(values, 'status')
  const status = values.status
  const statusReliable = statusBound && status !== undefined && isQualityReliable(status.quality)

  let unknown = false
  let active = false
  let reverse = false
  if (powerBound) {
    unknown = !powerReliable
    const powerValue = powerReliable ? power?.value as number : 0
    active = powerReliable && powerValue !== 0
    reverse = powerReliable && powerValue < 0
  } else if (statusBound) {
    unknown = !statusReliable
    active = statusReliable && status?.value === true
  } else {
    unknown = topology.state === 'unknown'
    active = topology.state === 'energized'
  }

  const direction = configured !== 'auto'
    ? configured
    : reverse ? 'up' : 'down'
  const color = unknown
    ? 'var(--hmi-unknown)'
    : active ? 'var(--hmi-energized)' : 'var(--hmi-deenergized)'
  // 有流与未知是安全状态，tone 不得覆盖；无流态才允许语义色调。
  const arrowColor = unknown || active ? color : (toneColor(style.tone) ?? color)
  const dash = unknown ? '4 3' : undefined
  const flow = unknown ? 'unknown' : active ? (reverse ? 'reverse' : 'forward') : 'none'
  const stateText = unknown ? '状态未知' : active ? '有流' : '无流'

  const w = width > 0 ? width : 40
  const h = height > 0 ? height : 64
  const scale = Math.min(w / 40, h / 64)
  const cx = w / 2
  const cy = h / 2

  return (
    <div
      className="hmi-widget hmi-flow-arrow" data-flow={flow} data-direction={direction}
      data-edit={mode === 'edit' ? 'true' : undefined}
      {...styleData(style)}
    >
      <svg
        className="hmi-flow-arrow-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '潮流'} ${DIRECTION_TEXT[direction]} ${stateText}`.trim()}
      >
        <g transform={`translate(${cx} ${cy}) scale(${scale}) rotate(${ANGLE[direction]}) translate(-20 -32)`}>
          <line
            data-arrow-shaft="true" x1={20} y1={16} x2={20} y2={41} stroke={arrowColor}
            strokeWidth={2.6} strokeLinecap="round" strokeDasharray={dash}
          />
          <path
            data-arrow-head="true" d="M20 52 L12 40 L28 40 Z" fill={arrowColor} stroke={arrowColor}
            strokeWidth={1.4} strokeLinejoin="round" strokeDasharray={dash}
          />
        </g>
        {unknown && <g>
          <circle cx={w - 8} cy={9} r={5.5} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
          <text
            x={w - 8} y={9} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
            fontFamily="var(--hmi-font-mono)" fontSize={7.5} fontWeight={700}
          >?</text>
        </g>}
      </svg>

      {showValue && powerBound && <span className="hmi-flow-arrow-value" data-quality={powerReliable ? 'good' : 'bad'}>
        {formatTagValue(power, { decimals, unit })}
      </span>}
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
    </div>
  )
}
