import { useId } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { numberValue, text } from '../_shared/props'
import '../_shared/widgets.css'
import { defaultZonesForRange, matchesDefaultGaugeZones } from './zones'
import type { GaugeZoneTone } from './zones'

const zoneTokens: Record<GaugeZoneTone, string> = {
  good: '--hmi-good',
  warn: '--hmi-alarm-warn',
  alarm: '--hmi-alarm-high',
}

interface GaugeZone {
  from: number
  to: number
  tone: GaugeZoneTone
}

const CX = 84
const CY = 84
const RADIUS = 60
const START_ANGLE = 135
const SWEEP_ANGLE = 270
const SCALE_LABEL_RADIUS = RADIUS - 15

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function polar(angle: number, radius = RADIUS): [number, number] {
  const radians = angle * Math.PI / 180
  return [round(CX + radius * Math.cos(radians)), round(CY + radius * Math.sin(radians))]
}

function arcPath(from: number, to: number, radius = RADIUS): string {
  const [x0, y0] = polar(from, radius)
  const [x1, y1] = polar(to, radius)
  const large = to - from > 180 ? 1 : 0
  return `M ${x0} ${y0} A ${radius} ${radius} 0 ${large} 1 ${x1} ${y1}`
}

/**
 * 刻度数字使用基于当前刻度步长的精简格式：
 * - 常规整数不带 `.0`，避免与中心读数 `15.0` 混淆；
 * - 大数小跨度（如 100000..100010）按步长保留可分辨的整数刻度，不把全部刻度挤成 `1.00e+5`；
 * - 极小/极大数值改用足够有效位的科学计数，确保无 `NaN` 且各刻度可区分。
 */
