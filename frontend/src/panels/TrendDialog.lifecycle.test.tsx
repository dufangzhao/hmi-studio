import type { MutableRefObject, ReactElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { FaceplateHost, TREND_FACEPLATE_ID } from '../app/FaceplateHost'
import type { ScreenJson } from '../contracts'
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
