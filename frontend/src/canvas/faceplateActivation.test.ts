import { afterEach, expect, it, vi } from 'vitest'
import type { Graph } from '@antv/x6'
import { createFaceplateActivation } from './faceplateActivation'
import { bindRunInteractions } from './HmiCanvas'

vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))
vi.mock('@antv/x6-react-shape', () => ({ register: vi.fn() }))

const start = { clientX: 100, clientY: 100 }
const end = { clientX: 142, clientY: 116 }
const click = (detail = 1) => ({ ...start, detail, button: 0 }) as MouseEvent

function fixture() {
  const widget = new EventTarget()
  const notify = vi.fn()
  const activation = createFaceplateActivation(notify)

  function dispatch(type: string, props: object = {}) {
    const event = Object.assign(new Event(type), start, { button: 0, detail: 1 }, props)
    widget.addEventListener(type, () => {
      const mouse = event as MouseEvent
      if (type === 'click') activation.captureClick(mouse, widget)
      if (type === 'dblclick') activation.captureDoubleClick(mouse, widget)
      if (type === 'contextmenu') activation.captureContextMenu(mouse, widget)
      if (type === 'keydown') activation.captureKey(event as unknown as KeyboardEvent)
      activation.open('panel', 'node')
      activation.open('second', 'node')
    }, { once: true })
    widget.dispatchEvent(event)
  }
  return { widget, notify, activation, dispatch }
}

it('only permits a panel once during double click, never on either click or context menu', () => {
  const { dispatch, notify, activation } = fixture()
  dispatch('contextmenu', { button: 2 })
  dispatch('click')
  dispatch('click', { detail: 2 })
  expect(notify).not.toHaveBeenCalled()
  dispatch('dblclick', { detail: 2 })
  activation.open('late', 'node')
  dispatch('dblclick', { button: 2 })
  expect(notify.mock.calls).toEqual([['panel', 'node']])
})

it.each(['first press', 'release only', 'move and return', 'released on peer'])('blocks a double click after a drag or mismatch on %s', (sequence) => {
  const { widget, notify, activation, dispatch } = fixture()
  if (sequence !== 'first press') dispatch('click')
  activation.press(start, widget)
  if (sequence === 'move and return') activation.move(end)
  activation.release(sequence === 'move and return' || sequence === 'released on peer' ? start : end,
    sequence === 'released on peer' ? new EventTarget() : widget)
  expect(activation.captureClick(click(sequence === 'first press' ? 1 : 2), widget)).toBe(false)
  if (sequence === 'first press') dispatch('click', { detail: 2 })
  dispatch('dblclick')
  expect(notify).not.toHaveBeenCalled()
})

it('accepts exactly 5px of jitter and rejects larger right-button movements', () => {
  const { widget, activation } = fixture()
  activation.press(start, widget)
  activation.release({ clientX: 103, clientY: 104 }, widget)
  expect(activation.captureClick(click(), widget)).toBe(true)
  activation.press(start, widget)
  expect(activation.captureContextMenu(end as MouseEvent, widget)).toBe(false)
})

it.each(['Enter', ' '])('allows a fresh %j after a drag but ignores repeats, composition and modified shortcuts', (key) => {
  const { widget, notify, activation, dispatch } = fixture()
  activation.press(start, widget)
  activation.release(end, widget)
  dispatch('keydown', { key, repeat: true })
  dispatch('keydown', { key, isComposing: true })
  dispatch('keydown', { key, ctrlKey: true })
  dispatch('keydown', { key: 'x' })
  expect(notify).not.toHaveBeenCalled()
  dispatch('keydown', { key })
  expect(notify.mock.calls).toEqual([['panel', 'node']])
})

afterEach(() => vi.unstubAllGlobals())

