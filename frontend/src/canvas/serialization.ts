import type { EdgeMetadata, NodeMetadata } from '@antv/x6'
import type {
  EdgeEndpoint, EdgeKind, ElectricalState, Point, ScreenEdge, ScreenJson, ScreenNode, TopologyState,
  WidgetManifest, WidgetPort,
} from '../contracts'
import { resolveBusbarPorts } from '../core/widgetRegistry'

export const HMI_NODE_SHAPE = 'hmi-widget'
export type CanvasMode = 'run' | 'edit'
export type ManifestLookup = ReadonlyMap<string, WidgetManifest>

type EdgeData = Pick<ScreenEdge, 'kind' | 'voltageLevel' | 'label'> & { screenEdgeId?: string }
export interface HmiNodeCell extends NodeMetadata {
  id: string
  shape: typeof HMI_NODE_SHAPE
  data: ScreenNode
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
} satisfies Record<EdgeKind, { width: number; dash: string; radius: number }>

export function topologyColor(state: ElectricalState): string {
  return `var(--hmi-${state})`
}

export function edgeLineAttrs(kind: EdgeKind, state: ElectricalState) {
  const style = edgeStyles[kind]
  return {
    stroke: topologyColor(state),
    strokeWidth: style.width,
    strokeDasharray: state === 'unknown' ? '6 4' : style.dash,
    sourceMarker: null,
    targetMarker: kind === 'signal'
      ? { name: 'block', width: 6, height: 6, fill: topologyColor(state), stroke: 'none' }
      : null,
    pointerEvents: 'none',
  }
}

