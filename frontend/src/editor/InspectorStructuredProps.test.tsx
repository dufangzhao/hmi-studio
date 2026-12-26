import { readFileSync } from 'node:fs'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import ledMatrix from '../widgets/led-matrix/manifest.json'
import telemetryCard from '../widgets/telemetry-card/manifest.json'
import telemetryTable from '../widgets/telemetry-table/manifest.json'
import trendPanel from '../widgets/trend-panel/manifest.json'
import { telemetryCardDefaultRows } from '../widgets/telemetry-card'
import { Inspector } from './Inspector'
import { PropsForm } from './PropsForm'
import {
  LedMatrixItemsEditor,
  MultiStateMappingsEditor,
  TelemetryCardRowsEditor,
  TelemetryTableAxisEditor,
  TelemetryTableCellsEditor,
  TrendPanelSeriesEditor,
} from './InspectorStructuredProps'
import {
  remapTableCellBindingsOnDelete,
  remapTableCellBindingsOnMove,
} from './telemetryTableBindings'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const ledManifest = ledMatrix as unknown as WidgetManifest
const cardManifest = telemetryCard as unknown as WidgetManifest
const tableManifest = telemetryTable as unknown as WidgetManifest
const trendManifest = trendPanel as unknown as WidgetManifest
const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: '主画面',
  revision: 1,
  nodes: [],
  edges: [],
  canvas: { width: 1200, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
}

const sampleTags: TagDefinition[] = [
  { id: 'GEN.Power', name: '发电机功率', dataType: 'float32', access: 'ro', unit: 'MW', deviceId: 'sim' },
  { id: 'GEN.Voltage', name: '机端电压', dataType: 'float32', access: 'rw', unit: 'kV', deviceId: 'sim' },
  { id: 'GEN.Current', name: '定子电流', dataType: 'float32', access: 'ro', unit: 'A', deviceId: 'sim' },
  { id: 'GEN.RunBool', name: '运行状态', dataType: 'bool', access: 'ro', deviceId: 'sim' },
  { id: 'GEN.WriteOnly', name: '只写命令', dataType: 'float32', access: 'wo', deviceId: 'sim' },
]

const groupedSampleTags: TagDefinition[] = [
  { id: 'WT1.Ia', name: 'A相电流', dataType: 'float32', access: 'ro', unit: 'A', deviceId: 'sim-1', group: '1#风机', format: '0.0' },
  { id: 'WT1.Run', name: '运行状态', dataType: 'bool', access: 'ro', deviceId: 'sim-1', group: '1#风机' },
  { id: 'WT2.Ia', name: '2# A相电流', dataType: 'int32', access: 'ro', unit: 'A', deviceId: 'sim-1', group: '2#风机', format: '0' },
  { id: 'WT1.Uab', name: 'AB线电压', dataType: 'float32', access: 'rw', unit: 'kV', deviceId: 'sim-1', group: '1#风机', format: '0.00' },
  { id: 'WT1.Cmd', name: '只写命令', dataType: 'float32', access: 'wo', deviceId: 'sim-1', group: '1#风机', format: '0.0' },
  { id: 'WT2.Temp', name: '2# 油温', dataType: 'float64', access: 'rw', unit: '℃', deviceId: 'mb-1', group: '1#风机', format: 'F2' },
  { id: 'WT1.P', name: '有功功率', dataType: 'float32', access: 'ro', unit: 'kW', deviceId: 'sim-1', group: '1#风机', format: 'N3' },
  { id: 'WT1.Txt', name: '设备文本', dataType: 'string', access: 'ro', deviceId: 'sim-1', group: '1#风机' },
  { id: 'WT2.U', name: '2# 电压', dataType: 'float32', access: 'rw', unit: 'kV', deviceId: 'sim-1', group: '2#风机' },
  { id: 'WT1.NoGroup', name: '未分组数值', dataType: 'float32', access: 'ro', unit: 'V', deviceId: 'sim-1' },
  { id: 'WT1.BlankGroup', name: '空白分组', dataType: 'float32', access: 'ro', unit: 'V', deviceId: 'sim-1', group: '   ' },
  { id: 'WT2.F2', name: '2# 频率', dataType: 'float32', access: 'ro', unit: 'Hz', deviceId: 'sim-1', group: '2#风机', format: 'F2' },
  { id: 'WT2.F9', name: '2# 精度上限', dataType: 'float32', access: 'ro', unit: '', deviceId: 'sim-1', group: '2#风机', format: 'F9' },
  { id: ' 2#.Ia ', name: '2# 保留编号空格', dataType: 'float64', access: 'ro', unit: 'A', deviceId: 'sim-1', group: '2#风机', format: '0.0000000' },
]

function nodeFor(
  widgetId: string,
  props: Record<string, unknown>,
  tagBindings: Record<string, string> = {},
): ScreenNode {
  return {
    id: 'n-struct',
    widgetId,
    x: 0,
    y: 0,
    width: 320,
    height: 220,
    props,
    tagBindings,
  }
}

function inspectorProps(
  node: ScreenNode,
  manifest: WidgetManifest,
  overrides: Partial<ComponentProps<typeof Inspector>> = {},
): ComponentProps<typeof Inspector> {
  return {
    screen,
    revision: 1,
    edges: [],
    node,
    edge: null,
    manifest,
    tags: sampleTags,
    tagsMap: new Map(sampleTags.map((tag) => [tag.id, tag])),
    meta: {},
    onUpdateNode: noop,
    onUpdateEdge: noop,
    onBind: noop,
    onSwap: () => undefined,
    onMetaChange: noop,
    onNotify: noop,
    ...overrides,
  }
}

function renderNodeInspector(
  renderer: ReturnType<typeof createHookRenderer>,
  props: ComponentProps<typeof Inspector>,
): ReactNode {
  return renderer.render(() => {
    const element = Inspector(props) as ReactElement
    if (typeof element.type === 'function') {
      return (element.type as (input: unknown) => ReactNode)(element.props)
    }
    return element
  })
}

function expandFunctionChildren(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandFunctionChildren)
  if (!node || typeof node !== 'object' || !('type' in node)) return node
  const el = node as ReactElement<{ children?: ReactNode }>
  if (typeof el.type === 'function') {
    const childRenderer = createHookRenderer()
    const rendered = childRenderer.render(() => (el.type as (input: unknown) => ReactNode)(el.props))
    return expandFunctionChildren(rendered)
  }
  if (el.props?.children !== undefined) {
    return { ...el, props: { ...el.props, children: expandFunctionChildren(el.props.children) } }
  }
  return el
}

