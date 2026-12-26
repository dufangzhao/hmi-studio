import { describe, expect, it } from 'vitest'
import type { ScreenEdge, ScreenNode, TagDefinition, WidgetManifest, WidgetSlot } from '../contracts'
import { computeWidgetSwap } from './swapWidget'
import { getWidgetManifest, resolveBusbarPorts, resolveWidgetSlot } from './widgetRegistry'

const booleanSlot = { label: 'Status', dataTypes: ['bool'], direction: 'read', required: false } satisfies WidgetSlot
const base: WidgetManifest = {
  schemaVersion: '1.0', id: 'old', version: '1', name: 'Old', category: 'electrical', renderKind: 'svg',
  defaultSize: { width: 56, height: 72 }, resizable: true, rotatable: true,
  propsSchema: {
    label: { type: 'string', title: 'Label', default: 'Original' },
    flag: { type: 'boolean', title: 'Flag', default: true },
  },
  tagSlots: { status: booleanSlot },
  ports: [{ id: 'top', side: 'top', offset: 0.5, electrical: true }],
  topology: { role: 'terminal' }, themeTokens: [],
}
const source: ScreenNode = {
  id: 'N1', widgetId: 'old', x: 10, y: 20, width: 20, height: 30, rotation: 90, zIndex: 4,
  props: { label: 'QF', flag: true }, tagBindings: { status: '3AH.QF.status' },
}
const status: TagDefinition = { id: '3AH.QF.status', name: 'Status', dataType: 'bool', access: 'ro', deviceId: 'sim-1' }
const tags = new Map([[status.id, status]])
const cable = (id: string, portId: string): ScreenEdge => ({
  id, source: { nodeId: source.id, portId }, target: { nodeId: 'N2', portId: 'bottom' }, kind: 'cable',
})

describe('computeWidgetSwap', () => {
  it('uses the wired side or both sides when replacing another symbol with a cable terminal', () => {
    const manifest = getWidgetManifest('cable-terminal')!
    const bottom = cable('E1', 'bottom')
    const upper = cable('E2', 'top')
    const top = { ...upper, source: upper.target, target: upper.source }
    const end = computeWidgetSwap(source, base, manifest, tags, [bottom])
    expect(end.keptEdgeIds).toEqual(['E1'])
    expect(end.nextNode.props).toMatchObject({ label: 'QF', terminalMode: 'end', terminalDirection: 'up' })
    const both = computeWidgetSwap(source, base, manifest, tags, [bottom, top])
    expect(both.nextNode.props.terminalMode).toBe('through')
    expect(both.keptEdgeIds).toEqual(['E1', 'E2'])
  })

  it('keeps geometry, same-type properties, compatible bindings and surviving edges', () => {
    const next: WidgetManifest = {
      ...base, id: 'new', propsSchema: { ...base.propsSchema, added: { type: 'number', title: 'Added', default: 3 } },
    }
    expect(computeWidgetSwap(source, base, next, tags, [cable('E1', 'top')])).toEqual({
      nextNode: { ...source, widgetId: 'new', props: { ...source.props, added: 3 } },
      keptEdgeIds: ['E1'], droppedEdgeIds: [], warnings: [],
    })
  })

  it('drops mismatched types, directions, access and removed ports with warnings', () => {
    const next: WidgetManifest = {
      ...base, id: 'new', propsSchema: { flag: { type: 'number', title: 'Flag', default: 3 } }, ports: [],
      tagSlots: {
        status: { ...booleanSlot, direction: 'write' },
        'direction-change': { ...booleanSlot, direction: 'write' },
        type: { ...booleanSlot, dataTypes: ['int16'] },
        missing: booleanSlot,
      },
    }
    const original = {
      ...source,
      tagBindings: { ...source.tagBindings, 'direction-change': 'RW', type: status.id, missing: 'deleted-tag' },
    }
    const old = { ...base, tagSlots: { ...base.tagSlots, 'direction-change': booleanSlot } }
    const catalog = new Map(tags).set('RW', { ...status, id: 'RW', access: 'rw' })
    const result = computeWidgetSwap(original, old, next, catalog, [cable('E1', 'top')])
    expect(result.nextNode.props).toEqual({ flag: 3 })
    expect(result.nextNode.tagBindings).toEqual({})
    expect(result.droppedEdgeIds).toEqual(['E1'])
    expect(result.warnings).toHaveLength(5)
    expect(original.props).toEqual({ label: 'QF', flag: true })
  })

  it('prefers static slots and retains only unambiguous dynamic matches', () => {
    const next: WidgetManifest = {
      ...base,
      id: 'new',
      tagSlots: { temp1: booleanSlot },
      dynamicSlots: {
        '^temp[1-6]$': { ...booleanSlot, dataTypes: ['float32'] },
        '^temp[13]$': booleanSlot,
      },
    }
    const node = { ...source, tagBindings: { temp1: status.id, temp2: 'temp', temp3: status.id } }
    const dynamicTags = new Map<string, TagDefinition>(tags).set('temp', { ...status, id: 'temp', dataType: 'float32', initialValue: 0 })
    const result = computeWidgetSwap(node, base, next, dynamicTags, [])
    expect(resolveWidgetSlot(next, 'temp1')).toBe(booleanSlot)
    expect(result.nextNode.tagBindings).toEqual({ temp1: status.id, temp2: 'temp' })
    expect(result.warnings).toHaveLength(1)
  })

  it('resolves dynamic ports from defaults, offsets and both endpoints', () => {
    const node = { ...source, props: { portSide: 'top', portOffsets: [0.1, 0.25] } }
    const manifest: WidgetManifest = {
      ...base, ports: [], dynamicPorts: true,
      propsSchema: { portCount: { type: 'number', title: 'Ports', default: 3 } },
    }
    const ports = resolveBusbarPorts(node, manifest, [cable('E4', 'p4')])
    expect(ports.map(({ id, side, offset }) => [id, side, offset])).toEqual([
      ['p1', 'top', 0.1], ['p2', 'top', 0.25], ['p3', 'top', 0.625], ['p4', 'top', 0.875],
    ])
  })

  it('swaps device images with their custom connection IDs and drops unsupported ones for fixed symbols', () => {
    const old = getWidgetManifest('state-equipment')!
    const equipment = getWidgetManifest('equipment-image')!
    const connectionPoints = [{ id: 'p9', side: 'top', offset: 0.3 }, { id: 'top', side: 'left', offset: 0.6 }]
    const device = { ...source, widgetId: old.id, props: { connectionPoints } }
    const edges = [cable('E1', 'p9'), cable('E2', 'top')]
    const result = computeWidgetSwap(device, old, equipment, tags, edges)
    expect(result.nextNode.props.connectionPoints).toEqual(connectionPoints)
    expect(result.nextNode.props).not.toHaveProperty('enabledPorts')
    expect(result.keptEdgeIds).toEqual(['E1', 'E2'])
    const fixed = computeWidgetSwap(result.nextNode, equipment, getWidgetManifest('breaker-qf')!, tags, edges)
    expect(fixed.nextNode.props).not.toHaveProperty('connectionPoints')
    expect(fixed.keptEdgeIds).toEqual(['E2'])
    expect(fixed.droppedEdgeIds).toEqual(['E1'])
  })
})
