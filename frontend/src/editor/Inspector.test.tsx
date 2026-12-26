import breaker from '../widgets/breaker-qf/manifest.json'
import numberBox from '../widgets/numeric-box/manifest.json'
import { readFileSync } from 'node:fs'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenJson, ScreenNode, WidgetManifest } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import {
  DEFAULT_GAUGE_ZONES, defaultZonesForRange, rescaleZonesForRange,
} from '../widgets/analog-gauge/zones'
import analogGauge from '../widgets/analog-gauge/manifest.json'
import cableTerminal from '../widgets/cable-terminal/manifest.json'
import equipmentImage from '../widgets/equipment-image/manifest.json'
import numericInput from '../widgets/numeric-input/manifest.json'
import pushButton from '../widgets/push-button/manifest.json'
import textLabel from '../widgets/text-label/manifest.json'
import transformer2w from '../widgets/transformer-2w/manifest.json'
import instrumentTransformer from '../widgets/instrument-transformer/manifest.json'
import { Inspector } from './Inspector'
import { InspectorGaugeZones } from './InspectorGaugeZones'
import { JsonField, PropsForm } from './PropsForm'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const gaugeManifest = analogGauge as unknown as WidgetManifest
const equipmentManifest = equipmentImage as unknown as WidgetManifest
const numericManifest = numericInput as unknown as WidgetManifest
const pushManifest = pushButton as unknown as WidgetManifest
const textManifest = textLabel as unknown as WidgetManifest
const transformerManifest = transformer2w as unknown as WidgetManifest
const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
}

function nodeFor(
  widgetId: string,
  props: Record<string, unknown>,
  overrides: Partial<ScreenNode> = {},
): ScreenNode {
  return {
    id: 'n-1', widgetId, x: 0, y: 0, width: 168, height: 168,
    props, tagBindings: {}, ...overrides,
  }
}

