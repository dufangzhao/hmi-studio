import type { Edge, Model, Node } from '@antv/x6'
import type { ScreenJson, ScreenNode } from '../contracts'
import { widgetManifests } from '../core/widgetRegistry'
import { stableJson } from '../core/stableJson'
import { nodeFromX6Cell, screenToX6Cells, x6ToScreenJson } from './serialization'
import type { HmiEdgeCell, HmiNodeCell, ManifestLookup } from './serialization'
import type { DetachedTerminal } from './screenHistory'

/**
 * AI 提案应用事务名。
 *
 * 必须与画布其它写入（`update-node` / `swap-widget` / 拖拽批处理）区分开：
 * X6 `History` 以批处理为撤销粒度，嵌套批会被外层吸收，独立名字才能保证
 * 「一次 `Ctrl+Z` 完整回退整批 AI 变更」。
 */
export const AI_APPLY_BATCH = 'ai-apply'

/**
 * 画布写入的最小宿主接口。
 *
 * 生产实现是 AntV X6 `Graph`，单测实现是等价的 X6 `Model` + `History`：
 * 两者共享同一套模型/批处理/撤销语义，因此增量同步算法可以在无 DOM 的
 * Node 环境里被**真实事务与撤销栈**验证，而不是靠 mock 断言调用次数。
 */
export interface SnapshotGraphHost {
  model: Model
  batchUpdate<T>(name: string, execute: () => T): T
  getNodes(): readonly Node[]
  getEdges(): readonly Edge[]
  addNode(cell: HmiNodeCell): unknown
  addEdge(cell: HmiEdgeCell): unknown
  removeCells(cells: (Node | Edge)[]): unknown
  unselect(cells: (Node | Edge)[]): unknown
}

export interface SnapshotApplyStats {
  addedNodes: string[]
  modifiedNodes: string[]
  removedNodes: string[]
  addedEdges: string[]
  modifiedEdges: string[]
  removedEdges: string[]
}

export interface SnapshotApplyResult {
  /** 实际写入画布后的画面（元数据与顺序取自画布回读）。 */
  applied: ScreenJson
  stats: SnapshotApplyStats
}

/** 边在画面里的 ID：X6 单 ID 命名空间下与节点撞名时使用 `edge:` 前缀的 cell ID。 */
export function screenEdgeIdOf(edge: Edge): string {
  return edge.getData<HmiEdgeCell['data'] | undefined>()?.screenEdgeId ?? edge.id
}

function screenEdgeIdOfCell(cell: HmiEdgeCell): string {
  return cell.data.screenEdgeId ?? cell.id
}

function terminalKey(terminal: HmiEdgeCell['source']) {
  if (terminal && typeof terminal === 'object' && 'cell' in terminal) {
    return [terminal.cell, terminal.port]
  }
  return terminal ?? null
}

function routeKey(route: HmiEdgeCell['router'] | HmiEdgeCell['connector']) {
  return typeof route === 'string' ? { name: route } : route ?? null
}

function edgeCellKey(cell: HmiEdgeCell): string {
  const { screenEdgeId: _id, ...data } = cell.data
  return stableJson([
    terminalKey(cell.source), terminalKey(cell.target), data,
    cell.vertices ?? [], routeKey(cell.router), routeKey(cell.connector), cell.zIndex ?? 0,
  ])
}

/**
 * 就地更新保留节点的几何、层级与业务数据，并同步端口定义。
 *
 * 端口随连线集合与母线 `portCount`/`portSides` 动态解析，因此由调用方传入
 * 目标端口定义，保证与 `screenToX6Cells` 生成的完全一致。
 */
export function writeNodeCell(cell: Node, next: ScreenNode, ports: HmiNodeCell['ports']): void {
  cell.replaceData(structuredClone(next))
  cell.position(next.x, next.y)
  cell.resize(next.width, next.height)
  cell.rotate(next.rotation ?? 0, { absolute: true })
  cell.setZIndex(next.zIndex ?? 0)
  cell.setProp('ports', ports)
}

function writeEdgeCell(edge: Edge, wanted: HmiEdgeCell): void {
  edge.setProp('source', wanted.source)
  edge.setProp('target', wanted.target)
  const { screenEdgeId: _id, ...data } = wanted.data
  const logicalId = screenEdgeIdOfCell(wanted)
  edge.replaceData(edge.id === logicalId ? data : { ...data, screenEdgeId: logicalId })
  edge.setVertices(wanted.vertices ?? [])
  if (wanted.router) edge.setRouter(routeKey(wanted.router)!)
  else edge.removeRouter()
  if (wanted.connector) edge.setConnector(routeKey(wanted.connector)!)
  else edge.removeConnector()
  edge.setLabels(wanted.labels ?? [])
  edge.setZIndex(wanted.zIndex ?? 0)
  const attrs = structuredClone(wanted.attrs)
  if (attrs?.selection) attrs.selection.strokeWidth = edge.attr('selection/strokeWidth')
  edge.setAttrs(attrs, { overwrite: true })
}

