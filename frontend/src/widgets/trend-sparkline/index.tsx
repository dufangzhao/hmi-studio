import { useEffect, useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { trendSegment } from '../../services/realtimeStore'
import { booleanValue, numberValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

export interface SparklineSample {
  tsMs: number
  value: number
}

interface SparklineSeries {
  id: string
  segment: ReturnType<typeof trendSegment>
  samples: SparklineSample[]
}

export interface SparklineGeometry {
  path: string
  min: number
  max: number
  points: { x: number; y: number }[]
}

const MAX_SAMPLES = 240

function round(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 追加一个实时采样点：按时间窗裁剪、同一毫秒去重、保持时间升序。
 * 非有限时间戳/数值直接忽略，避免坏帧污染整条曲线。
 */
export function pushSparklineSample(
  samples: readonly SparklineSample[],
  sample: SparklineSample,
  windowMs: number,
  max = MAX_SAMPLES,
): SparklineSample[] {
  if (!Number.isFinite(sample.tsMs) || !Number.isFinite(sample.value)) return [...samples]
  const span = Math.max(1, windowMs)
  const cutoff = sample.tsMs - span
  const next = samples.filter((item) => item.tsMs >= cutoff && item.tsMs <= sample.tsMs)
  const existing = next.findIndex((item) => item.tsMs === sample.tsMs)
  if (existing >= 0) next[existing] = sample
  else next.push(sample)
  next.sort((left, right) => left.tsMs - right.tsMs)
  return next.slice(-Math.max(1, max))
}

/** 把采样点映射到给定画布尺寸；单点也返回坐标，供调用方画圆点。 */
export function sparklinePath(
  samples: readonly SparklineSample[],
  width: number,
  height: number,
  padding = 4,
): SparklineGeometry | null {
  const valid = samples.filter((item) => Number.isFinite(item.tsMs) && Number.isFinite(item.value))
  if (valid.length === 0) return null
  const w = Math.max(8, width)
  const h = Math.max(8, height)
  const pad = Math.min(Math.max(0, padding), Math.min(w, h) / 4)
  const values = valid.map((item) => item.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min
  const first = valid[0].tsMs
  const last = valid[valid.length - 1].tsMs
  const timeSpan = last - first
  const points = valid.map((item) => ({
    x: timeSpan > 0 ? pad + ((item.tsMs - first) / timeSpan) * (w - 2 * pad) : w / 2,
    y: span > 0 ? h - pad - ((item.value - min) / span) * (h - 2 * pad) : h / 2,
  }))
  return {
    path: points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${round(point.x)} ${round(point.y)}`).join(' '),
    min,
    max,
    points,
  }
}

/**
 * 迷你趋势：运行态按实时帧维护一个受时间窗约束的滚动采样缓冲，轻量 SVG 绘制。
 *
 * 不自行请求历史接口，也不伪造失联期间的数据；坏质量/缺值/断线时立即清除旧连续样本，
 * 显示「趋势未知」而不是把最后一次缓存值画成持续趋势。恢复后第一个有效样本从空序列
 * 重新开始，只画一个圆点，绝不与断线前的折线连成一条实线。
 */
export default function TrendSparkline({ props, values, mode, width, height }: WidgetRenderProps) {
  const label = text(props, 'label', '有功功率')
  const unit = text(props, 'unit', 'MW')
  const decimals = Math.min(6, Math.max(0, Math.round(numberValue(props, 'decimals', 1))))
  const windowMinutes = Math.min(120, Math.max(1, numberValue(props, 'windowMinutes', 10)))
  const showValue = booleanValue(props, 'showValue', true)
  const style = readStyle(props)

  const runtime = values.value
  const bound = Object.hasOwn(values, 'value')
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality) &&
    typeof runtime.value === 'number' && Number.isFinite(runtime.value)
  const latest = reliable ? runtime.value as number : undefined
  const tsMs = runtime?.tsMs
  const seriesId = runtime?.id
  const segment = trendSegment(runtime)

  const [series, setSeries] = useState<SparklineSeries>()
  const windowMs = windowMinutes * 60_000

  // 渲染时就排除上一段，避免新读数与旧折线同时出现一帧。
  function currentSamples(current: SparklineSeries | undefined) {
    return current && current.id === seriesId && current.segment === segment ? current.samples : []
  }
  const samples = mode === 'run' && reliable ? currentSamples(series) : []

  useEffect(() => {
    if (mode !== 'run' || latest === undefined || seriesId === undefined) {
      setSeries(undefined)
      return
    }
    const at = typeof tsMs === 'number' && Number.isFinite(tsMs) ? tsMs : Date.now()
    setSeries((current) => ({
      id: seriesId, segment,
      samples: pushSparklineSample(currentSamples(current), { tsMs: at, value: latest }, windowMs),
    }))
  }, [mode, latest, tsMs, windowMs, seriesId, segment])

  const state = !bound ? 'unbound' : !reliable ? 'unknown' : 'ready'
  const w = Math.max(48, width)
  const chartHeight = Math.max(24, height - 20)
  const geometry = state === 'ready' && samples.length > 0 ? sparklinePath(samples, w, chartHeight) : null
  const lineColor = state === 'ready' ? toneColor(style.tone) ?? 'var(--hmi-accent)' : 'var(--hmi-unknown)'
  const lastPoint = geometry?.points[geometry.points.length - 1]
  const reading = state === 'ready' && runtime !== undefined
    ? `${formatTagValue(runtime, { decimals })}${unit ? ` ${unit}` : ''}`
    : '----'
  const placeholder = mode === 'edit'
    ? '趋势预览（运行态采样）'
    : state === 'unbound'
      ? '未绑定趋势点位'
      : state === 'unknown'
        ? '趋势未知（数据不可信）'
        : '等待采样…'

  return (
    <div
      className="hmi-widget hmi-sparkline"
      data-state={state}
      data-quality={runtime?.quality ?? 'bad'}
      data-points={samples.length}
      data-run={mode === 'run'}
      {...styleData(style)}
      title={runtime?.id ? `${runtime.id} · 近 ${windowMinutes} 分钟` : `近 ${windowMinutes} 分钟`}
      aria-label={`${label}，近 ${windowMinutes} 分钟趋势，${reading}`}
    >
      <div className="hmi-sparkline__head">
        <span className="hmi-sparkline__label">{label}</span>
        {showValue && <span className="hmi-sparkline__value">{reading}</span>}
      </div>

      {geometry !== null && lastPoint !== undefined
        ? <svg
            className="hmi-sparkline__chart" viewBox={`0 0 ${w} ${chartHeight}`}
            preserveAspectRatio="none" role="img" aria-label={`${label} 趋势`}
          >
            <line
              x1={0} y1={chartHeight - 0.5} x2={w} y2={chartHeight - 0.5}
              stroke="var(--hmi-border)" strokeWidth={1}
            />
            {geometry.points.length > 1 && (
              <path
                data-sparkline="true" d={geometry.path} fill="none" stroke={lineColor}
                strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round"
              />
            )}
            <circle
              data-sparkline-dot="true" cx={lastPoint.x} cy={lastPoint.y} r={2}
              fill={lineColor} stroke="none"
            />
          </svg>
        : <div className="hmi-sparkline__placeholder" data-state={mode === 'edit' ? 'edit' : state}>
            {placeholder}
          </div>}
    </div>
  )
}
