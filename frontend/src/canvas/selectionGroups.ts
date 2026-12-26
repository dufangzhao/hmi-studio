import type { Cell, Graph, Node } from '@antv/x6'
import type { Point, ScreenJson, ScreenNode } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import type { CanvasClipboard } from './selectionEditing'

export function locked(node: Node): boolean {
  return node.getData<ScreenNode | undefined>()?.locked === true
}

export function groupOf(node: Node) {
  return node.getData<ScreenNode | undefined>()?.groupId
}

export function resizable(node: Node) {
  return !!getWidgetManifest(node.getData<ScreenNode>().widgetId)?.resizable
}

export function selectionUnits(nodes: Node[]) {
  const units = new Map<string | Node, Node[]>()
  for (const node of nodes) {
    // A node ID and a group ID may be identical in an imported screen.
    const key = groupOf(node) ?? node
    const unit = units.get(key)
    if (unit) unit.push(node)
    else units.set(key, [node])
  }
  return [...units.values()]
}

export function selectionState(nodes: Node[]) {
  const selectionLocked = nodes.some(locked)
  const grouped = nodes.some(groupOf)
  return {
    selectedNodeIds: nodes.map(({ id }) => id),
    selectedNodeCount: nodes.length,
    selectionUnitCount: selectionUnits(nodes).length,
    selectionLocked,
    canGroup: !selectionLocked && !grouped && nodes.length >= 2,
    canUngroup: !selectionLocked && grouped,
    canResizeSelection: !selectionLocked && nodes.length > 0 && nodes.every(resizable),
  }
}

export function editableNodes(nodes: Node[]) {
  const blocked = new Set(nodes.filter(locked).map(groupOf).filter(Boolean))
  return nodes.filter((node) => !locked(node) && !blocked.has(groupOf(node)))
}

// Commands (especially Delete and Cut) must operate on the member visible
// in the inspector. Never change the persisted group ID to achieve that.
const isolatedMembers = new WeakSet<Node>()

export function expandGroups(nodes: Node[], all: Node[]) {
  if (nodes.length === 1 && isolatedMembers.has(nodes[0])) return nodes
  const groups = new Set(nodes.map(groupOf).filter(Boolean))
  if (!groups.size) return nodes
  const selected = new Set(nodes)
  return [...nodes, ...all.filter((node) => !selected.has(node) && groups.has(groupOf(node)))]
}

// X6 resets (click and rubber band) remove old cells with ui=true before adding
// the new ones. Ctrl/Cmd-click unselects just the clicked cell without that flag.
export function syncGroupSelection(
  graph: Pick<Graph, 'getNodes' | 'select' | 'unselect'>,
  selected: Cell[], toggledOff: Cell[] = [],
) {
  const nodes = selected.filter((cell) => cell.isNode())
  const removed = new Set(toggledOff.filter((cell) => cell.isNode()).map(groupOf).filter(Boolean))
  if (removed.size) {
    const peers = nodes.filter((node) => removed.has(groupOf(node)))
    if (peers.length) graph.unselect(peers)
    return
  }
  if (!nodes.some(groupOf)) return
  const missing = expandGroups(nodes, graph.getNodes()).slice(nodes.length)
  if (missing.length) graph.select(missing)
}

export interface GroupMemberFocus {
  groupId: string
  nodeId: string
}

type GroupGraph = Pick<Graph, 'getNodes' | 'resetSelection' | 'select' | 'unselect'>

