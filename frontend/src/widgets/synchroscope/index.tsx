import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { booleanValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const SIZE = 220
const CX = 110
const CY = 110
const OUTER_RADIUS = 88
const INNER_RADIUS = 66

interface Reading {
  bound: boolean
  runtime: TagRuntimeValue | undefined
  value: number | undefined
}

function readNumeric(values: WidgetRenderProps['values'], slot: string): Reading {
  const bound = Object.hasOwn(values, slot)
  const runtime = values[slot]
  const value = bound && runtime !== undefined && isQualityReliable(runtime.quality) &&
    typeof runtime.value === 'number' && Number.isFinite(runtime.value)
    ? runtime.value
    : undefined
  return { bound, runtime, value }
}

function polar(angle: number, radius: number): [number, number] {
  const radians = angle * Math.PI / 180
  return [
    Math.round((CX + radius * Math.sin(radians)) * 100) / 100,
    Math.round((CY - radius * Math.cos(radians)) * 100) / 100,
  ]
}

/**
 * 相差的最小角距离（0–180°），供同期阈值判定。
 *
 * 这里绝不做展示精度舍入：`10.004°` 不能在判定前被截成 `10.00°` 而误判为可同期。
 * 先归一化到 [0,360)，再取正向与反向的最小值；`-10°`、`350°` 都得到 `10°`，
 * `360°` 得到 `0°`，只有真实角距跨过阈值时才改变结论。读数格式化只发生在展示层。
 */
function phaseDistance(value: number): number {
  const normalized = ((value % 360) + 360) % 360
  return Math.min(normalized, 360 - normalized)
}

/** 表盘标记角度：仅用于绘制旋转点，允许像素级舍入，不参与阈值判定。 */
function markerAngle(value: number): number {
  const normalized = ((value % 360) + 360) % 360
  return Math.round(normalized * 100) / 100
}

function signed(value: number, decimals: number): string {
  const text = value.toFixed(decimals)
  return value > 0 ? `+${text}` : text
}

/**
 * 同期表：电网/机组双圈 + 相差旋转标记 + 压差/频差/相差读数。
 *
 * 只有三路读数全部质量可靠、且阈值配置有效时才计算同期结论；任一路缺失、
 * 坏质量或阈值非法都按未知态处理，绝不使用失联数据声称「可同期」。
 */
export default function Synchroscope({ props, values, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '同期')
  const showReadings = booleanValue(props, 'showReadings', true)
  const style = readStyle(props)

  const voltageTolerance = validTolerance(props.voltageTolerance, 5)
  const frequencyTolerance = validTolerance(props.frequencyTolerance, 0.2)
  const phaseTolerance = validTolerance(props.phaseTolerance, 10)
  const tolerancesValid = voltageTolerance !== undefined && frequencyTolerance !== undefined &&
    phaseTolerance !== undefined
  const voltageToleranceValue = voltageTolerance ?? 0
  const frequencyToleranceValue = frequencyTolerance ?? 0
  const phaseToleranceValue = phaseTolerance ?? 0

  const voltage = readNumeric(values, 'voltageDiff')
  const frequency = readNumeric(values, 'frequencyDiff')
  const phase = readNumeric(values, 'phaseDiff')
  const allReliable = voltage.value !== undefined && frequency.value !== undefined && phase.value !== undefined
  const inSync = tolerancesValid && allReliable &&
    Math.abs(voltage.value!) <= voltageToleranceValue &&
    Math.abs(frequency.value!) <= frequencyToleranceValue &&
    phaseDistance(phase.value!) <= phaseToleranceValue
  const state = !allReliable || !tolerancesValid ? 'unknown' : inSync ? 'in-sync' : 'out-of-sync'
  const stateLabel = state === 'in-sync' ? '可同期' : state === 'out-of-sync' ? '不同期' : '数据未知'
  const frameColor = state === 'in-sync'
    ? 'var(--hmi-good)'
    : state === 'out-of-sync' ? 'var(--hmi-alarm-warn)' : 'var(--hmi-unknown)'
  const dash = state === 'unknown' ? '4 3' : undefined
  const angle = phase.value !== undefined ? markerAngle(phase.value) : 0
  const marker = state !== 'unknown' ? polar(angle, INNER_RADIUS) : undefined
  const labelColor = toneColor(style.tone) ?? 'var(--hmi-text-muted)'

  const readings = [
    { slot: 'voltageDiff', label: '压差', unit: 'V', decimals: 2, reading: voltage },
    { slot: 'frequencyDiff', label: '频差', unit: 'Hz', decimals: 2, reading: frequency },
    { slot: 'phaseDiff', label: '相差', unit: '°', decimals: 1, reading: phase },
  ]
  const readingSummary = readings
    .map(({ label: rowLabel, unit, decimals, reading }) =>
      `${rowLabel} ${reading.value === undefined ? '----' : `${signed(reading.value, decimals)}${unit}`}`)
    .join('，')

  return (
    <div
      className="hmi-widget hmi-synchroscope"
      data-sync={state}
      data-invalid-tolerance={tolerancesValid ? undefined : 'true'}
      data-run={mode === 'run'}
      {...styleData(style)}
      style={{ borderColor: frameColor }}
      aria-label={`${label}，${stateLabel}，${readingSummary}`}
      title={`同期判据：压差 ≤ ${voltageToleranceValue} V，频差 ≤ ${frequencyToleranceValue} Hz，相差 ≤ ${phaseToleranceValue}°`}
    >
      <div className="hmi-synchroscope__head">
        <span className="hmi-synchroscope__label" style={{ color: labelColor }}>{label}</span>
        <span className="hmi-synchroscope__state" data-sync={state}>{stateLabel}</span>
      </div>

      <svg
        className="hmi-synchroscope__dial" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img"
        aria-label={`${label} 双圈同期表，${stateLabel}`}
      >
        <circle
          data-ring="grid" cx={CX} cy={CY} r={OUTER_RADIUS} fill="none"
          stroke={frameColor} strokeWidth={2} strokeDasharray={dash}
        />
        <circle
          data-ring="generator" cx={CX} cy={CY} r={INNER_RADIUS} fill="none"
          stroke={frameColor} strokeWidth={1.4} strokeDasharray={dash}
        />
        {Array.from({ length: 12 }, (_, index) => {
          const tickAngle = index * 30
          const major = tickAngle % 90 === 0
          const [x1, y1] = polar(tickAngle, OUTER_RADIUS - (major ? 10 : 5))
          const [x2, y2] = polar(tickAngle, OUTER_RADIUS - 1)
          return <line
            key={tickAngle} x1={x1} y1={y1} x2={x2} y2={y2}
            stroke={major ? frameColor : 'var(--hmi-text-muted)'} strokeWidth={major ? 1.6 : 1}
          />
        })}
        <line
          data-target="true" x1={CX} y1={CY - OUTER_RADIUS} x2={CX} y2={CY - OUTER_RADIUS + 10}
          stroke={frameColor} strokeWidth={2.4}
        />
        {marker !== undefined && (
          <circle
            data-sync-dot={state === 'in-sync' ? 'true' : undefined}
            data-phase-marker={state === 'out-of-sync' ? 'true' : undefined}
            cx={marker[0]} cy={marker[1]} r={4.2}
            fill={state === 'in-sync' ? 'var(--hmi-good)' : 'var(--hmi-alarm-warn)'}
            stroke="var(--hmi-surface)" strokeWidth={1.4}
          />
        )}
        {state === 'unknown' && (
          <text
            x={CX} y={CY - 8} textAnchor="middle" fill="var(--hmi-unknown)"
            fontFamily="var(--hmi-font-mono)" fontSize={22} fontWeight={700}
          >?</text>
        )}
        <text
          x={CX} y={CY + (state === 'unknown' ? 16 : 6)} textAnchor="middle"
          fill={frameColor} fontFamily="var(--hmi-font-sans)" fontSize={12} fontWeight={700}
        >{stateLabel}</text>
        <text
          x={CX} y={14} textAnchor="middle" fill="var(--hmi-text-muted)"
          fontFamily="var(--hmi-font-sans)" fontSize={9}
        >电网</text>
        <text
          x={CX} y={SIZE - 8} textAnchor="middle" fill="var(--hmi-text-muted)"
          fontFamily="var(--hmi-font-sans)" fontSize={9}
        >机组</text>
      </svg>

      {showReadings && (
        <div className="hmi-synchroscope__readings">
          {readings.map(({ slot, label: rowLabel, unit, decimals, reading }) => (
            <div
              key={slot} className="hmi-synchroscope__reading" data-slot={slot}
              data-quality={reading.value === undefined ? 'bad' : reading.runtime?.quality ?? 'bad'}
            >
              <span className="hmi-synchroscope__reading-label">{rowLabel}</span>
              <span className="hmi-synchroscope__reading-value">
                {reading.value === undefined ? '----' : `${signed(reading.value, decimals)} ${unit}`}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 显式 NaN/Infinity/负数阈值属于配置错误，不得回退默认值后继续声称同期。 */
function validTolerance(value: unknown, fallback: number): number | undefined {
  if (value === undefined) return fallback
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}
