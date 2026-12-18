import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { TagRuntimeValue } from '../../contracts'
import { RealtimeStore, useTagValues } from '../../services/realtimeStore'
import { apiClient } from '../../services/apiClient'
import { createHookRenderer } from '../../test/renderHooks'
import TrendSparkline from './index'

vi.mock('react', async (original) => (await import('../../test/renderHooks')).mockReactHooks(await original()))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const temp = 'BCDEMO.Temp'
const speed = 'REF.Speed'
const sample = (tsMs: number, value: number, id = temp): TagRuntimeValue => ({ id, tsMs, value, quality: 'good' })

function chart(store: RealtimeStore, id = temp) {
  const renderer = createHookRenderer()
  function render() {
    return renderToStaticMarkup(renderer.render(() => TrendSparkline({
      nodeId: 'trend', mode: 'run', width: 200, height: 72, props: {},
      values: useTagValues({ value: id }, store),
      selected: false, topology: { state: 'unknown', ports: {} }, onOpenFaceplate() {},
    })))
  }
  return (points: number, tagId = id) => {
    id = tagId
    const initial = render()
    if (points < 2) expect(initial).not.toContain('data-sparkline="true"')
    const committed = render()
    expect(committed).toContain(`data-points="${points}"`)
    expect(committed.includes('data-sparkline="true"')).toBe(points > 1)
    expect(committed.includes('data-sparkline-dot="true"')).toBe(points > 0)
    if (!points) expect(committed).toContain('趋势未知')
  }
}

function delta(store: RealtimeStore, ...changes: TagRuntimeValue[]) {
  store.applyFrame({ type: 'tag_delta', tsMs: 100, payload: { changes } })
}

it('starts both views over on a missed outage, even if the reading and timestamp repeat', () => {
  const store = new RealtimeStore()
  const first = chart(store)
  const second = chart(store)
  const reference = chart(store, speed)
  const reading = (ts: number, continuityId: number) => ({ ...sample(ts, 25), continuityId })
  for (const ts of [1, 2]) {
    delta(store, reading(ts, 1), sample(ts, 1500, speed))
    first(ts)
    second(ts)
    reference(ts)
  }
  delta(store, reading(2, 2))
  first(1)
  second(1)
  delta(store, reading(3, 2), sample(3, 1501, speed))
  first(2)
  second(2)
  reference(3)
  // Same signal, new source. The next stable reading must retain the break even if React skipped the first.
  delta(store, { ...sample(4, 62.4), continuityId: 3 })
  delta(store, { ...sample(5, 62.4), continuityId: 3 })
  first(1)
  second(1)
  first(1, speed)
})

it('keeps breaks across batched legacy frames, removal and reconnect', () => {
  const store = new RealtimeStore()
  const check = chart(store)
  store.setConnectionStatus('connected')
  delta(store, sample(1, 25))
  check(1)
  delta(store, sample(2, 26))
  check(2)
  delta(store, { ...sample(3, 27), quality: 'uncertain' })
  delta(store, sample(4, 28))
  check(1)
  delta(store, sample(5, 29))
  check(2)
  store.applyFrame({ type: 'tag_snapshot', tsMs: 6, payload: { values: {} } })
  delta(store, sample(7, 30))
  check(1)
  delta(store, sample(8, 31))
  check(2)
  store.setConnectionStatus('reconnecting')
  store.setConnectionStatus('connected')
  delta(store, sample(8, 31))
  check(1)
  delta(store, { ...sample(9, 32), quality: 'bad', value: null })
  check(0)
  delta(store, sample(10, 33))
  check(1)
})

it('refetches history from the recovery origin and discards pre-outage history points', async () => {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn())
  const getHistory = vi.spyOn(apiClient, 'getHistory').mockImplementation(async (query) => ({
    tagId: query.tagId, name: '温度', unit: '℃', fromMs: query.fromMs, toMs: query.toMs, alarm: null,
    points: [
      { tsMs: 500, value: 1, quality: 'good' },
      { tsMs: 1000, value: 2, quality: 'good' },
      { tsMs: 4000, value: 9, quality: 'good' },
      { tsMs: 5000, value: 10, quality: 'good' },
    ],
  }))
  const store = new RealtimeStore()
  store.setConnectionStatus('connected')
  const renderer = createHookRenderer()
  const render = () => renderToStaticMarkup(renderer.render(() => TrendSparkline({
    nodeId: 'trend', mode: 'run', width: 200, height: 72, props: { windowMinutes: 10 },
    values: useTagValues({ value: temp }, store),
    selected: false, topology: { state: 'unknown', ports: {} }, onOpenFaceplate() {},
  })))

  delta(store, sample(1000, 2))
  render()
  await Promise.resolve()
  await Promise.resolve()
  render()

  delta(store, { ...sample(2000, 2), quality: 'bad', value: null })
  render()
  delta(store, sample(4000, 9))
  render()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  const markup = render()

  const lastQuery = getHistory.mock.calls.at(-1)?.[0]
  expect(lastQuery).toBeDefined()
  expect(lastQuery?.fromMs).toBeGreaterThanOrEqual(4000)
  // 回调包含断线前 500/1000 点，但只能保留恢复后的 4000/5000 点，不能连回旧折线。
  expect(markup).toContain('data-points="2"')
  expect(markup).not.toContain('data-points="4"')
  expect(markup).toContain('data-sparkline="true"')
})
