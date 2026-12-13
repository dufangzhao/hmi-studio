import type { WidgetPort } from '../contracts'

export function supportsConnectionPoints(widgetId: string): boolean {
  return widgetId === 'equipment-image' || widgetId === 'state-equipment'
}

export function portPosition({ side, offset }: Pick<WidgetPort, 'side' | 'offset'>) {
  switch (side) {
    case 'top': return { x: offset, y: 0 }
    case 'right': return { x: 1, y: offset }
    case 'bottom': return { x: offset, y: 1 }
    case 'left': return { x: 0, y: offset }
  }
}

export function parseConnectionPoints(value: unknown): WidgetPort[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids = new Set<string>()
  const positions = new Set<string>()
  const ports: WidgetPort[] = []
  for (const point of value) {
    if (!point || typeof point !== 'object' || Array.isArray(point) || Object.keys(point).length !== 3) return undefined
    const { id, side, offset } = point
    if (!Object.hasOwn(point, 'id') || !Object.hasOwn(point, 'side') || !Object.hasOwn(point, 'offset') ||
      typeof id !== 'string' || !/^(?:top|right|bottom|left|p[1-9][0-9]*)$/.test(id) ||
      (side !== 'top' && side !== 'right' && side !== 'bottom' && side !== 'left') ||
      typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0 || offset > 1) return undefined

    const port: WidgetPort = { id, side, offset, electrical: true }
    const { x, y } = portPosition(port)
    const position = `${x}:${y}`
    if (ids.has(id) || positions.has(position)) return undefined
    ids.add(id)
    positions.add(position)
    ports.push(port)
  }
  return ports
}