function renderPropsFormFromInspector(
  renderer: ReturnType<typeof createHookRenderer>,
  props: ComponentProps<typeof Inspector>,
): ReactNode {
  const inspTree = renderNodeInspector(renderer, props)
  const form = findElement<ComponentProps<typeof PropsForm>>(inspTree, (el) => el.type === PropsForm)
  expect(form).toBeDefined()
  const formRenderer = createHookRenderer()
  return formRenderer.render(() => PropsForm(form!.props))
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
}

function optionElements(node: ReactNode): ReactElement<{ value?: string; children?: ReactNode }>[] {
  if (Array.isArray(node)) return node.flatMap(optionElements)
  if (!node || typeof node !== 'object' || !('type' in node)) return []
  const el = node as ReactElement<{ value?: string; children?: ReactNode }>
  if (el.type === 'option') return [el]
  return optionElements(el.props?.children)
}

describe('telemetryTableBindings pure re-indexing', () => {
  it('deletes row/column bindings and shifts subsequent cell_r*_c* slots while preserving non-cell bindings', () => {
    const bindings = {
      cell_r1_c1: 'A1',
      cell_r1_c2: 'A2',
      cell_r2_c1: 'B1',
      cell_r2_c2: 'B2',
      cell_r3_c1: 'C1',
      cell_r3_c2: 'C2',
      extra: 'KEEP.ME',
    }
    // 删除第 2 行 (index 1)：r2 移除，r3 -> r2
    expect(remapTableCellBindingsOnDelete(bindings, 'rows', 1)).toEqual({
      cell_r1_c1: 'A1',
      cell_r1_c2: 'A2',
      cell_r2_c1: 'C1',
      cell_r2_c2: 'C2',
      extra: 'KEEP.ME',
    })
    // 删除第 1 列 (index 0)：c1 移除，c2 -> c1
    expect(remapTableCellBindingsOnDelete(bindings, 'columns', 0)).toEqual({
      cell_r1_c1: 'A2',
      cell_r2_c1: 'B2',
      cell_r3_c1: 'C2',
      extra: 'KEEP.ME',
    })
  })

  it('reorders cell_r*_c* bindings synchronously when rows or columns are moved', () => {
    const bindings = {
      cell_r1_c1: 'R1C1',
      cell_r2_c1: 'R2C1',
      cell_r1_c2: 'R1C2',
      cell_r2_c2: 'R2C2',
    }
    expect(remapTableCellBindingsOnMove(bindings, 'rows', 0, 1)).toEqual({
      cell_r2_c1: 'R1C1',
      cell_r1_c1: 'R2C1',
      cell_r2_c2: 'R1C2',
      cell_r1_c2: 'R2C2',
    })
  })
})

