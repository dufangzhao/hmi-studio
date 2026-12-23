import type { ElectricalState } from '../../contracts'
import { colorOf, dashOf } from './electrical'

export type SwitchContact = 'qf' | 'qs' | 'km'

export interface SwitchSymbolProps {
  contact: SwitchContact
  /** undefined 表示状态不可信（未绑定或质量异常），统一走琥珀虚线未知态。 */
  closed: boolean | undefined
  /** 互斥接触器冲突告警：主体圆框高亮告警红。 */
  conflict?: boolean
  topState: ElectricalState
  bottomState: ElectricalState
  nodeState: ElectricalState
  run: boolean
}

const LEAD = 2.2
const CONTACT = 2.2
const BLADE = 2.4

/**
 * GB/IEC 圆框一次开关符号。三类开关共用骨架，仅上静触点区分：
 * QF 叉号 ×、QS 横杠 —、KM 半圆弧钩 ⌒。
 *
 * 上下引线与静触点分别取端口级拓扑色；分闸时外圆固定冷灰，
 * 避免「上端带电 + 开关分闸」被误读为已合闸。
 */
export function SwitchSymbol({ contact, closed, conflict = false, topState, bottomState, nodeState, run }: SwitchSymbolProps) {
  const unknown = closed === undefined
  const preview = !run && !unknown
  const lead = (state: ElectricalState) => preview && state === 'unknown' ? 'var(--hmi-text-muted)' : colorOf(state)
  const topColor = lead(topState)
  const bottomColor = lead(bottomState)
  const ringColor = conflict
    ? 'var(--hmi-alarm-high)'
    : unknown ? colorOf('unknown') : closed ? lead(nodeState) : colorOf('deenergized')
  const bladeColor = conflict
    ? 'var(--hmi-alarm-high)'
    : unknown ? colorOf('unknown') : closed ? lead(nodeState) : bottomColor
  const blade = unknown
    ? { d: 'M28 46 L23 28', dash: '3 2.5' }
    : closed
      ? { d: 'M28 46 L28 26', dash: undefined }
      : { d: 'M28 46 L18 29', dash: undefined }

  return (
    <svg
      className="hmi-switch-svg" viewBox="0 0 56 72" preserveAspectRatio="none"
      role="img" aria-hidden="true" focusable="false"
    >
      <circle
        cx={28} cy={36} r={16} fill="var(--hmi-surface)" stroke={ringColor} strokeWidth={CONTACT}
        strokeDasharray={unknown ? '4 3' : undefined}
      />

      <line x1={28} y1={0} x2={28} y2={26} stroke={topColor} strokeWidth={LEAD} strokeDasharray={preview ? undefined : dashOf(topState)} />
      <line
        x1={28} y1={46} x2={28} y2={72} stroke={bottomColor} strokeWidth={LEAD}
        strokeDasharray={preview ? undefined : dashOf(bottomState)}
      />
      <circle cx={28} cy={46} r={2.2} fill={bottomColor} />

      <StaticContact contact={contact} color={topColor} dash={preview ? undefined : dashOf(topState)} />

      <path
        d={blade.d} fill="none" stroke={bladeColor} strokeWidth={BLADE} strokeLinecap="round"
        strokeDasharray={blade.dash}
      />

      {run && <circle
        className="hmi-switch-hover" cx={28} cy={36} r={19} fill="none"
        stroke="color-mix(in srgb, var(--hmi-accent) 45%, transparent)" strokeWidth={2}
      />}

      {unknown && <g>
        <circle cx={43} cy={21} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
        <text
          x={43} y={21} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
          fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
        >?</text>
      </g>}
    </svg>
  )
}

function StaticContact({ contact, color, dash }: {
  contact: SwitchContact
  color: string
  dash: string | undefined
}) {
  switch (contact) {
    case 'qf':
      return <g stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={dash}>
        <line x1={24} y1={22} x2={32} y2={30} />
        <line x1={32} y1={22} x2={24} y2={30} />
      </g>
    case 'qs':
      return <line
        x1={22} y1={26} x2={34} y2={26} stroke={color} strokeWidth={CONTACT} strokeLinecap="round"
        strokeDasharray={dash}
      />
    case 'km':
      return <path
        d="M28 22 A4 4 0 0 1 28 30" fill="none" stroke={color} strokeWidth={2}
        strokeLinecap="round" strokeDasharray={dash}
      />
  }
}
