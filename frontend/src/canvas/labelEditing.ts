import type { Graph, Node } from '@antv/x6'
import type { Point, ScreenNode } from '../contracts'
import { dragLabelPatch, patchLabelProps, readEditableLabel } from '../core/editableLabels'
import type { LabelPatch } from '../core/editableLabels'

const marker = '[data-label-key]'
const selectedMarker = 'data-label-selected'
const dragX = '--hmi-label-drag-x'
const dragY = '--hmi-label-drag-y'

interface Target {
  node: Node
  key: string
}

interface Drag {
  target: Target
  label: HTMLElement
  pointerId: number
  startClient: Point
  start: Point
  client: Point
  moved: boolean
  delta: Point
}

interface Editor {
  target: Target
  input: HTMLInputElement | HTMLTextAreaElement
  initialValue: string
  composing: boolean
}

function position(event: PointerEvent): Point {
  return { x: event.clientX, y: event.clientY }
}

function consume(event: Event): void {
  event.preventDefault()
  event.stopPropagation()
}

export function bindLabelEditing(
  host: HTMLElement,
  surface: HTMLElement,
  graph: Graph,
  signal: AbortSignal,
  available: () => boolean,
  publish: () => void,
) {
  const doc = surface.ownerDocument
  const win = doc.defaultView!
  const capture = { capture: true, signal }
  let selected: Target | undefined
  let highlighted: HTMLElement | undefined
  let drag: Drag | undefined
  let editor: Editor | undefined

  function read(target: Target) {
    if (!available() || graph.getCellById(target.node.id) !== target.node) return undefined
    const node = target.node.getData<ScreenNode | undefined>()
    return node && !node.locked ? readEditableLabel(node, target.key) : undefined
  }

  function hit(target: EventTarget | null, allowGrouped = false) {
    if (!(target instanceof Element)) return undefined
    const label = target.closest<HTMLElement>(marker)
    const key = label?.getAttribute('data-label-key')
    const view = label?.closest('.x6-node[data-cell-id]')
    const id = view?.getAttribute('data-cell-id')
    const node = id ? graph.getCellById(id) : undefined
    if (!label || !key || !node?.isNode() || !surface.contains(label)) return undefined
    const hitTarget = { node, key }
    const editable = read(hitTarget)
    // Group members keep whole-group click selection; only double-click edits their label.
    if (!editable || (!allowGrouped && node.getData<ScreenNode | undefined>()?.groupId)) return undefined
    return { target: hitTarget, label, editable }
  }

  function locate(target: Target): HTMLElement | undefined {
    const view = graph.findViewByCell(target.node)?.container
    return Array.from(view?.querySelectorAll<HTMLElement>(marker) ?? [])
      .find((element) => element.getAttribute('data-label-key') === target.key)
  }

  function updatePresentation(): void {
    const label = selected ? locate(selected) : undefined
    if (highlighted !== label) {
      highlighted?.removeAttribute(selectedMarker)
      label?.setAttribute(selectedMarker, '')
      highlighted = label
    }
    if (drag && label && drag.label !== label) {
      drag.label.style.removeProperty(dragX)
      drag.label.style.removeProperty(dragY)
      drag.label = label
      updateDrag()
    }
    if (!editor) return
    const anchor = selected?.node === editor.target.node && selected.key === editor.target.key
      ? label : locate(editor.target)
    if (!anchor) {
      finishEditor(false)
      return
    }
    const rect = anchor.getBoundingClientRect()
    const bounds = host.getBoundingClientRect()
    const { sx } = graph.scale()
    const style = win.getComputedStyle(anchor)
    Object.assign(editor.input.style, {
      left: `${rect.left - bounds.left}px`,
      top: `${rect.top - bounds.top}px`,
      width: `${Math.max(64, rect.width)}px`,
      height: `${Math.max(21, rect.height)}px`,
      fontFamily: style.fontFamily,
      fontSize: `${Math.max(11, Number.parseFloat(style.fontSize) * sx)}px`,
      fontWeight: style.fontWeight,
    })
  }

  function commit(target: Target, patch: LabelPatch): void {
    if (!read(target)) return
    const node = target.node.getData<ScreenNode>()
    const props = patchLabelProps(node, target.key, patch)
    if (props === node.props) return
    graph.batchUpdate('update-label', () => target.node.replaceData({ ...node, props }))
  }

  function finishDrag(save: boolean): void {
    const current = drag
    if (!current) return
    drag = undefined
    current.label.style.removeProperty(dragX)
    current.label.style.removeProperty(dragY)
    if (surface.hasPointerCapture?.(current.pointerId)) surface.releasePointerCapture(current.pointerId)
    if (!save || !current.moved) return
    const style = read(current.target)?.style
    if (!style) return
    commit(current.target, dragLabelPatch(style, current.delta))
  }

  function finishEditor(save: boolean): void {
    const current = editor
    if (!current) return
    editor = undefined
    current.input.remove()
    if (save && current.input.value !== current.initialValue) commit(current.target, { text: current.input.value })
  }

  function cancelInteraction(): void {
    finishDrag(false)
    finishEditor(false)
  }

  function clear(restoreNode = false): void {
    cancelInteraction()
    if (!selected) return
    const { node } = selected
    selected = undefined
    if (restoreNode && graph.getCellById(node.id) === node) graph.resetSelection(node)
    updatePresentation()
    publish()
  }

  function select(target: Target): void {
    if (selected?.node === target.node && selected.key === target.key) return
    selected = target
    graph.cleanSelection()
    updatePresentation()
    publish()
  }

  function updateDrag(): void {
    if (!drag?.moved) return
    const current = graph.clientToLocal(drag.client)
    const x = current.x - drag.start.x
    const y = current.y - drag.start.y
    // The tag's CSS axes turn with the widget.
    const a = drag.target.node.getAngle() * Math.PI / 180
    drag.delta = { x: x * Math.cos(a) + y * Math.sin(a), y: y * Math.cos(a) - x * Math.sin(a) }
    drag.label.style.setProperty(dragX, `${drag.delta.x}px`)
    drag.label.style.setProperty(dragY, `${drag.delta.y}px`)
  }

  function move(event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return
    if (event.type === 'pointermove' && (event.buttons & 1) === 0) {
      finishDrag(false)
      return
    }
    drag.client = position(event)
    if (!drag.moved && Math.hypot(drag.client.x - drag.startClient.x, drag.client.y - drag.startClient.y) >= 4) {
      drag.moved = true
      // Keep native click/dblclick targets for taps. Actual drags capture on the
      // stable surface because a widget can replace its rendered label mid-drag.
      if (event.isTrusted && event.type === 'pointermove') surface.setPointerCapture?.(event.pointerId)
    }
    updateDrag()
  }

  function openEditor(target: Target, text: string, multiline: boolean): void {
    cancelInteraction()
    const input = doc.createElement(multiline || /[\r\n]/.test(text) ? 'textarea' : 'input')
    input.className = 'hmi-canvas__label-editor'
    input.setAttribute('aria-label', read(target)?.kind === 'value' ? '编辑读数说明' : '编辑标签文字')
    input.value = text
    const current = { target, input, initialValue: input.value, composing: false }
    editor = current
    input.addEventListener('compositionstart', () => { current.composing = true })
    input.addEventListener('compositionend', () => {
      current.composing = false
      if (doc.activeElement !== input && editor === current) finishEditor(true)
    })
    input.addEventListener('blur', () => {
      if (editor === current && !current.composing) finishEditor(true)
    })
    input.onkeydown = (event) => {
      if (event.isComposing || current.composing || event.keyCode === 229) return
      if (event.key !== 'Escape' && event.key !== 'Enter') return
      if (event.key === 'Enter' && multiline && event.shiftKey) return
      consume(event)
      finishEditor(event.key === 'Enter')
      surface.focus({ preventScroll: true })
    }
    host.appendChild(input)
    updatePresentation()
    input.focus({ preventScroll: true })
    input.select()
  }

  surface.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary || drag) return
    const result = hit(event.target)
    // Finish the previous text before starting any new selection.
    if (editor) {
      if (!editor.composing) finishEditor(true)
      else editor.input.blur()
      if (editor) {
        consume(event)
        return
      }
    }
    if (!result || result.editable.kind === 'text' || event.ctrlKey || event.metaKey) {
      clear()
      return
    }
    consume(event)
    surface.focus({ preventScroll: true })
    select(result.target)
    const point = position(event)
    drag = {
      target: result.target, label: result.label, pointerId: event.pointerId,
      startClient: point, client: point, start: graph.clientToLocal(point),
      moved: false, delta: { x: 0, y: 0 },
    }
  }, capture)
  // X6 registers mouse/touch listeners in addition to the browser's pointer events.
  surface.addEventListener('mousedown', (event) => {
    if (event.button === 0 && drag) consume(event)
  }, capture)
  surface.addEventListener('touchstart', (event) => {
    if (drag) consume(event)
  }, { ...capture, passive: false })
  surface.addEventListener('click', (event) => {
    const result = hit(event.target)
    if (result && result.editable.kind !== 'text') consume(event)
  }, capture)
  surface.addEventListener('dblclick', (event) => {
    if (event.ctrlKey || event.metaKey) return
    const result = event.button === 0 ? hit(event.target, true) : undefined
    if (!result) return
    consume(event)
    if (result.editable.kind !== 'text') select(result.target)
    else graph.resetSelection(result.target.node)
    openEditor(result.target, result.editable.text, result.editable.kind === 'text')
  }, capture)
  win.addEventListener('pointermove', move, capture)
  win.addEventListener('pointerup', (event) => {
    if (drag?.pointerId !== event.pointerId || event.button !== 0) return
    move(event)
    finishDrag(true)
  }, capture)
  const cancelPointer = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) finishDrag(false)
  }
  win.addEventListener('pointercancel', cancelPointer, capture)
  surface.addEventListener('lostpointercapture', (event) => {
    if (event.target === surface) cancelPointer(event)
  }, capture)
  win.addEventListener('blur', () => finishDrag(false), { signal })
  surface.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !selected) return
    consume(event)
    clear()
  }, capture)

  const refresh = () => {
    updateDrag()
    updatePresentation()
  }
  const observer = new MutationObserver(updatePresentation)
  observer.observe(surface, { childList: true, subtree: true })
  graph.on('scale', refresh)
  graph.on('translate', refresh)
  graph.on('resize', refresh)
  graph.on('cell:removed', ({ cell }) => {
    if (cell === selected?.node) clear()
    if (cell === editor?.target.node) finishEditor(false)
  })
  graph.on('node:change:data', ({ node }) => {
    if (node === drag?.target.node) finishDrag(false)
    if (node === editor?.target.node) finishEditor(false)
    if (selected?.node === node && !read(selected)) clear()
  })
  signal.addEventListener('abort', () => {
    observer.disconnect()
    clear()
  }, { once: true })

  return {
    get selected() { return selected },
    get editing() { return editor !== undefined },
    clear,
    cancelInteraction,
    flushEditor() {
      if (editor?.composing || drag?.moved) return false
      finishEditor(true)
      return true
    },
  }
}
