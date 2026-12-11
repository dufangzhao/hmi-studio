import { Model, Node } from '@antv/x6/es/index.js'
import type { Edge } from '@antv/x6'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScreenJson, WidgetManifest } from '../contracts'
import { applyScreenSnapshot, AI_APPLY_BATCH } from './applyScreenSnapshot'
import type { SnapshotGraphHost } from './applyScreenSnapshot'
import { HMI_NODE_SHAPE, screenToX6Cells, x6ToScreenJson } from './serialization'
import type { HmiEdgeCell, HmiNodeCell } from './serialization'
import { ScreenHistory } from './screenHistory'
import { applyScreenMeta, diffScreenMeta } from '../app/screenMeta'
import type { ScreenMetaDraft } from '../app/screenMeta'

// Use the same X6 implementation as the browser build. The package's Node entry
// points at CommonJS files under a package marked as ESM.
vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))

/**
 * 无 DOM 环境下 `@antv/x6-react-shape` 无法挂载 React 视图，但本测试只验证
 * **模型层**的增量同步与撤销语义，因此注册一个等价的基础节点定义占位。
 * 端口、位置、数据等 `NodeMetadata` 字段与 React Shape 完全一致。
 */
beforeAll(() => {
  if (!Node.registry.exist(HMI_NODE_SHAPE)) {
    Node.define({ shape: HMI_NODE_SHAPE, width: 60, height: 40 })
  }
})

/**
 * 真实 X6 `Model` + `History` 的无 DOM 宿主。
 *
 * 与 `Graph` 共享同一套模型/批处理/撤销实现，只是不需要 SVG 容器；
 * 因此「单事务写入 + 一次 undo 完整回退」在 Node 环境里是被真实事务验证的，
 * 不是靠 mock 断言调用次数。
 *
 * 注意：测试从 `@antv/x6/es/index.js` 取 ESM 构建，而源码类型来自 `lib` 的
 * CJS 声明；两份 `.d.ts` 的 protected 成员互不兼容，故在此做一次局部断言。
 */
function createHost() {
  const model = new Model()
  let meta: ScreenMetaDraft = {}
  const history = new ScreenHistory((next) => { meta = next })
  history.init({ model, trigger: () => undefined } as never)
  const batches: string[] = []
  model.on('batch:start', ({ name }: { name: string }) => { batches.push(name) })
  const selection = new Set<string>()
  const host: SnapshotGraphHost = {
    model: model as never,
    batchUpdate: (name, execute) => model.batchUpdate(name as never, execute),
    getNodes: () => model.getNodes() as never,
    getEdges: () => model.getEdges() as never,
    addNode: (cell: HmiNodeCell) => model.addNode(cell as never),
    addEdge: (cell: HmiEdgeCell) => model.addEdge(cell as never),
    removeCells: (cells) => model.removeCells(cells as never),
    unselect: (cells) => { cells.forEach(({ id }) => selection.delete(id)) },
  }
  return {
    host, model, history, batches,
    selection,
    get meta() { return meta },
  }
}

const busbar: WidgetManifest = {
  schemaVersion: '1.0', id: 'busbar', name: 'Busbar', version: '1', category: 'electrical', renderKind: 'svg',
  defaultSize: { width: 100, height: 24 }, resizable: true, rotatable: true,
  propsSchema: {}, tagSlots: {}, ports: [], dynamicPorts: true, topology: { role: 'conductor' }, themeTokens: [],
}
const box: WidgetManifest = {
  schemaVersion: '1.0', id: 'box', name: 'Box', version: '1', category: 'display', renderKind: 'svg',
  defaultSize: { width: 60, height: 40 }, resizable: true, rotatable: true,
  propsSchema: {}, tagSlots: {}, ports: [
    { id: 'top', side: 'top', offset: 0.5, electrical: true },
    { id: 'bottom', side: 'bottom', offset: 0.5, electrical: true },
  ], dynamicPorts: false,
  // 开关型拓扑需要显式导通条件；本测试只关心几何与连线同步，故给最小合法值。
  topology: { role: 'conductor', conduction: { mode: 'always', pairs: [['top', 'bottom']] } },
  themeTokens: [],
}
const manifests = new Map([[busbar.id, busbar], [box.id, box]])

