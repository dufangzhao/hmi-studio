import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { colorOf, dashOf, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const UNIT_WIDTH = 56
const UNIT_HEIGHT = 72
const labelPositions = ['top', 'left', 'right', 'bottom'] as const

/**
 * 避雷器：IEC 矩形阀片 + 向下箭头与串联间隙，底部接地符号。
 *
 * 阀片颜色只跟随 `status` 可靠遥信：真值带电、假值失电、未绑定或质量异常为琥珀虚线
 * 并标注 `?`。`count` 仅作动作次数显示，质量不可信时显示 `--`，不推断次数。
 * 避雷器是并联到地的泄放支路，拓扑按 `terminal` 处理，不串入主回路导通。
 */
export default function SurgeArrester({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label')
  const model = text(props, 'model')
  const showCount = booleanValue(props, 'showCount', true)
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const style = readStyle(props)

  const status = values.status
  const reliable = status !== undefined && !isUnreliable(status)
  const energized = reliable && status?.value === true
  const stateColor = reliable
    ? (energized ? 'var(--hmi-energized)' : 'var(--hmi-deenergized)')
    : 'var(--hmi-unknown)'
  // 带电与未知是安全状态，tone 不得覆盖；失电态才允许用语义色调。
  const frame = !reliable || energized ? stateColor : (toneColor(style.tone) ?? stateColor)
  const dash = reliable ? undefined : '4 3'
  const statusText = reliable ? (energized ? '带电' : '失电') : '状态未知'

  const countBound = Object.hasOwn(values, 'count')
  const count = values.count
  const countReliable = countBound && count !== undefined && isQualityReliable(count.quality) &&
    typeof count.value === 'number' && Number.isFinite(count.value)
  const countText = countReliable ? `${Math.trunc(count.value as number)} 次` : countBound ? '-- 次' : ''

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state

  const w = width > 0 ? width : UNIT_WIDTH
  const h = height > 0 ? height : UNIT_HEIGHT
  const scale = Math.min(w / UNIT_WIDTH, h / UNIT_HEIGHT)
  const cx = w / 2
  const cy = h / 2
  const topLeadEnd = cy + (16 - UNIT_HEIGHT / 2) * scale
  const bottomLeadStart = cy + (66 - UNIT_HEIGHT / 2) * scale

  return (
    <div
      className="hmi-widget hmi-surge-arrester"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-state={reliable ? (energized ? 'energized' : 'deenergized') : 'unknown'}
      {...styleData(style)}
    >
      <svg
        className="hmi-surge-arrester-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-label={`${label || '避雷器'} ${statusText}${countText ? ` ${countText}` : ''}`.trim()}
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
            className="hmi-symbol-body" x={18} y={16} width={20} height={28} rx={1.5}
            fill="var(--hmi-surface)" stroke={frame} strokeWidth={2.2} strokeDasharray={dash}
          />
          <line
            data-arrow-shaft="true" x1={28} y1={20} x2={28} y2={35} stroke={frame}
            strokeWidth={2} strokeDasharray={dash}
          />
          <path
            data-arrow-head="true" d="M23 30 L28 37 L33 30" fill="none" stroke={frame}
            strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash}
          />
          <g data-gap="true" stroke={frame} strokeWidth={2.2} strokeLinecap="round" strokeDasharray={dash}>
            <line x1={28} y1={44} x2={28} y2={48} />
            <line x1={28} y1={52} x2={28} y2={56} />
          </g>
          <g data-earth="true" stroke={colorOf(bottomState)} strokeWidth={2.2} strokeLinecap="round">
            <line data-earth-line="1" x1={16} y1={56} x2={40} y2={56} />
            <line data-earth-line="2" x1={20} y1={61} x2={36} y2={61} />
            <line data-earth-line="3" x1={24} y1={66} x2={32} y2={66} />
          </g>

          {!reliable && <g>
            <circle cx={44} cy={18} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
            <text
              x={44} y={18} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >?</text>
          </g>}
        </g>
      </svg>

      {showCount && countText && <span
        className="hmi-symbol-badge"
        data-tone={countReliable ? 'accent' : 'unknown'}
        title={countReliable ? `动作 ${countText}` : '动作计数未知'}
      >{countText}</span>}
      {model && <span className="hmi-symbol-caption">{model}</span>}
      {showLabel && label && <span
        className="hmi-symbol-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
    </div>
  )
}
