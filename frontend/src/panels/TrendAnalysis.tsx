import { useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryResponse, TagDefinition } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { isTagsMapUnitsVerified, useTagsMapUnitsVerified } from '../core/tagCatalogFreshness'
import { sameEtag } from '../app/screenSync'
import { IconClose, IconDownload, IconFit, IconHistory, IconRefresh, IconSearch } from '../app/icons'
import { qualityLabel } from './format'
import { AnalysisPlot, lineColor } from './AnalysisPlot'
import { adjacentTime, isAnalyzable, localTime, localInstants, presetRange, readRange, utcOffset, sampleTimes, validateAnalysis,
  type AnalysisRequest, type Range } from './trendAnalysisModel'
import { analysisCsv, sampleAt, summarizeSamples, validSample } from './trendSamples'
import './trendAnalysis.css'

interface Props {
  tags: ReadonlyMap<string, TagDefinition>
  tagsEtag: string | null
  initial: { ids: string[]; minutes: number; range?: Range }
  observedEtag: string | null
  onRefreshTags: () => Promise<void>
  onClose: () => void
}

const periods = [[1, '1 分钟'], [5, '5 分钟'], [60, '1 小时'], [360, '6 小时'], [1440, '24 小时'], [10080, '7 天']] as const
function reading(value: number | null, detail?: string) {
  if (value === null || !Number.isFinite(value)) return '—'
  const display = Number(value.toPrecision(8))
  return <span title={detail ? detail + ' · ' + value : String(value)}>
    {Number.isSafeInteger(value) || !Number.isFinite(display) ? value : display}
  </span>
}
const stamp = (ms: number) => {
  const text = localTime(ms, true)
  return text.replace('T', ' ') + (localInstants(text).length > 1 ? ' ' + utcOffset(ms) : '')
}
const empty: HistoryResponse[] = []

function period(minutes: number, range = presetRange(minutes)) {
  return { start: localTime(range.fromMs), end: localTime(range.toMs), minutes,
    fromMs: range.fromMs as number | null, toMs: range.toMs as number | null }
}

function OffsetChoice({ text, ms, label, onChange }: {
  text: string; ms: number | null; label: string; onChange: (time: number) => void
}) {
  const choices = localInstants(text)
  if (choices.length < 2 || ms === null) return null
  return <select className="hmi-input" aria-label={label} value={utcOffset(ms)}
    onChange={e => onChange(choices[e.target.selectedIndex])}>
    {choices.map(time => <option key={time}>{utcOffset(time)}</option>)}
  </select>
}

type ReadResult = { request: AnalysisRequest; rows?: HistoryResponse[]; error?: string }

export function useAnalysis(request: AnalysisRequest | null) {
  const [result, setResult] = useState<ReadResult | null>(null)
  useEffect(() => {
    if (!request) return
    const abort = new AbortController()
    void apiClient.getTrendAnalysis(request.ids, request.fromMs, request.toMs, abort.signal)
      .then(data => {
        if (!abort.signal.aborted) setResult({ request, rows: validateAnalysis(request, data) })
      }).catch(error => {
        if (abort.signal.aborted) return
        const detail = error instanceof HmiApiError ? error.serverMessage : error instanceof Error ? error.message : null
        setResult({ request, error: detail || '历史记录读取失败，请刷新。' })
      })
    return () => abort.abort()
  }, [request])
  return request && result?.request === request ? result : null
}

