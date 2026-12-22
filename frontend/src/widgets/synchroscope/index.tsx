import type { WidgetRenderProps } from '../../contracts'
import { useTagsMapUnitsVerified } from '../../core/tagCatalogFreshness'
import { booleanValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import { evaluateSync } from './measurements'
import '../_shared/widgets.css'
import './synchroscope.css'

export { resolveVoltageUnitScale } from './measurements'

const C = 110
const R = 86
const axisColor = 'var(--hmi-text-muted)'

function polar(angle: number, radius: number): [number, number] {
  const radians = angle * Math.PI / 180
  return [C + radius * Math.sin(radians), C - radius * Math.cos(radians)]
}

export default function Synchroscope(input: WidgetRenderProps) {
  const { props, tagsMap, mode } = input
  const label = text(props, 'label', '同期')
  const showReadings = booleanValue(props, 'showReadings', true)
  const style = readStyle(props)
  const verified = useTagsMapUnitsVerified(tagsMap)
  const { readings, state, label: stateLabel, permit, conflict, permissionText, exceeded } = evaluateSync(input, verified)
  const phase = readings[2]
  const unknown = state === 'unknown'
  const invalid = readings.filter(r => r.issue)
  const clear = state === 'in-sync' && (permit === 'unbound' || permit === 'granted')
  const color = unknown ? 'var(--hmi-unknown)' : clear ? 'var(--hmi-good)' :
    exceeded.length ? 'var(--hmi-alarm-warn)' : 'var(--hmi-accent)'
  const angle = phase.value ?? 0
  const [x, y] = polar(angle, R - 7)
  const unavailable = invalid.map(r => r.label).join('、') + (invalid.length === 1 ? invalid[0].issue : '未知')
  const over = exceeded.length ? exceeded.join('、') + '超限' : ''
  const info = unknown ? unavailable : over || '两侧相位差'
  const summary = readings.map(r => r.label + (r.issue ?? (r.display + r.unit + (r.exceeded ? ' 超限' : '')))).join('，')
  const title = readings.map(r =>
    r.label + (r.limit === undefined ? '限值无效' : ' ≤ ' + r.limit + ' ' + r.unit) + (r.issue ? ' · ' + r.issue : '')
  ).join('，')

  return (
    <div
      className="hmi-widget hmi-synchroscope"
      data-sync={state}
      data-permission={permit}
      data-conflict={conflict || undefined}
      data-invalid-tolerance={readings.some(r => r.limit === undefined) || undefined}
      data-invalid-unit={readings.some(r => r.issue === '单位不符') || undefined}
      data-unit-unverified={!verified || undefined}
      data-run={mode === 'run'}
      {...styleData(style)}
      style={{ borderColor: color }}
      aria-label={`${label}，${stateLabel}，${summary}，外部许可${permissionText}`}
      title={title + '。仪表仅比较测量值，外部许可独立读取。'}
    >
      <div className="hmi-synchroscope__head">
        <span className="hmi-synchroscope__label" style={{ color: toneColor(style.tone) ?? axisColor }}>{label}</span>
        <span className="hmi-synchroscope__state" data-sync={state} style={{ color }}>{stateLabel}</span>
      </div>
      <svg className="hmi-synchroscope__dial" viewBox="0 0 220 220" role="img" aria-label={label + '，' + info + (unknown && over ? '，' + over : '')}>
        <circle data-ring="grid" cx={C} cy={C} r={R} fill="none"
          stroke={axisColor} strokeOpacity={0.5} strokeWidth={1.5} strokeDasharray={unknown ? '4 3' : undefined} />
        <circle data-ring="generator" cx={C} cy={C} r={R - 17} fill="none" stroke="var(--hmi-border)" />
        {phase.limit !== undefined && phase.limit > 0 && !unknown && (
          <circle cx={C} cy={C} r={R} fill="none" stroke="var(--hmi-accent)" strokeWidth={6}
            pathLength={360} strokeDasharray={`${2 * phase.limit} 360`}
            transform={`rotate(${-90 - phase.limit} ${C} ${C})`} />
        )}
        {Array.from({ length: 36 }, (_, i) => {
          const major = i % 3 === 0
          const [x1, y1] = polar(i * 10, R - (major ? 13 : 7))
          const [x2, y2] = polar(i * 10, R - 3)
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2}
            stroke={i === 0 ? 'var(--hmi-accent)' : axisColor} strokeWidth={major ? 2 : 1} />
        })}
        <g textAnchor="middle" fill={axisColor} fontSize="11" fontFamily="var(--hmi-font-mono)">
          <text x={C} y="14">0°</text>
          <text x="12" y="114">−90</text>
          <text x="208" y="114">+90</text>
          <text x={C} y="216">180°</text>
        </g>
        {!unknown && <g>
          <path d="M110 18 L105 26 L115 26 Z" fill={color} transform={`rotate(${angle} 110 110)`} />
          <circle data-sync-dot={clear || undefined} data-phase-marker={!clear || undefined}
            cx={x} cy={y} r={5} fill={color} stroke="var(--hmi-surface)" strokeWidth={1.5} />
        </g>}
        <text x={C} y={unknown && over ? 96 : 111} fill="var(--hmi-text-primary)" fontFamily="var(--hmi-font-mono)"
          textAnchor="middle" fontSize={Math.min(23, 180 / (phase.display.length + 1))} fontWeight={700}>
          {unknown ? '?' : phase.display + '°'}
        </text>
        <text x={C} y={unknown && over ? 117 : 134} fill={color} fontSize={info.length > 8 ? 10 : 13} fontWeight={600}
          fontFamily="var(--hmi-font-sans)" textAnchor="middle">{info}</text>
        {unknown && over && <text x={C} y="137" textAnchor="middle" fontSize={12}
          fill="var(--hmi-alarm-high)" fontFamily="var(--hmi-font-sans)" fontWeight={600}>{over}</text>}
      </svg>
      {showReadings && <div className="hmi-synchroscope__readings">
        {readings.map(r => (
          <div key={r.slot} className="hmi-synchroscope__reading" data-slot={r.slot}
            data-quality={r.quality} data-over={r.exceeded || undefined}
            title={r.label + ' ' + r.display + ' ' + r.unit + (r.limit !== undefined ? ' · 允许 ±' + r.limit + ' ' + r.unit : '')}>
            <span className="hmi-synchroscope__reading-label">{r.label}{r.exceeded ? '超限' : ''}</span>
            <span className="hmi-synchroscope__reading-value">{r.value === undefined ? '----' : r.display + ' ' + r.unit}</span>
            <span className="hmi-synchroscope__limit">{r.limit === undefined ? '限值无效' : '±' + r.limit + ' ' + r.unit}</span>
          </div>
        ))}
      </div>}
      <div className="hmi-synchroscope__permit" data-warning={conflict || (permit === 'granted' && unknown) || undefined}>
        <span>外部许可</span><strong>{permissionText}</strong>
      </div>
    </div>
  )
}
