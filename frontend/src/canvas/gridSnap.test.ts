import { describe, expect, it } from 'vitest'
import { getWidgetManifest } from '../core/widgetRegistry'
import { nodeGridAnchorOffset, nodePortAxes, snapPointByAnchor } from './gridSnap'
import { computeSmartGuides } from './smartGuides'

describe('port-centered grid snap and port-first smart guides', () => {
  it.each([10, 16] as const)(
    'aligns vertical port centerlines of all uneven-width electrical widgets onto gridSize=%d dots',
    (gridSize) => {
      for (const widgetId of [
        'contactor-km', 'breaker-qf', 'disconnector-qs', 'load-switch-ql', 'ground-pe',
        'power-source', 'motor', 'transformer-2w', 'vfd-converter', 'instrument-transformer',
        'connector-plug', 'bus-junction',
      ]) {
        const manifest = getWidgetManifest(widgetId)!
        const { width, height } = manifest.defaultSize
        const anchor = nodeGridAnchorOffset({ widgetId, width, height, ports: manifest.ports })
        const snapped = snapPointByAnchor({ x: 1003.4, y: 557.2 }, anchor, gridSize)
        const centerX = snapped.x + width / 2
        expect(centerX % gridSize, `${widgetId} centerX=${centerX} on grid=${gridSize}`).toBe(0)
      }
    },
  )

  it('aligns horizontal ports (torque-sensor, bus-junction, and 90-deg rotated switch) onto horizontal grid rows', () => {
    const ts = getWidgetManifest('torque-sensor')!
    const tsAnchor = nodeGridAnchorOffset({
      widgetId: 'torque-sensor', ...ts.defaultSize, ports: ts.ports,
    })
    const tsSnapped = snapPointByAnchor({ x: 403, y: 719 }, tsAnchor, 10)
    expect((tsSnapped.y + ts.defaultSize.height / 2) % 10).toBe(0)

    const km = getWidgetManifest('contactor-km')!
    const rotAnchor = nodeGridAnchorOffset({
      widgetId: 'contactor-km', ...km.defaultSize, rotation: 90, ports: km.ports,
    })
    const rotSnapped = snapPointByAnchor({ x: 201, y: 311 }, rotAnchor, 10)
    expect((rotSnapped.y + km.defaultSize.height / 2) % 10).toBe(0)
  })

  it('keeps busbar and non-port layout widgets (group-frame, telemetry-card) top-left grid aligned', () => {
    for (const widgetId of ['busbar', 'group-frame', 'telemetry-card', 'text-label']) {
      const manifest = getWidgetManifest(widgetId)!
      const anchor = nodeGridAnchorOffset({ widgetId, ...manifest.defaultSize, ports: manifest.ports })
      expect(anchor, widgetId).toEqual({ x: 0, y: 0 })
    }
  })

  it('snaps contactor-km directly onto ground-pe port centerline without being hijacked by enclosing group-frame', () => {
    // Reproduces the exact screenshot layout:
    // ground-pe at x=1022 (cx=1050), enclosing group-frame left edge at x=1020,
    // contactor-km dragged to x=1020 (cx=1048, 2px left of ground-pe).
    const km = getWidgetManifest('contactor-km')!
    const gnd = getWidgetManifest('ground-pe')!
    const kmBox = { x: 1020, y: 561, width: 56, height: 64 }
    const gndBox = { x: 1022, y: 642, width: 56, height: 48 }
    const kmAxes = nodePortAxes(kmBox, km.ports)
    const gndAxes = nodePortAxes(gndBox, gnd.ports)

    const result = computeSmartGuides(
      { ...kmBox, ...kmAxes },
      [
        { x: 1020, y: 500, width: 420, height: 240, isFrame: true },
        { ...gndBox, ...gndAxes },
      ],
    )
    expect(result.snapped.x).toBe(true)
    expect(result.delta.x).toBe(2)
    expect(kmBox.x + result.delta.x + kmBox.width / 2).toBe(1050)
  })

  it('snaps electrical symbols directly onto non-center ports (e.g., busbar p2 / 3W transformer bottomLeft)', () => {
    const qfBox = { x: 141, y: 200, width: 56, height: 72, portX: [169] }
    const busbarRef = { x: 100, y: 120, width: 320, height: 24, portX: [130, 172, 260, 350] }
    const res = computeSmartGuides(qfBox, [busbarRef])
    expect(res.snapped.x).toBe(true)
    expect(res.delta.x).toBe(3)
    expect(qfBox.x + res.delta.x + qfBox.width / 2).toBe(172)
  })
})
