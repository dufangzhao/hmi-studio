import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, text } from '../_shared/props'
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
  const round2 = (value: number) => Math.round(value * 100) / 100
  const w = width > 0 ? width : 148
  const h = height > 0 ? height : 84
  const cy = round2(h / 2)
  const drumW = round2(Math.min(34, Math.max(22, w * 0.22)))
  const drumH = round2(Math.min(24, Math.max(16, h * 0.28)))
  const drumX = round2((w - drumW) / 2)
  const drumY = round2(cy - drumH / 2)
  const flangeOffset = 5
  const leftFlangeX = round2(drumX - flangeOffset)
  const rightFlangeX = round2(drumX + drumW + flangeOffset)
  const drumRightX = round2(drumX + drumW)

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
          x1={leftFlangeX} y1={cy - 8} x2={leftFlangeX} y2={cy + 8}
          stroke="var(--hmi-text-muted)" strokeWidth={2.2} strokeLinecap="round"
        />
        <line
          x1={rightFlangeX} y1={cy - 8} x2={rightFlangeX} y2={cy + 8}
          stroke="var(--hmi-text-muted)" strokeWidth={2.2} strokeLinecap="round"
        />
        <line
          x1={leftFlangeX} y1={cy} x2={drumX} y2={cy}
          stroke="var(--hmi-text-muted)" strokeWidth={2.5}
        />
        <line
          x1={drumRightX} y1={cy} x2={rightFlangeX} y2={cy}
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
          fontFamily="var(--hmi-font-mono)" fontSize={9.5} fontWeight={700}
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
    </div>
  )
}
