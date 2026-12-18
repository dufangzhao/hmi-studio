import { readFileSync } from 'node:fs'
import type { ComponentProps, DragEvent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ScreenOverlays } from '../app/banners'
import type { ScreenJson, TagDefinition } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { inspectVariableDrop } from '../canvas/variableDrop'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { BatchInspector } from './BatchInspector'
import { EditorShell } from './EditorShell'
import { Inspector } from './Inspector'
import { VariableBindingDialog, VariableDropHint } from './VariableBindingUI'
import { VARIABLE_DRAG_MIME } from './variableWidget'
import { WIDGET_DRAG_MIME, WidgetLibrary } from './WidgetLibrary'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const appCss = readFileSync(new URL('../app/app.css', import.meta.url), 'utf8')
const editorCss = readFileSync(new URL('./editor.css', import.meta.url), 'utf8')

const noop = () => {}
type ShellProps = Partial<ComponentProps<typeof EditorShell>>

const emptyScreen = (): ScreenJson => ({
  schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
})

function shellProps(screen: ScreenJson, over: ShellProps = {}): ComponentProps<typeof EditorShell> {
  return {
    screen, revision: 1, edges: [], tags: [], tagsMap: new Map(),
    editorState: { selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
    selectedNode: null, selectedEdge: null, selectedManifest: null, meta: {},
    saving: false, zoomLabel: '100%', gridVisible: true, snapEnabled: true,
    canvasHost: { current: null },
    onAddWidget: noop, onDropWidget: noop, onSave: noop, onUndo: noop, onRedo: noop,
    onToggleGrid: noop, onToggleSnap: noop, onZoomIn: noop, onZoomOut: noop, onZoomToFit: noop,
    onInsertText: noop, onCommand: noop, onUpdateNode: noop, onUpdateEdge: noop,
    onBindTag: noop, onSwapWidget: () => undefined, onMetaChange: noop, onNotify: noop,
    ...over,
  }
}

function shell(over: ShellProps = {}) {
  return renderToStaticMarkup(
    <EditorShell {...shellProps(emptyScreen(), over)}>
      <div className="test-canvas" />
    </EditorShell>,
  )
}

it('leaves project checks to the top bar and keeps editing controls available', () => {
  const markup = shell()
  expect(markup).toContain('画面编辑工具栏')
  expect(markup).toContain('保存')
  expect(markup).toContain('aria-label="撤销"')
  expect(markup).not.toMatch(/工程检查|工程诊断|\d+ (?:项)?错误/)
})

it('keeps the toolbar free of AI controls and blocks editing during element picking', () => {
  const idle = shell({ aiAvailable: true })
  expect(idle).not.toContain('选择控件')
  expect(idle).not.toContain('选择元素')
  expect(idle).not.toContain('role="tablist"')
  expect(idle).not.toMatch(/<button[^>]* title=/)
  const active = shell({ aiAvailable: true, rightPanel: 'ai', picking: true })
  expect(active).toMatch(/disabled="" aria-label="放大"/)
  expect(active).toMatch(/disabled="" aria-label="缩小"/)
  expect(active).toMatch(/disabled="">.*插入文字/)
})

it('disables deleting the device while a label is selected', () => {
  const owner = { selectedNodeId: 'device', selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false }
  expect(shell({ editorState: owner })).not.toMatch(/disabled="" aria-label="删除选中"/)
  const label = shell({ editorState: { ...owner, selectedLabelKey: 'overlay:2' } })
  expect(label).toMatch(/disabled="" aria-label="删除选中"/)
  expect(label).toContain('标签已选中')
})

it('displays the selection count and group commands without rendering a single-item form', () => {
  const state = {
    selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
    selectionCount: 3, selectedNodeCount: 2, canPaste: true,
  }
  const group = shell({ editorState: state })
  expect(group).toContain('已选 3 项')
  expect(group).toContain('已选 2 个控件，1 条连线')
  expect(group).not.toContain('class="hmi-inspector"')
  const picking = shell({ editorState: state, picking: true })
  for (const label of ['全选', '剪切', '复制', '粘贴', '创建副本', '删除选中']) {
    expect(group).toContain(`class="hmi-icon-btn" aria-label="${label}"`)
    expect(picking).toContain(`disabled="" aria-label="${label}"`)
  }
  expect(shell()).toContain('disabled="" aria-label="粘贴"')
  const locked = shell({ editorState: { ...state, selectionLocked: true } })
  expect(locked).toContain('disabled="" aria-label="剪切"')
  expect(locked).toContain('disabled="" aria-label="删除选中"')
  expect(locked).toContain('选区中有锁定的控件')
})

it('exposes the editor layout variables used by the compact shell and the AI panel', () => {
  expect(appCss).toContain('--hmi-editor-left: 248px')
  expect(appCss).toContain('--hmi-editor-right: 300px')
  expect(appCss).toContain('--hmi-editor-right: 384px')
  // AI 面板的 384px 宽度由本层接管，WP-3E 可复用同一组变量。
  expect(appCss).toContain(".hmi-app .hmi-editor[data-panel='ai']")
  expect(appCss).toContain('grid-template-columns: var(--hmi-editor-left) minmax(0, 1fr) var(--hmi-editor-right)')
})

it('keeps panel-specific widths after the shared dialog and drawer layer', () => {
  // 公共层不能把审计抽屉、趋势弹窗压回通用宽度。
  expect(appCss).toMatch(/\.hmi-alarm-drawer\s*\{\s*width:\s*380px/)
  expect(appCss).toMatch(/\.hmi-audit-drawer\s*\{\s*width:\s*480px/)
  expect(appCss).toMatch(/\.hmi-trend\s*\{\s*width:\s*min\(820px/)
})

it('places stacked alerts below the toolbar and gives conflict controls precedence', () => {
  const noop = () => {}
  const overlays = (
    <ScreenOverlays
      conflict={{ localRevision: 1, diskRevision: 2, localNodes: 0, localEdges: 0, diskNodes: 0, diskEdges: 0, message: '磁盘已更新' }}
      pendingReload={{ revision: 2, etag: 'external' }}
      reloadError={{ file: 'main.json', message: '无效文件', diagnostics: [] }}
      saving={false}
      onReload={noop} onForce={noop} onKeep={noop} onDismissError={noop}
    />
  )
  const markup = renderToStaticMarkup(
    <EditorShell
      screen={{ schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
        canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' } }}
      revision={1} edges={[]} tags={[]} tagsMap={new Map()}
      editorState={{ selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: false, canRedo: false }}
      selectedNode={null} selectedEdge={null} selectedManifest={null} meta={{}}
      saving={false} zoomLabel="100%" gridVisible={false} snapEnabled
      overlays={overlays} canvasHost={{ current: null }}
      onAddWidget={noop} onDropWidget={noop} onSave={noop} onUndo={noop} onRedo={noop}
      onToggleGrid={noop} onToggleSnap={noop} onZoomIn={noop} onZoomOut={noop} onZoomToFit={noop}
      onInsertText={noop} onCommand={noop} onUpdateNode={noop} onUpdateEdge={noop}
      onBindTag={noop} onSwapWidget={() => undefined} onMetaChange={noop} onNotify={noop}
    >
      <div className="test-canvas" />
    </EditorShell>,
  )

  expect(markup).toContain('aria-label="切换网格" aria-pressed="false"')
  expect(markup).toContain('aria-pressed="true">吸附')
  expect(markup.indexOf('hmi-btn--save')).toBeLessThan(markup.indexOf('hmi-editor__canvas'))
  expect(markup).toContain('<div class="hmi-editor__canvas"><div class="test-canvas"></div><div class="hmi-overlay-stack">')
  expect(markup).toContain('画面版本冲突，已暂停保存')
  expect(markup).toContain('强制覆盖保存')
  expect(markup).toContain('外部文件校验失败')
  expect(markup.match(/重新加载磁盘版本/g)).toHaveLength(1)
  expect(markup).not.toContain('继续编辑')
})

it('wires arrange menu state and batch geometry panel into EditorShell', () => {
  const empty = shell()
  expect(empty).toMatch(/disabled="" aria-label="排列"/)

  const single = shell({
    editorState: {
      selectedNodeId: 'n1', selectedEdgeId: null, selectionCount: 1, selectedNodeCount: 1,
      dirty: false, canUndo: false, canRedo: false,
    },
  })
  expect(single).toContain('aria-label="排列" aria-haspopup="menu"')
  expect(single).not.toMatch(/disabled="" aria-label="排列"/)

  const multi = shell({
    editorState: {
      selectedNodeId: null, selectedEdgeId: null, selectionCount: 2, selectedNodeCount: 2,
      selectionUnitCount: 2, canGroup: true, canResizeSelection: true,
      dirty: false, canUndo: false, canRedo: false,
    },
  })
  expect(multi).toContain('批量移动')
  expect(multi).toContain('批量尺寸')
  expect(multi).not.toContain('class="hmi-inspector"')

  const locked = shell({
    editorState: {
      selectedNodeId: null, selectedEdgeId: null, selectionCount: 2, selectedNodeCount: 2,
      selectionLocked: true, dirty: false, canUndo: false, canRedo: false,
    },
  })
  expect(locked).toMatch(/disabled="" aria-label="排列"/)

  const labelSelected = shell({
    editorState: {
      selectedNodeId: 'n1', selectedLabelKey: 'label', selectedEdgeId: null,
      selectionCount: 1, selectedNodeCount: 1, dirty: false, canUndo: false, canRedo: false,
    },
  })
  expect(labelSelected).toMatch(/disabled="" aria-label="排列"/)
})

function dragEditor() {
  const renderer = createHookRenderer()
  vi.stubGlobal('window', new EventTarget())
  const numericTag: TagDefinition = {
    id: 'T01.Temp', name: '油温', deviceId: 'plc-1', access: 'ro', dataType: 'float32', unit: '℃',
  }
  const woTag: TagDefinition = {
    id: 'T01.Reset', name: '复位', deviceId: 'plc-1', access: 'wo', dataType: 'bool',
  }
  const tags = [numericTag, woTag]
  const tagsMap = new Map(tags.map((tag) => [tag.id, tag]))
  const onDropWidget = vi.fn()
  const onAddVariable = vi.fn()
  const onNotify = vi.fn()
  const bind = vi.fn()
  const screen: ScreenJson = {
    schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
    canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  }
  const data = { widgetId: 'numeric-box', props: {}, tagBindings: {} as Record<string, string>, locked: false }
  const cell = { id: 'gauge', getData: () => data, isNode: () => true }
  const element = { setAttribute: vi.fn(), removeAttribute: vi.fn() }
  const graph = {
    model: { getNodes: () => [], getCell: () => cell },
    container: {
      ownerDocument: { elementsFromPoint: (x: number) => [{ closest: () => x === 320 ? element : null }] },
      contains: () => true,
    },
    findViewByElem: () => ({ container: element, cell }),
    clientToLocal: vi.fn(),
  }
  const onBeginVariableDrag = (id: string) => ({
    inspect: (point: { x: number; y: number }) => inspectVariableDrop(graph as never, tagsMap, id, point),
    bind,
  })

  function buildCanvas(picking = false) {
    const tree = renderer.render(() => EditorShell({
      screen, revision: 1, edges: [], tags, tagsMap, onBeginVariableDrag,
      editorState: { selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
      selectedNode: null, selectedEdge: null, selectedManifest: null, meta: {},
      saving: false, zoomLabel: '100%', gridVisible: true, snapEnabled: true,
      canvasHost: { current: null }, picking,
      onAddWidget: noop, onDropWidget, onAddVariable, onSave: noop, onUndo: noop, onRedo: noop,
      onToggleGrid: noop, onToggleSnap: noop, onZoomIn: noop, onZoomOut: noop, onZoomToFit: noop,
      onInsertText: noop, onCommand: noop, onUpdateNode: noop, onUpdateEdge: noop,
      onBindTag: noop, onSwapWidget: () => undefined, onMetaChange: noop, onNotify,
    }))
    const canvas = findElement<ComponentProps<'div'>>(tree, (el) =>
      el.type === 'div' && el.props.className === 'hmi-editor__canvas')!
    const library = findElement<ComponentProps<typeof WidgetLibrary>>(tree, (el) => el.type === WidgetLibrary)!
    return {
      ...canvas, start: library.props.onVariableDrag!,
      hint: findElement<ComponentProps<typeof VariableDropHint>>(tree, (el) => el.type === VariableDropHint)?.props,
      dialog: findElement<ComponentProps<typeof VariableBindingDialog>>(tree, (el) => el.type === VariableBindingDialog)?.props,
    }
  }

  const dropEvent = (entries: Record<string, string>, x = 320, y = 240) => ({
    preventDefault: vi.fn(),
    clientX: x,
    clientY: y,
    dataTransfer: {
      getData: vi.fn((type: string) => entries[type] ?? ''),
      types: Object.keys(entries),
    },
  }) as unknown as DragEvent<HTMLDivElement>
  return { renderer, buildCanvas, dropEvent, bind, onAddVariable, onDropWidget, onNotify, data, element }
}

it('routes variable library drops on empty space to onAddVariable while preserving widget drops', ({ onTestFinished }) => {
  const { renderer, buildCanvas, dropEvent, bind, onAddVariable, onDropWidget, onNotify } = dragEditor()
  onTestFinished(() => { renderer.unmount(); vi.unstubAllGlobals() })
  const canvas = buildCanvas(false)

  // 合规变量走 onAddVariable，绝不落到 onDropWidget。
  canvas.start('T01.Temp')
  canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }, 410, 220))
  expect(onAddVariable).toHaveBeenCalledExactlyOnceWith('T01.Temp', { x: 410, y: 220 })
  expect(onDropWidget).not.toHaveBeenCalled()

  // 只写变量禁止创建，提示原因且不调用回调。
  onAddVariable.mockClear()
  canvas.start('T01.Reset')
  canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Reset' }, 410))
  expect(onAddVariable).not.toHaveBeenCalled()
  expect(onDropWidget).not.toHaveBeenCalled()
  expect(onNotify).toHaveBeenCalledWith('只写变量不能创建只读显示控件', 'warn')

  // 外部纯文本不能触发 onAddVariable。
  onNotify.mockClear()
  canvas.props.onDrop!(dropEvent({ 'text/plain': 'T01.Temp' }))
  canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }))
  canvas.start('T01.Reset')
  canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }))
  canvas.start('T01.Temp')
  canvas.start(null)
  canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }))
  expect(bind).not.toHaveBeenCalled()
  expect(onAddVariable).not.toHaveBeenCalled()

  // 原有控件拖放照常走 onDropWidget。
  onDropWidget.mockClear()
  canvas.props.onDrop!(dropEvent({ [WIDGET_DRAG_MIME]: 'breaker-qf', 'text/plain': 'breaker-qf' }, 500, 300))
  expect(onDropWidget).toHaveBeenCalledExactlyOnceWith('breaker-qf', { x: 500, y: 300 })
  expect(onAddVariable).not.toHaveBeenCalled()

  // AI 拾取期间拒绝变量和控件拖放。
  onDropWidget.mockClear()
  onAddVariable.mockClear()
  canvas.start('T01.Temp')
  const pickingCanvas = buildCanvas(true)
  pickingCanvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }))
  pickingCanvas.props.onDrop!(dropEvent({ [WIDGET_DRAG_MIME]: 'breaker-qf' }))
  expect(onAddVariable).not.toHaveBeenCalled()
  expect(onDropWidget).not.toHaveBeenCalled()
  expect(bind).not.toHaveBeenCalled()
})

