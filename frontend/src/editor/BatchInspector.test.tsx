import { readFileSync } from 'node:fs'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import { CanvasContextMenu } from '../canvas/CanvasContextMenu'
import type { CanvasContextMenuProps, CanvasContextMenuTarget } from '../canvas/CanvasContextMenu'
import type { CommandWriteRequest, CommandWriteResponse, ScreenJson, ScreenNode, TagDataType } from '../contracts'
import { RunQuickActionBar, describeQuickWriteError, describeQuickWriteResponse } from '../app/RunQuickActionBar'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { BatchInspector, EMPTY_BATCH_DRAFT, parseBatchDraft } from './BatchInspector'
import { EditorToolbar } from './EditorToolbar'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const contextMenuCss = readFileSync(new URL('../canvas/contextMenu.css', import.meta.url), 'utf8')
const quickActionBarCss = readFileSync(new URL('../app/quickActionBar.css', import.meta.url), 'utf8')

function multiState(over: Partial<CanvasEditorState> = {}): CanvasEditorState {
  return {
    selectedNodeId: null,
    selectedEdgeId: null,
    selectionCount: 3,
    selectedNodeCount: 2,
    selectedNodeIds: ['n1', 'n2'],
    selectionUnitCount: 2,
    canResizeSelection: true,
    dirty: false,
    canUndo: false,
    canRedo: false,
    ...over,
  }
}

function sampleNode(over: Partial<ScreenNode> = {}): ScreenNode {
  return {
    id: 'n1',
    widgetId: 'breaker-qf',
    x: 100,
    y: 120,
    width: 56,
    height: 72,
    props: { label: '1QF' },
    tagBindings: { status: '3AH.1QF.status', cmdClose: '3AH.1QF.cmdClose', cmdOpen: '3AH.1QF.cmdOpen' },
    ...over,
  }
}

