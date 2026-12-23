import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LineChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components'
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { ECharts } from 'echarts/core'
import type { ReactNode } from 'react'
import type { AlarmEvent, HistoryPoint, TagAlarm } from '../contracts'
import { evaluateChannelGate, type ChannelGateSpec } from '../core/channelGate'
import { themes, type HmiThemeToken } from '../core/themes'
import { apiClient, HmiApiError } from '../services/apiClient'
import { useTagValues } from '../services/realtimeStore'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { IconClose, IconDownload, IconRefresh, IconLayers } from '../app/icons'
import { TREND_WINDOWS, trendWindow, qualityLabel } from './format'
import { traceLimit, traceRange, traceSteps, traceWindows, type TraceWindow } from './alarmTraceModel'
import type { TrendWindowId } from './format'
import './panels.css'
import { quoteText } from './trendSamples'

/**
 * 按需引入，只为趋势图付体积：
 * `echarts/core` + LineChart + Grid/Tooltip/DataZoom/MarkLine + CanvasRenderer。
 * 不含地图、3D、GL、SVG 渲染器，也不加载任何 CDN。
 */
echarts.use([LineChart, GridComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, CanvasRenderer])

/** 与后端 `IHistorianStore.MaxPoints` 对齐：`4..10000`。 */
const MAX_POINTS = 800
const LIMIT_KEYS = ['hh', 'h', 'l', 'll'] as const

export interface TrendTarget {
  tagId: string
  /** 画布节点 ID：仅用于调试与宿主通信，不参与查询。 */
  nodeId?: string
  /** 控件标签，作为弹窗标题的友好名。 */
  label?: string
  /** 共享通道门控绑定（如 2DB 直流测量切换）：失效/冲突/未知时立即遮蔽实时读数并暂停刷新。 */
  gate?: ChannelGateSpec
}

export interface TrendDialogProps {
  target: TrendTarget | null
  onClose: () => void
  onNotify?: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
  neutralBrand?: boolean
  event?: AlarmEvent
  onRefreshEvent?: () => void
  selectedRange?: TraceWindow
  onSelectRange?: (range: TraceWindow) => void
  summary?: ReactNode
}

export interface Series {
  points: HistoryPoint[]
  name: string
  unit: string | null
  alarm: TagAlarm | null
  trace?: { event: AlarmEvent; fromMs: number; toMs: number }
}

/** CSV 导出只需要这三项，测试与调用方都可构造纯数据对象。 */
export type CsvSeries = Pick<Series, 'name' | 'unit' | 'points'>

