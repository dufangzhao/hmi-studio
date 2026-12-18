import type { Edge, Graph, Model, Node } from '@antv/x6'
import type { Point, ScreenJson, ScreenNode } from '../contracts'
import type { CanvasBatchPatch, LayoutCommand } from './selectionEditing'
import { expandGroups, locked, resizable, selectionUnits } from './selectionGroups'
import { reorderLayers } from './selectionLayers'

type Arrange = Exclude<LayoutCommand, 'group' | 'ungroup'>
type Axis = 'x' | 'y'
const epsilon = 1e-9
const invalidPosition = '移动后的坐标无效，请减小移动距离。'

function moveAndResize(
  model: Model,
  moves: Map<Node, Point>,
  size: Pick<CanvasBatchPatch, 'width' | 'height'> = {},
  locks: Map<Node, boolean> = new Map(),
) {
  const offsets = new Map<string, Point>()
  const resize = new Map<Node, { width: number; height: number }>()
  for (const [node, delta] of moves) {
    const pos = node.getPosition()
    if (!Number.isFinite(pos.x + delta.x) || !Number.isFinite(pos.y + delta.y)) return invalidPosition
    if (delta.x || delta.y) offsets.set(node.id, delta)
    const current = node.getSize()
    const { width = current.width, height = current.height } = size
    if (width !== current.width || height !== current.height) resize.set(node, { width, height })
  }
  if (!offsets.size && !resize.size && !locks.size) return

  // Only bends whose two ends make the same move travel with the nodes.
  const wires: { edge: Edge; delta: Point }[] = []
  for (const edge of model.getEdges()) {
    const source = offsets.get(edge.getSourceCellId())
    const target = offsets.get(edge.getTargetCellId())
    if (!source || !target || Math.abs(source.x - target.x) > epsilon || Math.abs(source.y - target.y) > epsilon) continue
    const vertices = edge.getVertices()
    if (!vertices.length) continue
    if (vertices.some(({ x, y }) => !Number.isFinite(x + source.x) || !Number.isFinite(y + source.y))) return invalidPosition
    wires.push({ edge, delta: source })
  }
  model.batchUpdate('layout', () => {
    for (const [node, nextLocked] of locks) {
      node.replaceData({ ...node.getData<ScreenNode>(), locked: nextLocked })
    }
    for (const [node, { x, y }] of moves) if (x || y) node.translate(x, y)
    for (const [node, { width, height }] of resize) node.resize(width, height)
    for (const { edge, delta } of wires) edge.translate(delta.x, delta.y)
  })
}

export function batchEditSelection(host: Pick<Graph, 'model' | 'getSelectedCells'>, patch: CanvasBatchPatch) {
  const { model } = host
  if (model.hasActiveBatch()) return
  const nodes = expandGroups(host.getSelectedCells().filter((cell) => cell.isNode()), model.getNodes())
  if (!nodes.length) return
  const { dx = 0, dy = 0, width, height, locked: nextLocked } = patch
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return '请填写有效的移动距离。'
  if (width !== undefined || height !== undefined) {
    if ([width, height].some((v) => v !== undefined && (!Number.isFinite(v) || v <= 0))) return '宽度和高度必须大于 0。'
  }
  // 几何修改继续拒绝含锁定节点的选区；仅批量切换锁定状态时允许选中并解锁已锁定节点。
  if (nextLocked === undefined && nodes.some(locked)) return '选区中有锁定的控件，请先取消选中。'
  const geometryNodes = nextLocked === undefined ? nodes : nodes.filter((node) => !locked(node))
  if ((width !== undefined || height !== undefined) && !geometryNodes.every(resizable)) {
    return '选区中有控件不能调整大小。'
  }
  const locks = new Map<Node, boolean>()
  if (nextLocked !== undefined) {
    for (const node of nodes) if (locked(node) !== nextLocked) locks.set(node, nextLocked)
  }
  const moves = new Map<Node, Point>(geometryNodes.map((node) => [node, { x: dx, y: dy }]))
  return moveAndResize(model, moves, patch, locks)
}

function interval(nodes: Node[], axis: Axis) {
  let start = Infinity
  let end = -Infinity
  for (const node of nodes) {
    const box = node.getBBox().bbox(node.getAngle())
    start = Math.min(start, box[axis])
    end = Math.max(end, box[axis] + (axis === 'x' ? box.width : box.height))
  }
  return { nodes, start, end }
}

export function layoutSelection(model: Model, screen: ScreenJson, nodes: Node[], command: Arrange) {
  if (command === 'bringToFront' || command === 'sendToBack' || command === 'bringForward' || command === 'sendBackward') {
    return reorderLayers(model, screen, nodes, command)
  }
  const axis = ['alignLeft', 'alignCenter', 'alignRight', 'distributeX'].includes(command) ? 'x' : 'y'
  const units = selectionUnits(nodes).map((unit) => interval(unit, axis))
  const moves = new Map<Node, Point>()
  const move = (unit: typeof units[number], distance: number) => {
    if (Math.abs(distance) < epsilon) return
    for (const node of unit.nodes) moves.set(node, { x: 0, y: 0, [axis]: distance })
  }
  if (command === 'distributeX' || command === 'distributeY') {
    if (units.length < 3) return
    units.sort((a, b) => a.start - b.start || a.end - b.end)
    const inner = units.slice(1, -1)
    const available = units[units.length - 1].start - units[0].end
    const gap = (available - inner.reduce((sum, unit) => sum + (unit.end - unit.start), 0)) / (units.length - 1)
    if (gap < -epsilon) return '两端的空白距离不足，请先拉开最外侧的控件。'
    let previous = units[0].end
    for (const unit of inner) {
      move(unit, previous + gap - unit.start)
      previous += gap + (unit.end - unit.start)
    }
  } else {
    if (units.length < 2) return
    const first = Math.min(...units.map(({ start }) => start))
    const last = Math.max(...units.map(({ end }) => end))
    for (const unit of units) {
      if (command === 'alignLeft' || command === 'alignTop') move(unit, first - unit.start)
      else if (command === 'alignRight' || command === 'alignBottom') move(unit, last - unit.end)
      else move(unit, (first - unit.start + (last - unit.end)) / 2)
    }
  }
  return moveAndResize(model, moves)
}