describe('Inspector structured editors (telemetry-table, trend-panel, telemetry-card, led-matrix)', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  it('telemetry-table renders structured cell binding/clear and atomically re-indexes cell bindings on row/column delete without raw JSON', () => {
    const onBind = vi.fn()
    const onUpdateNode = vi.fn()
    const node = nodeFor('telemetry-table', {
      title: '并网遥测表',
      rows: [{ label: '1#机组' }, { label: '2#机组' }, { label: '3#机组' }],
      columns: [{ title: '功率', unit: 'MW' }, { title: '电压', unit: 'kV' }],
    }, {
      cell_r1_c1: 'GEN.Power',
      cell_r2_c1: 'GEN.Voltage',
      cell_r3_c1: 'GEN.Current',
      cell_r3_c2: 'GEN.Voltage',
    })

    const html = renderToStaticMarkup(<Inspector {...inspectorProps(node, tableManifest)} />)
    expect(html).not.toContain('hmi-input--code')
    expect(html).toContain('逐单元格绑定')
    expect(html).toContain('4 / 6')
    expect(html).toContain('单元格 1#机组 / 功率 (cell_r1_c1)')

    // 逐单元格绑定与清除
    const cellsTree = expandFunctionChildren(renderer.render(() => TelemetryTableCellsEditor({
      rows: node.props.rows,
      columns: node.props.columns,
      disabled: false,
      tags: sampleTags,
      tagBindings: node.tagBindings,
      onBind,
    })))
    const selectR1C2 = findElement<{ onChange?: (e: { target: { value: string } }) => void }>(cellsTree, (el) =>
      el.type === 'select' && el.props['aria-label'] === '单元格 1#机组 / 电压 (cell_r1_c2)')
    expect(selectR1C2).toBeDefined()
    selectR1C2!.props.onChange!({ target: { value: 'GEN.Voltage' } })
    expect(onBind).toHaveBeenCalledWith('cell_r1_c2', 'GEN.Voltage')

    const clearR1C1 = findElement<{ onClick?: () => void }>(cellsTree, (el) =>
      el.type === 'button' && el.props['aria-label'] === '清除 单元格 1#机组 / 功率 (cell_r1_c1)')
    expect(clearR1C1).toBeDefined()
    clearR1C1!.props.onClick!()
    expect(onBind).toHaveBeenCalledWith('cell_r1_c1', null)

    // 经 Inspector 删除第 2 行：单次 onUpdateNode 原子更新 rows 与重排后的 tagBindings（单步可撤销）
    const formTree = renderPropsFormFromInspector(renderer, inspectorProps(node, tableManifest, { onUpdateNode }))
    const rowEditor = findElement<ComponentProps<typeof TelemetryTableAxisEditor>>(formTree, (el) =>
      el.type === TelemetryTableAxisEditor && el.props.axis === 'rows')
    expect(rowEditor).toBeDefined()
    const rowEditorTree = TelemetryTableAxisEditor(rowEditor!.props)
    const delRow2 = findElement<{ onClick?: () => void }>(rowEditorTree, (el) =>
      el.type === 'button' && el.props['aria-label'] === '删除行 R2')
    expect(delRow2).toBeDefined()
    delRow2!.props.onClick!()

    expect(onUpdateNode).toHaveBeenCalledExactlyOnceWith({
      props: {
        title: '并网遥测表',
        rows: [{ label: '1#机组' }, { label: '3#机组' }],
        columns: [{ title: '功率', unit: 'MW' }, { title: '电压', unit: 'kV' }],
      },
      tagBindings: {
        cell_r1_c1: 'GEN.Power',
        cell_r2_c1: 'GEN.Current',
        cell_r2_c2: 'GEN.Voltage',
      },
    })
  })

  it('trend-panel replaces JSON with structured series editor supporting add/delete, numeric tag filtering, and title/unit/color edits', () => {
    const onUpdateNode = vi.fn()
    const onBind = vi.fn()
    const node = nodeFor('trend-panel', {
      title: '功率曲线',
      series: [{ key: 'series1', label: '曲线 1', unit: '', tone: 'accent' }],
    }, {
      series1: 'GEN.Power',
    })

    const html = renderToStaticMarkup(<Inspector {...inspectorProps(node, trendManifest)} />)
    expect(html).not.toContain('hmi-input--code')
    expect(html).toContain('趋势曲线配置')
    expect(html).toContain('+ 添加曲线')
    // 兼容过滤：bool 与 wo 不得出现在可选测点列表中
    expect(html).toContain('GEN.Power')
    expect(html).toContain('GEN.Voltage')
    expect(html).not.toContain('GEN.RunBool')
    expect(html).not.toContain('GEN.WriteOnly')

    const formTree = renderPropsFormFromInspector(renderer, inspectorProps(node, trendManifest, { onUpdateNode, onBind }))
    const seriesEditor = findElement<ComponentProps<typeof TrendPanelSeriesEditor>>(formTree, (el) =>
      el.type === TrendPanelSeriesEditor)
    expect(seriesEditor).toBeDefined()
    const editorTree = expandFunctionChildren(renderer.render(() => TrendPanelSeriesEditor(seriesEditor!.props)))

    // 添加第 2 条曲线
    const addBtn = findElement<{ onClick?: () => void }>(editorTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('添加曲线'))
    addBtn!.props.onClick!()
    expect(onUpdateNode).toHaveBeenLastCalledWith({
      props: expect.objectContaining({
        series: [
          { key: 'series1', label: '曲线 1', unit: '', tone: 'accent' },
          { key: 'series2', label: '曲线 2（示例）', unit: '', tone: 'good' },
        ],
      }),
    })

    // 选测点自动填充默认标题与单位（原子提交）
    onUpdateNode.mockClear()
    const tagSelect = findElement<{ onChange?: (e: { target: { value: string } }) => void }>(editorTree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'series1 测点')
    tagSelect!.props.onChange!({ target: { value: 'GEN.Voltage' } })
    expect(onUpdateNode).toHaveBeenCalledExactlyOnceWith({
      props: expect.objectContaining({
        series: [{ key: 'series1', label: '机端电压', unit: 'kV', tone: 'accent' }],
      }),
      tagBindings: { series1: 'GEN.Voltage' },
    })

    // 修改颜色、标题、单位
    onUpdateNode.mockClear()
    const toneSelect = findElement<{ onChange?: (e: { target: { value: string } }) => void }>(editorTree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'series1 颜色')
    toneSelect!.props.onChange!({ target: { value: 'alarm' } })
    expect(onUpdateNode).toHaveBeenCalledWith({
      props: expect.objectContaining({
        series: [{ key: 'series1', label: '曲线 1', unit: '', tone: 'alarm' }],
      }),
    })

    // 删除曲线时同步清除对应 series1 绑定
    onUpdateNode.mockClear()
    const delBtn = findElement<{ onClick?: () => void }>(editorTree, (el) =>
      el.type === 'button' && el.props['aria-label'] === '删除曲线 series1')
    delBtn!.props.onClick!()
    expect(onUpdateNode).toHaveBeenCalledExactlyOnceWith({
      props: expect.objectContaining({ series: [] }),
      tagBindings: {},
    })
  })

  it('grows a new one-row card with a group in one edit only when the extra space is free', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ key: `row${i + 1}` }))
    const card = { ...nodeFor('telemetry-card', { rows: rows.slice(0, 1) }), ...cardManifest.defaultSize }
    const fill = (node: ScreenNode, others: ScreenNode[] = []) => {
      const onUpdateNode = vi.fn()
      const form = renderPropsFormFromInspector(renderer, inspectorProps(node, cardManifest, {
        onUpdateNode, screen: { ...screen, nodes: [node, ...others] },
      }))
      const editor = findElement<ComponentProps<typeof TelemetryCardRowsEditor>>(form, el => el.type === TelemetryCardRowsEditor)!
      editor.props.onCommit!(rows, { row1: 'WT1.Ia' })
      expect(onUpdateNode).toHaveBeenCalledTimes(1)
      return onUpdateNode.mock.calls[0][0]
    }
    expect(fill(card)).toMatchObject({ height: 240, props: { rows }, tagBindings: { row1: 'WT1.Ia' } })
    expect(fill(card, [{ ...card, id: 'below', y: card.height + 2 }])).not.toHaveProperty('height')
    expect(fill({ ...card, y: 670 })).not.toHaveProperty('height')
    expect(fill({ ...card, height: 120 })).not.toHaveProperty('height')
    expect(fill({ ...card, tagBindings: { row1: 'old' } })).not.toHaveProperty('height')
  })

  it('telemetry-card defaults row2 to auto (not red/alarm) and allows editing row color without raw JSON', () => {
    const onUpdateNode = vi.fn()
    // 未物化 props.rows 时应使用安全默认行（第 2 行颜色为 auto 而非 alarm）
    const defaultNode = nodeFor('telemetry-card', { title: '机侧参数' }, { row2: 'GEN.Voltage' })
    const html = renderToStaticMarkup(<Inspector {...inspectorProps(defaultNode, cardManifest)} />)
    expect(html).not.toContain('hmi-input--code')
    expect(html).toContain('aria-label="row2 颜色"')

    const formTree = renderPropsFormFromInspector(renderer, inspectorProps(defaultNode, cardManifest, { onUpdateNode }))
    const rowsEditor = findElement<ComponentProps<typeof TelemetryCardRowsEditor>>(formTree, (el) =>
      el.type === TelemetryCardRowsEditor)
    expect(rowsEditor).toBeDefined()
    const rows = rowsEditor!.props.value as Array<{ key: string; valueTone?: string }>
    expect(rows[1]?.key).toBe('row2')
    expect(rows[1]?.valueTone).toBe('auto')

    const rowsRenderer = createHookRenderer()
    const rowsTree = rowsRenderer.render(() => TelemetryCardRowsEditor(rowsEditor!.props))
    const row2Color = findElement<{ value?: string; onChange?: (e: { target: { value: string } }) => void }>(rowsTree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'row2 颜色')
    expect(row2Color?.props.value).toBe('auto')
    row2Color!.props.onChange!({ target: { value: 'warn' } })
    expect(onUpdateNode).toHaveBeenCalledWith({
      props: expect.objectContaining({
        rows: expect.arrayContaining([
          expect.objectContaining({ key: 'row2', valueTone: 'warn' }),
        ]),
      }),
    })
    rowsRenderer.unmount()
  })

  it('led-matrix bit select defaults to whole value, writes integer bits, and removes bit for whole value', () => {
    const onUpdateNode = vi.fn()
    const node = nodeFor('led-matrix', {
      items: [
        { key: 'led1', label: '过流', onTone: 'alarm', offTone: 'good', invert: false, bit: 3 },
        { key: 'led2', label: '过压', onTone: 'alarm', offTone: 'good', invert: false },
        { key: 'led3', label: '欠压', onTone: 'alarm', offTone: 'good', invert: false, bit: null },
        { key: 'led4', label: '过温', onTone: 'alarm', offTone: 'good', invert: false, bit: '' },
        { key: 'led5', label: '堵转', onTone: 'alarm', offTone: 'good', invert: false, bit: 0 },
      ],
    }, {})

    const formTree = renderPropsFormFromInspector(renderer, inspectorProps(node, ledManifest, { onUpdateNode }))
    const ledEditor = findElement<ComponentProps<typeof LedMatrixItemsEditor>>(formTree, (el) =>
      el.type === LedMatrixItemsEditor)
    expect(ledEditor).toBeDefined()
    const ledTree = LedMatrixItemsEditor(ledEditor!.props)
    const bitSelect = (key: string) => findElement<{
      value?: string
      onChange?: (e: { target: { value: string } }) => void
      children?: ReactNode
    }>(ledTree, (el) => el.type === 'select' && el.props['aria-label'] === `${key} 位号`)

    const led1 = bitSelect('led1')
    expect(led1).toBeDefined()
    expect(led1!.props.value).toBe('3')
    const options = optionElements(led1!.props.children)
    expect(options.map((option) => option.props.value)).toEqual([
      '', ...Array.from({ length: 32 }, (_, index) => String(index)),
    ])
    expect(textOf(options[0].props.children)).toBe('整值')
    expect(textOf(options[1].props.children)).toBe('位 0')
    expect(textOf(options[32].props.children)).toBe('位 31')

    // 旧的非位模式（缺省/null/空字符串）显示为整值，0 位仍显示为位 0。
    expect(bitSelect('led2')?.props.value).toBe('')
    expect(bitSelect('led3')?.props.value).toBe('')
    expect(bitSelect('led4')?.props.value).toBe('')
    expect(bitSelect('led5')?.props.value).toBe('0')

    const itemsAfterCall = () =>
      (onUpdateNode.mock.lastCall as unknown as [{ props: { items: Array<Record<string, unknown>> } }])[0].props.items

    onUpdateNode.mockClear()
    bitSelect('led1')!.props.onChange!({ target: { value: '17' } })
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    const withBit = itemsAfterCall()
    expect(withBit[0].bit).toBe(17)
    expect(Number.isInteger(withBit[0].bit)).toBe(true)
    expect(withBit[1]).not.toHaveProperty('bit')

    onUpdateNode.mockClear()
    bitSelect('led1')!.props.onChange!({ target: { value: '' } })
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    const cleared = itemsAfterCall()
    expect(cleared[0]).not.toHaveProperty('bit')
    expect(cleared[0]).toMatchObject({
      key: 'led1', label: '过流', onTone: 'alarm', offTone: 'good', invert: false,
    })

    onUpdateNode.mockClear()
    bitSelect('led2')!.props.onChange!({ target: { value: '0' } })
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    const zero = itemsAfterCall()
    expect(zero[1].bit).toBe(0)
    expect(Number.isInteger(zero[1].bit)).toBe(true)

    onUpdateNode.mockClear()
    bitSelect('led3')!.props.onChange!({ target: { value: '' } })
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    const legacyCleared = itemsAfterCall()
    expect(legacyCleared[2]).not.toHaveProperty('bit')
    expect(legacyCleared[2].bit).not.toBe(0)
  })

  it('led-matrix normalizes legacy muted offTone to off and edits invert cleanly without raw JSON', () => {
    const onUpdateNode = vi.fn()
    const node = nodeFor('led-matrix', {
      items: [{ key: 'led1', label: '并网允许', onTone: 'good', offTone: 'muted' }],
    }, { led1: 'GEN.RunBool' })

    const html = renderToStaticMarkup(<Inspector {...inspectorProps(node, ledManifest)} />)
    expect(html).not.toContain('hmi-input--code')
    expect(html).toContain('<option value="off" selected="">灭:灰</option>')

    const formTree = renderPropsFormFromInspector(renderer, inspectorProps(node, ledManifest, { onUpdateNode }))
    const ledEditor = findElement<ComponentProps<typeof LedMatrixItemsEditor>>(formTree, (el) =>
      el.type === LedMatrixItemsEditor)
    expect(ledEditor).toBeDefined()
    const ledTree = LedMatrixItemsEditor(ledEditor!.props)
    const offSelect = findElement<{ value?: string; onChange?: (e: { target: { value: string } }) => void }>(ledTree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'led1 熄灭色')
    expect(offSelect?.props.value).toBe('off')
    offSelect!.props.onChange!({ target: { value: 'alarm' } })
    expect(onUpdateNode).toHaveBeenCalledWith({
      props: expect.objectContaining({
        items: [{ key: 'led1', label: '并网允许', onTone: 'good', offTone: 'alarm' }],
      }),
    })
  })
})

