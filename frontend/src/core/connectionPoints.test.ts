import { describe, expect, it } from 'vitest'
import type { ScreenEdge, ScreenNode } from '../contracts'
import { parseConnectionPoints } from './connectionPoints'
import { getWidgetManifest, resolveBusbarPorts, widgetDefaults } from './widgetRegistry'

const node: ScreenNode = {
  id: 'device', widgetId: 'equipment-image', x: 0, y: 0, width: 40, height: 40, props: {}, tagBindings: {},
}
const dangling: ScreenEdge = {
  id: 'wire', kind: 'cable', source: { nodeId: node.id, portId: 'p9' }, target: { nodeId: 'source', portId: 'top' },
}

describe('device connection points', () => {
  it.each(['equipment-image', 'state-equipment'])('keeps legacy %s ports and gives explicit lists priority', (widgetId) => {
    const manifest = getWidgetManifest(widgetId)!
    const device = { ...node, widgetId, props: {} }
    expect(widgetDefaults(manifest)).not.toHaveProperty('connectionPoints')
    expect(resolveBusbarPorts(device, manifest, [dangling]).map(({ id }) => id)).toEqual(
      widgetId === 'equipment-image' ? ['top', 'bottom'] : ['top', 'bottom', 'left', 'right'],
    )
    device.props = { enabledPorts: ['right'] }
    expect(resolveBusbarPorts(device, manifest, []).map(({ id }) => id)).toEqual(['right'])
    device.props = { ...device.props, connectionPoints: [] }
    expect(resolveBusbarPorts(device, manifest, [dangling])).toEqual([])
    const points = [{ id: 'top', side: 'left', offset: 0 }, { id: 'p2', side: 'left', offset: 1 }]
    device.props = { ...device.props, connectionPoints: points }
    expect(resolveBusbarPorts(device, manifest, [dangling])).toEqual(points.map((point) => ({ ...point, electrical: true })))
  })

  it.each([
    null,
    {},
    [{ id: 'p0', side: 'top', offset: 0.5 }],
    [{ id: 'p01', side: 'top', offset: 0.5 }],
    [{ id: 'p1\n', side: 'top', offset: 0.5 }],
    [{ id: 'p1', side: 'north', offset: 0.5 }],
    [{ id: 'p1', side: 'top', offset: '0.5' }],
    [{ id: 'p1', side: 'top', offset: -0.1 }],
    [{ id: 'p1', side: 'top', offset: 1.01 }],
    [{ id: 'p1', side: 'top', offset: Infinity }],
    [{ id: 'p1', side: 'top', offset: NaN }],
    [{ id: 'p1', side: 'top', offset: 0.5, electrical: false }],
    [{ id: 'p1', side: 'top', offset: 0.5 }, { id: 'p1', side: 'bottom', offset: 0.5 }],
    [{ id: 'p1', side: 'top', offset: 0.5 }, { id: 'p2', side: 'top', offset: 0.5 }],
    [{ id: 'p1', side: 'right', offset: 1 }, { id: 'p2', side: 'bottom', offset: 1 }],
    [{ id: 'p1', side: 'top', offset: -0 }, { id: 'p2', side: 'left', offset: 0 }],
  ].map((value) => [value]))('rejects %j without falling back to legacy ports', (connectionPoints) => {
    expect(parseConnectionPoints(connectionPoints)).toBeUndefined()
    const device = { ...node, props: { connectionPoints, enabledPorts: ['top'] } }
    expect(resolveBusbarPorts(device, getWidgetManifest(device.widgetId)!, [dangling])).toEqual([])
  })

  it('preserves fixed and busbar ports without using custom device fields', () => {
    const props = { connectionPoints: [{ id: 'p1', side: 'left', offset: 0 }] }
    const fixed = getWidgetManifest('breaker-qf')!
    expect(resolveBusbarPorts({ ...node, widgetId: fixed.id, props }, fixed, [dangling])).toEqual(fixed.ports)
    const busbar = getWidgetManifest('busbar')!
    const legacy = { ...node, widgetId: busbar.id, props: { portCount: 2 } }
    expect(resolveBusbarPorts({ ...legacy, props: { ...legacy.props, ...props } }, busbar, [dangling]))
      .toEqual(resolveBusbarPorts(legacy, busbar, [dangling]))
  })
})