export function TrendDialog({ target, onClose, onNotify, neutralBrand = false, event, onRefreshEvent, summary,
  selectedRange: traceWindow = '30s', onSelectRange }: TrendDialogProps) {
  const tagId = target?.tagId
  const gate = target?.gate
  const open = Boolean(tagId)
  const [windowId, setWindowId] = useState<TrendWindowId>('1h')
  const [result, setResult] = useState<(Series & { range: { fromMs: number; toMs: number } }) | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const host = useRef<HTMLDivElement>(null)
  const chart = useRef<ECharts | undefined>(undefined)

  const bindings = useMemo((): Readonly<Record<string, string>> => {
    if (!tagId) return {}
    const next: Record<string, string> = { value: tagId }
    if (gate?.activeGateTag) next.activeGate = gate.activeGateTag
    if (gate?.conflictTag) next.conflict = gate.conflictTag
    if (gate?.exclusivePeerTag) next.exclusivePeer = gate.exclusivePeerTag
    return next
  }, [tagId, gate?.activeGateTag, gate?.conflictTag, gate?.exclusivePeerTag])
  const tagValues = useTagValues(bindings)
  const current = tagValues.value
  const gateEval = useMemo(() => evaluateChannelGate({
    gateBound: Boolean(gate?.activeGateTag),
    conflictBound: Boolean(gate?.conflictTag),
    peerBound: Boolean(gate?.exclusivePeerTag),
    activeGateValue: tagValues.activeGate,
    conflictValue: tagValues.conflict,
    peerValue: tagValues.exclusivePeer,
    activeGateTag: gate?.activeGateTag,
    conflictTag: gate?.conflictTag,
    exclusivePeerTag: gate?.exclusivePeerTag,
    inactiveText: gate?.inactiveText,
    conflictText: gate?.conflictText,
  }), [
    gate?.activeGateTag, gate?.conflictTag, gate?.exclusivePeerTag, gate?.inactiveText, gate?.conflictText,
    tagValues.activeGate, tagValues.conflict, tagValues.exclusivePeer,
  ])
  const gateMasked = gateEval.masked
  const gateReasonText = gateEval.badge?.text ?? '通道状态异常'
  // Freeze the endpoints before starting the read. Switching to comparison while
  // the single-tag request is pending must use the exact same interval.
  const range = useMemo(() => {
    const now = Date.now()
    return event ? traceRange(event, traceWindow, now)
      : { fromMs: now - trendWindow(windowId).spanMs, toMs: now }
  }, [tagId, windowId, traceWindow, nonce, event?.id, event?.raisedAtMs, event?.ackedAtMs, event?.returnedAtMs])
  const series = !gateMasked && result?.range === range ? result : null

  const refresh = useCallback(() => {
    if (gateMasked) return
    if (onRefreshEvent) onRefreshEvent()
    else setNonce((value) => value + 1)
  }, [gateMasked, onRefreshEvent])

  useEffect(() => {
    if (!tagId || gateMasked) {
      if (gateMasked) {
        setResult(null)
        setLoading(false)
        setError(null)
      }
      return
    }
    let cancelled = false
    const { fromMs, toMs } = range
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const response = await apiClient.getHistory({
          tagId, fromMs, toMs, maxPoints: MAX_POINTS,
        })
        if (cancelled) return
        if (response.tagId !== tagId) throw new Error('历史记录与所选变量不符。')
        setResult({
          range,
          points: response.points,
          name: response.name || tagId,
          unit: response.unit,
          alarm: event ? traceLimit(event) : response.alarm,
          trace: event ? { event, fromMs, toMs } : undefined,
        })
      } catch (cause) {
        if (cancelled) return
        setResult(null)
        setError(describeHistoryError(cause, neutralBrand))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [tagId, gateMasked, range, event, neutralBrand])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  // ECharts 实例随弹窗生命周期创建/销毁，主题切换时用 `--hmi-*` Token 重绘。
  useEffect(() => {
    if (!tagId) return
    const element = host.current
    if (!element) return
    const instance = echarts.init(element, undefined, { renderer: 'canvas' })
    chart.current = instance
    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(element)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = undefined
    }
  }, [tagId])

  const option = useMemo(() => (series ? buildOption(series) : null), [series])

  useEffect(() => {
    const instance = chart.current
    if (!instance) return
    if (!option) {
      instance.clear()
      return
    }
    instance.setOption(option, { notMerge: true })
  }, [option, tagId])

  // 主题切换只改 `documentElement` 的 CSS 变量：重新读 Token 再 setOption 一次。
  useEffect(() => {
    if (!series) return
    const observer = new MutationObserver(() => {
      const instance = chart.current
      if (instance) instance.setOption(buildOption(series), { notMerge: true })
    })
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hmi-theme', 'style'] })
    return () => observer.disconnect()
  }, [series])

  if (!target) return null

  const title = series?.name ?? target.label ?? target.tagId
  const currentDisplay = gateMasked ? '—' : formatTagValue(current, { unit: series?.unit ?? undefined })
  const hasData = !gateMasked && (series?.points.length ?? 0) > 0

  return (
    <div
      className="hmi-modal-backdrop" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        className="hmi-dialog hmi-trend"
        data-trace={event ? 'true' : undefined}
        data-gate={gateEval.state !== 'none' ? gateEval.state : undefined}
        role="dialog" aria-modal="true" aria-labelledby="hmi-trend-title"
      >
        <header className="hmi-dialog__head hmi-trend__head">
          <div className="hmi-trend__ident">
            <span className="hmi-dialog__title" id="hmi-trend-title">{event && '报警追溯 · '}{title}</span>
            <span className="hmi-trend__tagid tabular-nums" title={target.tagId}>{target.tagId}</span>
          </div>
          <span className="hmi-trend__live tabular-nums" data-quality={gateMasked ? 'masked' : (current?.quality ?? 'bad')}>
            <span className="hmi-trend__live-value">
              {event && !gateMasked ? `当前 ${currentDisplay}` : currentDisplay}
            </span>
            <span className="hmi-badge hmi-badge--micro" data-quality={gateMasked ? 'masked' : (current?.quality ?? 'bad')}>
              {gateMasked ? gateReasonText : (currentDisplay === '----' ? '读数未知' : qualityLabel(current?.quality))}
            </span>
          </span>
          <button type="button" className="hmi-icon-btn" aria-label="刷新趋势数据" disabled={gateMasked} onClick={refresh}>
            <IconRefresh size={14} />
          </button>
          <button type="button" className="hmi-icon-btn" aria-label="关闭趋势弹窗" onClick={onClose}>
            <IconClose size={14} />
          </button>
        </header>

        {summary}
        <div className="hmi-trend__toolbar">
          <div className="hmi-chip-row" role="group" aria-label="时间窗">
            {event ? traceWindows.map(([id, label]) => (
              <button key={id} type="button" className="hmi-chip" data-active={traceWindow === id}
                aria-pressed={traceWindow === id} disabled={gateMasked} onClick={() => onSelectRange?.(id)}>{label}</button>
            )) : TREND_WINDOWS.map((window) => (
              <button
                key={window.id} type="button" className="hmi-chip"
                data-active={windowId === window.id}
                disabled={gateMasked}
                onClick={() => setWindowId(window.id)}
              >
                {window.label}
              </button>
            ))}
          </div>
          {!event && !gate && <button type="button" aria-label="多变量分析" className="hmi-btn hmi-btn--tiny" onClick={() => {
            onClose()
            window.dispatchEvent(new CustomEvent('hmi:analyze-trend', {
              detail: { ids: [target.tagId], minutes: trendWindow(windowId).spanMs / 60000, range },
            }))
          }}><IconLayers size={13} />多变量分析</button>}
          <span className="hmi-trend__spacer" />
          <span className="hmi-muted tabular-nums hmi-trend__count">
            {gateMasked ? gateReasonText : loading ? '加载中…' : hasData ? `${series?.points.length ?? 0} 点` : '无数据'}
          </span>
          <button
            type="button" className="hmi-btn hmi-btn--tiny"
            disabled={!hasData || gateMasked} onClick={() => exportCsv(target.tagId, series, onNotify)}
          >
            <IconDownload size={12} />
            导出 CSV
          </button>
        </div>

        <div className="hmi-trend__body">
          {gateMasked ? (
            <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="alert">
              当前共享通道处于「{gateReasonText}」状态，已停止显示实时读数并暂停趋势刷新。
            </p>
          ) : null}
          {!gateMasked && error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}
          {!gateMasked && !error && !loading && !hasData
            ? (
              <div className="hmi-trend__empty">
                <strong>该时间窗内没有历史数据</strong>
                <span className="hmi-muted">
                  请在点表管理中确认该变量已开启历史记录，然后等待有效读数。
                </span>
              </div>
            )
            : null}
          <div
            ref={host} className="hmi-trend__chart" data-empty={!hasData}
            role="img" aria-label={`${title} 历史趋势`}
          />
        </div>

        <footer className="hmi-dialog__foot">
          <span className="hmi-muted">{event ? '竖线标出事件时刻 · 滚轮缩放 · 拖动滑块平移' : '滚轮缩放 · 拖动下方滑块平移 · 虚线为报警限值'}</span>
          <button type="button" className="hmi-btn" onClick={onClose}>关闭</button>
        </footer>
      </div>
    </div>
  )
}