it('keeps run focus and right-click dispatch independent of X6 selection and editing', () => {
  class Surface extends EventTarget {
    ownerDocument = Object.assign(new EventTarget(), { activeElement: null })
    hit = true
    contains() { return true }
    closest() { return this.hit ? { getAttribute: () => 'n1' } : null }
    fire(type: string, props = {}) {
      const event = Object.assign(new Event(type, { cancelable: true }), start, { button: 0, detail: 1 }, props)
      this.dispatchEvent(event)
      return event.defaultPrevented
    }
  }
  vi.stubGlobal('Element', Surface)
  vi.stubGlobal('HTMLElement', Surface)
  const container = new Surface()
  const node = { id: 'n1', isNode: () => true }
  const host = { dataset: { faceplate: 'trend-chart' }, focus: vi.fn() }
  const graph = {
    container, getCellById: () => node, findViewByCell: () => ({ container: { querySelector: () => host } }),
  } as unknown as Graph
  const open = vi.fn()
  const onFocusRunNode = vi.fn()
  const onRunWidgetContextMenu = vi.fn()
  const controller = new AbortController()
  const runtime = { faceplate: createFaceplateActivation(open), focusedRunNodeId: null, viewListeners: new Set<() => void>() }
  bindRunInteractions(graph, runtime, () => ({ onFocusRunNode, onRunWidgetContextMenu }), controller.signal)
  container.fire('keydown', { key: 'Enter' })
  expect(container.fire('click')).toBe(true)
  expect(runtime.focusedRunNodeId).toBe('n1')
  expect(container.fire('contextmenu', { button: 2 })).toBe(true)
  expect(onRunWidgetContextMenu).toHaveBeenCalledWith({ nodeId: 'n1', faceplateId: 'trend-chart', ...start })
  expect(open).not.toHaveBeenCalled()
  container.fire('dblclick')
  container.fire('keydown', { key: 'Enter' })
  container.fire('keydown', { key: ' ' })
  expect(open.mock.calls).toEqual(Array(3).fill(['trend-chart', 'n1']))
  container.fire('keydown', { key: 'Escape' })
  expect(runtime.focusedRunNodeId).toBeNull()
  container.fire('contextmenu', { button: 2 })
  container.hit = false
  container.fire('click')
  expect(onFocusRunNode.mock.calls).toEqual([['n1'], [null], ['n1'], [null]])
  controller.abort()
  expect(container.fire('click')).toBe(false)
})

it('lets popup links handle a deliberate click and Enter, but still captures drags and command buttons', () => {
  class Target extends EventTarget {
    ownerDocument = Object.assign(new EventTarget(), { activeElement: null })
    contains() { return true }
    closest() { return { getAttribute: () => 'node' } }
    fire(type: string, props = {}) {
      return this.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), start,
        { button: 0, detail: 1 }, props))
    }
  }
  vi.stubGlobal('Element', Target)
  vi.stubGlobal('HTMLElement', Target)
  const container = new Target()
  const host = { dataset: {} as { faceplate?: string }, focus: vi.fn() }
  const data = { widgetId: 'nav-button', props: { openMode: 'popup', targetPopup: 'popup-synchroscope' } }
  const node = { id: 'node', isNode: () => true, getData: () => data }
  const graph = {
    container, getCellById: () => node, findViewByCell: () => ({ container: { querySelector: () => host } }),
  } as unknown as Graph
  const open = vi.fn()
  const controller = new AbortController()
  const faceplate = createFaceplateActivation(open)
  bindRunInteractions(graph, { faceplate, focusedRunNodeId: null, viewListeners: new Set() }, () => ({}), controller.signal)
  expect(container.fire('click')).toBe(true)
  expect(container.fire('keydown', { key: 'Enter' })).toBe(true)
  expect(container.fire('click', { detail: 2 })).toBe(false)
  faceplate.press(start, node)
  faceplate.release(end, node)
  expect(container.fire('click')).toBe(false)
  data.widgetId = 'push-button'
  expect(container.fire('click')).toBe(false)
  host.dataset.faceplate = 'command-panel'
  expect(container.fire('click')).toBe(false)
  expect(open).not.toHaveBeenCalled()
  controller.abort()
})

