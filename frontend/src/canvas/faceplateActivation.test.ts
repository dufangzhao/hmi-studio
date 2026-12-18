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