function activeThemeFallback(name: HmiThemeToken): string {
  const id = typeof document !== 'undefined' && document.documentElement?.dataset?.hmiTheme === 'control-dark'
    ? 'control-dark'
    : 'engineering-light'
  return themes[id][name]
}

function cssToken(name: HmiThemeToken): string {
  const fallback = activeThemeFallback(name)
  if (typeof getComputedStyle !== 'function') return fallback
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

const SAFE_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const SAFE_FUNC_COLOR = /^(?:rgba?|hsla?)\(\s*[-+]?(?:\d+\.?\d*|\.\d+)%?(?:\s*,\s*[-+]?(?:\d+\.?\d*|\.\d+)%?){2,3}\s*\)$/i
const NON_FINITE_COLOR_TOKEN = /\b(?:nan|infinity)\b/i

function isSafeCanvasColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || NON_FINITE_COLOR_TOKEN.test(trimmed)) return false
  if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function') {
    return CSS.supports('color', trimmed)
  }
  return SAFE_HEX_COLOR.test(trimmed) || SAFE_FUNC_COLOR.test(trimmed)
}

function resolveGradientStops(
  colorValue: string,
  colorApi: Partial<typeof echarts.color>,
): readonly [string, string] | null {
  const modifyAlpha = colorApi.modifyAlpha
  if (typeof modifyAlpha !== 'function' || !isSafeCanvasColor(colorValue)) return null
  if (typeof colorApi.parse === 'function') {
    try {
      const parsed = colorApi.parse(colorValue)
      if (!Array.isArray(parsed) || parsed.length < 3 || !parsed.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        return null
      }
    } catch {
      return null
    }
  }
  try {
    const top = modifyAlpha(colorValue, 0.16)
    const bottom = modifyAlpha(colorValue, 0)
    if (isSafeCanvasColor(top) && isSafeCanvasColor(bottom)) {
      return [top, bottom]
    }
  } catch {
    return null
  }
  return null
}

