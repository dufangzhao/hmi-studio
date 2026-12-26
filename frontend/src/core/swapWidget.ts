import { matchesEquipment } from './equipment'
import { connectedCablePorts } from './cableTerminal'
import { newWidgetExamples } from '../editor/newWidgetExamples'
import type { ScreenEdge, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import { supportsConnectionPoints } from './connectionPoints'
import { resolveBusbarPorts, resolveWidgetSlot, widgetDefaults } from './widgetRegistry'

export interface WidgetSwapResult {
  nextNode: ScreenNode
  keptEdgeIds: string[]
  droppedEdgeIds: string[]
  warnings: string[]
}

export function computeWidgetSwap(
  node: ScreenNode,
  oldManifest: WidgetManifest | undefined,
  newManifest: WidgetManifest,
  tagsMap: ReadonlyMap<string, TagDefinition>,
  edges: readonly ScreenEdge[],
): WidgetSwapResult {
  const warnings: string[] = []
  const props = newWidgetExamples(newManifest.id, widgetDefaults(newManifest))
  for (const [key, schema] of Object.entries(newManifest.propsSchema)) {
    if (key === 'connectionPoints' &&
      (!supportsConnectionPoints(node.widgetId) || !supportsConnectionPoints(newManifest.id))) continue
    const value = node.props[key]
    if (
      Object.hasOwn(node.props, key) &&
      oldManifest && Object.hasOwn(oldManifest.propsSchema, key) &&
      oldManifest.propsSchema[key].type === schema.type &&
      (schema.type !== 'enum' || (typeof value === 'string' && schema.options.includes(value)))
    ) {
      Object.defineProperty(props, key, { value: structuredClone(value), enumerable: true, writable: true, configurable: true })
    }
  }
  if (Object.hasOwn(props, 'connectionPoints')) delete props.enabledPorts
  if (newManifest.id === 'cable-terminal' && node.widgetId !== newManifest.id) {
    const connected = connectedCablePorts(node.id, edges)
    if (connected.has('bottom')) {
      if (connected.has('top')) props.terminalMode = 'through'
      else props.terminalDirection = 'up'
    }
  }

  const tagBindings = Object.fromEntries(Object.entries(node.tagBindings).filter(([slotKey, tagId]) => {
    const slot = resolveWidgetSlot(newManifest, slotKey)
    const previousSlot = oldManifest && resolveWidgetSlot(oldManifest, slotKey)
    const tag = tagsMap.get(tagId)
    const compatible = slot && tag &&
      (!previousSlot || previousSlot.direction === slot.direction) &&
      slot.dataTypes.includes(tag.dataType) &&
      (slot.direction === 'read' ? tag.access !== 'wo' : tag.access !== 'ro')
    if (!compatible) warnings.push(`已移除不兼容绑定 ${slotKey} → ${tagId}`)
    return compatible
  }))

  const nextNode = { ...node, widgetId: newManifest.id, props, tagBindings }
  if (node.equipmentId && !matchesEquipment(nextNode,
    { id: node.equipmentId, name: '', kind: node.widgetId, bindings: node.tagBindings })) {
    delete nextNode.equipmentId
    warnings.push('更换控件类型将解除设备关联')
  }
  if (!Object.values(newManifest.tagSlots).some(slot => slot.direction === 'write')) delete nextNode.operationMode
  const ports = new Set(resolveBusbarPorts(nextNode, newManifest, edges).map((port) => port.id))
  const keptEdgeIds: string[] = []
  const droppedEdgeIds: string[] = []
  for (const edge of edges) {
    const endpoints = [edge.source, edge.target].filter((endpoint) => endpoint.nodeId === node.id)
    if (endpoints.length === 0) continue
    if (endpoints.every(({ portId }) => ports.has(portId))) {
      keptEdgeIds.push(edge.id)
    } else {
      droppedEdgeIds.push(edge.id)
      warnings.push(`已移除连线 ${edge.id}，替换后的控件缺少对应端口`)
    }
  }
  return { nextNode, keptEdgeIds, droppedEdgeIds, warnings }
}
