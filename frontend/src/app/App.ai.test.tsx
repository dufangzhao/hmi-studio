import type { ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AiChatResponse, AiConfigView, AuthMeResponse, AuthUser, HmiRole,
  ProjectResponse, ScreenJson, ScreenProposal, ScreenVersion, TagsProposal,
} from '../contracts'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import { EditorShell } from '../editor/EditorShell'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiSidebar } from '../ai/AiSidebar'
import { AiSettingsModal } from '../ai/AiSettingsModal'
import { screenBaselineSignature } from '../ai/proposalBaseline'
import App from './App'
import { TopBar } from './TopBar'

const notify = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('../canvas/HmiCanvas', () => ({ HmiCanvas: () => null }))
vi.mock('../core/themes', () => ({ applyTheme: vi.fn() }))
vi.mock('./toast', () => ({ ToastProvider: () => null, useToast: () => notify }))

const project: ProjectResponse = {
  mode: 'dev', themes: [], projectDirName: 'demo',
  project: {
    id: 'demo', schemaVersion: '1.0', name: 'Demo', defaultScreen: 'main',
    defaultTheme: 'engineering-light', dataSourceMode: 'simulator',
    screens: [{ id: 'main', title: 'Main', file: 'screens/main.json' }],
  },
}
const screen: ScreenJson = {
  id: 'main', schemaVersion: '1.0', revision: 1, title: 'Main',
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}
const aiConfig: AiConfigView = {
  configured: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
  temperature: 0.2, maxToolSteps: 8, timeoutSec: 60, hasApiKey: true, apiKeyMasked: '****',
}

class TestSocket {
  static readonly OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number }) => void
  onmessage?: (event: { data: string }) => void
  send = vi.fn()

  constructor() { TestSocket.instances.push(this) }

  open() {
    this.readyState = TestSocket.OPEN
    this.onopen?.()
  }

  close(code = 1000) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

const buttonByText = (tree: ReactNode, label: string) =>
  findElement<{ onClick?: () => void; disabled?: boolean }>(tree, (element) =>
    element.type === 'button' && element.props.children === label)

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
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

function setup(options: {
  role?: HmiRole | null; mode?: 'dev' | 'production'; embed?: boolean
  mountCanvas?: (props: HmiCanvasProps) => Partial<HmiCanvasHandle>
} = {}) {
  let role = options.role === undefined ? 'engineer' : options.role
  let tagsEtag = '"tags-1"'
  const mode = options.mode ?? 'dev'
  // 每个 setup 使用独立 hook 渲染器：`App` 的 `useMemo` 会缓存 URL 解析结果，
  // 共享渲染器会让第二个实例沿用第一个实例的 embed/查询参数。
  renderer = createHookRenderer()
  const browser = Object.assign(new EventTarget(), {
    location: { search: options.embed ? '?mode=embed&readonly=1' : '' },
  })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
  const fetch = vi.fn(async (url: string) => {
    const user = () => role === null ? null : { id: 1, username: role, role }
    if (url === '/api/auth/me') return Response.json({ authenticated: role !== null, user: user() })
    if (url === '/api/project') return Response.json({ ...project, mode })
    if (url === '/api/auth/logout') { role = null; return new Response(null, { status: 204 }) }
    if (url === '/api/tags') {
      return Response.json({ devices: [], tags: [], values: {} }, { headers: { ETag: tagsEtag } })
    }
    if (url === '/api/screens/main') return Response.json(screen, { headers: { ETag: '"rev1"' } })
    if (url === '/api/diagnostics') return Response.json({ errorCount: 0, warningCount: 0 })
    if (url === '/api/ai/config') return Response.json(aiConfig)
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  const local = renderer
  const render = () => local.render(() => {
    const child = App().props.children
    return child.type(child.props) as ReactNode
  }, (tree) => {
    const element = findElement<HmiCanvasProps>(tree, (node) => node.type === HmiCanvas) as
      (ReactElement<HmiCanvasProps> & { ref: MutableRefObject<Partial<HmiCanvasHandle>> }) | undefined
    if (element && options.mountCanvas) element.ref.current = options.mountCanvas(element.props)
  })
  const settle = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    return render()
  }
  const emitReload = (payload: { scope: 'tags' | 'screen'; etag: string; screenId?: string; revision?: number }) => {
    TestSocket.instances[0].onmessage?.({ data: JSON.stringify({
      type: 'project_reloaded', tsMs: 0, payload,
    }) })
  }
  return {
    render, settle, browser, emitReload, setRole: (next: HmiRole | null) => { role = next },
    reloadTags(etag: string) {
      tagsEtag = `"${etag}"`
      emitReload({ scope: 'tags', etag })
    },
  }
}

const tagsProposal: TagsProposal = {
  summary: '补充点位', valid: true, diagnostics: [], baseEtag: 'tags-1',
  tagsCatalog: { schemaVersion: '1.0', devices: [], tags: [] },
  diff: { addedTags: [], modifiedTags: [], removedTags: [] },
}
const screenProposal: ScreenProposal = {
  summary: '更新画面', screenId: screen.id, valid: true, diagnostics: [], baseEtag: 'rev1', fromDraft: false,
  screen: { ...screen, title: 'AI 新标题', themeOverride: 'control-dark' },
  diff: { addedNodes: [], modifiedNodes: [], removedNodes: [], addedEdges: [], modifiedEdges: [], removedEdges: [] },
}
const screenBaseline = { signature: screenBaselineSignature(screen), etag: '"rev1"' }

async function openAi(app: ReturnType<typeof setup>) {
  app.render()
  getProps(await app.settle(), TopBar)!.onToggleAi()
  return getProps(app.render(), AiSidebar)!
}

function keydown(key: string, modifiers: Partial<KeyboardEvent> = {}, target?: object) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ctrlKey: true, ...modifiers })
  if (target) Object.defineProperty(event, 'target', { value: target })
  return event
}

