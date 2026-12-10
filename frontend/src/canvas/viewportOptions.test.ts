import { describe, expect, it, vi } from 'vitest'
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE, bindMiddleMousePan, viewportOptions } from './viewportOptions'

function createFakePanHost() {
  const classes = new Set<string>()
  const doc = new EventTarget()
  const win = new EventTarget()
  const container = Object.assign(new EventTarget(), {
    ownerDocument: Object.assign(doc, { defaultView: win }),
    classList: {
      add: (name: string) => { classes.add(name) },
      remove: (name: string) => { classes.delete(name) },
      contains: (name: string) => classes.has(name),
    },
  })
  return { container: container as unknown as HTMLElement, doc, win, classes }
}

function mouseEvent(type: string, init: { button?: number; buttons?: number; clientX?: number; clientY?: number }) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  return Object.assign(event, { button: 0, buttons: 0, clientX: 0, clientY: 0, ...init })
}

describe('viewportOptions', () => {
  it('enables direct cursor-centered wheel zoom and delegates panning to middle mouse', () => {
    const options = viewportOptions(false, 'run')
    expect(options.panning).toBe(false)
    expect(options.clickThreshold).toBe(5)
    expect(options.scaling).toEqual({ min: CANVAS_MIN_SCALE, max: CANVAS_MAX_SCALE })
    expect(options.mousewheel).toMatchObject({
      enabled: true,
      modifiers: null,
      factor: 1.1,
      minScale: CANVAS_MIN_SCALE,
      maxScale: CANVAS_MAX_SCALE,
      zoomAtMousePosition: true,
    })
    const wheel = options.mousewheel as { guard?: (e: WheelEvent) => boolean }
    expect(wheel.guard?.({ deltaY: -120 } as WheelEvent)).toBe(true)
    expect(wheel.guard?.({ deltaY: 0 } as WheelEvent)).toBe(false)
  })

  it('uses clickThreshold 0 in edit mode so fast rubberband drags do not trigger blank click', () => {
    expect(viewportOptions(false, 'edit').clickThreshold).toBe(0)
  })

  it('leaves wheel and drag gestures to the host in embed mode', () => {
    expect(viewportOptions(true, 'run')).toMatchObject({ mousewheel: false, panning: false })
  })
})

describe('bindMiddleMousePan', () => {
  it('pans on middle-button drag, prevents browser autoscroll, ignores left button, and handles release outside window', () => {
    const { container, doc, win, classes } = createFakePanHost()
    const translateBy = vi.fn()
    const controller = new AbortController()
    bindMiddleMousePan(container, { translateBy }, controller.signal)

    // Left button must not be intercepted (reserved for rubberband box selection / node drag).
    const leftDown = mouseEvent('mousedown', { button: 0, buttons: 1, clientX: 10, clientY: 10 })
    container.dispatchEvent(leftDown)
    expect(leftDown.defaultPrevented).toBe(false)
    expect(classes.has('hmi-canvas-panning')).toBe(false)

    // Middle button captures, blocks autoscroll, and pans on mousemove.
    const midDown = mouseEvent('mousedown', { button: 1, buttons: 4, clientX: 100, clientY: 200 })
    const stopPropagation = vi.spyOn(midDown, 'stopPropagation')
    container.dispatchEvent(midDown)
    expect(midDown.defaultPrevented).toBe(true)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(classes.has('hmi-canvas-panning')).toBe(true)

    doc.dispatchEvent(mouseEvent('mousemove', { buttons: 4, clientX: 135, clientY: 180 }))
    expect(translateBy).toHaveBeenCalledWith(35, -20)

    win.dispatchEvent(mouseEvent('mouseup', { button: 1 }))
    expect(classes.has('hmi-canvas-panning')).toBe(false)

    doc.dispatchEvent(mouseEvent('mousemove', { buttons: 0, clientX: 200, clientY: 200 }))
    expect(translateBy).toHaveBeenCalledTimes(1)

    // Releasing middle button outside the browser window clears panning on next mousemove.
    container.dispatchEvent(mouseEvent('mousedown', { button: 1, buttons: 4, clientX: 50, clientY: 50 }))
    expect(classes.has('hmi-canvas-panning')).toBe(true)
    doc.dispatchEvent(mouseEvent('mousemove', { buttons: 0, clientX: 80, clientY: 80 }))
    expect(classes.has('hmi-canvas-panning')).toBe(false)
    expect(translateBy).toHaveBeenCalledTimes(1)

    // Auxclick on middle button is prevented.
    const aux = mouseEvent('auxclick', { button: 1 })
    container.dispatchEvent(aux)
    expect(aux.defaultPrevented).toBe(true)

    controller.abort()
  })
})
