import { readFileSync } from 'node:fs'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import telemetryCard from '../widgets/telemetry-card/manifest.json'
import * as batchCloneModule from './batchClone'
import { BatchCloneModal } from './BatchCloneModal'
import { Inspector } from './Inspector'
import { PropsForm } from './PropsForm'
import { ShortcutHelpModal } from './ShortcutHelpModal'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}
const cardManifest = telemetryCard as unknown as WidgetManifest

const sampleScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'wind',
  title: '批量风机',
  revision: 3,
  canvas: { width: 1920, height: 1080, gridSize: 16, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    {
      id: 'n-668cd0773792bd837d9247877ad22a35',
      widgetId: 'telemetry-card',
      x: 24,
      y: 36,
      width: 224,
      height: 282,
      props: {
        title: '1# 风机',
        rows: [
          { key: 'row1', label: 'A相电流' },
          { key: 'row2', label: 'B相电流' },
        ],
      },
      tagBindings: { row1: 'WT01.Ia', row2: 'WT01.Ib' },
    },
  ],
  edges: [],
}

const tags20: TagDefinition[] = Array.from({ length: 20 }, (_, i) => {
  const num = String(i + 1).padStart(2, '0')
  return [
    { id: `WT${num}.Ia`, name: `${i + 1}# Ia`, deviceId: 'sim', access: 'ro' as const, dataType: 'float32' as const },
    { id: `WT${num}.Ib`, name: `${i + 1}# Ib`, deviceId: 'sim', access: 'ro' as const, dataType: 'float32' as const },
  ]
}).flat()

const tagsMap20 = new Map(tags20.map((t) => [t.id, t]))

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props?: { children?: unknown } }).props?.children)
  }
  return ''
}

function hasClassToken(props: { className?: unknown }, token: string): boolean {
  return typeof props.className === 'string' && props.className.split(/\s+/).includes(token)
}

let renderer: ReturnType<typeof createHookRenderer> | undefined

