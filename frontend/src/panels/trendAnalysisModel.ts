import type { HistoryResponse, TagDefinition } from '../contracts'
import { sameEtag } from '../app/screenSync'

export type Range = { fromMs: number; toMs: number }
export type AnalysisRequest = Range & { ids: string[]; etag: string | null }

export function presetRange(minutes: number, now = Date.now()): Range {
  return { fromMs: Math.max(0, now - Math.round(minutes * 60000)), toMs: now }
}

export function utcOffset(ms: number) {
  const minutes = -new Date(ms).getTimezoneOffset()
  return 'UTC' + (minutes < 0 ? '−' : '+') + String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')
    + ':' + String(Math.abs(minutes) % 60).padStart(2, '0')
}

// During the autumn clock change two actual instants can have the same local display.
// Keep both options and use an unambiguous timestamp as the selected value.
export function localInstants(text: string): number[] {
  const first = parseLocal(text)
  if (first === null) return []
  const offset = (ms: number) => new Date(ms).getTimezoneOffset()
  const shift = offset(first + 86400000) - offset(first)
  const later = first + shift * 60000
  return shift > 0 && localTime(later, true) === localTime(first, true) ? [first, later] : [first]
}

export function isAnalyzable(tag: TagDefinition) {
  return tag.access !== 'wo' && tag.dataType !== 'bool' && tag.dataType !== 'string'
}

export function localTime(ms: number, fraction = false): string {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60_000).toISOString().slice(0, fraction ? 23 : 19)
}

// Native datetime-local omits zero seconds. Reject dates normalized into another hour/day.
export function parseLocal(text: string): number | null {
  const ms = new Date(text).getTime()
  if (!Number.isFinite(ms) || ms < 0 || ms > 253402300799999 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?$/.test(text)) return null
  const full = text.length === 16 ? text + ':00' : text
  const normalized = full.includes('.') ? full.padEnd(23, '0') : full + '.000'
  return localTime(ms, true) === normalized ? ms : null
}

export function readRange(start: number | null, end: number | null, custom: boolean): Range | null {
  if (start === null || end === null) return null
  const fromMs = custom ? start - start % 1000 : start
  const toMs = custom ? end + 999 - end % 1000 : end
  return fromMs < toMs ? { fromMs, toMs } : null
}

export function validateAnalysis(query: AnalysisRequest, data: { tagsEtag: string; series: HistoryResponse[] }) {
  if (query.etag && !sameEtag(query.etag, data.tagsEtag)) throw new Error('点表已更新，请核对测点后刷新。')
  if (query.ids.length !== data.series.length || data.series.some((s, i) =>
    s.tagId !== query.ids[i] || s.fromMs !== query.fromMs || s.toMs !== query.toMs ||
    s.points.some((p, j) => !Number.isSafeInteger(p.tsMs) || p.tsMs < s.fromMs || p.tsMs > s.toMs ||
      (j > 0 && p.tsMs <= s.points[j - 1].tsMs)))) throw new Error('历史记录与所选测点或时段不符。')
  return data.series
}

export function groupByUnit(rows: readonly HistoryResponse[]) {
  const groups = new Map<string, number[]>()
  rows.forEach((row, index) => {
    const unit = row.unit || ''
    const group = groups.get(unit) ?? []
    group.push(index)
    groups.set(unit, group)
  })
  return [...groups]
}

export function sampleTimes(rows: readonly HistoryResponse[]) {
  const times = new Set<number>()
  for (const row of rows) for (const point of row.points) times.add(point.tsMs)
  return [...times].sort((a, b) => a - b)
}

export function adjacentTime(times: number[], cursor: number, direction: -1 | 1): number {
  let lo = 0, hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (times[mid] < cursor || (direction === 1 && times[mid] === cursor)) lo = mid + 1
    else hi = mid
  }
  return times[lo + (direction === -1 ? -1 : 0)] ?? cursor
}
