import type { CellView, Graph, Model, Node } from '@antv/x6'
import type { ScreenJson } from '../contracts'
import { groupOf, locked } from './selectionGroups'
import { preserveOrder } from './serialization'

type LayerCommand = 'bringToFront' | 'sendToBack' | 'bringForward' | 'sendBackward'

function z(node: Node) {
  return node.getZIndex() ?? 0
}

function addedOrder(node: Node) {
  return node.getProp<number | undefined>('hmiOrder')
}

// X6 appends a remounted view after its peers at the same zIndex. Undoing a
// layer change or deletion should show the same stack as reopening the file.
export function bindLayerOrder(graph: Graph, screen: ScreenJson) {
  const order = new Map(screen.nodes.map(({ id }, i) => [id, i]))
  const rank = (node: Node) => order.get(node.id) ?? order.size + (addedOrder(node) ?? Infinity)
  const onMount = ({ view }: { view: CellView }) => {
    const node = view.cell
    if (!node.isNode()) return
    const index = rank(node)
    const container = view.container
    let before: Element = container
    // X6 separates layers with comment nodes. During a batch a neighbor's
    // zIndex can change before its view moves out of this layer.
    for (let sibling = container.previousSibling; sibling instanceof SVGElement; sibling = sibling.previousSibling) {
      const id = sibling.getAttribute('data-cell-id')
      const peer = id && graph.getCellById(id)
      if (!peer || !peer.isNode() || z(peer) !== z(node)) continue
      if (rank(peer) <= index) break
      before = sibling
    }
    if (before !== container) container.parentNode?.insertBefore(container, before)
  }
  graph.on('view:mounted', onMount)
  return () => graph.off('view:mounted', onMount)
}

// Work from back to front. Reversing the input handles both downward commands.
// Keep selected and unselected members in their original relative order.
function forward(order: Node[], selected: Set<Node>, toFront: boolean) {
  const others = order.filter((node) => !selected.has(node))
  const moved = order.filter((node) => selected.has(node))
  if (toFront) return [...others, ...moved]

  const last = new Map<string | Node, number>()
  const key = (node: Node) => groupOf(node) ?? node
  let below = 0
  for (const node of order) {
    if (!selected.has(node)) below++
    last.set(key(node), below)
  }
  const result: Node[] = []
  let cursor = 0
  for (const node of moved) {
    const adjacent = others[last.get(key(node))!]
    const slot = adjacent ? last.get(key(adjacent))! : others.length
    while (cursor < slot) result.push(others[cursor++])
    result.push(node)
  }
  return [...result, ...others.slice(cursor)]
}

export function reorderLayers(model: Model, screen: ScreenJson, nodes: Node[], command: LayerCommand) {
  const order = preserveOrder(screen.nodes, model.getNodes(), addedOrder)
  const ranks = new Map(order.map((node, i) => [node, i]))
  order.sort((a, b) => z(a) - z(b))
  const down = command === 'sendBackward' || command === 'sendToBack'
  const desired = forward(down ? [...order].reverse() : order, new Set(nodes),
    command === 'bringToFront' || command === 'sendToBack')
  if (down) desired.reverse()
  if (desired.every((node, i) => node === order[i])) return

  // Same z is valid only when the file orders the pair the same way.
  // Reserve space for each inversion before the next locked node.
  const gaps = desired.map((node, i) => i && ranks.get(node)! < ranks.get(desired[i - 1])! ? 1 : 0)
  const slots: number[] = []
  let ceiling = 2147483647
  for (let i = desired.length - 1; i >= 0; i--) {
    const node = desired[i]
    if (locked(node)) {
      if (z(node) > ceiling) return '锁定控件之间没有足够的图层，请先调整或解锁这些控件。'
      ceiling = z(node)
    }
    slots[i] = ceiling
    ceiling -= gaps[i]
  }
  if (ceiling < -2147483648) return '图层编号超出可用范围。'
  let floor = -2147483648
  for (let i = 0; i < desired.length; i++) {
    const node = desired[i]
    slots[i] = locked(node) ? z(node) : Math.min(slots[i], Math.max(floor + gaps[i], z(order[i])))
    floor = slots[i]
  }
  model.batchUpdate('layout', () => {
    desired.forEach((node, i) => {
      if (slots[i] !== z(node)) node.setZIndex(slots[i])
    })
  })
}
