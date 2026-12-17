import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { ScreenEdge, ScreenJson, ScreenNode, WidgetManifest } from '../contracts'
import equipmentImage from '../widgets/equipment-image/manifest.json'
import stateEquipment from '../widgets/state-equipment/manifest.json'
import { ConnectionPointsSection } from './ConnectionPointsSection'
import { Inspector } from './Inspector'

const equipmentManifest = equipmentImage as unknown as WidgetManifest
const stateManifest = stateEquipment as unknown as WidgetManifest
const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
}

const edges: ScreenEdge[] = [
  { id: 'e1', source: { nodeId: 'eq-1', portId: 'top' }, target: { nodeId: 'other', portId: 'in' }, kind: 'cable' },
]

function nodeFor(props: Record<string, unknown>, overrides: Partial<ScreenNode> = {}): ScreenNode {
  return {
    id: 'eq-1', widgetId: 'equipment-image', x: 0, y: 0, width: 160, height: 120,
    props, tagBindings: {}, ...overrides,
  }
}

function section(
  node: ScreenNode, manifest: WidgetManifest = equipmentManifest, locked = false,
): string {
  return renderToStaticMarkup(
    <ConnectionPointsSection
      node={node}
      manifest={manifest}
      edges={edges}
      locked={locked}
      onUpdateNode={noop}
      onNotify={noop}
    />,
  )
}

function inspector(node: ScreenNode, manifest: WidgetManifest = equipmentManifest): string {
  return renderToStaticMarkup(
    <Inspector
      screen={screen}
      revision={1}
      edges={edges}
      node={node}
      edge={null}
      manifest={manifest}
      tags={[]}
      tagsMap={new Map()}
      meta={{}}
      onUpdateNode={noop}
      onUpdateEdge={noop}
      onBind={noop}
      onSwap={() => undefined}
      onMetaChange={noop}
      onNotify={noop}
    />,
  )
}

it('shows numbered dots, side/offset controls and real connection status', () => {
  const markup = section(nodeFor({
    label: '1#主变',
    connectionPoints: [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
    ],
  }))

  expect(markup).toContain('连接点')
  expect(markup).toContain('2 个 · 1 已接线')
  expect(markup).toContain('横边从左往右，竖边从上往下')
  expect(markup).toContain('hmi-cp__dot')
  expect(markup).toContain('data-connected="true"')
  expect(markup).toContain('data-connected="false"')
  expect(markup).toContain('已接线 · 1 条')
  expect(markup).toContain('未接线')
  expect(markup).toContain('aria-label="连接点 top 所在边"')
  expect(markup).toContain('aria-label="连接点 top 的位置百分比"')
  expect(markup).toContain('value="50"')
  expect(markup).toContain('value="25"')
  expect(markup).toContain('aria-label="新连接点所在边"')
  expect(markup).toContain('添加连接点')
})

it('blocks deleting a connected point and explains that the line must be detached first', () => {
  const markup = section(nodeFor({
    connectionPoints: [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
    ],
  }))

  expect(markup).toContain('aria-disabled="true"')
  expect(markup).toContain(
    'aria-description="连接点「top」已有 1 条连线，请先在画布上断开对应连线，再删除该连接点。"',
  )
  expect(markup.match(/删除前请先断开连线/g)).toHaveLength(1)
  expect(markup).not.toContain('hmi-cp__guard')
  // 未接线的 p1 仍可直接删除。
  expect(markup).toContain('aria-label="删除连接点 p1"')
  expect(markup).not.toMatch(/<button[^>]* title=/)
})

it('locks every editor control while the node is locked', () => {
  const markup = section(nodeFor({
    connectionPoints: [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
    ],
  }), equipmentManifest, true)

  expect(markup).toContain('节点已锁定，解锁后才能添加、移动或删除连接点。')
  expect((markup.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(6)
})

it('explains the legacy enabledPorts source until the first edit', () => {
  const markup = section(nodeFor({ enabledPorts: ['top', 'bottom'] }))

  expect(markup).toContain('title="沿用原有连接点"')
  expect(markup).toContain('2 个')
  expect(markup).toContain('>top<')
  expect(markup).toContain('>bottom<')
})

it('treats an empty explicit list as no points', () => {
  const markup = section(nodeFor({ connectionPoints: [] }))

  expect(markup).toContain('0 个')
  expect(markup).toContain('当前没有连接点')
  expect(markup).toContain('无连接点')
  expect(markup).not.toContain('hmi-cp__dot')
})

it('reports invalid stored connection points instead of drawing ghost points', () => {
  const markup = section(nodeFor({
    connectionPoints: [
      { id: 'p1', side: 'top', offset: 0.5 },
      { id: 'p2', side: 'top', offset: 0.5 },
    ],
  }))

  expect(markup).toContain('当前连接点数据无效')
  expect(markup).toContain('连接点数据无效')
  expect(markup).not.toContain('hmi-cp__dot')
})

it('places the dedicated section before style and dynamic properties and hides raw arrays', () => {
  const markup = inspector(nodeFor({
    label: '1#主变',
    connectionPoints: [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
    ],
  }))

  expect(markup).toContain('hmi-cp__preview')
  expect(markup.indexOf('hmi-cp__preview')).toBeLessThan(markup.indexOf('通用样式'))
  expect(markup.indexOf('hmi-cp__preview')).toBeLessThan(markup.indexOf('动态属性'))
  expect(markup).not.toContain('enabledPorts')
  expect(markup).not.toContain('connectionPoints')
  expect(markup).not.toContain('启用电气端口')
  expect(markup).not.toContain('连接点（id、side、offset）')
  // 其它动态属性照旧。
  expect(markup).toContain('设备名称')
  expect(markup).toContain('设备图')
  expect(markup).toContain('叠加层')
})

it('offers the section for state-equipment too', () => {
  const markup = inspector(nodeFor({}, { widgetId: 'state-equipment' }), stateManifest)

  expect(markup).toContain('hmi-cp__preview')
  expect(markup).toContain('4 个')
  expect(markup).toContain('添加连接点')
})

it('keeps raw enabledPorts/connectionPoints editable for other widgets', () => {
  const busbarLike: WidgetManifest = {
    ...equipmentManifest,
    id: 'busbar',
    name: '母线',
    ports: [],
    propsSchema: {
      enabledPorts: { type: 'array', title: '启用电气端口' },
      connectionPoints: { type: 'array', title: '连接点原始数组' },
    },
  }
  const markup = inspector(nodeFor({ enabledPorts: ['top'], connectionPoints: [] }, { widgetId: 'busbar' }), busbarLike)

  expect(markup).not.toContain('hmi-cp__preview')
  expect(markup).toContain('启用电气端口')
  expect(markup).toContain('连接点原始数组')
  expect(markup).toContain('enabledPorts')
  expect(markup).toContain('connectionPoints')
})

it('uses only theme tokens in the local stylesheet', () => {
  const css = readFileSync(new URL('./connectionPoints.css', import.meta.url), 'utf8')
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  expect(css).not.toMatch(/\brgba?\(/i)
  expect(css).toContain('var(--hmi-accent)')
  expect(css).toContain('var(--hmi-text-inverse)')
  expect(css).toContain('var(--hmi-focus-ring)')
  expect(css).toContain('.hmi-cp__dot')
})
