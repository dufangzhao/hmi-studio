import { Snapline } from '@antv/x6'
import type { Graph, Node } from '@antv/x6'
import { forwardRef, useImperativeHandle, useState } from 'react'
import type { Point } from '../contracts'
import { moveSelectedPeers } from './selectionEditing'
import { editableNodes, groupOf } from './selectionGroups'
import { computeSmartGuides, GUIDE_TOLERANCE } from './smartGuides'
import type { GuideBox, GuideLine } from './smartGuides'

interface OverlayFrame {
  group?: GuideBox
  lines: GuideLine[]
  matrix: Pick<DOMMatrix, 'a' | 'd' | 'e' | 'f'>
}

export interface OverlayHandle {
  show(frame: OverlayFrame | null): void
}

// Only this small overlay rerenders on pointer movement. Strokes and text
// keep their screen size even at the smallest zoom level.
export const SmartGuidesOverlay = forwardRef<OverlayHandle>(function SmartGuidesOverlay(_, ref) {
  const [frame, show] = useState<OverlayFrame | null>(null)
  useImperativeHandle(ref, () => ({ show }), [])
  return frame ? <GuideDrawing {...frame} /> : null
})

export function GuideDrawing(frame: OverlayFrame) {
  const { group, lines, matrix: { a, d, e, f } } = frame
  const x = (value: number) => value * a + e
  const y = (value: number) => value * d + f
  return (
    <svg className="hmi-smart-guides" aria-hidden="true">
      {group && <rect data-group-context="true" x={x(group.x) - 8} y={y(group.y) - 8}
        width={group.width * a + 16} height={group.height * d + 16} rx={8} />}
      {lines.map(({ from, to, distance, equal }, i) => {
        const x1 = x(from.x)
        const y1 = y(from.y)
        const x2 = x(to.x)
        const y2 = y(to.y)
        if (distance === undefined) return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />
        const text = `${+distance.toFixed(1)} px`
        const width = text.length * 7 + 12
        const horizontal = y1 === y2
        const cx = (x1 + x2) / 2 + (horizontal ? 0 : width / 2 + 5)
        const cy = (y1 + y2) / 2 - (horizontal ? 14 : 0)
        return <g key={i} data-equal-spacing={equal}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} />
          <path d={horizontal
            ? `M${x1},${y1 - 4}v8 M${x2},${y2 - 4}v8`
            : `M${x1 - 4},${y1}h8 M${x2 - 4},${y2}h8`} />
          <rect x={cx - width / 2} y={cy - 9} width={width} height={18} rx={9} />
          <text x={cx} y={cy} dominantBaseline="central" textAnchor="middle">{text}</text>
        </g>
      })}
    </svg>
  )
}

function referenceBoxes(graph: Graph) {
  return graph.getNodes().filter((node) => !graph.isSelected(node))
    .map((node) => node.getBBox().bbox(node.getAngle()))
}

/** X6 moves the grabbed node to the grid before each node:moving event.
 * Apply the correction there, then move peers and internal bends once by
 * the net distance since the last frame, inside X6's existing mouse batch. */
export function startSelectionDrag(graph: Graph, node: Node) {
  if (!graph.isSelected(node)) graph.resetSelection(node)
  const nodes = editableNodes(graph.getSelectedCells().filter((cell) => cell.isNode()))
  const box = graph.getCellsBBox(nodes)
  if (!box || !nodes.includes(node)) return
  const references = referenceBoxes(graph)
  const edges = graph.getEdges()
  const start = node.getPosition()
  let last: Point = start
  return (snap: boolean) => {
    const current = node.getPosition()
    const bounds = {
      x: box.x + current.x - start.x, y: box.y + current.y - start.y,
      width: box.width, height: box.height,
    }
    const guides = snap ? computeSmartGuides(bounds, references) : undefined
    if (guides) node.translate(guides.delta.x, guides.delta.y)
    const final = node.getPosition()
    const dx = final.x - last.x
    const dy = final.y - last.y
    if (dx || dy) moveSelectedPeers(nodes, edges, node, dx, dy)
    last = final
    return guides?.lines ?? []
  }
}

export function bindSmartGuides(graph: Graph, show: OverlayHandle['show'], signal: AbortSignal) {
  let groupId: string | undefined
  let lines: GuideLine[] = []
  let drag: ReturnType<typeof startSelectionDrag>
  let resizing = false
  let dismissed = false
  // Native movement would snap just the grabbed member a second time.
  graph.use(new Snapline({
    enabled: true, resizing: true, tolerance: GUIDE_TOLERANCE, sharp: true,
    filter: (node) => resizing && !dismissed && !graph.isSelected(node),
  }))
  const display = () => {
    if (signal.aborted) return
    const group = groupId ? graph.getCellsBBox(graph.getNodes().filter((node) => groupOf(node) === groupId)) : null
    show(group || lines.length ? { group: group ?? undefined, lines, matrix: graph.matrix() } : null)
  }
  const hide = () => {
    dismissed = true
    lines = []
    graph.hideSnapline()
    display()
  }
  const finish = () => {
    if (!drag && !resizing) return
    drag = undefined
    resizing = false
    hide()
  }
  graph.on('node:move', ({ node }) => {
    dismissed = false
    drag = startSelectionDrag(graph, node)
  })
  graph.on('node:moving', () => {
    if (!drag) return
    lines = drag(!dismissed && graph.isSnaplineEnabled())
    display()
  })
  graph.on('node:resize', () => {
    resizing = true
    dismissed = false
  })
  graph.on('node:resizing', ({ node }) => {
    if (!resizing || dismissed || !graph.isSnaplineEnabled()) return
    lines = computeSmartGuides(node.getBBox().bbox(node.getAngle()), referenceBoxes(graph), true).lines
    display()
  })
  graph.on('node:moved', finish)
  graph.on('node:resized', finish)
  graph.on('scale', display)
  graph.on('translate', display)
  graph.on('resize', display)
  graph.on('cell:change:*', ({ key }) => {
    if (groupId && !drag && !resizing && ['position', 'size', 'angle', 'data'].includes(String(key))) display()
  })
  graph.on('cell:removed', () => { if (groupId) display() })
  graph.on('cell:added', () => { if (groupId) display() })
  const doc = graph.container.ownerDocument
  doc.addEventListener('mouseup', finish, { capture: true, signal })
  doc.addEventListener('touchend', finish, { capture: true, signal })
  doc.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && (drag || resizing)) hide()
  }, { capture: true, signal })
  signal.addEventListener('abort', () => show(null), { once: true })
  return {
    hide,
    group(id?: string) {
      groupId = id
      display()
    },
  }
}
