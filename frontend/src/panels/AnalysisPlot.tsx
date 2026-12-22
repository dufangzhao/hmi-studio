import { useEffect, useMemo, useRef } from 'react'
import { LineChart } from 'echarts/charts'
import { GridComponent } from 'echarts/components'
import * as echarts from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import type { HistoryResponse } from '../contracts'
import { groupByUnit, localTime, type Range } from './trendAnalysisModel'
import { validSample } from './trendSamples'

echarts.use([LineChart, GridComponent, CanvasRenderer])

const palette = ['accent', 'good', 'alarm-warn', 'energized', 'deenergized', 'accent', 'good', 'alarm-warn']
export function lineColor(index: number) {
  return 'var(--hmi-' + palette[index] + ')'
}

type PlotProps = Range & {
  rows: HistoryResponse[]
  cursor: number
  reference: number | null
  onCursor: (ts: number) => void
  onZoom: (range: Range) => void
}

const left = 78
const right = 38

function Lane({ rows, indices, unit, fromMs, toMs, height }: Omit<PlotProps, 'cursor' | 'reference' | 'onCursor' | 'onZoom'> &
  { indices: number[]; unit: string; height: number }) {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const plot = echarts.init(el, undefined, { renderer: 'canvas' })
    const render = () => {
      const style = getComputedStyle(el)
      const token = (key: string) => style.getPropertyValue('--hmi-' + key).trim()
      const muted = token('text-muted')
      const border = token('border')
      const axisLabel = { color: muted, fontSize: 11, fontFamily: token('font-mono'), hideOverlap: true }
      const span = toMs - fromMs
      plot.setOption({
        animation: false,
        grid: { top: 19, left, right, bottom: 31 },
        xAxis: {
          type: 'time', min: fromMs, max: toMs, splitNumber: 6,
          axisTick: { show: false }, axisLine: { lineStyle: { color: border } },
          splitLine: { show: false },
          axisLabel: { ...axisLabel, formatter: (ts: number) => {
            const local = localTime(ts, true)
            if (span >= 86400000) return local.slice(5, 16).replace('T', ' ')
            return local.slice(11, span <= 6000 ? 23 : 19)
          } },
        },
        yAxis: {
          type: 'value', scale: true, splitNumber: 4,
          axisLabel: { ...axisLabel,
            formatter: (n: number) => String(n).length > 10 ? n.toExponential(2) : String(n) },
          splitLine: { lineStyle: { color: border, type: 'dashed', opacity: 0.45 } },
        },
        series: indices.map(index => {
          const data = rows[index].points.map(p => [p.tsMs, validSample(p)])
          return {
            type: 'line', data, connectNulls: false, silent: true, name: rows[index].tagId,
            itemStyle: { color: token(palette[index]) },
            lineStyle: { width: 1.8, type: index < 5 ? 'solid' : 'dashed' },
            showSymbol: true, symbolSize: data.length <= 60 ? 5 : 6,
            symbol: (_: unknown, { dataIndex: i }: { dataIndex: number }) =>
              data[i]?.[1] != null && (data.length <= 60 || (data[i-1]?.[1] == null && data[i+1]?.[1] == null)) ? 'circle' : 'none',
          }
        }),
      }, true)
    }
    render()
    const observer = new ResizeObserver(() => plot.resize())
    observer.observe(el)
    const theme = new MutationObserver(render)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hmi-theme', 'style'] })
    return () => { theme.disconnect(); observer.disconnect(); plot.dispose() }
  }, [rows, indices, fromMs, toMs])
  return <div className="ta-lane">
    <div className="ta-lane-caption">
      <strong>{unit || '无单位'}</strong>
      {indices.map(i => <span key={i} title={rows[i].tagId}>
        <i className="ta-line" style={{ color: lineColor(i) }} data-dashed={i >= 5} />
        {rows[i].name === rows[i].tagId ? rows[i].name : rows[i].name + ' · ' + rows[i].tagId}
      </span>)}
    </div>
    <div ref={host} style={{ height }} />
  </div>
}

export function AnalysisPlot({ rows, fromMs, toMs, cursor, reference, onCursor, onZoom }: PlotProps) {
  const lanes = useMemo(() => groupByUnit(rows), [rows])
  const drag = useRef<{ x: number; ts: number } | null>(null)
  const selection = useRef<HTMLDivElement>(null)
  const height = lanes.length === 1 ? 280 : lanes.length === 2 ? 154 : 145
  return <div className="ta-plot">
    {lanes.map(([unit, indices]) => <Lane key={unit} {...{ rows, indices, unit, fromMs, toMs, height }} />)}
    <div className="ta-interaction" style={{ left, right }} title="单击定位，拖动放大时段"
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return
        const rect = e.currentTarget.getBoundingClientRect()
        const x = e.clientX - rect.left
        drag.current = { x, ts: Math.round(fromMs + x / rect.width * (toMs - fromMs)) }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        if (!drag.current || !selection.current || !e.isPrimary) return
        const rect = e.currentTarget.getBoundingClientRect()
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
        selection.current.style.left = Math.min(x, drag.current.x) + 'px'
        selection.current.style.width = Math.abs(x - drag.current.x) + 'px'
      }}
      onPointerCancel={() => { drag.current = null; if (selection.current) selection.current.style.width = '0' }}
      onPointerUp={e => {
        if (!drag.current || !e.isPrimary) return
        const start = drag.current
        drag.current = null
        if (selection.current) selection.current.style.width = '0'
        const rect = e.currentTarget.getBoundingClientRect()
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left))
        const end = Math.round(fromMs + x / rect.width * (toMs - fromMs))
        if (Math.abs(start.x - x) < 6 || start.ts === end) onCursor(end)
        else onZoom({ fromMs: Math.min(start.ts, end), toMs: Math.max(start.ts, end) })
      }}>
      <div ref={selection} className="ta-brush" />
      {reference !== null && reference >= fromMs && reference <= toMs &&
        <div className="ta-cross ta-fixed" style={{ left: ((reference - fromMs) * 100 / (toMs - fromMs)) + '%' }}/>}
      <div className="ta-cross" style={{ left: ((cursor - fromMs) * 100 / (toMs - fromMs)) + '%' }}/>
    </div>
  </div>
}