function inspectorProps(
  node: ScreenNode | null,
  manifest: WidgetManifest | null,
  overrides: Partial<ComponentProps<typeof Inspector>> = {},
): ComponentProps<typeof Inspector> {
  return {
    screen,
    revision: 1,
    edges: [],
    node,
    edge: null,
    manifest,
    tags: [],
    tagsMap: new Map(),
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

function markup(
  node: ScreenNode | null,
  manifest: WidgetManifest | null,
  overrides: Partial<ComponentProps<typeof Inspector>> = {},
): string {
  return renderToStaticMarkup(<Inspector {...inspectorProps(node, manifest, overrides)} />)
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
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

describe('Inspector form polish', () => {
  it('restores the default symbol size in one patch around the original center', () => {
    const node = nodeFor('instrument-transformer', { kind: 'hall' }, {
      x: 100, y: 100, width: 96, height: 48, rotation: 90, tagBindings: { measuring: '3D.1TA' },
    })
    const manifest = instrumentTransformer as unknown as WidgetManifest
    const update = vi.fn()
    const renderer = createHookRenderer()
    const tree = renderNodeInspector(renderer, inspectorProps(node, manifest, { onUpdateNode: update }))
    const reset = findElement<{ onClick: () => void }>(tree, el =>
      el.type === 'button' && textOf(el.props.children) === '恢复默认尺寸')
    reset!.props.onClick()
    expect(update).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledWith({ x: 128, y: 102, width: 40, height: 44 })
    expect(markup({ ...node, locked: true }, manifest)).not.toContain('恢复默认尺寸')
    expect(markup({ ...node, ...manifest.defaultSize }, manifest)).not.toContain('恢复默认尺寸')
    renderer.unmount()
  })

  it('fits the rotated default to the draft page or keeps the original size if it cannot fit', () => {
    const node = nodeFor('instrument-transformer', {}, { x: 309, y: 229, width: 10, height: 10, rotation: 90 })
    const manifest = instrumentTransformer as unknown as WidgetManifest
    const update = vi.fn()
    const warn = vi.fn()
    const renderer = createHookRenderer()
    function reset(width: number) {
      const tree = renderNodeInspector(renderer, inspectorProps(node, manifest, {
        meta: { width, height: 240 }, onUpdateNode: update, onNotify: warn,
      }))
      findElement<{ onClick: () => void }>(tree, el =>
        el.type === 'button' && textOf(el.props.children) === '恢复默认尺寸')!.props.onClick()
    }
    reset(320)
    expect(update).toHaveBeenCalledWith({ x: 278, y: 198, width: 40, height: 44 })
    reset(40)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('超出画布'), 'warn')
    expect(update).toHaveBeenCalledTimes(1)
    renderer.unmount()
  })

  it('offers both terminal modes and prevents a change from removing a wired port', () => {
    const manifest = cableTerminal as unknown as WidgetManifest
    const node = nodeFor(manifest.id, { terminalMode: 'through', label: 'L1' })
    const html = markup(node, manifest)
    for (const label of ['终端形式', '末端出线', '贯通连接', '符号方向', '向上', '向下']) expect(html).toContain(label)
    const renderer = createHookRenderer()
    const update = vi.fn()
    const notify = vi.fn()
    const props = inspectorProps(node, manifest, {
      edges: [{ id: 'wire', kind: 'cable', source: { nodeId: node.id, portId: 'bottom' }, target: { nodeId: 'load', portId: 'top' } }],
      onUpdateNode: update, onNotify: notify,
    })
    const tree = renderNodeInspector(renderer, props)
    const form = findElement<ComponentProps<typeof PropsForm>>(tree, el => el.type === PropsForm)!
    form.props.onChange('terminalMode', 'end')
    expect(update).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('下端仍有连线'), 'warn')
    form.props.onChange('terminalDirection', 'up')
    expect(update).toHaveBeenCalledWith({ props: { ...node.props, terminalDirection: 'up' } })
    renderer.unmount()
  })

  it('left-aligns numeric inputs by default while keeping tabular monospace', () => {
    const appCss = readFileSync(new URL('../app/app.css', import.meta.url), 'utf8')
    const rule = appCss.match(/\.hmi-input--num\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toContain('text-align: left')
    expect(rule).not.toContain('text-align: right')
    expect(rule).toContain('font-family: var(--hmi-font-mono)')
    expect(rule).toContain('font-variant-numeric: tabular-nums')
  })

  it('hides the generic style section and decoration-only keys while keeping semantic variants', () => {
    const numeric = markup(nodeFor('numeric-input', {}), numericManifest)
    expect(numeric).not.toContain('通用样式')
    expect(numeric).not.toContain('aria-label="通用样式说明"')
    for (const title of ['语义色调', '填充风格', '密度', '圆角']) {
      expect(numeric, title).not.toContain(`>${title}<`)
    }
    expect(numeric).toContain('设定名称')

    const push = markup(nodeFor('push-button', {}), pushManifest)
    expect(push).toContain('id="prop-variant"')
    expect(push).toContain('<option value="primary"')
    expect(push).not.toContain('通用样式')

    const text = markup(nodeFor('text-label', { text: '备注' }), textManifest)
    expect(text).toContain('id="prop-variant"')
    expect(text).toContain('<option value="plain"')
    expect(text).not.toContain('通用样式')

    const transformer = markup(nodeFor('transformer-2w', {}), transformerManifest)
    expect(transformer).toContain('id="prop-variant"')
    expect(transformer).toContain('<option value="transformer"')
    expect(transformer).not.toContain('通用样式')
  })

  it('shows the focused group banner only for the matching member and explains the action', () => {
    const node = nodeFor('equipment-image', { label: '1#主变' }, { id: 'eq-1' })
    const withBanner = markup(node, equipmentManifest, {
      focusedGroupInfo: { nodeId: 'eq-1', groupId: 'g-1' },
    })
    expect(withBanner).toContain('hmi-inspector__group-focus-banner')
    expect(withBanner).toContain('正在单独编辑组合内成员（g-1）—— 修改不会拆散原有组合')
    expect(withBanner).toContain('返回整组')
    expect(withBanner).toContain('取消组合')
    expect(withBanner.indexOf('hmi-inspector__group-focus-banner'))
      .toBeLessThan(withBanner.indexOf('几何与层'))

    const other = markup(node, equipmentManifest, {
      focusedGroupInfo: { nodeId: 'eq-2', groupId: 'g-1' },
    })
    expect(other).not.toContain('hmi-inspector__group-focus-banner')
  })

  it('renders structured gauge zones instead of a raw JSON textarea', () => {
    const node = nodeFor('analog-gauge', {
      label: '转速',
      min: 0,
      max: 30,
      zones: [
        { from: 0, to: 20, color: 'good' },
        { from: 20, to: 26, color: 'warn' },
        { from: 26, to: 30, color: 'alarm' },
      ],
    })
    const view = markup(node, gaugeManifest)
    expect(view).toContain('彩色分区')
    expect(view).not.toContain('彩色分区（JSON 数组）')
    expect(view).toContain('hmi-gauge-zones')
    expect(view).toContain('aria-label="量程分区"')
    expect(view).toContain('good(正常)')
    expect(view).toContain('warn(预警)')
    expect(view).toContain('alarm(告警)')
    expect(view).toContain('aria-label="分区 1 起始值"')
    expect(view).toContain('aria-label="分区 1 结束值"')
    expect(view).toContain('data-tone="good"')
    expect(view).toContain('data-tone="warn"')
    expect(view).toContain('data-tone="alarm"')
    expect(view).toContain('按量程重置色段')
    expect(view).toContain('原始 JSON')
    expect(view).not.toContain('hmi-input--code')
  })

  it('shows default zones rescaled to the current range when stored zones are untouched', () => {
    const view = markup(nodeFor('analog-gauge', { min: 0, max: 100 }), gaugeManifest)
    expect(view).toContain('value="66.67"')
    expect(view).toContain('value="86.67"')
    expect(view).toContain('value="100"')
  })

  it('keeps the JSON editor for other array and object properties', () => {
    const view = markup(nodeFor('equipment-image', { label: '1#主变', overlays: [] }), equipmentManifest)
    expect(view).toContain('叠加层（JSON 数组）')
    expect(view).toContain('hmi-input--code')
    expect(view).not.toContain('hmi-gauge-zones')
  })

  it('supports custom zones with extra entries and extension fields', () => {
    const view = markup(nodeFor('analog-gauge', {
      min: 0,
      max: 12,
      zones: [
        { from: 0, to: 5, color: 'good', note: 'A' },
        { from: 5, to: 8, color: 'warn' },
        { from: 8, to: 10, color: 'alarm' },
        { from: 10, to: 12, color: 'warn' },
      ],
    }), gaugeManifest)
    expect(view).toContain('当前为自定义分区（4 段）')
    expect(view).toContain('aria-label="分区 4 起始值"')
    expect(view).toContain('原始 JSON')
  })

  it('falls back to raw JSON when stored zones are malformed', () => {
    const view = markup(nodeFor('analog-gauge', {
      zones: [{ from: 0, to: 5, color: 'mystery' }],
    }), gaugeManifest)
    expect(view).toContain('当前彩色分区数据格式无效')
    expect(view).toContain('hmi-input--code')
    expect(view).toContain('按量程重置色段')
  })
})

describe('Inspector interactions', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  it('rescales default zones in the same update when the gauge max changes', () => {
    const onUpdateNode = vi.fn()
    const node = nodeFor('analog-gauge', { min: 0, max: 15 }, { id: 'gauge-1' })
    const tree = renderNodeInspector(renderer, inspectorProps(node, gaugeManifest, { onUpdateNode }))
    const form = findElement<ComponentProps<typeof PropsForm>>(tree, (el) => el.type === PropsForm)
    expect(form).toBeDefined()
    form!.props.onChange('max', 100)
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    expect(onUpdateNode).toHaveBeenCalledWith({
      props: {
        min: 0,
        max: 100,
        zones: [
          { from: 0, to: 66.67, color: 'good' },
          { from: 66.67, to: 86.67, color: 'warn' },
          { from: 86.67, to: 100, color: 'alarm' },
        ],
      },
    })
  })

  it('recalculates untouched factory default zones from the whole new range', () => {
    const onUpdateNode = vi.fn()
    const node = nodeFor('analog-gauge', {
      min: 0,
      max: 100,
      zones: DEFAULT_GAUGE_ZONES,
    }, { id: 'gauge-legacy' })
    const tree = renderNodeInspector(renderer, inspectorProps(node, gaugeManifest, { onUpdateNode }))
    const form = findElement<ComponentProps<typeof PropsForm>>(tree, (el) => el.type === PropsForm)
    expect(form).toBeDefined()
    form!.props.onChange('max', 200)
    expect(onUpdateNode).toHaveBeenCalledExactlyOnceWith({
      props: {
        min: 0,
        max: 200,
        zones: [
          { from: 0, to: 133.33, color: 'good' },
          { from: 133.33, to: 173.33, color: 'warn' },
          { from: 173.33, to: 200, color: 'alarm' },
        ],
      },
    })
    expect(rescaleZonesForRange(DEFAULT_GAUGE_ZONES, 0, 100, 0, 200))
      .toEqual(defaultZonesForRange(0, 200))
  })

  it('preserves custom zone thresholds and extension fields when the gauge range changes', () => {
    const onUpdateNode = vi.fn()
    const customZones = [
      { from: 0, to: 5, color: 'good' as const, note: '保留', threshold: 4 },
      { from: 5, to: 10, color: 'alarm' as const, note: '告警阈值', threshold: 9 },
    ]
    const node = nodeFor('analog-gauge', {
      min: 0,
      max: 15,
      zones: customZones,
    }, { id: 'gauge-2' })
    const tree = renderNodeInspector(renderer, inspectorProps(node, gaugeManifest, { onUpdateNode }))
    const form = findElement<ComponentProps<typeof PropsForm>>(tree, (el) => el.type === PropsForm)
    form!.props.onChange('min', 10)
    expect(onUpdateNode).toHaveBeenCalledTimes(1)
    expect(onUpdateNode).toHaveBeenCalledWith({
      props: {
        min: 10,
        max: 15,
        zones: customZones,
      },
    })
    expect(rescaleZonesForRange(customZones, 0, 15, 10, 15)).toEqual(customZones)
  })

  it('does not overwrite zones when the new gauge range is invalid', () => {
    const onUpdateNode = vi.fn()
    const zones = [
      { from: 0, to: 10, color: 'good' },
      { from: 10, to: 13, color: 'warn' },
      { from: 13, to: 15, color: 'alarm' },
    ]
    const node = nodeFor('analog-gauge', { min: 0, max: 15, zones }, { id: 'gauge-3' })
    const tree = renderNodeInspector(renderer, inspectorProps(node, gaugeManifest, { onUpdateNode }))
    const form = findElement<ComponentProps<typeof PropsForm>>(tree, (el) => el.type === PropsForm)
    form!.props.onChange('max', -5)
    expect(onUpdateNode).toHaveBeenCalledWith({ props: { min: 0, max: -5, zones } })
  })

  it('disables geometry inputs for a locked node and leaves them editable when unlocked', () => {
    const lockedNode = nodeFor('transformer-2w', { label: 'T01' }, {
      id: 'locked-1', locked: true, x: 12, y: 34, width: 96, height: 144, rotation: 15,
    })
    const lockedView = markup(lockedNode, transformerManifest)
    for (const label of ['X', 'Y', 'W', 'H', '旋转°']) {
      expect(lockedView, label).toMatch(new RegExp(`>${label}</span><input[^>]*disabled=""`))
    }
    const unlockedView = markup({ ...lockedNode, locked: false }, transformerManifest)
    for (const label of ['X', 'Y', 'W', 'H', '旋转°']) {
      expect(unlockedView, label).toMatch(new RegExp(`>${label}</span><input(?![^>]*disabled="")[^>]*>`))
    }
  })

  it('returns to the group or ungroups from the focus banner', () => {
    const onReturnToGroup = vi.fn()
    const onUngroup = vi.fn()
    const node = nodeFor('equipment-image', { label: '1#主变' }, { id: 'eq-1' })
    const tree = renderNodeInspector(renderer, inspectorProps(node, equipmentManifest, {
      focusedGroupInfo: { nodeId: 'eq-1', groupId: 'g-7' },
      onReturnToGroup,
      onUngroup,
    }))
    const banner = findElement<{ groupId?: string }>(tree, (el) =>
      typeof el.type === 'function' && (el.props as { groupId?: string }).groupId === 'g-7')
    expect(banner).toBeDefined()
    const bannerTree = (banner!.type as (props: unknown) => ReactNode)(banner!.props)
    const returnButton = findElement<{ onClick?: () => void }>(bannerTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('返回整组'))
    const ungroupButton = findElement<{ onClick?: () => void }>(bannerTree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('取消组合'))
    expect(returnButton).toBeDefined()
    expect(ungroupButton).toBeDefined()
    returnButton!.props.onClick!()
    ungroupButton!.props.onClick!()
    expect(onReturnToGroup).toHaveBeenCalledExactlyOnceWith('g-7')
    expect(onUngroup).toHaveBeenCalledTimes(1)
  })
})

describe('InspectorGaugeZones', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  function draw(value: unknown, min: number, max: number, onChange = noop): ReactNode {
    return renderer.render(() => InspectorGaugeZones({ value, min, max, onChange }) as ReactNode)
  }

  it('resets zones to defaults for the current range', () => {
    const onChange = vi.fn()
    const tree = draw([{ from: 0, to: 5, color: 'good' }], 0, 30, onChange)
    const reset = findElement<{ onClick?: () => void }>(tree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('按量程重置色段'))
    expect(reset).toBeDefined()
    reset!.props.onClick!()
    expect(onChange).toHaveBeenCalledExactlyOnceWith(defaultZonesForRange(0, 30))
  })

  it('edits each zone bound and color while preserving extension fields', () => {
    const onChange = vi.fn()
    const zones = [
      { from: 0, to: 5, color: 'good', note: 'A' },
      { from: 5, to: 8, color: 'warn' },
      { from: 8, to: 10, color: 'alarm' },
    ]
    const tree = draw(zones, 0, 10, onChange)
    const endField = findElement<{ ariaLabel?: string; onCommit?: (value: number) => void }>(tree, (el) =>
      el.props.ariaLabel === '分区 1 结束值')
    expect(endField).toBeDefined()
    endField!.props.onCommit!(4)
    expect(onChange).toHaveBeenLastCalledWith([
      { from: 0, to: 4, color: 'good', note: 'A' },
      { from: 5, to: 8, color: 'warn' },
      { from: 8, to: 10, color: 'alarm' },
    ])

    const colorSelect = findElement<{ onChange?: (event: { target: { value: string } }) => void }>(tree, (el) =>
      el.type === 'select' && el.props['aria-label'] === '分区 2 色调')
    expect(colorSelect).toBeDefined()
    colorSelect!.props.onChange!({ target: { value: 'alarm' } })
    expect(onChange).toHaveBeenLastCalledWith([
      { from: 0, to: 5, color: 'good', note: 'A' },
      { from: 5, to: 8, color: 'alarm' },
      { from: 8, to: 10, color: 'alarm' },
    ])
  })

  it('preserves custom zone extension fields across invalid intermediate bound edits', () => {
    const onChange = vi.fn()
    const zones = [
      { from: 0, to: 5, color: 'good', note: 'A', threshold: 4, nested: { id: 1 } },
      { from: 5, to: 10, color: 'alarm', note: 'B', threshold: 9 },
    ]
    let tree = draw(zones, 0, 10, onChange)
    const fromField = findElement<{ onCommit?: (value: number) => void }>(tree, (el) =>
      el.props.ariaLabel === '分区 1 起始值')
    expect(fromField).toBeDefined()
    fromField!.props.onCommit!(6)
    expect(onChange).toHaveBeenLastCalledWith([
      { from: 6, to: 5, color: 'good', note: 'A', threshold: 4, nested: { id: 1 } },
      { from: 5, to: 10, color: 'alarm', note: 'B', threshold: 9 },
    ])

    const invalid = onChange.mock.calls.at(-1)![0]
    tree = draw(invalid, 0, 10, onChange)
    expect(findElement(tree, (el) => el.type === JsonField)).toBeUndefined()
    expect(findElement(tree, (el) => el.props.ariaLabel === '分区 2 结束值')).toBeDefined()
    expect(findElement(tree, (el) => el.props['data-invalid'] === true)).toBeDefined()
  })

  it('toggles between structured zones and raw JSON editing', () => {
    const zones = [
      { from: 0, to: 5, color: 'good' },
      { from: 5, to: 10, color: 'alarm' },
    ]
    let tree = draw(zones, 0, 10)
    expect(findElement(tree, (el) => el.type === JsonField)).toBeUndefined()
    const toRaw = findElement<{ onClick?: () => void }>(tree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('原始 JSON'))
    expect(toRaw).toBeDefined()
    toRaw!.props.onClick!()
    tree = draw(zones, 0, 10)
    expect(findElement(tree, (el) => el.type === JsonField)).toBeDefined()
    const back = findElement<{ onClick?: () => void }>(tree, (el) =>
      el.type === 'button' && textOf(el.props.children).includes('返回分区编辑'))
    expect(back).toBeDefined()
    back!.props.onClick!()
    tree = draw(zones, 0, 10)
    expect(findElement(tree, (el) => el.type === JsonField)).toBeUndefined()
  })
})

