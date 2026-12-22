import { useEffect, useMemo, useRef, useState } from 'react'
import type { ECharts } from 'echarts/core'
import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { apiClient } from '../../services/apiClient'
import { IconHistory } from '../../app/icons'
import { booleanValue, numberValue, text } from '../_shared/props'
import './trend-panel.css'

export interface TrendSeriesConfig {
  key: string
  label: string
  unit?: string
  tone?: 'accent' | 'good' | 'warn' | 'alarm' | 'energized'
}

const WINDOW_PRESETS = [
  { minutes: 5, label: '5分' },
  { minutes: 15, label: '15分' },
  { minutes: 60, label: '1小时' },
  { minutes: 360, label: '6小时' },
] as const

const PREVIEW_CURVES = [
  { stroke: 'var(--hmi-accent)', d: 'M24 84 C50 84 54 62 80 62 S114 70 140 70 S174 38 200 38 S234 48 260 48 S286 30 304 30' },
  { stroke: 'var(--hmi-good)', d: 'M24 90 C50 90 54 82 80 82 S114 76 140 76 S174 66 200 66 S234 72 260 72 S286 58 304 58' },
]

const TONE_TOKEN: Record<string, readonly string[]> = {
  accent: ['--hmi-accent'],
  good: ['--hmi-good'],
  warn: ['--hmi-alarm-medium', '--hmi-alarm-warn'],
  alarm: ['--hmi-alarm-high'],
  energized: ['--hmi-energized'],
}

function parseSeries(raw: unknown): TrendSeriesConfig[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      key: typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `series${idx + 1}`,
      label: typeof item.label === 'string' ? item.label : `曲线 ${idx + 1}`,
      unit: typeof item.unit === 'string' ? item.unit : '',
      tone: item.tone === 'good' || item.tone === 'warn' || item.tone === 'alarm' || item.tone === 'energized'
        ? item.tone
        : 'accent',
    }))
}

function readToken(names: string | readonly string[], fallback: string): string {
  if (typeof window === 'undefined') return fallback
  const list = Array.isArray(names) ? names : [names]
  const style = getComputedStyle(document.documentElement)
  for (const name of list) {
    const val = style.getPropertyValue(name).trim()
    if (val) return val
  }
  return fallback
}

