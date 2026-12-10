import { expect, it, vi } from 'vitest'
import { createFaceplateActivation } from './faceplateActivation'

const start = { clientX: 100, clientY: 100 }
const end = { clientX: 142, clientY: 116 }

function fixture() {
  const widget = new EventTarget()
  const notify = vi.fn()
  const activation = createFaceplateActivation(notify)

  function click(handler?: () => void) {
    const event = Object.assign(new Event('click'), { detail: 1 }) as MouseEvent
    widget.addEventListener('click', () => {
      activation.captureClick(event, widget)
      handler?.()
      activation.openFallback(event)
    }, { once: true })
    widget.dispatchEvent(event)
  }

  return { widget, notify, activation, click }
}

it('honors the widget request once when X6 has already offered a fallback', () => {
  const { widget, notify, activation, click } = fixture()
  activation.press(start, widget)
  activation.release(start, widget)
  activation.offerFallback(widget, 'default-panel', 'node')
  click(() => {
    activation.open('widget-panel', 'other-node')
    activation.open('widget-panel', 'other-node')
  })
  expect(notify.mock.calls).toEqual([['widget-panel', 'other-node']])

  activation.press(start, widget)
  activation.release(start, widget)
  activation.offerFallback(widget, 'default-panel', 'node')
  click()
  expect(notify.mock.calls).toEqual([['widget-panel', 'other-node'], ['default-panel', 'node']])
})

it.each(['one move', 'release only', 'move and return'])('suppresses the widget and fallback after a drag recorded by %s', (sequence) => {
  const { widget, notify, activation, click } = fixture()
  activation.press(start, widget)
  if (sequence !== 'release only') activation.move(end)
  activation.release(sequence === 'move and return' ? start : end, widget)
  activation.offerFallback(widget, 'default-panel', 'node')
  click(() => activation.open('widget-panel', 'node'))
  expect(notify).not.toHaveBeenCalled()
})

it.each(['Enter', ' '])('allows one keyboard activation with %j after a drag', (key) => {
  const { widget, notify, activation } = fixture()
  activation.press(start, widget)
  activation.release(end, widget)
  const event = Object.assign(new Event('keydown'), { key }) as KeyboardEvent
  widget.addEventListener('keydown', () => {
    activation.captureKey(event)
    activation.open('keyboard-panel', 'node')
    activation.open('keyboard-panel', 'node')
  }, { once: true })
  widget.dispatchEvent(event)
  expect(notify.mock.calls).toEqual([['keyboard-panel', 'node']])
})
