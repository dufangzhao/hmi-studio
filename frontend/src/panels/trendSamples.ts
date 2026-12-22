import type { HistoryPoint, HistoryResponse } from '../contracts'
import { isQualityReliable } from '../core/quality'

export interface SampleSummary {
  valid: number
  invalid: number
  min: number | null
  max: number | null
  mean: number | null
}

/** 有效样本只接受质量可靠且类型为有限数值的原始点，布尔、空值和字符串均不计入。 */
export function validSample(point: HistoryPoint): number | null {
  if (!isQualityReliable(point.quality)) return null
  return typeof point.value === 'number' && Number.isFinite(point.value) ? point.value : null
}

export function summarizeSamples(points: readonly HistoryPoint[]): SampleSummary {
  const values: number[] = []
  let min: number | null = null
  let max: number | null = null
  for (const point of points) {
    const value = validSample(point)
    if (value === null) continue
    values.push(value)
    if (min === null || value < min) min = value
    if (max === null || value > max) max = value
  }
  const valid = values.length
  if (valid === 0) return { valid: 0, invalid: points.length, min: null, max: null, mean: null }
  let sum = 0, residual = 0
  for (const value of values) {
    const next = sum + value
    residual += Math.abs(sum) >= Math.abs(value) ? (sum - next) + value : (value - next) + sum
    sum = next
  }
  const total = sum + residual
  const mean = Number.isFinite(total) ? total / valid : finiteMean(values)
  return { valid, invalid: points.length - valid, min, max, mean }
}

/** 直接求和溢出时缩放后再求均值，保证有限样本的算术均值仍为有限数。 */
function finiteMean(values: readonly number[]): number {
  let maxAbs = 0
  for (const value of values) maxAbs = Math.max(maxAbs, Math.abs(value))
  if (maxAbs === 0) return 0
  let sum = 0
  let compensation = 0
  for (const value of values) {
    const scaled = value / maxAbs
    const next = sum + scaled
    compensation += Math.abs(sum) >= Math.abs(scaled)
      ? (sum - next) + scaled
      : (scaled - next) + sum
    sum = next
  }
  const scaledMean = (sum + compensation) / values.length
  return Math.max(-1, Math.min(1, scaledMean)) * maxAbs
}

/** 正序历史点中不晚于 tsMs 的最后一条原始记录；不跳过坏质量，也不回填未来。 */
export function sampleAt(points: readonly HistoryPoint[], tsMs: number): HistoryPoint | undefined {
  let low = 0
  let high = points.length - 1
  let found = -1
  while (low <= high) {
    const mid = low + Math.floor((high - low) / 2)
    if (points[mid].tsMs <= tsMs) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found === -1 ? undefined : points[found]
}

const ANALYSIS_CSV_HEADER = '时间(UTC),变量编号,变量名称,单位,原始值,质量'

interface CsvRow {
  tsMs: number
  seriesIndex: number
  pointIndex: number
  series: HistoryResponse
  point: HistoryPoint
}

/** 多系列实测样本明细：BOM + CRLF，全局时间升序，同刻按传入系列顺序稳定排列。 */
export function analysisCsv(series: readonly HistoryResponse[]): string {
  const rows: CsvRow[] = []
  series.forEach((item, seriesIndex) => {
    item.points.forEach((point, pointIndex) => {
      rows.push({ tsMs: point.tsMs, seriesIndex, pointIndex, series: item, point })
    })
  })
  rows.sort((left, right) => {
    if (left.tsMs !== right.tsMs) return left.tsMs < right.tsMs ? -1 : 1
    if (left.seriesIndex !== right.seriesIndex) return left.seriesIndex - right.seriesIndex
    return left.pointIndex - right.pointIndex
  })
  const lines = [ANALYSIS_CSV_HEADER]
  for (const { series: item, point } of rows) {
    lines.push([
      new Date(point.tsMs).toISOString(),
      quoteText(item.tagId ?? ''),
      quoteText(item.name ?? ''),
      quoteText(item.unit ?? ''),
      csvValue(point.value),
      quoteText(point.quality ?? ''),
    ].join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

function csvValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  return quoteText(String(value))
}

// Escape the marker itself as well. Decoding removes exactly one leading quote.
export function quoteText(text: string): string {
  const safe = /^[\s\p{Cf}]*['=+@-]/u.test(text.normalize('NFKC')) ? `'${text}` : text
  return /[",\n\r]|^\s|\s$/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
