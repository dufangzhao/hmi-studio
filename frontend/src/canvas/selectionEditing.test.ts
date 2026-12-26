import { Model, Node, Point as X6Point } from '@antv/x6/es/index.js'
import type { Cell, Graph } from '@antv/x6'
import { beforeAll, expect, it, vi } from 'vitest'
import type { Point, ScreenJson, ScreenNode, TagDefinition } from '../contracts'
import { widgetManifests } from '../core/widgetRegistry'
import { bindEditorEdgeLayout } from './editorEdgeLayout'
import { ScreenHistory } from './screenHistory'
import { moveSelectedPeers, runSelectionCommand } from './selectionEditing'
import type { CanvasBatchPatch, CanvasClipboard, CanvasCommand } from './selectionEditing'
import { selectionState, syncGroupSelection } from './selectionGroups'
import { bindLayerOrder } from './selectionLayers'
import { batchEditSelection } from './selectionLayout'
import { addVariableWidget } from './variablePlacement'
import { bindDroppedVariable, inspectVariableDrop } from './variableDrop'
import { HMI_NODE_SHAPE, screenToX6Cells, x6ToScreenJson } from './serialization'
import type { HmiEdgeCell, HmiNodeCell } from './serialization'

vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))

beforeAll(() => {
  if (!Node.registry.exist(HMI_NODE_SHAPE)) Node.define({ shape: HMI_NODE_SHAPE, width: 60, height: 40 })
})

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '测试', revision: 1,
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    { id: 'bus', widgetId: 'busbar', x: 60, y: 20, width: 240, height: 24,
      props: { portCount: 3, portOffsets: [0.3] }, tagBindings: {} },
    { id: 'A', widgetId: 'equipment-image', x: 160, y: 100, width: 160, height: 120, zIndex: 3, rotation: 90,
      props: { label: '电机', connectionPoints: [{ id: 'p1', side: 'top', offset: 0.256789 }],
        overlays: [{ slot: 'temp1', labelStyle: { dx: 5 } }] },
      tagBindings: { temp1: 'T1' }, faceplateOverride: 'motor' },
    { id: 'B', widgetId: 'breaker-qf', x: 360, y: 100, width: 60, height: 80,
      props: {}, tagBindings: {}, locked: true },
  ],
  edges: [
    { id: 'A', source: { nodeId: 'bus', portId: 'p1' }, target: { nodeId: 'A', portId: 'p1' },
      kind: 'signal', label: '馈线', voltageLevel: '10kV', vertices: [{ x: 132, y: 55 }, { x: 200, y: 55 }] },
    { id: 'outer', source: { nodeId: 'bus', portId: 'p6' }, target: { nodeId: 'B', portId: 'top' },
      kind: 'cable', vertices: [{ x: 280, y: 90 }] },
  ],
}

function setup(source = screen) {
  // As in applyScreenSnapshot.test, the ESM and CJS builds have distinct private type declarations.
  const model = new Model() as unknown as Graph['model']
  const cells = screenToX6Cells(source, widgetManifests, 'edit')
  cells.nodes.forEach((cell) => model.addNode(cell))
  cells.edges.forEach((cell) => model.addEdge(cell))
  const history = new ScreenHistory(() => {})
  bindEditorEdgeLayout(model)
  const clipboard: CanvasClipboard = { pastes: 0 }
  let selected: Cell[] = []
  const host = {
    model,
    getSelectedCells: () => selected,
    cleanSelection: () => { selected = [] },
    resetSelection: (cells: (string | Cell)[]) => {
      selected = cells.map((cell) => typeof cell === 'string' ? model.getCell(cell) : cell)
    },
  }
  history.init({ ...host, trigger: () => {} } as never)
  return {
    model, history, clipboard, host,
    select: (...ids: string[]) => { selected = ids.map((id) => model.getCell(id)) },
    selected: () => selected.map(({ id }) => id),
    run: (command: CanvasCommand) => history.withSelection(() => runSelectionCommand(host, source, clipboard, command)),
    batch: (patch: CanvasBatchPatch) => history.withSelection(() => batchEditSelection(host, patch)),
    read: () => x6ToScreenJson(source, {
      nodes: model.getNodes().map((node) => node.toJSON() as HmiNodeCell),
      edges: model.getEdges().map((edge) => edge.toJSON() as HmiEdgeCell),
    }),
  }
}

it('keeps a direct right-to-left bus connection through copy, undo and redo without adding branches', () => {
  const buses: ScreenJson = {
    ...screen,
    nodes: [
      { ...screen.nodes[0], id: 'a', props: { portCount: 0 } },
      { ...screen.nodes[0], id: 'b', x: 490, props: { portCount: 2, portSide: 'top' } },
    ],
    edges: [{
      id: 'link', kind: 'bus',
      source: { nodeId: 'a', portId: 'right' }, target: { nodeId: 'b', portId: 'left' },
    }],
  }
  const { model, run, read, history } = setup(buses)
  const router = model.getEdges()[0].getRouter()
  expect(typeof router === 'string' ? router : router?.name).toBe('normal')
  run('selectAll')
  run('copy')
  run('paste')
  const copied = read()
  const [a, b] = copied.nodes.slice(2)
  expect([a.props.portCount, b.props.portCount]).toEqual([0, 2])
  expect(copied.edges[1]).toMatchObject({
    source: { nodeId: a.id, portId: 'right' }, target: { nodeId: b.id, portId: 'left' },
  })
  history.undo()
  expect(read()).toEqual(buses)
  history.redo()
  expect(read()).toEqual(copied)
})