describe('AI proposal entry points', () => {
  it('rechecks the original tag ETag on click and preserves an applied card across a reload', async () => {
    const app = setup()
    const saveTags = vi.spyOn(apiClient, 'saveTags').mockResolvedValue()
    const sidebar = await openAi(app)
    sidebar.onApplyTags(tagsProposal, 'turn1:tags')
    await app.settle()
    expect(saveTags).toHaveBeenCalledExactlyOnceWith(tagsProposal.tagsCatalog, '"tags-1"', 'ai.apply', sidebar.sessionSignal)

    TestSocket.instances[0].open()
    app.reloadTags('tags-2')
    sidebar.onApplyTags(tagsProposal, 'turn2:tags')
    const reloaded = getProps(await app.settle(), AiSidebar)!
    expect(reloaded.tagsEtag).toBe('"tags-2"')
    expect(reloaded.applyStates?.['turn1:tags']).toBe('applied')
    expect(saveTags).toHaveBeenCalledTimes(1)
  })

  it('marks a tag proposal stale when disk wins the race after the client check', async () => {
    const app = setup()
    const saveTags = vi.spyOn(apiClient, 'saveTags').mockRejectedValue(new HmiApiError(409, {}))
    const sidebar = await openAi(app)
    sidebar.onApplyTags(tagsProposal, 'turn:tags')
    const latest = getProps(await app.settle(), AiSidebar)!
    expect(saveTags).toHaveBeenCalledExactlyOnceWith(tagsProposal.tagsCatalog, '"tags-1"', 'ai.apply', sidebar.sessionSignal)
    expect(latest.applyStates?.['turn:tags']).toBe('stale')
  })

  it('rechecks draft content when run-to-edit commit is deferred', async () => {
    const applyScreenSnapshot = vi.fn()
    const app = setup({
      mountCanvas: ({ mode }) => ({
        applyScreenSnapshot, exportScreen: () => mode === 'edit' ? {
          ...screen, nodes: [{ id: 'manual', widgetId: 'box', x: 0, y: 0, width: 1, height: 1, props: {}, tagBindings: {} }],
        } : screen,
      }),
    })
    const sidebar = await openAi(app)
    sidebar.onApplyScreen(screenProposal, screenBaseline, 'turn:screen')
    app.render()
    const editor = getProps(await app.settle(), EditorShell)!
    expect(editor.rightPanel).toBe('ai')
    const panel = getProps(editor.aiPanel, AiSidebar)!
    expect(panel.applyStates?.['turn:screen']).toBe('idle')
    expect(applyScreenSnapshot).not.toHaveBeenCalled()
    panel.onApplyScreen({ ...screenProposal, fromDraft: true }, screenBaseline, 'draft:screen')
    expect(applyScreenSnapshot).not.toHaveBeenCalled()
  })

  it('blocks a draft proposal when the disk version changes and the working content is unchanged', async () => {
    const applyScreenSnapshot = vi.fn()
    const app = setup({ mountCanvas: ({ screen }) => ({ applyScreenSnapshot, exportScreen: () => screen }) })
    await openAi(app)
    getProps(app.render(), TopBar)!.onToggleEdit()
    const editor = getProps(app.render(), EditorShell)!
    editor.onRightPanelChange?.('ai')
    const panel = getProps(getProps(app.render(), EditorShell)!.aiPanel, AiSidebar)!
    const source = panel.readRequestScreen()!
    TestSocket.instances[0].open()
    app.emitReload({ scope: 'screen', screenId: screen.id, revision: 2, etag: 'rev2' })

    panel.onApplyScreen({ ...screenProposal, fromDraft: true }, {
      signature: screenBaselineSignature(source.screen), etag: source.etag,
    }, 'turn:screen')
    expect(applyScreenSnapshot).not.toHaveBeenCalled()
  })

  it('applies from run, routes global undo and redo, then saves the redone AI draft', async () => {
    let canvasProps: HmiCanvasProps
    let txId = 0
    const undo = vi.fn(() => {
      txId = 0
      canvasProps.onHistoryMetaChange?.({}, canvasProps.screen)
    })
    const redo = vi.fn(() => {
      txId = 1
      canvasProps.onHistoryMetaChange?.({ title: 'AI 新标题', themeOverride: 'control-dark' }, canvasProps.screen)
    })
    const applyScreenSnapshot = vi.fn<HmiCanvasHandle['applyScreenSnapshot']>((_next, change) => {
      txId += 1
      canvasProps.onHistoryMetaChange?.(change.nextMeta, canvasProps.screen)
      return {
        applied: canvasProps.screen,
        stats: { addedNodes: [], modifiedNodes: [], removedNodes: [], addedEdges: [], modifiedEdges: [], removedEdges: [] },
      }
    })
    const app = setup({ mountCanvas: (props) => {
      canvasProps = props
      return {
        applyScreenSnapshot,
        undo, redo, exportScreen: () => canvasProps.screen, getUnsavedAiTxId: () => txId,
      }
    } })
    const saveScreen = vi.spyOn(apiClient, 'saveScreen').mockImplementation(async (draft) => ({
      screen: { ...draft, revision: 2 }, etag: '"rev2"',
    }))
    const sidebar = await openAi(app)
    sidebar.onApplyScreen(screenProposal, screenBaseline, 'turn:screen')
    app.render()
    const editor = getProps(await app.settle(), EditorShell)!
    expect(editor.meta).toEqual({ title: 'AI 新标题', themeOverride: 'control-dark' })
    expect(applyScreenSnapshot).toHaveBeenCalledTimes(1)
    expect(getProps(editor.aiPanel, AiSidebar)!.applyStates?.['turn:screen']).toEqual({
      signature: screenBaselineSignature(screenProposal.screen),
    })

    const sidebarButton = { closest: () => null }
    app.browser.dispatchEvent(keydown('z', {}, sidebarButton))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(getProps(app.render(), EditorShell)!.editorState.dirty).toBe(false)
    app.browser.dispatchEvent(keydown('z', {}, { closest: () => ({ tagName: 'TEXTAREA' }) }))
    expect(undo).toHaveBeenCalledTimes(1)
    app.browser.dispatchEvent(keydown('y'))
    app.browser.dispatchEvent(keydown('z', { ctrlKey: false, metaKey: true, shiftKey: true }, sidebarButton))
    expect(redo).toHaveBeenCalledTimes(2)
    getProps(app.render(), EditorShell)!.onSave()
    await app.settle()
    expect(saveScreen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: 'AI 新标题', themeOverride: 'control-dark' }), '"rev1"',
      { force: false, action: 'ai.apply' },
    )
  })

  it('checkpoints only the AI transaction included in the completed save', async () => {
    let props: HmiCanvasProps
    let latestTx = 0
    let savedTx = 0
    const markAiChangesSaved = vi.fn((tx: number) => { savedTx = tx })
    const applyScreenSnapshot: HmiCanvasHandle['applyScreenSnapshot'] = (next, change) => {
      latestTx += 1
      props.onHistoryMetaChange?.(change.nextMeta, props.screen)
      return {
        applied: next,
        stats: { addedNodes: [], modifiedNodes: [], removedNodes: [], addedEdges: [], modifiedEdges: [], removedEdges: [] },
      }
    }
    const app = setup({ mountCanvas: (current) => {
      props = current
      return {
        applyScreenSnapshot, markAiChangesSaved, exportScreen: () => props.screen,
        getUnsavedAiTxId: () => latestTx > savedTx ? latestTx : 0,
      }
    } })
    let finishFirstSave!: (version: ScreenVersion) => void
    const saveScreen = vi.spyOn(apiClient, 'saveScreen')
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirstSave = resolve }))
      .mockImplementation(async (draft) => ({ screen: { ...draft, revision: draft.revision + 1 }, etag: '"new"' }))
    const sidebar = await openAi(app)
    sidebar.onApplyScreen(screenProposal, screenBaseline, 'first:screen')
    app.render()
    let editor = getProps(await app.settle(), EditorShell)!
    editor.onSave()
    editor = getProps(app.render(), EditorShell)!
    const panel = getProps(editor.aiPanel, AiSidebar)!
    panel.onApplyScreen({
      ...screenProposal, fromDraft: true, screen: { ...screenProposal.screen, title: '第二轮 AI 修改' },
    }, panel.currentBaseline!, 'second:screen')

    finishFirstSave({ screen: { ...screenProposal.screen, revision: 2 }, etag: '"rev2"' })
    editor = getProps(await app.settle(), EditorShell)!
    expect(markAiChangesSaved).toHaveBeenCalledExactlyOnceWith(1)
    expect(editor.meta.title).toBe('第二轮 AI 修改')
    editor.onSave()
    editor = getProps(await app.settle(), EditorShell)!
    expect(saveScreen.mock.calls[1]).toEqual([
      expect.objectContaining({ title: '第二轮 AI 修改', revision: 2 }), '"rev2"', { force: false, action: 'ai.apply' },
    ])

    // A clean save rebuilds the graph with a new History instance.
    latestTx = savedTx = 0
    editor.onMetaChange({ title: '手工调整' })
    getProps(app.render(), EditorShell)!.onSave()
    await app.settle()
    expect(saveScreen.mock.calls[2][2]?.action).toBeUndefined()
  })
})

