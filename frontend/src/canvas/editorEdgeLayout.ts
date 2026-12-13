import type { Edge, Model, Node } from '@antv/x6'
import { stableJson } from '../core/stableJson'
import { edgeLabels, edgeLayout, portAnchor } from './serialization'
import type { HmiEdgeCell, WidgetPortMetadata } from './serialization'

function terminalAnchor(node: Node | null, portId: string | null | undefined) {
  const metadata: WidgetPortMetadata | undefined = portId ? node?.getPort(portId) : undefined
  if (!node || !metadata?.widgetPort) return undefined
  return portAnchor({ ...node.getPosition(), ...node.getSize(), rotation: node.getAngle() }, metadata.widgetPort)
}

function updateEdgeLayout(edge: Edge): void {
  const data = edge.getData<HmiEdgeCell['data'] | undefined>()
  if (!data) return
  const source = terminalAnchor(edge.getSourceNode(), edge.getSourcePortId())
  const target = terminalAnchor(edge.getTargetNode(), edge.getTargetPortId())
  const layout = edgeLayout(data.kind, edge.getVertices().length > 0, source, target)
  const router = typeof layout.router === 'string' ? { name: layout.router } : layout.router
  const currentRouter = edge.getRouter()
  const options = { presentationOnly: true }
  if (stableJson(typeof currentRouter === 'string' ? { name: currentRouter } : currentRouter) !== stableJson(router)) {
    edge.setRouter(router, options)
  }
  const labels = edgeLabels(data, layout.raiseLabel)
  if (stableJson(edge.getLabels()) !== stableJson(labels)) edge.setLabels(labels, options)
}

const EDGE_LAYOUT_FIELDS = new Set(['source', 'target', 'vertices', 'data'])
const NODE_LAYOUT_FIELDS = new Set(['position', 'size', 'angle', 'ports'])

export function bindEditorEdgeLayout(model: Model): void {
  model.on('edge:added', ({ edge }) => updateEdgeLayout(edge))
  model.on('cell:change:*', ({ cell, key }) => {
    if (typeof key !== 'string') return
    if (cell.isEdge() && EDGE_LAYOUT_FIELDS.has(key)) updateEdgeLayout(cell)
    if (cell.isNode() && NODE_LAYOUT_FIELDS.has(key)) model.getConnectedEdges(cell).forEach(updateEdgeLayout)
  })
}
