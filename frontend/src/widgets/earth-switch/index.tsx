import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { isInterlockActive } from '../../core/quality'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { bodyFill, readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const UNIT_WIDTH = 56
const UNIT_HEIGHT = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

/**
 * 合位反馈的严格布尔读数：只有质量可靠且取值确实是 JSON boolean 才得到真/假值；
 * `null`、缺值、坏质量和非布尔错类型统一为未知，不能画成确定分位。
 */
type StatusFeedback = 'unbound' | 'missing' | 'unreliable' | 'invalid' | 'true' | 'false'

function statusFeedback(bound: boolean, value: TagRuntimeValue | undefined): StatusFeedback {
  if (!bound) return 'unbound'
  if (value === undefined) return 'missing'
  if (isUnreliable(value)) return 'unreliable'
  return typeof value.value === 'boolean' ? (value.value ? 'true' : 'false') : 'invalid'
}

/**
 * 接地开关：刀闸 + 三横线递减接地符号，合位导通沿用既有开关拓扑规则。
 *
 * `status` 是合位反馈，Manifest 用 `role: switch` + `status === true` 条件导通，
 * 与断路器、隔离开关走同一条拓扑求解路径，不新增写控制通道。
 * 只有可靠布尔 `true` 画合位、可靠布尔 `false` 画分位；未绑定、运行值缺失、
 * 坏质量、`null` 或非布尔值一律画琥珀虚线并标注 `?`，与求解器判未知保持一致。
 */
export default function EarthSwitch({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'status')
  const feedback = statusFeedback(bound, values.status)
  const closed = feedback === 'true' ? true : feedback === 'false' ? false : undefined
  // 联锁徽标与 SwitchWidget 同一条保守规则：只有绑定 interlock 且生效或不可信时显示。
  const interlockBound = Object.hasOwn(values, 'interlock')
  const interlock = isInterlockActive(values.interlock, interlockBound)
  const interlockText = isUnreliable(values.interlock)
    ? '联锁异常'
    : text(props, 'interlockText', '禁止并网')

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const stateColor = closed === undefined
    ? 'var(--hmi-unknown)'
    : closed ? colorOf(topology.state) : colorOf('deenergized')
  // 合位与未知是安全状态，tone 不得覆盖；分位才允许用语义色调。
  const frame = closed === true || closed === undefined
    ? stateColor
    : (toneColor(style.tone) ?? stateColor)
  const dash = closed === undefined ? '4 3' : undefined
  const blade = closed === undefined
    ? { d: 'M28 50 L19 32', dash: '4 3' }
    : closed
      ? { d: 'M28 50 L28 28', dash: undefined }
      : { d: 'M28 50 L17 30', dash: undefined }
  const statusText = closed === undefined ? '状态未知' : closed ? '合位' : '分位'

  const w = width > 0 ? width : UNIT_WIDTH
  const h = height > 0 ? height : UNIT_HEIGHT
  const scale = Math.min(w / UNIT_WIDTH, h / UNIT_HEIGHT)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (26 - UNIT_HEIGHT / 2) * scale
  const bottomLeadStart = cy + (66 - UNIT_HEIGHT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-earth-switch"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-state={closed === undefined ? 'unknown' : closed ? 'closed' : 'open'}
      data-feedback={feedback}
      data-port-top={topState}
      data-port-bottom={bottomState}
      {...styleData(style)}
    >
      <svg
        className="hmi-earth-switch-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '接地开关'} ${statusText}`.trim()}
      >
        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_WIDTH / 2} ${-UNIT_HEIGHT / 2})`}>
          {/* 符号表面：variant 只改这层填充，刀闸/触点/接地与端口颜色不受影响。 */}
          <rect
            className="hmi-symbol-body" x={13} y={19} width={30} height={39} rx={3}
            fill={bodyFill(style.variant)} stroke="none"
          />
          <line
            data-contact="fixed" x1={22} y1={24} x2={34} y2={24} stroke={colorOf(topState)}
            strokeWidth={2.2} strokeLinecap="round" strokeDasharray={dashOf(topState)}
          />
          <circle data-hinge="true" cx={28} cy={50} r={2.2} fill={colorOf(bottomState)} />
          <path
            data-blade="true" d={blade.d} fill="none" stroke={frame} strokeWidth={2.6}
            strokeLinecap="round" strokeDasharray={blade.dash}
          />

          <g data-earth="true" stroke={colorOf(bottomState)} strokeWidth={2.2} strokeLinecap="round">
            <line x1={28} y1={50} x2={28} y2={56} />
            <line data-earth-line="1" x1={16} y1={56} x2={40} y2={56} />
            <line data-earth-line="2" x1={21} y1={61} x2={35} y2={61} />
            <line data-earth-line="3" x1={25} y1={66} x2={31} y2={66} />
          </g>

          {closed === undefined && <g>
            <circle cx={44} cy={18} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
            <text
              x={44} y={18} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >?</text>
          </g>}
        </g>

        <line
          data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd}
          stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2}
        />
        <line
          data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h}
          stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2}
        />
      </svg>

      <span
        className="hmi-symbol-badge"
        data-tone={closed === undefined ? 'unknown' : closed ? 'accent' : 'neutral'}
      >{statusText}</span>
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
      {interlock && <span className="hmi-interlock-badge" title={interlockText}>
        <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden="true" focusable="false">
          <circle cx={5} cy={5} r={4} fill="none" stroke="currentColor" strokeWidth={1.5} />
          <line x1={2} y1={8} x2={8} y2={2} stroke="currentColor" strokeWidth={1.5} />
        </svg>
        {interlockText}
      </span>}
    </div>
  )
}
