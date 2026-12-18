import { useEffect, useState } from 'react'
import type { HistoryPoint, WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { apiClient } from '../../services/apiClient'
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

interface SparklineHistory {
  tagId: string
  seriesId: string | undefined
  segment: ReturnType<typeof trendSegment>
  samples: SparklineSample[]
}

interface SparklineContinuity {
  ready: boolean
  hasReady: boolean
  observedNotReady: boolean
  tagId: string | undefined
  seriesId: string | undefined
  segment: ReturnType<typeof trendSegment>
  originTsMs: number
}

export interface SparklineGeometry {
  path: string
  min: number
  max: number
  points: { x: number; y: number }[]
}

const MAX_SAMPLES = 240
const HISTORY_MAX_POINTS = 120
const EDIT_PREVIEW_PATH = 'M 4 34 C 24 30 34 18 54 24 S 88 38 108 24 S 146 10 168 20 S 188 28 196 18'

function round(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * 追加一个实时采样点：按时间窗裁剪、同一毫秒去重、保持时间升序。
 * 非有限时间戳/数值直接忽略，避免坏帧污染整条曲线。
 * 迟到的旧样本按升序安全合并；窗口裁剪始终基于最新样本时间戳，绝不清空/覆盖更新的实时采样。
 */
export function pushSparklineSample(
  samples: readonly SparklineSample[],
  sample: SparklineSample,
  windowMs: number,
  max = MAX_SAMPLES,
): SparklineSample[] {
  if (!Number.isFinite(sample.tsMs) || !Number.isFinite(sample.value)) return [...samples]
  const span = Math.max(1, windowMs)
  let latestTs = sample.tsMs
  for (const item of samples) {
    if (Number.isFinite(item.tsMs) && Number.isFinite(item.value) && item.tsMs > latestTs) {
      latestTs = item.tsMs
    }
  }
  const cutoff = latestTs - span
  const byTs = new Map<number, SparklineSample>()
  for (const item of samples) {
    if (!Number.isFinite(item.tsMs) || !Number.isFinite(item.value)) continue
    if (item.tsMs < cutoff || item.tsMs > latestTs) continue
    byTs.set(item.tsMs, { tsMs: item.tsMs, value: item.value })
  }
  if (sample.tsMs >= cutoff && sample.tsMs <= latestTs) {
    byTs.set(sample.tsMs, { tsMs: sample.tsMs, value: sample.value })
  }
  const next = [...byTs.values()].sort((left, right) => left.tsMs - right.tsMs)
  return next.slice(-Math.max(1, max))
}

/**
 * 从 `/api/history` 响应中提取可信的有限数值样本。
 *
 * 质量不可信、非数值或非有限时间戳都会形成断点；只保留断点之后的最后一段连续正常样本，
 * 避免把历史坏质量区间画成一条看似连续的实线。
 */
export function historySparklineSamples(points: readonly HistoryPoint[]): SparklineSample[] {
  const ordered = points
    .filter((point) => Number.isFinite(point.tsMs))
    .slice()
    .sort((left, right) => left.tsMs - right.tsMs)
  let current: SparklineSample[] = []
  for (const point of ordered) {
    const value = point.value
    if (isQualityReliable(point.quality) && typeof value === 'number' && Number.isFinite(value)) {
      current.push({ tsMs: point.tsMs, value })
    } else {
      current = []
    }
  }
  return current
}

/**
 * 合并历史样本与实时采样：按 tsMs 升序去重（同一毫秒以更新的实时点为准）、
 * 按最新时间戳裁剪时间窗并限制点数。
 */
export function mergeSparklineSamples(
  history: readonly SparklineSample[],
  live: readonly SparklineSample[],
  windowMs: number,
  max = MAX_SAMPLES,
): SparklineSample[] {
  const byTs = new Map<number, SparklineSample>()
  const accept = (sample: SparklineSample) => {
    if (!Number.isFinite(sample.tsMs) || !Number.isFinite(sample.value)) return
    byTs.set(sample.tsMs, { tsMs: sample.tsMs, value: sample.value })
  }
  for (const sample of history) accept(sample)
  // 实时采样后写入：同一毫秒若历史与实时冲突，保留更新的实时值。
  for (const sample of live) accept(sample)
  const sorted = [...byTs.values()].sort((left, right) => left.tsMs - right.tsMs)
  if (sorted.length === 0) return []
  const latest = sorted[sorted.length - 1].tsMs
  const cutoff = latest - Math.max(1, windowMs)
  return sorted.filter((sample) => sample.tsMs >= cutoff).slice(-Math.max(1, max))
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
 * 迷你趋势：运行态按实时帧维护一个受时间窗约束的滚动采样缓冲，并挂载时拉取窗口期历史样本，
 * 轻量 SVG 绘制。
 *
 * 历史样本与实时样本按连续性和时间戳合并，坏质量/缺值/断线时立即清除旧连续样本，
 * 显示「趋势未知」而不是把最后一次缓存值画成持续趋势。恢复后第一个有效样本从空序列
 * 重新开始，绝不与断线前的折线连成一条实线。编辑态只画示意曲线，不输出 `data-sparkline="true"`。
 */
export default function TrendSparkline({
  props, values, mode, width, height, tagBindings,
}: WidgetRenderProps) {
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
  const tagId = tagBindings?.value ?? runtime?.id
  const segment = trendSegment(runtime)
  const state = !bound ? 'unbound' : !reliable ? 'unknown' : 'ready'

  const [series, setSeries] = useState<SparklineSeries>()
  const [history, setHistory] = useState<SparklineHistory>()
  const [continuity] = useState<SparklineContinuity>(() => ({
    ready: false,
    hasReady: false,
    observedNotReady: false,
    tagId: undefined,
    seriesId: undefined,
    segment: undefined,
    originTsMs: Number.NEGATIVE_INFINITY,
  }))
  const windowMs = windowMinutes * 60_000

  // 记录本轮连续采样的起点时间戳：断线/未知恢复、首次连续段或 continuityId 变更时重置。
  // 首次可用段沿用完整时间窗历史；从不可用/未知态恢复或检测到新连续段时，
  // 起点收窄到恢复首个样本时间戳，历史请求与回调合并都严格过滤此前的旧点。
  const sampleAt = typeof tsMs === 'number' && Number.isFinite(tsMs) ? tsMs : Date.now()
  if (mode !== 'run') {
    continuity.ready = false
    continuity.hasReady = false
    continuity.observedNotReady = false
    continuity.tagId = undefined
    continuity.seriesId = undefined
    continuity.segment = undefined
    continuity.originTsMs = Number.NEGATIVE_INFINITY
  } else if (state === 'ready') {
    const sameTag = continuity.tagId !== undefined && continuity.tagId === tagId
    const sameSegment = Object.is(continuity.seriesId, seriesId) && Object.is(continuity.segment, segment)
    if (!continuity.ready) {
      if (continuity.observedNotReady || (sameTag && continuity.hasReady)) {
        continuity.originTsMs = sampleAt
      } else if (continuity.hasReady && !sameTag) {
        continuity.originTsMs = Number.NEGATIVE_INFINITY
      } else {
        continuity.originTsMs = Number.NEGATIVE_INFINITY
      }
    } else if (!sameTag || !sameSegment) {
      continuity.originTsMs = sameTag ? sampleAt : Number.NEGATIVE_INFINITY
    }
    continuity.ready = true
    continuity.hasReady = true
    continuity.observedNotReady = false
    continuity.tagId = tagId
    continuity.seriesId = seriesId
    continuity.segment = segment
  } else {
    const sameTag = continuity.tagId !== undefined && continuity.tagId === tagId
    continuity.ready = false
    continuity.observedNotReady = true
    if (!sameTag) {
      continuity.tagId = tagId
      continuity.seriesId = seriesId
      continuity.segment = segment
      continuity.hasReady = false
    }
  }
  const continuityOriginTsMs = continuity.originTsMs

  // 渲染时就排除上一段，避免新读数与旧折线同时出现一帧。
  function currentSamples(current: SparklineSeries | undefined) {
    return current && current.id === seriesId && current.segment === segment ? current.samples : []
  }

  useEffect(() => {
    if (mode !== 'run' || !tagId || state !== 'ready') {
      setHistory((current) => (current === undefined ? current : undefined))
      return
    }
    // SSR / Node 静态单测没有 window 或 fetch 时不发请求，保持同步 flush() 节奏。
    if (typeof window === 'undefined' || typeof fetch !== 'function') return
    let cancelled = false
    const toMs = Date.now()
    const windowStart = toMs - windowMs
    const fromMs = Math.max(windowStart, continuityOriginTsMs)
    void apiClient.getHistory({
      tagId, fromMs, toMs, maxPoints: HISTORY_MAX_POINTS,
    }).then((response) => {
      if (cancelled) return
      // 严格丢弃断线前历史点，避免把停机前折线与恢复后的新点连成虚假连续曲线。
      const points = response.points.filter((point) => point.tsMs >= continuityOriginTsMs)
      setHistory({
        tagId,
        seriesId,
        segment,
        samples: historySparklineSamples(points),
      })
    }).catch(() => {
      // 历史不可用时仅保留实时采样，不打断趋势显示，也不把失败伪装成数据。
    })
    return () => { cancelled = true }
  }, [mode, tagId, windowMinutes, windowMs, seriesId, segment, state, continuityOriginTsMs])

  useEffect(() => {
    if (mode !== 'run' || latest === undefined || seriesId === undefined) {
      setSeries(undefined)
      return
    }
    const at = typeof tsMs === 'number' && Number.isFinite(tsMs) ? tsMs : Date.now()
    // 恢复点之前到达的迟到旧样本不得重新写入当前连续段，也不得清空更新样本。
    if (at < continuityOriginTsMs) return
    setSeries((current) => ({
      id: seriesId, segment,
      samples: pushSparklineSample(currentSamples(current), { tsMs: at, value: latest }, windowMs),
    }))
  }, [mode, latest, tsMs, windowMs, seriesId, segment, continuityOriginTsMs])

  const liveSamples = mode === 'run' && reliable ? currentSamples(series) : []
  const historyMatches = history !== undefined && history.tagId === tagId &&
    history.seriesId === seriesId && history.segment === segment
  const samples = mode === 'run' && reliable
    ? mergeSparklineSamples(historyMatches ? history.samples : [], liveSamples, windowMs)
      .filter((sample) => sample.tsMs >= continuityOriginTsMs)
    : []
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
        ? <div className="hmi-sparkline__plot">
            <svg
              className="hmi-sparkline__chart" viewBox={`0 0 ${w} ${chartHeight}`}
              preserveAspectRatio="none" role="img" aria-label={`${label} 趋势`}
            >
              <line
                x1={0} y1={chartHeight - 0.5} x2={w} y2={chartHeight - 0.5}
                stroke="var(--hmi-border)" strokeWidth={1}
              />
              {geometry.points.length === 1 && (
                <line
                  data-sparkline-baseline="true" x1={0} y1={lastPoint.y} x2={w} y2={lastPoint.y}
                  stroke="var(--hmi-text-muted)" strokeWidth={1} strokeDasharray="3 3" opacity={0.65}
                />
              )}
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
            {samples.length === 1 && (
              <span className="hmi-sparkline__hint">已采 1 点 · 等待下周期</span>
            )}
          </div>
        : <div className="hmi-sparkline__placeholder" data-state={mode === 'edit' ? 'edit' : state}>
            {mode === 'edit' && (
              <svg
                className="hmi-sparkline__preview" data-preview="schematic"
                viewBox="0 0 200 48" preserveAspectRatio="none"
                aria-hidden="true" focusable="false"
              >
                <line
                  x1={0} y1={46.5} x2={200} y2={46.5}
                  stroke="var(--hmi-border)" strokeWidth={1}
                />
                <path
                  d={EDIT_PREVIEW_PATH} fill="none" stroke="var(--hmi-text-muted)"
                  strokeWidth={1.4} strokeDasharray="4 4" strokeLinecap="round" opacity={0.55}
                />
              </svg>
            )}
            <span className="hmi-sparkline__placeholder-text">{placeholder}</span>
          </div>}
    </div>
  )
}