it('previews without reading hidden payloads, rechecks the drop and clears feedback on Escape and unmount', ({ onTestFinished }) => {
  const { renderer, buildCanvas, dropEvent, bind, onAddVariable, onNotify, data, element } = dragEditor()
  onTestFinished(() => { renderer.unmount(); vi.unstubAllGlobals() })
  const canvas = buildCanvas()
  const over = dropEvent({ [VARIABLE_DRAG_MIME]: '' })
  const drop = dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' })
  canvas.start('T01.Temp')
  canvas.props.onDragOver!(over)
  expect(over.dataTransfer.getData).not.toHaveBeenCalled()
  expect(element.setAttribute).toHaveBeenCalledWith('data-hmi-drop', 'bind')
  expect(buildCanvas().hint?.tone).toBe('bind')
  expect(bind).not.toHaveBeenCalled()
  data.locked = true
  canvas.props.onDrop!(drop)
  expect(onNotify).toHaveBeenCalledWith(expect.stringContaining('锁定'), 'warn')
  expect(buildCanvas().hint).toBeUndefined()
  expect(element.removeAttribute).toHaveBeenCalledWith('data-hmi-drop')
  data.locked = false
  canvas.start('T01.Temp')
  canvas.props.onDragOver!(over)
  window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
  canvas.props.onDrop!(drop)
  expect(buildCanvas().hint).toBeUndefined()
  expect(bind).not.toHaveBeenCalled()
  canvas.start('T01.Temp')
  canvas.props.onDrop!(drop)
  expect(bind).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cell: expect.objectContaining({ id: 'gauge' }) }), 'value')
  canvas.props.onDrop!(drop)
  expect(bind).toHaveBeenCalledTimes(1)
  expect(onAddVariable).not.toHaveBeenCalled()
  canvas.start('T01.Temp')
  canvas.props.onDragOver!(over)
  element.removeAttribute.mockClear()
  renderer.unmount()
  expect(element.removeAttribute).toHaveBeenCalledWith('data-hmi-drop')
})