describe('AI settings request lifecycle', () => {
  it.each(['close', 'logout', 'downgrade', '1008', 'unmount'] as const)('aborts a sidebar config read on %s', async (cause) => {
    let respond!: (value: AiConfigView) => void
    const getConfig = vi.spyOn(apiClient, 'getAiConfig').mockImplementationOnce(() =>
      new Promise((resolve) => { respond = resolve }))
    const app = setup()
    const sidebar = await openAi(app)
    const signal = getConfig.mock.calls[0][0]!

    if (cause === 'close') sidebar.onClose?.()
    if (cause === 'logout') getProps(app.render(), TopBar)!.onLogout?.()
    if (cause === 'downgrade') { app.setRole('operator'); await authStore.refresh() }
    if (cause === '1008') { TestSocket.instances[0].open(); TestSocket.instances[0].close(1008) }
    if (cause === 'unmount') renderer.unmount()
    else app.render()
    expect(signal.aborted).toBe(true)
    respond({ ...aiConfig, model: 'cancelled-read' })
    if (cause === 'close') {
      getProps(await app.settle(), TopBar)!.onToggleAi()
      app.render()
      expect(getProps(await app.settle(), AiSidebar)?.config?.model).toBe(aiConfig.model)
      expect(getConfig).toHaveBeenCalledTimes(2)
    }
  })

  it('locks new sidebar sends while the settings dialog is open', async () => {
    const app = setup()
    const sidebar = await openAi(app)
    expect(sidebar.settingsOpen).toBe(false)

    sidebar.onOpenSettings()
    const locked = getProps(app.render(), AiSidebar)!
    expect(locked.settingsOpen).toBe(true)
    expect(getProps(app.render(), AiSettingsModal)!.open).toBe(true)

    // 关闭设置后恢复发送入口，既有对话仍由 App 的 turns 持有。
    getProps(app.render(), AiSettingsModal)!.onClose()
    app.render()
    expect(getProps(app.render(), AiSidebar)!.settingsOpen).toBe(false)
  })

  it('revokes the open settings scope on WS 1008', async () => {
    const app = setup()
    const sidebar = await openAi(app)
    sidebar.onOpenSettings()
    const settings = getProps(app.render(), AiSettingsModal)!
    expect(settings.open).toBe(true)
    TestSocket.instances[0].open()
    TestSocket.instances[0].close(1008)
    expect(settings.sessionSignal?.aborted).toBe(true)
    expect(getProps(await app.settle(), AiSettingsModal)).toBeUndefined()
  })
})