it('passes reliable non-drag clicks for alarm-panel, equipment/vfd/nav/push-button links, and opens command-panel on directConfirm push-button click without breaking double-click switches', () => {
  class Target extends EventTarget {
    ownerDocument = Object.assign(new EventTarget(), { activeElement: null })
    contains() { return true }
    closest() { return { getAttribute: () => 'node' } }
    fire(type: string, props = {}) {
      return this.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), start,
        { button: 0, detail: 1 }, props))
    }
  }
  vi.stubGlobal('Element', Target)
  vi.stubGlobal('HTMLElement', Target)
  const container = new Target()
  const host = { dataset: {} as { faceplate?: string }, focus: vi.fn() }
  let data: { widgetId: string; props: Record<string, unknown> } = {
    widgetId: 'alarm-panel',
    props: { title: '报警记录' },
  }
  const node = { id: 'node', isNode: () => true, getData: () => data }
  const graph = {
    container, getCellById: () => node, findViewByCell: () => ({ container: { querySelector: () => host } }),
  } as unknown as Graph
  const open = vi.fn()
  const controller = new AbortController()
  const faceplate = createFaceplateActivation(open)
  bindRunInteractions(
    graph,
    { faceplate, focusedRunNodeId: null, viewListeners: new Set() },
    () => ({ onOpenFaceplate: open }),
    controller.signal,
  )

  // 1. alarm-panel：放行可靠单击与非重复 Enter/Space，拦截拖动与双击。
  expect(container.fire('click')).toBe(true)
  expect(container.fire('keydown', { key: 'Enter' })).toBe(true)
  expect(container.fire('keydown', { key: ' ' })).toBe(true)
  expect(container.fire('click', { detail: 2 })).toBe(false)
  faceplate.press(start, node)
  faceplate.release(end, node)
  expect(container.fire('click')).toBe(false)

  // 2. 弹窗与画面跳转控件（设备图/多态设备图/变频器/导航按钮/push-button 跳转与弹窗/bar-gauge）均放行可靠单击，拦截拖动。
  const directLinks: Array<{ widgetId: string; props: Record<string, unknown> }> = [
    { widgetId: 'equipment-image', props: { clickAction: 'open-popup', targetPopup: 'popup-vfd-inu1' } },
    { widgetId: 'equipment-image', props: { clickAction: 'navigate', targetScreen: 'lv-switchgear' } },
    { widgetId: 'state-equipment', props: { clickAction: 'open-popup', targetPopup: 'popup-vfd-inu1' } },
    { widgetId: 'vfd-converter', props: { clickAction: 'open-popup', targetPopup: 'popup-vfd-inu1' } },
    { widgetId: 'vfd-converter', props: { clickAction: 'navigate', targetScreen: 'main-power' } },
    { widgetId: 'nav-button', props: { openMode: 'screen', targetScreen: 'alarm-center' } },
    { widgetId: 'nav-button', props: { openMode: 'popup', targetPopup: 'popup-synchroscope' } },
    { widgetId: 'push-button', props: { action: 'open-popup', targetPopup: 'popup-synchroscope' } },
    { widgetId: 'push-button', props: { action: 'navigate', targetScreen: 'alarm-center' } },
    { widgetId: 'bar-gauge', props: { label: '油位' } },
  ]
  for (const sample of directLinks) {
    data = sample
    host.dataset.faceplate = undefined
    expect(container.fire('click'), `${sample.widgetId}:${JSON.stringify(sample.props)}`).toBe(true)
    faceplate.press(start, node)
    faceplate.release(end, node)
    expect(container.fire('click'), `drag ${sample.widgetId}`).toBe(false)
  }

  // 3. directConfirm=true 的 push-button 单击打开受控 command-panel，拖动时不打开。
  data = { widgetId: 'push-button', props: { action: 'write', directConfirm: true } }
  host.dataset.faceplate = 'command-panel'
  faceplate.press(start, node)
  faceplate.release(end, node)
  expect(container.fire('click')).toBe(false)
  expect(open).not.toHaveBeenCalled()

  faceplate.press(start, node)
  faceplate.release(start, node)
  expect(container.fire('click')).toBe(false)
  expect(open).toHaveBeenCalledExactlyOnceWith('command-panel', 'node')

  // 4. 普通开关与非 directConfirm 命令按钮仍保持双击打开，单击只聚焦不弹面板。
  open.mockClear()
  data = { widgetId: 'breaker-qf', props: { label: '1QF' } }
  host.dataset.faceplate = 'switch-control'
  expect(container.fire('click')).toBe(false)
  expect(open).not.toHaveBeenCalled()
  container.fire('dblclick', { detail: 2 })
  expect(open).toHaveBeenCalledExactlyOnceWith('switch-control', 'node')

  open.mockClear()
  data = { widgetId: 'push-button', props: { action: 'write', directConfirm: false } }
  host.dataset.faceplate = 'command-panel'
  expect(container.fire('click')).toBe(false)
  expect(open).not.toHaveBeenCalled()
  container.fire('dblclick', { detail: 2 })
  expect(open).toHaveBeenCalledExactlyOnceWith('command-panel', 'node')

  controller.abort()
})