it('refreshes the blank-space hint while crossing SVG children without a new dragover', ({ onTestFinished }) => {
  const { renderer, buildCanvas, dropEvent, data, element, bind, onAddVariable } = dragEditor()
  onTestFinished(() => { renderer.unmount(); vi.unstubAllGlobals() })
  data.widgetId = 'contactor-km'
  const canvas = buildCanvas()
  canvas.start('T01.Temp')
  canvas.props.onDragOver!(dropEvent({ [VARIABLE_DRAG_MIME]: '' }, 410))
  expect(buildCanvas().hint?.tone).toBe('create')
  for (const y of [220, 221, 222]) {
    const enter = dropEvent({ [VARIABLE_DRAG_MIME]: '' }, 320, y)
    canvas.props.onDragEnter!(enter)
    canvas.props.onDragLeave!(Object.assign(dropEvent({}), {
      currentTarget: { contains: () => true }, relatedTarget: element,
    }))
    expect(enter.dataTransfer.getData).not.toHaveBeenCalled()
    expect(buildCanvas().hint).toMatchObject({ tone: 'reject', client: { x: 320, y } })
  }
  expect(element.setAttribute).toHaveBeenLastCalledWith('data-hmi-drop', 'reject')
  expect(bind).not.toHaveBeenCalled()
  expect(onAddVariable).not.toHaveBeenCalled()
})