function sampleScreen(nodes: ScreenNode[]): ScreenJson {
  return {
    schemaVersion: '1.0',
    id: 'main',
    title: '主接线图',
    revision: 1,
    canvas: { width: 1200, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes,
    edges: [],
  }
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
}

describe('parseBatchDraft', () => {
  it('omits blank fields and returns empty when nothing was entered', () => {
    expect(parseBatchDraft(EMPTY_BATCH_DRAFT)).toEqual({ ok: true, empty: true, patch: {} })
    expect(parseBatchDraft({ dx: '  ', dy: '', width: ' ', height: '' })).toEqual({ ok: true, empty: true, patch: {} })
    expect(parseBatchDraft({ dx: '-20', dy: '', width: '160', height: '' })).toEqual({
      ok: true, empty: false, patch: { dx: -20, width: 160 },
    })
    expect(parseBatchDraft({ dx: '0', dy: '12.5', width: '', height: '48.5' })).toEqual({
      ok: true, empty: false, patch: { dx: 0, dy: 12.5, height: 48.5 },
    })
  })

  it('rejects non-numeric, infinite and non-positive size inputs atomically', () => {
    const zeroWidth = parseBatchDraft({ dx: '10', dy: '', width: '0', height: '' })
    expect(zeroWidth.ok).toBe(false)
    if (!zeroWidth.ok) expect(zeroWidth.errors.width).toContain('大于 0')

    const negHeight = parseBatchDraft({ dx: '', dy: '', width: '80', height: '-5' })
    expect(negHeight.ok).toBe(false)
    if (!negHeight.ok) expect(negHeight.errors.height).toContain('大于 0')

    for (const bad of ['abc', 'NaN', 'Infinity', '1e309', '12px', '--4']) {
      const invalid = parseBatchDraft({ dx: bad, dy: '5', width: '', height: '' })
      expect(invalid.ok).toBe(false)
    }
  })

  it('ignores width and height when resizing is disallowed', () => {
    expect(parseBatchDraft({ dx: '15', dy: '-5', width: '0', height: 'bad' }, { allowResize: false })).toEqual({
      ok: true, empty: false, patch: { dx: 15, dy: -5 },
    })
    expect(parseBatchDraft({ dx: '', dy: '', width: '100', height: '50' }, { allowResize: false })).toEqual({
      ok: true, empty: true, patch: {},
    })
  })
})

describe('BatchInspector interaction', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  type InputProps = {
    id?: string
    value?: string
    disabled?: boolean
    'aria-invalid'?: boolean
    onChange?: (event: { target: { value: string } }) => void
    onKeyDown?: (event: {
      key: string
      keyCode?: number
      nativeEvent?: { isComposing?: boolean }
      currentTarget?: { blur?: () => void }
      preventDefault: () => void
      stopPropagation: () => void
    }) => void
  }

  type ButtonProps = {
    type?: string
    disabled?: boolean
    children?: ReactNode
    onClick?: () => void
  }

  type FormProps = {
    onSubmit?: (event: { preventDefault: () => void }) => void
  }

  type DivProps = {
    className?: string
    role?: string
    onKeyDown?: (event: {
      key: string
      defaultPrevented?: boolean
      keyCode?: number
      nativeEvent?: { isComposing?: boolean }
      preventDefault: () => void
      stopPropagation: () => void
    }) => void
  }

  const inputById = (tree: ReactNode, id: string) =>
    findElement<InputProps>(tree, (el) => el.type === 'input' && el.props.id === id)

  const formOf = (tree: ReactNode) =>
    findElement<FormProps>(tree, (el) => el.type === 'form')

  const alertOf = (tree: ReactNode) =>
    findElement<DivProps>(tree, (el) => el.type === 'div' && el.props.role === 'alert')

  const panelOf = (tree: ReactNode) =>
    findElement<DivProps>(tree, (el) => el.type === 'div' && String(el.props.className).includes('hmi-multiselect'))

  const buttonByText = (tree: ReactNode, text: string) =>
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && textOf(el.props.children).includes(text))

  it('submits partial batch geometry patches and resets inputs afterwards', () => {
    const onBatchEdit = vi.fn()
    const onCommand = vi.fn()
    const state = multiState()
    const draw = (nextState = state, picking = false) => renderer.render(() =>
      BatchInspector({ state: nextState, picking, onBatchEdit, onCommand }) as ReactNode,
    )

    let tree = draw()
    expect(buttonByText(tree, '应用修改')!.props.disabled).toBe(true)

    inputById(tree, 'batch-dx')!.props.onChange!({ target: { value: '24' } })
    inputById(tree, 'batch-height')!.props.onChange!({ target: { value: '64' } })
    tree = draw()
    expect(buttonByText(tree, '应用修改')!.props.disabled).toBe(false)

    formOf(tree)!.props.onSubmit!({ preventDefault: vi.fn() })
    expect(onBatchEdit).toHaveBeenCalledExactlyOnceWith({ dx: 24, height: 64 })

    tree = draw()
    expect(inputById(tree, 'batch-dx')!.props.value).toBe('')
    expect(inputById(tree, 'batch-height')!.props.value).toBe('')
  })

  it('blocks invalid values without partial writes and handles Enter, IME and Escape cleanly', () => {
    const onBatchEdit = vi.fn()
    const onCommand = vi.fn()
    const state = multiState()
    const draw = (nextState = state, picking = false) => renderer.render(() =>
      BatchInspector({ state: nextState, picking, onBatchEdit, onCommand }) as ReactNode,
    )

    let tree = draw()
    inputById(tree, 'batch-dx')!.props.onChange!({ target: { value: '15' } })
    inputById(tree, 'batch-width')!.props.onChange!({ target: { value: '-10' } })
    tree = draw()

    // IME 组词回车不提交。
    const imePrevent = vi.fn()
    inputById(tree, 'batch-width')!.props.onKeyDown!({
      key: 'Enter', keyCode: 229, nativeEvent: { isComposing: true },
      preventDefault: imePrevent, stopPropagation: vi.fn(),
    })
    expect(imePrevent).toHaveBeenCalledTimes(1)
    expect(onBatchEdit).not.toHaveBeenCalled()

    // 正常回车校验失败：显示错误且不写入部分修改。
    inputById(tree, 'batch-width')!.props.onKeyDown!({
      key: 'Enter', preventDefault: vi.fn(), stopPropagation: vi.fn(),
    })
    tree = draw()
    expect(onBatchEdit).not.toHaveBeenCalled()
    expect(alertOf(tree)).toBeDefined()
    expect(inputById(tree, 'batch-width')!.props['aria-invalid']).toBe(true)

    // 在输入框按 Esc 仅清空草稿与错误，不清空画布选区。
    const escPrevent = vi.fn()
    const escStop = vi.fn()
    inputById(tree, 'batch-width')!.props.onKeyDown!({
      key: 'Escape', preventDefault: escPrevent, stopPropagation: escStop,
    })
    tree = draw()
    expect(escPrevent).toHaveBeenCalledTimes(1)
    expect(escStop).toHaveBeenCalledTimes(1)
    expect(onCommand).not.toHaveBeenCalled()
    expect(alertOf(tree)).toBeUndefined()
    expect(inputById(tree, 'batch-dx')!.props.value).toBe('')

    // 在面板上按 Esc 取消选择。
    panelOf(tree)!.props.onKeyDown!({
      key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(),
    })
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('clear')
  })

  it('disables resizing when selection includes non-resizable widgets and disables editing when locked or picking', () => {
    const noResize = renderToStaticMarkup(
      <BatchInspector
        state={multiState({ canResizeSelection: false, selectionUnitCount: 1 })}
        onCommand={() => {}}
      />,
    )
    expect(noResize).toContain('已选 2 个控件，1 条连线')
    expect(noResize).toContain('1 单元')
    expect(noResize).toContain('水平（右为正）')
    expect(noResize).toContain('垂直（下为正）')
    expect(noResize).toContain('宽度')
    expect(noResize).toContain('高度')
    expect(noResize).toContain('aria-label="横向偏移 ΔX（px）"')
    expect(noResize).toContain('aria-label="纵向偏移 ΔY（px）"')
    expect(noResize).toContain('placeholder="留空不改"')
    expect(noResize).toContain('固定尺寸')
    expect(noResize).not.toContain('class="hmi-inspector"')
    expect(noResize).toMatch(/id="batch-width"[^>]*disabled=""/)
    expect(noResize).toMatch(/id="batch-height"[^>]*disabled=""/)
    expect(noResize).not.toMatch(/id="batch-dx"[^>]*disabled=""/)

    const locked = renderToStaticMarkup(
      <BatchInspector state={multiState({ selectionLocked: true })} onCommand={() => {}} />,
    )
    expect(locked).toContain('选区中有锁定的控件')
    expect(locked).toMatch(/id="batch-dx"[^>]*disabled=""/)

    const picking = renderToStaticMarkup(
      <BatchInspector state={multiState()} picking onCommand={() => {}} />,
    )
    expect(picking).toMatch(/id="batch-dx"[^>]*disabled=""/)
    expect(picking).toMatch(/disabled="">取消选择（Esc）/)
  })

  it('renders group card with member list, ungroup action and direct member inspection for a single group', () => {
    const onCommand = vi.fn()
    const onUngroup = vi.fn()
    const onInspectMember = vi.fn()
    const nodes: ScreenNode[] = [
      sampleNode({ id: 'n-qf', widgetId: 'breaker-qf', groupId: 'g-bay1', props: { label: '1QF' } }),
      sampleNode({
        id: 'n-qs', widgetId: 'disconnector-qs', groupId: 'g-bay1', locked: false,
        props: { label: '1QS' }, tagBindings: { status: '3AH.1QS.status' },
      }),
    ]
    const state = multiState({
      selectionCount: 2, selectedNodeCount: 2, selectedNodeIds: ['n-qf', 'n-qs'],
      selectionUnitCount: 1, canGroup: false, canUngroup: true,
    })

    const markup = renderToStaticMarkup(
      <BatchInspector
        state={state}
        selectedNodes={nodes}
        onCommand={onCommand}
        onUngroup={onUngroup}
        onInspectMember={onInspectMember}
      />,
    )
    expect(markup).toContain('已组合单元')
    expect(markup).toContain('组合内的控件可作为一个整体拖动、对齐和复制；无需拆散')
    expect(markup).toContain('取消组合')
    expect(markup).toContain('组成员清单')
    expect(markup).toContain('1QF')
    expect(markup).toContain('断路器 (QF)')
    expect(markup).toContain('已绑 3 槽位')
    expect(markup).toContain('1QS')
    expect(markup).toContain('隔离开关 (QS)')
    expect(markup).toContain('已绑 1 槽位')
    expect(markup).toContain('编辑成员 →')

    const tree = renderer.render(() =>
      BatchInspector({ state, selectedNodes: nodes, onCommand, onUngroup, onInspectMember }) as ReactNode,
    )
    buttonByText(tree, '取消组合')!.props.onClick!()
    expect(onUngroup).toHaveBeenCalledTimes(1)

    const inspectBtn = buttonByText(tree, '编辑成员 →')!
    inspectBtn.props.onClick!()
    expect(onInspectMember).toHaveBeenCalledExactlyOnceWith('n-qf')
  })

  it('keeps member inspection available when a grouped member is locked and disables ungroup', () => {
    const onInspectMember = vi.fn()
    const onUngroup = vi.fn()
    const nodes: ScreenNode[] = [
      sampleNode({ id: 'n-locked', widgetId: 'text-label', groupId: 'g-1', locked: true, props: { text: '主母线' }, tagBindings: {} }),
      sampleNode({ id: 'n-open', widgetId: 'numeric-box', groupId: 'g-1', props: { label: '电压' }, tagBindings: { value: 'Bus.U' } }),
    ]
    const state = multiState({
      selectionCount: 2, selectedNodeCount: 2, selectedNodeIds: ['n-locked', 'n-open'],
      selectionUnitCount: 1, selectionLocked: true, canGroup: false, canUngroup: false,
    })
    const markup = renderToStaticMarkup(
      <BatchInspector
        state={state}
        selectedNodes={nodes}
        onCommand={() => {}}
        onUngroup={onUngroup}
        onInspectMember={onInspectMember}
      />,
    )
    expect(markup).toContain('已组合单元')
    expect(markup).toContain('已锁定')
    expect(markup).toContain('未绑定')

    const tree = renderer.render(() =>
      BatchInspector({ state, selectedNodes: nodes, onCommand: () => {}, onUngroup, onInspectMember }) as ReactNode,
    )
    expect(buttonByText(tree, '取消组合')!.props.disabled).toBe(true)
    const inspectBtn = buttonByText(tree, '编辑成员 →')!
    expect(inspectBtn.props.disabled).toBe(false)
    inspectBtn.props.onClick!()
    expect(onInspectMember).toHaveBeenCalledExactlyOnceWith('n-locked')
  })

  it('offers quick group button for ungrouped multi-selection and triggers onGroup or command fallback', () => {
    const onGroup = vi.fn()
    const onCommand = vi.fn()
    const nodes: ScreenNode[] = [
      sampleNode({ id: 'n1', props: { label: 'A' } }),
      sampleNode({ id: 'n2', props: { label: 'B' } }),
    ]
    const state = multiState({
      selectionCount: 2, selectedNodeCount: 2, selectedNodeIds: ['n1', 'n2'],
      selectionUnitCount: 2, canGroup: true, canUngroup: false,
    })
    let tree = renderer.render(() =>
      BatchInspector({ state, selectedNodes: nodes, onCommand, onGroup }) as ReactNode,
    )
    const groupBtn = buttonByText(tree, '组合为整体')!
    expect(groupBtn.props.disabled).toBe(false)
    groupBtn.props.onClick!()
    expect(onGroup).toHaveBeenCalledTimes(1)

    // 未显式传 onGroup 时回退派发 onCommand('group')。
    tree = renderer.render(() =>
      BatchInspector({ state, selectedNodes: nodes, onCommand }) as ReactNode,
    )
    buttonByText(tree, '组合为整体')!.props.onClick!()
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('group')
  })

  it('P1-4 新建未保存组合与未保存取消组合后成员清单实时同步', () => {
    const baseNodes = [
      sampleNode({ id: 'n1', props: { label: '1QF' } }),
      sampleNode({ id: 'n2', widgetId: 'disconnector-qs', props: { label: '1QS' }, tagBindings: { status: '3AH.1QS.status' } }),
    ]
    const groupedDraft = sampleScreen([
      { ...baseNodes[0], groupId: 'g-new' },
      { ...baseNodes[1], groupId: 'g-new' },
    ])
    const ungroupedDraft = sampleScreen(baseNodes)
    const groupedState = multiState({
      selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2,
      selectionUnitCount: 1, canGroup: false, canUngroup: true,
    })
    const ungroupedState = multiState({
      selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2,
      selectionUnitCount: 2, canGroup: true, canUngroup: false,
    })

    const grouped = renderToStaticMarkup(
      <BatchInspector state={groupedState} screen={groupedDraft} onCommand={() => {}} />,
    )
    expect(grouped).toContain('已组合单元')
    expect(grouped).toContain('组成员清单')
    expect(grouped).toContain('1QF')
    expect(grouped).toContain('1QS')
    expect(grouped).toContain('已绑 3 槽位')

    const ungrouped = renderToStaticMarkup(
      <BatchInspector state={ungroupedState} screen={ungroupedDraft} onCommand={() => {}} />,
    )
    expect(ungrouped).not.toContain('已组合单元')
    expect(ungrouped).not.toContain('组成员清单')
    expect(ungrouped).toContain('组合为整体')
  })
})

