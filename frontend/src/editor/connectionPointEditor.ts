import type { ScreenEdge, ScreenNode, WidgetManifest, WidgetPort } from '../contracts'
import { parseConnectionPoints, portPosition } from '../core/connectionPoints'
import { resolveBusbarPorts } from '../core/widgetRegistry'

/**
 * 属性面板中的连接点编辑模型。
 *
 * 画布与保存接口只认 `props.connectionPoints` 的 `{id, side, offset}` 三项；
 * 本模块只负责「当前有效点 → 可视化/编辑 → 一次完整的 props 写回」。
 * 旧工程没有该属性时沿用 `resolveBusbarPorts()`（`enabledPorts`/清单默认值），
 * 只有用户主动编辑后才写入完整列表并移除旧 `enabledPorts`。
 */
export type ConnectionSide = WidgetPort['side']

export interface ConnectionPoint {
  id: string
  side: ConnectionSide
  offset: number
}

export const CONNECTION_SIDES: readonly ConnectionSide[] = ['top', 'right', 'bottom', 'left']

export const CONNECTION_SIDE_LABELS: Record<ConnectionSide, string> = {
  top: '上边',
  right: '右边',
  bottom: '下边',
  left: '左边',
}

export const CONNECTION_SIDE_SHORT: Record<ConnectionSide, string> = {
  top: '上',
  right: '右',
  bottom: '下',
  left: '左',
}

/** 当前完整有效连接点：显式列表优先，否则沿用旧 `enabledPorts`/清单默认值。 */
export function readConnectionPoints(
  node: ScreenNode, manifest: WidgetManifest, edges: readonly ScreenEdge[],
): ConnectionPoint[] {
  return resolveBusbarPorts(node, manifest, edges).map(({ id, side, offset }) => ({ id, side, offset }))
}

/** `connectionPoints` 存在但无法按工程规则解析：保存接口会拒绝，面板需明确提示。 */
export function hasInvalidConnectionPoints(node: ScreenNode): boolean {
  return Object.hasOwn(node.props, 'connectionPoints') &&
    parseConnectionPoints(node.props.connectionPoints) === undefined
}

export function usesLegacyConnectionPoints(node: ScreenNode): boolean {
  return !Object.hasOwn(node.props, 'connectionPoints')
}

/** 每个端口上的连线数量（同一端口两端都接在同一条线上只计 1 条）。 */
export function connectionCounts(
  edges: readonly ScreenEdge[], nodeId: string,
): Map<string, number> {
  const byPort = new Map<string, Set<string>>()
  for (const edge of edges) {
    for (const endpoint of [edge.source, edge.target]) {
      if (endpoint.nodeId !== nodeId) continue
      const ids = byPort.get(endpoint.portId)
      if (ids) ids.add(edge.id)
      else byPort.set(endpoint.portId, new Set([edge.id]))
    }
  }
  return new Map([...byPort].map(([portId, ids]) => [portId, ids.size]))
}

export function referencedPortIds(edges: readonly ScreenEdge[], nodeId: string): Set<string> {
  const ids = new Set<string>()
  for (const edge of edges) {
    for (const endpoint of [edge.source, edge.target]) {
      if (endpoint.nodeId === nodeId) ids.add(endpoint.portId)
    }
  }
  return ids
}

export interface ConnectionPointSummary {
  total: number
  connected: number
}

export function connectionPointSummary(
  points: readonly ConnectionPoint[], counts: ReadonlyMap<string, number>,
): ConnectionPointSummary {
  let connected = 0
  for (const point of points) {
    if ((counts.get(point.id) ?? 0) > 0) connected += 1
  }
  return { total: points.length, connected }
}

export function connectionPointStatusLabel(count: number): string {
  return count > 0 ? `已接线 · ${count} 条` : '未接线'
}

/** 位置百分比展示：最多两位小数，避免 0.30000000000000004 之类的浮点噪声。 */
export function formatOffsetPercent(offset: number): string {
  if (!Number.isFinite(offset)) return '0'
  return String(Math.round(offset * 10000) / 100)
}

export type ParsedOffset =
  | { ok: true; offset: number }
  | { ok: false; error: string }

/**
 * 解析用户输入的百分比。只接受 0-100 的十进制数，保留 4 位小数偏移精度；
 * 空值、非数字与越界都返回中文提示，不产生半成品草稿。
 */
export function parseOffsetPercent(text: string, originalOffset?: number): ParsedOffset {
  const value = text.trim()
  // 两位百分数只是显示值。未改动时保留工程的原始精度，包括只切换所在边的情况。
  if (originalOffset !== undefined && value === formatOffsetPercent(originalOffset)) {
    return { ok: true, offset: originalOffset }
  }
  if (value === '') return { ok: false, error: '请输入 0-100 之间的位置百分比。' }
  if (!/^\d+(?:\.\d*)?$/.test(value) && !/^\.\d+$/.test(value)) {
    return { ok: false, error: '位置需为 0-100 之间的数字。' }
  }
  const percent = Number(value)
  if (!Number.isFinite(percent)) return { ok: false, error: '位置需为 0-100 之间的数字。' }
  if (percent < 0 || percent > 100) {
    return { ok: false, error: '位置需在 0-100 之间（0 为左/上端，100 为右/下端）。' }
  }
  return { ok: true, offset: Math.round(percent * 100) / 10000 }
}