it('keeps replacement decisions separate from dragend and discards cancelled and stale confirmations', ({ onTestFinished }) => {
  const { renderer, buildCanvas, dropEvent, bind, onAddVariable, data } = dragEditor()
  onTestFinished(() => { renderer.unmount(); vi.unstubAllGlobals() })
  data.tagBindings.value = 'old'
  function replace() {
    const canvas = buildCanvas()
    canvas.start('T01.Temp')
    canvas.props.onDrop!(dropEvent({ [VARIABLE_DRAG_MIME]: 'T01.Temp' }))
    canvas.start(null)
    return buildCanvas().dialog!
  }
  const cancelled = replace()
  expect(cancelled.options[0].currentId).toBe('old')
  cancelled.onCancel()
  cancelled.onConfirm('value')
  const stale = replace()
  buildCanvas(true)
  stale.onConfirm('value')
  expect(bind).not.toHaveBeenCalled()
  const confirmed = replace()
  confirmed.onConfirm('value')
  confirmed.onConfirm('value')
  expect(bind).toHaveBeenCalledTimes(1)
  expect(buildCanvas().dialog).toBeUndefined()
  expect(onAddVariable).not.toHaveBeenCalled()
})

it('passes selected nodes, screen and member/group callbacks into BatchInspector', () => {
  const nodes: ScreenJson['nodes'] = [
    { id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60, props: { label: '1QF' }, tagBindings: {}, groupId: 'g1' },
    { id: 'n2', widgetId: 'disconnector-qs', x: 80, y: 0, width: 60, height: 60, props: { label: '1QS' }, tagBindings: {}, groupId: 'g1' },
  ]
  const screen: ScreenJson = { ...emptyScreen(), nodes }
  const onCommand = vi.fn()
  const onInspectMember = vi.fn()
  const onGroup = vi.fn()
  const onUngroup = vi.fn()
  const renderer = createHookRenderer()
  vi.stubGlobal('window', new EventTarget())
  try {
    const tree = renderer.render(() => EditorShell(shellProps(screen, {
      editorState: {
        selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
        selectedNodeIds: ['n2', 'n1'], selectionCount: 2, selectedNodeCount: 2, canGroup: true, canUngroup: true,
      },
      onCommand, onInspectMember, onGroup, onUngroup,
    })))
    const batch = findElement<ComponentProps<typeof BatchInspector>>(
      tree, (element) => element.type === BatchInspector,
    )!
    expect(batch).toBeDefined()
    expect(batch.props.selectedNodes?.map(({ id }) => id)).toEqual(['n2', 'n1'])
    expect(batch.props.screen).toBe(screen)
    expect(batch.props.onInspectMember).toBe(onInspectMember)
    expect(batch.props.onGroup).toBe(onGroup)
    expect(batch.props.onUngroup).toBe(onUngroup)
    batch.props.onGroup?.()
    batch.props.onUngroup?.()
    expect(onGroup).toHaveBeenCalledOnce()
    expect(onUngroup).toHaveBeenCalledOnce()
  } finally {
    renderer.unmount()
    vi.unstubAllGlobals()
  }
})