describe('EditorToolbar group visibility', () => {
  const noop = () => {}

  function renderToolbar(state: CanvasEditorState, picking = false) {
    return renderToStaticMarkup(
      <EditorToolbar
        state={state}
        revision={3}
        zoomLabel="100%"
        gridVisible
        snapEnabled
        saving={false}
        picking={picking}
        onSave={noop}
        onUndo={noop}
        onRedo={noop}
        onToggleGrid={noop}
        onToggleSnap={noop}
        onZoomIn={noop}
        onZoomOut={noop}
        onZoomToFit={noop}
        onInsertText={noop}
        onCommand={noop}
      />,
    )
  }

  it('shows enabled group button for multi-selection, switches to ungroup for groups, and avoids native titles', () => {
    const multi = renderToolbar(multiState({ selectionCount: 2, selectedNodeCount: 2, canGroup: true, canUngroup: false }))
    expect(multi).toContain('aria-label="组合"')
    expect(multi).not.toMatch(/disabled="" aria-label="组合"/)
    expect(multi).not.toMatch(/<button[^>]* title=/)

    const grouped = renderToolbar(multiState({
      selectionCount: 2, selectedNodeCount: 2, selectionUnitCount: 1, canGroup: false, canUngroup: true,
    }))
    expect(grouped).toContain('aria-label="取消组合"')
    expect(grouped).toContain('已选组合（2 项）')
    expect(grouped).not.toMatch(/<button[^>]* title=/)

    const locked = renderToolbar(multiState({
      selectionCount: 2, selectedNodeCount: 2, selectionLocked: true, canGroup: false, canUngroup: false,
    }))
    expect(locked).toMatch(/disabled="" aria-label="组合"/)
  })
})

