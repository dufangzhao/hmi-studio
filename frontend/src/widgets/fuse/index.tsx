import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const UNIT_WIDTH = 56
const UNIT_HEIGHT = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const monitoringModes = ['monitored', 'passive'] as const

/**
 * 熔断遥信的严格布尔读数：只有质量可靠且取值确实是 JSON boolean 才参与判定。
 * `null`、缺值、坏质量与非布尔错类型全部归为未知，不能当成「未熔断」。
 */
type BlownFeedback = 'unbound' | 'missing' | 'unreliable' | 'invalid' | 'true' | 'false'

function blownFeedback(bound: boolean, value: TagRuntimeValue | undefined): BlownFeedback {
  if (!bound) return 'unbound'
  if (value === undefined) return 'missing'
  if (isUnreliable(value)) return 'unreliable'
  return typeof value.value === 'boolean' ? (value.value ? 'true' : 'false') : 'invalid'
}

/**
 * 熔断器：IEC 矩形熔断体 + 贯穿线。
 *
 * 贯穿线与上下引线各自跟随端口级拓扑状态；`blown` 只在质量可靠且严格为布尔 `true`
 * 时显示红色断口并标注「熔断」。可靠 `false` 才是「正常导通的熔体」，空值、缺值、
 * 坏质量或非布尔错类型统一画琥珀虚线并标注 `?`，不把不可信数据画成正常态。
 *
 * 当 `monitoringMode === 'passive'` 且 `blown` 未绑定时，不渲染 `?` 与「状态未知」，
 * 以正常实线 IEC 熔断器轮廓配合低存在感「无监测」徽标呈现，与后端被动导通规则一致。
 */
export default function Fuse({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const rating = text(props, 'rating')
  const monitoringMode = oneOf(props, 'monitoringMode', monitoringModes, 'monitored')
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'blown')
  const feedback = blownFeedback(bound, values.blown)
  const passive = monitoringMode === 'passive' && !bound
  const known = feedback === 'true' || feedback === 'false'
  const blown = !passive && feedback === 'true'
  const stateUnknown = !passive && !known

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const stateColor = blown
    ? 'var(--hmi-alarm-high)'
    : stateUnknown ? 'var(--hmi-unknown)' : 'var(--hmi-text-primary)'
  // 熔断与未知是安全状态，tone 不得覆盖；正常态与无监测态允许用语义色调染本体。
  const frame = blown || stateUnknown ? stateColor : (toneColor(style.tone) ?? stateColor)
  const dash = stateUnknown ? '4 3' : undefined
  const statusText = passive ? '无监测' : blown ? '已熔断' : stateUnknown ? '状态未知' : '正常'
  const dataState = passive ? 'passive' : blown ? 'blown' : stateUnknown ? 'unknown' : 'normal'

  const w = width > 0 ? width : UNIT_WIDTH
  const h = height > 0 ? height : UNIT_HEIGHT
  const scale = Math.min(w / UNIT_WIDTH, h / UNIT_HEIGHT)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (22 - UNIT_HEIGHT / 2) * scale
  const bottomLeadStart = cy + (50 - UNIT_HEIGHT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-fuse"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-state={dataState}
      data-monitoring={monitoringMode}
      data-feedback={feedback}
      data-port-top={topState}
      data-port-bottom={bottomState}
      {...styleData(style)}
    >
      <svg
        className="hmi-fuse-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '熔断器'} ${statusText}`.trim()}
      >
        <line
          data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd}
          stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2}
        />
        <line
          data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h}
          stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2}
        />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_WIDTH / 2} ${-UNIT_HEIGHT / 2})`}>
          <rect
            className="hmi-symbol-body" x={18} y={22} width={20} height={28} rx={2}
            fill="var(--hmi-surface)" stroke={frame} strokeWidth={2.2} strokeDasharray={dash}
          />
          {blown
            ? <g data-break="true" stroke={frame} strokeWidth={2} strokeLinecap="round">
                <line x1={28} y1={22} x2={28} y2={33} />
                <line x1={28} y1={39} x2={28} y2={50} />
                <line x1={24} y1={33} x2={32} y2={39} />
              </g>
            : <line
                data-through="true" x1={28} y1={22} x2={28} y2={50} stroke={frame}
                strokeWidth={2} strokeDasharray={dash}
              />}

          {stateUnknown && <g>
            <circle cx={44} cy={18} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
            <text
              x={44} y={18} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >?</text>
          </g>}
        </g>
      </svg>

      {blown && <span className="hmi-symbol-badge" data-tone="alarm">熔断</span>}
      {stateUnknown && <span className="hmi-symbol-badge" data-tone="unknown">状态未知</span>}
      {passive && <span className="hmi-symbol-badge" data-tone="muted">无监测</span>}
      {rating && <span className="hmi-symbol-caption">{rating}</span>}
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
    </div>
  )
}