afterEach(() => {
  renderer?.unmount()
  renderer = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('BatchCloneModal dynamic array minimap, concise errors & shared popup confirmation', () => {
  it('updates live minimap tiles, collapses rules/details by default, and summarizes missing unit errors in one line', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
    renderer = createHookRenderer()

    const renderModal = () => renderer!.render(() =>
      BatchCloneModal({
        open: true,
        screen: sampleScreen,
        canvasSize: sampleScreen.canvas,
        selectedNodeIds: [sampleScreen.nodes[0].id],
        tagsMap: tagsMap20,
        onClose: noop,
        onApply: noop,
      }),
    )

    // Default count = 3 -> rules & per-copy table collapsed, minimap shows 原件 + 3 copies
    const initial = renderModal()
    expect(findElement(initial, (el) => el.type === 'table')).toBeUndefined()
    expect(findElement(initial, (el) => el.type === 'input' && el.props['aria-label'] === '源变量前缀')).toBeUndefined()
    const mapSvg = findElement<{ 'aria-label'?: string }>(initial, (el) => el.type === 'svg' && el.props.className === 'hmi-bclone__minimap')
    expect(mapSvg?.props['aria-label']).toContain('原件与 3 组副本')

    const fill = findElement<{ onClick: () => void }>(initial,
      el => el.type === 'button' && textOf(el.props.children).includes('按点表填入 19 台'))
    fill!.props.onClick()
    const matched = renderModal()
    expect(textOf(matched)).toContain('更新 38 个绑定')
    expect(textOf(matched)).toContain('确认批量复制（19 组）')
    expect(textOf(matched)).toContain('校验全部通过')

    // Change count to 20 -> 21# missing 2 tags: rules stay collapsed, single concise summary line shown
    const countInput = findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      initial,
      (el) => el.type === 'input' && el.props['aria-label'] === '副本数量',
    )!
    countInput.props.onChange({ target: { value: '20' } })
    const with20 = renderModal()
    expect(findElement(with20, (el) => el.type === 'input' && el.props['aria-label'] === '源变量前缀')).toBeUndefined()
    const summaryText = textOf(with20)
    expect(summaryText).toContain('第 21 台缺 2 个变量（WT21.Ia 等）')
    expect(summaryText).toContain('原件')
    expect(summaryText).toContain('需修改')
    expect(summaryText).not.toContain('点表缺失变量「WT21.Ib」')

    // Expand raw issue details on demand
    const rawToggle = findElement<{ onClick: () => void }>(
      with20,
      (el) => el.type === 'button' && textOf(el.props.children).includes('原始明细 (2)'),
    )!
    rawToggle.props.onClick()
    const withRaw = renderModal()
    expect(textOf(withRaw)).toContain('WT21.Ib')

    // Click minimap tile for #21 -> live inspector shows copy #21 summary
    const tile21 = findElement<{ onClick: () => void }>(
      withRaw,
      (el) => el.type === 'g' && typeof el.props['aria-label'] === 'string' && el.props['aria-label'].startsWith('副本 #21'),
    )!
    tile21.props.onClick()
    const inspected = renderModal()
    const inspectBar = findElement(
      inspected,
      (el) => el.type === 'div' && hasClassToken(el.props, 'hmi-bclone__map-inspect'),
    )
    expect(inspectBar).toBeDefined()
    expect(textOf(inspectBar)).toContain('#21')
    expect(textOf(inspectBar)).toContain('WT21.')

    // Expanding rules & details works on demand
    const rulesBtn = findElement<{ onClick: () => void }>(
      inspected,
      (el) => el.type === 'button' && textOf(el.props.children).includes('规则设置'),
    )!
    rulesBtn.props.onClick()
    const withRules = renderModal()
    expect(findElement(withRules, (el) => el.type === 'input' && el.props['aria-label'] === '源变量前缀')).toBeDefined()

    const detailsBtn = findElement<{ onClick: () => void }>(
      withRules,
      (el) => el.type === 'button' && textOf(el.props.children).includes('逐台明细 (20)'),
    )!
    detailsBtn.props.onClick()
    const withTable = renderModal()
    expect(findElement(withTable, (el) => el.type === 'table')).toBeDefined()
  })

  it('reports reused readings separately from off-canvas placement', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
    renderer = createHookRenderer()
    const renderModal = () => renderer!.render(() => BatchCloneModal({
      open: true, screen: sampleScreen, canvasSize: sampleScreen.canvas,
      selectedNodeIds: [sampleScreen.nodes[0].id], tagsMap: tagsMap20, onClose: noop, onApply: noop,
    }))
    findElement<{onChange: (e: {target: {checked: boolean}}) => void}>(renderModal(),
      el => el.props['aria-label'] === '每台独立绑定')!.props.onChange({target: {checked: false}})
    findElement<{onClick: () => void}>(renderModal(), el => el.type === 'button' &&
      textOf(el.props.children).includes('规则设置'))!.props.onClick()
    findElement<{onChange: (e: {target: {value: string}}) => void}>(renderModal(),
      el => el.props['aria-label'] === '源变量前缀')!.props.onChange({target: {value: ''}})
    const summary = textOf(renderModal())
    expect(summary).toContain('6 处共用读数')
    expect(summary).not.toContain('超出当前画布')
  })

  it('lists all sharedPopupTargets, blocks apply until confirmed, passes confirmSharedPopups:true, and resets on rule change or reopen', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
    renderer = createHookRenderer()

    const realPlan = batchCloneModule.planBatchClone
    const planSpy = vi.spyOn(batchCloneModule, 'planBatchClone').mockImplementation((scr, ids, map, opts, over) => {
      const base = realPlan(scr, ids, map, opts, over)
      const confirmed = (opts as { confirmSharedPopups?: boolean }).confirmSharedPopups === true
      return {
        ...base,
        canApply: base.canApply && confirmed,
        sharedPopupTargets: ['popup-vfd-inu1', 'popup-synchroscope'],
      } as typeof base
    })

    const onApply = vi.fn()
    let modalOpen = true
    const renderModal = () => renderer!.render(() =>
      BatchCloneModal({
        open: modalOpen,
        screen: sampleScreen,
        canvasSize: sampleScreen.canvas,
        selectedNodeIds: [sampleScreen.nodes[0].id],
        tagsMap: tagsMap20,
        onClose: noop,
        onApply,
      }),
    )

    const initial = renderModal()
    const allText = textOf(initial)
    expect(allText).toContain('popup-vfd-inu1')
    expect(allText).toContain('popup-synchroscope')
    expect(allText).toContain('确认共用上述弹窗')

    const checkboxIn = (tree: ReactNode) => findElement<{ checked: boolean; onChange: (e: { target: { checked: boolean } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '确认共用上述弹窗',
    )!
    const checkbox = () => checkboxIn(renderModal())
    const confirmBtn = (tree: ReactNode) => findElement<{ disabled?: boolean; onClick: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).startsWith('确认批量复制'),
    )!

    // Default unchecked & apply disabled
    expect(checkboxIn(initial).props.checked).toBe(false)
    expect(confirmBtn(initial).props.disabled).toBe(true)
    confirmBtn(initial).props.onClick()
    expect(onApply).not.toHaveBeenCalled()

    // Check confirmation -> passes confirmSharedPopups: true to planBatchClone and onApply
    checkbox().props.onChange({ target: { checked: true } })
    const confirmedTree = renderModal()
    expect(checkboxIn(confirmedTree).props.checked).toBe(true)
    expect(confirmBtn(confirmedTree).props.disabled).toBe(false)
    expect(planSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ confirmSharedPopups: true }),
      expect.anything(),
    )

    confirmBtn(confirmedTree).props.onClick()
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ confirmSharedPopups: true }))

    // Changing any copy rule immediately resets confirmation & blocks apply
    const gapInput = findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      confirmedTree,
      (el) => el.type === 'input' && el.props['aria-label'] === '水平间距',
    )!
    gapInput.props.onChange({ target: { value: '48' } })
    const afterRuleChange = renderModal()
    expect(checkboxIn(afterRuleChange).props.checked).toBe(false)
    expect(confirmBtn(afterRuleChange).props.disabled).toBe(true)
    expect(planSpy).not.toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ confirmSharedPopups: true }),
      expect.anything(),
    )

    // Re-checking then closing & reopening resets confirmation without a stale enabled render
    checkbox().props.onChange({ target: { checked: true } })
    expect(checkboxIn(renderModal()).props.checked).toBe(true)
    modalOpen = false
    renderModal()
    modalOpen = true
    const reopened = renderModal()
    expect(checkboxIn(reopened).props.checked).toBe(false)
    expect(confirmBtn(reopened).props.disabled).toBe(true)
    const appliedBeforeReopen = onApply.mock.calls.length
    confirmBtn(reopened).props.onClick()
    expect(onApply).toHaveBeenCalledTimes(appliedBeforeReopen)
  })
})