it('P1-4 uses live draftNodes for BatchInspector members and inspector counts while keeping saved screen baseline', () => {
  const savedNodes: ScreenJson['nodes'] = [
    { id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60, props: { label: '1QF' }, tagBindings: {} },
    { id: 'n2', widgetId: 'disconnector-qs', x: 80, y: 0, width: 60, height: 60, props: { label: '1QS' }, tagBindings: {} },
  ]
  const savedScreen: ScreenJson = { ...emptyScreen(), nodes: savedNodes, edges: [] }
  const draftNodes: ScreenJson['nodes'] = [
    { ...savedNodes[0], groupId: 'g-new' },
    { ...savedNodes[1], groupId: 'g-new' },
    { id: 'n-new', widgetId: 'text-label', x: 160, y: 0, width: 80, height: 24, props: { text: '新标注' }, tagBindings: {} },
  ]
  const editorState = {
    selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: false, canRedo: false,
    selectedNodeIds: ['n2', 'n1'], selectionCount: 2, selectedNodeCount: 2,
    selectionUnitCount: 1, canGroup: false, canUngroup: true,
  }
  const renderer = createHookRenderer()
  vi.stubGlobal('window', new EventTarget())
  try {
    const tree = renderer.render(() => EditorShell(shellProps(savedScreen, {
      draftNodes, editorState,
    })))
    const batch = findElement<ComponentProps<typeof BatchInspector>>(
      tree, (element) => element.type === BatchInspector,
    )!
    expect(batch.props.selectedNodes?.map(({ id }) => id)).toEqual(['n2', 'n1'])
    expect(batch.props.screen?.nodes.map(({ id, groupId }) => ({ id, groupId }))).toEqual([
      { id: 'n1', groupId: 'g-new' },
      { id: 'n2', groupId: 'g-new' },
      { id: 'n-new', groupId: undefined },
    ])
    expect(savedScreen.nodes).toHaveLength(2)
    expect(savedScreen.nodes.every((node) => node.groupId === undefined)).toBe(true)
  } finally {
    renderer.unmount()
    vi.unstubAllGlobals()
  }

  const markup = renderToStaticMarkup(
    <EditorShell {...shellProps(savedScreen, {
      draftNodes,
      editorState: {
        selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: false, canRedo: false,
        selectedNodeIds: ['n2', 'n1'], selectionCount: 2, selectedNodeCount: 2,
        selectionUnitCount: 1, canGroup: false, canUngroup: true,
      },
    })} />,
  )
  expect(markup).toContain('已组合单元')
  expect(markup).toContain('组成员清单')
  expect(markup).toContain('1QF')
  expect(markup).toContain('1QS')
})

