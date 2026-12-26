import type { Cell, Edge, Graph, Node } from '@antv/x6'
import type { ScreenJson, ScreenNode } from '../contracts'
import { resolveBusbarPorts, widgetManifests } from '../core/widgetRegistry'
import { screenEdgeIdOf } from './applyScreenSnapshot'
import { editableNodes, expandGroups, groupOf, locked } from './selectionGroups'
import { layoutSelection } from './selectionLayout'
import { screenToX6Cells, x6ToScreenJson } from './serialization'
import type { HmiEdgeCell, HmiNodeCell } from './serialization'

export { locked }

export type LayoutCommand =
  | 'alignLeft' | 'alignCenter' | 'alignRight' | 'alignTop' | 'alignMiddle' | 'alignBottom'
  | 'distributeX' | 'distributeY'
  | 'bringToFront' | 'sendToBack' | 'bringForward' | 'sendBackward'
  | 'group' | 'ungroup'
export type CanvasCommand = 'selectAll' | 'clear' | 'copy' | 'cut' | 'paste' | 'duplicate' | 'delete' | LayoutCommand

export interface CanvasBatchPatch {
  dx?: number
  dy?: number
  width?: number
  height?: number
  locked?: boolean
}

type Fragment = Pick<ScreenJson, 'nodes' | 'edges'>

export interface CanvasClipboard {
  fragment?: Fragment
  pastes: number
}

interface SelectionHost {
  model: Graph['model']
  getSelectedCells(): Cell[]
  resetSelection(nodes: Node[], options: { batch: boolean }): void
  cleanSelection(): void
}

// getRandomValues also works on an HTTP intranet without crypto.randomUUID.
export function newCellId(prefix: 'n' | 'e' | 'g'): string {
  const bytes = crypto.getRandomValues(new Uint32Array(4))
  return `${prefix}-${Array.from(bytes, (value) => value.toString(16).padStart(8, '0')).join('')}`
}

function internal(edge: Edge, ids: Set<string>) {
  return ids.has(edge.getSourceCellId()) && ids.has(edge.getTargetCellId())
}

function copyFragment(screen: ScreenJson, nodes: Node[], edges: Edge[]): Fragment {
  // Read current geometry from the model. Cell data alone can still have pre-drag coordinates.
  const draft = x6ToScreenJson(screen, {
    nodes: nodes.map((node) => node.toJSON() as HmiNodeCell),
    edges: edges.map((edge) => edge.toJSON() as HmiEdgeCell),
  })
  const originals = new Map(nodes.map((node) => [node.id, node]))
  for (const node of draft.nodes) {
    const manifest = widgetManifests.get(node.widgetId)
    if (!manifest?.dynamicPorts) continue
    // An external cable can be the only reason p6 exists. Fixed end ports do
    // not contribute to the branch count or the spacing of numbered ports.
    const original = originals.get(node.id)!.getPorts()
    const retained = resolveBusbarPorts(node, manifest, draft.edges)
    if (original.length > retained.length) {
      node.props.portCount = original.filter(port => /^p[1-9]\d*$/.test(port.id ?? '')).length
    }
  }
  return { nodes: draft.nodes, edges: draft.edges }
}

function insert(host: SelectionHost, screen: ScreenJson, fragment: Fragment, step: number) {
  const { model } = host
  const used = new Set([
    ...model.getCells().map(({ id }) => id), ...model.getEdges().map(screenEdgeIdOf),
    ...fragment.nodes.map(({ id }) => id), ...fragment.edges.map(({ id }) => id),
  ])
  for (const node of model.getNodes()) {
    const group = groupOf(node)
    if (group) used.add(group)
  }
  for (const node of fragment.nodes) if (node.groupId) used.add(node.groupId)
  const allocate = (prefix: 'n' | 'e' | 'g') => {
    let id = newCellId(prefix)
    while (used.has(id)) id = newCellId(prefix)
    used.add(id)
    return id
  }
  const { gridSize } = screen.canvas
  const offset = Math.max(1, Math.round(24 / gridSize)) * gridSize * step
  const ids = new Map(fragment.nodes.map(({ id }) => [id, allocate('n')]))
  const fragmentGroups = new Map<string, number>()
  const sourceGroups = new Map<string, Set<string>>()
  const addSourceGroup = (id: string, groupId: string | undefined) => {
    if (!groupId) return
    const members = sourceGroups.get(groupId) ?? new Set<string>()
    members.add(id)
    sourceGroups.set(groupId, members)
  }
  for (const node of model.getNodes()) addSourceGroup(node.id, groupOf(node))
  for (const node of screen.nodes) addSourceGroup(node.id, node.groupId)
  for (const { id, groupId } of fragment.nodes) {
    if (!groupId) continue
    fragmentGroups.set(groupId, (fragmentGroups.get(groupId) ?? 0) + 1)
    addSourceGroup(id, groupId)
  }
  const groups = new Map<string, string>()
  for (const { groupId } of fragment.nodes) {
    if (!groupId || groups.has(groupId)) continue
    // Copying one isolated member must not create a new one-member group.
    const copied = fragmentGroups.get(groupId) ?? 0
    const existing = sourceGroups.get(groupId)?.size ?? copied
    if (copied > 1 || existing <= 1) groups.set(groupId, allocate('g'))
  }
  const nodes = fragment.nodes.map((node) => {
    const { groupId: sourceGroupId, ...rest } = node
    const groupId = sourceGroupId ? groups.get(sourceGroupId) : undefined
    return {
      ...rest, id: ids.get(node.id)!, x: node.x + offset, y: node.y + offset,
      ...(groupId ? { groupId } : {}),
    }
  })
  const edges = fragment.edges.map((edge) => ({
    ...edge, id: allocate('e'),
    source: { ...edge.source, nodeId: ids.get(edge.source.nodeId)! },
    target: { ...edge.target, nodeId: ids.get(edge.target.nodeId)! },
    vertices: edge.vertices?.map(({ x, y }) => ({ x: x + offset, y: y + offset })),
  }))
  const cells = screenToX6Cells({ ...screen, nodes, edges }, widgetManifests, 'edit')
  model.batchUpdate('paste', () => {
    const added = cells.nodes.map((cell) => model.addNode(cell))
    cells.edges.forEach((cell) => model.addEdge(cell))
    host.resetSelection(added, { batch: true })
  })
}