describe('Inspector technical details disclosure & token compliance', () => {
  it('hides UUID, manifest id, category badge and English prop keys by default and reveals them via 技术详情 toggle', () => {
    renderer = createHookRenderer()
    const node: ScreenNode = sampleScreen.nodes[0]
    const renderInsp = () => renderer!.render(() => {
      const element = Inspector({
        screen: sampleScreen,
        revision: 3,
        edges: [],
        node,
        edge: null,
        manifest: cardManifest,
        tags: tags20,
        tagsMap: tagsMap20,
        meta: {},
        onUpdateNode: noop,
        onUpdateEdge: noop,
        onBind: noop,
        onSwap: () => undefined,
        onMetaChange: noop,
        onNotify: noop,
      }) as ReactElement
      return (element.type as (props: unknown) => ReactNode)(element.props)
    })

    const collapsed = renderInsp()
    const collapsedText = textOf(collapsed)
    expect(collapsedText).toContain('多参量监测卡')
    expect(collapsedText).toContain('1# 风机')
    expect(collapsedText).not.toContain('n-668cd0773792bd837d9247877ad22a35')
    expect(collapsedText).not.toContain('telemetry-card')
    expect(findElement<{ showKeys?: boolean }>(collapsed, (el) => el.type === PropsForm)?.props.showKeys).toBe(false)

    // Click 技术详情 info button -> reveals technical IDs, copy buttons & English prop keys
    const techBtn = findElement<{ onClick: () => void; 'aria-expanded'?: boolean }>(
      collapsed,
      (el) => el.type === 'button' && el.props['aria-label'] === '技术详情',
    )!
    expect(techBtn.props['aria-expanded']).toBe(false)
    techBtn.props.onClick()
    const expanded = renderInsp()
    const expandedText = textOf(expanded)
    expect(expandedText).toContain('n-668cd0773792bd837d9247877ad22a35')
    expect(expandedText).toContain('telemetry-card')
    expect(findElement(expanded, (el) => el.type === 'button' && el.props['aria-label'] === '复制节点编号')).toBeDefined()
    expect(findElement<{ showKeys?: boolean }>(expanded, (el) => el.type === PropsForm)?.props.showKeys).toBe(true)
  })

  it('renders ShortcutHelpModal with edit-only shortcuts and zero hardcoded CSS colors across WP-D stylesheets', () => {
    const html = renderToStaticMarkup(<ShortcutHelpModal open onClose={noop} />)
    expect(html).toContain('快捷键速查')
    expect(html).toContain('模板批量复制')
    expect(html).toContain('适配画布')
    expect(html).toContain('不触发运行态及设备控制操作')

    for (const rel of [
      './shortcutHelp.css',
      './batchClone.css',
      './editor.css',
      '../app/workspaceManager.css',
      '../app/phase12.css',
      '../app/app.css',
    ]) {
      const css = readFileSync(new URL(rel, import.meta.url), 'utf8')
      expect(css, rel).not.toMatch(/#[0-9a-f]{3,8}\b/i)
      expect(css, rel).not.toMatch(/\brgba?\(/i)
      expect(css, rel).not.toMatch(/\bhsla?\(/i)
    }
  })
})