describe('AI login session isolation', () => {
  it.each([
    { id: 2, username: 'engineer-2', role: 'engineer' },
    { id: 3, username: 'admin', role: 'admin' },
    { id: 1, username: 'engineer', role: 'engineer' },
  ] satisfies AuthUser[])('clears old AI work on successful login as $username', async (user) => {
    const app = setup()
    const sidebar = await openAi(app)
    const oldAnswer: AiChatResponse = { reply: '旧会话提案', toolCalls: [], screenProposal: null, tagsProposal }
    sidebar.setTurns([{ id: 'old', question: '旧会话问题', screenBaseline, answer: oldAnswer, error: null }])
    await app.settle()
    let finishChat!: (answer: AiChatResponse) => void
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockImplementationOnce(() =>
      new Promise((resolve) => { finishChat = resolve }))
    const panel = createHookRenderer()
    const renderPanel = () => {
      const props = getProps(app.render(), AiSidebar)!
      return panel.render(() => AiSidebar(props))
    }
    const textarea = (tree: ReactNode) => findElement<{
      onChange: (event: { target: { value: string } }) => void
      onKeyDown: (event: { ctrlKey: boolean; key: string; preventDefault: () => void }) => void
    }>(tree, (element) => element.type === 'textarea')!.props
    textarea(renderPanel()).onChange({ target: { value: '等待旧会话回复' } })
    textarea(renderPanel()).onKeyDown({ ctrlKey: true, key: 'Enter', preventDefault: vi.fn() })
    const chatSignal = chat.mock.calls[0][1]!
    sidebar.onOpenSettings()
    const settings = getProps(app.render(), AiSettingsModal)!
    expect(settings.open).toBe(true)

    let finishMe!: (me: AuthMeResponse) => void
    vi.spyOn(apiClient, 'getMe').mockImplementationOnce(() => new Promise((resolve) => { finishMe = resolve }))
    vi.spyOn(apiClient, 'login').mockResolvedValueOnce({ user })
    const login = authStore.login(user.username, 'test-password')
    await Promise.resolve()

    // The successful login updates the cookie before its follow-up /me returns.
    expect(authStore.getState().user).toEqual(user)
    expect(settings.sessionSignal?.aborted).toBe(true)
    expect(chatSignal.aborted).toBe(true)
    const switched = app.render()
    expect(getProps(switched, TopBar)!.aiAvailable).toBe(true)
    expect(getProps(switched, AiSettingsModal)!.open).toBe(false)
    expect(getProps(switched, AiSidebar)).toBeUndefined()

    const saveTags = vi.spyOn(apiClient, 'saveTags').mockResolvedValue()
    sidebar.onApplyTags(tagsProposal, 'old:tags')
    expect(saveTags).not.toHaveBeenCalled()
    finishMe({ authenticated: true, user })
    await login
    finishChat(oldAnswer)
    await app.settle()
    getProps(app.render(), TopBar)!.onToggleAi()
    const reopened = getProps(await app.settle(), AiSidebar)!
    expect(reopened.turns).toEqual([])
    expect(reopened.applyStates).toEqual({})
    panel.unmount()
  })
})