/**
 * 物理坐标重合检查：同一坐标既包括同边同位置，也包括相邻边共享的四个角点。
 * 使用极小容差，避免历史浮点值与用户输入在视觉上重合却被判为不同点。
 */
export function findPositionConflict(
  points: readonly ConnectionPoint[],
  candidate: Pick<ConnectionPoint, 'side' | 'offset'>,
  ignoreId?: string,
): ConnectionPoint | undefined {
  const target = portPosition(candidate)
  for (const point of points) {
    if (point.id === ignoreId) continue
    const position = portPosition(point)
    if (Math.abs(position.x - target.x) < 1e-9 && Math.abs(position.y - target.y) < 1e-9) return point
  }
  return undefined
}

export function connectionPointConflictMessage(point: ConnectionPoint): string {
  const position = portPosition(point)
  const near = (value: number, target: number) => Math.abs(value - target) < 1e-9
  const atCorner = (near(position.x, 0) || near(position.x, 1)) &&
    (near(position.y, 0) || near(position.y, 1))
  if (atCorner) return `该位置与连接点「${point.id}」在角点重合，请调整。`
  return `该位置与连接点「${point.id}」（${CONNECTION_SIDE_SHORT[point.side]} ${formatOffsetPercent(point.offset)}%）重合，请调整。`
}

/**
 * 新点编号：最小空闲的正整数 `pN`。已被连线引用、但暂时不在列表中的标识同样保留，
 * 避免旧连线被新点「冒名」占用；删除中间点不会重排其它编号。
 */
export function nextConnectionPointId(
  points: readonly ConnectionPoint[], edges: readonly ScreenEdge[], nodeId: string,
): string {
  const used = new Set(points.map((point) => point.id))
  for (const id of referencedPortIds(edges, nodeId)) used.add(id)
  let index = 1
  while (used.has(`p${index}`)) index += 1
  return `p${index}`
}

const OFFSET_CANDIDATES: readonly number[] = (() => {
  const values: number[] = [0.5, 0.25, 0.75]
  for (let index = 1; index <= 9; index += 1) values.push(index / 10)
  for (let index = 1; index <= 19; index += 1) values.push(index / 20)
  for (let index = 1; index <= 99; index += 1) values.push(index / 100)
  values.push(0, 1)
  const seen = new Set<number>()
  const result: number[] = []
  for (const value of values) {
    const rounded = Math.round(value * 10000) / 10000
    if (seen.has(rounded)) continue
    seen.add(rounded)
    result.push(rounded)
  }
  return result
})()

/** 在同一边上找一个不与任何现有点（含相邻边角点）重合的位置。 */
export function suggestConnectionOffset(
  side: ConnectionSide, points: readonly ConnectionPoint[],
): number | undefined {
  for (const offset of OFFSET_CANDIDATES) {
    if (!findPositionConflict(points, { side, offset })) return offset
  }
  return undefined
}

export interface AddConnectionPointResult {
  points: ConnectionPoint[]
  added?: ConnectionPoint
  error?: string
}

export function addConnectionPoint(
  points: readonly ConnectionPoint[],
  side: ConnectionSide,
  nodeId: string,
  edges: readonly ScreenEdge[],
): AddConnectionPointResult {
  const offset = suggestConnectionOffset(side, points)
  if (offset === undefined) {
    return {
      points: [...points],
      error: `“${CONNECTION_SIDE_LABELS[side]}”已没有可用空位，请先调整现有点位后再添加。`,
    }
  }
  const added: ConnectionPoint = { id: nextConnectionPointId(points, edges, nodeId), side, offset }
  return { points: [...points, added], added }
}

export function removeConnectionPoint(
  points: readonly ConnectionPoint[], id: string,
): ConnectionPoint[] {
  return points.filter((point) => point.id !== id)
}

export function updateConnectionPoint(
  points: readonly ConnectionPoint[],
  id: string,
  patch: Partial<Pick<ConnectionPoint, 'side' | 'offset'>>,
): ConnectionPoint[] {
  return points.map((point) => (point.id === id ? { ...point, ...patch, id: point.id } : point))
}

/** 已接线点禁止直接删除；返回给用户的中文提示，未接线时返回 null。 */
export function connectionPointRemovalGuard(id: string, count: number): string | null {
  if (count <= 0) return null
  return `连接点「${id}」已有 ${count} 条连线，请先在画布上断开对应连线，再删除该连接点。`
}

/**
 * 一次完整的连接点编辑只产生一份 props：完整列表 + 删除旧 enabledPorts，
 * 其余属性（名称、图片、叠加层、拓扑角色等）原样保留，且绝不写 `electrical`。
 */
export function buildConnectionPointProps(
  node: ScreenNode, points: readonly ConnectionPoint[],
): Record<string, unknown> {
  const props = { ...node.props }
  delete props.enabledPorts
  props.connectionPoints = points.map(({ id, side, offset }) => ({ id, side, offset }))
  return props
}
