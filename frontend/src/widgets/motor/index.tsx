import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const UNIT = 88
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

/**
 * 电动机：圆 + `M`，运行/停止/故障三态。
 *
 * 状态判定保守：`running` 未绑定或质量异常、或已绑定的 `fault` 质量异常，一律按未知态
 * 显示琥珀虚线 `?` 并停转；只有可靠真值才显示运行绿色或故障红色。
 * 引线颜色仍跟随拓扑端口，运行状态只表达电机自身遥信。
 */
export default function Motor({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const rating = text(props, 'rating')
  const spin = booleanValue(props, 'spin', true)
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const runningValue = values.running
  const runningReliable = runningValue !== undefined && !isUnreliable(runningValue)
  const faultBound = Object.hasOwn(values, 'fault')
  const faultValue = values.fault
  const faultReliable = faultBound && faultValue !== undefined && !isUnreliable(faultValue)
  const unknown = !runningReliable || (faultBound && !faultReliable)
  const faulted = !unknown && faultReliable && faultValue?.value === true
  const running = !unknown && !faulted && runningValue?.value === true

  const state = unknown ? 'unknown' : faulted ? 'fault' : running ? 'running' : 'stopped'
  const stateColor = unknown
    ? 'var(--hmi-unknown)'
    : faulted ? 'var(--hmi-alarm-high)' : running ? 'var(--hmi-good)' : 'var(--hmi-deenergized)'
  // 运行、故障与未知是安全状态，tone 不得覆盖；仅停止态允许语义色调。
  const frame = unknown || faulted || running ? stateColor : (toneColor(style.tone) ?? stateColor)
  const dash = unknown ? '4 3' : undefined
  const spinning = state === 'running' && spin
  const badge = {
    running: { text: '运行', tone: 'success' },
    stopped: { text: '停止', tone: 'neutral' },
    fault: { text: '故障', tone: 'alarm' },
    unknown: { text: '未知', tone: 'unknown' },
  }[state]

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state

  const w = width > 0 ? width : UNIT
  const h = height > 0 ? height : UNIT
  const scale = Math.min(w, h) / UNIT
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (14 - UNIT / 2) * scale
  const bottomLeadStart = cy + (74 - UNIT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-motor"
      data-state={state}
      data-spin={spinning}
      data-edit={mode === 'edit' ? 'true' : undefined}
      {...styleData(style)}
    >
      <svg
        className="hmi-motor-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '电动机'} ${badge.text}`.trim()}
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
          <circle
            className="hmi-symbol-body" cx={44} cy={44} r={30} fill="var(--hmi-surface)"
            stroke={frame} strokeWidth={2.6} strokeDasharray={dash}
          />
          <g className="hmi-motor-rotor" style={{ transformOrigin: `${cx}px ${cy}px` }}>
            <path
              data-rotor="true" d="M44 24 A20 20 0 0 1 64 44" fill="none" stroke={stateColor}
              strokeWidth={1.4} strokeDasharray="2 3" opacity={0.65}
            />
            <circle data-rotor-dot="true" cx={44} cy={24} r={2.4} fill={stateColor} />
          </g>
          <text
            x={44} y={44} textAnchor="middle" dominantBaseline="central" fill={frame}
            fontFamily="var(--hmi-font-mono)" fontSize={26} fontWeight={700}
          >M</text>

          {unknown && <g>
            <circle cx={68} cy={18} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
            <text
              x={68} y={18} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >?</text>
          </g>}
        </g>
      </svg>

      <span className="hmi-symbol-badge" data-tone={badge.tone}>{badge.text}</span>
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
