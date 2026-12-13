import type { ElectricalState, TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const UNIT_WIDTH = 64
const UNIT_HEIGHT = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

/**
 * 带电反馈的严格布尔读数：只有质量可靠且取值确实是 JSON boolean 才参与判定；
 * `null`、缺值、坏质量和非布尔错类型统一为未知，绝不直接宣称失电。
 */
type StatusFeedback = 'unbound' | 'missing' | 'unreliable' | 'invalid' | 'true' | 'false'

function statusFeedback(bound: boolean, value: TagRuntimeValue | undefined): StatusFeedback {
  if (!bound) return 'unbound'
  if (value === undefined) return 'missing'
  if (isUnreliable(value)) return 'unreliable'
  return typeof value.value === 'boolean' ? (value.value ? 'true' : 'false') : 'invalid'
}

function portText(state: ElectricalState): string {
  return state === 'energized' ? '带电' : state === 'deenergized' ? '失电' : '未知'
}

/**
 * 电缆头：终端头轮廓 + 三芯示意，按 `status` 可靠遥信带电着色。
 *
 * 电缆头是电缆与设备的固定连接，Manifest 按 `conductor` 恒导通，端口状态完全沿用
 * 拓扑求解器给出的真实端口值，遥信反馈不反向改写外部拓扑。
 *
 * 可靠遥信与已知端口状态冲突时，本体统一进入「状态矛盾」态（琥珀虚线 + `!` +
 * 警示徽标），不假装某个确定颜色；各引线仍按自己的端口状态着色，提示词同时列出
 * 上/下端真实状态，使设备着色、提示与端口表达一致。空值/缺失/坏质量/非布尔值
 * 统一按未知处理，不把不可信数据画成失电。
 */
export default function CableHead({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const spec = text(props, 'spec')
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'status')
  const feedback = statusFeedback(bound, values.status)
  const known = feedback === 'true' || feedback === 'false'

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const knownPorts = [topState, bottomState].filter((state) => state !== 'unknown')
  const conflict = known && knownPorts.some((state) => (state === 'energized') !== (feedback === 'true'))
  const topologyUnknown = knownPorts.length === 0
  const state: 'energized' | 'deenergized' | 'unknown' | 'conflict' = conflict
    ? 'conflict'
    : !known || topologyUnknown ? 'unknown'
      : feedback === 'true' ? 'energized' : 'deenergized'

  const stateColor = state === 'conflict'
    ? 'var(--hmi-alarm-warn)'
    : state === 'unknown' ? 'var(--hmi-unknown)'
      : state === 'energized' ? 'var(--hmi-energized)' : 'var(--hmi-deenergized)'
  // 带电、矛盾与未知是安全状态，tone 不得覆盖；只有明确失电态才允许用语义色调。
  const frame = state === 'deenergized' ? (toneColor(style.tone) ?? stateColor) : stateColor
  const dash = state === 'unknown' || state === 'conflict' ? '4 3' : undefined
  const statusText = state === 'conflict'
    ? '状态矛盾'
    : state === 'unknown'
      ? (known ? '拓扑未知' : '状态未知')
      : state === 'energized' ? '带电' : '失电'
  const detailText = `上端${portText(topState)}，下端${portText(bottomState)}`

  const w = width > 0 ? width : UNIT_WIDTH
  const h = height > 0 ? height : UNIT_HEIGHT
  const scale = Math.min(w / UNIT_WIDTH, h / UNIT_HEIGHT)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (14 - UNIT_HEIGHT / 2) * scale
  const bottomLeadStart = cy + (50 - UNIT_HEIGHT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-cable-head"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-state={state}
      data-conflict={conflict ? 'true' : undefined}
      data-feedback={feedback}
      data-port-top={topState}
      data-port-bottom={bottomState}
      title={`${label || '电缆头'}：遥信${feedback === 'true' ? '带电' : feedback === 'false' ? '失电' : '不可用'}，${detailText}`}
      {...styleData(style)}
    >
      <svg
        className="hmi-cable-head-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '电缆头'} ${statusText}，${detailText}`.trim()}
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
          <path
            className="hmi-symbol-body" data-shell="true" d="M20 14 L44 14 L40 44 L24 44 Z"
            fill="var(--hmi-surface)" stroke={frame} strokeWidth={2.2}
            strokeLinejoin="round" strokeDasharray={dash}
          />
          {[27, 32, 37].map((coreX, index) => (
            <g key={coreX} data-core={index + 1} stroke={frame} strokeWidth={1.8} strokeDasharray={dash}>
              <line x1={coreX} y1={18} x2={coreX} y2={36} />
              <circle cx={coreX} cy={38} r={2.2} fill={frame} stroke="none" />
            </g>
          ))}
          <rect
            data-lug="true" x={28} y={44} width={8} height={6} rx={1}
            fill="var(--hmi-surface)" stroke={frame} strokeWidth={1.8} strokeDasharray={dash}
          />

          {state === 'unknown' || state === 'conflict' ? <g>
            <circle cx={50} cy={12} r={6} fill="var(--hmi-surface)" stroke={frame} strokeWidth={1.5} />
            <text
              x={50} y={12} textAnchor="middle" dominantBaseline="central" fill={frame}
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >{state === 'conflict' ? '!' : '?'}</text>
          </g> : null}
        </g>
      </svg>

      {state === 'conflict' && <span className="hmi-symbol-badge" data-tone="warning">状态矛盾</span>}
      {state === 'unknown' && <span className="hmi-symbol-badge" data-tone="unknown">{statusText}</span>}
      {spec && <span className="hmi-symbol-caption">{spec}</span>}
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
    </div>
  )
}