export function trendArea(
  accent: string,
  fallbackAccent = activeThemeFallback('--hmi-accent'),
  engine: { graphic?: Partial<typeof echarts.graphic>; color?: Partial<typeof echarts.color> } = echarts,
) {
  const safeFallback = isSafeCanvasColor(fallbackAccent) ? fallbackAccent.trim() : themes['engineering-light']['--hmi-accent']
  const safeAccent = isSafeCanvasColor(accent) ? accent.trim() : safeFallback
  // Vitest 部分 mock 命名空间代理在直接访问未导出字段时会抛错，须先用 `in` 检查。
  const LinearGradient = 'graphic' in engine ? engine.graphic?.LinearGradient : undefined
  const colorApi = 'color' in engine ? engine.color : undefined
  if (typeof LinearGradient !== 'function' || !colorApi || typeof colorApi.modifyAlpha !== 'function') {
    return { color: safeAccent, opacity: 0.08 }
  }
  const stops = resolveGradientStops(safeAccent, colorApi) ?? resolveGradientStops(safeFallback, colorApi)
  if (!stops) {
    return { color: safeFallback, opacity: 0.08 }
  }
  return {
    color: new LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: stops[0] },
      { offset: 1, color: stops[1] },
    ]),
    opacity: 1,
  }
}

