import type { ElectricalState, WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const UNIT_W = 56
const UNIT_H = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const contactTypes = ['no', 'nc'] as const
const delayModes = ['none', 'on-delay', 'off-delay'] as const

/**
 * 继电器/辅助触点（GB/T 4728.7 动合 NO / 动断 NC 触点 + 可选通电/断电延时伞形弧）。
 *
 * `status === true` 表示当前触点闭合导通，与后端拓扑开关条件完全一致。
 */
export default function RelayContact({ props, values, tagBindings, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label', 'KA1')
  const contactType = oneOf(props, 'contactType', contactTypes, 'no')
  const delayMode = oneOf(props, 'delayMode', delayModes, 'none')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')

  const status = values.status
  const closed = isUnreliable(status) || typeof status?.value !== 'boolean' ||
    (tagBindings?.status && tagBindings.status !== status.id) || (mode === 'run' && topology.state === 'unknown')
    ? undefined
    : status.value === true

  const unknown = closed === undefined
  const preview = mode !== 'run' && !unknown
  const leadColor = (state: ElectricalState) => (preview && state === 'unknown' ? 'var(--hmi-text-muted)' : colorOf(state))
  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const topColor = leadColor(topState)
  const bottomColor = leadColor(bottomState)
  const bladeColor = unknown ? colorOf('unknown') : closed ? leadColor(topology.state) : bottomColor
  const topDash = preview ? undefined : dashOf(topState)
  const bottomDash = preview ? undefined : dashOf(bottomState)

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

  const w = width > 0 ? width : UNIT_W
  const h = height > 0 ? height : UNIT_H
  const scale = Math.min(w / UNIT_W, h / UNIT_H)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (22 - UNIT_H / 2) * scale
  const bottomLeadStart = cy + (50 - UNIT_H / 2) * scale

  // 延时伞形弧：挂在动触刀中段左侧；on-delay 弧背朝左（阻尼吸合），off-delay 弧背朝右（阻尼释放）
  const delayArc = delayMode === 'on-delay'
    ? 'M12 31 A6 6 0 0 0 12 43'
    : delayMode === 'off-delay'
      ? 'M8 31 A6 6 0 0 1 8 43'
      : null

  return (
    <div
      className="hmi-widget hmi-relay-contact"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-contact-type={contactType}
      data-delay-mode={delayMode}
      data-state={unknown ? 'unknown' : closed ? 'closed' : 'open'}
    >
      <svg
        className="hmi-switch-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '继电器触点'} ${contactType === 'nc' ? '常闭' : '常开'} ${unknown ? '未知' : closed ? '闭合' : '断开'}`}
      >
        <line data-lead="top" x1={cx} y1={0} x2={cx} y2={topLeadEnd} stroke={topColor} strokeWidth={2.2} strokeDasharray={topDash} />
        <line data-lead="bottom" x1={cx} y1={bottomLeadStart} x2={cx} y2={h} stroke={bottomColor} strokeWidth={2.2} strokeDasharray={bottomDash} />

        <g transform={`translate(${cx} ${cy}) scale(${scale}) translate(${-UNIT_W / 2} ${-UNIT_H / 2})`}>
          <circle cx={28} cy={50} r={2.2} fill={bottomColor} />
          {contactType === 'nc' && (
            <path
              data-nc-catch="true"
              d="M28 22 L35 22 L35 26"
              fill="none"
              stroke={topColor}
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={topDash}
            />
          )}
          <path
            data-blade="true"
            d={blade.d}
            fill="none"
            stroke={bladeColor}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeDasharray={blade.dash}
          />
          {delayArc && (
            <g data-delay-arc={delayMode} stroke={bladeColor} strokeWidth={1.6} fill="none" strokeLinecap="round">
              <line x1={12} y1={37} x2={22} y2={37} strokeDasharray="2 2" />
              <path d={delayArc} />
            </g>
          )}
          {unknown && (
            <g>
              <circle cx={45} cy={15} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
              <text
                x={45} y={15} textAnchor="middle" dominantBaseline="central"
                fill="var(--hmi-unknown)" fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
              >?</text>
            </g>
          )}
        </g>
      </svg>

      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
