import type { MutableRefObject, ReactElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FaceplateHost, TREND_FACEPLATE_ID } from '../app/FaceplateHost'
import type { AlarmEvent, ScreenJson } from '../contracts'
import { apiClient } from '../services/apiClient'
import { realtimeStore, useTagValues } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { TrendDialog } from './TrendDialog'
import type { TrendDialogProps } from './TrendDialog'

const echarts = vi.hoisted(() => ({ use: vi.fn(), init: vi.fn() }))
vi.mock('echarts/core', () => echarts)
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('../services/realtimeStore', async (importOriginal) => {
  const store = await importOriginal<typeof import('../services/realtimeStore')>()
  return { ...store, useTagValues: vi.fn(store.useTagValues) }
})

afterEach(() => {
  realtimeStore.applyFrame({ type: 'tag_snapshot', tsMs: 0, payload: { values: {} } })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('anchors each occurrence independently and never draws the current limits or stale samples over a prior event', async () => {
  const renderer = createHookRenderer()
  const chart = { setOption: vi.fn(), clear: vi.fn(), dispose: vi.fn(), resize: vi.fn() }
  echarts.init.mockReturnValue(chart)
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', { documentElement: {} })
  class Observer { observe() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('MutationObserver', Observer)
  const event: AlarmEvent = { id: 1, tagId: ' V ', ruleType: 'h', priority: 'high', state: 'cleared',
    raisedAtMs: 100000, returnedAtMs: 105000, ackedAtMs: 110000, triggerValue: 82, threshold: 80, message: null }
  const history = vi.spyOn(apiClient, 'getHistory').mockImplementation(async query => ({
    ...query, name: '油温', unit: '℃', alarm: { enabled: true, h: 999 },
    points: [{ tsMs: query.fromMs + 1, value: 82, quality: 'good' }],
  }))
  const render = (item: AlarmEvent) => renderer.render(
    () => TrendDialog({ target: { tagId: item.tagId }, event: item, onClose: vi.fn() }),
    tree => {
      const host = findElement(tree, el => el.props.className === 'hmi-trend__chart')
      ;(host as ReactElement & { ref: MutableRefObject<HTMLDivElement> }).ref.current = {} as HTMLDivElement
    })
  try {
    render(event)
    await Promise.resolve()
    render(event)
    expect(history.mock.calls[0][0]).toMatchObject({ tagId: ' V ', fromMs: 70000, toMs: 130000 })
    const option = chart.setOption.mock.calls[0][0]
    expect(option.xAxis).toMatchObject({ min: 70000, max: 130000 })
    expect(option.series[0].markLine.data).toMatchObject([
      { yAxis: 80 }, { xAxis: 100000 }, { xAxis: 105000 }, { xAxis: 110000 },
    ])
    const second = { ...event, id: 2, raisedAtMs: 900000, returnedAtMs: null, ackedAtMs: null }
    const loading = render(second)
    const csv = findElement<{ disabled: boolean }>(loading, el => el.props.children?.includes?.('导出 CSV'))
    expect(csv?.props.disabled).toBe(true)
    await Promise.resolve()
    render(second)
    expect(chart.setOption.mock.lastCall?.[0].xAxis.min).toBe(870000)
  } finally { renderer.unmount() }
})

it('keeps the FaceplateHost trend target stable across equivalent node and screen objects', () => {
  const renderer = createHookRenderer()
  const close = vi.fn()
  const open = { faceplateId: TREND_FACEPLATE_ID, nodeId: 'N1' }
  const screen: ScreenJson = {
    id: 'main', schemaVersion: '1.0', revision: 1, title: 'Main',
    canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [{ id: 'N1', widgetId: 'numeric-box', x: 0, y: 0, width: 100, height: 40,
      props: { label: 'Flow' }, tagBindings: { value: 'flow' } }],
    edges: [],
  }
  const render = (next: ScreenJson, shown = true) => renderer.render(() =>
    FaceplateHost({ open: shown ? open : null, screen: next, readonly: true, onClose: close }))
  const target = (tree: ReactElement | null) => findElement<TrendDialogProps>(tree,
    (node) => Object.hasOwn(node.props, 'target'))?.props.target

  try {
    expect(render(screen, false)).toBeNull()
    const initial = target(render(screen))
    expect(initial).toEqual({ tagId: 'flow', nodeId: 'N1', label: 'Flow' })
    expect(target(render(structuredClone(screen)))).toBe(initial)
    const renamed = structuredClone(screen)
    renamed.nodes[0].props.label = 'New label'
    expect(target(render(renamed))).toMatchObject({ label: 'New label' })
    expect(render(screen, false)).toBeNull()
  } finally {
    renderer.unmount()
  }
})

it('carries the original week into analysis even before the single-tag request settles', () => {
  const renderer = createHookRenderer()
  const browser = new EventTarget()
  vi.stubGlobal('window', browser)
  const history = vi.spyOn(apiClient, 'getHistory').mockImplementation(() => new Promise(() => {}))
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  const analyze = vi.fn()
  browser.addEventListener('hmi:analyze-trend', analyze)
  const render = () => renderer.render(() => TrendDialog({ target: { tagId: ' A ' }, onClose: () => {} }))
  try {
    findElement<{ onClick: () => void }>(render(), el => el.props.children === '7 天')!.props.onClick()
    render()
    const { fromMs, toMs } = history.mock.lastCall![0]
    expect(toMs - fromMs).toBe(7 * 86400000)
    now.mockReturnValue(toMs + 2000)
    findElement<{ onClick: () => void }>(render(), el => el.props['aria-label'] === '多变量分析')!.props.onClick()
    expect(analyze.mock.calls[0][0].detail).toEqual({ ids: [' A '], minutes: 10080, range: { fromMs, toMs } })
  } finally { renderer.unmount() }
})

it('keeps history and chart stable during live updates, but refreshes for the window, refresh action and tag changes', async () => {
  const renderer = createHookRenderer()
  const chart = { setOption: vi.fn(), clear: vi.fn(), dispose: vi.fn(), resize: vi.fn() }
  echarts.init.mockReturnValue(chart)
  const close = vi.fn()
  const browser = new EventTarget()
  const add = vi.spyOn(browser, 'addEventListener')
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', { documentElement: {} })
  class Observer {
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('MutationObserver', Observer)
  const history = vi.spyOn(apiClient, 'getHistory').mockImplementation(async ({ tagId, fromMs, toMs }) => ({
    tagId, fromMs, toMs, name: tagId, unit: 'kV', alarm: { enabled: true, hh: 100, h: 90, l: 10, ll: 0 },
    points: [
      { tsMs: 100, value: 50, quality: 'good' },
      { tsMs: 200, value: 1000, quality: 'bad' },
      { tsMs: 300, value: null, quality: 'good' },
      { tsMs: 400, value: 60, quality: 'simulated' },
      { tsMs: 500, value: false, quality: 'good' },
      { tsMs: 600, value: null, quality: 'bad' },
      { tsMs: 700, value: 78, quality: 'good' },
      { tsMs: 800, value: 78, quality: 'uncertain' },
      { tsMs: 900, value: 0, quality: 'good' },
    ],
  }))
  const element = {} as HTMLDivElement
  const render = (tagId: string | null) => renderer.render(
    () => TrendDialog({ target: tagId ? { tagId, nodeId: 'N1' } : null, onClose: close }),
    (tree) => {
      const host = findElement(tree, (node) => node.props.className === 'hmi-trend__chart')
      if (host) (host as ReactElement & { ref: MutableRefObject<HTMLDivElement> }).ref.current = element
    },
  )
  const button = (tree: ReactElement | null, label: string) => findElement<{ onClick: () => void }>(tree, (node) =>
    node.type === 'button' && (node.props.children === label || node.props['aria-label'] === label))

  try {
    render('flow')
    await Promise.resolve()
    render('flow')
    const option = chart.setOption.mock.calls[0][0]
    expect(option.yAxis).toMatchObject({ min: -8, max: 108 })
    expect(option.series[0].connectNulls).toBe(false)
    expect(option.series[0].data).toEqual([
      [100, 50], [200, null], [300, null], [400, 60], [500, 0],
      [600, null], [700, 78], [800, null], [900, 0],
    ])
    expect(option.series[0].showSymbol).toBe(true)
    expect(option.series[0].data.map((point: unknown, dataIndex: number) =>
      option.series[0].symbol(point, { dataIndex }))).toEqual([
      'circle', 'none', 'none', 'none', 'none', 'none', 'circle', 'none', 'circle',
    ])
    expect(option.series[0].markLine.data.map(({ yAxis }: { yAxis: number }) => yAxis)).toEqual([100, 90, 10, 0])
    expect(option.tooltip.formatter([{ dataIndex: 0 }])).toContain('flow: <b>50 kV</b>')
    expect(option.tooltip.formatter([{ dataIndex: 1 }])).toContain('flow: <b>未知</b>')

    const bindings = vi.mocked(useTagValues).mock.calls[0][0]
    for (let value = 60; value < 63; value++) {
      realtimeStore.applyFrame({ type: 'tag_delta', tsMs: value,
        payload: { changes: [{ id: 'flow', tsMs: value, quality: 'good', value }] } })
      const next = render('flow')
      expect(findElement<{ children: string }>(next, (node) => node.props.className === 'hmi-trend__live-value')
        ?.props.children).toContain(String(value))
      expect(vi.mocked(useTagValues).mock.lastCall?.[0]).toBe(bindings)
    }
    expect(history).toHaveBeenCalledOnce()
    expect(echarts.init).toHaveBeenCalledOnce()
    expect(chart.setOption).toHaveBeenCalledOnce()
    expect(chart.dispose).not.toHaveBeenCalled()
    expect(add).toHaveBeenCalledTimes(1)

    button(render('flow'), '15 分钟')!.props.onClick()
    render('flow')
    expect(history).toHaveBeenCalledTimes(2)
    button(render('flow'), '刷新趋势数据')!.props.onClick()
    render('flow')
    expect(history).toHaveBeenCalledTimes(3)
    expect(echarts.init).toHaveBeenCalledOnce()

    render('voltage')
    expect(history).toHaveBeenCalledTimes(4)
    expect(history.mock.lastCall?.[0].tagId).toBe('voltage')
    expect(echarts.init).toHaveBeenCalledTimes(2)
    expect(chart.dispose).toHaveBeenCalledOnce()
    expect(add).toHaveBeenCalledTimes(1)
    browser.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
    expect(close).toHaveBeenCalledOnce()
    render(null)
    expect(chart.dispose).toHaveBeenCalledTimes(2)
  } finally {
    renderer.unmount()
  }
})