const baseline: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '主接线', revision: 3, themeOverride: null,
  canvas: { width: 900, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    {
      id: 'N1', widgetId: 'busbar', x: 20, y: 100, width: 300, height: 24,
      props: { label: '3AH', portCount: 2, portOffsets: [0.2, 0.8] }, tagBindings: {},
    },
    { id: 'N2', widgetId: 'box', x: 40, y: 260, width: 60, height: 40, props: {}, tagBindings: {} },
    { id: 'N3', widgetId: 'box', x: 220, y: 260, width: 60, height: 40, props: {}, tagBindings: {} },
  ],
  edges: [
    { id: 'E1', source: { nodeId: 'N1', portId: 'p1' }, target: { nodeId: 'N2', portId: 'top' }, kind: 'cable' },
    { id: 'E2', source: { nodeId: 'N1', portId: 'p2' }, target: { nodeId: 'N3', portId: 'top' }, kind: 'cable' },
  ],
}

function seed(screen: ScreenJson) {
  const runtime = createHost()
  const cells = screenToX6Cells(screen, manifests, 'edit')
  for (const node of cells.nodes) runtime.host.addNode(node)
  for (const edge of cells.edges) runtime.host.addEdge(edge)
  // 初始化写入不属于用户操作，清空撤销栈让基线成为真正起点。
  runtime.history.clean()
  return runtime
}

function exportScreen(runtime: ReturnType<typeof createHost>, source: ScreenJson): ScreenJson {
  return x6ToScreenJson(source, {
    nodes: runtime.model.getNodes().map((node) => node.toJSON() as HmiNodeCell),
    edges: runtime.model.getEdges().map((edge) => edge.toJSON() as HmiEdgeCell),
  })
}

/** AI 提案：删除 N3/E2、修改 N2 位置与属性、新增 N4 与连线 E3/E4、改母线端口配置。 */
const proposal: ScreenJson = {
  ...baseline,
  nodes: [
    {
      id: 'N1', widgetId: 'busbar', x: 20, y: 100, width: 300, height: 24,
      props: { label: '3AH', portCount: 3, portOffsets: [0.2, 0.5, 0.8] }, tagBindings: {},
    },
    { id: 'N2', widgetId: 'box', x: 70, y: 300, width: 60, height: 40, props: { caption: 'QF1' }, tagBindings: {} },
    { id: 'N4', widgetId: 'box', x: 220, y: 320, width: 60, height: 40, props: {}, tagBindings: {} },
  ],
  edges: [
    { id: 'E1', source: { nodeId: 'N1', portId: 'p1' }, target: { nodeId: 'N2', portId: 'top' }, kind: 'cable' },
    {
      id: 'E3', source: { nodeId: 'N1', portId: 'p3' }, target: { nodeId: 'N4', portId: 'top' },
      kind: 'bus', voltageLevel: '10kV', label: '馈线',
    },
    {
      id: 'E4', source: { nodeId: 'N2', portId: 'bottom' }, target: { nodeId: 'N4', portId: 'top' },
      kind: 'signal', vertices: [{ x: 100, y: 400 }, { x: 250, y: 400 }],
    },
  ],
}