export function createGroupFocus(graph: GroupGraph, notify: (info: GroupMemberFocus | null) => void) {
  let member: Node | undefined
  let isolatedGroupId: string | undefined
  let changing = false

  function clear() {
    if (!member) return
    isolatedMembers.delete(member)
    member = undefined
    isolatedGroupId = undefined
    notify(null)
  }

  function restoreSelection(ids: string[], focus: GroupMemberFocus | null) {
    if (focus) {
      const node = graph.getNodes().find((cell) => cell.id === focus.nodeId)
      if (node && groupOf(node) === focus.groupId) {
        const same = member === node && isolatedGroupId === focus.groupId
        if (!same && member) isolatedMembers.delete(member)
        member = node
        isolatedGroupId = focus.groupId
        isolatedMembers.add(node)
        // Keep the restored isolated member intact while X6 applies the saved selection.
        changing = true
        try {
          graph.resetSelection(ids, { batch: true })
        } finally {
          changing = false
        }
        if (!same) notify(focus)
        return
      }
    }
    clear()
    graph.resetSelection(ids, { batch: true })
  }

  function selectIsolatedGroupMember(nodeId: string) {
    const node = graph.getNodes().find((cell) => cell.id === nodeId)
    const groupId = node && groupOf(node)
    if (!node || !groupId) return
    if (member) isolatedMembers.delete(member)
    member = node
    isolatedGroupId = groupId
    isolatedMembers.add(node)
    // A reset can publish an intermediate selection while changing groups.
    changing = true
    try {
      graph.resetSelection(node, { batch: true })
    } finally {
      changing = false
    }
    notify({ nodeId, groupId })
    return node
  }

  function focusGroupMembers(groupId: string) {
    const nodes = graph.getNodes().filter((node) => groupOf(node) === groupId)
    if (!nodes.length) return
    clear()
    graph.resetSelection(nodes, { batch: true })
  }

  function sync(selected: Cell[], toggledOff: Cell[] = []) {
    if (changing) return
    if (member && selected.length === 1 && selected[0] === member && groupOf(member) === isolatedGroupId) return
    clear()
    syncGroupSelection(graph, selected, toggledOff)
  }

  return {
    selectIsolatedGroupMember, focusGroupMembers, sync, clear, restoreSelection,
    get groupId() { return isolatedGroupId },
    get memberFocus(): GroupMemberFocus | null {
      return member && isolatedGroupId ? { nodeId: member.id, groupId: isolatedGroupId } : null
    },
  }
}

export function rotatedBox(node: Pick<ScreenNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>) {
  const angle = node.rotation ?? 0
  if (!angle) return { left: node.x, top: node.y, right: node.x + node.width, bottom: node.y + node.height }
  const rad = (angle * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const cx = node.x + node.width / 2
  const cy = node.y + node.height / 2
  const halfW = (node.width * cos + node.height * sin) / 2
  const halfH = (node.width * sin + node.height * cos) / 2
  return { left: cx - halfW, top: cy - halfH, right: cx + halfW, bottom: cy + halfH }
}

/** Prepare a one-use copy for runSelectionCommand. Its paste increments
 * pastes before insertion, so -1 applies no additional diagonal offset. */
export function clipboardAt(
  fragment: NonNullable<CanvasClipboard['fragment']>,
  canvas: ScreenJson['canvas'],
  at: Point,
  snapToGrid = true,
): CanvasClipboard {
  const bounds = fragment.nodes.map((node) => rotatedBox(node))
  for (const edge of fragment.edges) {
    for (const { x, y } of edge.vertices ?? []) bounds.push({ left: x, top: y, right: x, bottom: y })
  }
  const union = bounds.reduce((a, b) => ({
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  }))
  const box = { x: union.left, y: union.top, width: union.right - union.left, height: union.bottom - union.top }
  const place = (center: number, size: number, limit: number) => {
    const raw = center - size / 2
    const aligned = snapToGrid ? Math.round(raw / canvas.gridSize) * canvas.gridSize : raw
    return Math.max(0, Math.min(aligned, limit - size))
  }
  const dx = place(at.x, box.width, canvas.width) - box.x
  const dy = place(at.y, box.height, canvas.height) - box.y
  const move = <T extends Point>(item: T) => ({ ...item, x: item.x + dx, y: item.y + dy })
  return {
    pastes: -1,
    fragment: {
      nodes: fragment.nodes.map(move),
      edges: fragment.edges.map((edge) => ({ ...edge, vertices: edge.vertices?.map(move) })),
    },
  }
}