function cardEditorPropsFromInspector(
  renderer: ReturnType<typeof createHookRenderer>,
  node: ScreenNode,
  overrides: Partial<ComponentProps<typeof Inspector>> = {},
): ComponentProps<typeof TelemetryCardRowsEditor> {
  const formTree = renderPropsFormFromInspector(renderer, inspectorProps(node, cardManifest, overrides))
  const editor = findElement<ComponentProps<typeof TelemetryCardRowsEditor>>(formTree, (el) =>
    el.type === TelemetryCardRowsEditor)
  expect(editor).toBeDefined()
  return editor!.props
}

type GroupSelectProps = {
  disabled?: boolean
  value?: string
  onChange?: (e: { target: { value: string } }) => void
  children?: ReactNode
}

function findGroupSelect(tree: ReactNode) {
  return findElement<GroupSelectProps>(tree, (el) =>
    el.type === 'select' && el.props['aria-label'] === '监测变量分组')
}

function findFillButton(tree: ReactNode) {
  return findElement<{
    disabled?: boolean
    title?: string
    onClick?: () => void
    children?: ReactNode
  }>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '按分组填充监测行')
}

function findAddRowButton(tree: ReactNode) {
  return findElement<{ disabled?: boolean; onClick?: () => void; children?: ReactNode }>(tree, (el) =>
    el.type === 'button' && textOf(el.props.children).includes('添加参数行'))
}