describe('CanvasContextMenu', () => {
  function baseProps(target: CanvasContextMenuTarget, over: Partial<CanvasContextMenuProps> = {}): CanvasContextMenuProps {
    return {
      target,
      selectedNodes: [],
      canPaste: false,
      canGroup: false,
      canUngroup: false,
      showGrid: true,
      snapEnabled: false,
      onClose: vi.fn(),
      onCopy: vi.fn(),
      onCut: vi.fn(),
      onPasteAt: vi.fn(),
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      onSelectAll: vi.fn(),
      onAlign: vi.fn(),
      onDistribute: vi.fn(),
      onGroup: vi.fn(),
      onUngroup: vi.fn(),
      onReorder: vi.fn(),
      onToggleLock: vi.fn(),
      onInspectMember: vi.fn(),
      onInsertText: vi.fn(),
      onFitView: vi.fn(),
      onToggleGrid: vi.fn(),
      onToggleSnap: vi.fn(),
      ...over,
    }
  }

  it('renders scene-specific menu entries for blank, edge, single node, group and multi-selection', () => {
    const blank = renderToStaticMarkup(
      <CanvasContextMenu {...baseProps({ kind: 'blank', clientX: 200, clientY: 160, canvasPoint: { x: 80, y: 60 } })} />,
    )
    expect(blank).toContain('在此处粘贴')
    expect(blank).toMatch(/disabled="">[^<]*<svg[^>]*>[\s\S]*在此处粘贴/)
    expect(blank).toContain('插入文字标注')
    expect(blank).toContain('全选')
    expect(blank).toContain('适应画布')
    expect(blank).toContain('显示网格')
    expect(blank).toContain('网格吸附')

    const edge = renderToStaticMarkup(
      <CanvasContextMenu {...baseProps({ kind: 'edge', clientX: 100, clientY: 100, edgeId: 'e1' })} />,
    )
    expect(edge).toContain('复制')
    expect(edge).toContain('删除连线')
    expect(edge).toContain('双击连线')

    const single = renderToStaticMarkup(
      <CanvasContextMenu
        {...baseProps(
          { kind: 'node', clientX: 100, clientY: 100, nodeId: 'n1', groupId: null },
          { selectedNodes: [sampleNode({ id: 'n1' })] },
        )}
      />,
    )
    expect(single).toContain('编辑属性与绑定')
    expect(single).toContain('图层顺序')
    expect(single).toContain('锁定控件')

    const groupNodes = [
      sampleNode({ id: 'g1', groupId: 'grp', props: { label: '1QF' } }),
      sampleNode({ id: 'g2', groupId: 'grp', widgetId: 'disconnector-qs', props: { label: '1QS' } }),
    ]
    const group = renderToStaticMarkup(
      <CanvasContextMenu
        {...baseProps(
          { kind: 'selection', clientX: 120, clientY: 140, nodeIds: ['g1', 'g2'], groupId: 'grp' },
          { selectedNodes: groupNodes, canUngroup: true },
        )}
      />,
    )
    expect(group).toContain('取消组合')
    expect(group).toContain('单独编辑成员')
    expect(group).toContain('1QF')
    expect(group).toContain('1QS')

    const multi = renderToStaticMarkup(
      <CanvasContextMenu
        {...baseProps(
          { kind: 'selection', clientX: 120, clientY: 140, nodeIds: ['n1', 'n2'], groupId: null },
          { selectedNodes: [sampleNode({ id: 'n1' }), sampleNode({ id: 'n2' })], canGroup: true },
        )}
      />,
    )
    expect(multi).toContain('组合控件')
    expect(multi).toContain('左对齐')
    expect(multi).toContain('水平等距')
    // 2 个单元时等距分布保持禁用。
    expect(multi).toMatch(/disabled="">[^<]*<svg[^>]*>[\s\S]*水平等距/)
  })

  it('dispatches aligned LayoutCommand values and closes on action', () => {
    const renderer = createHookRenderer()
    const onAlign = vi.fn()
    const onReorder = vi.fn()
    const onInspectMember = vi.fn()
    const onClose = vi.fn()
    const props = baseProps(
      { kind: 'selection', clientX: 120, clientY: 140, nodeIds: ['n1', 'n2', 'n3'], groupId: null },
      {
        selectedNodes: [sampleNode({ id: 'n1' }), sampleNode({ id: 'n2' }), sampleNode({ id: 'n3' })],
        canGroup: true,
        onAlign,
        onReorder,
        onInspectMember,
        onClose,
      },
    )
    const tree = renderer.render(() => CanvasContextMenu(props) as ReactNode)
    const findBtn = (label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    expect(findBtn('水平等距')!.props.disabled).toBe(false)
    findBtn('左对齐')!.props.onClick!()
    expect(onAlign).toHaveBeenCalledExactlyOnceWith('alignLeft')
    expect(onClose).toHaveBeenCalledTimes(1)

    findBtn('置顶')!.props.onClick!()
    expect(onReorder).toHaveBeenCalledExactlyOnceWith('bringToFront')
    renderer.unmount()
  })

  it('keeps contextMenu.css free of hardcoded color literals', () => {
    expect(contextMenuCss).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(contextMenuCss).not.toMatch(/\brgba?\(/i)
    expect(contextMenuCss).not.toMatch(/\bhsla?\(/i)
    expect(contextMenuCss).toContain('var(--hmi-surface-alpha)')
  })
})

describe('RunQuickActionBar', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(async () => {
    renderer = createHookRenderer()
    authStore.reset()
    vi.spyOn(apiClient, 'getMe').mockResolvedValue({
      authenticated: true,
      user: { id: 1, username: 'op', role: 'operator' },
    })
    await authStore.refresh()
    realtimeStore.setConnectionStatus('connected')
    realtimeStore.applyFrame({
      type: 'tag_snapshot',
      tsMs: 1_700_000_000_000,
      payload: {
        values: {
          '3AH.1QF.status': { id: '3AH.1QF.status', value: false, quality: 'good', tsMs: 1_700_000_000_000 },
          '3AH.1QF.interlock': { id: '3AH.1QF.interlock', value: false, quality: 'good', tsMs: 1_700_000_000_000 },
          'P.set': { id: 'P.set', value: 12.5, quality: 'good', tsMs: 1_700_000_000_000 },
          'Mode.pos': { id: 'Mode.pos', value: 0, quality: 'good', tsMs: 1_700_000_000_000 },
          'Enable.state': { id: 'Enable.state', value: false, quality: 'good', tsMs: 1_700_000_000_000 },
        },
      },
    })
  })
  afterEach(() => {
    renderer.unmount()
    realtimeStore.setConnectionStatus('disconnected')
    authStore.reset()
    vi.restoreAllMocks()
  })

  it('never writes on first click: transitions into inline confirmation and locks against double-click', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    let resolveWrite!: (res: CommandWriteResponse) => void
    const writeCommand = vi.fn(() => new Promise<CommandWriteResponse>((resolve) => { resolveWrite = resolve }))
    const onNotify = vi.fn()
    const onOpenFullPanel = vi.fn()
    const onClose = vi.fn()

    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        onClose,
        onOpenFullPanel,
        onNotify,
        writeCommand,
      }) as ReactNode,
    )

    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    let tree = draw()
    expect(findBtn(tree, '完整控制面板…')).toBeDefined()

    // 第一步点击「合闸」：只切到二次确认条，绝不下发写请求。
    findBtn(tree, '合闸')!.props.onClick!()
    expect(writeCommand).not.toHaveBeenCalled()
    tree = draw()
    expect(textOf(tree)).toContain('确认合闸 1QF？')

    // 连续点击两次「确认执行」：同步防连击，只发 1 次写报文。
    const confirmBtn = findBtn(tree, '确认执行')!
    confirmBtn.props.onClick!()
    confirmBtn.props.onClick!()
    expect(writeCommand).toHaveBeenCalledTimes(1)
    expect(writeCommand).toHaveBeenCalledWith(expect.objectContaining({
      tagId: '3AH.1QF.cmdClose',
      value: true,
      confirmed: true,
      screenId: 'main',
      nodeId: 'qf1',
      interlockTag: '3AH.1QF.interlock',
    }))

    resolveWrite({ ok: true, result: 'ok', requestId: 'req-1' })
    await Promise.resolve()
    await Promise.resolve()
    tree = draw()
    expect(textOf(tree)).toContain('已下发')
    expect(onNotify).toHaveBeenCalledWith('success', expect.stringContaining('合闸'))
  })

  it('Phase 11 快捷栏确认提交带出 clientCommandId 与版本凭据，并复用同一编号拦截双重点击', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn((_request: CommandWriteRequest) => new Promise<CommandWriteResponse>(() => {}))
    const onNotify = vi.fn()
    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: 'tags-quick-11',
        expectedScreenRevision: 5,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify,
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    findBtn(draw(), '合闸')!.props.onClick!()
    const confirmBtn = findBtn(draw(), '确认执行')!
    confirmBtn.props.onClick!()
    confirmBtn.props.onClick!()
    expect(writeCommand).toHaveBeenCalledTimes(1)
    expect(writeCommand).toHaveBeenCalledWith(expect.objectContaining({
      tagId: '3AH.1QF.cmdClose',
      value: true,
      confirmed: true,
      screenId: 'main',
      nodeId: 'qf1',
      interlockTag: '3AH.1QF.interlock',
      expectedTagsEtag: 'tags-quick-11',
      expectedScreenRevision: 5,
      clientCommandId: expect.any(String),
    }))
    const request = writeCommand.mock.calls[0]?.[0]
    expect(request?.clientCommandId).toEqual(expect.any(String))
  })

  it('P0-1 快捷栏进入确认后 expectedTagsEtag 变化自动撤回并提示，提交数为 0', () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn()
    const draw = (tagsEtag: string, revision: number) => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: tagsEtag,
        expectedScreenRevision: revision,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    findBtn(draw('tags-A', 5), '合闸')!.props.onClick!()
    expect(textOf(draw('tags-A', 5))).toContain('确认合闸 1QF？')

    const stale = draw('tags-B', 5)
    expect(textOf(stale)).toContain('确认合闸 1QF？')
    expect(findBtn(stale, '确认执行')!.props.disabled).toBe(true)
    findBtn(stale, '确认执行')!.props.onClick!()
    const withdrawn = draw('tags-B', 5)
    expect(writeCommand).not.toHaveBeenCalled()
    expect(textOf(withdrawn)).not.toContain('确认执行')
    expect(textOf(withdrawn)).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 快捷栏进入确认后 expectedScreenRevision 变化自动撤回并提示，提交数为 0', () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn()
    const draw = (revision: number) => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: 'tags-A',
        expectedScreenRevision: revision,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    findBtn(draw(5), '合闸')!.props.onClick!()
    expect(textOf(draw(5))).toContain('确认合闸 1QF？')
    draw(6)
    const withdrawn = draw(6)
    expect(writeCommand).not.toHaveBeenCalled()
    expect(textOf(withdrawn)).not.toContain('确认执行')
    expect(textOf(withdrawn)).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 快捷栏进入确认后 auth 变化自动撤回并提示，提交数为 0', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn()
    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: 'tags-A',
        expectedScreenRevision: 5,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    findBtn(draw(), '合闸')!.props.onClick!()
    expect(textOf(draw())).toContain('确认合闸 1QF？')

    vi.mocked(apiClient.getMe).mockResolvedValue({
      authenticated: true,
      user: { id: 2, username: 'op2', role: 'operator' },
    })
    await authStore.refresh()
    draw()
    const withdrawn = draw()
    expect(writeCommand).not.toHaveBeenCalled()
    expect(textOf(withdrawn)).not.toContain('确认执行')
    expect(textOf(withdrawn)).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P2 同账号会话过期恢复（sessionVersion 变化）后快捷栏待确认自动撤回且不下发', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn()
    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: 'tags-A',
        expectedScreenRevision: 5,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    findBtn(draw(), '合闸')!.props.onClick!()
    expect(textOf(draw())).toContain('确认合闸 1QF？')
    const versionBefore = authStore.getState().sessionVersion
    authStore.markSessionExpired()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const renewed = authStore.getState()
    expect(renewed.ready).toBe(true)
    expect(renewed.user).toMatchObject({ username: 'op', role: 'operator' })
    expect(renewed.sessionVersion).toBeGreaterThan(versionBefore)

    draw()
    const withdrawn = draw()
    expect(writeCommand).not.toHaveBeenCalled()
    expect(textOf(withdrawn)).not.toContain('确认执行')
    expect(textOf(withdrawn)).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 快捷栏强触旧确认提交也只携带冻结时的版本凭据与幂等编号', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    let resolveWrite!: (res: CommandWriteResponse) => void
    const writeCommand = vi.fn((_request: CommandWriteRequest) =>
      new Promise<CommandWriteResponse>((resolve) => { resolveWrite = resolve }))
    let tagsEtag = 'tags-A'
    let revision = 5
    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen,
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        expectedTagsEtag: tagsEtag,
        expectedScreenRevision: revision,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )
    findBtn(draw(), '合闸')!.props.onClick!()
    const confirm = findBtn(draw(), '确认执行')!.props.onClick!
    // 提交发出后版本/画面修订立即更新：本次请求仍只携带进入确认时冻结的 A / 5。
    confirm()
    tagsEtag = 'tags-B'
    revision = 6
    draw()
    expect(writeCommand).toHaveBeenCalledTimes(1)
    expect(writeCommand.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 5,
      clientCommandId: expect.any(String),
    }))
    resolveWrite({ ok: true, result: 'ok', requestId: 'req-frozen' })
    await Promise.resolve()
    await Promise.resolve()
  })

  it('P0-1 live 工程缺失版本上下文时快捷栏拦截提交并提示等待配置就绪', () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const writeCommand = vi.fn()
    const tree = renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen: sampleScreen([node]),
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        requireVersionContext: true,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    expect(textOf(tree)).toContain('等待配置就绪')
    const button = findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
      tree, (el) => el.type === 'button' && textOf(el.props.children).includes('合闸'),
    )!
    expect(button.props.disabled).toBe(true)
    button.props.onClick!()
    const after = renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen: sampleScreen([node]),
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        requireVersionContext: true,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    expect(textOf(after)).not.toContain('确认执行')
    expect(writeCommand).not.toHaveBeenCalled()
  })

  it('单点位开关（cmdClose===cmdOpen）快捷栏合闸写 true、分闸写 false', async () => {
    const node = sampleNode({
      id: 'qf-single',
      widgetId: 'breaker-qf',
      props: { label: '1QF 主开关' },
      tagBindings: {
        status: 'Ctrl.MainSwitch',
        cmdClose: 'Ctrl.MainSwitch',
        cmdOpen: 'Ctrl.MainSwitch',
      },
    })
    const renderer = createHookRenderer()
    const writeCommand = vi.fn().mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-single' })
    const draw = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qf-single', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
        screen: sampleScreen([node]),
        tagTypes: new Map<string, TagDataType>(),
        readonly: false,
        reloading: false,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )
    try {
      findBtn(draw(), '分闸')!.props.onClick!()
      findBtn(draw(), '确认执行')!.props.onClick!()
      await Promise.resolve()
      await Promise.resolve()
      expect(writeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
        tagId: 'Ctrl.MainSwitch',
        value: false,
        confirmed: true,
      }))

      findBtn(draw(), '合闸')!.props.onClick!()
      findBtn(draw(), '确认执行')!.props.onClick!()
      await Promise.resolve()
      await Promise.resolve()
      expect(writeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
        tagId: 'Ctrl.MainSwitch',
        value: true,
        confirmed: true,
      }))
    } finally {
      renderer.unmount()
    }
  })

  it('Phase 11 快捷栏对新增写入错误码给出中文反馈并清除待确认', async () => {
    const node = sampleNode({
      id: 'qf1',
      widgetId: 'breaker-qf',
      props: { label: '1QF' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const cases = [
      [
        'WRITE_POLICY_REQUIRED',
        '该测点未满足真机写入条件（需设为读写或只写，数值须设写入上下限，Modbus 须配对应写功能码），当前保持只读保护。',
      ],
      [
        'WRITE_LIMIT_EXCEEDED',
        '输入数值超出该测点允许的安全写入范围（writeLimits）。',
      ],
      [
        'DUPLICATE_COMMAND_ID',
        '该指令请求已提交过，系统已拦截重复下发，请关闭确认后重新核对实时状态再操作。',
      ],
    ] as const

    for (const [code, expected] of cases) {
      const caseRenderer = createHookRenderer()
      const writeCommand = vi.fn().mockResolvedValue({
        ok: false,
        result: code === 'DUPLICATE_COMMAND_ID' ? 'rejected_duplicate' : 'rejected_validation',
        code,
        requestId: `req-${code}`,
        message: 'backend rejected',
      } as unknown as CommandWriteResponse)
      const draw = () => caseRenderer.render(() =>
        RunQuickActionBar({
          request: { nodeId: 'qf1', faceplateId: 'switch-control', clientX: 240, clientY: 180 },
          screen: sampleScreen([node]),
          tagTypes: new Map<string, TagDataType>(),
          readonly: false,
          reloading: false,
          expectedTagsEtag: 'tags-quick-11',
          expectedScreenRevision: 5,
          onClose: vi.fn(),
          onOpenFullPanel: vi.fn(),
          onNotify: vi.fn(),
          writeCommand,
        }) as ReactNode,
      )
      const findBtn = (tree: ReactNode, label: string) =>
        findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
          tree,
          (el) => el.type === 'button' && textOf(el.props.children).includes(label),
        )
      findBtn(draw(), '合闸')!.props.onClick!()
      findBtn(draw(), '确认执行')!.props.onClick!()
      await Promise.resolve()
      await Promise.resolve()
      const tree = draw()
      expect(textOf(tree)).toContain(expected)
      expect(textOf(tree)).toContain(`req-${code}`)
      expect(textOf(tree)).not.toContain('确认执行')
      caseRenderer.unmount()

      // 同时覆盖传输异常路径 HmiApiError.detail.code。
      const response = describeQuickWriteResponse({
        ok: false,
        result: code === 'DUPLICATE_COMMAND_ID' ? 'rejected_duplicate' : 'rejected_validation',
        code,
        requestId: `req-${code}-res`,
      } as unknown as CommandWriteResponse, '合闸')
      expect(response.kind).toBe('blocked')
      expect(response.clearPending).toBe(true)
      expect(response.message).toBe(expected)

      const failure = describeQuickWriteError(new HmiApiError(
        code === 'DUPLICATE_COMMAND_ID' ? 409 : 400,
        {
          ok: false,
          result: code === 'DUPLICATE_COMMAND_ID' ? 'rejected_duplicate' : 'rejected_validation',
          code,
          requestId: `req-${code}-http`,
        },
      ))
      expect(failure.kind).toBe('blocked')
      expect(failure.clearPending).toBe(true)
      expect(failure.message).toBe(expected)
    }
  })

  it('blocks dispatch and clears pending confirmation when interlock trips or reloading starts', () => {
    const node = sampleNode({
      id: 'qe1',
      widgetId: 'earth-switch',
      props: { label: '1QE' },
      tagBindings: {
        status: '3AH.1QF.status',
        cmdClose: '3AH.1QF.cmdClose',
        cmdOpen: '3AH.1QF.cmdOpen',
        interlock: '3AH.1QF.interlock',
      },
    })
    const screen = sampleScreen([node])
    const writeCommand = vi.fn()
    const draw = (reloading = false) => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'qe1', faceplateId: 'switch-control', clientX: 200, clientY: 200 },
        screen,
        tagTypes: new Map(),
        readonly: false,
        reloading,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand,
      }) as ReactNode,
    )

    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    let tree = draw(false)
    findBtn(tree, '合闸')!.props.onClick!()
    tree = draw(false)
    expect(textOf(tree)).toContain('确认合闸 1QE？')

    // 联锁激活时自动撤回待确认条并禁用控制按钮。
    realtimeStore.applyFrame({
      type: 'tag_delta',
      tsMs: 1_700_000_001_000,
      payload: {
        changes: [{ id: '3AH.1QF.interlock', value: true, quality: 'good', tsMs: 1_700_000_001_000 }],
      },
    })
    tree = draw(false)
    tree = draw(false)
    expect(textOf(tree)).not.toContain('确认执行')
    expect(textOf(tree)).toContain('联锁生效')
    expect(findBtn(tree, '合闸')!.props.disabled).toBe(true)
    expect(writeCommand).not.toHaveBeenCalled()
  })

  it('explicitly formats state_unknown and HTTP 409 / 401 / 403 / 503 outcomes without allowing blind retry', () => {
    const unknownRes = describeQuickWriteResponse(
      { ok: false, result: 'state_unknown', requestId: 'req-504', code: 'WRITE_TIMEOUT' },
      '合闸',
    )
    expect(unknownRes.kind).toBe('state_unknown')
    expect(unknownRes.clearPending).toBe(true)
    expect(unknownRes.message).toContain('指令已发出但状态未知，请现场或待下一轮读数确认，禁止盲目重发')

    const unknownErr = describeQuickWriteError(
      new HmiApiError(504, { ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-t' }),
    )
    expect(unknownErr.kind).toBe('state_unknown')
    expect(unknownErr.clearPending).toBe(true)
    expect(unknownErr.message).toContain('禁止盲目重发')

    expect(describeQuickWriteError(new HmiApiError(409, { code: 'BLOCKED_INTERLOCK' })).message).toContain('409')
    expect(describeQuickWriteError(new HmiApiError(401, { code: 'AUTH_REQUIRED' })).message).toContain('未登录')
    expect(describeQuickWriteError(new HmiApiError(403, { code: 'FORBIDDEN' })).message).toContain('角色不足')
    expect(describeQuickWriteError(new HmiApiError(503, { code: 'DRIVER_UNAVAILABLE' })).message).toContain('只读保护')
  })

  it('offers history trend action for numeric-box and trend-sparkline even in readonly mode', () => {
    const node = sampleNode({
      id: 'spark-1',
      widgetId: 'trend-sparkline',
      props: { label: '有功功率', unit: 'MW', decimals: 1 },
      tagBindings: { value: 'P.set' },
    })
    const onOpenFullPanel = vi.fn()
    const onClose = vi.fn()
    const tree = renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'spark-1', faceplateId: null, clientX: 300, clientY: 220 },
        screen: sampleScreen([node]),
        tagTypes: new Map(),
        readonly: true,
        reloading: false,
        onClose,
        onOpenFullPanel,
        onNotify: vi.fn(),
      }) as ReactNode,
    )
    const trendBtn = findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('查看历史趋势'),
    )!
    expect(trendBtn.props.disabled).toBe(false)
    trendBtn.props.onClick!()
    expect(onOpenFullPanel).toHaveBeenCalledExactlyOnceWith('trend-chart', 'spark-1')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps quickActionBar.css free of hardcoded color literals', () => {
    expect(quickActionBarCss).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(quickActionBarCss).not.toMatch(/\brgba?\(/i)
    expect(quickActionBarCss).not.toMatch(/\bhsla?\(/i)
    expect(quickActionBarCss).toContain('var(--hmi-surface-alpha)')
  })

  it('supports push-button, toggle-switch, selector-switch and numeric-input with mandatory inline confirmation', async () => {
    const findBtn = (tree: ReactNode, label: string) =>
      findElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>(
        tree,
        (el) => el.type === 'button' && textOf(el.props.children).includes(label),
      )

    // 1) push-button：即使 props.confirm === false，快捷栏仍强制走二次确认条。
    const pushNode = sampleNode({
      id: 'btn-1',
      widgetId: 'push-button',
      props: { label: '复归', confirm: false },
      tagBindings: { cmd: 'Sys.Reset' },
    })
    const writePush = vi.fn().mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-push' })
    const drawPush = () => renderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'btn-1', faceplateId: 'command-panel', clientX: 120, clientY: 120 },
        screen: sampleScreen([pushNode]),
        tagTypes: new Map(),
        readonly: false,
        reloading: false,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand: writePush,
      }) as ReactNode,
    )
    let tree = drawPush()
    findBtn(tree, '执行「复归」')!.props.onClick!()
    expect(writePush).not.toHaveBeenCalled()
    tree = drawPush()
    expect(textOf(tree)).toContain('确认触发「复归」指令？')
    findBtn(tree, '确认执行')!.props.onClick!()
    expect(writePush).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tagId: 'Sys.Reset', value: true, confirmed: true }))

    // 2) numeric-input：校验范围与整数类型并二次确认下发。
    const numNode = sampleNode({
      id: 'num-1',
      widgetId: 'numeric-input',
      props: { label: '功率设定', unit: 'MW', min: 0, max: 20, step: 1 },
      tagBindings: { cmd: 'P.cmd', value: 'P.set' },
    })
    const writeNum = vi.fn().mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-num' })
    const numRenderer = createHookRenderer()
    const drawNum = () => numRenderer.render(() =>
      RunQuickActionBar({
        request: { nodeId: 'num-1', faceplateId: 'command-panel', clientX: 180, clientY: 180 },
        screen: sampleScreen([numNode]),
        tagTypes: new Map<string, TagDataType>([['P.cmd', 'int32']]),
        readonly: false,
        reloading: false,
        onClose: vi.fn(),
        onOpenFullPanel: vi.fn(),
        onNotify: vi.fn(),
        writeCommand: writeNum,
      }) as ReactNode,
    )
    let numTree = drawNum()
    const input = findElement<{ onChange?: (e: { target: { value: string } }) => void }>(numTree, (el) => el.type === 'input')!
    input.props.onChange!({ target: { value: '10.5' } })
    numTree = drawNum()
    expect(textOf(numTree)).toContain('仅接受整数')
    expect(findBtn(numTree, '下发')!.props.disabled).toBe(true)

    input.props.onChange!({ target: { value: '15' } })
    numTree = drawNum()
    expect(findBtn(numTree, '下发')!.props.disabled).toBe(false)
    findBtn(numTree, '下发')!.props.onClick!()
    expect(writeNum).not.toHaveBeenCalled()
    numTree = drawNum()
    expect(textOf(numTree)).toContain('确认将 功率设定 设定为 15 MW？')
    findBtn(numTree, '确认执行')!.props.onClick!()
    expect(writeNum).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tagId: 'P.cmd', value: 15, confirmed: true }))
    numRenderer.unmount()

    // 3) selector-switch & toggle-switch 渲染校验。
    const selectorMarkup = renderToStaticMarkup(
      <RunQuickActionBar
        request={{ nodeId: 'sel-1', faceplateId: 'command-panel', clientX: 100, clientY: 100 }}
        screen={sampleScreen([sampleNode({
          id: 'sel-1', widgetId: 'selector-switch', props: { label: '运行方式', options: ['远程', '就地', '检修'] },
          tagBindings: { position: 'Mode.pos', cmd: 'Mode.cmd' },
        })])}
        tagTypes={new Map()}
        readonly={false}
        reloading={false}
        onClose={() => {}}
        onOpenFullPanel={() => {}}
      />,
    )
    expect(selectorMarkup).toContain('当前档位')
    expect(selectorMarkup).toContain('远程')
    expect(selectorMarkup).toContain('就地')
    expect(selectorMarkup).toContain('检修')

    const toggleMarkup = renderToStaticMarkup(
      <RunQuickActionBar
        request={{ nodeId: 'tog-1', faceplateId: 'command-panel', clientX: 100, clientY: 100 }}
        screen={sampleScreen([sampleNode({
          id: 'tog-1', widgetId: 'toggle-switch', props: { label: '模式使能', onText: '投入', offText: '退出' },
          tagBindings: { state: 'Enable.state', cmd: 'Enable.cmd' },
        })])}
        tagTypes={new Map()}
        readonly={false}
        reloading={false}
        onClose={() => {}}
        onOpenFullPanel={() => {}}
      />,
    )
    expect(toggleMarkup).toContain('投入')
    expect(toggleMarkup).toContain('退出')
  })
})
