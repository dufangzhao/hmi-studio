import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { bindAiPicking } from './HmiCanvas'

vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))
vi.mock('@antv/x6-react-shape', () => ({ register: vi.fn() }))

class CanvasTarget extends EventTarget {
  nodeId: string | null = null
  closest(selector: string) {
    return selector === '.x6-node[data-cell-id]' && this.nodeId
      ? { getAttribute: (name: string) => name === 'data-cell-id' ? this.nodeId : null }
      : null
  }
  fire(type: string, x = 0, button = 0) {
    const event = Object.assign(new Event(type, { cancelable: true }), { button, clientX: x, clientY: 10 })
    this.dispatchEvent(event)
    return event.defaultPrevented
  }
}

afterEach(() => vi.unstubAllGlobals())

it('intercepts editing gestures and reports only deliberate node clicks until picking ends', () => {
  vi.stubGlobal('Element', CanvasTarget)
  const host = new CanvasTarget()
  const toggle = vi.fn()
  const stop = bindAiPicking(host as unknown as HTMLElement, toggle)
  for (const type of ['mousedown', 'mouseup', 'dblclick', 'wheel', 'dragstart', 'contextmenu', 'click']) {
    expect(host.fire(type)).toBe(true)
  }
  expect(toggle).not.toHaveBeenCalled()
  for (const id of ['1KM', '1QS', '1KM']) {
    host.nodeId = id
    expect(host.fire('pointerdown')).toBe(true)
    host.fire('click')
  }
  host.fire('pointerdown')
  host.fire('pointermove', 15)
  host.fire('click')
  host.fire('pointerdown', 0, 1)
  host.fire('click', 0, 1)
  expect(toggle.mock.calls).toEqual([['1KM'], ['1QS'], ['1KM']])
  stop()
  expect(host.fire('pointerdown')).toBe(false)
  expect(host.fire('click')).toBe(false)
  expect(host.fire('wheel')).toBe(false)
  expect(toggle).toHaveBeenCalledTimes(3)
})

it('distinguishes hover-only nodes from numbered references with theme colors', () => {
  const css = readFileSync(new URL('./canvas.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.x6-node:hover .*:not\(\[data-ai-picked\]\)\s*\{\s*outline: 2px dashed var\(--hmi-accent\)/)
  expect(css).toMatch(/\.hmi-widget-host\[data-ai-picked\]\s*\{\s*outline: 2px solid var\(--hmi-accent\)/)
  expect(css).toContain('content: attr(data-ai-picked)')
  expect(css).toContain('content: attr(data-pick-name)')
})