describe('AI availability gating', () => {
  it('shows the TopBar entry for dev + engineer and hides it for viewers', async () => {
    const app = setup({ role: 'engineer' })
    app.render()
    const topBar = getProps(await app.settle(), TopBar)!
    expect(topBar.aiAvailable).toBe(true)
    expect(topBar.aiOpen).toBe(false)
    expect(renderToStaticMarkup(<TopBar {...topBar} />)).toContain('AI 助手')

    const viewer = setup({ role: 'viewer' })
    viewer.render()
    const viewerBar = getProps(await viewer.settle(), TopBar)!
    expect(viewerBar.aiAvailable).toBe(false)
    expect(renderToStaticMarkup(<TopBar {...viewerBar} />)).not.toContain('AI 助手')
  })

  it('hides the entry in production mode and in embed/readonly', async () => {
    const production = setup({ role: 'engineer', mode: 'production' })
    production.render()
    expect(getProps(await production.settle(), TopBar)!.aiAvailable).toBe(false)

    const embed = setup({ role: 'engineer', embed: true })
    embed.render()
    // embed 模式不渲染 TopBar。
    expect(getProps(await embed.settle(), TopBar)).toBeUndefined()
  })

  it('closes the sidebar, the settings modal and pending state when the role is revoked', async () => {
    const app = setup({ role: 'engineer' })
    app.render()
    const topBar = getProps(await app.settle(), TopBar)!
    topBar.onToggleAi()
    expect(getProps(app.render(), AiSidebar)).toBeDefined()

    // 降权为 viewer：AI 立即消失，抽屉与待应用状态一并清理。
    app.setRole('viewer')
    await authStore.refresh()
    const revoked = await app.settle()
    expect(getProps(revoked, TopBar)!.aiAvailable).toBe(false)
    expect(getProps(revoked, AiSidebar)).toBeUndefined()
  })

  it('renders the AI drawer only in run mode and the Tab panel only in edit mode', async () => {
    const app = setup({ role: 'engineer' })
    app.render()
    const topBar = getProps(await app.settle(), TopBar)!
    topBar.onToggleAi()
    let tree = app.render()
    expect(findElement<{ variant?: string }>(tree, (element) => element.type === AiSidebar)?.props.variant)
      .toBe('drawer')

    // 进入编辑态：AI 侧栏移入 EditorShell 的「AI 助手」Tab，不再作为抽屉叠加。
    getProps(tree, TopBar)!.onToggleEdit()
    tree = app.render()
    expect(getProps(tree, EditorShell)?.aiAvailable).toBe(true)
    // 编辑态默认落在「属性」Tab；通过 Tab 栏切到「AI 助手」后才挂载面板。
    getProps(tree, EditorShell)!.onRightPanelChange?.('ai')
    tree = app.render()
    const editor = getProps<{ rightPanel?: string; aiPanel?: ReactNode }>(
      tree, EditorShell as unknown as ComponentType<{ rightPanel?: string; aiPanel?: ReactNode }>,
    )!
    expect(editor.rightPanel).toBe('ai')
    // AI 面板作为 `aiPanel` 属性注入（EditorShell 是函数组件，不展开子树）。
    expect(findElement<{ variant?: string }>(editor.aiPanel, (element) => element.type === AiSidebar)?.props.variant)
      .toBe('panel')
    // 运行态抽屉已不再叠加。
    expect(findElement(tree, (element) => element.type === AiSidebar && element.props.variant === 'drawer'))
      .toBeUndefined()
  })

  it('closes the AI drawer when the alarm drawer opens (right-side drawers are exclusive)', async () => {
    const app = setup({ role: 'engineer' })
    app.render()
    let topBar = getProps(await app.settle(), TopBar)!
    topBar.onToggleAi()
    expect(getProps(app.render(), AiSidebar)).toBeDefined()

    topBar = getProps(app.render(), TopBar)!
    topBar.onToggleAlarmDrawer()
    const tree = app.render()
    expect(getProps(tree, TopBar)!.aiOpen).toBe(false)
    expect(getProps(tree, AiSidebar)).toBeUndefined()
  })

  it('never exposes the AI panel when the user is not signed in', async () => {
    const app = setup({ role: null })
    app.render()
    const tree = await app.settle()
    expect(getProps(tree, TopBar)!.aiAvailable).toBe(false)
    expect(getProps(tree, AiSidebar)).toBeUndefined()
  })

  it('keeps the save action undefined for ordinary manual edits', async () => {
    const app = setup({ role: 'engineer' })
    const saveScreen = vi.spyOn(apiClient, 'saveScreen').mockResolvedValue({
      screen: { ...screen, revision: 2 }, etag: '"rev2"',
    })
    app.render()
    let tree = await app.settle()

    getProps(tree, TopBar)!.onToggleEdit()
    tree = app.render()
    getProps(tree, EditorShell)!.onMetaChange({ title: '手工修改' })
    tree = app.render()
    getProps(tree, EditorShell)!.onSave()
    await app.settle()

    // 未应用 AI 提案：普通保存不带 `action`（服务端按 `screen.save` 审计）。
    expect(saveScreen).toHaveBeenCalledTimes(1)
    expect(saveScreen.mock.calls[0][2]).toMatchObject({ force: false })
    expect(saveScreen.mock.calls[0][2]?.action).toBeUndefined()
  })
})

