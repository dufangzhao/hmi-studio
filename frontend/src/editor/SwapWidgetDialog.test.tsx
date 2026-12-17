import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { ScreenEdge, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import { SwapWidgetPreview } from './SwapWidgetDialog'

it('previews the concrete bindings and incident edges from the current editor draft', () => {
  const current: WidgetManifest = {
    schemaVersion: '1.0', id: 'before', version: '1.0.0', name: '电气控件', category: 'electrical', renderKind: 'svg',
    defaultSize: { width: 100, height: 50 }, propsSchema: {}, themeTokens: [], resizable: true, rotatable: false,
    topology: { role: 'terminal' },
    tagSlots: {
      status: { label: '状态', dataTypes: ['bool'], direction: 'read', required: true },
      value: { label: '数值', dataTypes: ['float32', 'bool'], direction: 'read', required: false },
      unbound: { label: '空槽位', dataTypes: ['bool'], direction: 'read', required: false },
    },
    ports: [
      { id: 'a', side: 'top', offset: 0.5, electrical: true },
      { id: 'b', side: 'bottom', offset: 0.5, electrical: true },
    ],
  }
  const target: WidgetManifest = {
    ...current, id: 'after', name: '新控件',
    tagSlots: { ...current.tagSlots, value: { ...current.tagSlots.value, dataTypes: ['float32'] } },
    ports: [current.ports[0]],
  }
  const node: ScreenNode = {
    id: 'node', widgetId: current.id, x: 0, y: 0, width: 180, height: 70, props: {},
    tagBindings: { status: 'breaker.status', value: 'breaker.value', removed: 'breaker.removed' },
  }
  const tagsMap = new Map<string, TagDefinition>(Object.values(node.tagBindings).map((id) => [
    id, { id, name: id, access: 'ro', deviceId: 'sim', dataType: 'bool' },
  ]))
  const edges: ScreenEdge[] = [
    { id: 'kept', source: { nodeId: 'node', portId: 'a' }, target: { nodeId: 'next', portId: 'in' }, kind: 'cable' },
    { id: 'dropped', source: { nodeId: 'prev', portId: 'out' }, target: { nodeId: 'node', portId: 'b' }, kind: 'cable' },
    { id: 'unrelated', source: { nodeId: 'prev', portId: 'out' }, target: { nodeId: 'next', portId: 'in' }, kind: 'cable' },
  ]

  const markup = renderToStaticMarkup(<SwapWidgetPreview {...{ node, current, target, tagsMap, edges }} />)
  expect(markup).toContain('<dt>保留的绑定</dt><dd><div>status → breaker.status</div></dd>')
  expect(markup).toContain('value → breaker.value（新控件的这项绑定不支持 bool 类型的变量）')
  expect(markup).toContain('removed → breaker.removed（新控件没有对应的变量绑定项）')
  expect(markup).toContain('保留 1 条 · 断开 1 条')
  expect(markup).toContain('3 条替换警告')
  expect(markup).toContain('已移除连线 dropped，替换后的控件缺少对应端口')
  expect(markup).not.toContain('unbound')
  expect(markup).not.toContain('unrelated')

  tagsMap.set('breaker.value', { id: 'breaker.value', name: '温度', access: 'ro', deviceId: 'sim', dataType: 'float64' })
  const withDouble = renderToStaticMarkup(<SwapWidgetPreview {...{ node, current, target, tagsMap, edges }} />)
  expect(withDouble).toContain('新控件的这项绑定不支持 double 类型的变量')
  expect(tagsMap.get('breaker.value')?.dataType).toBe('float64')
})
