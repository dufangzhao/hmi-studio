import type { ComponentProps, ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import type { ProjectResponse, ScreenJson, TagDefinition } from '../contracts'
import App from '../app/App'
import { TopBar } from '../app/TopBar'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { BatchCloneModal } from './BatchCloneModal'
import { EditorShell } from './EditorShell'

const notify = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('../canvas/HmiCanvas', () => ({ HmiCanvas: () => null }))
vi.mock('../core/themes', () => ({ applyTheme: vi.fn() }))
vi.mock('../app/toast', () => ({ ToastProvider: () => null, useToast: () => notify }))

const noop = () => {}

const templateScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: '风机监测',
  revision: 3,
  canvas: { width: 1920, height: 930, gridSize: 12, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    {
      id: 'card-1',
      widgetId: 'telemetry-card',
      x: 60,
      y: 32,
      width: 210,
      height: 278,
      props: { title: '1# 风机', rows: [{ key: 'row1', label: 'A相电流' }] },
      tagBindings: { row1: 'WT01.Ia' },
    },
  ],
  edges: [],
}

const tags: TagDefinition[] = [
  { id: 'WT01.Ia', name: '1# Ia', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
  { id: 'WT02.Ia', name: '2# Ia', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
  { id: 'WT03.Ia', name: '3# Ia', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
  { id: 'WT04.Ia', name: '4# Ia', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
]

const demoProject: ProjectResponse = {
  mode: 'dev',
  themes: [],
  projectDirName: 'demo',
  project: {
    id: 'demo',
    schemaVersion: '1.0',
    name: 'Demo',
    defaultScreen: 'main',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    screens: [{ id: 'main', title: '风机监测', file: 'screens/main.json' }],
  },
}

class TestSocket {
  static readonly OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  send = vi.fn()

  constructor() { TestSocket.instances.push(this) }
  open() { this.readyState = TestSocket.OPEN; this.onopen?.() }
  close() { this.readyState = 3; this.onclose?.() }
  emit(type: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, tsMs: Date.now(), payload }) })
  }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', pathname: '/', search: '' })
})

afterEach(() => {
  renderer?.unmount()
  authStore.reset()
  realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 0, payload: { alarms: [] } })
  TestSocket.instances.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  notify.mockClear()
})

