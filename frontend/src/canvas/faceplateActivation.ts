type Coordinates = Pick<MouseEvent, 'clientX' | 'clientY'>
type OpenFaceplate = (faceplateId: string, nodeId: string) => void

/** A click can focus a widget, but only a deliberate double click or
 * keyboard action can authorize a panel during that event's dispatch. */
export function createFaceplateActivation(notify: OpenFaceplate) {
  let press: {
    start: Coordinates
    widget: object | null
    blocked: boolean
    released: boolean
  } | undefined
  let previous: { widget: object | null; blocked: boolean } | undefined
  let authorized: Event | undefined

  function move({ clientX, clientY }: Coordinates) {
    if (press && !press.released && Math.hypot(clientX - press.start.clientX, clientY - press.start.clientY) > 5) {
      press.blocked = true
    }
  }

  function valid(widget: object | null) {
    return !press || (!press.blocked && press.widget === widget)
  }

  return {
    press(start: Coordinates, widget: object | null) {
      press = { start, widget, blocked: false, released: false }
      authorized = undefined
    },
    move,
    release(point: Coordinates, widget: object | null) {
      move(point)
      if (!press) return
      if (press.widget !== widget) press.blocked = true
      press.released = true
    },
    captureClick(event: MouseEvent, widget: object | null) {
      const badFirst = event.detail > 1 && previous && (previous.blocked || previous.widget !== widget)
      const blocked = event.button !== 0 || !valid(widget) || !!badFirst
      previous = { widget, blocked }
      press = undefined
      authorized = undefined
      return !blocked
    },
    captureDoubleClick(event: MouseEvent, widget: object) {
      const allowed = event.button === 0 && valid(widget) &&
        (!previous || (!previous.blocked && previous.widget === widget))
      previous = undefined
      press = undefined
      authorized = allowed ? event : undefined
      return allowed
    },
    captureContextMenu(event: MouseEvent, widget: object) {
      move(event)
      const allowed = valid(widget)
      authorized = previous = press = undefined
      return allowed
    },
    captureKey(event: KeyboardEvent) {
      const allowed = !event.repeat && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented &&
        !event.altKey && !event.metaKey && !event.ctrlKey && (event.key === 'Enter' || event.key === ' ')
      authorized = allowed ? event : undefined
      return allowed
    },
    open(faceplateId: string, nodeId: string) {
      if (!authorized?.eventPhase) return
      authorized = undefined
      notify(faceplateId, nodeId)
    },
  }
}