export default function TrendPanel({ props, values, tagBindings, mode }: WidgetRenderProps) {
  const title = text(props, 'title', '实时趋势监测')
  const defaultWindow = Math.max(1, numberValue(props, 'windowMinutes', 15))
  const showLegend = booleanValue(props, 'showLegend', true)
  const showToolbar = booleanValue(props, 'showToolbar', true)
  const yMin = typeof props.yMin === 'number' && Number.isFinite(props.yMin) ? props.yMin : undefined
  const yMax = typeof props.yMax === 'number' && Number.isFinite(props.yMax) ? props.yMax : undefined
  const series = useMemo(() => parseSeries(props.series), [props.series])

  const [windowMin, setWindowMin] = useState(defaultWindow)
  type Samples = Record<string, [number, number | null][]>
  const [buffer, setBuffer] = useState<{ key: string; data: Samples }>({ key: '', data: {} })
  const [themeTick, setThemeTick] = useState(0)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [chart, setChart] = useState<ECharts | null>(null)

  useEffect(() => {
    setWindowMin(defaultWindow)
  }, [defaultWindow])

  // 主题切换时触发 ECharts 按新 `--hmi-*` Token 重绘。
  useEffect(() => {
    if (mode !== 'run' || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => setThemeTick((v) => v + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hmi-theme', 'style'] })
    return () => observer.disconnect()
  }, [mode])

  // Bound tagIds for each series key
  const boundSeries = useMemo(
    () => series.map((s) => ({ ...s, tagId: tagBindings?.[s.key] || values[s.key]?.id })).filter((s) => Boolean(s.tagId)),
    [series, tagBindings, values],
  )
  const boundKeySignature = JSON.stringify([mode, windowMin, boundSeries.map(s => [s.key, s.tagId])])
  const seriesData = buffer.key === boundKeySignature ? buffer.data : undefined

  // Fetch initial history in run mode
  useEffect(() => {
    if (mode !== 'run') return
    setBuffer({ key: boundKeySignature, data: {} })
    if (boundSeries.length === 0) return
    let cancelled = false
    const toMs = Date.now()
    const fromMs = toMs - windowMin * 60_000
    Promise.all(
      boundSeries.map(async (s) => {
        try {
          const res = await apiClient.getHistory({ tagId: s.tagId!, fromMs, toMs, maxPoints: 300 })
          if (res.tagId !== s.tagId) throw new Error('曲线与变量不符')
          const pts: [number, number | null][] = res.points.map((pt) => [
            pt.tsMs,
            isQualityReliable(pt.quality) && typeof pt.value === 'number' && Number.isFinite(pt.value)
              ? pt.value
              : null,
          ])
          return [s.key, pts] as const
        } catch {
          return [s.key, [] as [number, number | null][]] as const
        }
      }),
    ).then((entries) => {
      if (cancelled) return
      // History can arrive after one or more WebSocket samples. Keep the latter on ties.
      setBuffer(prev => {
        if (prev.key !== boundKeySignature) return prev
        const data: Samples = {}
        for (const [key, points] of entries) {
          const merged = new Map([...points, ...(prev.data[key] ?? [])])
          data[key] = [...merged].sort(([a], [b]) => a - b)
        }
        return { key: prev.key, data }
      })
    })
    return () => { cancelled = true }
  }, [mode, windowMin, boundKeySignature])

  // Append live WebSocket values in run mode
  useEffect(() => {
    if (mode !== 'run' || series.length === 0) return
    const cutoff = Date.now() - windowMin * 60_000
    setBuffer((prev) => {
      if (prev.key !== boundKeySignature) return prev
      let changed = false
      const next = { ...prev.data }
      for (const s of series) {
        const runtime = values[s.key]
        if (!runtime || runtime.id !== (tagBindings?.[s.key] || runtime.id) || runtime.tsMs < cutoff) continue
        const pt: [number, number | null] = [
          runtime.tsMs || Date.now(),
          isQualityReliable(runtime.quality) && typeof runtime.value === 'number' && Number.isFinite(runtime.value)
            ? runtime.value
            : null,
        ]
        const list = next[s.key] ?? []
        const last = list[list.length - 1]
        if (last && last[0] === pt[0] && last[1] === pt[1]) continue
        if (last && last[0] > pt[0]) continue
        next[s.key] = [...list.filter(([ts]) => ts >= cutoff && ts < pt[0]), pt]
        changed = true
      }
      return changed ? { key: prev.key, data: next } : prev
    })
  }, [mode, series, values, windowMin, boundKeySignature, tagBindings])

  // Lazy-load ECharts in run mode
  useEffect(() => {
    if (mode !== 'run' || !hostRef.current) return
    let disposed = false
    let observer: ResizeObserver | undefined
    let instance: ECharts | undefined

    Promise.all([
      import('echarts/core'),
      import('echarts/charts'),
      import('echarts/components'),
      import('echarts/renderers'),
    ]).then(([echarts, { LineChart }, { GridComponent, LegendComponent, TooltipComponent }, { CanvasRenderer }]) => {
      if (disposed || !hostRef.current) return
      echarts.use([LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])
      instance = echarts.init(hostRef.current, undefined, { renderer: 'canvas' })
      // 首批数据可能早于按需加载的图表到达，初始化后也要绘制一次。
      setChart(instance)
      observer = new ResizeObserver(() => instance?.resize())
      observer.observe(hostRef.current)
    })

    return () => {
      disposed = true
      observer?.disconnect()
      instance?.dispose()
    }
  }, [mode])

  // Update chart option whenever data changes
  useEffect(() => {
    if (!chart || chart.isDisposed() || mode !== 'run') return
    const textMuted = readToken('--hmi-text-muted', 'currentColor')
    const border = readToken('--hmi-border', 'currentColor')
    const paletteFallback: readonly (readonly string[])[] = [
      ['--hmi-accent'],
      ['--hmi-good'],
      ['--hmi-alarm-medium', '--hmi-alarm-warn'],
      ['--hmi-alarm-high'],
      ['--hmi-energized'],
    ]

    const labels = series.map(s => s.unit ? `${s.label} (${s.unit})` : s.label)
    const wide = chart.getWidth() >= 650
    const axisLabel = { color: textMuted, fontSize: wide ? 13 : 10, fontFamily: readToken('--hmi-font-mono', 'monospace') }
    chart.setOption({
      animation: false,
      grid: { top: showLegend ? 28 : 12, right: 14, bottom: 24, left: 42 },
      tooltip: { trigger: 'axis', renderMode: 'richText' },
      legend: showLegend ? {
        top: 2, icon: 'circle', itemWidth: 7, itemHeight: 7, itemGap: 16,
        textStyle: { color: textMuted, fontSize: wide ? 13 : 10, fontFamily: readToken('--hmi-font-sans', 'sans-serif') },
      } : undefined,
      xAxis: {
        type: 'time',
        axisLabel: { ...axisLabel, hideOverlap: true },
        axisLine: { lineStyle: { color: border } },
        splitLine: { show: false },
      },
      yAxis: {
        type: 'value',
        scale: true,
        min: yMin,
        max: yMax,
        axisLabel,
        splitLine: { lineStyle: { color: border, type: 'dashed', opacity: 0.45 } },
      },
      series: series.map((s, idx) => ({
        name: labels.indexOf(labels[idx]) === labels.lastIndexOf(labels[idx]) ? labels[idx]
          : `${labels[idx]} · ${tagBindings?.[s.key] ?? s.key}`,
        type: 'line',
        showSymbol: true,
        symbol: (_: unknown, { dataIndex: i }: { dataIndex: number }) => {
          const data = seriesData?.[s.key]
          return data?.[i]?.[1] != null && data[i-1]?.[1] == null && data[i+1]?.[1] == null ? 'circle' : 'none'
        },
        connectNulls: false,
        lineStyle: { width: 1.8, color: readToken(TONE_TOKEN[s.tone ?? ''] ?? paletteFallback[idx % paletteFallback.length], textMuted) },
        itemStyle: { color: readToken(TONE_TOKEN[s.tone ?? ''] ?? paletteFallback[idx % paletteFallback.length], textMuted) },
        data: seriesData?.[s.key] ?? [],
      })),
    }, true)
  }, [chart, mode, series, seriesData, showLegend, themeTick, yMin, yMax])

  return (
    <div className="hmi-widget hmi-trend-panel">
      <div className="hmi-trend-panel-bar">
        <span className="hmi-trend-panel-title">{title}</span>
        {showToolbar && (
          <div className="hmi-trend-panel-windows">
            <button type="button" className="hmi-trend-panel-win-btn" title="历史趋势与多变量分析"
              aria-label={`分析趋势 · ${title}`} disabled={mode !== 'run'}
              onClick={() => window.dispatchEvent(new CustomEvent('hmi:analyze-trend', {
                detail: { ids: boundSeries.map(item => item.tagId), minutes: windowMin },
              }))}>
              <IconHistory size={12} />分析
            </button>
            {WINDOW_PRESETS.map((preset) => (
              <button
                key={preset.minutes}
                type="button"
                className="hmi-trend-panel-win-btn"
                data-active={windowMin === preset.minutes}
                onClick={mode === 'run' ? () => setWindowMin(preset.minutes) : undefined}
              >
                {preset.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="hmi-trend-panel-canvas">
        {mode === 'edit' ? (
          <div className="hmi-trend-panel-skeleton">
            <svg viewBox="0 0 320 120" width="100%" height="100%" aria-label="趋势图编辑态骨架">
              <line x1="24" y1="20" x2="304" y2="20" stroke="var(--hmi-border)" strokeDasharray="3 3" />
              <line x1="24" y1="60" x2="304" y2="60" stroke="var(--hmi-border)" strokeDasharray="3 3" />
              <line x1="24" y1="100" x2="304" y2="100" stroke="var(--hmi-border)" />
              {PREVIEW_CURVES.map(({ stroke, d }) => (
                <g key={stroke}>
                  <path d={`${d} V100 H24 Z`} fill={stroke} fillOpacity="0.07" />
                  <path d={d} fill="none" stroke={stroke} strokeWidth="1.8" strokeLinecap="round" />
                </g>
              ))}
            </svg>
          </div>
        ) : (
          <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
        )}
      </div>
    </div>
  )
}