/**
 * 在**单个** `batchUpdate` 事务内把 `next` 增量同步到画布。
 *
 * 调用方必须处于编辑态：运行态画布没有 `History` 与编辑端口，不做写入。
 */
export function applyScreenSnapshot(
  host: SnapshotGraphHost,
  next: ScreenJson,
  manifests: ManifestLookup = widgetManifests,
  onApplied?: (changed: boolean) => void,
): SnapshotApplyResult {
  const target = screenToX6Cells(next, manifests, 'edit')
  const targetNodes = new Map(target.nodes.map((cell) => [cell.id, cell]))
  const targetEdges = new Map(target.edges.map((cell) => [screenEdgeIdOfCell(cell), cell]))
  const stats: SnapshotApplyStats = {
    addedNodes: [], modifiedNodes: [], removedNodes: [],
    addedEdges: [], modifiedEdges: [], removedEdges: [],
  }

  host.batchUpdate(AI_APPLY_BATCH, () => {
    const currentNodes = new Map<string, Node>(host.getNodes().map((node) => [node.id, node]))
    const currentEdges = new Map<string, Edge>(host.getEdges().map((edge) => [screenEdgeIdOf(edge), edge]))

    const droppedEdges: Edge[] = []
    const changedEdges: [Edge, HmiEdgeCell][] = []
    const detached: DetachedTerminal[] = []
    for (const [id, edge] of currentEdges) {
      const wanted = targetEdges.get(id)
      if (!wanted) {
        droppedEdges.push(edge)
        stats.removedEdges.push(id)
        continue
      }
      if (edgeCellKey(edge.toJSON() as HmiEdgeCell) !== edgeCellKey(wanted)) {
        changedEdges.push([edge, wanted])
        stats.modifiedEdges.push(id)
      }
      for (const end of ['source', 'target'] as const) {
        const previous = edge.getTerminal(end)
        if (!('cell' in previous) || typeof previous.cell !== 'string') continue
        const node = targetNodes.get(previous.cell)
        const ports = node?.ports
        if (node && (!previous.port || (ports && !Array.isArray(ports) &&
          ports.items?.some((port) => port.id === previous.port)))) continue
        detached.push({ edgeId: edge.id, end, previous })
        edge.setProp(end, { x: 0, y: 0 }, { hmiDetach: true })
      }
    }
    // X6 removes edges attached to a deleted node or port. Record temporary detachments
    // separately so redo detaches first and undo reconnects after the old ports exist.
    if (detached.length) host.model.trigger('hmi:detach', { cell: host.model, terminals: detached })

    const droppedNodes: Node[] = []
    for (const [id, node] of currentNodes) {
      if (targetNodes.has(id)) continue
      droppedNodes.push(node)
      stats.removedNodes.push(id)
    }
    const dropped = [...droppedEdges, ...droppedNodes]
    if (dropped.length) {
      host.unselect(dropped)
      host.removeCells(dropped)
    }

    for (const [id, node] of currentNodes) {
      const wanted = targetNodes.get(id)
      if (!wanted) continue
      const current = node.toJSON() as HmiNodeCell
      const changed = stableJson(nodeFromX6Cell(current)) !== stableJson(wanted.data) ||
        stableJson(node.getProp('ports')) !== stableJson(wanted.ports)
      if (!changed) continue
      writeNodeCell(node, wanted.data, wanted.ports)
      stats.modifiedNodes.push(id)
    }

    for (const cell of target.nodes) {
      if (currentNodes.has(cell.id)) continue
      host.addNode(cell)
      stats.addedNodes.push(cell.id)
    }

    for (const [edge, cell] of changedEdges) writeEdgeCell(edge, cell)
    for (const cell of target.edges) {
      const id = screenEdgeIdOfCell(cell)
      if (currentEdges.has(id)) continue
      host.addEdge(cell)
      stats.addedEdges.push(id)
    }
    onApplied?.(Object.values(stats).some((ids) => ids.length > 0))
  })

  return {
    applied: x6ToScreenJson(next, {
      nodes: host.getNodes().map((node) => node.toJSON() as HmiNodeCell),
      edges: host.getEdges().map((edge) => edge.toJSON() as HmiEdgeCell),
    }),
    stats,
  }
}
