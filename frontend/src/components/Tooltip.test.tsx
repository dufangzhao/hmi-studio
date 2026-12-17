import { readFileSync } from 'node:fs'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { themes } from '../core/themes'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { ButtonTitleTooltips, Tooltip } from './Tooltip'
import type { TooltipProps } from './Tooltip'

vi.mock('react', async (load) => ({
  ...(await import('../test/renderHooks')).mockReactHooks(await load<typeof import('react')>()),
  useId: () => 'tip',
}))
vi.mock('react-dom', () => ({ createPortal: vi.fn((element: ReactNode) => element) }))

let renderer: ReturnType<typeof createHookRenderer>
const trigger = <button aria-describedby="previous">工具</button>
const event = { currentTarget: {
  matches: (selector: string) => selector === ':focus-visible',
  isConnected: true,
  getBoundingClientRect: () => ({ top: 1, left: 290, right: 310, bottom: 21, width: 20, height: 20 }),
} }

function draw(over: Partial<TooltipProps> = {}, owner = renderer) {
  const tree = owner.render(() => Tooltip({ children: trigger, content: '打开', ...over }))
  const button = findElement<Record<string, (e: typeof event) => void>>(tree, (node) => node.type === 'button')!
  const tip = findElement<{ children: ReactNode; className: string }>(tree, (node) => node.props.role === 'tooltip')
  return { tree, button, tip }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 180 }))
  vi.stubGlobal('document', { body: {} })
  renderer = createHookRenderer()
})

afterEach(() => {
  renderer.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each(['engineering-light', 'control-dark'] as const)('uses shared %s tokens, flips, clamps and removes the portal', (theme) => {
  const css = readFileSync(new URL('./tooltip.css', import.meta.url), 'utf8')
  expect(css).toContain('.hmi-tooltip')
  for (const token of ['--hmi-text-primary', '--hmi-surface'] as const) {
    expect(css).toContain(`var(${token})`)
    expect(themes[theme][token]).toBeTruthy()
  }
  draw().button.props.onPointerEnter(event)
  expect(draw().tip).toBeUndefined()
  vi.runAllTimers()
  const { tip, button } = draw({ className: 'extra' })
  expect(tip?.props).toMatchObject({ children: '打开', className: 'hmi-tooltip extra' })
  expect(button.props['aria-describedby']).toBe('previous tip')
  expect(createPortal).toHaveBeenCalledWith(expect.anything(), document.body)
  const floating = { style: {}, getBoundingClientRect: () => ({ width: 100, height: 26 }) }
  const withRef = tip as unknown as { ref: (element: typeof floating) => void }
  withRef.ref(floating)
  expect(floating.style).toEqual({ left: '212px', top: '29px' })
  button.props.onPointerLeave(event)
  expect(draw().tip).toBeUndefined()
  expect(draw().button.props['aria-describedby']).toBe('previous')
})

it.each([undefined, null, '', '  \t\n ', false])('returns the original element without a tooltip for %j', (content) => {
  expect(draw({ content }).tree).toBe(trigger)
  expect(draw({ disabled: true }).tree).toBe(trigger)
  expect(createPortal).not.toHaveBeenCalled()
})

it('cancels delayed hover on rapid leave, pointer press, disabling and unmount', () => {
  for (const stop of ['onPointerLeave', 'onPointerDown', 'onBlur']) {
    const { button } = draw()
    button.props.onPointerEnter(event)
    vi.advanceTimersByTime(50)
    button.props[stop](event)
    vi.runAllTimers()
    expect(draw().tip).toBeUndefined()
  }
  draw().button.props.onPointerEnter(event)
  draw({ children: <button disabled /> })
  expect(vi.getTimerCount()).toBe(0)
  draw().button.props.onPointerEnter(event)
  renderer.unmount()
  expect(vi.getTimerCount()).toBe(0)
  expect(createPortal).not.toHaveBeenCalled()
})

it('updates a visible message and never resurrects it after a blank, disabled or clicked trigger', () => {
  for (const over of [{ content: ' ' }, { disabled: true }, { children: <button disabled /> }]) {
    draw().button.props.onPointerEnter(event)
    vi.runAllTimers()
    expect(draw({ content: '关闭' }).tip?.props.children).toBe('关闭')
    expect(draw(over).tip).toBeUndefined()
    expect(draw().tip).toBeUndefined()
  }
  const onPointerDown = vi.fn()
  draw().button.props.onPointerEnter(event)
  vi.runAllTimers()
  draw({ children: <button onPointerDown={onPointerDown} /> }).button.props.onPointerDown(event)
  expect(onPointerDown).toHaveBeenCalledOnce()
  expect(draw().tip).toBeUndefined()
})

it.each(['scroll', 'resize', 'blur', 'keydown'])('dismisses both pending and visible tooltips on window %s', (type) => {
  for (const visible of [false, true]) {
    draw().button.props.onFocus(event)
    if (visible) {
      vi.runAllTimers()
      expect(draw().tip).toBeDefined()
    }
    window.dispatchEvent(Object.assign(new Event(type), { key: 'Escape' }))
    vi.runAllTimers()
    expect(draw().tip).toBeUndefined()
  }
})

it('keeps the first Escape inside an open hint, including when focus is elsewhere', () => {
  const hint = () => draw({ mode: 'hint' })
  for (const start of ['onPointerEnter', 'onFocus']) {
    hint().button.props[start](event)
    if (start === 'onPointerEnter') vi.runAllTimers()
    expect(hint().button.props['aria-describedby']).toBe('previous tip')
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    const stop = vi.spyOn(escape, 'stopPropagation')
    window.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(stop).toHaveBeenCalledOnce()
    expect(hint().tip).toBeUndefined()
    expect(hint().button.props['aria-describedby']).toBe('previous')
    expect(window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))).toBe(true)
  }
  draw().button.props.onFocus(event)
  vi.runAllTimers()
  expect(window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))).toBe(true)
  expect(draw().tip).toBeUndefined()
})