it('falls back group commands to onCommand when no explicit group handlers are provided', () => {
  const nodes: ScreenJson['nodes'] = [
    { id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60, props: {}, tagBindings: {} },
    { id: 'n2', widgetId: 'disconnector-qs', x: 80, y: 0, width: 60, height: 60, props: {}, tagBindings: {} },
  ]
  const screen: ScreenJson = { ...emptyScreen(), nodes }
  const onCommand = vi.fn()
  const renderer = createHookRenderer()
  vi.stubGlobal('window', new EventTarget())
  try {
    const tree = renderer.render(() => EditorShell(shellProps(screen, {
      editorState: {
        selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
        selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2, canGroup: true, canUngroup: true,
      },
      onCommand,
    })))
    const batch = findElement<ComponentProps<typeof BatchInspector>>(
      tree, (element) => element.type === BatchInspector,
    )!
    batch.props.onGroup?.()
    batch.props.onUngroup?.()
    expect(onCommand).toHaveBeenNthCalledWith(1, 'group')
    expect(onCommand).toHaveBeenNthCalledWith(2, 'ungroup')
  } finally {
    renderer.unmount()
    vi.unstubAllGlobals()
  }
})

it('forwards focused group member context and return/ungroup actions to the single-node Inspector', () => {
  const node: ScreenJson['nodes'][number] = {
    id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60,
    props: { label: '1QF' }, tagBindings: {}, groupId: 'g1',
  }
  const screen: ScreenJson = { ...emptyScreen(), nodes: [node] }
  const onCommand = vi.fn()
  const onReturnToGroup = vi.fn()
  const focusedGroupInfo = { nodeId: 'n1', groupId: 'g1' }
  const renderer = createHookRenderer()
  vi.stubGlobal('window', new EventTarget())
  try {
    const tree = renderer.render(() => EditorShell(shellProps(screen, {
      selectedNode: node,
      selectedManifest: getWidgetManifest('breaker-qf') ?? null,
      focusedGroupInfo,
      onReturnToGroup,
      onCommand,
      editorState: {
        selectedNodeId: 'n1', selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
        selectionCount: 1, selectedNodeCount: 1,
      },
    })))
    const inspector = findElement<ComponentProps<typeof Inspector>>(
      tree, (element) => element.type === Inspector,
    )!
    expect(inspector).toBeDefined()
    expect(inspector.props.node).toBe(node)
    expect(inspector.props.focusedGroupInfo).toBe(focusedGroupInfo)
    expect(inspector.props.onReturnToGroup).toBe(onReturnToGroup)
    inspector.props.onUngroup?.()
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('ungroup')
  } finally {
    renderer.unmount()
    vi.unstubAllGlobals()
  }
})

it('keeps editor.css free of hardcoded color literals and uses theme tokens', () => {
  expect(editorCss).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  expect(editorCss).not.toMatch(/\brgba?\(/i)
  expect(editorCss).not.toMatch(/\bhsla?\(/i)
  expect(editorCss).toContain('var(--hmi-surface)')
  expect(editorCss).toContain('var(--hmi-accent)')
  expect(editorCss).toContain('.hmi-arrange-menu')
  expect(editorCss).toContain('.hmi-batch__section')
  expect(editorCss).toContain('.hmi-varlib__card')
})