function buildOption(series: Series): echarts.EChartsCoreOption {
  const text = cssToken('--hmi-text-primary')
  const muted = cssToken('--hmi-text-muted')
  const border = cssToken('--hmi-border')
  const surface = cssToken('--hmi-surface-elevated')
  const rawAccent = cssToken('--hmi-accent')
  const accent = isSafeCanvasColor(rawAccent) ? rawAccent.trim() : activeThemeFallback('--hmi-accent')
  const alarmHigh = cssToken('--hmi-alarm-high')
  const alarmWarn = cssToken('--hmi-alarm-warn')
  // Canvas 轴标签不继承 CSS 数字排版，使用主题等宽字体。
  const axisLabel = { color: muted, fontSize: 11, fontFamily: cssToken('--hmi-font-mono') }
  const pointerLine = { color: muted, type: 'dashed', width: 1, opacity: 0.65 }
  const bounds = computeTrendYBounds(series.points, series.alarm)
  const data = series.points.map((point) => [point.tsMs, trendValue(point)] as const)
  const trace = series.trace
  const limits = alarmMarkLines(series.alarm, alarmHigh, alarmWarn)
  const markers = trace ? traceSteps(trace.event).filter(s => s.at != null && s.at >= trace.fromMs && s.at <= trace.toMs)
    .map(step => ({
      name: step.label, xAxis: step.at,
      lineStyle: { color: step.kind === 'raised' ? alarmHigh : step.kind === 'ack' ? accent : cssToken('--hmi-good'),
        type: step.kind === 'raised' ? 'solid' : 'dashed', width: 1.5 },
      label: { show: step.kind === 'raised', formatter: step.label, position: 'insideEndTop', color: alarmHigh },
    })) : []

  return {
    animation: false,
    backgroundColor: 'transparent',
    grid: { left: 56, right: 18, top: 18, bottom: 56 },
    tooltip: {
      trigger: 'axis',
      backgroundColor: surface,
      borderColor: border,
      className: 'hmi-trend-tooltip',
      padding: [8, 12],
      extraCssText: 'border-radius: 8px; box-shadow: var(--hmi-shadow-md); font-variant-numeric: tabular-nums;',
      textStyle: { color: text, fontSize: 12, fontFamily: cssToken('--hmi-font-sans') },
      axisPointer: { type: 'cross', lineStyle: pointerLine, crossStyle: pointerLine, label: { show: false } },
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [params]
        const first = list[0] as { dataIndex?: number } | undefined
        if (!first || first.dataIndex === undefined) return ''
        const point = series.points[first.dataIndex]
        if (!point) return ''
        const stamp = new Date(point.tsMs).toLocaleString('en-GB', { hour12: false })
        return formatTrendTooltip(stamp, series, point, muted)
      },
    },
    xAxis: {
      type: 'time',
      ...(trace ? { min: trace.fromMs, max: trace.toMs } : {}),
      axisLine: { lineStyle: { color: border } },
      axisLabel: { ...axisLabel, hideOverlap: true },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      ...bounds,
      name: series.unit ?? '',
      nameTextStyle: { color: muted, fontSize: 10 },
      axisLine: { show: false },
      axisLabel,
      splitLine: { lineStyle: { color: border, type: 'dashed', opacity: 0.45 } },
    },
    dataZoom: [
      { type: 'inside', throttle: 60 },
      { type: 'slider', height: 20, bottom: 14, borderColor: border, textStyle: { color: muted, fontSize: 9 } },
    ],
    series: [
      {
        name: series.name,
        type: 'line',
        step: trace?.event.ruleType === 'di_state' ? 'end' : false,
        // A lone valid sample between gaps has no line segment to draw.
        showSymbol: true,
        symbolSize: 6,
        symbol: (_value: unknown, { dataIndex: i }: { dataIndex: number }) =>
          data[i]?.[1] != null && data[i - 1]?.[1] == null && data[i + 1]?.[1] == null ? 'circle' : 'none',
        connectNulls: false,
        lineStyle: { width: 1.8, color: accent },
        itemStyle: { color: accent },
        areaStyle: trendArea(accent),
        markLine: trace ? { silent: true, symbol: 'none', data: [...(limits?.data ?? []), ...markers] } : limits,
        data,
      },
    ],
  } as echarts.EChartsCoreOption
}

function alarmMarkLines(
  alarm: TagAlarm | null,
  alarmHigh: string,
  alarmWarn: string,
) {
  if (!alarm) return undefined
  const lines: { name: string; yAxis: number; color: string }[] = []
  for (const key of LIMIT_KEYS) {
    const limit = alarm[key]
    if (typeof limit !== 'number' || !Number.isFinite(limit)) continue
    lines.push({ name: key.toUpperCase(), yAxis: limit, color: key.length === 2 ? alarmHigh : alarmWarn })
  }
  if (lines.length === 0) return undefined
  return {
    silent: true,
    symbol: 'none',
    data: lines.map((line) => ({
      name: line.name,
      yAxis: line.yAxis,
      lineStyle: { color: line.color, type: 'dashed', width: 1 },
      label: { formatter: `${line.name} ${line.yAxis}`, color: line.color, fontSize: 9, position: 'insideEndTop' },
    })),
  }
}