function formatScaleValue(value: number, step: number): string {
  if (!Number.isFinite(value)) return ''
  const normalized = Object.is(value, -0) ? 0 : value
  if (normalized === 0) return '0'
  const abs = Math.abs(normalized)
  const absStep = Number.isFinite(step) && step > 0 ? step : 0
  if (abs >= 1e12 || abs < 1e-6) {
    const ratio = absStep > 0 ? abs / absStep : abs
    const sigDigits = Number.isFinite(ratio) && ratio > 0
      ? Math.min(15, Math.max(3, Math.ceil(Math.log10(ratio)) + 2))
      : 6
    const rounded = Number(normalized.toPrecision(sigDigits))
    return String(Object.is(rounded, -0) ? 0 : rounded)
  }
  const decimals = absStep > 0
    ? Math.min(12, Math.max(0, Math.ceil(-Math.log10(absStep)) + 2))
    : 3
  const factor = 10 ** decimals
  const scaled = normalized * factor
  if (!Number.isFinite(factor) || !Number.isFinite(scaled)) {
    const rounded = Number(normalized.toPrecision(12))
    return String(Object.is(rounded, -0) ? 0 : rounded)
  }
  const rounded = Math.round(scaled) / factor
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

/** 非法分区（缺 from/to、to<=from、未知色调）一律忽略，不阻断其余分区绘制。 */
function gaugeZones(raw: unknown, min: number, max: number): GaugeZone[] {
  if (!(max > min) || !Array.isArray(raw)) return []
  const zones: GaugeZone[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const zone = item as Record<string, unknown>
    const from = zone.from
    const to = zone.to
    if (typeof from !== 'number' || !Number.isFinite(from)) continue
    if (typeof to !== 'number' || !Number.isFinite(to) || !(to > from)) continue
    if (typeof zone.color !== 'string' || !Object.hasOwn(zoneTokens, zone.color)) continue
    const start = clamp(from, min, max)
    const end = clamp(to, min, max)
    if (!(end > start)) continue
    zones.push({ from: start, to: end, tone: zone.color as GaugeZoneTone })
  }
  return zones
}

/**
 * 色段来源：
 * - `zones` 缺省或仍是未定制的工厂默认 `[0..10, 10..13, 13..15]`：按当前 [min, max] 比例铺满，
 *   兼容旧画面把量程改成 100 但保存的 zones 仍是 0..15 的情况；
 * - 用户已定制其他数值区间：严格按保存值钳制到 [min, max] 绘制，不擅自重缩放。
 */
function effectiveZones(raw: unknown, min: number, max: number): GaugeZone[] {
  if (raw === undefined || matchesDefaultGaugeZones(raw)) {
    return defaultZonesForRange(min, max).map((zone) => ({
      from: zone.from, to: zone.to, tone: zone.color,
    }))
  }
  return gaugeZones(raw, min, max)
}

/**
 * 指针仪表：270° 圆弧轨道 + 彩色分区弧 + 主刻度数字 + 指针 + 中心读数。
 *
 * 越界值先钳制到量程再换算角度与读数；质量不可靠时隐藏指针并显示 `----`。
 * 渐变与裁剪 id 由 `useId()` 派生，保证同屏多实例不互相覆盖。
 */
export default function AnalogGauge({ props, values }: WidgetRenderProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const uid = rawId || 'gauge'
  const gradientId = `hmi-gauge-grad-${uid}`
  const clipId = `hmi-gauge-clip-${uid}`
  const label = text(props, 'label', '转速')
  const unit = text(props, 'unit', 'rpm')
  // 显式传入的 min/max 必须本身就是有限数字；NaN/Infinity/-Infinity 不得被
  // `numberValue()` 静默替换回默认量程。只有属性缺省（undefined）才回退 0..15。
  const minInput = props.min
  const maxInput = props.max
  const minValid = minInput === undefined || (typeof minInput === 'number' && Number.isFinite(minInput))
  const maxValid = maxInput === undefined || (typeof maxInput === 'number' && Number.isFinite(maxInput))
  const rawMin = typeof minInput === 'number' ? minInput : 0
  const rawMax = typeof maxInput === 'number' ? maxInput : 15
  const span = rawMax - rawMin
  // 量程必须有限且严格递增，否则角度换算没有意义：隐藏指针并显示占位读数。
  const validRange = minValid && maxValid && Number.isFinite(span) && span > 0
  const min = validRange ? rawMin : 0
  const max = validRange ? rawMax : 1
  const decimals = numberValue(props, 'decimals', 1)
  const tickCount = Math.max(2, Math.min(21, Math.round(numberValue(props, 'majorTicks', 6))))
  const zones = validRange ? effectiveZones(props.zones, min, max) : []

  const runtime = values.value
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const numeric = reliable && typeof runtime.value === 'number' && Number.isFinite(runtime.value)
    ? runtime.value
    : undefined
  const bounded = numeric === undefined || !validRange ? undefined : clamp(numeric, min, max)
  const reading = bounded === undefined || runtime === undefined
    ? '----'
    : formatTagValue({ ...runtime, value: bounded }, { decimals })
  const fraction = bounded === undefined || !validRange ? 0 : (bounded - min) / (max - min)
  const pointerAngle = START_ANGLE + SWEEP_ANGLE * fraction
  const [pointerX, pointerY] = polar(pointerAngle, RADIUS - 18)
  const angleOf = (value: number) => START_ANGLE + SWEEP_ANGLE * ((value - min) / (max - min))
  const tickStep = validRange && tickCount > 1 ? (max - min) / (tickCount - 1) : 0
  const ticks = Array.from({ length: tickCount }, (_, index) => {
    const ratio = index / (tickCount - 1)
    const angle = START_ANGLE + SWEEP_ANGLE * ratio
    return {
      angle,
      value: min + (max - min) * ratio,
      scale: validRange,
    }
  })

  return (
    <div
      className="hmi-widget hmi-gauge" data-quality={runtime?.quality ?? 'bad'}
      data-pointer={bounded !== undefined ? 'true' : 'false'}
      data-invalid-range={validRange ? undefined : 'true'}
    >
      <svg
        className="hmi-gauge-svg" viewBox="0 0 168 168" role="img"
        aria-label={`${label} ${reading}${unit ? ` ${unit}` : ''}`.trim()}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--hmi-surface-elevated)" />
            <stop offset="100%" stopColor="var(--hmi-surface)" />
          </linearGradient>
          <clipPath id={clipId}>
            <circle cx={CX} cy={CY} r={RADIUS + 8} />
          </clipPath>
        </defs>

        <circle
          className="hmi-gauge-body"
          cx={CX} cy={CY} r={RADIUS + 9} fill={`url(#${gradientId})`}
          stroke={reliable ? 'var(--hmi-border)' : 'var(--hmi-unknown)'} strokeWidth={1.4}
          strokeDasharray={reliable ? undefined : '4 3'}
        />

        <g clipPath={`url(#${clipId})`}>
          {/* 完整量程底槽：即使只配置了局部色段，表盘也不会发空。 */}
          <path
            className="hmi-gauge-track" data-gauge-track="true"
            d={arcPath(START_ANGLE, START_ANGLE + SWEEP_ANGLE)} fill="none"
            stroke="var(--hmi-border)" strokeWidth={8} opacity={0.55}
          />
          {zones.map((zone, index) => (
            <path
              key={index} d={arcPath(angleOf(zone.from), angleOf(zone.to))} fill="none"
              stroke={`var(${zoneTokens[zone.tone]})`} strokeWidth={8} opacity={0.8}
            />
          ))}
          {ticks.map((tick, index) => {
            const [x1, y1] = polar(tick.angle, RADIUS - 12)
            const [x2, y2] = polar(tick.angle, RADIUS - 3)
            return <line
              key={index} x1={x1} y1={y1} x2={x2} y2={y2}
              stroke="var(--hmi-text-muted)" strokeWidth={1.4}
            />
          })}
          {ticks.map((tick, index) => {
            if (!tick.scale) return null
            const [x, y] = polar(tick.angle, SCALE_LABEL_RADIUS)
            return <text
              key={index} className="hmi-gauge-scale" data-scale-label="true"
              x={x} y={y} textAnchor="middle" dominantBaseline="central"
              fill="var(--hmi-text-muted)" fontFamily="var(--hmi-font-mono)"
              fontSize={7.5} fontWeight={600}
            >{formatScaleValue(tick.value, tickStep)}</text>
          })}
        </g>

        <path
          d={arcPath(START_ANGLE, START_ANGLE + SWEEP_ANGLE)} fill="none"
          stroke="var(--hmi-border)" strokeWidth={1.2}
        />

        {bounded !== undefined && (
          <line
            data-pointer="true" x1={CX} y1={CY} x2={pointerX} y2={pointerY}
            stroke="var(--hmi-accent)" strokeWidth={3} strokeLinecap="round"
          />
        )}
        <circle
          cx={CX} cy={CY} r={4.2} fill="var(--hmi-surface)"
          stroke={bounded === undefined ? 'var(--hmi-unknown)' : 'var(--hmi-accent)'} strokeWidth={2}
        />

        <text
          className="hmi-gauge-label"
          x={CX} y={62} textAnchor="middle" fill="var(--hmi-text-muted)"
          fontFamily="var(--hmi-font-sans)" fontSize={11} fontWeight={600}
        >{label}</text>
        <text
          className="hmi-gauge-reading"
          x={CX} y={112} textAnchor="middle" fill="var(--hmi-text-primary)"
          fontFamily="var(--hmi-font-mono)" fontSize={19} fontWeight={700}
        >{reading}</text>
        {unit && (
          <text
            className="hmi-gauge-unit"
            x={CX} y={128} textAnchor="middle" fill="var(--hmi-text-muted)"
            fontFamily="var(--hmi-font-sans)" fontSize={10}
          >{unit}</text>
        )}
      </svg>
    </div>
  )
}
