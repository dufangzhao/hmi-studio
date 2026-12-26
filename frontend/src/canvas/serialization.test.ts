import { describe, expect, it } from 'vitest'
import type { EdgeKind, ScreenJson, WidgetManifest } from '../contracts'
import { screenToX6Cells, x6ToScreenJson } from './serialization'

const busbar: WidgetManifest = {
  schemaVersion: '1.0', id: 'busbar', name: 'Busbar', version: '1', category: 'electrical', renderKind: 'svg',
  defaultSize: { width: 100, height: 24 }, resizable: true, rotatable: true,
  propsSchema: {}, tagSlots: {}, ports: [], dynamicPorts: true, topology: { role: 'conductor' }, themeTokens: [],
}
const manifests = new Map([[busbar.id, busbar]])
const equipment: WidgetManifest = {
  ...busbar, id: 'equipment-image', dynamicPorts: false,
  ports: (['top', 'right', 'bottom', 'left'] as const).map((side) => ({
    id: side, side, offset: 0.5, electrical: true,
  })),
}
const routingManifests = new Map([...manifests, [equipment.id, equipment]])
const kinds: EdgeKind[] = ['bus', 'cable', 'dashed', 'signal']
const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main-power', title: '主接线', revision: 7, themeOverride: null,
  canvas: { width: 920, height: 480, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    {
      id: 'N1', widgetId: 'busbar', x: 20, y: 100, width: 300, height: 24, rotation: -15,
      faceplateOverride: null, props: { label: '3AH', portCount: 2, portOffsets: [0.1, 0.75] },
      tagBindings: { active: '3AH.source' },
    },
    {
      id: 'N2', widgetId: 'busbar', x: 40, y: 280, width: 140, height: 18, zIndex: 4, locked: true,
      props: {}, tagBindings: {},
    },
  ],
  edges: kinds.map((kind, index) => ({
    id: kind,
    source: { nodeId: 'N1', portId: `p${index + 1}` },
    target: { nodeId: 'N2', portId: 'p1' },
    kind,
    ...(index === 0 ? { vertices: [{ x: 50, y: 150 }, { x: 60, y: 150 }], voltageLevel: '35kV', label: '' } : {}),
    ...(index === 1 ? { vertices: [] } : {}),
  })),
}

const orthRouter = { name: 'hmi-orth', args: { padding: 14 } }

function routedScreen(
  from: string, to: string, x: number, y: number, edgePatch: Partial<ScreenJson['edges'][number]> = {},
): ScreenJson {
  return {
    ...screen,
    nodes: [
      { id: 'source', widgetId: equipment.id, x: 50, y: 50, width: 40, height: 20, props: {}, tagBindings: {} },
      { id: 'target', widgetId: equipment.id, x, y, width: 40, height: 20, props: {}, tagBindings: {} },
    ],
    edges: [{
      id: 'wire', kind: 'cable',
      source: { nodeId: 'source', portId: from },
      target: { nodeId: 'target', portId: to },
      ...edgePatch,
    }],
  }
}

