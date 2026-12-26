import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'
import './torque-sensor.css'

interface MetricRow {
  slot: 'torque' | 'speed' | 'mechPower'
  symbol: string
  unit: string
  decimals: number
}

function readMetric(sample: TagRuntimeValue | undefined, bound: boolean, decimals: number): {
  text: string
  quality: 'good' | 'unknown' | 'unbound'
} {
  if (!bound) return { text: '—', quality: 'unbound' }
  if (!sample || !isQualityReliable(sample.quality) || sample.value === null || sample.value === undefined) {
    return { text: '—', quality: 'unknown' }
  }
  if (typeof sample.value === 'number' && !Number.isFinite(sample.value)) {
    return { text: '—', quality: 'unknown' }
  }
  return { text: formatTagValue(sample, { decimals }), quality: 'good' }
}

/**
 * 扭矩转速传感器（如 HBM T40B）：
 * 左右非电气机械轴端口（offset 0.5）经联轴法兰接入中心扭矩传感鼓，
 * 下方以高对比等宽表格显示实时扭矩 T、转速 n 及可选机械功率 P。
 */
export default function TorqueSensor({ props, values, tagBindings, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label', 'T40B')
  const rating = text(props, 'rating')
  const showLabel = booleanValue(props, 'showLabel', true)
  const showMetrics = booleanValue(props, 'showMetrics', true)
  const showPower = booleanValue(props, 'showPower', true)
  const torqueUnit = text(props, 'torqueUnit', 'N·m')
  const speedUnit = text(props, 'speedUnit', 'r/min')
  const powerUnit = text(props, 'powerUnit', 'kW')

  const rows: MetricRow[] = [
    { slot: 'torque', symbol: 'T', unit: torqueUnit, decimals: 1 },
    { slot: 'speed', symbol: 'n', unit: speedUnit, decimals: 0 },
  ]
  if (showPower) {
    rows.push({ slot: 'mechPower', symbol: 'P', unit: powerUnit, decimals: 1 })
  }

  const metrics = rows.map((row) => {
    const bound = Boolean(tagBindings?.[row.slot]) || Object.hasOwn(values, row.slot)
    const sample = values[row.slot]
    const parsed = readMetric(sample, bound, row.decimals)
    return { ...row, ...parsed }
  })

  const hasBadQuality = metrics.some((item) => item.quality === 'unknown')
  const w = width > 0 ? width : defaultSize.width
  const h = height > 0 ? height : defaultSize.height
  const cy = h / 2
  // 两端短轴各占 11/64，拉宽时传感器与法兰一同伸展，轴线始终对准端口。
  const drumW = w / 2
  const drumH = h * 5 / 9
  const drumX = w / 4
  const drumY = cy - drumH / 2
  const leftFlangeX = w * 11 / 64
  const rightFlangeX = w - leftFlangeX
  const flangeHalfHeight = h * 2 / 9
  const textSize = Math.min(14, drumW / 3, drumH * 0.6)

  return (
    <div
      className="hmi-widget hmi-torque-sensor"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-quality={hasBadQuality ? 'unknown' : 'good'}
    >
      <svg
        className="hmi-torque-sensor__svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '扭矩转速传感器'}${hasBadQuality ? ' 数据不可信' : ''}`}
      >
        <line
          data-shaft="left" data-lead="left" x1={0} y1={cy} x2={leftFlangeX} y2={cy}
          stroke="var(--hmi-text-muted)" strokeWidth={3.5}
        />
        <line
          data-shaft="right" data-lead="right" x1={rightFlangeX} y1={cy} x2={w} y2={cy}
          stroke="var(--hmi-text-muted)" strokeWidth={3.5}
        />
        <line
          x1={leftFlangeX} y1={cy - flangeHalfHeight} x2={leftFlangeX} y2={cy + flangeHalfHeight}
          stroke="var(--hmi-text-muted)" strokeWidth={2.2} strokeLinecap="round"
        />
        <line
          x1={rightFlangeX} y1={cy - flangeHalfHeight} x2={rightFlangeX} y2={cy + flangeHalfHeight}
          stroke="var(--hmi-text-muted)" strokeWidth={2.2} strokeLinecap="round"
        />
        <line
          x1={leftFlangeX} y1={cy} x2={drumX} y2={cy}
          stroke="var(--hmi-text-muted)" strokeWidth={2.5}
        />
        <line
          x1={drumX + drumW} y1={cy} x2={rightFlangeX} y2={cy}
          stroke="var(--hmi-text-muted)" strokeWidth={2.5}
        />
        <rect
          x={drumX} y={drumY} width={drumW} height={drumH} rx={3}
          fill="var(--hmi-surface)"
          stroke={hasBadQuality ? 'var(--hmi-unknown)' : 'var(--hmi-border-strong)'}
          strokeWidth={1.8}
          strokeDasharray={hasBadQuality ? '4 2.5' : undefined}
        />
        <text
          x={w / 2} y={cy}
          textAnchor="middle" dominantBaseline="central"
          fill={hasBadQuality ? 'var(--hmi-unknown)' : 'var(--hmi-text-primary)'}
          fontFamily="var(--hmi-font-mono)" fontSize={textSize} fontWeight={700}
        >T/n</text>
      </svg>

      {showLabel && label && (
        <span
          className="hmi-symbol-label hmi-torque-sensor__label"
          data-position="top"
          data-label-key="label"
          style={labelStyle(props, 'label')}
        >
          {label}
          {rating ? ` · ${rating}` : ''}
        </span>
      )}

      {showMetrics && (
        <div className="hmi-torque-sensor__metrics" data-quality={hasBadQuality ? 'unknown' : 'good'}>
          {metrics.map((metric) => (
            <span
              key={metric.slot}
              className="hmi-torque-sensor__metric tabular-nums"
              data-slot={metric.slot}
              data-quality={metric.quality}
            >
              <span className="hmi-torque-sensor__sym">{metric.symbol}</span>
              <strong className="hmi-torque-sensor__val">{metric.text}</strong>
              <span className="hmi-torque-sensor__unit">{metric.unit}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