function download(rows: HistoryResponse[]) {
  const blob = new Blob([analysisCsv(rows)], { type: 'text/csv;charset=utf-8' })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = '历史采样-' + Date.now() + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Readings({ rows, cursor, reference }: { rows: HistoryResponse[]; cursor: number; reference: number | null }) {
  const stats = useMemo(() => rows.map(row => summarizeSamples(row.points)), [rows])
  return <div className="ta-table"><table aria-label="选定时段的样本统计">
    <thead><tr><th>测点</th><th>游标读数</th>
      {reference !== null && <><th>基准</th><th title="游标读数减去基准读数">变化量</th></>}
      <th>实际采样时间</th><th>质量</th>
      <th>最小值</th><th>最大值</th><th title="按有效样本个数计算，不按时间加权">样本均值</th><th>有效 / 总数</th></tr></thead>
    <tbody>{rows.map((row, index) => {
      const point = sampleAt(row.points, cursor)
      const value = point ? validSample(point) : null
      const base = reference === null ? undefined : sampleAt(row.points, reference)
      const origin = base ? validSample(base) : null
      const baseInfo = base ? stamp(base.tsMs) + ' · ' + qualityLabel(base.quality) : '此前无采样'
      const stat = stats[index]
      const quality = point && value === null && (point.quality === 'good' || point.quality === 'simulated')
        ? '无效值' : qualityLabel(point?.quality)
      return <tr key={row.tagId}>
        <td><div><i className="ta-line" style={{ color: lineColor(index) }} data-dashed={index >= 5}/>
          <strong title={row.name}>{row.name}</strong>{row.unit && <span>{row.unit}</span>}</div>
          <small title={row.tagId}>{row.tagId}</small></td>
        <td><strong>{reading(value)}</strong></td>
        {reference !== null && <>
          <td title={baseInfo}>{reading(origin, baseInfo)}</td>
          <td>{value !== null && origin !== null ? reading(value - origin) : '—'}</td>
        </>}
        <td>{point ? stamp(point.tsMs) : row.points.length ? '此前无采样' : '暂无记录'}</td>
        <td data-invalid={!!point && value === null}>{quality}</td>
        <td>{reading(stat.min)}</td><td>{reading(stat.max)}</td><td>{reading(stat.mean)}</td>
        <td data-invalid={!!stat.invalid}>{stat.valid} / {row.points.length}</td>
      </tr>
    })}</tbody>
  </table></div>
}

function Cursor({ cursor, times, range, onChange }: {
  cursor: number; times: number[]; range: Range; onChange: (ms: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => { setDraft(null) }, [cursor])
  const parsed = draft === null ? cursor : localInstants(draft)[0] ?? null
  const valid = parsed !== null && parsed >= range.fromMs && parsed <= range.toMs
  return <div className="ta-cursor">
    <label htmlFor="ta-time">游标</label>
    <button className="hmi-icon-btn" type="button" aria-label="上一采样" title="上一采样"
      disabled={cursor <= times[0]} onClick={() => onChange(adjacentTime(times, cursor, -1))}>‹</button>
    <input className="hmi-input" type="datetime-local" step="0.001" id="ta-time" aria-label="游标时间"
      aria-invalid={!valid} value={draft ?? localTime(cursor, true)}
      onChange={e => {
        const choices = localInstants(e.target.value).filter(time => time >= range.fromMs && time <= range.toMs)
        const time = choices.find(t => utcOffset(t) === utcOffset(cursor)) ?? choices[0]
        if (time !== undefined) { setDraft(null); onChange(time) }
        else setDraft(e.target.value)
      }} onBlur={() => setDraft(null)} />
    <OffsetChoice text={localTime(cursor, true)} ms={cursor} label="游标时区" onChange={ms => {
      if (ms >= range.fromMs && ms <= range.toMs) onChange(ms)
    }}/>
    <button className="hmi-icon-btn" type="button" aria-label="下一采样" title="下一采样"
      disabled={cursor >= times[times.length - 1]} onClick={() => onChange(adjacentTime(times, cursor, 1))}>›</button>
    <span className="hmi-muted">{valid ? '取此刻或此前最近一次采样' : '时间超出图中范围，仍显示原游标读数'}</span>
  </div>
}

function Results({ rows, range }: { rows: HistoryResponse[]; range: Range }) {
  const times = useMemo(() => sampleTimes(rows), [rows])
  const first = times[0]
  const last = times[times.length - 1]
  const [cursor, setCursor] = useState(last)
  const [reference, setReference] = useState<number | null>(null)
  const [zoom, setZoom] = useState<Range | null>(null)
  const [fit, setFit] = useState(true)
  const pad = Math.max(1, Math.round((last - first) * 0.025))
  const view = zoom ?? (fit && last > first
    ? { fromMs: Math.max(range.fromMs, first - pad), toMs: Math.min(range.toMs, last + pad) } : range)
  const move = (time: number) => {
    if (time < view.fromMs || time > view.toMs) { setFit(false); setZoom(null) }
    setCursor(time)
  }
  const at = Math.max(view.fromMs, Math.min(view.toMs, cursor))
  return <>
    <div className="ta-chart-tools">
      <Cursor cursor={at} times={times} range={range} onChange={move}/>
      <button className="hmi-btn hmi-btn--tiny ta-reference" type="button" aria-pressed={reference !== null}
        title="固定当前游标，再选另一个时刻比较变化量" onClick={() => setReference(reference === null ? at : null)}>
        {reference === null ? '设为基准' : <>基准 {stamp(reference)} <IconClose size={12}/></>}
      </button>
      <button className="hmi-btn hmi-btn--tiny" type="button" title="仅改变图表显示范围，统计和导出按查询时段计算"
        onClick={() => { setFit(!!zoom || !fit); setZoom(null) }} disabled={!zoom && first === last}>
        <IconFit size={13}/>{zoom ? '复原图表' : fit ? '完整时段' : '贴合数据'}
      </button>
    </div>
    <AnalysisPlot rows={rows} {...view} cursor={at} reference={reference} onCursor={move}
      onZoom={next => { setZoom(next); setCursor(next.toMs) }}/>
    <div className="ta-stat-head"><strong>查询时段统计</strong>
      <span>仅计有效值 · 缩放不改变统计与导出</span>
      <span>单击查值 · 拖动放大</span>
    </div>
    <Readings rows={rows} cursor={at} reference={reference}/>
  </>
}

export default function TrendAnalysis({ tags, tagsEtag, initial, observedEtag, onRefreshTags, onClose }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const [ids, setIds] = useState(() => initial.ids.filter(id => {
    const tag = tags.get(id)
    return !tag || isAnalyzable(tag)
  }))
  const [search, setSearch] = useState('')
  const [interval, setIntervalFields] = useState(() => period(initial.minutes, initial.range))
  const verified = useTagsMapUnitsVerified(tags) && !!tagsEtag && !!observedEtag && sameEtag(tagsEtag, observedEtag)
  const [revision, setRevision] = useState(0)
  const options = useMemo(() => {
    const q = search.trim().toLocaleLowerCase()
    return [...tags.values()].filter(tag => isAnalyzable(tag) && [tag.id, tag.name, tag.group, tag.unit].some(
      text => text?.toLocaleLowerCase().includes(q)))
  }, [tags, search])
  const request = useMemo(() => {
    const range = readRange(interval.fromMs, interval.toMs, interval.minutes === 0)
    return verified && range && ids.length ? { ...range, ids, etag: tagsEtag, revision } : null
  }, [ids, interval, tagsEtag, revision, verified])
  const result = useAnalysis(request)
  const rows = result?.rows ?? empty
  const count = rows.reduce((n, row) => n + row.points.length, 0)
  useEffect(() => {
    const el = modal.current
    el?.showModal()
    return () => el?.close()
  }, [])
  function refresh() {
    if (!verified || result?.error) void onRefreshTags()
    if (interval.minutes) setIntervalFields(period(interval.minutes))
    else setRevision(v => v + 1)
  }
  const message = !verified ? '点表尚未核验，请等待或刷新。' : !ids.length ? '从左侧选择要比较的测点' : !request ? '请检查起止时间' :
    !result ? '读取历史记录…' : result.error || (!count ? '此时段无记录，请检查测点的历史设置或更换时段。' : '')
  const remove = (id: string) => setIds(prev => prev.filter(old => old !== id))
  return <dialog className="hmi-dialog ta-dialog" aria-label="历史趋势分析" aria-modal="true"
    ref={modal} onCancel={e => { e.preventDefault(); onClose() }}
    onClick={e => {
      const rect = e.currentTarget.getBoundingClientRect()
      if (e.target === e.currentTarget && (e.clientX < rect.left || e.clientX > rect.right ||
          e.clientY < rect.top || e.clientY > rect.bottom)) onClose()
    }}>
    <header className="ta-heading">
      <IconHistory size={20}/><strong>历史趋势分析</strong>
      <span>{ids.length} 条曲线{result?.rows && ' · ' + count.toLocaleString() + ' 条原始记录'}</span>
      <button className="hmi-btn hmi-btn--primary" type="button" disabled={!count}
        onClick={() => { if (verified && isTagsMapUnitsVerified(tags) && count) download(rows) }}
        title="导出查询时段内的全部原始记录和质量"><IconDownload size={14}/>导出 CSV</button>
      <button className="hmi-icon-btn" type="button" aria-label="关闭历史分析" onClick={onClose}><IconClose/></button>
    </header>
    <div className="ta-content">
      <aside>
        <div className="ta-side-head"><strong>测点</strong><span>{ids.length} / 8</span>
          <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--ghost" disabled={!ids.length} onClick={() => setIds([])}>清空</button>
        </div>
        <label className="ta-search"><IconSearch size={14}/>
          <input type="search" aria-label="搜索测点" placeholder="名称、编号、分组或单位" value={search}
            onChange={e => setSearch(e.target.value)}/>
        </label>
        <div className="ta-options">
          {ids.map((id, i) => <button key={id} type="button" className="ta-picked" title={id} aria-label={'移除 ' + id} onClick={() => remove(id)}>
            <i className="ta-line" style={{ color: lineColor(i) }} data-dashed={i >= 5}/><div>{[tags.get(id)?.group, tags.get(id)?.name ?? '变量缺失'].filter(Boolean).join(' · ')}<small>{id}</small></div><IconClose size={12}/>
          </button>)}
          {!options.length && <p className="hmi-muted">无匹配的数值测点</p>}
          {options.filter(tag => !ids.includes(tag.id)).map(tag => <label key={tag.id} title={tag.id}>
            <input type="checkbox" aria-label={'添加 ' + tag.id} disabled={ids.length >= 8} checked={false}
              onChange={() => setIds(prev => prev.length < 8 && !prev.includes(tag.id) ? [...prev, tag.id] : prev)}/>
            <div>{[tag.group, tag.name].filter(Boolean).join(' · ')}<small>{tag.id}</small></div>
            <span>{tag.unit}{!tag.history?.enabled && <small>未记录</small>}</span>
          </label>)}
        </div>
      </aside>
      <section>
        <div className="ta-toolbar">
          <div className="ta-periods">{periods.map(([minutes, label]) =>
            <button type="button" key={minutes} aria-pressed={minutes === interval.minutes}
              onClick={() => setIntervalFields(period(minutes))}>{label}</button>)}</div>
          <div className="ta-range" title={request ? stamp(request.fromMs) + ' — ' + stamp(request.toMs) : undefined}>
            <input type="datetime-local" className="hmi-input" step="1" aria-label="历史开始时间" value={interval.start}
              onChange={e => setIntervalFields({ ...interval, start: e.target.value, minutes: 0,
                fromMs: localInstants(e.target.value)[0] ?? null })}/>
            <OffsetChoice text={interval.start} ms={interval.fromMs} label="开始时区"
              onChange={fromMs => setIntervalFields({ ...interval, fromMs, minutes: 0 })}/>
            <span>至</span>
            <input type="datetime-local" className="hmi-input" step="1" aria-label="历史结束时间" value={interval.end}
              onChange={e => {
                const end = localInstants(e.target.value)[0]
                setIntervalFields({ ...interval, end: e.target.value, minutes: 0, toMs: end ?? null })
              }}/>
            <OffsetChoice text={interval.end} ms={interval.toMs} label="结束时区"
              onChange={toMs => setIntervalFields({ ...interval, toMs, minutes: 0 })}/>
            <button type="button" className="hmi-icon-btn" aria-label="刷新历史分析" title="刷新" onClick={refresh}><IconRefresh/></button>
          </div>
        </div>
        {message ? <div className="ta-placeholder" role={result?.error || (ids.length && !request) ? 'alert' : 'status'}>
          <IconHistory size={32}/>{message}
        </div> : request && <Results key={JSON.stringify(request)} rows={rows} range={request}/>}
      </section>
    </div>
  </dialog>
}