it('copies live geometry, bindings, custom and inferred ports and only internal wires to independent new cells', () => {
  const { model, run, read, selected, history, clipboard } = setup()
  const owner = model.getCell('A')
  if (!owner.isNode()) throw new Error('Expected node')
  owner.position(170, 105)
  history.clean()
  run('selectAll')
  expect(selected()).toEqual(['bus', 'A'])
  run('copy')
  expect(history.canUndo()).toBe(false)
  const data = owner.getData<ScreenNode>()
  const overlays = data.props.overlays as { labelStyle: { dx: number } }[]
  overlays[0].labelStyle.dx = 99
  data.tagBindings.temp1 = 'changed'
  const before = read()
  run('paste')
  expect(history.getUndoSize()).toBe(1)
  const once = read()
  const [bus, a] = once.nodes.slice(3)
  expect(selected()).toEqual([bus.id, a.id])
  expect(bus.props.portCount).toBe(6)
  expect(model.getNodes().find((node) => node.id === bus.id)?.hasPort('p6')).toBe(true)
  expect(model.getNodes().find((node) => node.id === bus.id)?.getPorts().map(p => p.id)).toEqual(
    ['left', 'right', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'],
  )
  expect(a).toEqual({ ...screen.nodes[1], id: a.id, x: 190, y: 125 })
  expect([bus.x, bus.y]).toEqual([80, 40])
  expect(once.edges).toEqual([...before.edges, {
    ...screen.edges[0], id: expect.stringMatching(/^e-/),
    source: { nodeId: bus.id, portId: 'p1' }, target: { nodeId: a.id, portId: 'p1' },
    vertices: [{ x: 152, y: 75 }, { x: 220, y: 75 }],
  }])
  expect(model.getCell(a.id).getData<ScreenNode>().props.overlays).not.toBe(clipboard.fragment!.nodes[1].props.overlays)
  run('paste')
  const twice = read()
  expect(twice.nodes[6].x).toBe(a.x + 20)
  expect(new Set([...twice.nodes, ...twice.edges].map(({ id }) => id)).size).toBe(10) // original A is also an edge
  history.undo()
  expect(read()).toEqual(once)
  history.undo()
  expect(read()).toEqual(before)
  history.redo()
  history.redo()
  expect(read()).toEqual(twice)
  expect(setup(twice).read()).toEqual(twice)
})

it('rejects locked or partial cuts and deletes atomically without replacing the previous copy', () => {
  const { select, run, read, history, clipboard } = setup()
  run('paste')
  run('cut')
  run('delete')
  select('A')
  run('copy')
  const previous = clipboard.fragment
  for (const command of ['cut', 'delete'] as const) {
    select('bus', 'A', 'B')
    expect(run(command)).toContain('锁定')
    select('bus', 'A', 'outer')
    expect(run(command)).toContain('选区外')
  }
  expect(clipboard.fragment).toBe(previous)
  expect(read()).toEqual(screen)
  expect(history.canUndo()).toBe(false)
  select('outer')
  run('delete')
  expect(read().edges).toEqual([screen.edges[0]])
  history.undo()
  expect(read()).toEqual(screen)
})

it('keeps duplicate, cut and paste separate from each other and the pending AI transaction', () => {
  const { run, read, history, clipboard, model } = setup()
  model.batchUpdate('update', () => history.recordAiApply({ prevMeta: {}, nextMeta: { title: 'AI' } }, true))
  run('selectAll')
  run('duplicate')
  const duplicate = read()
  expect(clipboard.fragment).toBeUndefined()
  expect(history.getUndoSize()).toBe(2)
  run('cut')
  expect(read()).toEqual(screen)
  expect(history.getUndoSize()).toBe(3)
  history.undo()
  expect(read()).toEqual(duplicate)
  history.redo()
  expect(read()).toEqual(screen)
  run('paste')
  expect(read().nodes).toHaveLength(5)
  expect(read().edges).toHaveLength(3)
  expect(history.getUndoSize()).toBe(4)
  history.undo()
  history.undo()
  history.undo()
  expect(read()).toEqual(screen)
  expect(history.getUnsavedAiTxId()).toBe(1)
})

it('moves unlocked peers and internal bends only, inside the original mouse action', () => {
  const { model, read, history } = setup()
  const nodes = model.getNodes()
  model.batchUpdate('mouse', () => {
    nodes[1].translate(-5, 40)
    moveSelectedPeers(nodes, model.getEdges(), nodes[1], -5, 40)
  })
  const after = read()
  expect(after.nodes.map(({ x, y }) => [x, y])).toEqual([[55, 60], [155, 140], [360, 100]])
  expect(after.edges[0].vertices).toEqual([{ x: 127, y: 95 }, { x: 195, y: 95 }])
  expect(after.edges[1]).toEqual(screen.edges[1])
  history.undo()
  expect(read()).toEqual(screen)
})

it('selects groups on click and rubber band, toggles off all peers and protects a locked group', () => {
  const source = structuredClone(screen)
  source.nodes[0].groupId = source.nodes[1].groupId = 'B'
  const { model, select, selected, run, batch, history, read } = setup(source)
  const [bus, a, b] = model.getNodes()
  const graph = { getNodes: () => model.getNodes(), select: vi.fn(), unselect: vi.fn() }
  syncGroupSelection(graph, [a])
  expect(graph.select).toHaveBeenCalledWith([bus])
  syncGroupSelection(graph, [bus, b])
  expect(graph.select).toHaveBeenCalledWith([a])
  syncGroupSelection(graph, [a, b], [bus])
  expect(graph.unselect).toHaveBeenCalledWith([a])
  syncGroupSelection(graph, [bus, a, b])
  expect(graph.select).toHaveBeenCalledTimes(2)
  expect(selectionState([bus, a, b])).toMatchObject({
    selectedNodeIds: ['bus', 'A', 'B'], selectionUnitCount: 2, selectedNodeCount: 3,
    selectionLocked: true, canGroup: false, canUngroup: false, canResizeSelection: false,
  })
  select('bus')
  expect(run('group')).toContain('已有组合')
  expect(read()).toEqual(source)
  expect(history.canUndo()).toBe(false)
  a.replaceData({ ...a.getData(), locked: true })
  history.clean()
  const before = read()
  for (const command of ['cut', 'delete', 'duplicate', 'ungroup', 'bringForward', 'alignTop'] as const) {
    expect(run(command)).toContain('锁定')
  }
  expect(batch({ dx: 40 })).toContain('锁定')
  run('selectAll')
  expect(selected()).toEqual([])
  expect(read()).toEqual(before)
  expect(history.canUndo()).toBe(false)
})

it('restores the original selection on undo and gives every pasted circuit a distinct group', () => {
  const { run, read, history, selected, model, select } = setup()
  run('selectAll')
  run('group')
  const original = read()
  const groupId = original.nodes[0].groupId
  expect(groupId).toMatch(/^g-/)
  expect(original.nodes[1].groupId).toBe(groupId)
  expect(selectionState(model.getNodes().slice(0, 2))).toMatchObject({
    selectionUnitCount: 1, canGroup: false, canUngroup: true, canResizeSelection: true,
  })
  run('alignTop')
  run('clear')
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(selected()).toEqual(['bus', 'A'])
  expect(read()).toEqual(screen)
  history.redo()
  expect(read()).toEqual(original)
  run('copy')
  run('paste')
  const pasted = read()
  const copyIds = selected()
  const copyGroup = pasted.nodes[3].groupId
  expect(copyGroup).not.toBe(groupId)
  expect(pasted.nodes[4].groupId).toBe(copyGroup)
  expect(pasted.nodes[4].tagBindings).toEqual(screen.nodes[1].tagBindings)
  expect(pasted.edges[2]).toMatchObject({ source: { nodeId: copyIds[0] }, target: { nodeId: copyIds[1] } })
  run('paste')
  expect(new Set(read().nodes.slice(3).map((node) => node.groupId)).size).toBe(2)
  history.undo()
  expect(selected()).toEqual(copyIds)
  history.undo()
  expect(selected()).toEqual(['bus', 'A'])
  history.redo()
  expect(selected()).toEqual(copyIds)
  run('cut')
  expect(selected()).toEqual([])
  history.undo()
  expect(selected()).toEqual(copyIds)
  select(copyIds[1])
  run('ungroup')
  expect(read().nodes.slice(3).every((node) => !Object.hasOwn(node, 'groupId'))).toBe(true)
  expect(read().nodes.slice(0, 3)).toEqual(original.nodes)
  history.undo()
  expect(read()).toEqual(pasted)
  expect(setup(pasted).read()).toEqual(pasted)
})

it.each([
  ['alignLeft', 'x', 60], ['alignCenter', 'centerX', 225], ['alignRight', 'right', 390],
  ['alignTop', 'y', 20], ['alignMiddle', 'centerY', 130], ['alignBottom', 'bottom', 240],
] as const)('aligns visible rotated bounds with %s and skips a second identical alignment', (command, side, target) => {
  const source = structuredClone(screen)
  source.nodes[1].x = 250
  const { run, model, history, read } = setup(source)
  run('selectAll')
  run(command)
  run(command)
  expect(history.getUndoSize()).toBe(1)
  for (const node of model.getNodes().slice(0, 2)) {
    const box = node.getBBox().bbox(node.getAngle())
    const sides = { x: box.x, y: box.y, right: box.x + box.width, bottom: box.y + box.height,
      centerX: box.x + box.width / 2, centerY: box.y + box.height / 2 }
    expect(sides[side]).toBeCloseTo(target)
  }
  expect(read().edges).toEqual(screen.edges)
  history.undo()
  expect(read()).toEqual(source)
})

it('moves a whole group as one unit and translates only wires with matching offsets', () => {
  const source = structuredClone(screen)
  source.nodes[0].groupId = source.nodes[1].groupId = 'circuit'
  source.nodes[2].locked = false
  const { run, read, history } = setup(source)
  run('selectAll')
  run('alignRight')
  const aligned = read()
  expect(aligned.nodes.map(({ x }) => x)).toEqual([180, 280, 360])
  expect(aligned.edges[0].vertices).toEqual([{ x: 252, y: 55 }, { x: 320, y: 55 }])
  expect(aligned.edges[1]).toEqual(screen.edges[1])
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(read()).toEqual(source)
  history.redo()
  expect(read()).toEqual(aligned)
})

it.each(['distributeX', 'distributeY'] as const)('creates equal edge gaps along %s while leaving both anchors in place', (command) => {
  const axis = command === 'distributeX' ? 'x' : 'y'
  const source = { ...screen, edges: [], nodes: [0, 100, 250, 500].map((position, i) => ({
    ...screen.nodes[1], id: String(i), x: position, y: position, rotation: 0,
    width: 20 * (i + 1), height: 20 * (i + 1),
  })) }
  const { run, read, history } = setup(source)
  run('selectAll')
  run(command)
  const after = read()
  const positions = after.nodes.map((node) => node[axis])
  expect(positions[1]).toBeCloseTo(20 + 380 / 3)
  expect(positions[2]).toBeCloseTo(60 + 760 / 3)
  expect(after.nodes[0]).toEqual(source.nodes[0])
  expect(after.nodes[3]).toEqual(source.nodes[3])
  run(command)
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(read()).toEqual(source)
  history.redo()
  expect(read()).toEqual(after)
})

it('rejects negative gaps and invalid batch values without touching the draft or the redo stack', () => {
  const source = structuredClone(screen)
  source.nodes[2].locked = false
  const { run, read, history, batch } = setup(source)
  run('selectAll')
  run('alignLeft')
  history.undo()
  expect(run('distributeX')).toContain('不足')
  for (const patch of [{ dx: Infinity }, { dx: 20, dy: NaN }, { width: 0 }, { dx: 20, height: -4 }, { height: Infinity }]) {
    expect(batch(patch)).toBeTruthy()
  }
  batch({})
  batch({ dx: 0, dy: 0 })
  expect(read()).toEqual(source)
  expect(history.getUndoSize()).toBe(0)
  expect(history.getRedoSize()).toBe(1)
  const unsupported = structuredClone(source)
  unsupported.nodes[1].widgetId = 'unknown'
  const app = setup(unsupported)
  app.run('selectAll')
  expect(app.batch({ dx: 20, height: 200 })).toContain('不能调整大小')
  expect(app.read()).toEqual(unsupported)
  expect(app.history.canUndo()).toBe(false)
})

it('applies one batch to live geometry and leaves ports, angles, bindings and boundary wires intact', () => {
  const { run, read, batch, history, model } = setup()
  run('selectAll')
  model.getNodes()[0].translate(2, -1)
  history.clean()
  const before = read()
  batch({ dx: -12.5, dy: 30, height: 100, width: 250 })
  const after = read()
  expect(after.nodes.slice(0, 2)).toEqual(before.nodes.slice(0, 2).map((node) => ({
    ...node, x: node.x - 12.5, y: node.y + 30, height: 100, width: 250,
  })))
  expect(after.edges[0].vertices).toEqual([{ x: 119.5, y: 85 }, { x: 187.5, y: 85 }])
  expect(after.edges[1]).toEqual(screen.edges[1])
  expect(model.getNodes()[0].hasPort('p6')).toBe(true)
  batch({ width: 250, height: 100 })
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(read()).toEqual(before)
  history.redo()
  expect(read()).toEqual(after)
  expect(setup(after).read()).toEqual(after)
})

it('locks and unlocks the whole selection atomically in one undo step and skips repeated no-op clicks', () => {
  const { select, batch, read, history } = setup()
  select('bus', 'A')
  expect(batch({ locked: true })).toBeUndefined()
  const locked = read()
  expect(locked.nodes.map((node) => node.locked === true)).toEqual([true, true, true])
  expect(history.getUndoSize()).toBe(1)

  // 重复点击同方向锁定不产生真实变化，不得追加撤销步。
  expect(batch({ locked: true })).toBeUndefined()
  expect(history.getUndoSize()).toBe(1)
  expect(read()).toEqual(locked)

  // 选区包含已锁定节点自身时也必须允许解锁，仍只占一个撤销步。
  select('bus', 'A', 'B')
  expect(batch({ locked: false })).toBeUndefined()
  const unlocked = read()
  expect(unlocked.nodes.map((node) => node.locked === true)).toEqual([false, false, false])
  expect(history.getUndoSize()).toBe(2)
  expect(batch({ locked: false })).toBeUndefined()
  expect(history.getUndoSize()).toBe(2)

  history.undo()
  expect(read()).toEqual(locked)
  history.undo()
  expect(read()).toEqual(screen)
  history.redo()
  expect(read()).toEqual(locked)
  history.redo()
  expect(read()).toEqual(unlocked)
})

it('applies lock changes together with geometry in one batch while geometry skips locked nodes', () => {
  const { select, batch, read, history } = setup()
  select('bus', 'A', 'B')
  expect(batch({ dx: 10, locked: true })).toBeUndefined()
  const after = read()
  expect(after.nodes.map(({ x, locked }) => [x, locked === true])).toEqual([
    [70, true], [170, true], [360, true],
  ])
  expect(after.edges[0].vertices).toEqual([{ x: 142, y: 55 }, { x: 210, y: 55 }])
  expect(after.edges[1]).toEqual(screen.edges[1])
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(read()).toEqual(screen)
  history.redo()
  expect(read()).toEqual(after)
})

it('preserves the layer order for tied zIndex values, group steps and reopen, without changing locked nodes', () => {
  const source: ScreenJson = { ...screen, edges: [], nodes: ['10', '3', 'b', 'c', 'd', 'e'].map((id, i) => ({
    ...screen.nodes[1], id, zIndex: 2, locked: i === 0,
    ...(i === 1 || i === 2 ? { groupId: 'pair' } : {}),
  })) }
  const { select, run, read, history } = setup(source)
  const stack = (draft: ScreenJson) => [...draft.nodes].sort((a, b) => a.zIndex! - b.zIndex!).map(({ id }) => id)
  select('b', '3')
  const check = (command: CanvasCommand, ids: string[]) => {
    const before = read()
    const depth = history.getUndoSize()
    run(command)
    expect(history.getUndoSize()).toBe(depth + 1)
    const after = read()
    expect(stack(after)).toEqual(ids)
    expect(after.nodes[0]).toEqual(source.nodes[0])
    expect(stack(setup(after).read())).toEqual(ids)
    history.undo()
    expect(read()).toEqual(before)
    history.redo()
    expect(read()).toEqual(after)
  }
  check('bringForward', ['10', 'c', '3', 'b', 'd', 'e'])
  check('bringToFront', ['10', 'c', 'd', 'e', '3', 'b'])
  run('bringToFront')
  run('bringForward')
  expect(history.getUndoSize()).toBe(2)
  check('sendBackward', ['10', 'c', 'd', '3', 'b', 'e'])
  check('sendToBack', ['3', 'b', '10', 'c', 'd', 'e'])
  run('sendToBack')
  run('sendBackward')
  expect(history.getUndoSize()).toBe(4)
})

function variableActions(app: ReturnType<typeof setup>, width = 800, height = 600) {
  const { history, model, host } = app
  const tags = new Map<string, TagDefinition>([
    ['T1', { id: 'T1', name: '温度', unit: '℃', access: 'rw', dataType: 'float32', deviceId: 'dev' }],
    ['B1', { id: 'B1', name: '运行', access: 'ro', dataType: 'bool', deviceId: 'dev' }],
    ['W1', { id: 'W1', name: '命令', access: 'wo', dataType: 'bool', deviceId: 'dev' }],
    ['S1', { id: 'S1', name: '描述', access: 'ro', dataType: 'string', deviceId: 'dev' }],
  ])
  const graph = {
    model, container: { getBoundingClientRect: () => ({ left: 40, top: 50, width, height }), focus: vi.fn() },
    clientToLocal: ({ x, y }: Point) => ({ x: (x - 40) / 2, y: (y - 50) / 2 }),
    resetSelection: (cell: Cell) => host.resetSelection([cell]),
  }
  const add = (id: string, client?: Point) => history.withSelection(() => addVariableWidget(graph as never, tags, id, client))
  return { add, tags }
}

function dropActions(app: ReturnType<typeof setup>) {
  const { tags } = variableActions(app)
  const { model, history, host } = app
  const views = new Map(model.getNodes().map((cell) => [cell.id, { cell, container: { id: cell.id } }]))
  const child = (id: string) => ({ closest: (selector: string) =>
    selector === '.x6-node[data-cell-id]' ? views.get(id)?.container : null })
  const elementsFromPoint = vi.fn((_x: number, _y: number) => [child('')])
  const graph = {
    ...host,
    container: { ownerDocument: { elementsFromPoint }, contains: () => true, focus: vi.fn() },
    clientToLocal: ({ x, y }: Point) => new X6Point((x - 40) / 2, (y - 50) / 2),
    findViewByElem: (element: { id: string }) => views.get(element.id),
  } as unknown as Graph
  function inspect(id: string, stack: string[], client = { x: 300, y: 210 }) {
    elementsFromPoint.mockReturnValue(stack.map(child))
    return inspectVariableDrop(graph, tags, id, client)
  }
  function bind(plan: ReturnType<typeof inspect>, key: string) {
    if (!('target' in plan)) throw new Error(plan.message)
    return history.withSelection(() => bindDroppedVariable(graph, tags, plan.target, key))
  }
  return { inspect, bind, elementsFromPoint, tags }
}

it('binds the topmost gauge through its SVG and the selection overlay without serializing on hover', () => {
  const app = setup({ ...screen, edges: [], nodes: ['bottom', 'gauge'].map((id) => ({
    id, widgetId: 'analog-gauge', x: 50, y: 10, width: 168, height: 168, props: {}, tagBindings: {},
  })) })
  const { inspect, bind, elementsFromPoint } = dropActions(app)
  app.select('bottom')
  app.run('copy')
  const copy = app.clipboard.fragment
  const gauge = app.model.getCell('gauge')
  gauge.replaceData({ ...gauge.getData(), props: { min: -20, max: 120, zones: [{ from: 90, to: 120, color: 'warn' }] } })
  const before = app.read()
  const depth = app.history.getUndoSize()
  const serialize = vi.spyOn(gauge, 'toJSON')
  const plan = inspect('T1', ['selection', 'gauge', 'bottom'])
  expect(plan.tone).toBe('bind')
  expect(elementsFromPoint).toHaveBeenCalledWith(300, 210)
  expect(serialize).not.toHaveBeenCalled()
  expect(app.selected()).toEqual(['bottom'])
  expect(app.history.getUndoSize()).toBe(depth)
  const result = bind(plan, 'value')
  expect(result.ok).toBe(true)
  expect(result.message).toContain('当前量程 -20–120，请核对量程及色带')
  const after = app.read()
  expect(after.nodes[0]).toEqual(before.nodes[0])
  expect(after.nodes[1]).toEqual({ ...before.nodes[1], tagBindings: { value: 'T1' },
    props: { ...before.nodes[1].props, label: '温度', unit: '℃' } })
  expect(app.selected()).toEqual(['gauge'])
  expect(inspect('T1', ['gauge', 'bottom']).message).toContain('已绑定')
  expect(app.history.getUndoSize()).toBe(depth + 1)
  app.history.undo()
  expect(app.read()).toEqual(before)
  expect(app.selected()).toEqual(['bottom'])
  app.history.redo()
  expect(app.read()).toEqual(after)
  expect(app.selected()).toEqual(['gauge'])
  expect(app.clipboard.fragment).toBe(copy)
  expect(setup(after).read()).toEqual(after)
})

it('blocks a locked label and locked peers, then edits only the targeted member and preserves wiring', () => {
  const app = setup({ ...screen, nodes: screen.nodes.map((node) => node.id === 'B'
    ? { ...node, groupId: 'set', tagBindings: { cmdClose: 'W1', interlock: 'Guard' } }
    : { ...node, groupId: node.id === 'bus' ? 'set' : undefined }) })
  const { inspect, bind } = dropActions(app)
  app.select('A')
  expect(inspect('B1', ['B', 'A']).message).toContain('锁定')
  expect(inspect('T1', ['bus', 'A']).message).toContain('锁定')
  expect(app.history.canUndo()).toBe(false)
  const member = app.model.getCell('B')
  member.replaceData({ ...member.getData(), locked: false })
  const before = app.read()
  expect(inspect('T1', ['B', 'A']).tone).toBe('reject')
  expect(inspect('W1', ['B']).tone).toBe('reject')
  const plan = inspect('B1', ['B', 'A'], { x: 660, y: 308 })
  expect(plan.tone).toBe('bind')
  expect(bind(plan, 'cmdClose').ok).toBe(false)
  expect(bind(plan, 'interlock').ok).toBe(false)
  expect(bind(plan, 'status').ok).toBe(true)
  expect(app.read()).toEqual({ ...before, nodes: before.nodes.map((node) => node.id === 'B'
    ? { ...node, tagBindings: { ...node.tagBindings, status: 'B1' } } : node) })
  expect(app.selected()).toEqual(['B', 'bus'])
  app.history.undo()
  expect(app.read()).toEqual(before)
  expect(app.selected()).toEqual(['A'])
})

it('asks for occupied, ambiguous and unit-changing slots and rejects stale replies', () => {
  const app = setup({ ...screen, edges: [], nodes: [
    { ...screen.nodes[0], widgetId: 'numeric-box', props: { unit: 'kV' } },
    { ...screen.nodes[1], widgetId: 'synchroscope', tagBindings: {} },
    { ...screen.nodes[2], widgetId: 'analog-gauge', locked: false, tagBindings: { value: 'old' } },
  ] })
  const { inspect, bind, tags } = dropActions(app)
  tags.set('old', { ...tags.get('T1')!, id: 'old' })
  const unit = inspect('T1', ['bus'])
  const sync = inspect('T1', ['A'])
  const replace = inspect('T1', ['B'])
  for (const plan of [unit, sync, replace]) expect(plan.tone).toBe('choose')
  expect(app.history.canUndo()).toBe(false)
  expect(bind(sync, 'phaseDiff').ok).toBe(true)
  expect(app.read().nodes[1].tagBindings).toEqual({ phaseDiff: 'T1' })
  expect(bind(replace, 'value').message).toContain('当前量程 0–15')
  app.history.undo()
  expect(bind(replace, 'value').ok).toBe(false)
  tags.delete('T1')
  expect(bind(unit, 'value').ok).toBe(false)
  expect(app.history.canRedo()).toBe(true)
  expect(app.read().nodes[2].tagBindings).toEqual({ value: 'old' })
})

it('requires a clear surface before creating, including rotated nodes at 2x zoom and pan', () => {
  const app = setup({ ...screen, edges: [], nodes: [{ ...screen.nodes[0], rotation: 90 }] })
  const { inspect } = dropActions(app)
  // Rotated column centered on (180,32). The old horizontal footprint is now blank.
  expect(inspect('T1', ['surface'], { x: 400, y: 310 }).tone).toBe('reject')
  expect(inspect('T1', ['surface'], { x: 200, y: 114 }).tone).toBe('create')
  expect(inspect('T1', []).tone).toBe('reject')
  expect(inspect('missing', ['surface']).tone).toBe('reject')
  expect(app.history.canUndo()).toBe(false)
})

function groupedVariables(source: ScreenJson = { ...screen, nodes: [], edges: [] }) {
  const app = setup(source)
  const { add, tags } = variableActions(app)
  for (const id of ['A', 'B', 'C']) {
    tags.set(id, { ...tags.get('T1')!, id })
    add(id, { x: 300, y: 210 })
  }
  const [a, b] = app.read().nodes.slice(-3)
  app.select(a.id, b.id)
  app.run('group')
  app.run('clear')
  app.select(b.id)
  return app
}

const variableOrder = (draft: ScreenJson) => draft.nodes.map((node) => node.tagBindings.value).join('')

it.each(['copy', 'duplicate'] as const)('keeps unsaved equal-layer nodes in creation order on %s from B', (command) => {
  const { run, read, history } = groupedVariables()
  const before = read()
  const depth = history.getUndoSize()
  run(command)
  if (command === 'copy') run('paste')
  const after = read()
  expect(variableOrder(after)).toBe('ABCAB')
  expect(after.nodes.every((node) => node.zIndex === 1 && !Object.hasOwn(node, 'hmiOrder'))).toBe(true)
  expect(history.getUndoSize()).toBe(depth + 1)
  history.undo()
  expect(read()).toEqual(before)
  history.redo()
  expect(read()).toEqual(after)
  expect(setup(after).read()).toEqual(after)
})

it.each(['cut', 'delete'] as const)('restores unsaved equal-layer nodes on both undos of %s', (command) => {
  const { run, read, history, clipboard } = groupedVariables()
  const before = read()
  const depth = history.getUndoSize()
  run(command)
  for (let i = 0; i < 2; i++) {
    expect(variableOrder(read())).toBe('C')
    expect(history.getUndoSize()).toBe(depth + 1)
    history.undo()
    expect(variableOrder(read())).toBe('ABC')
    if (i === 0) history.redo()
  }
  expect(setup(read()).read()).toEqual(before)
  if (command === 'cut') expect(clipboard.fragment?.nodes).toEqual(before.nodes.slice(0, 2))
})

it('remounts saved and unsaved equal-layer views in order and honors an explicit layer move', ({ onTestFinished }) => {
  const source = { ...screen, edges: [], nodes: [{ ...screen.nodes[0], zIndex: 1, tagBindings: { value: 'S' } }] }
  const { model, select, run, read, history } = groupedVariables(source)
  const unbind = bindLayerOrder({
    on: model.on.bind(model), off: model.off.bind(model), getCellById: model.getCell.bind(model),
  } as unknown as Graph, source)

  // X6 inserts each view at the end of its layer before emitting view:mounted.
  const views: View[] = []
  class View {
    constructor(readonly cell: Cell) {}
    get previousSibling(): View | undefined { return views[views.indexOf(this) - 1] }
    getAttribute(name: string) { return name === 'data-cell-id' ? this.cell.id : null }
    parentNode = {
      insertBefore(child: View, before: View) {
        views.splice(views.indexOf(child), 1)
        views.splice(views.indexOf(before), 0, child)
      },
    }
  }
  vi.stubGlobal('SVGElement', View)
  onTestFinished(() => { unbind(); vi.unstubAllGlobals() })
  const render = () => {
    views.length = 0
    const nodes = model.getNodes().sort((a, b) => a.getZIndex()! - b.getZIndex()!)
    for (const cell of nodes) {
      const container = new View(cell)
      views.push(container)
      model.trigger('view:mounted', { view: { cell, container } })
    }
    return views.map(({ cell }) => cell.getData<ScreenNode>().tagBindings.value).join('')
  }
  select(read().nodes[1].id)
  run('delete')
  history.undo()
  expect(variableOrder(read())).toBe('SABC')
  expect(render()).toBe('SABC')
  run('bringForward')
  expect(render()).toBe('SCAB')
  const reopened = setup(read()).read()
  reopened.nodes.sort((a, b) => a.zIndex! - b.zIndex!)
  expect(variableOrder(reopened)).toBe('SCAB')
  history.undo()
  expect(render()).toBe('SABC')

  // X6 can mount S in layer 1 before moving the view for C to its new layer.
  // That pending move must not leave S above A and B after the batch finishes.
  const [saved, a, b, leaving] = views
  leaving.cell.setZIndex(2)
  views.splice(0, views.length, a, b, leaving, saved)
  model.trigger('view:mounted', { view: { cell: saved.cell, container: saved } })
  views.splice(views.indexOf(leaving), 1)
  expect(views.map(({ cell }) => cell.getData<ScreenNode>().tagBindings.value).join('')).toBe('SAB')
})

it('creates only a saved readable display, centered at a transformed drop in one step', () => {
  const app = setup()
  const { history, read, selected, select } = app
  const { add, tags } = variableActions(app)
  select('A')
  for (const id of ['T1 ', 'missing', 'W1']) expect(add(id)).toBeTruthy()
  expect(add('T1', { x: Infinity, y: 100 })).toBeTruthy()
  expect(history.getUndoSize()).toBe(0)
  expect(read()).toEqual(screen)
  add('T1', { x: 300, y: 210 })
  const added = read()
  expect(added.nodes[3]).toMatchObject({
    widgetId: 'numeric-box', width: 180, height: 56, x: 40, y: 52, tagBindings: { value: 'T1' },
    props: { label: '温度', unit: '℃', align: 'center' },
  })
  expect(selected()).toEqual([added.nodes[3].id])
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(selected()).toEqual(['A'])
  expect(read()).toEqual(screen)
  history.redo()
  expect(read()).toEqual(added)
  expect(selected()).toEqual([added.nodes[3].id])
  tags.delete('T1')
  expect(add('T1')).toBeTruthy()
  add('B1')
  expect(read().nodes[4]).toMatchObject({
    widgetId: 'status-badge', tagBindings: { state: 'B1' }, props: { blink: false },
  })
  expect(history.getUndoSize()).toBe(2)
  expect(read().edges).toEqual(screen.edges)
})

it('places three button additions in nearby clear rows at 2x zoom and honors an explicit drop on the same spot', () => {
  const app = setup({ ...screen, nodes: [], edges: [] })
  const { add, tags } = variableActions(app)
  const ids = ['HmiTrial.Temp', 'Cooling.Voltage', 'HmiTrial.Speed']
  for (const id of ids) {
    tags.set(id, { ...tags.get('T1')!, id })
    add(id)
  }
  const { nodes } = app.read()
  expect(nodes.map((node) => node.tagBindings.value)).toEqual(ids)
  expect(nodes.map(({ x, y }) => [x, y])).toEqual([[110, 122], [110, 190], [110, 54]])
  expect(app.history.getUndoSize()).toBe(3)
  app.history.undo()
  expect(app.read().nodes).toEqual(nodes.slice(0, 2))
  app.history.redo()
  expect(app.read().nodes).toEqual(nodes)
  add('T1', { x: 440, y: 350 })
  expect(app.read().nodes[3]).toMatchObject({ x: 110, y: 122 })
  expect(app.history.getUndoSize()).toBe(4)
})

it('uses horizontal room when the viewport is short and staggers widgets even when a second one cannot fit', () => {
  for (const [width, height] of [[1200, 120], [400, 150], [300, 100]]) {
    const app = setup({ ...screen, nodes: [], edges: [] })
    const { add } = variableActions(app, width, height)
    add('T1')
    add('T1')
    add('T1')
    const { nodes } = app.read()
    expect(new Set(nodes.map(({ x, y }) => [x, y].join(','))).size).toBe(3)
    if (width === 1200) expect(nodes.map((node) => node.x)).toEqual([210, 18, 402])
    if (width >= 400) {
      expect(nodes.every((node) => node.x >= 0 && node.y >= 0 &&
        node.x + node.width <= width / 2 && node.y + node.height <= height / 2)).toBe(true)
    }
  }
})

it('allows unrelated locked ties and rejects only order changes that must split such a tie', () => {
  const source = { ...screen, edges: [], nodes: ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({
    ...screen.nodes[1], id, zIndex: 2, locked: i === 0 || i === 2,
  })) }
  const { select, run, history, read } = setup(source)
  select('d')
  expect(run('bringForward')).toBeUndefined()
  expect(read().nodes.slice(0, 3)).toEqual(source.nodes.slice(0, 3))
  expect(read().nodes[3].zIndex).toBeGreaterThan(read().nodes[4].zIndex!)
  history.undo()
  select('d')
  expect(run('sendBackward')).toContain('锁定')
  expect(history.getUndoSize()).toBe(0)
  expect(history.getRedoSize()).toBe(1)
  expect(read()).toEqual(source)
})