function escapeId(id: string): string {
  return encodeURIComponent(id).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

export function topologyPortKey(nodeId: string, portId: string): string {
  return `${escapeId(nodeId)}:${escapeId(portId)}`
}

function portPosition({ side, offset }: WidgetPort): Point {
  switch (side) {
    case 'top': return { x: offset, y: 0 }
    case 'right': return { x: 1, y: offset }
    case 'bottom': return { x: offset, y: 1 }
    case 'left': return { x: 0, y: offset }
  }
}

function resolveNodePorts(node: ScreenNode, manifest: WidgetManifest | undefined, edges: readonly ScreenEdge[]) {
  return manifest ? resolveBusbarPorts(node, manifest, edges) : []
}

export function createNodePorts(
  node: ScreenNode, manifest: WidgetManifest | undefined, edges: readonly ScreenEdge[], mode: CanvasMode,
  topology?: TopologyState,
): NodeMetadata['ports'] {
  return nodePortMetadata(node.id, resolveNodePorts(node, manifest, edges), mode, topology)
}

function nodePortMetadata(
  nodeId: string, ports: readonly WidgetPort[], mode: CanvasMode, topology?: TopologyState,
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
      return {
        id: port.id,
        group: 'absolute',
        args: { x: `${x * 100}%`, y: `${y * 100}%` },
        electrical: port.electrical,
        attrs: mode === 'run' ? {
          portBody: { stroke: topologyColor(
            topology?.ports[topologyPortKey(nodeId, port.id)] ?? 'unknown',
          ) },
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

export function edgePresentation(data: EdgeData, state: ElectricalState): Pick<
  HmiEdgeCell, 'markup' | 'attrs' | 'connector' | 'router' | 'labels'
> {
  const text = data.label?.trim()
  return {
    markup: [
      { tagName: 'path', selector: 'wrap', groupSelector: 'lines' },
      { tagName: 'path', selector: 'selection', groupSelector: 'lines' },
      { tagName: 'path', selector: 'line', groupSelector: 'lines' },
    ],
    router: { name: 'orth', args: { padding: 6 } },
    connector: { name: 'rounded', args: { radius: edgeStyles[data.kind].radius } },
    attrs: {
      line: edgeLineAttrs(data.kind, state),
      lines: { connection: true, fill: 'none', strokeLinejoin: 'round' },
      wrap: { cursor: 'pointer', stroke: 'transparent', strokeWidth: 12, pointerEvents: 'stroke' },
      selection: {
        strokeWidth: 0, pointerEvents: 'none',
        stroke: 'color-mix(in srgb, var(--hmi-accent) 28%, transparent)',
      },
    },
    labels: text ? [{
      position: 0.5,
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
    }] : [],
  }
}

export function edgeToX6Cell(edge: ScreenEdge, state: ElectricalState): HmiEdgeCell {
  const { kind, voltageLevel, label } = edge
  const data: EdgeData = {
    kind,
    ...(voltageLevel !== undefined ? { voltageLevel } : {}),
    ...(label !== undefined ? { label } : {}),
  }
  return {
    id: edge.id,
    zIndex: -1,
    shape: 'edge',
    source: { cell: edge.source.nodeId, port: edge.source.portId, connectionPoint: 'anchor' },
    target: { cell: edge.target.nodeId, port: edge.target.portId, connectionPoint: 'anchor' },
    vertices: edge.vertices?.map(({ x, y }) => ({ x, y })),
    data,
    ...edgePresentation(data, state),
  }
}

type PortAnchor = Point & Pick<WidgetPort, 'side'>
const portSides = ['top', 'right', 'bottom', 'left'] as const

function portAnchors(node: ScreenNode, ports: readonly WidgetPort[]): Map<string, PortAnchor> {
  const anchors = new Map<string, PortAnchor>()
  const angle = (node.rotation ?? 0) % 360
  // Only cardinal port faces can qualify for a horizontal or vertical direct route.
  if (angle % 90 !== 0) return anchors
  const quarterTurns = (angle / 90 + 4) % 4
  const cos = [1, 0, -1, 0][quarterTurns]
  const sin = [0, 1, 0, -1][quarterTurns]
  for (const port of ports) {
    const { x, y } = portPosition(port)
    const dx = (x - 0.5) * node.width
    const dy = (y - 0.5) * node.height
    anchors.set(port.id, {
      side: portSides[(portSides.indexOf(port.side) + quarterTurns) % 4],
      x: node.x + node.width / 2 + dx * cos - dy * sin,
      y: node.y + node.height / 2 + dx * sin + dy * cos,
    })
  }
  return anchors
}

function facesDirectly(source: PortAnchor | undefined, target: PortAnchor | undefined): boolean {
  if (!source || !target) return false
  const dx = target.x - source.x
  const dy = target.y - source.y
  return (Math.abs(dx) <= 1.5 && (
    (source.side === 'bottom' && target.side === 'top' && dy >= 0) ||
    (source.side === 'top' && target.side === 'bottom' && dy <= 0)
  )) || (Math.abs(dy) <= 1.5 && (
    (source.side === 'right' && target.side === 'left' && dx >= 0) ||
    (source.side === 'left' && target.side === 'right' && dx <= 0)
  ))
}

export function screenToX6Cells(
  screen: ScreenJson, manifests: ManifestLookup = new Map(), mode: CanvasMode = 'run', topology?: TopologyState,
): CanvasCells {
  const live = topology?.screenId === screen.id ? topology : undefined
  const anchorsByNode = new Map<string, Map<string, PortAnchor>>()
  const nodes = screen.nodes.map((node) => {
    const ports = resolveNodePorts(node, manifests.get(node.widgetId), screen.edges)
    anchorsByNode.set(node.id, portAnchors(node, ports))
    return nodeCell(node, nodePortMetadata(node.id, ports, mode, live))
  })
  const cellIds = new Set([...anchorsByNode.keys(), ...screen.edges.map(({ id }) => id)])
  return {
    nodes,
    edges: screen.edges.map((edge) => {
      const cell = edgeToX6Cell(edge, mode === 'edit' ? 'deenergized' : (live?.edges[edge.id] ?? 'unknown'))
      const source = anchorsByNode.get(edge.source.nodeId)?.get(edge.source.portId)
      const target = anchorsByNode.get(edge.target.nodeId)?.get(edge.target.portId)
      if (!edge.vertices?.length && facesDirectly(source, target)) cell.router = 'normal'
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
    nodes: preserveOrder(screen.nodes, cells.nodes.map(nodeFromX6Cell)),
    edges: preserveOrder(screen.edges, edges),
  }
}

function preserveOrder<T extends { id: string }>(original: readonly T[], current: T[]): T[] {
  const remaining = new Map(current.map((item) => [item.id, item]))
  const ordered: T[] = []
  for (const { id } of original) {
    const item = remaining.get(id)
    if (!item) continue
    ordered.push(item)
    remaining.delete(id)
  }
  return [...ordered, ...remaining.values()]
}
