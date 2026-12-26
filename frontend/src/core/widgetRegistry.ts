import { createElement } from 'react'
import type { ComponentType } from 'react'
import { parseConnectionPoints, supportsConnectionPoints } from './connectionPoints'
import { cableTerminalLayout } from './cableTerminal'
import type {
  FaceplateProps, ScreenEdge, ScreenNode, WidgetManifest, WidgetPort, WidgetRenderProps, WidgetSlot,
} from '../contracts'

const manifests = import.meta.glob<WidgetManifest>('../widgets/*/manifest.json', {
  eager: true, import: 'default',
})
const components = import.meta.glob<ComponentType<WidgetRenderProps>>('../widgets/*/index.tsx', {
  eager: true, import: 'default',
})
const faceplates = import.meta.glob<ComponentType<FaceplateProps>>('../faceplates/*/index.tsx', {
  eager: true, import: 'default',
})

export const widgetManifests: ReadonlyMap<string, WidgetManifest> =
  new Map(Object.values(manifests).map((manifest) => [manifest.id, manifest]))

const widgetComponents = new Map(
  Object.entries(manifests).map(([path, manifest]) => [
    manifest.id, components[path.replace(/manifest\.json$/, 'index.tsx')],
  ]),
)
const missingComponents = new Map<string, ComponentType<WidgetRenderProps>>()

export function getWidgetManifest(widgetId: string): WidgetManifest | undefined {
  return widgetManifests.get(widgetId)
}

export function getWidgetComponent(widgetId: string): ComponentType<WidgetRenderProps> {
  const component = widgetComponents.get(widgetId)
  if (component) return component
  const cached = missingComponents.get(widgetId)
  if (cached) return cached

  const fallback = () => createElement('div', { className: 'hmi-missing-widget' }, `缺失控件: ${widgetId}`)
  missingComponents.set(widgetId, fallback)
  return fallback
}

export function getFaceplate(faceplateId: string): ComponentType<FaceplateProps> | undefined {
  return faceplates[`../faceplates/${faceplateId}/index.tsx`]
}

export function resolveWidgetSlot(manifest: WidgetManifest, slotKey: string): WidgetSlot | undefined {
  if (Object.hasOwn(manifest.tagSlots, slotKey)) return manifest.tagSlots[slotKey]
  let match: WidgetSlot | undefined
  for (const [pattern, slot] of Object.entries(manifest.dynamicSlots ?? {})) {
    if (new RegExp(pattern).test(slotKey)) {
      if (match) return undefined
      match = slot
    }
  }
  return match
}

export function widgetDefaults(manifest: WidgetManifest): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(manifest.propsSchema)
      .filter(([, schema]) => schema.default !== undefined)
      .map(([name, schema]) => [name, structuredClone(schema.default)]),
  )
}

export function resolveBusbarPorts(
  node: ScreenNode, manifest: WidgetManifest, edges: readonly ScreenEdge[],
): WidgetPort[] {
  if (supportsConnectionPoints(manifest.id) && Object.hasOwn(node.props, 'connectionPoints')) {
    return parseConnectionPoints(node.props.connectionPoints) ?? []
  }
  const props = { ...widgetDefaults(manifest), ...node.props }
  if (manifest.id === 'cable-terminal') {
    const layout = cableTerminalLayout(props)
    return manifest.ports.filter(({ id }) => id === 'top' ? layout.top : id === 'bottom' && layout.bottom)
  }
  const enabled = props.enabledPorts
  const ports = Array.isArray(enabled)
    ? manifest.ports.filter((port) => enabled.includes(port.id))
    : [...manifest.ports]
  if (!manifest.dynamicPorts) return ports

  const offsets: unknown[] = Array.isArray(props.portOffsets) ? props.portOffsets : []
  const sides: unknown[] = Array.isArray(props.portSides) ? props.portSides : []
  const configuredCount = props.portCount
  let count = typeof configuredCount === 'number' && Number.isSafeInteger(configuredCount)
    ? Math.max(offsets.length, configuredCount)
    : offsets.length
  const referenced = new Set<string>()
  for (const edge of edges) {
    for (const endpoint of [edge.source, edge.target]) {
      if (endpoint.nodeId !== node.id || !/^p[1-9]\d*$/.test(endpoint.portId)) continue
      referenced.add(endpoint.portId)
      count = Math.max(count, Math.min(Number(endpoint.portId.slice(1)), 10_000))
    }
  }
  const defaultSide = props.portSide === 'top' ? 'top' : 'bottom'
  const existing = new Set(ports.map((port) => port.id))
  const distributedCount = Math.min(count, 10_000)
  for (let index = 1; index <= distributedCount; index++) {
    addPort(`p${index}`, index)
  }
  for (const id of referenced) addPort(id, Number(id.slice(1)))

  function addPort(id: string, index: number): void {
    if (existing.has(id)) return
    const customSide = sides[index - 1]
    const side = customSide === 'top' || customSide === 'bottom' ? customSide : defaultSide
    const customOffset = offsets[index - 1]
    const offset = typeof customOffset === 'number' && customOffset >= 0 && customOffset <= 1
      ? customOffset
      : Math.min(1, (index - 0.5) / distributedCount)
    ports.push({ id, side, offset, electrical: true })
    existing.add(id)
  }
  return ports
}