export function computeTrendYBounds(
  points: readonly HistoryPoint[],
  alarm: TagAlarm | null,
): { min: number; max: number } | undefined {
  const limits = LIMIT_KEYS.map((key) => alarm?.[key])
    .filter((limit): limit is number => typeof limit === 'number' && Number.isFinite(limit))
  if (limits.length === 0) return undefined
  let min = Math.min(...limits)
  let max = Math.max(...limits)
  for (const point of points) {
    const value = trendValue(point)
    if (value === null) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const padding = min === max ? Math.max(Math.abs(min) * 0.08, 1) : max * 0.08 - min * 0.08
  return { min: Math.max(-Number.MAX_VALUE, min - padding), max: Math.min(Number.MAX_VALUE, max + padding) }
}

function trendValue({ value, quality }: HistoryPoint): number | null {
  if (!isQualityReliable(quality)) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'boolean') return value ? 1 : 0
  return null
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function formatTrendTooltip(
  stamp: string,
  series: Pick<Series, 'name' | 'unit'>,
  point: Pick<HistoryPoint, 'value' | 'quality'>,
  muted: string,
): string {
  const { value, quality } = point
  const valid = isQualityReliable(quality) && value !== null && (typeof value !== 'number' || Number.isFinite(value))
  const display = valid ? escapeHtml(series.unit ? `${value} ${series.unit}` : String(value)) : '未知'
  return `${escapeHtml(stamp)}<br/>${escapeHtml(series.name)}: <b>${display}</b>` +
    `<br/><span style="color:${escapeHtml(muted)}">质量 ${escapeHtml(point.quality)}</span>`
}

/** 纯前端 Blob 下载，零后端往返、零外链。 */
export function buildCsv(tagId: string, series: CsvSeries | null): string {
  const header = ['tsMs', 'timeIso', 'tagId', 'name', 'value', 'unit', 'quality'].join(',')
  if (!series) return `${header}\n`
  const rows = series.points.map((point) => [
    String(point.tsMs),
    new Date(point.tsMs).toISOString(),
    quoteText(tagId),
    quoteText(series.name),
    csvValue(point.value),
    quoteText(series.unit ?? ''),
    quoteText(point.quality),
  ].join(','))
  return `${header}\n${rows.join('\n')}\n`
}

function csvValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return quoteText(String(value))
}

export function downloadCsv(tagId: string, series: CsvSeries | null): void {
  const blob = new Blob(['\ufeff', buildCsv(tagId, series)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `trend-${tagId.replaceAll(/[^\w.-]+/g, '_')}-${Date.now()}.csv`
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // 给浏览器一点时间开始下载再回收 URL。
  setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function exportCsv(
  tagId: string,
  series: Series | null,
  onNotify?: TrendDialogProps['onNotify'],
): void {
  try {
    downloadCsv(tagId, series)
    onNotify?.(`已导出 ${series?.points.length ?? 0} 条趋势数据`, 'success')
  } catch (cause) {
    onNotify?.(`导出失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
  }
}

function describeHistoryError(cause: unknown, neutralBrand = false): string {
  const clean = (text: string) => (neutralBrand
    ? text.replace(/HMI\s*API\s*请求失败/g, '服务请求失败').replace(/HMI\s*服务/g, '监控服务').replace(/\bHMI\b/g, '系统')
    : text)
  if (cause instanceof HmiApiError) {
    if (cause.status === 400) return '历史查询参数不合法（400）：检查时间窗与 maxPoints 范围 4–10000。'
    if (cause.status === 404) return '变量不存在或已被删除（404）。'
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    return `读取历史数据失败（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) return `读取历史数据失败：${clean(cause.message)}`
  return '读取历史数据失败。'
}