/** A rejected cut leaves both the model and the previous clipboard intact. */
export function runSelectionCommand(
  host: SelectionHost, screen: ScreenJson, clipboard: CanvasClipboard, command: CanvasCommand,
): string | undefined {
  const { model } = host
  if (model.hasActiveBatch()) return
  if (command === 'clear') {
    host.cleanSelection()
    return
  }
  if (command === 'selectAll') {
    host.resetSelection(editableNodes(model.getNodes()), { batch: true })
    return
  }
  if (command === 'paste') {
    if (clipboard.fragment) insert(host, screen, clipboard.fragment, ++clipboard.pastes)
    return
  }

  const selected = host.getSelectedCells()
  if (!selected.length) return
  const nodes = expandGroups(selected.filter((cell) => cell.isNode()), model.getNodes())
  if (nodes.some(locked)) return '选区中有锁定的控件。请先取消选中或解锁这些控件。'
  if (!nodes.length) {
    if (command !== 'delete') return '请同时选中连线两端的控件。'
    host.cleanSelection()
    model.removeCells(selected)
    return
  }

  if (command === 'group' || command === 'ungroup') {
    const grouped = nodes.some(groupOf)
    if (command === 'group' && grouped) return '请先取消已有组合，再重新组合。'
    if (command === 'group' ? nodes.length < 2 : !grouped) return
    const groupId = command === 'group' ? newCellId('g') : undefined
    model.batchUpdate('layout', () => {
      for (const node of nodes) {
        const { groupId: previous, ...data } = node.getData<ScreenNode>()
        if (previous !== groupId) node.replaceData(groupId ? { ...data, groupId } : data)
      }
    })
    return
  }
  if (command !== 'delete' && command !== 'cut' && command !== 'copy' && command !== 'duplicate') {
    return layoutSelection(model, screen, nodes, command)
  }

  const ids = new Set(nodes.map(({ id }) => id))
  const edges = model.getEdges()
  const inside = edges.filter((edge) => internal(edge, ids))
  if (command === 'delete' || command === 'cut') {
    const crosses = edges.some((edge) => ids.has(edge.getSourceCellId()) !== ids.has(edge.getTargetCellId()))
    if (crosses || selected.some((cell) => cell.isEdge() && !internal(cell, ids))) {
      return '有连线通向选区外。请同时选中两端的控件，或先单独选中连线并删除。'
    }
    if (command === 'cut') {
      clipboard.fragment = copyFragment(screen, nodes, inside)
      clipboard.pastes = 0
    }
    // X6 removes connected edges implicitly. Remove them first so undo restores nodes before wires.
    host.cleanSelection()
    model.removeCells([...inside.reverse(), ...nodes.reverse()])
    return
  }
  const fragment = copyFragment(screen, nodes, inside)
  if (command === 'duplicate') insert(host, screen, fragment, 1)
  else {
    clipboard.fragment = fragment
    clipboard.pastes = 0
  }
}

// X6's default group movement also translates bends on wires with only one selected end.
// Follow the actual (snapped) displacement inside the drag's existing mouse batch.
export function moveSelectedPeers(
  selected: Cell[], edges: Edge[], origin: Node, dx: number, dy: number,
) {
  const nodes = editableNodes(selected.filter((cell) => cell.isNode()))
  if (nodes.length < 2 || !nodes.includes(origin)) return
  const ids = new Set(nodes.map(({ id }) => id))
  for (const node of nodes) {
    if (node !== origin) node.translate(dx, dy)
  }
  for (const edge of edges) {
    if (internal(edge, ids) && edge.getVertices().length) edge.translate(dx, dy)
  }
}