describe('ScreenJson conversion', () => {
  it('retains the file fields, optional presence, order and ordered vertices', () => {
    const cells = screenToX6Cells(screen, manifests)
    expect(cells.nodes[0].ports).toMatchObject({ items: [
      { id: 'p1', args: { x: '10%', y: '100%' } },
      { id: 'p2', args: { x: '75%', y: '100%' } },
      { id: 'p3' }, { id: 'p4' },
    ] })
    cells.nodes.reverse()
    cells.edges.reverse()
    expect(x6ToScreenJson(screen, cells)).toStrictEqual(screen)
    cells.edges[3].vertices?.reverse()
    expect(x6ToScreenJson(screen, cells).edges[0].vertices).toEqual([{ x: 60, y: 150 }, { x: 50, y: 150 }])
    expect(screen.edges[0].vertices?.[0].x).toBe(50)
  })

  it('retains edge IDs that are also used by nodes', () => {
    const shared: ScreenJson = {
      ...screen,
      edges: [{ ...screen.edges[0], id: screen.nodes[0].id, vertices: [] }],
    }
    const cells = screenToX6Cells(shared, manifests)
    expect(cells.edges[0].id).not.toBe(cells.nodes[0].id)
    expect(x6ToScreenJson(shared, cells)).toStrictEqual(shared)
  })

  it.each([
    ['bus', 4, 'none', 4],
    ['cable', 2.2, 'none', 4],
    ['dashed', 2, '6 4', 4],
    ['signal', 1.5, '3 3', 3],
  ] as const)('renders %s with the specified geometry and a transparent hit path', (kind, width, dash, radius) => {
    const topology = { screenId: screen.id, nodes: {}, ports: {}, edges: { [kind]: 'energized' as const } }
    const cell = screenToX6Cells(screen, manifests, 'run', topology).edges.find(({ id }) => id === kind)!
    expect(cell.attrs).toMatchObject({
      wrap: { stroke: 'transparent', strokeWidth: 12 },
      line: {
        stroke: 'var(--hmi-energized)', strokeWidth: width, strokeDasharray: dash, sourceMarker: null,
        targetMarker: kind === 'signal' ? { name: 'block', width: 6, height: 6 } : null,
      },
    })
    expect(cell.router).toEqual(orthRouter)
    expect(cell.connector).toEqual({ name: 'rounded', args: { radius } })
  })

  it('uses static amber dashes for all unknown electrical states including signal', () => {
    for (const { attrs } of screenToX6Cells(screen).edges) {
      expect(attrs?.line).toMatchObject({ stroke: 'var(--hmi-unknown)', strokeDasharray: '6 4' })
    }
  })

  it('defaults electrical edges to energized red in edit mode and honors live topology when available', () => {
    const withoutTopology = screenToX6Cells(screen, manifests, 'edit')
    for (const { attrs } of withoutTopology.edges) {
      expect(attrs?.line).toMatchObject({ stroke: 'var(--hmi-energized)' })
    }
    const withTopology = screenToX6Cells(screen, manifests, 'edit', {
      screenId: screen.id,
      nodes: {},
      ports: {},
      edges: { bus: 'energized', cable: 'deenergized', dashed: 'unknown' },
    })
    expect(withTopology.edges.find(({ id }) => id === 'bus')?.attrs?.line).toMatchObject({ stroke: 'var(--hmi-energized)' })
    expect(withTopology.edges.find(({ id }) => id === 'cable')?.attrs?.line).toMatchObject({ stroke: 'var(--hmi-deenergized)' })
    expect(withTopology.edges.find(({ id }) => id === 'dashed')?.attrs?.line).toMatchObject({ stroke: 'var(--hmi-unknown)', strokeDasharray: '6 4' })
    expect(withTopology.edges.find(({ id }) => id === 'signal')?.attrs?.line).toMatchObject({ stroke: 'var(--hmi-energized)' })
  })

  it('applies custom edge colors in edit & energized run states while yielding to deenergized/unknown in run mode', () => {
    const colored = routedScreen('right', 'left', 112, 50, { kind: 'cable', color: '#0ea5e9' })
    const editDeenergized = screenToX6Cells(colored, routingManifests, 'edit', {
      screenId: colored.id, nodes: {}, ports: {}, edges: { wire: 'deenergized' },
    })
    expect(editDeenergized.edges[0].attrs?.line).toMatchObject({ stroke: '#0EA5E9' })
    expect(x6ToScreenJson(colored, editDeenergized).edges[0].color).toBe('#0EA5E9')

    const runEnergized = screenToX6Cells(colored, routingManifests, 'run', {
      screenId: colored.id, nodes: {}, ports: {}, edges: { wire: 'energized' },
    })
    expect(runEnergized.edges[0].attrs?.line).toMatchObject({ stroke: '#0EA5E9' })

    const runDeenergized = screenToX6Cells(colored, routingManifests, 'run', {
      screenId: colored.id, nodes: {}, ports: {}, edges: { wire: 'deenergized' },
    })
    expect(runDeenergized.edges[0].attrs?.line).toMatchObject({ stroke: 'var(--hmi-deenergized)' })

    const runUnknown = screenToX6Cells(colored, routingManifests, 'run', {
      screenId: colored.id, nodes: {}, ports: {}, edges: { wire: 'unknown' },
    })
    expect(runUnknown.edges[0].attrs?.line).toMatchObject({ stroke: 'var(--hmi-unknown)', strokeDasharray: '6 4' })

    const presetMech = routedScreen('right', 'left', 112, 50, { kind: 'mechanical', color: 'accent' })
    const mechRun = screenToX6Cells(presetMech, routingManifests, 'run', {
      screenId: presetMech.id, nodes: {}, ports: {}, edges: { wire: 'deenergized' },
    })
    expect(mechRun.edges[0].attrs?.line).toMatchObject({ stroke: 'var(--hmi-accent)' })
  })

  it('renders mechanical edges with neutral solid 4px styling regardless of electrical state', () => {
    const input = routedScreen('right', 'left', 112, 50, { kind: 'mechanical' })
    for (const state of ['energized', 'deenergized', 'unknown'] as const) {
      const cells = screenToX6Cells(input, routingManifests, 'run', {
        screenId: input.id, nodes: {}, ports: {}, edges: { wire: state },
      })
      expect(cells.edges[0].connector).toEqual({ name: 'rounded', args: { radius: 2 } })
      expect(cells.edges[0].attrs?.line).toMatchObject({
        stroke: 'var(--hmi-text-muted)',
        strokeWidth: 4,
        strokeDasharray: 'none',
        sourceMarker: null,
        targetMarker: null,
      })
      expect(x6ToScreenJson(input, cells)).toStrictEqual(input)
    }
  })

  it.each([undefined, '', ' \t '])('keeps voltageLevel in edge data without a label for %j', (label) => {
    const input = routedScreen('bottom', 'top', 50, 94, { voltageLevel: '35kV', label })
    const [edge] = screenToX6Cells(input, routingManifests).edges
    expect(edge.labels).toEqual([])
    expect(edge.data.voltageLevel).toBe('35kV')
  })

  it('renders the trimmed explicit label while preserving edge data', () => {
    const input = routedScreen('bottom', 'top', 50, 94, { voltageLevel: '35kV', label: '  Feeder 1  ' })
    const cells = screenToX6Cells(input, routingManifests)
    expect(cells.edges[0].labels).toMatchObject([{ attrs: { label: { text: 'Feeder 1' } } }])
    expect(x6ToScreenJson(input, cells)).toStrictEqual(input)
  })

  it.each([
    ['bottom', 'top', 50, 94],
    ['top', 'bottom', 51.5, 6],
    ['right', 'left', 112, 50],
    ['left', 'right', -12, 51.5],
  ] as const)('routes facing %s → %s ports on the same axis directly', (source, target, x, y) => {
    const cells = screenToX6Cells(routedScreen(source, target, x, y), routingManifests)
    expect(cells.edges[0].router).toBe('normal')
  })

  it.each([
    ['bottom', 'top', 51.6, 94],
    ['right', 'left', 112, 51.6],
    ['bottom', 'bottom', 50, 94],
    ['bottom', 'top', 50, 6],
    ['right', 'left', -12, 50],
    ['bottom', 'missing', 50, 94],
  ] as const)('uses compact orthogonal routing for %s → %s at (%d, %d)', (source, target, x, y) => {
    const cells = screenToX6Cells(routedScreen(source, target, x, y), routingManifests)
    expect(cells.edges[0].router).toEqual(orthRouter)
  })

  it('uses the rendered port face and position for a quarter-turn node', () => {
    const input = routedScreen('top', 'left', 112, 50)
    input.nodes[0].rotation = 90
    expect(screenToX6Cells(input, routingManifests).edges[0].router).toBe('normal')
    input.nodes[0].rotation = 89
    expect(screenToX6Cells(input, routingManifests).edges[0].router).toEqual(orthRouter)
  })

  it('honors manual vertices on a direct edge and treats an empty vertex list as automatic', () => {
    const input = routedScreen('bottom', 'top', 50, 94, { vertices: [{ x: 80, y: 82 }] })
    const cells = screenToX6Cells(input, routingManifests)
    expect(cells.edges[0]).toMatchObject({ router: orthRouter, vertices: input.edges[0].vertices })
    input.edges[0].vertices = []
    const automatic = screenToX6Cells(input, routingManifests)
    expect(automatic.edges[0].router).toBe('normal')
    expect(x6ToScreenJson(input, automatic)).toStrictEqual(input)
  })

  it('uses busbar portSides by index and defaults invalid or missing entries to portSide', () => {
    const input = routedScreen('bottom', 'p1', 50, 94)
    input.nodes[1].widgetId = busbar.id
    input.nodes[1].props = {
      portCount: 4, portSide: 'top', portSides: ['top', 'bottom', 'left'], portOffsets: [0.5, 0.6, 0.7, 0.8],
    }
    const cells = screenToX6Cells(input, routingManifests)
    expect(cells.nodes[1].ports).toMatchObject({ items: [
      { id: 'p1', args: { x: '50%', y: '0%' } },
      { id: 'p2', args: { x: '60%', y: '100%' } },
      { id: 'p3', args: { x: '70%', y: '0%' } },
      { id: 'p4', args: { x: '80%', y: '0%' } },
    ] })
    expect(cells.edges[0].router).toBe('normal')
    input.nodes[1].props.portSide = 'bottom'
    const overridden = screenToX6Cells(input, routingManifests)
    expect(overridden.nodes[1].ports).toMatchObject({ items: [
      { id: 'p1', args: { x: '50%', y: '0%' } },
      { id: 'p2', args: { x: '60%', y: '100%' } },
      { id: 'p3', args: { x: '70%', y: '100%' } },
      { id: 'p4', args: { x: '80%', y: '100%' } },
    ] })
    expect(overridden.edges[0].router).toBe('normal')
  })

  it('only shows connected device points in run mode and uses each live port color', () => {
    const input = routedScreen('p1', 'left', 112, 50)
    input.nodes[0].props = { connectionPoints: [
      { id: 'p1', side: 'right', offset: 0.5 },
      { id: 'p2', side: 'right', offset: 0.8 },
      { id: 'p3', side: 'bottom', offset: 0.2 },
    ] }
    input.edges.push({
      ...input.edges[0], id: 'second', source: { nodeId: 'source', portId: 'p2' }, target: { nodeId: 'target', portId: 'top' },
    }, {
      ...input.edges[0], id: 'dangling', source: { nodeId: 'source', portId: 'p3' }, target: { nodeId: 'target', portId: 'p9' },
    })
    const run = screenToX6Cells(input, routingManifests, 'run', {
      screenId: input.id, nodes: { source: 'energized' }, edges: {},
      ports: { 'source:p1': 'energized', 'source:p2': 'deenergized', 'source:p3': 'energized' },
    })
    expect(run.nodes[0].ports).toMatchObject({
      groups: { absolute: { attrs: { portBody: { r: 0, magnet: false, pointerEvents: 'none', fill: 'var(--hmi-surface)' } } } },
      items: [
        { id: 'p1', args: { x: '100%', y: '50%' }, hmiVisible: true,
          attrs: { portBody: { r: 3.75, stroke: 'var(--hmi-energized)' } } },
        { id: 'p2', args: { x: '100%', y: '80%' }, hmiVisible: true,
          attrs: { portBody: { r: 3.75, stroke: 'var(--hmi-deenergized)' } } },
        { id: 'p3', hmiVisible: false },
      ],
    })
    const [edit] = screenToX6Cells(input, routingManifests, 'edit').nodes
    expect(edit.ports).toMatchObject({
      groups: { absolute: { attrs: { portBody: { r: 4, magnet: true } } } },
      items: [{ hmiVisible: true }, { hmiVisible: true }, { hmiVisible: true }],
    })
    expect(x6ToScreenJson(input, run)).toStrictEqual(input)
  })

  it('raises the label for short horizontal dashed edges in either direction', () => {
    const input = routedScreen('right', 'left', 112, 50, { kind: 'dashed', label: '环网联络' })
    const [wire] = input.edges
    const raisedLabel = { distance: 0.5, offset: { x: 0, y: -12 } }
    const position = () => screenToX6Cells(input, routingManifests).edges[0].labels
    expect(position()).toMatchObject([{ position: raisedLabel }])
    ;[wire.source, wire.target] = [wire.target, wire.source]
    expect(position()).toMatchObject([{ position: raisedLabel }])
    wire.kind = 'cable'
    expect(position()).toMatchObject([{ position: 0.5 }])
    wire.kind = 'dashed'
    input.nodes[1].x = 300
    expect(position()).toMatchObject([{ position: 0.5 }])
    input.nodes[1].x = 112
    wire.vertices = [{ x: 95, y: 75 }]
    expect(position()).toMatchObject([{ position: 0.5 }])
  })
})
