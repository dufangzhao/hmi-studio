import type { Graph } from '@antv/x6'
import type { Point, ScreenNode, TagDefinition } from '../contracts'
import { getWidgetManifest, widgetDefaults } from '../core/widgetRegistry'
import { variableWidget } from '../editor/variableWidget'
import { newCellId } from './selectionEditing'
import { nodeToX6Cell } from './serialization'

type PlacementGraph = Pick<Graph, 'model' | 'clientToLocal' | 'container' | 'resetSelection'>

function buttonCenter(graph: PlacementGraph, width: number, height: number): Point {
  const rect = graph.container.getBoundingClientRect()
  const start = graph.clientToLocal({ x: rect.left, y: rect.top })
  const end = graph.clientToLocal({ x: rect.left + rect.width, y: rect.top + rect.height })
  const center = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  const limitX = Math.max(0, (end.x - start.x - width) / 2)
  const limitY = Math.max(0, (end.y - start.y - height) / 2)
  const occupied = graph.model.getNodes().map((node) => node.getBBox().bbox(node.getAngle()))

  // Try a few nearby positions, starting with the two closest rows.
  const offsets = [[0, 0]]
  for (let step = 1; step <= 3; step++) {
    const dx = Math.min(limitX, (width + 12) * step)
    const dy = Math.min(limitY, (height + 12) * step)
    offsets.push([0, dy], [0, -dy], [-dx, 0], [dx, 0], [-dx, dy], [dx, dy], [-dx, -dy], [dx, -dy])
  }
  // Keep small offsets available when whole rows or columns no longer fit.
  const insetX = Math.min(12, limitX)
  const insetY = !limitX && !limitY ? 12 : Math.min(12, limitY)
  offsets.push([insetX, insetY], [-insetX, -insetY], [-insetX, insetY], [insetX, -insetY])
  // If the viewport is crowded, prefer a staggered position with the least overlap.
  let best = center
  let least = Infinity
  for (const [dx, dy] of offsets) {
    const x = center.x + dx
    const y = center.y + dy
    let area = 0
    for (const box of occupied) {
      if (box.x === x - width / 2 && box.y === y - height / 2 && box.width === width && box.height === height) {
        area = Infinity
        break
      }
      const overlap = box.intersectsWithRect(x - width / 2, y - height / 2, width, height)
      if (overlap) area += overlap.width * overlap.height
    }
    if (area === 0) return { x, y }
    if (area < least) {
      best = { x, y }
      least = area
    }
  }
  return best
}

export function addVariableWidget(
  graph: PlacementGraph,
  tags: ReadonlyMap<string, TagDefinition> | undefined, tagId: string, client?: Point,
): string | undefined {
  if (graph.model.hasActiveBatch()) return
  const tag = tags?.get(tagId)
  if (!tag || tag.id !== tagId) return '已保存的点表中没有这个变量，请重新选择。'
  if (tag.access !== 'ro' && tag.access !== 'rw') return '该变量不可读取，无法添加显示控件。'
  const widget = variableWidget(tag)
  if (!widget.ok) return widget.reason
  const { widgetId, width, height, props, tagBindings } = widget
  const manifest = getWidgetManifest(widgetId)
  if (!manifest) return '未找到对应的显示控件。'

  const center = client ? graph.clientToLocal(client) : buttonCenter(graph, width, height)
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y)) return '请将变量拖到画布内。'
  const node: ScreenNode = {
    id: newCellId('n'), widgetId, width, height,
    x: center.x - width / 2, y: center.y - height / 2,
    props: { ...widgetDefaults(manifest), ...props }, tagBindings, zIndex: 1,
  }
  const added = graph.model.addNode(nodeToX6Cell(node, manifest, [], 'edit'))
  graph.resetSelection(added)
  graph.container.focus({ preventScroll: true })
}