describe('EditorShell right panel', () => {
  const baseProps = {
    screen, revision: 1, edges: [], tags: [], tagsMap: new Map(),
    editorState: { selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
    selectedNode: null, selectedEdge: null, selectedManifest: null, meta: {},
    saving: false, errorCount: 0, zoomLabel: '100%', gridVisible: false, snapEnabled: true,
    canvasHost: { current: null },
    onAddWidget: () => {}, onDropWidget: () => {}, onSave: () => {}, onUndo: () => {}, onRedo: () => {},
    onToggleGrid: () => {}, onToggleSnap: () => {}, onZoomIn: () => {}, onZoomOut: () => {},
    onZoomToFit: () => {}, onInsertText: () => {}, onDeleteSelected: () => {},
    onOpenDiagnostics: () => {}, onUpdateNode: () => {}, onUpdateEdge: () => {}, onBindTag: () => {},
    onSwapWidget: () => undefined, onMetaChange: () => {}, onNotify: () => {},
  }

  it('renders the 属性 | AI 助手 tabs only when AI is available', () => {
    const withAi = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable rightPanel="props" onRightPanelChange={() => {}}
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(withAi).toContain('role="tablist"')
    expect(withAi).toContain('>属性</button>')
    expect(withAi).toContain('AI 助手')
    // 属性页不挂载 AI 内容，避免无谓请求。
    expect(withAi).not.toContain('ai-slot')
    expect(withAi).toContain('data-panel="props"')

    const withoutAi = renderToStaticMarkup(<EditorShell {...baseProps} />)
    expect(withoutAi).not.toContain('role="tablist"')
    expect(withoutAi).toContain('属性检查器')
  })

  it('mounts the AI panel and widens the right column to 380px when the AI tab is active', () => {
    const markup = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable rightPanel="ai" onRightPanelChange={() => {}}
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(markup).toContain('data-panel="ai"')
    expect(markup).toContain('ai-slot')
    expect(markup).toContain('aria-selected="true"')
  })

  it('falls back to the property panel when AI becomes unavailable while the AI tab is active', () => {
    const markup = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable={false} rightPanel="ai" onRightPanelChange={() => {}}
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(markup).toContain('data-panel="props"')
    expect(markup).not.toContain('ai-slot')
    expect(markup).toContain('属性检查器')
  })
})
