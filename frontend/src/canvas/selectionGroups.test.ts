import type { Cell, Graph } from '@antv/x6'
import { Model, Node, Point } from '@antv/x6/es/index.js'
import { beforeAll, expect, it, vi } from 'vitest'
import type { ScreenJson } from '../contracts'
import { applyNodePatch, editContextTarget } from './HmiCanvas'
import { ScreenHistory } from './screenHistory'
import { runSelectionCommand } from './selectionEditing'
import type { CanvasClipboard } from './selectionEditing'
import { clipboardAt, createGroupFocus, expandGroups } from './selectionGroups'
import { HMI_NODE_SHAPE, screenToX6Cells } from './serialization'

vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))
vi.mock('@antv/x6-react-shape', () => ({ register: vi.fn() }))
beforeAll(() => {
  if (!Node.registry.exist(HMI_NODE_SHAPE)) Node.define({ shape: HMI_NODE_SHAPE })
})

const screen: ScreenJson = {
  id: 'main', schemaVersion: '1.0', title: '电机', revision: 1,
  canvas: { width: 500, height: 400, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: ['a', 'b', 'c', 'd'].map((id, i) => ({
    id, widgetId: 'breaker-qf', x: 20 + 60 * i, y: 20, width: 40, height: 60,
    groupId: i < 2 ? 'G' : 'H', props: {}, tagBindings: { state: id },
  })),
  edges: [{
    id: 'a', kind: 'cable', source: { nodeId: 'a', portId: 'bottom' }, target: { nodeId: 'b', portId: 'top' },
    vertices: [{ x: 40, y: 100 }, { x: 100, y: 100 }],
  }],
}

function setup() {
  const model = new Model() as unknown as Graph['model']
  const cells = screenToX6Cells(screen, new Map(), 'edit')
  cells.nodes.forEach((cell) => model.addNode(cell))
  cells.edges.forEach((cell) => model.addEdge(cell))
  const notify = vi.fn()
  let selected: Cell[] = []
  const graph = {
    model,
    getNodes: () => model.getNodes(),
    getSelectedCells: () => selected,
    cleanSelection: () => { selected = []; focus.sync(selected) },
    isSelected: (cell: Cell) => selected.includes(cell),
    resetSelection: (value: Cell | Cell[] | string[]) => {
      const next = (Array.isArray(value) ? value : [value])
        .map((item) => (typeof item === 'string' ? model.getCell(item) : item))
        .filter((item): item is Cell => !!item)
      selected = selected.filter((old) => next.includes(old))
      focus.sync(selected)
      selected = next
      focus.sync(selected)
    },
    select: (nodes: Cell[]) => { selected.push(...nodes) },
    unselect: (nodes: Cell[]) => { selected = selected.filter((item) => !nodes.includes(item)) },
    clientToLocal: (x: number, y: number) => new Point((x - 50) / 2, (y - 20) / 2),
    trigger() {},
  } as unknown as Graph
  const focus = createGroupFocus(graph, notify)
  const history = new ScreenHistory(() => {}, {
    captureFocus: () => focus.memberFocus,
    restore: (selection) => focus.restoreSelection(selection.ids, selection.focus),
  })
  history.init(graph)
  return {
    graph, focus, history, notify, nodes: model.getNodes(),
    ids: () => selected.map((node) => node.id),
    command: (cmd: 'copy' | 'delete' | 'paste', clipboard: CanvasClipboard = { pastes: 0 }) =>
      runSelectionCommand(graph, screen, clipboard, cmd),
    run: (cmd: 'copy' | 'delete' | 'paste', clipboard: CanvasClipboard = { pastes: 0 }) =>
      history.withSelection(() => runSelectionCommand(graph, screen, clipboard, cmd)),
  }
}

it('isolates without mutating group data or history, survives edits and restores normal selection', () => {
  const { graph, focus, nodes: [a, b, c], ids, notify, history } = setup()
  graph.resetSelection(a)
  expect(ids()).toEqual(['a', 'b'])
  focus.selectIsolatedGroupMember('b')
  focus.sync(graph.getSelectedCells())
  expect(ids()).toEqual(['b'])
  expect(expandGroups([b], graph.getNodes())).toEqual([b])
  expect(b.getData().groupId).toBe('G')
  expect(notify).toHaveBeenCalledWith({ nodeId: 'b', groupId: 'G' })
  focus.focusGroupMembers('G')
  expect(ids()).toEqual(['a', 'b'])
  expect(notify).toHaveBeenLastCalledWith(null)
  focus.selectIsolatedGroupMember('a')
  graph.resetSelection(c)
  expect(ids()).toEqual(['c', 'd'])
  expect(focus.groupId).toBeUndefined()
  focus.selectIsolatedGroupMember('b')
  graph.cleanSelection()
  expect(focus.groupId).toBeUndefined()
  graph.resetSelection(b)
  expect(ids()).toEqual(['b', 'a'])
  expect(history.canUndo()).toBe(false)
})

it('does not silently delete a whole group from the member inspector', () => {
  const { graph, focus, command, history } = setup()
  focus.selectIsolatedGroupMember('a')
  expect(command('delete')).toContain('选区外')
  expect(graph.getNodes()).toHaveLength(4)
  expect(history.canUndo()).toBe(false)
  focus.selectIsolatedGroupMember('d')
  command('delete')
  expect(graph.getNodes().map((node) => node.id)).toEqual(['a', 'b', 'c'])
  history.undo()
  expect(graph.getNodes()).toHaveLength(4)
})

it('uses live selection, preserved screen edge IDs and local coordinates for the edit menu', () => {
  const { graph, focus, nodes: [a, b, c], ids } = setup()
  const point = { clientX: 230, clientY: 140 } as MouseEvent
  expect(editContextTarget(graph, a, point)).toEqual({ ...point, kind: 'selection', nodeIds: ['a', 'b'], groupId: 'G' })
  graph.select([c])
  expect(editContextTarget(graph, b, point)).toMatchObject({ kind: 'selection', nodeIds: ['a', 'b', 'c'], groupId: null })
  focus.selectIsolatedGroupMember('b')
  expect(editContextTarget(graph, b, point)).toEqual({ ...point, kind: 'node', nodeId: 'b', groupId: 'G' })
  expect(editContextTarget(graph, graph.model.getEdges()[0], point)).toEqual({ ...point, kind: 'edge', edgeId: 'a' })
  expect(ids()).toEqual(['edge:a'])
  expect(editContextTarget(graph, undefined, point)).toEqual({ ...point, kind: 'blank', canvasPoint: { x: 90, y: 60 } })
})

it('pastes once at the snapped and clamped location with new groups, original bindings and displaced bends', () => {
  const { graph, history, nodes: [a], command } = setup()
  const clipboard: CanvasClipboard = { pastes: 0 }
  graph.resetSelection(a)
  command('copy', clipboard)
  const fragment = clipboard.fragment!
  const original = structuredClone(fragment)
  command('paste', clipboardAt(fragment, screen.canvas, { x: 253, y: 179 }))
  const [first, second] = graph.getNodes().slice(-2)
  expect(first.getPosition()).toEqual({ x: 200, y: 140 })
  expect(second.getPosition()).toEqual({ x: 260, y: 140 })
  expect(first.getData().groupId).toMatch(/^g-/)
  expect(second.getData().groupId).toBe(first.getData().groupId)
  expect(first.getData().tagBindings).toEqual({ state: 'a' })
  const wire = graph.model.getEdges()[1]
  expect(wire.getSourceCellId()).toBe(first.id)
  expect(wire.getTargetCellId()).toBe(second.id)
  expect(wire.getVertices()).toEqual([{ x: 220, y: 220 }, { x: 280, y: 220 }])
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(graph.getNodes()).toHaveLength(4)
  expect(graph.model.getEdges()).toHaveLength(1)
  command('paste', clipboardAt(fragment, screen.canvas, { x: -30, y: 999 }))
  expect(graph.getNodes()[4].getPosition()).toEqual({ x: 0, y: 320 })
  expect(graph.model.getEdges()[1].getVertices()[0]).toEqual({ x: 20, y: 400 })
  expect(clipboard).toEqual({ fragment: original, pastes: 0 })
  command('paste', clipboard)
  expect(graph.getNodes()[6].getPosition()).toEqual({ x: 40, y: 40 })
})

it('centers a rotated member using its visible bounds', () => {
  const fragment = { edges: [], nodes: [{ ...screen.nodes[0], rotation: 90 }] }
  const positioned = clipboardAt(fragment, screen.canvas, { x: 0, y: 0 })
  const node = positioned.fragment!.nodes[0]
  expect(node.rotation).toBe(90)
  expect(node.x).toBeCloseTo(10)
  expect(node.y).toBeCloseTo(-10)
})

it('isolates a right-clicked edge from a mixed selection and clears isolated group-member focus', () => {
  const { graph, focus, nodes: [a, b, c], ids } = setup()
  const point = { clientX: 230, clientY: 140 } as MouseEvent
  graph.resetSelection([a, b, c, ...graph.getNodes().slice(3)])
  expect(ids()).toEqual(['a', 'b', 'c', 'd'])
  focus.selectIsolatedGroupMember('b')
  const clearFocus = vi.fn(() => focus.clear())
  expect(editContextTarget(graph, graph.model.getEdges()[0], point, clearFocus))
    .toEqual({ ...point, kind: 'edge', edgeId: 'a' })
  expect(clearFocus).toHaveBeenCalledTimes(1)
  expect(ids()).toEqual(['edge:a'])
  expect(focus.memberFocus).toBeNull()
})

it('paste follows the pointer without grid snapping when snap-to-grid is disabled', () => {
  const fragment = { edges: [], nodes: [screen.nodes[0]] }
  const snapped = clipboardAt(fragment, screen.canvas, { x: 253, y: 179 }).fragment!.nodes[0]
  expect([snapped.x, snapped.y]).toEqual([230, 150])
  const free = clipboardAt(fragment, screen.canvas, { x: 253, y: 179 }, false).fragment!.nodes[0]
  expect([free.x, free.y]).toEqual([233, 149])
})

it('drops groupId from a single-member copy but regenerates it for a whole-group copy', () => {
  const { graph, focus, command, ids } = setup()
  focus.selectIsolatedGroupMember('b')
  const clipboard: CanvasClipboard = { pastes: 0 }
  command('copy', clipboard)
  command('paste', clipboard)
  const single = graph.getNodes().at(-1)!
  expect(single.getData<{ groupId?: string }>().groupId).toBeUndefined()
  expect(ids()).toEqual([single.id])

  focus.focusGroupMembers('G')
  expect(ids()).toEqual(['a', 'b'])
  const whole: CanvasClipboard = { pastes: 0 }
  command('copy', whole)
  command('paste', whole)
  const [first, second] = graph.getNodes().slice(-2)
  const groupId = first.getData<{ groupId?: string }>().groupId
  expect(groupId).toMatch(/^g-/)
  expect(second.getData<{ groupId?: string }>().groupId).toBe(groupId)
})

it('restores isolated group-member focus through undo and redo', () => {
  const { graph, focus, history, run, ids, notify } = setup()
  focus.selectIsolatedGroupMember('d')
  expect(ids()).toEqual(['d'])
  run('delete')
  expect(graph.getNodes().map((node) => node.id)).toEqual(['a', 'b', 'c'])
  expect(ids()).toEqual([])
  expect(focus.memberFocus).toBeNull()
  history.undo()
  expect(ids()).toEqual(['d'])
  expect(focus.memberFocus).toEqual({ nodeId: 'd', groupId: 'H' })
  expect(notify).toHaveBeenLastCalledWith({ nodeId: 'd', groupId: 'H' })
  history.redo()
  expect(ids()).toEqual([])
  expect(focus.memberFocus).toBeNull()
})

it('rejects geometry changes on locked nodes unless the same patch unlocks them', () => {
  const locked = { ...screen.nodes[0], locked: true, rotation: 15 }
  const rejected = applyNodePatch(locked, { x: 200, y: 300, width: 99, height: 88, rotation: 45, props: { label: 'X' } })
  expect(rejected).toMatchObject({
    x: locked.x, y: locked.y, width: locked.width, height: locked.height, rotation: 15,
    props: { label: 'X' },
  })
  expect(applyNodePatch(locked, { x: 200, y: 300, locked: false, rotation: 45 }))
    .toMatchObject({ x: 200, y: 300, rotation: 45, locked: false })
})