function groupOptionByText(tree: ReactNode, needle: string) {
  const select = findGroupSelect(tree)
  expect(select).toBeDefined()
  const option = optionElements(select!.props.children).find((item) =>
    textOf(item.props.children).includes(needle))
  expect(option).toBeDefined()
  return option!
}

function groupPreviewText(tree: ReactNode): string {
  const preview = findElement<{ children?: ReactNode }>(tree, (el) =>
    el.type === 'p' && textOf(el.props.children).startsWith('预览：'))
  return preview ? textOf(preview.props.children) : ''
}

describe('TelemetryCardRowsEditor group fill and row allocation', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  it('offers readable numeric groups in tag order, previews names/units, and atomically replaces rows/row bindings on click', () => {
    const onUpdateNode = vi.fn()
    const node = nodeFor('telemetry-card', { title: '机侧参数', subtitle: '保留副标题' }, {
      row1: 'OLD.Row1',
      row2: 'OLD.Row2',
      row32: 'OLD.Row32',
      keep: 'KEEP.ME',
      row33: 'KEEP.33',
    })
    const editorProps = cardEditorPropsFromInspector(renderer, node, {
      tags: groupedSampleTags,
      tagsMap: new Map(groupedSampleTags.map((tag) => [tag.id, tag])),
      onUpdateNode,
    })
    const editorRenderer = createHookRenderer()
    const renderEditor = () => editorRenderer.render(() => TelemetryCardRowsEditor(editorProps))

    let tree = renderEditor()
    const select = findGroupSelect(tree)
    expect(select).toBeDefined()
    expect(select!.props.value).toBe('')
    const options = optionElements(select!.props.children)
    expect(options.map((option) => textOf(option.props.children))).toEqual([
      '按分组填充',
      '1#风机 · 数据源 sim-1 · 3 项',
      '2#风机 · 数据源 sim-1 · 5 项',
      '1#风机 · 数据源 mb-1 · 1 项',
    ])
    // 只写、布尔、字符串、无分组/空白分组变量不进入分组选项。
    const optionText = options.map((option) => textOf(option.props.children)).join(' ')
    expect(optionText).not.toContain('只写命令')
    expect(optionText).not.toContain('运行状态')
    expect(optionText).not.toContain('设备文本')
    expect(optionText).not.toContain('未分组数值')
    expect(optionText).not.toContain('空白分组')

    const initialButton = findFillButton(tree)
    expect(initialButton).toBeDefined()
    expect(initialButton!.props.disabled).toBe(true)
    expect(textOf(initialButton!.props.children)).toContain('填入')
    expect(initialButton!.props.title).toContain('请先选择')

    // 仅选择分组不触发提交
    const firstGroupOption = groupOptionByText(tree, '1#风机 · 数据源 sim-1')
    select!.props.onChange!({ target: { value: firstGroupOption.props.value! } })
    expect(onUpdateNode).not.toHaveBeenCalled()

    tree = renderEditor()
    const preview = groupPreviewText(tree)
    expect(preview).toBe('预览：A相电流（A）、AB线电压（kV）、有功功率（kW）')
    expect(preview).not.toContain('运行状态')
    expect(preview).not.toContain('只写命令')
    expect(preview).not.toContain('设备文本')
    expect(preview).not.toContain('2# 油温')

    const replaceButton = findFillButton(tree)
    expect(replaceButton!.props.disabled).toBe(false)
    expect(textOf(replaceButton!.props.children)).toContain('替换为 3 行')
    expect(replaceButton!.props.title).toContain('替换')
    expect(replaceButton!.props.title).toContain('Ctrl+Z')

    replaceButton!.props.onClick!()
    expect(findFillButton(renderEditor())!.props.disabled).toBe(true)
    expect(onUpdateNode).toHaveBeenCalledExactlyOnceWith({
      props: {
        title: '机侧参数',
        subtitle: '保留副标题',
        rows: [
          { key: 'row1', label: 'A相电流', unit: 'A', decimals: 1, format: 'decimal', valueTone: 'auto' },
          { key: 'row2', label: 'AB线电压', unit: 'kV', decimals: 2, format: 'decimal', valueTone: 'auto' },
          { key: 'row3', label: '有功功率', unit: 'kW', decimals: 3, format: 'decimal', valueTone: 'auto' },
        ],
      },
      tagBindings: {
        keep: 'KEEP.ME',
        row33: 'KEEP.33',
        row1: 'WT1.Ia',
        row2: 'WT1.Uab',
        row3: 'WT1.P',
      },
    })
    editorRenderer.unmount()
  })

  it('fills from default rows without replacement wording, extracts format precision, and preserves exact tag IDs', () => {
    const onChange = vi.fn()
    const onCommit = vi.fn()
    const props: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: telemetryCardDefaultRows(),
      onChange,
      disabled: false,
      tags: groupedSampleTags,
      tagBindings: {},
      onBind: vi.fn(),
      onCommit,
    }
    const editorRenderer = createHookRenderer()
    const renderEditor = () => editorRenderer.render(() => TelemetryCardRowsEditor(props))

    let tree = renderEditor()
    const secondGroupOption = groupOptionByText(tree, '2#风机 · 数据源 sim-1')
    findGroupSelect(tree)!.props.onChange!({ target: { value: secondGroupOption.props.value! } })
    expect(onCommit).not.toHaveBeenCalled()

    tree = renderEditor()
    const fillButton = findFillButton(tree)
    expect(fillButton!.props.disabled).toBe(false)
    expect(textOf(fillButton!.props.children)).toContain('填入 5 行')
    expect(fillButton!.props.title).not.toContain('替换')
    expect(groupPreviewText(tree)).toContain('2# 频率（Hz）')

    fillButton!.props.onClick!()
    expect(onCommit).toHaveBeenCalledExactlyOnceWith([
      { key: 'row1', label: '2# A相电流', unit: 'A', decimals: 0, format: 'decimal', valueTone: 'auto' },
      { key: 'row2', label: '2# 电压', unit: 'kV', decimals: 1, format: 'decimal', valueTone: 'auto' },
      { key: 'row3', label: '2# 频率', unit: 'Hz', decimals: 2, format: 'decimal', valueTone: 'auto' },
      { key: 'row4', label: '2# 精度上限', unit: '', decimals: 6, format: 'decimal', valueTone: 'auto' },
      { key: 'row5', label: '2# 保留编号空格', unit: 'A', decimals: 6, format: 'decimal', valueTone: 'auto' },
    ], {
      row1: 'WT2.Ia',
      row2: 'WT2.U',
      row3: 'WT2.F2',
      row4: 'WT2.F9',
      row5: ' 2#.Ia ',
    })
    expect(onChange).not.toHaveBeenCalled()
    editorRenderer.unmount()
  })

  it('shows replacement wording and tooltip when custom rows exist without bindings', () => {
    const node = nodeFor('telemetry-card', {
      title: '自定义卡',
      rows: [{ key: 'row1', label: '自定义参数', unit: 'kW', decimals: 2, format: 'decimal', valueTone: 'warn' }],
    }, {})
    const editorProps = cardEditorPropsFromInspector(renderer, node, {
      tags: groupedSampleTags,
      tagsMap: new Map(groupedSampleTags.map((tag) => [tag.id, tag])),
    })
    const editorRenderer = createHookRenderer()
    const renderEditor = () => editorRenderer.render(() => TelemetryCardRowsEditor(editorProps))

    let tree = renderEditor()
    const option = groupOptionByText(tree, '1#风机 · 数据源 sim-1')
    findGroupSelect(tree)!.props.onChange!({ target: { value: option.props.value! } })
    tree = renderEditor()
    const button = findFillButton(tree)
    expect(textOf(button!.props.children)).toContain('替换为 3 行')
    expect(button!.props.title).toContain('替换现有监测行')
    editorRenderer.unmount()
  })

  it('blocks disabled editors and stale selections without committing', () => {
    const onCommit = vi.fn()
    const baseProps: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: telemetryCardDefaultRows(),
      onChange: vi.fn(),
      disabled: true,
      tags: groupedSampleTags,
      tagBindings: {},
      onBind: vi.fn(),
      onCommit,
    }
    const disabledRenderer = createHookRenderer()
    let tree = disabledRenderer.render(() => TelemetryCardRowsEditor(baseProps))
    expect(findGroupSelect(tree)!.props.disabled).toBe(true)
    const disabledOption = groupOptionByText(tree, '1#风机 · 数据源 sim-1')
    findGroupSelect(tree)!.props.onChange!({ target: { value: disabledOption.props.value! } })
    tree = disabledRenderer.render(() => TelemetryCardRowsEditor(baseProps))
    const disabledButton = findFillButton(tree)
    expect(disabledButton!.props.disabled).toBe(true)
    disabledButton!.props.onClick!()
    expect(onCommit).not.toHaveBeenCalled()
    disabledRenderer.unmount()

    const staleRenderer = createHookRenderer()
    const enabledProps = { ...baseProps, disabled: false }
    tree = staleRenderer.render(() => TelemetryCardRowsEditor(enabledProps))
    const option = groupOptionByText(tree, '1#风机 · 数据源 sim-1')
    findGroupSelect(tree)!.props.onChange!({ target: { value: option.props.value! } })
    const remainingTags = groupedSampleTags.filter((tag) => !(tag.deviceId === 'sim-1' && tag.group === '1#风机'))
    const staleProps = { ...enabledProps, tags: remainingTags }
    tree = staleRenderer.render(() => TelemetryCardRowsEditor(staleProps))
    const staleButton = findFillButton(tree)
    expect(staleButton!.props.disabled).toBe(true)
    expect(textOf(staleButton!.props.children)).toContain('填入')
    expect(staleButton!.props.title).toContain('失效')
    const staleIssue = findElement<{ children?: ReactNode }>(tree, (el) =>
      el.type === 'p' && textOf(el.props.children).includes('所选分组已失效'))
    expect(staleIssue).toBeDefined()
    staleButton!.props.onClick!()
    expect(onCommit).not.toHaveBeenCalled()
    staleRenderer.unmount()
  })

  it('blocks groups over 32 items or with duplicate IDs without truncating, and allows exactly 32', () => {
    const manyTags: TagDefinition[] = Array.from({ length: 33 }, (_, index) => ({
      id: `BIG.${index + 1}`,
      name: `测点 ${index + 1}`,
      dataType: 'float32',
      access: 'ro',
      unit: 'A',
      deviceId: 'sim-1',
      group: '大组',
      format: '0.0',
    }))
    const onCommit = vi.fn()
    const manyProps: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: telemetryCardDefaultRows(),
      onChange: vi.fn(),
      disabled: false,
      tags: manyTags,
      tagBindings: {},
      onBind: vi.fn(),
      onCommit,
    }
    const manyRenderer = createHookRenderer()
    let tree = manyRenderer.render(() => TelemetryCardRowsEditor(manyProps))
    const manyOption = groupOptionByText(tree, '大组 · 数据源 sim-1 · 33 项')
    findGroupSelect(tree)!.props.onChange!({ target: { value: manyOption.props.value! } })
    tree = manyRenderer.render(() => TelemetryCardRowsEditor(manyProps))
    const manyButton = findFillButton(tree)
    expect(manyButton!.props.disabled).toBe(true)
    expect(textOf(manyButton!.props.children)).toContain('填入 33 行')
    expect(textOf(manyButton!.props.children)).not.toContain('填入 32 行')
    expect(manyButton!.props.title).toContain('33')
    const limitIssue = findElement<{ children?: ReactNode }>(tree, (el) =>
      el.type === 'p' && textOf(el.props.children).includes('超过 32 行上限'))
    expect(limitIssue).toBeDefined()
    manyButton!.props.onClick!()
    expect(onCommit).not.toHaveBeenCalled()
    manyRenderer.unmount()

    const maxTags = manyTags.slice(0, 32)
    const maxCommit = vi.fn()
    const maxRenderer = createHookRenderer()
    const maxProps = { ...manyProps, tags: maxTags, onCommit: maxCommit }
    tree = maxRenderer.render(() => TelemetryCardRowsEditor(maxProps))
    const maxOption = groupOptionByText(tree, '大组 · 数据源 sim-1 · 32 项')
    findGroupSelect(tree)!.props.onChange!({ target: { value: maxOption.props.value! } })
    tree = maxRenderer.render(() => TelemetryCardRowsEditor(maxProps))
    const maxButton = findFillButton(tree)
    expect(maxButton!.props.disabled).toBe(false)
    expect(textOf(maxButton!.props.children)).toContain('填入 32 行')
    maxButton!.props.onClick!()
    expect(maxCommit).toHaveBeenCalledTimes(1)
    expect((maxCommit.mock.calls[0][0] as unknown[]).length).toBe(32)
    maxRenderer.unmount()

    const duplicateTags: TagDefinition[] = [
      { id: 'DUP.1', name: '重复一', dataType: 'float32', access: 'ro', unit: 'A', deviceId: 'sim-1', group: '重复组' },
      { id: 'DUP.1', name: '重复二', dataType: 'float32', access: 'rw', unit: 'A', deviceId: 'sim-1', group: '重复组' },
    ]
    const duplicateCommit = vi.fn()
    const duplicateRenderer = createHookRenderer()
    const duplicateProps: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: telemetryCardDefaultRows(),
      onChange: vi.fn(),
      disabled: false,
      tags: duplicateTags,
      tagBindings: {},
      onBind: vi.fn(),
      onCommit: duplicateCommit,
    }
    tree = duplicateRenderer.render(() => TelemetryCardRowsEditor(duplicateProps))
    const duplicateOption = groupOptionByText(tree, '重复组 · 数据源 sim-1 · 2 项')
    findGroupSelect(tree)!.props.onChange!({ target: { value: duplicateOption.props.value! } })
    tree = duplicateRenderer.render(() => TelemetryCardRowsEditor(duplicateProps))
    const duplicateButton = findFillButton(tree)
    expect(duplicateButton!.props.disabled).toBe(true)
    const duplicateIssue = findElement<{ children?: ReactNode }>(tree, (el) =>
      el.type === 'p' && textOf(el.props.children).includes('重复变量编号'))
    expect(duplicateIssue).toBeDefined()
    duplicateButton!.props.onClick!()
    expect(duplicateCommit).not.toHaveBeenCalled()
    duplicateRenderer.unmount()
  })

  it('hides group fill when there are no grouped readable numeric tags or no onCommit', () => {
    const ungroupedTags: TagDefinition[] = [
      { id: 'X.1', name: '无分组', dataType: 'float32', access: 'ro', deviceId: 'sim' },
      { id: 'X.2', name: '布尔', dataType: 'bool', access: 'ro', deviceId: 'sim', group: 'G' },
      { id: 'X.3', name: '只写', dataType: 'float32', access: 'wo', deviceId: 'sim', group: 'G' },
      { id: 'X.4', name: '空白分组', dataType: 'float32', access: 'ro', deviceId: 'sim', group: '   ' },
    ]
    const noGroupsRenderer = createHookRenderer()
    let tree = noGroupsRenderer.render(() => TelemetryCardRowsEditor({
      value: telemetryCardDefaultRows(),
      onChange: vi.fn(),
      disabled: false,
      tags: ungroupedTags,
      tagBindings: {},
      onBind: vi.fn(),
      onCommit: vi.fn(),
    }))
    expect(findGroupSelect(tree)).toBeUndefined()
    expect(findFillButton(tree)).toBeUndefined()
    expect(findAddRowButton(tree)).toBeDefined()
    noGroupsRenderer.unmount()

    const noCommitRenderer = createHookRenderer()
    tree = noCommitRenderer.render(() => TelemetryCardRowsEditor({
      value: telemetryCardDefaultRows(),
      onChange: vi.fn(),
      disabled: false,
      tags: groupedSampleTags,
      tagBindings: {},
      onBind: vi.fn(),
    }))
    expect(findGroupSelect(tree)).toBeUndefined()
    expect(findFillButton(tree)).toBeUndefined()
    noCommitRenderer.unmount()
  })

  it('addRow reuses the lowest free row number and never overwrites existing bindings', () => {
    const onChange = vi.fn()
    const onBind = vi.fn()
    const onCommit = vi.fn()
    const rows = Array.from({ length: 31 }, (_, index) => ({
      key: `row${index + 2}`,
      label: `参数 ${index + 2}`,
      unit: '',
      decimals: 1,
      format: 'decimal',
      valueTone: 'auto',
    }))
    const baseProps: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: rows,
      onChange,
      disabled: false,
      tags: [],
      tagBindings: { row2: 'KEEP.2', extra: 'KEEP.EXTRA' },
      onBind,
      onCommit,
    }
    const renderer1 = createHookRenderer()
    let tree = renderer1.render(() => TelemetryCardRowsEditor(baseProps))
    const addButton = findAddRowButton(tree)
    expect(addButton).toBeDefined()
    expect(addButton!.props.disabled).toBe(false)
    addButton!.props.onClick!()
    expect(onChange).toHaveBeenCalledExactlyOnceWith([
      ...rows,
      { key: 'row1', label: '参数 1（示例）', unit: '', decimals: 1, format: 'decimal', valueTone: 'auto' },
    ])
    expect(onBind).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
    renderer1.unmount()

    // row1 已有绑定：跳过 row1 和已占用的 row2，改用 row3，避免覆盖其他绑定。
    const onChange2 = vi.fn()
    const renderer2 = createHookRenderer()
    tree = renderer2.render(() => TelemetryCardRowsEditor({
      ...baseProps,
      value: [{ key: 'row2', label: '参数 2', unit: '', decimals: 1, format: 'decimal', valueTone: 'auto' }],
      tagBindings: { row1: 'KEEP.1' },
      onChange: onChange2,
    }))
    const addButton2 = findAddRowButton(tree)
    expect(addButton2!.props.disabled).toBe(false)
    addButton2!.props.onClick!()
    expect(onChange2).toHaveBeenCalledExactlyOnceWith([
      { key: 'row2', label: '参数 2', unit: '', decimals: 1, format: 'decimal', valueTone: 'auto' },
      { key: 'row3', label: '参数 3（示例）', unit: '', decimals: 1, format: 'decimal', valueTone: 'auto' },
    ])
    renderer2.unmount()

    // row1 绑定占用且 row2..row32 已满时禁用新增，不覆盖任何绑定。
    const onChange3 = vi.fn()
    const renderer3 = createHookRenderer()
    tree = renderer3.render(() => TelemetryCardRowsEditor({
      ...baseProps,
      tagBindings: { row1: 'KEEP.1', row2: 'KEEP.2' },
      onChange: onChange3,
    }))
    const addButton3 = findAddRowButton(tree)
    expect(addButton3!.props.disabled).toBe(true)
    addButton3!.props.onClick!()
    expect(onChange3).not.toHaveBeenCalled()
    renderer3.unmount()
  })
})