describe('configuration from a blank project', () => {
  it('uses names and only offers the correct target kind', () => {
    const screenEntries = [
      {id:'main',title:'低压柜',file:'main.json'},
      {id:'other',title:'风机详情',file:'other.json',kind:'popup' as const},
    ]
    const inspect = (action: string) => markup(nodeFor('push-button', {action}), pushManifest, {screenEntries})
    const popup = inspect('open-popup')
    expect(popup).toContain('<option value="other">风机详情</option>')
    expect(popup).not.toContain('prop-targetScreen')
    expect(popup).not.toContain('prop-writeValue')
    expect(inspect('navigate')).toContain('<option value="main">低压柜</option>')
    expect(inspect('write')).not.toContain('prop-targetPopup')
  })
  it('clears a main screen on popup mode change but retains legacy popup bindings', () => {
    for (const [targetScreen, popup] of [['alarm',false],[' alarm ',true]] as const) {
      const renderer = createHookRenderer()
      const update = vi.fn()
      const props = inspectorProps(nodeFor('push-button', { action:'navigate', targetScreen }), pushManifest, {
        screenEntries: [{id:'alarm',title:'主画面',file:'a.json'}, {id:' alarm ',title:'详情',file:'b.json',kind:'popup'}],
        onUpdateNode: update,
      })
      const tree = renderNodeInspector(renderer, props)
      const form = findElement<ComponentProps<typeof PropsForm>>(tree, el => el.type === PropsForm)
      form!.props.onChange('action','open-popup')
      const next = update.mock.calls[0][0].props
      expect(next.targetScreen).toBeUndefined()
      expect(next.targetPopup).toBe(popup ? ' alarm ' : undefined)
      renderer.unmount()
    }
  })

  it('labels devices with the same name by type and ID', () => {
    const html = markup(nodeFor('breaker-qf',{}), breaker as unknown as WidgetManifest, {
      equipment:{screens:[],uses:[],open:noop,items:[
        {kind:'breaker-qf',id:'e-1',name:'进线',bindings:{status:'s1'}},
        {kind:'earth-switch',id:'e-2',name:'进线',bindings:{status:'s2'}},
      ]},
      tags:['s1','s2'].map(id=>({id,name:id,access:'ro',dataType:'bool',deviceId:'sim'})),
    })
    expect(html).toContain('进线 · 断路器 (QF) · e-1')
    expect(html).toContain('进线 · 接地开关 (QE) · e-2')
  })

  it('hides decimals when the number is formatted as an integer or hexadecimal', () => {
    for (const format of ['decimal','integer','hex']) {
      const html = markup(nodeFor('numeric-box',{format, decimals: 3}), numberBox as WidgetManifest)
      expect(html.includes('prop-decimals')).toBe(format === 'decimal')
    }
  })
  it('keeps legacy rules visible, and limits local conditions to read-only booleans', () => {
    const node = nodeFor('breaker-qf', { simulationFeedback: 'bound' }, { tagBindings: {interlock: 'legacy'} })
    const html = markup(node, breaker as unknown as WidgetManifest, { simulator:true, tags:[
      { id:'permit', name:'准备', dataType:'bool', access:'ro', deviceId:'sim' },
      { id:'command', name:'操作', dataType:'bool', access:'rw', deviceId:'sim' },
    ] })
    expect(html).toContain('全局联锁（原配置）')
    expect(html).toContain('自动模拟分合闸')
    expect(html).not.toContain('prop-simulationFeedback')
    expect(html).toContain('操作方式')
    expect(html).not.toContain('仅限本控件')
    const conditional = markup({ ...node, operationMode: 'conditional' }, breaker as unknown as WidgetManifest, {
      tags: [{id:'permit', name:'准备', dataType:'bool', access:'ro', deviceId:'sim'},
        {id:'command', name:'操作', dataType:'bool', access:'rw', deviceId:'sim'}],
    })
    const local = conditional.split('仅限本控件')[1]
    expect(local).toContain('准备 · permit')
    expect(local).not.toContain('操作 · command')
    expect(markup(node, breaker as unknown as WidgetManifest, {simulator:false})).not.toContain('自动模拟分合闸')
  })
})
