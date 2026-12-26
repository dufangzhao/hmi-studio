import type { EdgeMetadata, Node, NodeMetadata } from '@antv/x6'
import type {
  EdgeEndpoint, EdgeKind, ElectricalState, Point, ScreenEdge, ScreenJson, ScreenNode, TopologyState,
  WidgetManifest, WidgetPort,
} from '../contracts'
import { portPosition, supportsConnectionPoints } from '../core/connectionPoints'
import { normalizeAppearanceColor, resolveAppearanceColor } from '../core/appearanceColor'
import { resolveBusbarPorts } from '../core/widgetRegistry'

export const HMI_NODE_SHAPE = 'hmi-widget'
export type CanvasMode = 'run' | 'edit'
export type ManifestLookup = ReadonlyMap<string, WidgetManifest>

type EdgeData = Pick<ScreenEdge, 'kind' | 'voltageLevel' | 'label' | 'arrow' | 'color'> & { screenEdgeId?: string }
export interface HmiNodeCell extends NodeMetadata {
  id: string
  shape: typeof HMI_NODE_SHAPE
  data: ScreenNode
  hmiOrder?: number
}

export interface HmiEdgeCell extends EdgeMetadata {
  id: string
  shape: 'edge'
  data: EdgeData
  vertices?: Point[]
}

export interface CanvasCells {
  nodes: HmiNodeCell[]
  edges: HmiEdgeCell[]
}

const edgeStyles = {
  bus: { width: 4, dash: 'none', radius: 4 },
  cable: { width: 2.2, dash: 'none', radius: 4 },
  dashed: { width: 2, dash: '6 4', radius: 4 },
  signal: { width: 1.5, dash: '3 3', radius: 3 },
  mechanical: { width: 4, dash: 'none', radius: 2 },
} satisfies Record<EdgeKind, { width: number; dash: string; radius: number }>

export function edgeStrokeWidth(kind: EdgeKind | undefined): number {
  return kind && kind in edgeStyles ? edgeStyles[kind].width : edgeStyles.cable.width
}

export function topologyColor(state: ElectricalState): string {
  return `var(--hmi-${state})`
}

export function edgeLineAttrs(
  kind: EdgeKind,
  state: ElectricalState,
  arrow?: ScreenEdge['arrow'],
  customColor?: ScreenEdge['color'],
  mode: CanvasMode = 'run',
) {
  const style = edgeStyles[kind]
  const isMechanical = kind === 'mechanical'
  const resolvedCustom = resolveAppearanceColor(customColor)
  // 安全语义优先：
  // - 机械轴连线（非电气）：优先采用用户设置色，未设置时保持中性灰；
  // - 编辑态：有用户指定色时直接回显所选色，便于组态确认；
  // - 运行态：仅带电态采用用户指定色，失电与状态未知仍让位给工业安全语义色，防止误判带电。
  const color = isMechanical
    ? (resolvedCustom ?? 'var(--hmi-text-muted)')
    : resolvedCustom && (mode === 'edit' || state === 'energized')
      ? resolvedCustom
      : topologyColor(state)
  const marker = { name: 'block', width: 6, height: 6, fill: color, stroke: 'none' }
  const hasStart = arrow === 'start' || arrow === 'both'
  const hasEnd = arrow === 'end' || arrow === 'both' || (arrow === undefined && kind === 'signal')
  const showUnknownDash = !isMechanical && state === 'unknown' && (mode === 'run' || !resolvedCustom)
  return {
    stroke: color,
    strokeWidth: style.width,
    strokeDasharray: isMechanical ? style.dash : (showUnknownDash ? '6 4' : style.dash),
    sourceMarker: hasStart ? marker : null,
    targetMarker: hasEnd ? marker : null,
    pointerEvents: 'none',
  }
}

