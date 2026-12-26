import type { ElectricalState } from '../../contracts'
import { colorOf, dashOf } from './electrical'

export type SwitchContact = 'qf' | 'qs' | 'km' | 'ql'
export type ContactType = 'no' | 'nc'
export type SwitchSymbolStyle = 'iec' | 'circled'

export interface SwitchSymbolProps {
  contact: SwitchContact
  /** undefined 表示状态不可信（未绑定或质量异常），统一走琥珀虚线未知态。 */
  closed: boolean | undefined
  /** 触点型式：no=常开（动合），nc=常闭（动断）。 */
  contactType?: ContactType
  /** 符号风格：iec=国标无外圆圈（默认），circled=带外圆圈兼容旧画面。 */
  symbolStyle?: SwitchSymbolStyle
  /** 仅断路器生效：上下引线绘制抽屉/手车式双箭头。 */
  drawout?: boolean
  /** 互斥接触器冲突告警：主体高亮告警红。 */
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
 * GB/T 4728.7 / IEC 60617-7 一次开关符号（断路器 QF、隔离开关 QS、接触器 KM、负荷开关 QL）。
 *
 * - 静触头收紧在上方 y=22：QF 叉号 ×、QS 横杠 —、KM 左侧半圆 (、QL 实心圆点 ●；
 * - 动触刀铰接在下方 (28, 50)，分闸/未知态留出 ≥8px 清晰空气断口，绝不与静触头粘连；
 * - 支持常开 (NO) 与常闭 (NC，右侧挡块折角) 两种触点画法，并默认采用国标无外圆风格（可选带外圆）。
 */
export function SwitchSymbol({
  contact,
  closed,
  contactType = 'no',
  symbolStyle = 'iec',
  drawout = false,
  conflict = false,
  topState,
  bottomState,
  nodeState,
  run,
}: SwitchSymbolProps) {
  const unknown = closed === undefined
  const preview = !run && !unknown
  const lead = (state: ElectricalState) => (preview && state === 'unknown' ? 'var(--hmi-text-muted)' : colorOf(state))
  const topColor = lead(topState)
  const bottomColor = lead(bottomState)
  const ringColor = conflict
    ? 'var(--hmi-alarm-high)'
    : unknown ? colorOf('unknown') : closed ? lead(nodeState) : colorOf('deenergized')
  const bladeColor = conflict
    ? 'var(--hmi-alarm-high)'
    : unknown ? colorOf('unknown') : closed ? lead(nodeState) : bottomColor

  const blade = contactType === 'nc'
    ? unknown
      ? { d: 'M28 50 L39 31', dash: '3 2.5' }
      : closed
        ? { d: 'M28 50 L33 20', dash: undefined }
        : { d: 'M28 50 L43 29', dash: undefined }
    : unknown
      ? { d: 'M28 50 L17 31', dash: '3 2.5' }
      : closed
        ? { d: 'M28 50 L28 22', dash: undefined }
        : { d: 'M28 50 L14 29', dash: undefined }

  const topDash = preview ? undefined : dashOf(topState)
  const bottomDash = preview ? undefined : dashOf(bottomState)

  return (
    <svg
      className="hmi-switch-svg"
      viewBox="0 0 56 72"
      preserveAspectRatio="none"
      role="img"
      aria-hidden="true"
      focusable="false"
    >
      {symbolStyle === 'circled' && (
        <circle
          className="hmi-switch-ring"
          cx={28}
          cy={36}
          r={19}
          fill="var(--hmi-surface)"
          stroke={ringColor}
          strokeWidth={CONTACT}
          strokeDasharray={unknown ? '4 3' : undefined}
        />
      )}

      {/* 上下引线与可选抽屉式双箭头 */}
      <line
        data-lead="top"
        x1={28}
        y1={0}
        x2={28}
        y2={22}
        stroke={topColor}
        strokeWidth={LEAD}
        strokeDasharray={topDash}
      />
      <line
        data-lead="bottom"
        x1={28}
        y1={50}
        x2={28}
        y2={72}
        stroke={bottomColor}
        strokeWidth={LEAD}
        strokeDasharray={bottomDash}
      />

      {drawout && (
        <g
          data-drawout="true"
          fill="none"
          strokeWidth={1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M23 9 L28 5 L33 9 M23 14 L28 10 L33 14" stroke={topColor} />
          <path d="M23 58 L28 62 L33 58 M23 63 L28 67 L33 63" stroke={bottomColor} />
        </g>
      )}

      {/* 下铰接点包裹在 <g> 中，避免影响带外圆模式下的 > circle:first-of-type 宿主选择器 */}
      <g data-hinge="true">
        <circle cx={28} cy={50} r={2.3} fill={bottomColor} />
      </g>

      {/* 常闭挡块：静触头向右侧折出接台，闭合态动触刀贴靠其右侧呈标准 GB 常闭折角 */}
      {contactType === 'nc' && (
        <path
          data-nc-catch="true"
          d="M28 22 L35 22 L35 26"
          fill="none"
          stroke={conflict ? 'var(--hmi-alarm-high)' : topColor}
          strokeWidth={CONTACT}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={topDash}
        />
      )}

      <StaticContact
        contact={contact}
        color={conflict ? 'var(--hmi-alarm-high)' : topColor}
        dash={topDash}
      />

      <path
        data-blade="true"
        d={blade.d}
        fill="none"
        stroke={bladeColor}
        strokeWidth={BLADE}
        strokeLinecap="round"
        strokeDasharray={blade.dash}
      />

      {run && (
        <g className="hmi-switch-hover-wrap">
          <circle
            className="hmi-switch-hover"
            cx={28}
            cy={36}
            r={21}
            fill="none"
            stroke="color-mix(in srgb, var(--hmi-accent) 45%, transparent)"
            strokeWidth={2}
          />
        </g>
      )}

      {unknown && (
        <g>
          <circle
            cx={45}
            cy={15}
            r={6}
            fill="var(--hmi-surface)"
            stroke="var(--hmi-unknown)"
            strokeWidth={1.5}
          />
          <text
            x={45}
            y={15}
            textAnchor="middle"
            dominantBaseline="central"
            fill="var(--hmi-unknown)"
            fontFamily="var(--hmi-font-mono)"
            fontSize={8}
            fontWeight={700}
          >
            ?
          </text>
        </g>
      )}
    </svg>
  )
}

function StaticContact({
  contact,
  color,
  dash,
}: {
  contact: SwitchContact
  color: string
  dash: string | undefined
}) {
  switch (contact) {
    case 'qf':
      return (
        <g
          data-static-contact="qf"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={dash}
        >
          <line x1={24} y1={18} x2={32} y2={26} />
          <line x1={32} y1={18} x2={24} y2={26} />
        </g>
      )
    case 'qs':
      return (
        <line
          data-static-contact="qs"
          x1={22}
          y1={22}
          x2={34}
          y2={22}
          stroke={color}
          strokeWidth={CONTACT}
          strokeLinecap="round"
          strokeDasharray={dash}
        />
      )
    case 'km':
      return (
        <path
          data-static-contact="km"
          d="M28 18 A4 4 0 0 0 28 26"
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={dash}
        />
      )
    case 'ql':
      return (
        <g data-static-contact="ql">
          <circle
            cx={28}
            cy={22}
            r={3.2}
            fill={color}
            stroke={color}
            strokeWidth={1.4}
          />
        </g>
      )
  }
}
