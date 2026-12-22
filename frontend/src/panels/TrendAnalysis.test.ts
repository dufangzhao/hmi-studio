import { afterEach, expect, it, vi } from 'vitest'
import type { HistoryResponse } from '../contracts'
import { apiClient } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { setTagsMapUnitsVerified } from '../core/tagCatalogFreshness'
import TrendAnalysis, { useAnalysis } from './TrendAnalysis'
import { adjacentTime, groupByUnit, localTime, parseLocal, presetRange, readRange, sampleTimes, validateAnalysis } from './trendAnalysisModel'

vi.mock('react', async (original) => (await import('../test/renderHooks')).mockReactHooks(await original()))

const id = ' 3D,+/% '
const query = { ids: [id], fromMs: 10, toMs: 30, etag: '"abc"' }
const sample: HistoryResponse = {
  tagId: id, name: 'A 相电流', fromMs: 10, toMs: 30, unit: 'A', alarm: null,
  points: [{ tsMs: 10, value: 0, quality: 'simulated' }, { tsMs: 30, value: 9, quality: 'bad' }],
}
const response = { tagsEtag: 'abc', series: [sample] }
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('pauses queries and disables export while the catalog or its version is unverified', async () => {
  const renderer = createHookRenderer()
  const mock = vi.spyOn(apiClient, 'getTrendAnalysis').mockResolvedValue(response)
  const tags = new Map()
  const render = (observedEtag = 'abc') => {
    const tree = renderer.render(() => TrendAnalysis({ initial: { ids: [id], minutes: 5, range: query }, tags,
      tagsEtag: '"abc"', observedEtag, onClose: vi.fn(), onRefreshTags: vi.fn() }))
    return findElement<{ disabled: boolean }>(tree, el => el.props.title === '导出查询时段内的全部原始记录和质量')?.props.disabled
  }
  try {
    expect(render()).toBe(true)
    await Promise.resolve()
    expect(render()).toBe(false)
    expect(render('def')).toBe(true)
    setTagsMapUnitsVerified(tags, false)
    expect(render()).toBe(true)
    expect(mock).toHaveBeenCalledOnce()
    setTagsMapUnitsVerified(tags, true)
    expect(render()).toBe(true)
    await Promise.resolve()
    expect(render()).toBe(false)
    expect(mock).toHaveBeenCalledTimes(2)
  } finally { renderer.unmount() }
})

it('keeps millisecond positions and includes the complete last second of a local time range', () => {
  const date = new Date(2026, 6, 12, 13, 52, 35, 123).getTime()
  expect(parseLocal(localTime(date, true))).toBe(date)
  expect(parseLocal('2026-02-30T10:00')).toBeNull()
  expect(parseLocal('2026-02-28T10:00')).toBe(new Date(2026, 1, 28, 10).getTime())
  expect(readRange(date, date, true)).toEqual({ fromMs: date - 123, toMs: date + 876 })
  expect(readRange(date, date - 1000, true)).toBeNull()
  expect(readRange(null, date, true)).toBeNull()
})

it('uses absolute preset times through the second New York 01:30 and preserves a whole week', () => {
  const second = Date.parse('2026-11-01T01:30:00.123-05:00')
  for (const minutes of [5, 10080]) {
    const range = presetRange(minutes, second)
    expect(range.toMs).toBe(second)
    expect(range.toMs - range.fromMs).toBe(minutes * 60000)
    expect(readRange(range.fromMs, range.toMs, false)).toEqual(range)
  }
})

it('aligns times without dropping bad samples and separates units', () => {
  const rows: HistoryResponse[] = [sample, { ...sample, unit: 'kW',
    points: [{ tsMs: 14, value: 3, quality: 'good' }] }, { ...sample, points: [] }]
  expect(groupByUnit(rows)).toEqual([['A', [0, 2]], ['kW', [1]]])
  const times = sampleTimes(rows)
  expect(times).toEqual([10, 14, 30])
  expect(adjacentTime(times, 14, 1)).toBe(30)
  expect(adjacentTime(times, 12, -1)).toBe(10)
  expect(adjacentTime(times, 14, -1)).toBe(10)
  expect(adjacentTime(times, 10, -1)).toBe(10)
})

it('rejects mixed identities, versions and out-of-window or unsorted points before export', () => {
  expect(validateAnalysis(query, response)).toEqual([sample])
  expect(() => validateAnalysis(query, { ...response, tagsEtag: 'new' })).toThrow()
  for (const patch of [{ tagId: id.trim() }, { fromMs: 1 }, { toMs: 20 }, { points: [...sample.points].reverse() },
    { points: [{ ...sample.points[0], tsMs: 31 }] }]) {
    expect(() => validateAnalysis(query, { ...response, series: [{ ...sample, ...patch }] })).toThrow()
  }
})

it('encodes individual ids inside the requested published workspace and uses a read request', async () => {
  const owner = 'a'.repeat(32), version = 'b'.repeat(32)
  vi.stubGlobal('location', { search: '?workspace=' + owner + '&version=' + version })
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(response)))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await apiClient.getTrendAnalysis([id, '.', 'a&tagId=b'], 10, 30, signal)
  const [url, init] = fetch.mock.calls[0]
  const params = new URL(url, 'http://localhost').searchParams
  expect(params.getAll('tagId')).toEqual([id, '.', 'a&tagId=b'])
  expect(params.get('workspace')).toBe(owner)
  expect(params.get('version')).toBe(version)
  expect(init.method ?? 'GET').toBe('GET')
  expect(init.signal).toBe(signal)
})

it.each([true, false])('discards an earlier success or failure after a refresh, success=%s', async success => {
  const renderer = createHookRenderer()
  let finish!: (reply: typeof response) => void
  let fail!: (cause: Error) => void
  const mock = vi.spyOn(apiClient, 'getTrendAnalysis')
    .mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject }))
    .mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('不可用'))
  const next = { ...query }
  const retry = { ...next }
  try {
    expect(renderer.render(() => useAnalysis(query))).toBeNull()
    expect(renderer.render(() => useAnalysis(next))).toBeNull()
    expect(mock.mock.calls[0][3].aborted).toBe(true)
    await Promise.resolve()
    expect(renderer.render(() => useAnalysis(next))?.rows).toEqual([sample])
    if (success) finish({ ...response, series: [{ ...sample, points: [] }] })
    else fail(new Error('过时失败'))
    await Promise.resolve()
    await Promise.resolve()
    expect(renderer.render(() => useAnalysis(next))?.rows).toEqual([sample])
    expect(renderer.render(() => useAnalysis(retry))).toBeNull()
    await Promise.resolve()
    await Promise.resolve()
    const result = renderer.render(() => useAnalysis(retry))
    expect(result?.rows).toBeUndefined()
    expect(result?.error).toBe('不可用')
    expect(renderer.render(() => useAnalysis(null))).toBeNull()
  } finally { renderer.unmount() }
})