function escapeId(id: string): string {
  return encodeURIComponent(id).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

export function topologyPortKey(nodeId: string, portId: string): string {
  return `${escapeId(nodeId)}:${escapeId(portId)}`
}

function resolveNodePorts(node: ScreenNode, manifest: WidgetManifest | undefined, edges: readonly ScreenEdge[]) {
  return manifest ? resolveBusbarPorts(node, manifest, edges) : []
}

function endpointKey({ nodeId, portId }: EdgeEndpoint): string {
  return topologyPortKey(nodeId, portId)
}

function attachedPortKeys(edges: readonly ScreenEdge[], available?: ReadonlySet<string>): Set<string> {
  const attached = new Set<string>()
  for (const edge of edges) {
    const source = endpointKey(edge.source)
    const target = endpointKey(edge.target)
    if (available && (!available.has(source) || !available.has(target))) continue
    attached.add(source)
    attached.add(target)
  }
  return attached
}

export function createNodePorts(
  node: ScreenNode, manifest: WidgetManifest | undefined, edges: readonly ScreenEdge[], mode: CanvasMode,
  topology?: TopologyState,
): NodeMetadata['ports'] {
  return nodePortMetadata(node, resolveNodePorts(node, manifest, edges), mode,
    mode === 'run' ? attachedPortKeys(edges) : undefined, topology)
}

export type WidgetPortMetadata = ReturnType<Node['getPorts']>[number] & {
  widgetPort?: WidgetPort
  hmiVisible?: boolean
}

function nodePortMetadata(
  node: ScreenNode, ports: readonly WidgetPort[], mode: CanvasMode, attached?: ReadonlySet<string>, topology?: TopologyState,
): NodeMetadata['ports'] {
  return {
    groups: {
      absolute: {
        position: 'absolute',
        markup: [{ tagName: 'circle', selector: 'portBody' }],
        attrs: {
          portBody: {
            class: 'hmi-port',
            r: mode === 'edit' ? 4 : 0,
            magnet: mode === 'edit',
            pointerEvents: mode === 'edit' ? 'all' : 'none',
            strokeWidth: 1.5,
            fill: 'var(--hmi-surface)',
            stroke: 'var(--hmi-accent)',
          },
        },
      },
    },
    items: ports.map((port) => {
      const { x, y } = portPosition(port)
      const key = topologyPortKey(node.id, port.id)
      const hmiVisible = mode === 'edit' || attached?.has(key) === true
      return {
        id: port.id,
        group: 'absolute',
        args: { x: `${x * 100}%`, y: `${y * 100}%` },
        electrical: port.electrical,
        widgetPort: port,
        hmiVisible,
        attrs: mode === 'run' ? {
          portBody: {
            stroke: port.electrical === false ? 'var(--hmi-text-muted)' : topologyColor(topology?.ports[key] ?? 'unknown'),
            ...(hmiVisible && supportsConnectionPoints(node.widgetId) ? { r: 3.75 } : {}),
          },
        } : undefined,
      }
    }),
  }
}

export function nodeToX6Cell(
  node: ScreenNode, manifest: WidgetManifest | undefined, edges: readonly ScreenEdge[], mode: CanvasMode,
  topology?: TopologyState,
): HmiNodeCell {
  return nodeCell(node, createNodePorts(node, manifest, edges, mode, topology))
}

function nodeCell(node: ScreenNode, ports: NodeMetadata['ports']): HmiNodeCell {
  return {
    id: node.id,
    shape: HMI_NODE_SHAPE,
    position: { x: node.x, y: node.y },
    size: { width: node.width, height: node.height },
    angle: node.rotation ?? 0,
    zIndex: node.zIndex ?? 0,
    ports,
    data: structuredClone(node),
  }
}

const orthogonalRouter = { name: 'hmi-orth', args: { padding: 14 } }

export function edgePresentation(
  data: EdgeData, state: ElectricalState, layout?: ReturnType<typeof edgeLayout>, mode: CanvasMode = 'run',
): Pick<
  HmiEdgeCell, 'markup' | 'attrs' | 'connector' | 'router' | 'labels'
> {
  return {
    markup: [
      { tagName: 'path', selector: 'wrap', groupSelector: 'lines' },
      { tagName: 'path', selector: 'selection', groupSelector: 'lines' },
      { tagName: 'path', selector: 'line', groupSelector: 'lines' },
    ],
    router: layout?.router ?? orthogonalRouter,
    connector: { name: 'rounded', args: { radius: edgeStyles[data.kind].radius } },
    attrs: {
      line: edgeLineAttrs(data.kind, state, data.arrow, data.color, mode),
      lines: { connection: true, fill: 'none', strokeLinejoin: 'round' },
      wrap: { cursor: 'pointer', stroke: 'transparent', strokeWidth: 12, pointerEvents: 'stroke' },
      selection: {
        strokeWidth: 0, pointerEvents: 'none',
        stroke: 'color-mix(in srgb, var(--hmi-accent) 28%, transparent)',
      },
    },
    labels: edgeLabels(data, layout?.raiseLabel),
  }
}

export function edgeLabels(data: EdgeData, raiseLabel = false): NonNullable<HmiEdgeCell['labels']> {
  const text = data.label?.trim()
  return text ? [{
    position: raiseLabel ? { distance: 0.5, offset: { x: 0, y: -12 } } : 0.5,
    attrs: {
      label: {
        text, textAnchor: 'middle', textVerticalAnchor: 'middle', fill: 'var(--hmi-text-muted)',
        fontFamily: 'var(--hmi-font-mono)', fontSize: 10, pointerEvents: 'none',
      },
      body: {
        ref: 'label', fill: 'var(--hmi-surface)', stroke: 'var(--hmi-border)',
        refWidth: '100%', refHeight: '100%', rx: 3, ry: 3,
      },
    },
  }] : []
}

export function edgeToX6Cell(
  edge: ScreenEdge, state: ElectricalState, layout?: ReturnType<typeof edgeLayout>, mode: CanvasMode = 'run',
): HmiEdgeCell {
  const { kind, voltageLevel, label, arrow } = edge
  const color = normalizeAppearanceColor(edge.color)
  const data: EdgeData = {
    kind,
    ...(voltageLevel !== undefined ? { voltageLevel } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(arrow !== undefined ? { arrow } : {}),
    ...(color !== undefined ? { color } : {}),
  }
  return {
    id: edge.id,
    zIndex: -1,
    shape: 'edge',
    source: { cell: edge.source.nodeId, port: edge.source.portId, connectionPoint: 'anchor' },
    target: { cell: edge.target.nodeId, port: edge.target.portId, connectionPoint: 'anchor' },
    vertices: edge.vertices?.map(({ x, y }) => ({ x, y })),
    data,
    ...edgePresentation(data, state, layout, mode),
  }
}

type PortAnchor = Point & Pick<WidgetPort, 'side'>
const portSides = ['top', 'right', 'bottom', 'left'] as const

export function portAnchor(
  node: Pick<ScreenNode, 'rotation' | 'width' | 'height' | 'x' | 'y'>, port: WidgetPort,
): PortAnchor | undefined {
  const angle = (node.rotation ?? 0) % 360
  // Only cardinal port faces can qualify for a horizontal or vertical direct route.
  if (angle % 90 !== 0) return undefined
  const quarterTurns = (angle / 90 + 4) % 4
  const cos = [1, 0, -1, 0][quarterTurns]
  const sin = [0, 1, 0, -1][quarterTurns]
  const { x, y } = portPosition(port)
  const dx = (x - 0.5) * node.width
  const dy = (y - 0.5) * node.height
  return {
    side: portSides[(portSides.indexOf(port.side) + quarterTurns) % 4],
    x: node.x + node.width / 2 + dx * cos - dy * sin,
    y: node.y + node.height / 2 + dx * sin + dy * cos,
  }
}

export function edgeLayout(
  kind: EdgeKind, hasVertices: boolean, source: PortAnchor | undefined, target: PortAnchor | undefined,
) {
  if (hasVertices || !source || !target) return { router: orthogonalRouter, raiseLabel: false }
  const dx = target.x - source.x
  const dy = target.y - source.y
  const vertical = Math.abs(dx) <= 1.5 && (
    (source.side === 'bottom' && target.side === 'top' && dy >= 0) ||
    (source.side === 'top' && target.side === 'bottom' && dy <= 0)
  )
  const horizontal = Math.abs(dy) <= 1.5 && (
    (source.side === 'right' && target.side === 'left' && dx >= 0) ||
    (source.side === 'left' && target.side === 'right' && dx <= 0)
  )
  return {
    router: vertical || horizontal ? 'normal' : orthogonalRouter,
    raiseLabel: kind === 'dashed' && horizontal && Math.abs(dx) <= 120,
  }
}

export function screenToX6Cells(
  screen: ScreenJson, manifests: ManifestLookup = new Map(), mode: CanvasMode = 'run', topology?: TopologyState,
): CanvasCells {
  const live = topology?.screenId === screen.id ? topology : undefined
  const resolved = screen.nodes.map((node) => ({ node, ports: resolveNodePorts(node, manifests.get(node.widgetId), screen.edges) }))
  const attached = mode === 'run' ? attachedPortKeys(screen.edges, new Set(resolved.flatMap(({ node, ports }) =>
    ports.map((port) => topologyPortKey(node.id, port.id)),
  ))) : undefined
  const anchorsByNode = new Map<string, Map<string, PortAnchor | undefined>>()
  const nodes = resolved.map(({ node, ports }) => {
    anchorsByNode.set(node.id, new Map(ports.map((port) => [port.id, portAnchor(node, port)])))
    return nodeCell(node, nodePortMetadata(node, ports, mode, attached, live))
  })
  const cellIds = new Set([...anchorsByNode.keys(), ...screen.edges.map(({ id }) => id)])
  return {
    nodes,
    edges: screen.edges.map((edge) => {
      const source = anchorsByNode.get(edge.source.nodeId)?.get(edge.source.portId)
      const target = anchorsByNode.get(edge.target.nodeId)?.get(edge.target.portId)
      const state = mode === 'edit' ? (live?.edges[edge.id] ?? 'energized') : (live?.edges[edge.id] ?? 'unknown')
      const cell = edgeToX6Cell(edge, state, edgeLayout(edge.kind, !!edge.vertices?.length, source, target), mode)
      // X6 uses one cell ID namespace, while a screen has separate node and edge IDs.
      if (anchorsByNode.has(edge.id)) {
        let id = `edge:${edge.id}`
        while (cellIds.has(id)) id = `edge:${id}`
        cellIds.add(id)
        cell.id = id
        cell.data.screenEdgeId = edge.id
      }
      return cell
    }),
  }
}

export function nodeFromX6Cell(cell: HmiNodeCell): ScreenNode {
  const node = structuredClone(cell.data)
  const position = cell.position ?? { x: cell.x ?? node.x, y: cell.y ?? node.y }
  const size = cell.size ?? { width: cell.width ?? node.width, height: cell.height ?? node.height }
  Object.assign(node, position, size)
  if (cell.angle !== undefined && (node.rotation !== undefined || cell.angle !== 0)) node.rotation = cell.angle
  if (cell.zIndex !== undefined && (node.zIndex !== undefined || cell.zIndex !== 0)) node.zIndex = cell.zIndex
  return node
}

function edgeEndpoint(terminal: HmiEdgeCell['source']): EdgeEndpoint | undefined {
  if (terminal && typeof terminal === 'object' && 'cell' in terminal &&
    typeof terminal.cell === 'string' && typeof terminal.port === 'string') {
    return { nodeId: terminal.cell, portId: terminal.port }
  }
  return undefined
}

export function x6ToScreenJson(screen: ScreenJson, cells: CanvasCells): ScreenJson {
  const edgeVertices = new Set(screen.edges.filter((edge) => edge.vertices !== undefined).map(({ id }) => id))
  const edges: ScreenEdge[] = []
  for (const cell of cells.edges) {
    const source = edgeEndpoint(cell.source)
    const target = edgeEndpoint(cell.target)
    // While an edge is being drawn X6 temporarily uses a free endpoint.
    if (!source || !target) continue
    const vertices: Point[] | undefined = cell.vertices?.map(({ x, y }) => ({ x, y }))
    const { screenEdgeId = cell.id, ...data } = cell.data
    const edge: ScreenEdge = { id: screenEdgeId, source, target, ...data }
    if (vertices?.length || edgeVertices.has(screenEdgeId)) edge.vertices = vertices ?? []
    edges.push(edge)
  }
  return {
    ...structuredClone(screen),
    nodes: preserveOrder(screen.nodes, cells.nodes, (cell) => cell.hmiOrder).map(nodeFromX6Cell),
    edges: preserveOrder(screen.edges, edges),
  }
}

export function preserveOrder<T extends { id: string }>(
  original: readonly { id: string }[], current: T[], addedOrder?: (item: T) => number | undefined,
): T[] {
  const remaining = new Map(current.map((item) => [item.id, item]))
  const ordered: T[] = []
  for (const { id } of original) {
    const item = remaining.get(id)
    if (!item) continue
    ordered.push(item)
    remaining.delete(id)
  }
  const added = [...remaining.values()]
  if (addedOrder) added.sort((a, b) => (addedOrder(a) ?? Infinity) - (addedOrder(b) ?? Infinity))
  return [...ordered, ...added]
}