describe('applyScreenSnapshot', () => {
  it('applies every add/modify/remove inside one ai-apply transaction and matches the proposal exactly', () => {
    const runtime = seed(baseline)
    const before = exportScreen(runtime, baseline)
    expect(before).toStrictEqual(baseline)
    // 记下未被提案触及的连线对象身份，稍后验证它没有被无谓重建。
    const untouchedEdge = runtime.model.getCell('E1')
    for (const id of ['N2', 'N3', 'E1', 'E2']) runtime.selection.add(id)

    const result = applyScreenSnapshot(runtime.host, proposal, manifests)

    // 最外层是唯一的 `ai-apply` 事务；X6 内部的 `remove`/`resize` 等嵌套批
    // 被该事务吸收（见下方 undoSize === 1），因此撤销栈只产生一条命令。
    expect(runtime.batches[0]).toBe(AI_APPLY_BATCH)
    expect(runtime.history.getUndoSize()).toBe(1)
    expect([...runtime.selection]).toEqual(['N2', 'E1'])

    expect(result.stats).toEqual({
      addedNodes: ['N4'],
      modifiedNodes: ['N1', 'N2'],
      removedNodes: ['N3'],
      addedEdges: ['E3', 'E4'],
      modifiedEdges: [],
      removedEdges: ['E2'],
    })

    // 画布回读与提案逐字段一致（含母线 portSides、正交路由、标签与顶点）。
    const applied = exportScreen(runtime, proposal)
    expect(applied).toStrictEqual(proposal)
    expect(result.applied).toStrictEqual(proposal)
    // 未变的连线仍是同一个 cell 对象：没有被删旧建新，撤销栈里也不会多出噪声。
    expect(runtime.model.getCell('E1')).toBe(untouchedEdge)
  })

  it('reverts the whole batch with a single undo and restores it with redo', () => {
    const runtime = seed(baseline)
    const snapshot = exportScreen(runtime, baseline)
    applyScreenSnapshot(runtime.host, proposal, manifests)
    expect(runtime.history.canUndo()).toBe(true)

    runtime.history.undo()

    expect(runtime.history.canRedo()).toBe(true)
    expect(runtime.history.getUndoSize()).toBe(0)
    // 一次 undo 必须完整回到基线：节点、连线、顶点、母线端口全部还原。
    expect(exportScreen(runtime, snapshot)).toStrictEqual(baseline)

    runtime.history.redo()

    expect(runtime.history.canRedo()).toBe(false)
    expect(exportScreen(runtime, proposal)).toStrictEqual(proposal)
  })

  it('keeps node order and untouched cells stable across repeated applications', () => {
    const runtime = seed(baseline)
    applyScreenSnapshot(runtime.host, proposal, manifests)
    const first = exportScreen(runtime, proposal)
    // 同一提案再应用一次：应无新增/删除，也不产生新的撤销条目。
    const again = applyScreenSnapshot(runtime.host, proposal, manifests)
    expect(again.stats.addedNodes).toEqual([])
    expect(again.stats.removedNodes).toEqual([])
    expect(again.stats.addedEdges).toEqual([])
    expect(again.stats.removedEdges).toEqual([])
    expect(exportScreen(runtime, proposal)).toStrictEqual(first)
  })

  it('edits the same selected edge in place and undoes endpoint and vertex changes together', () => {
    const runtime = seed(baseline)
    const edge = runtime.model.getCell('E1')
    runtime.selection.add('E1')
    const moved: ScreenJson = {
      ...baseline,
      edges: [
        { ...baseline.edges[0], source: { nodeId: 'N1', portId: 'p2' }, vertices: [{ x: 80, y: 170 }] },
        baseline.edges[1],
      ],
    }
    const result = applyScreenSnapshot(runtime.host, moved, manifests)
    expect(result.stats.modifiedEdges).toEqual(['E1'])
    expect(result.stats.addedEdges).toEqual([])
    expect(runtime.model.getCell('E1')).toBe(edge)
    expect([...runtime.selection]).toEqual(['E1'])
    expect(exportScreen(runtime, moved)).toStrictEqual(moved)
    expect(runtime.history.getUndoSize()).toBe(1)
    runtime.history.undo()
    expect(exportScreen(runtime, baseline)).toStrictEqual(baseline)
    runtime.history.redo()
    expect(exportScreen(runtime, moved)).toStrictEqual(moved)
    expect(runtime.model.getCell('E1')).toBe(edge)
  })

  it('keeps a rewired edge when its old endpoint node and port are removed', () => {
    const runtime = seed(baseline)
    const edge = runtime.model.getCell('E1')
    const moved: ScreenJson = {
      ...baseline,
      nodes: [
        { ...baseline.nodes[0], props: { portCount: 1 } },
        baseline.nodes[2],
      ],
      edges: [{
        ...baseline.edges[0], source: { nodeId: 'N1', portId: 'p1' },
        target: { nodeId: 'N3', portId: 'bottom' }, vertices: [{ x: 80, y: 170 }],
      }, {
        ...baseline.edges[1], source: { nodeId: 'N1', portId: 'p1' },
      }],
    }
    const edgeAtRemovedPort = runtime.model.getCell('E2')
    applyScreenSnapshot(runtime.host, moved, manifests)
    expect(runtime.model.getCell('E1')).toBe(edge)
    expect(runtime.model.getCell('E2')).toBe(edgeAtRemovedPort)
    expect(exportScreen(runtime, baseline)).toStrictEqual(moved)
    expect(runtime.history.getUndoSize()).toBe(1)
    runtime.history.undo()
    expect(exportScreen(runtime, baseline)).toStrictEqual(baseline)
    runtime.history.redo()
    expect(exportScreen(runtime, baseline)).toStrictEqual(moved)
    expect(runtime.model.getCell('E1')).toBe(edge)
    expect(runtime.model.getCell('E2')).toBe(edgeAtRemovedPort)
  })

  it.each([false, true])('stores metadata and cells together, with cell edits = %s', (withCells) => {
    const runtime = seed(baseline)
    const changed = {
      ...(withCells ? proposal : baseline), title: '主接线更新', themeOverride: 'control-dark',
      canvas: { width: 920, height: 680, gridSize: 20, backgroundToken: '--hmi-bg-panel' },
    }
    const nextMeta = diffScreenMeta(baseline, changed)
    applyScreenSnapshot(runtime.host, changed, manifests, () => {
      runtime.history.recordAiApply({ prevMeta: {}, nextMeta }, true)
    })
    expect(runtime.history.getUndoSize()).toBe(1)
    const savingTx = runtime.history.getUnsavedAiTxId()
    expect(savingTx).toBeGreaterThan(0)
    runtime.history.undo()
    expect(runtime.meta).toEqual({})
    expect(exportScreen(runtime, baseline)).toStrictEqual(baseline)
    expect(runtime.history.getUnsavedAiTxId()).toBe(0)
    runtime.history.redo()
    expect(applyScreenMeta(exportScreen(runtime, baseline), runtime.meta)).toStrictEqual(changed)
    expect(runtime.history.getUnsavedAiTxId()).toBe(savingTx)

    runtime.history.recordAiApply({ prevMeta: nextMeta, nextMeta: {} }, true)
    const newerTx = runtime.history.getUnsavedAiTxId()
    expect(newerTx).toBeGreaterThan(savingTx)
    runtime.history.markAiChangesSaved(savingTx)
    expect(runtime.history.getUnsavedAiTxId()).toBe(newerTx)
    runtime.history.undo()
    expect(runtime.history.getUnsavedAiTxId()).toBe(0)
  })

  it('removes a node and every incident edge in the same transaction', () => {
    const runtime = seed(baseline)
    const trimmed: ScreenJson = {
      ...baseline,
      nodes: baseline.nodes.filter(({ id }) => id !== 'N2'),
      edges: baseline.edges.filter(({ id }) => id !== 'E1'),
    }
    const result = applyScreenSnapshot(runtime.host, trimmed, manifests)
    expect(result.stats.removedNodes).toEqual(['N2'])
    expect(result.stats.removedEdges).toEqual(['E1'])
    expect(runtime.history.getUndoSize()).toBe(1)
    expect(exportScreen(runtime, trimmed)).toStrictEqual(trimmed)
    runtime.history.undo()
    expect(exportScreen(runtime, baseline)).toStrictEqual(baseline)
  })
})
