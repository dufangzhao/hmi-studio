import type { Graph, GraphManual } from '@antv/x6'
import type { CanvasMode } from './serialization'

export const CANVAS_MIN_SCALE = 0.1
export const CANVAS_MAX_SCALE = 4

export function viewportOptions(
  embed: boolean,
  mode: CanvasMode = 'run',
): Pick<GraphManual, 'mousewheel' | 'panning' | 'clickThreshold' | 'scaling'> {
  return {
    mousewheel: embed
      ? false
      : {
          enabled: true,
          modifiers: null,
          factor: 1.1,
          minScale: CANVAS_MIN_SCALE,
          maxScale: CANVAS_MAX_SCALE,
          zoomAtMousePosition: true,
          guard: (event) => event.deltaY !== 0,
        },
    // Panning is handled uniformly via middle-button drag so left-button drag stays free for rubberband selection.
    panning: false,
    scaling: { min: CANVAS_MIN_SCALE, max: CANVAS_MAX_SCALE },
    clickThreshold: mode === 'edit' ? 0 : 5,
  }
}

export function bindMiddleMousePan(
  container: HTMLElement,
  graph: Pick<Graph, 'translateBy'>,
  signal: AbortSignal,
): void {
  const doc = container.ownerDocument
  const win = doc.defaultView ?? window
  let last: { x: number; y: number } | null = null

  const stop = () => {
    if (!last) return
    last = null
    container.classList.remove('hmi-canvas-panning')
  }

  container.addEventListener('mousedown', (event) => {
    if (event.button !== 1) return
    event.preventDefault()
    event.stopPropagation()
    last = { x: event.clientX, y: event.clientY }
    container.classList.add('hmi-canvas-panning')
  }, { capture: true, signal })

  container.addEventListener('auxclick', (event) => {
    if (event.button === 1) event.preventDefault()
  }, { capture: true, signal })

  doc.addEventListener('mousemove', (event) => {
    if (!last) return
    if (typeof event.buttons === 'number' && (event.buttons & 4) === 0) {
      stop()
      return
    }
    const dx = event.clientX - last.x
    const dy = event.clientY - last.y
    last = { x: event.clientX, y: event.clientY }
    if (dx !== 0 || dy !== 0) graph.translateBy(dx, dy)
  }, { capture: true, signal })

  win.addEventListener('mouseup', (event) => {
    if (event.button === 1) stop()
  }, { capture: true, signal })

  win.addEventListener('blur', stop, { signal })
  signal.addEventListener('abort', stop, { once: true })
}