describe('EditorToolbar & BatchCloneModal UI', () => {
  it('exposes a discoverable 批量复制 button in EditorToolbar enabled only when node(s) are selected', () => {
    const baseProps: ComponentProps<typeof EditorShell> = {
      screen: templateScreen,
      revision: 3,
      edges: [],
      tags,
      tagsMap: new Map(tags.map((t) => [t.id, t])),
      editorState: { selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
      selectedNode: null,
      selectedEdge: null,
      selectedManifest: null,
      meta: {},
      saving: false,
      zoomLabel: '100%',
      gridVisible: true,
      snapEnabled: true,
      canvasHost: { current: null },
      onAddWidget: noop,
      onDropWidget: noop,
      onSave: noop,
      onUndo: noop,
      onRedo: noop,
      onToggleGrid: noop,
      onToggleSnap: noop,
      onZoomIn: noop,
      onZoomOut: noop,
      onZoomToFit: noop,
      onInsertText: noop,
      onCommand: noop,
      onOpenBatchClone: noop,
      onUpdateNode: noop,
      onUpdateEdge: noop,
      onBindTag: noop,
      onSwapWidget: () => undefined,
      onMetaChange: noop,
      onNotify: noop,
    }

    const noSelection = renderToStaticMarkup(<EditorShell {...baseProps} />)
    expect(noSelection).toContain('批量复制')
    expect(noSelection).toMatch(/disabled="" aria-label="批量复制"/)

    const selected = renderToStaticMarkup(
      <EditorShell
        {...baseProps}
        editorState={{
          selectedNodeId: 'card-1',
          selectedNodeIds: ['card-1'],
          selectedNodeCount: 1,
          selectionCount: 1,
          selectedEdgeId: null,
          dirty: false,
          canUndo: false,
          canRedo: false,
        }}
      />,
    )
    expect(selected).not.toMatch(/disabled="" aria-label="批量复制"/)
    expect(selected).toContain('aria-label="批量复制" aria-haspopup="dialog"')
  })

  it('disables confirm button when preview finds missing tags and enables when all tags match', () => {
    const partialTags = new Map(tags.slice(0, 2).map((t) => [t.id, t])) // 缺 WT03.Ia、WT04.Ia
    const blockedHtml = renderToStaticMarkup(
      <BatchCloneModal
        open
        screen={templateScreen}
        canvasSize={templateScreen.canvas}
        selectedNodeIds={['card-1']}
        tagsMap={partialTags}
        onClose={noop}
        onApply={noop}
      />,
    )
    expect(blockedHtml).toContain('缺失变量')
    expect(blockedHtml).toContain('WT03.Ia')
    expect(blockedHtml).toMatch(/disabled="">确认批量复制/)

    const fullTags = new Map(tags.map((t) => [t.id, t]))
    const readyHtml = renderToStaticMarkup(
      <BatchCloneModal
        open
        screen={templateScreen}
        canvasSize={templateScreen.canvas}
        selectedNodeIds={['card-1']}
        tagsMap={fullTags}
        onClose={noop}
        onApply={noop}
      />,
    )
    expect(readyHtml).toContain('校验全部通过')
    expect(readyHtml).not.toMatch(/disabled="">确认批量复制/)
  })
})

describe('App batch clone single-undo apply, no auto-save, and concurrency guard', () => {
  it('applies via applyScreenSnapshot without auto-saving, clears non-AI audit marker, and rejects stale concurrent tag reload', async () => {
    renderer = createHookRenderer()
    const browser = Object.assign(new EventTarget(), { location: { pathname: '/', search: '' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })

    let tagsEtag = '"tags-v1"'
    const fetchSpy = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/auth/me') return Response.json({ authenticated: true, user: { id: 1, username: 'eng', role: 'engineer' } })
      if (url === '/api/project') return Response.json(demoProject)
      if (url === '/api/tags') return Response.json({ devices: [], tags, values: {} }, { headers: { ETag: tagsEtag } })
      if (url === '/api/screens/main') return Response.json(templateScreen, { headers: { ETag: '"scr-v1"' } })
      if (url === '/api/diagnostics') return Response.json({ valid: true, diagnostics: [], errorCount: 0, warningCount: 0 })
      if (url === '/api/simulator/drift') return Response.json({ enabled: false })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetchSpy)

    let liveScreen = templateScreen
    let baselineScreen = templateScreen
    let unsavedAiTxId = 0
    let onEditorStateChange: HmiCanvasProps['onEditorStateChange']
    const applyScreenSnapshotSpy = vi.fn((next: ScreenJson) => {
      liveScreen = next
      unsavedAiTxId += 1
      return { applied: next, stats: { addedNodes: next.nodes.slice(1).map((n) => n.id), modifiedNodes: [], removedNodes: [], addedEdges: [], modifiedEdges: [], removedEdges: [] } }
    })
    const markAiChangesSavedSpy = vi.fn((txId: number) => {
      if (txId >= unsavedAiTxId) unsavedAiTxId = 0
    })

    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    }, (tree) => {
      const element = findElement<HmiCanvasProps>(tree, (node) => node.type === HmiCanvas) as
        (ReactElement<HmiCanvasProps> & { ref: MutableRefObject<Partial<HmiCanvasHandle>> }) | undefined
      if (element) {
        onEditorStateChange = element.props.onEditorStateChange
        baselineScreen = element.props.screen
        element.ref.current = {
          exportScreen: () => liveScreen,
          applyScreenSnapshot: applyScreenSnapshotSpy,
          getUnsavedAiTxId: () => unsavedAiTxId,
          markAiChangesSaved: markAiChangesSavedSpy,
          flushLabelEditor: () => true,
        }
      }
    })
    const settle = async () => {
      await new Promise<void>((r) => setImmediate(r))
      return render()
    }

    render()
    await settle()
    const runTree = await settle()
    getProps(runTree, TopBar)!.onToggleEdit()
    render()

    onEditorStateChange?.(
      {
        selectedNodeId: 'card-1',
        selectedNodeIds: ['card-1'],
        selectedNodeCount: 1,
        selectionCount: 1,
        selectedEdgeId: null,
        dirty: false,
        canUndo: false,
        canRedo: false,
      },
      liveScreen,
      baselineScreen,
    )
    const editTree = render()
    getProps(editTree, EditorShell)!.onOpenBatchClone!()
    const openModalTree = render()
    const modalProps = getProps(openModalTree, BatchCloneModal)
    expect(modalProps?.open).toBe(true)

    // 1) 若打开期间点表发生并发热重载（tagsEtag 变化），应用必须被拒绝，不写入画布。
    tagsEtag = '"tags-v2"'
    TestSocket.instances[0].emit('project_reloaded', { scope: 'tags', etag: 'tags-v2' })
    await settle()
    modalProps!.onApply({
      startIndex: 2, count: 2, step: 1,
      sourceTagPrefix: 'WT01.', targetTagTemplate: 'WT{n}.', tagPadWidth: 2,
      sourceTitleToken: '1# 风机', targetTitleTemplate: '{n}# 风机', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 24,
    })
    expect(applyScreenSnapshotSpy).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('已变化'), 'warn')

    // 2) 重新打开并在无并发变化时应用：单事务写入草稿，清除非 AI 事务标记，绝不自动保存。
    const freshEditTree = render()
    getProps(freshEditTree, EditorShell)!.onOpenBatchClone!()
    const freshModalTree = render()
    getProps(freshModalTree, BatchCloneModal)!.onApply({
      startIndex: 2, count: 3, step: 1,
      sourceTagPrefix: 'WT01.', targetTagTemplate: 'WT{n}.', tagPadWidth: 2,
      sourceTitleToken: '1# 风机', targetTitleTemplate: '{n}# 风机', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 24,
    })
    expect(applyScreenSnapshotSpy).toHaveBeenCalledTimes(1)
    expect(liveScreen.nodes).toHaveLength(4)
    expect(markAiChangesSavedSpy).toHaveBeenCalledWith(1)
    // 绝不自动保存 PUT /api/screens/main
    expect(fetchSpy.mock.calls.some(([url, init]) =>
      String(url).startsWith('/api/screens/') && (init as RequestInit | undefined)?.method === 'PUT',
    )).toBe(false)
  })
})