it('toggles a hint on taps and dismisses it on outside press, leave or blur without changing ordinary tooltips', () => {
  const hint = () => draw({ mode: 'hint' })
  const touch = { ...event, pointerType: 'touch' }
  const tap = () => {
    const { button } = hint()
    button.props.onPointerEnter(touch)
    button.props.onPointerDown(touch)
    button.props.onPointerLeave(touch)
    button.props.onClick(touch)
  }
  tap()
  expect(hint().tip).toBeDefined()
  tap()
  expect(hint().tip).toBeUndefined()
  tap()
  window.dispatchEvent(new Event('pointerdown'))
  expect(hint().tip).toBeUndefined()
  hint().button.props.onFocus(event)
  hint().button.props.onBlur(event)
  expect(hint().tip).toBeUndefined()
  hint().button.props.onPointerEnter(event)
  vi.runAllTimers()
  hint().button.props.onPointerLeave(event)
  expect(hint().tip).toBeUndefined()
  draw().button.props.onClick(touch)
  vi.runAllTimers()
  expect(draw().tip).toBeUndefined()
})

it('opens a hint in the native dialog top layer and fits it above a bottom-right trigger', () => {
  const dialog = {}
  const currentTarget = {
    ...event.currentTarget, closest: () => dialog,
    getBoundingClientRect: () => ({ top: 155, left: 290, right: 310, bottom: 175, width: 20, height: 20 }),
  }
  draw({ mode: 'hint' }).button.props.onFocus({ currentTarget })
  const { tip } = draw({ mode: 'hint' })
  expect(createPortal).toHaveBeenCalledWith(expect.anything(), dialog)
  const floating = {
    style: {}, popover: '', matches: () => false, showPopover: vi.fn(),
    getBoundingClientRect: () => ({ width: 290, height: 70 }),
  }
  const withRef = tip as unknown as { ref: (element: typeof floating) => void }
  withRef.ref(floating)
  expect(floating.popover).toBe('manual')
  expect(floating.showPopover).toHaveBeenCalledOnce()
  expect(floating.style).toEqual({ left: '22px', top: '77px' })
})

it('opens only the latest section hint across keyboard focus and delayed hover', () => {
  const other = createHookRenderer()
  const basic = () => draw({ mode: 'hint', content: '基础信息' })
  const address = () => draw({ mode: 'hint', content: '通信地址' }, other)
  try {
    basic().button.props.onFocus(event)
    expect(basic().tip?.props.children).toBe('基础信息')
    address().button.props.onPointerEnter(event)
    vi.runAllTimers()
    expect(address().tip?.props.children).toBe('通信地址')
    expect(basic().tip).toBeUndefined()
    address().button.props.onPointerLeave(event)
    address().button.props.onPointerEnter(event)
    basic().button.props.onFocus(event)
    vi.runAllTimers()
    expect(basic().tip?.props.children).toBe('基础信息')
    expect(address().tip).toBeUndefined()
  } finally {
    other.unmount()
  }
})

it('keeps keyboard hints through the scroll caused by Tab, then closes when the button moves', () => {
  let top = 80
  const currentTarget = {
    ...event.currentTarget,
    getBoundingClientRect: () => ({ ...event.currentTarget.getBoundingClientRect(), top }),
  }
  const hint = () => draw({ mode: 'hint' })
  hint().button.props.onFocus({ currentTarget })
  window.dispatchEvent(new Event('scroll'))
  expect(hint().tip).toBeDefined()
  top -= 30
  window.dispatchEvent(new Event('scroll'))
  expect(hint().tip).toBeUndefined()
})

it('migrates simulator buttons on mount and cancels delayed hover when one becomes disabled', () => {
  class Button {
    title = '切换布尔值'
    disabled = false
    isConnected = true
    dataset: Record<string, string> = {}
    matches() { return this.disabled }
    closest() { return this }
    hasAttribute(name: string) { return name === 'title' && !!this.title }
    setAttribute = vi.fn()
    removeAttribute() { this.title = '' }
    getAttribute() { return this.dataset.hmiTip }
  }
  const button = new Button()
  const container = { querySelectorAll: () => [button], contains: () => true }
  let changed!: (events: object[]) => void
  vi.stubGlobal('HTMLButtonElement', Button)
  vi.stubGlobal('Element', Button)
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: typeof changed) { changed = callback }
    observe() {}
    disconnect() {}
  })
  const render = () => renderer.render(() => ButtonTitleTooltips({ children: trigger }), (tree) => {
    const { ref } = tree as unknown as { ref: { current: typeof container } }
    ref.current = container
  })
  const first = render()
  expect(button.title).toBe('')
  expect(button.setAttribute).toHaveBeenCalledWith('aria-description', '切换布尔值')
  first.props.onPointerOver({ target: button })
  vi.runAllTimers()
  expect(findElement<{ children: ReactNode }>(render(), (node) => node.props.role === 'tooltip')?.props.children)
    .toBe('切换布尔值')
  first.props.onPointerDown()
  first.props.onPointerOver({ target: button })
  button.disabled = true
  changed([{ target: button, addedNodes: [] }])
  expect(vi.getTimerCount()).toBe(0)
  expect(findElement(render(), (node) => node.props.role === 'tooltip')).toBeUndefined()
})
