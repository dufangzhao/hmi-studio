type Coordinates = Pick<MouseEvent, 'clientX' | 'clientY'>
type OpenFaceplate = (faceplateId: string, nodeId: string) => void

export function createFaceplateActivation(notify: OpenFaceplate) {
  type Request = Parameters<OpenFaceplate>
  let press: {
    start: Coordinates
    widget: EventTarget
    blocked: boolean
    fallback?: Request
  } | undefined
  let activation: {
    event: Event
    blocked: boolean
    claimed: boolean
    fallback?: Request
  } | undefined

  function move({ clientX, clientY }: Coordinates): void {
    if (press && Math.hypot(clientX - press.start.clientX, clientY - press.start.clientY) > 5) {
      press.blocked = true
    }
  }

  function open(faceplateId: string, nodeId: string): void {
    if (activation?.event.eventPhase) {
      if (activation.blocked || activation.claimed) return
      activation.claimed = true
    }
    notify(faceplateId, nodeId)
  }

  return {
    press(start: Coordinates, widget: EventTarget | null) {
      press = widget ? { start, widget, blocked: false } : undefined
    },
    move,
    release(point: Coordinates, widget: EventTarget | null) {
      move(point)
      if (press && press.widget !== widget) press.blocked = true
    },
    offerFallback(widget: EventTarget, faceplateId: string, nodeId: string) {
      if (press?.widget === widget) press.fallback = [faceplateId, nodeId]
    },
    captureClick(event: MouseEvent, widget: EventTarget | null) {
      const mousePress = event.detail > 0 ? press : undefined
      press = undefined
      activation = {
        event,
        blocked: !!mousePress?.blocked,
        claimed: false,
        fallback: mousePress?.widget === widget ? mousePress.fallback : undefined,
      }
    },
    captureKey(event: KeyboardEvent) {
      activation = { event, blocked: false, claimed: false }
    },
    open,
    openFallback(event: MouseEvent) {
      if (activation?.event === event && activation.fallback) open(...activation.fallback)
    },
  }
}