describe('structured editor precision, neutral examples and narrow layout', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  it('telemetry-card shows 小数位 only for decimal format, labels it, and preserves decimals across format switches', () => {
    const onChange = vi.fn()
    const props: ComponentProps<typeof TelemetryCardRowsEditor> = {
      value: [{ key: 'row1', label: '参数 1（示例）', unit: '', decimals: 3, format: 'decimal', valueTone: 'auto' }],
      onChange,
      disabled: false,
      tags: [],
      tagBindings: {},
      onBind: vi.fn(),
    }
    const draw = () => renderer.render(() => TelemetryCardRowsEditor(props))
    let tree = draw()
    const decimals = findElement<{ value?: string; title?: string }>(tree, (el) =>
      el.type === 'input' && el.props['aria-label'] === 'row1 小数位')
    expect(decimals).toBeDefined()
    expect(decimals!.props.value).toBe('3')
    expect(decimals!.props.title).toContain('0–6')
    const decimalsLabel = findElement<{ children?: ReactNode }>(tree, (el) =>
      el.type === 'span' && textOf(el.props.children) === '小数位')
    expect(decimalsLabel).toBeDefined()

    const formatSelect = () => findElement<{ value?: string; onChange?: (e: { target: { value: string } }) => void }>(tree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'row1 格式')!
    formatSelect().props.onChange!({ target: { value: 'integer' } })
    expect(onChange).toHaveBeenLastCalledWith([{
      key: 'row1', label: '参数 1（示例）', unit: '', decimals: 3, format: 'integer', valueTone: 'auto',
    }])
    props.value = onChange.mock.calls.at(-1)![0]
    tree = draw()
    expect(findElement(tree, (el) => el.type === 'input' && el.props['aria-label'] === 'row1 小数位')).toBeUndefined()
    expect(findElement(tree, (el) => el.type === 'span' && textOf(el.props.children) === '小数位')).toBeUndefined()

    formatSelect().props.onChange!({ target: { value: 'decimal' } })
    expect(onChange).toHaveBeenLastCalledWith([{
      key: 'row1', label: '参数 1（示例）', unit: '', decimals: 3, format: 'decimal', valueTone: 'auto',
    }])
    props.value = onChange.mock.calls.at(-1)![0]
    tree = draw()
    expect(findElement<{ value?: string }>(tree, (el) =>
      el.type === 'input' && el.props['aria-label'] === 'row1 小数位')!.props.value).toBe('3')
  })

  it('telemetry-table columns show 小数位 only for decimal format and preserve decimals across format switches', () => {
    const onChange = vi.fn()
    const props: ComponentProps<typeof TelemetryTableAxisEditor> = {
      axis: 'columns',
      value: [{ title: '列 1（示例）', unit: '', decimals: 4, align: 'right', format: 'decimal' }],
      onChange,
      disabled: false,
    }
    const draw = () => renderer.render(() => TelemetryTableAxisEditor(props))
    let tree = draw()
    const decimals = findElement<{ value?: string; title?: string }>(tree, (el) =>
      el.type === 'input' && el.props['aria-label'] === 'C1 小数位')
    expect(decimals).toBeDefined()
    expect(decimals!.props.value).toBe('4')
    expect(decimals!.props.title).toContain('0–6')
    expect(findElement(tree, (el) => el.type === 'span' && textOf(el.props.children) === '小数位')).toBeDefined()

    const formatSelect = () => findElement<{ value?: string; onChange?: (e: { target: { value: string } }) => void }>(tree, (el) =>
      el.type === 'select' && el.props['aria-label'] === 'C1 格式')!
    formatSelect().props.onChange!({ target: { value: 'hex' } })
    expect(onChange).toHaveBeenLastCalledWith([{
      title: '列 1（示例）', unit: '', decimals: 4, align: 'right', format: 'hex',
    }])
    props.value = onChange.mock.calls.at(-1)![0]
    tree = draw()
    expect(findElement(tree, (el) => el.type === 'input' && el.props['aria-label'] === 'C1 小数位')).toBeUndefined()

    formatSelect().props.onChange!({ target: { value: 'decimal' } })
    expect(onChange).toHaveBeenLastCalledWith([{
      title: '列 1（示例）', unit: '', decimals: 4, align: 'right', format: 'decimal',
    }])
    props.value = onChange.mock.calls.at(-1)![0]
    tree = draw()
    expect(findElement<{ value?: string }>(tree, (el) =>
      el.type === 'input' && el.props['aria-label'] === 'C1 小数位')!.props.value).toBe('4')
  })

  it('new rows in every structured editor use neutral sample wording with （示例）', () => {
    const ledChange = vi.fn()
    const ledRenderer = createHookRenderer()
    let ledTree = ledRenderer.render(() => LedMatrixItemsEditor({
      value: [], onChange: ledChange, disabled: false, tags: [], tagBindings: {}, onBind: vi.fn(),
    }))
    findElement<{ onClick?: () => void }>(ledTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('添加指示灯'))!.props.onClick!()
    expect(ledChange).toHaveBeenCalledExactlyOnceWith([
      { key: 'led1', label: '指示灯 1（示例）', onTone: 'good', offTone: 'off', invert: false },
    ])
    ledRenderer.unmount()

    const mappingChange = vi.fn()
    const mappingRenderer = createHookRenderer()
    const mappingTree = mappingRenderer.render(() => MultiStateMappingsEditor({
      value: [], onChange: mappingChange, disabled: false,
    }))
    findElement<{ onClick?: () => void }>(mappingTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('添加状态映射'))!.props.onClick!()
    expect(mappingChange).toHaveBeenCalledExactlyOnceWith([
      { match: '0', text: '状态 1（示例）', tone: 'neutral' },
    ])
    mappingRenderer.unmount()

    const tableRowsChange = vi.fn()
    const rowsRenderer = createHookRenderer()
    let rowsTree = rowsRenderer.render(() => TelemetryTableAxisEditor({
      axis: 'rows', value: [], onChange: tableRowsChange, disabled: false,
    }))
    findElement<{ onClick?: () => void }>(rowsTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('添加行'))!.props.onClick!()
    expect(tableRowsChange).toHaveBeenLastCalledWith([{ label: '行 1（示例）' }])
    rowsRenderer.unmount()

    const tableColsChange = vi.fn()
    const colsRenderer = createHookRenderer()
    rowsTree = colsRenderer.render(() => TelemetryTableAxisEditor({
      axis: 'columns', value: [], onChange: tableColsChange, disabled: false,
    }))
    findElement<{ onClick?: () => void }>(rowsTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('添加列'))!.props.onClick!()
    expect(tableColsChange).toHaveBeenLastCalledWith([
      { title: '列 1（示例）', unit: '', decimals: 2, align: 'right', format: 'decimal' },
    ])
    colsRenderer.unmount()
  })

  it('phase12.css makes structured editor cards fill the inspector width and keeps 位号 on one line', () => {
    const css = readFileSync(new URL('../app/phase12.css', import.meta.url), 'utf8')
    expect(css).toMatch(/\.hmi-struct-editor\s*\{[^}]*width:\s*100%/)
    expect(css).toMatch(/\.hmi-struct-item\s*\{[^}]*width:\s*100%/)
    expect(css).toMatch(/\.hmi-struct-tone-row\s*>\s*\.hmi-muted\s*\{[^}]*white-space:\s*nowrap/)
  })
})
