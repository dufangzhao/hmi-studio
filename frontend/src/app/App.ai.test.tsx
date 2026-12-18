import type { ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AiChatResponse, AiConfigView, AuthMeResponse, AuthUser, DataSourceMode, HmiRole,
  ProjectResponse, ScreenJson, ScreenProposal, ScreenVersion, TagsJson, TagsProposal,
} from '../contracts'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import * as selectInteraction from '../components/selectInteraction'
import { EditorShell } from '../editor/EditorShell'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiSidebar } from '../ai/AiSidebar'
import type { AiPendingAttachment } from '../ai/attachments'
import { AiSettingsModal } from '../ai/AiSettingsModal'
import { screenBaselineSignature } from '../ai/proposalBaseline'
import { TagManager } from '../tags/TagManager'
import App from './App'
import { FaceplateHost } from './FaceplateHost'
import { RunQuickActionBar } from './RunQuickActionBar'
import { TagManagementDialog } from './TagManagementDialog'
import { ConfirmDialog } from './confirm'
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
  dataSourceMode?: DataSourceMode
  liveControlEnabled?: boolean
  readonly?: boolean
  mountCanvas?: (props: HmiCanvasProps) => Partial<HmiCanvasHandle>
  extraScreen?: ScreenJson
  intercept?: (url: string, init: RequestInit) => Response | Promise<Response> | undefined
} = {}) {
  let role = options.role === undefined ? 'engineer' : options.role
  let tagsEtag = '"tags-1"'
  const mode = options.mode ?? 'dev'
  // 每个 setup 使用独立 hook 渲染器：`App` 的 `useMemo` 会缓存 URL 解析结果，
  // 共享渲染器会让第二个实例沿用第一个实例的 embed/查询参数。
  renderer = createHookRenderer()
  const screens = options.extraScreen
    ? [...project.project.screens, {
      id: options.extraScreen.id, title: options.extraScreen.title,
      file: `screens/${options.extraScreen.id}.json`,
    }]
    : project.project.screens
  const browser = Object.assign(new EventTarget(), {
    location: { search: options.embed ? '?mode=embed&readonly=1' : options.readonly ? '?readonly=1' : '' },
  })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const intercepted = options.intercept?.(url, init)
    if (intercepted !== undefined) return intercepted
    const user = () => role === null ? null : { id: 1, username: role, role }
    if (url === '/api/auth/me') return Response.json({ authenticated: role !== null, user: user() })
    if (url === '/api/project') return Response.json({
      ...project, mode, liveControlEnabled: options.liveControlEnabled,
      project: { ...project.project, screens, dataSourceMode: options.dataSourceMode ?? 'simulator' },
    })
    if (url === '/api/auth/logout') { role = null; return new Response(null, { status: 204 }) }
    if (url === '/api/tags') {
      return Response.json({ devices: [], tags: [], values: {} }, { headers: { ETag: tagsEtag } })
    }
    if (url === '/api/screens/main') return Response.json(screen, { headers: { ETag: '"rev1"' } })
    if (options.extraScreen && url === `/api/screens/${options.extraScreen.id}`) {
      return Response.json(options.extraScreen, { headers: { ETag: '"rev-aux"' } })
    }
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
    render, settle, browser, fetch, emitReload, setRole: (next: HmiRole | null) => { role = next },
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

describe('canvas commands', () => {
  it('uses the same commands from the toolbar and keyboard and keeps other input local', async () => {
    const runCommand = vi.fn<HmiCanvasHandle['runCommand']>()
    const app = setup({ mountCanvas: () => ({ exportScreen: () => screen, runCommand }) })
    const press = (key: string, modifiers: Partial<KeyboardEvent> = {}, target?: object) => {
      const event = keydown(key, modifiers, target)
      app.browser.dispatchEvent(event)
      return event.defaultPrevented
    }
    app.render()
    const top = getProps(await app.settle(), TopBar)!
    expect(press('v')).toBe(false)
    top.onToggleEdit()
    const editor = getProps(app.render(), EditorShell)!
    for (const key of ['a', 'C', 'x', 'v', 'd']) expect(press(key)).toBe(true)
    expect(press('V', { ctrlKey: false, metaKey: true })).toBe(true)
    expect(press('g')).toBe(true)
    expect(press('G', { shiftKey: true })).toBe(true)
    expect(press('g', { ctrlKey: false, metaKey: true })).toBe(true)
    for (const key of ['Escape', 'Delete', 'Backspace']) expect(press(key, { ctrlKey: false })).toBe(true)
    editor.onCommand('duplicate')
    expect(runCommand.mock.calls.flat()).toEqual([
      'selectAll', 'copy', 'cut', 'paste', 'duplicate', 'paste', 'group', 'ungroup', 'group',
      'clear', 'delete', 'delete', 'duplicate',
    ])
    runCommand.mockClear()
    for (const selector of ['input', 'select', 'textarea', 'aside', '[role="textbox"]', '[role="dialog"]']) {
      const field = { closest: (match: string) => match.includes(selector) ? {} : null }
      for (const key of ['a', 'c', 'x', 'v', 'd', 'g']) expect(press(key, {}, field)).toBe(false)
      expect(press('G', { shiftKey: true }, field)).toBe(false)
      expect(press('Delete', { ctrlKey: false }, field)).toBe(false)
    }
    expect(press('c', {}, { isContentEditable: true })).toBe(false)
    expect(press('d', { isComposing: true })).toBe(false)
    expect(press('x', { keyCode: 229 })).toBe(false)
    expect(press('d', { altKey: true })).toBe(false)
    expect(press('v', { repeat: true })).toBe(true)
    vi.mocked(document.querySelector).mockReturnValueOnce({} as Element)
    expect(press('v')).toBe(false)
    Object.assign(app.browser, { getSelection: () => ({ isCollapsed: false }) })
    expect(press('c')).toBe(false)
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('routes layout and variable actions only to the active editable canvas and reports rejections', async () => {
    const batchEdit = vi.fn<HmiCanvasHandle['batchEdit']>().mockReturnValueOnce('不能改变尺寸。')
    const addVariable = vi.fn<HmiCanvasHandle['addVariable']>().mockReturnValueOnce('变量不可读取。')
    const runCommand = vi.fn<HmiCanvasHandle['runCommand']>()
    const app = setup({ mountCanvas: () => ({
      exportScreen: () => screen, batchEdit, addVariable, runCommand, clearSelection: vi.fn(),
    }) })
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    const tree = app.render()
    const editor = getProps(tree, EditorShell)!
    function apply(shell: typeof editor) {
      shell.onCommand('alignCenter')
      shell.onBatchEdit!({ dx: 20, height: 10 })
      shell.onAddVariable!(' T1 ', { x: 190, y: 280 })
      shell.onAddVariable!('B1')
    }
    apply(editor)
    expect(notify).toHaveBeenCalledWith('不能改变尺寸。', 'warn')
    expect(notify).toHaveBeenCalledWith('变量不可读取。', 'warn')
    vi.mocked(document.querySelector).mockReturnValue({} as Element)
    apply(editor)
    vi.mocked(document.querySelector).mockReturnValue(null)
    getProps(tree, TopBar)!.onToggleAi()
    getProps(getProps(app.render(), EditorShell)!.aiPanel, AiSidebar)!.onTogglePick!()
    apply(getProps(app.render(), EditorShell)!)
    vi.spyOn(apiClient, 'login').mockResolvedValueOnce({ user: { id: 1, username: 'engineer', role: 'engineer' } })
    await authStore.login('engineer', 'test')
    apply(editor)
    expect(runCommand.mock.calls).toEqual([['alignCenter']])
    expect(batchEdit.mock.calls).toEqual([[{ dx: 20, height: 10 }]])
    expect(addVariable.mock.calls).toEqual([[' T1 ', { x: 190, y: 280 }], ['B1', undefined]])
  })

  it('blocks commands while picking, rejects stale handlers after login and reports refused cuts', async () => {
    const runCommand = vi.fn<HmiCanvasHandle['runCommand']>().mockReturnValueOnce('有连线通向选区外。')
    const app = setup({ mountCanvas: () => ({ exportScreen: () => screen, runCommand, clearSelection: vi.fn() }) })
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    const tree = app.render()
    const oldSession = getProps(tree, HmiCanvas)!.sessionVersion
    const editor = getProps(tree, EditorShell)!
    editor.onCommand('cut')
    expect(notify).toHaveBeenCalledWith('有连线通向选区外。', 'warn')
    getProps(tree, TopBar)!.onToggleAi()
    getProps(getProps(app.render(), EditorShell)!.aiPanel, AiSidebar)!.onTogglePick!()
    getProps(app.render(), EditorShell)!.onCommand('paste')
    for (const key of ['a', 'c', 'x', 'v', 'd']) app.browser.dispatchEvent(keydown(key))
    app.browser.dispatchEvent(keydown('Backspace', { ctrlKey: false }))
    vi.spyOn(apiClient, 'login').mockResolvedValueOnce({ user: { id: 1, username: 'engineer', role: 'engineer' } })
    await authStore.login('engineer', 'test')
    editor.onCommand('paste')
    expect(getProps(app.render(), HmiCanvas)!.sessionVersion).not.toBe(oldSession)
    expect(runCommand.mock.calls.flat()).toEqual(['cut'])
  })
})

describe('point catalog entry and lifecycle', () => {
  const catalog: TagsJson = {
    schemaVersion: '1.0', devices: [{ id: 'sim', enabled: true, protocol: 'simulator' }],
    tags: [{ id: 'temp', dataType: 'float32', name: '温度', deviceId: 'sim', access: 'ro', initialValue: 0 }],
  }
  const sendTags = (etag: string, data = catalog) => Response.json({ ...data, values: {
    temp: { id: 'temp', value: 88, quality: 'simulated', tsMs: 1 },
  } }, { headers: { ETag: etag } })
  const readWindow = (app: ReturnType<typeof setup>) => getProps(app.render(), TagManagementDialog)
  const settleCalls = () => new Promise<void>((resolve) => setImmediate(resolve))
  const drawWindow = (child: ReturnType<typeof createHookRenderer>, app: ReturnType<typeof setup>) => {
    const props = readWindow(app)!
    return child.render(() => TagManagementDialog(props))
  }
  const editorAi = (shell: ReactNode) => getProps(getProps(shell, EditorShell)?.aiPanel, AiSidebar)

  it('guards variable drops through confirmation, including an observed catalog update before the new GET', async () => {
    const variableDropAt = vi.fn<HmiCanvasHandle['variableDropAt']>().mockReturnValue({ tone: 'create', message: '新建' })
    const bindVariable = vi.fn<HmiCanvasHandle['bindVariable']>().mockReturnValue({ ok: true, message: '已绑定温度' })
    const handle = { variableDropAt, bindVariable, exportScreen: vi.fn(() => screen), clearSelection: vi.fn() }
    let reads = 0
    let finish!: (response: Response) => void
    const app = setup({
      mountCanvas: () => handle,
      intercept: (url) => {
        if (url === '/api/tags') return ++reads === 1 ? sendTags('"v1"') : new Promise((resolve) => { finish = resolve })
      },
    })
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    const tree = app.render()
    const editor = getProps(tree, EditorShell)!
    const target = { tag: editor.tagsMap.get('temp')! } as Parameters<HmiCanvasHandle['bindVariable']>[0]
    handle.exportScreen.mockClear() // Entering edit mode takes its own snapshot.
    const drag = editor.onBeginVariableDrag!('temp')!
    const client = { x: 310, y: 250 }
    expect(drag.inspect(client)?.tone).toBe('create')
    expect(variableDropAt).toHaveBeenCalledWith('temp', client)
    expect(handle.exportScreen).not.toHaveBeenCalled()
    vi.mocked(document.querySelector).mockReturnValueOnce({} as Element)
    drag.bind(target, 'value')
    expect(bindVariable).not.toHaveBeenCalled()
    drag.bind(target, 'value')
    expect(bindVariable).toHaveBeenCalledExactlyOnceWith(target, 'value')
    expect(notify).toHaveBeenCalledWith('已绑定温度', 'success')

    const stale = editor.onBeginVariableDrag!('temp')!
    getProps(tree, HmiCanvas)!.onDraftMutation!(editor.screen)
    expect(stale.inspect(client)?.tone).toBe('reject')
    stale.bind(target, 'value')
    const prior = editor.onBeginVariableDrag!('temp')!
    app.reloadTags('v2')
    prior.bind(target, 'value')
    expect(getProps(app.render(), EditorShell)!.onBeginVariableDrag!('temp')).toBeUndefined()
    finish(sendTags('"v2"'))
    const next = getProps(await app.settle(), EditorShell)!.onBeginVariableDrag!('temp')!
    expect(next.inspect(client)?.tone).toBe('create')
    vi.spyOn(apiClient, 'login').mockResolvedValueOnce({ user: { id: 1, username: 'engineer', role: 'engineer' } })
    await authStore.login('engineer', 'test')
    next.bind(target, 'value')
    expect(bindVariable).toHaveBeenCalledTimes(1)
    expect(app.fetch.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false)
  })

  it.each([
    [{ role: 'engineer' }, true], [{ role: 'admin' }, true], [{ role: 'operator' }, false],
    [{ role: 'viewer' }, false], [{ role: null }, false], [{ mode: 'production' }, false],
    [{ readonly: true }, false], [{ embed: true }, false],
  ] satisfies Array<[Parameters<typeof setup>[0], boolean]>)('gates the top bar entry for %j', async (options, visible) => {
    const app = setup(options)
    app.render()
    const bar = getProps(await app.settle(), TopBar)
    const markup = bar ? renderToStaticMarkup(<TopBar {...bar} />) : ''
    expect(markup).not.toContain(' title=')
    expect(markup.includes('aria-label="点表管理"')).toBe(visible)
    if (visible) {
      bar!.onToggleEdit()
      const editingBar = getProps(app.render(), TopBar)!
      expect(editingBar.editing).toBe(true)
      expect(editingBar.onOpenTagManager).toBeTypeOf('function')
    }
  })

  it('cancels the initial load, retries after an error and opens only the new catalog', async () => {
    const child = createHookRenderer()
    let finishOld!: (response: Response) => void
    const old = new Promise<Response>((resolve) => { finishOld = resolve })
    let loads = 0
    let oldSignal: AbortSignal | null | undefined
    const app = setup({ intercept: (url, init) => {
      if (url !== '/api/tags' || !init.signal) return undefined
      loads += 1
      if (loads === 1) { oldSignal = init.signal; return old }
      if (loads === 2) return new Response(null, { status: 500 })
      return sendTags('"fresh"')
    } })
    const renderDialog = () => drawWindow(child, app)
    app.render()
    const open = getProps(await app.settle(), TopBar)!.onOpenTagManager!
    try {
      open()
      expect(renderDialog().props.error).toBeNull()
      renderDialog().props.onClose()
      expect(oldSignal?.aborted).toBe(true)
      expect(readWindow(app)).toBeUndefined()
      child.unmount()

      open()
      renderDialog()
      finishOld(sendTags('"former-window"'))
      await settleCalls()
      const failed = renderDialog()
      expect(failed.props.error).toContain('500')
      failed.props.onRetry()
      expect(renderDialog().props.error).toBeNull()
      await settleCalls()
      expect(getProps(renderDialog(), TagManager)?.initial.etag).toBe('"fresh"')
    } finally {
      child.unmount()
    }
  })

  it.each(['new login', 'downgrade', 'expiry', 'unmount'] as const)(
    'aborts every open request and discards late data on %s', async (endSession) => {
      const child = createHookRenderer()
      const pending: Array<{ signal?: AbortSignal | null; finish: (response: Response) => void }> = []
      const app = setup({ intercept: (url, init) => {
        if (url === '/api/auth/login') {
          return Response.json({ user: { id: 1, username: 'engineer', role: 'engineer' } })
        }
        if (url === '/api/devices/status' || url.startsWith('/api/tags') && (url !== '/api/tags' || init.method === 'PUT')) {
          return new Promise<Response>((finish) => pending.push({ signal: init.signal, finish }))
        }
        return url === '/api/tags' ? sendTags('"original"') : undefined
      } })
      app.render()
      getProps(await app.settle(), TopBar)!.onOpenTagManager!()
      const window = readWindow(app)!
      try {
        child.render(() => TagManagementDialog(window))
        await settleCalls()
        const manager = getProps(child.render(() => TagManagementDialog(window)), TagManager)!
        const local = new AbortController().signal
        const results = [manager.parseFile(new File(['xml'], 'points.xml'), 0, 'auto', local),
          manager.exportFile({ groupName: 'Demo', variables: [{ name: 'Run', dataType: 'bool' }] }, local),
          manager.getRefs('temp'), manager.validate(catalog, local), manager.onSave(catalog, '"original"', local),
          manager.readDeviceStatus(local),
        ].map((task) => task.catch((cause: unknown) => cause))
        expect(pending).toHaveLength(6)
        if (endSession === 'new login') await authStore.login('engineer', 'test')
        if (endSession === 'downgrade') { app.setRole('viewer'); await authStore.refresh() }
        if (endSession === 'expiry') TestSocket.instances.at(-1)!.close(1008)
        if (endSession === 'unmount') renderer.unmount()
        expect(window.signal.aborted).toBe(true)
        expect(pending.every(({ signal }) => signal?.aborted)).toBe(true)
        if (endSession !== 'unmount') expect(readWindow(app)).toBeUndefined()
        for (const { finish } of pending) finish(Response.json(catalog, { headers: { ETag: '"late"' } }))
        for (const result of await Promise.all(results)) expect(result).toMatchObject({ name: 'AbortError' })
        if (endSession === 'new login') {
          child.unmount()
          getProps(app.render(), TopBar)!.onOpenTagManager!()
          drawWindow(child, app)
          await settleCalls()
          const reopened = getProps(drawWindow(child, app), TagManager)
          expect(reopened?.initial.etag).toBe('"original"')
        }
      } finally {
        child.unmount()
      }
    },
  )

  it.each([401, 403])('closes point management on a status request HTTP %i without saving changes', async (status) => {
    const child = createHookRenderer()
    const app = setup({ intercept: (url) => {
      if (url === '/api/devices/status') return new Response(null, { status })
      if (url === '/api/tags') return sendTags('"original"')
    } })
    app.render()
    getProps(await app.settle(), TopBar)!.onOpenTagManager!()
    const opened = readWindow(app)!
    try {
      drawWindow(child, app)
      await settleCalls()
      const manager = getProps(drawWindow(child, app), TagManager)!
      await expect(manager.readDeviceStatus(new AbortController().signal)).rejects.toMatchObject(
        status === 401 ? { name: 'AbortError' } : { status: 403 },
      )
      expect(opened.signal.aborted).toBe(true)
      expect(readWindow(app)).toBeUndefined()
      expect(app.fetch.mock.calls.some(([, options]) => options.method === 'PUT')).toBe(false)
    } finally {
      child.unmount()
    }
  })

  it.each([
    ['simulator', undefined, false],
    ['live', undefined, true],
    ['live', false, true],
    ['live', true, false],
  ] as const)(
    'keeps live readonly until liveControlEnabled === true (%s, %s → readonly %s)',
    async (dataSourceMode, liveControlEnabled, readonly) => {
      const app = setup({ dataSourceMode, liveControlEnabled })
      app.render()
      const shell = await app.settle()
      expect(getProps(shell, FaceplateHost)?.readonly).toBe(readonly)
      expect(getProps(shell, RunQuickActionBar)?.readonly).toBe(readonly)
      const toolbar = getProps(shell, TopBar)!
      expect(toolbar.onOpenTagManager).toBeTypeOf('function')
      expect(renderToStaticMarkup(<TopBar {...toolbar} />)).not.toContain('现场只读')
    },
  )

  it('reads the latest real draft, preserves editor shortcuts and never treats HTTP values as telemetry', async () => {
    const child = createHookRenderer()
    const undo = vi.fn(), redo = vi.fn(), flushLabelEditor = vi.fn(() => true)
    const node = { id: 'meter', widgetId: 'numeric-display', props: {}, tagBindings: { value: 'temp' },
      x: 0, y: 0, width: 100, height: 30 }
    let live = screen
    const worksheetError = { code: 'INVALID_TAG_CELL', sheets: ['说明', '点表'], sheetIndex: 0, message: '说明页 B2 有错误值' }
    const app = setup({
      mountCanvas: () => ({ exportScreen: () => live, undo, redo, flushLabelEditor }),
      intercept: (url) => {
        if (url === '/api/tags') return sendTags('"original"')
        if (url === '/api/tags/validate') return Response.json({ valid: true, diagnostics: [], errorCount: 0, warningCount: 0 })
        if (url === '/api/tags/import/parse') return Response.json(worksheetError, { status: 400 })
        if (url === '/api/tags/temp/refs') return Response.json({ tagId: 'temp', nodeRefs: [], alarmConfigured: false, alarmEnabled: false })
      },
    })
    const manager = () => getProps(drawWindow(child, app), TagManager)
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    const edit = getProps(app.render(), EditorShell)!
    edit.onMetaChange({ title: '未保存标题' })
    getProps(app.render(), TopBar)!.onToggleAi()
    editorAi(app.render())!.onDraftChange!('未发送问题')
    const canvas = getProps(app.render(), HmiCanvas)!
    canvas.onEditorStateChange!({ selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: true, canRedo: true },
      { ...screen, nodes: [node] }, canvas.screen)
    getProps(app.render(), TopBar)!.onOpenTagManager!()
    try {
      manager()
      await settleCalls()
      expect(manager()?.values).toEqual({})
      const socket = TestSocket.instances.at(-1)!
      socket.open()
      realtimeStore.applyFrame({ type: 'tag_snapshot', tsMs: 2, payload: { values: {
        temp: { id: 'temp', value: 0, quality: 'simulated', tsMs: 2 },
      } } })
      const opened = manager()!
      expect(opened.values.temp.value).toBe(0)
      expect(opened.draftScreen?.nodes).toEqual([node])
      live = { ...screen, nodes: [{ ...node, id: 'latest' }] }
      const local = new AbortController().signal
      await opened.validate(catalog, local)
      const validation = app.fetch.mock.calls.find(([url]) => url === '/api/tags/validate')![1]
      expect(JSON.parse(String(validation.body))).toEqual({ catalog, draftScreen: { ...live, title: '未保存标题' } })
      live = { ...screen, id: 'wrong' }
      await expect(opened.validate(catalog, local)).rejects.toThrow('无法读取当前画面草稿')
      expect(app.fetch.mock.calls.filter(([url]) => url === '/api/tags/validate')).toHaveLength(1)
      const file = new File(['test'], 'point.xlsx')
      const failure = await opened.parseFile(file, 0, 'auto', local).catch((cause: unknown) => cause)
      expect(failure).toBeInstanceOf(HmiApiError)
      expect(failure).toMatchObject({ status: 400, detail: worksheetError })
      await expect(opened.getRefs('temp')).resolves.toMatchObject({ tagId: 'temp' })
      for (const key of ['s', 'z', 'y']) app.browser.dispatchEvent(keydown(key))
      expect(flushLabelEditor).not.toHaveBeenCalled()
      expect(undo).not.toHaveBeenCalled()
      expect(redo).not.toHaveBeenCalled()
      socket.close()
      expect(manager()?.values).toEqual({})
      const shell = app.render()
      expect(getProps(shell, EditorShell)?.editorState).toMatchObject({ dirty: true, canUndo: true, canRedo: true })
      expect(editorAi(shell)?.draft).toBe('未发送问题')
      expect(app.fetch.mock.calls.some(([url, init]) => url === '/api/ai/chat' || url === '/api/commands/write' ||
        url.startsWith('/api/screens/') && init.method === 'PUT')).toBe(false)
    } finally {
      child.unmount()
    }
  })

  it('publishes the saved catalog without a following GET and keeps newer observations out of the save response', async () => {
    const child = createHookRenderer()
    let version = '"before"'
    let finishOldGet!: (response: Response) => void
    let finishPut!: (response: Response) => void
    let delayRead = false
    const manual = { ...catalog, tags: [{ ...catalog.tags[0], name: '已保存' }] }
    const newer = { ...catalog, tags: [{ ...catalog.tags[0], name: '另一会话' }] }
    const app = setup({ intercept: (url, init) => {
      if (url !== '/api/tags') return undefined
      if (init.method === 'PUT') return new Promise<Response>((resolve) => { finishPut = resolve })
      if (delayRead) return new Promise<Response>((resolve) => { finishOldGet = resolve })
      return sendTags(version, version === '"external"' ? newer : catalog)
    } })
    const manager = () => getProps(drawWindow(child, app), TagManager)!
    app.render()
    const toolbar = getProps(await app.settle(), TopBar)!
    toolbar.onToggleEdit()
    getProps(app.render(), TopBar)!.onToggleAi()
    getProps(app.render(), TopBar)!.onOpenTagManager!()
    try {
      manager()
      await settleCalls()
      const first = manager()
      delayRead = true
      app.emitReload({ scope: 'tags', etag: 'before' })
      const signal = new AbortController().signal
      const result = first.onSave(manual, first.initial.etag, signal)
      finishPut(Response.json(manual, { headers: { ETag: '"saved"' } }))
      expect((await result).etag).toBe('"saved"')
      finishOldGet(sendTags('"before"'))
      await settleCalls()
      let shell = app.render()
      expect(getProps(shell, EditorShell)?.tags).toEqual(manual.tags)
      expect(editorAi(shell)?.tagsEtag).toBe('"saved"')
      expect(app.fetch.mock.calls.filter(([url, init]) => url === '/api/tags' && !init.method)).toHaveLength(3)

      delayRead = false
      const second = manager().onSave(manual, '"saved"', signal)
      version = '"external"'
      app.emitReload({ scope: 'tags', etag: 'external' })
      await settleCalls()
      finishPut(Response.json(manual, { headers: { ETag: '"saved-again"' } }))
      expect(await second).toMatchObject({ etag: '"saved-again"', tags: { tags: manual.tags } })
      shell = app.render()
      expect(getProps(shell, EditorShell)?.tags).toEqual(newer.tags)
      expect(editorAi(shell)?.tagsEtag).toBe('"external"')
      expect(manager().initial.etag).toBe('"before"') // External refresh never replaces the manager's initial snapshot.
      expect(app.fetch.mock.calls.some(([url]) => url === '/api/ai/chat')).toBe(false)
      const writes = app.fetch.mock.calls.filter(([url, init]) => url === '/api/tags' && init.method === 'PUT')
      expect(writes.map(([, init]) => new Headers(init.headers).get('If-Match'))).toEqual(['"before"', '"saved"'])
      expect(writes.every(([, init]) => !new Headers(init.headers).has('X-Hmi-Action'))).toBe(true)
    } finally {
      child.unmount()
    }
  })
})

describe('label editing in the editor', () => {
  it('switches from AI to label properties and forwards the owning node and clear action', async () => {
    const clearLabelSelection = vi.fn()
    const app = setup({ mountCanvas: ({ screen }) => ({ clearLabelSelection, exportScreen: () => screen }) })
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    getProps(app.render(), TopBar)!.onToggleAi()
    const canvas = getProps(app.render(), HmiCanvas)!
    const node = { id: 'device', widgetId: 'equipment-image', props: {}, tagBindings: {}, x: 0, y: 0, width: 80, height: 80 }
    canvas.onEditorStateChange!(
      { selectedNodeId: node.id, selectedLabelKey: 'label', selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
      { ...canvas.screen, nodes: [node] }, canvas.screen,
    )
    const editor = getProps(app.render(), EditorShell)!
    expect(editor.rightPanel).toBe('props')
    expect(editor.editorState.selectedLabelKey).toBe('label')
    expect(editor.selectedNode).toEqual(node)
    clearLabelSelection.mockClear()
    editor.onClearLabelSelection!()
    expect(clearLabelSelection).toHaveBeenCalledOnce()
  })

  it('confirms inline text before Ctrl+S exports the draft and waits during composition', async () => {
    let composing = true
    let title = screen.title
    const flushLabelEditor = vi.fn(() => {
      if (composing) return false
      title = '已确认的新文字'
      return true
    })
    const app = setup({ mountCanvas: ({ screen }) => ({
      flushLabelEditor, getUnsavedAiTxId: () => 0, exportScreen: () => ({ ...screen, nodes: [
        { id: 'note', widgetId: 'text-label', props: { text: title }, tagBindings: {}, x: 0, y: 0, width: 120, height: 28 },
      ] }),
    }) })
    const saveScreen = vi.spyOn(apiClient, 'saveScreen').mockImplementation(async (draft) => ({
      screen: { ...draft, revision: 2 }, etag: '"rev2"',
    }))
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    app.render()
    app.browser.dispatchEvent(keydown('s', { isComposing: true }))
    expect(flushLabelEditor).not.toHaveBeenCalled()
    app.browser.dispatchEvent(keydown('s'))
    expect(flushLabelEditor).toHaveBeenCalledOnce()
    expect(saveScreen).not.toHaveBeenCalled()

    composing = false
    app.browser.dispatchEvent(keydown('s'))
    await app.settle()
    expect(saveScreen).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ nodes: [expect.objectContaining({ props: { text: '已确认的新文字' } })] }),
      '"rev1"', { force: false, action: undefined },
    )
  })
})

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
    const tree = await app.settle()
    expect(getProps(tree, EditorShell)).toMatchObject({ rightPanel: 'props', aiPanel: null })
    getProps(tree, TopBar)!.onToggleAi()
    const panel = getProps(getProps(app.render(), EditorShell)!.aiPanel, AiSidebar)!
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
    getProps(app.render(), TopBar)!.onToggleAi()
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
    const tree = await app.settle()
    const editor = getProps(tree, EditorShell)!
    expect(editor.rightPanel).toBe('props')
    expect(editor.aiPanel).toBeNull()
    expect(editor.meta).toEqual({ title: 'AI 新标题', themeOverride: 'control-dark' })
    expect(applyScreenSnapshot).toHaveBeenCalledTimes(1)
    getProps(tree, TopBar)!.onToggleAi()
    const reopened = getProps(app.render(), EditorShell)!
    expect(reopened.rightPanel).toBe('ai')
    expect(reopened.meta).toEqual(editor.meta)
    expect(getProps(reopened.aiPanel, AiSidebar)!.applyStates?.['turn:screen']).toEqual({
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
    getProps(app.render(), TopBar)!.onToggleAi()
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
      onKeyDown: (event: { key: string; preventDefault: () => void }) => void
    }>(tree, (element) => element.type === 'textarea')!.props
    textarea(renderPanel()).onChange({ target: { value: '等待旧会话回复' } })
    textarea(renderPanel()).onKeyDown({ key: 'Enter', preventDefault: vi.fn() })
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

  it('starts editing on properties even when entering from an open AI drawer', async () => {
    const app = setup({ role: 'engineer' })
    app.render()
    const topBar = getProps(await app.settle(), TopBar)!
    topBar.onToggleAi()
    let tree = app.render()
    expect(findElement<{ variant?: string }>(tree, (element) => element.type === AiSidebar)?.props.variant)
      .toBe('drawer')

    getProps(tree, TopBar)!.onToggleEdit()
    tree = app.render()
    expect(getProps(tree, EditorShell)?.rightPanel).toBe('props')
    expect(getProps(tree, TopBar)?.aiOpen).toBe(false)
    getProps(tree, TopBar)!.onToggleAi()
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

describe('exit editing', () => {
  async function dirtyEditor(options: Parameters<typeof setup>[0] = {}) {
    const app = setup(options)
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: '本地草稿' })
    getProps(app.render(), TopBar)!.onToggleEdit()
    const dialog = createHookRenderer()
    const draw = () => {
      const props = getProps(app.render(), ConfirmDialog)!
      return dialog.render(() => ConfirmDialog(props))
    }
    const saveAndExit = () => buttonByText(draw(), '保存并退出编辑')!.props.onClick!()
    return { app, dialog, draw, saveAndExit }
  }

  it('exits immediately when clean without a dialog or save', async () => {
    const app = setup()
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    expect(getProps(app.render(), TopBar)!.editing).toBe(true)
    getProps(app.render(), TopBar)!.onToggleEdit()
    expect(getProps(app.render(), TopBar)!.editing).toBe(false)
    expect(getProps(app.render(), ConfirmDialog)).toBeUndefined()
    expect(app.fetch.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false)
  })

  it('keeps editing on cancel and discards only when explicitly requested', async () => {
    const { app, draw, dialog } = await dirtyEditor()
    buttonByText(draw(), '继续编辑')!.props.onClick!()
    expect(getProps(app.render(), ConfirmDialog)).toBeUndefined()
    expect(getProps(app.render(), EditorShell)?.meta.title).toBe('本地草稿')
    getProps(app.render(), TopBar)!.onToggleEdit()
    buttonByText(draw(), '放弃修改')!.props.onClick!()
    expect(getProps(app.render(), TopBar)!.editing).toBe(false)
    expect(app.fetch.mock.calls.some(([, init]) => init.method === 'PUT')).toBe(false)
    dialog.unmount()
  })

  it('returns to run only after the server accepts the save, blocking double clicks, Esc and backdrop', async () => {
    let finish!: (next: ScreenVersion) => void
    const save = vi.spyOn(apiClient, 'saveScreen').mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    const { app, dialog, draw, saveAndExit } = await dirtyEditor()
    const before = draw()
    const pending = saveAndExit()
    buttonByText(before, '保存并退出编辑')!.props.onClick!()
    buttonByText(before, '放弃修改')!.props.onClick!()
    buttonByText(before, '继续编辑')!.props.onClick!()
    app.browser.dispatchEvent(keydown('Escape'))
    const busy = draw()
    const backdrop = {}
    busy.props.onMouseDown({ target: backdrop, currentTarget: backdrop })
    for (const label of ['继续编辑', '放弃修改', '保存并退出编辑']) {
      expect(buttonByText(busy, label)?.props.disabled).toBe(true)
    }
    expect(getProps(app.render(), ConfirmDialog)).toBeDefined()
    expect(getProps(app.render(), TopBar)!.editing).toBe(true)
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: '本地草稿' }), '"rev1"', { force: false, action: undefined },
    )
    finish({ screen: { ...screen, title: '本地草稿', revision: 2 }, etag: '"rev2"' })
    await pending
    const tree = await app.settle()
    expect(getProps(tree, ConfirmDialog)).toBeUndefined()
    expect(getProps(tree, TopBar)!.editing).toBe(false)
    expect(getProps(tree, HmiCanvas)?.screen.title).toBe('本地草稿')
    dialog.unmount()
  })

  it.each(['validation', 'network', 'conflict', 'new edits'])('closes the dialog but keeps the draft on %s', async (reason) => {
    const { app, dialog, saveAndExit } = await dirtyEditor({
      mountCanvas: () => ({
        exportScreen: () => screen, flushLabelEditor: () => reason !== 'validation', getUnsavedAiTxId: () => 0,
      }),
      intercept: (url, init) => {
        if (url !== '/api/screens/main' || init.method !== 'PUT') return
        if (reason === 'network') throw new Error('保存网络中断')
        if (reason === 'conflict') return Response.json({
          code: 'CONFLICT', currentRevision: 2, message: '磁盘已更新',
        }, { status: 409 })
        return Response.json({ ...screen, title: '本地草稿', revision: 2 }, { headers: { ETag: '"rev2"' } })
      },
    })
    const pending = saveAndExit()
    if (reason === 'new edits') getProps(app.render(), EditorShell)!.onMetaChange({ title: '更新的草稿' })
    await pending
    const tree = await app.settle()
    expect(getProps(tree, ConfirmDialog)).toBeUndefined()
    expect(getProps(tree, TopBar)!.editing).toBe(true)
    const editor = getProps(tree, EditorShell)!
    expect(editor.meta.title).toBe(reason === 'new edits' ? '更新的草稿' : '本地草稿')
    expect(editor.editorState.dirty).toBe(true)
    expect(app.fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(reason === 'validation' ? 0 : 1)
    if (reason === 'conflict') expect(JSON.stringify(editor.overlays)).toContain('磁盘已更新')
    if (reason === 'new edits') expect(editor.revision).toBe(2)
    dialog.unmount()
  })
})

describe('EditorShell right panel', () => {
  const baseProps = {
    screen, revision: 1, edges: [], tags: [], tagsMap: new Map(),
    editorState: { selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
    selectedNode: null, selectedEdge: null, selectedManifest: null, meta: {},
    saving: false, zoomLabel: '100%', gridVisible: false, snapEnabled: true,
    canvasHost: { current: null },
    onAddWidget: () => {}, onDropWidget: () => {}, onSave: () => {}, onUndo: () => {}, onRedo: () => {},
    onToggleGrid: () => {}, onToggleSnap: () => {}, onZoomIn: () => {}, onZoomOut: () => {},
    onZoomToFit: () => {}, onInsertText: () => {}, onCommand: () => {},
    onUpdateNode: () => {}, onUpdateEdge: () => {}, onBindTag: () => {},
    onSwapWidget: () => undefined, onMetaChange: () => {}, onNotify: () => {},
  }

  it('shows only properties by default even when AI is available', () => {
    const withAi = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable rightPanel="props"
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(withAi).not.toContain('role="tablist"')
    expect(withAi).toContain('属性检查器')
    expect(withAi).not.toContain('AI 助手')
    // 属性页不挂载 AI 内容，避免无谓请求。
    expect(withAi).not.toContain('ai-slot')
    expect(withAi).toContain('data-panel="props"')

    const withoutAi = renderToStaticMarkup(<EditorShell {...baseProps} />)
    expect(withoutAi).not.toContain('role="tablist"')
    expect(withoutAi).toContain('属性检查器')
  })

  it('mounts only the AI panel when opened from the top bar', () => {
    const markup = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable rightPanel="ai"
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(markup).toContain('data-panel="ai"')
    expect(markup).toContain('ai-slot')
    expect(markup).not.toContain('role="tablist"')
  })

  it('falls back to the property panel when AI becomes unavailable while the AI panel is active', () => {
    const markup = renderToStaticMarkup(
      <EditorShell {...baseProps} aiAvailable={false} rightPanel="ai"
        aiPanel={<div className="ai-slot" />} />,
    )
    expect(markup).toContain('data-panel="props"')
    expect(markup).not.toContain('ai-slot')
    expect(markup).toContain('属性检查器')
  })
})

describe('AI references and unsent drafts in the editor', () => {
  const chatReply: AiChatResponse = { reply: '已收到。', toolCalls: [], screenProposal: null, tagsProposal: null }
  const nodeA = {
    id: 'n-a', widgetId: 'power-source', x: 0, y: 0, width: 40, height: 40,
    props: { label: 'T01 试验电源' }, tagBindings: {},
  }
  const nodeB = {
    id: 'n-b', widgetId: 'transformer-2w', x: 40, y: 0, width: 40, height: 40,
    props: { label: 'T02 试验变' }, tagBindings: {},
  }

  const canvasProps = (tree: ReactNode) => findElement<HmiCanvasProps>(
    tree, (element) => element.type === (HmiCanvas as unknown),
  )?.props

  async function enterEditor(app: ReturnType<typeof setup>) {
    app.render()
    await app.settle()
    getProps(app.render(), TopBar)!.onToggleEdit()
    return app.settle()
  }

  function panelProps(tree: ReactNode) {
    const editor = getProps(tree, EditorShell)!
    return getProps(editor.aiPanel, AiSidebar)!
  }

  /**
   * 用独立的 hook 渲染器执行真实 `AiSidebar`，每次输入前重新从 App 取最新 props，
   * 以覆盖「发送时读取当下目标与最新草稿」的入口行为。
   */
  function panelRuntime(app: ReturnType<typeof setup>) {
    const runtime = createHookRenderer()
    return {
      render: () => {
        const props = panelProps(app.render())
        return runtime.render(() => AiSidebar(props))
      },
      unmount: () => runtime.unmount(),
    }
  }

  const composer = (tree: ReactNode) => findElement<{
    value?: string
    onChange?: (event: { target: { value: string } }) => void
  }>(tree, (element) => element.type === 'textarea')

  const sendButton = (tree: ReactNode) => findElement<{ onClick?: () => void }>(
    tree, (element) => element.type === 'button' && element.props['aria-label'] === '发送',
  )

  it('sends only explicit 1KM and 1QS picks even after ordinary selection changes to FR1', async () => {
    const requests: unknown[] = []
    let draft: ScreenJson = { ...screen, nodes: ['1KM', '1QS', 'FR1'].map((id) => ({
      ...nodeA, id, props: { label: id }, tagBindings: { active: id + '.active' },
    })) }
    const app = setup({
      mountCanvas: () => ({
        exportScreen: () => draft,
        updateNode: (id, patch) => {
          draft = { ...draft, nodes: draft.nodes.map((node) => node.id === id ? { ...node, ...patch } : node) }
        },
      }),
      intercept: (url, init) => {
        if (url !== '/api/ai/chat') return
        requests.push(JSON.parse(String(init.body)))
        return Response.json(chatReply)
      },
    })
    const ordinarySelect = (id: string) => {
      const canvas = canvasProps(app.render())!
      canvas.onEditorStateChange!({
        selectedNodeId: id, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
      }, draft, canvas.screen)
    }
    await enterEditor(app)
    ordinarySelect('1KM')
    expect(getProps(app.render(), EditorShell)!.rightPanel).toBe('props')
    getProps(app.render(), TopBar)!.onToggleAi()
    app.render()
    await app.settle()
    const panel = panelRuntime(app)
    const ask = async () => {
      composer(panel.render())!.props.onChange!({ target: { value: '解释这些元素' } })
      sendButton(panel.render())!.props.onClick!()
      await app.settle()
    }
    await ask()
    expect(requests[0]).toMatchObject({ selectedNodeIds: [], selectedNodeId: null })

    panelProps(app.render()).onTogglePick!()
    const canvas = canvasProps(app.render())!
    canvas.onToggleAiPickNode!('1KM')
    canvas.onToggleAiPickNode!('1QS')
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual(['1KM', '1QS'])
    expect(getProps(app.render(), EditorShell)!.editorState.selectedNodeId).toBe('1KM')
    expect(panelProps(app.render()).selectedNodes?.[0].slots).toEqual([
      { slot: 'active', label: '电源带电', tagId: '1KM.active' },
    ])
    vi.spyOn(selectInteraction, 'isOpenSelectTarget').mockReturnValueOnce(true)
    const menuEscape = keydown('Escape', { ctrlKey: false })
    app.browser.dispatchEvent(menuEscape)
    expect(menuEscape.defaultPrevented).toBe(false)
    expect(canvasProps(app.render())!.picking).toBe(true)
    vi.mocked(document.querySelector).mockReturnValueOnce({} as Element)
    app.browser.dispatchEvent(keydown('Escape'))
    expect(canvasProps(app.render())!.picking).toBe(true)
    app.browser.dispatchEvent(keydown('Escape'))
    expect(canvasProps(app.render())!.onToggleAiPickNode).toBeUndefined()
    ordinarySelect('FR1')
    panelProps(app.render()).onClose!()
    getProps(app.render(), EditorShell)!.onUpdateNode({ props: { label: '热继电器 FR1' } })
    getProps(app.render(), TopBar)!.onToggleAi()
    expect(requests).toHaveLength(1)
    await ask()
    expect(requests[1]).toMatchObject({ selectedNodeIds: ['1KM', '1QS'], selectedNodeId: null })
    expect(requests[1]).toMatchObject({
      currentDraftScreen: { nodes: expect.arrayContaining([expect.objectContaining({ id: 'FR1', props: { label: '热继电器 FR1' } })]) },
    })
    expect(getProps(app.render(), EditorShell)!.editorState.selectedNodeId).toBe('FR1')
    panel.unmount()
  })

  it('toggles references independently, prunes deleted nodes and hides marks when closed', async () => {
    const draft = { ...screen, nodes: [nodeA, nodeB] }
    const app = setup({ mountCanvas: () => ({ exportScreen: () => draft }) })
    getProps(await enterEditor(app), TopBar)!.onToggleAi()
    panelProps(app.render()).onTogglePick!()
    const canvas = canvasProps(app.render())!
    const pick = canvas.onToggleAiPickNode!
    pick(nodeA.id)
    pick(nodeB.id)
    pick(nodeA.id)
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([nodeB.id])
    pick(nodeA.id)
    panelProps(app.render()).onRemoveSelectedNode!(nodeB.id)
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([nodeA.id])
    pick(nodeB.id)
    panelProps(app.render()).onClearSelectedNodes!()
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([])
    pick(nodeA.id)
    pick(nodeB.id)
    const state = { selectedNodeId: nodeB.id, selectedEdgeId: null, dirty: true, canUndo: true, canRedo: false }
    canvas.onEditorStateChange!(state, { ...draft, nodes: [nodeB] }, canvas.screen)
    app.render()
    canvas.onEditorStateChange!(state, draft, canvas.screen)
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([nodeB.id])
    getProps(app.render(), EditorShell)!.onMetaChange({ title: '未保存标题' })
    panelProps(app.render()).onClose!()
    const closed = app.render()
    expect(canvasProps(closed)!.picking).toBe(false)
    expect(canvasProps(closed)!.aiPickedNodeIds).toBeUndefined()
    expect(getProps(closed, EditorShell)).toMatchObject({
      rightPanel: 'props', aiPanel: null, meta: { title: '未保存标题' }, editorState: state,
    })
    getProps(closed, TopBar)!.onToggleAi()
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([nodeB.id])
    expect(canvasProps(app.render())!.picking).toBe(false)
  })

  it('clears references and picking on a screen change even if both screens reuse a node ID', async () => {
    const draft = { ...screen, nodes: [nodeA] }
    const app = setup({ extraScreen: { ...draft, id: 'aux' }, mountCanvas: () => ({ exportScreen: () => draft }) })
    getProps(await enterEditor(app), TopBar)!.onToggleAi()
    panelProps(app.render()).onTogglePick!()
    canvasProps(app.render())!.onToggleAiPickNode!(nodeA.id)
    expect(canvasProps(app.render())!.aiPickedNodeIds).toEqual([nodeA.id])
    getProps(app.render(), TopBar)!.onSelectScreen('aux')
    await app.settle()
    expect(canvasProps(app.render())).toMatchObject({ picking: false, aiPickedNodeIds: [] })
  })

  it('keeps the exact unsent text across AI → 属性 → AI and the picker entry', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi')
    const app = setup()
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    const exact = 'EXACT_UNSENT_TEXT\n  保留行首空格与换行  '
    panelProps(tree).onDraftChange!(exact)

    // 切到属性页修改目标属性：AI 面板卸载，原文仍归当前编辑会话与画面。
    panelProps(app.render()).onClose!()
    tree = app.render()
    expect(getProps(tree, EditorShell)!.rightPanel).toBe('props')
    expect(getProps(tree, EditorShell)?.aiPanel).toBeNull()

    getProps(tree, TopBar)!.onToggleAi()
    panelProps(app.render()).onTogglePick!()
    tree = app.render()
    const editor = getProps(tree, EditorShell)!
    expect(editor.rightPanel).toBe('ai')
    expect(editor.picking).toBe(true)
    expect(panelProps(tree).draft).toBe(exact)

    // 从顶栏关闭后再打开，原文仍在。
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(getProps(tree, EditorShell)!.rightPanel).toBe('props')
    expect(getProps(tree, EditorShell)?.aiPanel).toBeNull()
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(getProps(tree, EditorShell)!.rightPanel).toBe('ai')
    expect(panelProps(tree).draft).toBe(exact)
    expect(chat).not.toHaveBeenCalled()
  })

  it('sends the latest draft to the target chosen at send time, never a stale pick', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(chatReply)
    const exact = '把 T02 的名称移到上面\n第二行'
    let liveNodes = [nodeA, nodeB]
    const liveScreen = () => ({ ...screen, nodes: liveNodes })
    const app = setup({ mountCanvas: () => ({
      exportScreen: () => liveScreen(),
      updateNode: (id, patch) => {
        liveNodes = liveNodes.map((node) => node.id === id
          ? { ...node, ...patch, props: { ...node.props, ...(patch.props ?? {}) } }
          : node)
      },
    }) })
    let tree = await enterEditor(app)
    getProps(tree, TopBar)!.onToggleAi()
    panelProps(app.render()).onTogglePick!()
    canvasProps(app.render())!.onToggleAiPickNode!('n-b')
    panelProps(app.render()).onTogglePick!()
    const select = (id: string) => {
      const canvas = canvasProps(app.render())!
      canvas.onEditorStateChange!(
        { selectedNodeId: id, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false },
        liveScreen(), canvas.screen,
      )
    }
    select('n-a')
    select('n-b')

    // 输入完毕后切到属性页：AI 面板卸载，草稿留在壳层。
    const firstPanel = panelRuntime(app)
    composer(firstPanel.render())!.props.onChange!({ target: { value: exact } })
    expect(composer(firstPanel.render())!.props.value).toBe(exact)
    firstPanel.unmount()
    panelProps(app.render()).onClose!()

    // 在属性页给 T02 改名，再回到 AI：上下文与发送内容都用改名后的最新草稿。
    getProps(app.render(), EditorShell)!.onUpdateNode!({ props: { label: 'T02 试验变（改名）' } })
    getProps(app.render(), TopBar)!.onToggleAi()
    await app.settle()
    await app.settle()
    expect(panelProps(app.render()).config?.configured).toBe(true)
    expect(panelProps(app.render()).draft).toBe(exact)
    expect(panelProps(app.render()).selectedNodes?.[0]?.name).toBe('T02 试验变（改名）')

    const panel = panelRuntime(app)
    sendButton(panel.render())!.props.onClick!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(chat).toHaveBeenCalledTimes(1)
    const request = chat.mock.calls[0][0]
    expect(request).toMatchObject({
      screenId: 'main', selectedNodeId: 'n-b', selectedNodeIds: ['n-b'],
      messages: [{ role: 'user', content: exact }],
    })
    expect(request.currentDraftScreen?.nodes.find(({ id }) => id === 'n-b')?.props.label)
      .toBe('T02 试验变（改名）')

    // 成功发送后回到空输入，切页签也无法恢复已发送的文字。
    expect(composer(panel.render())!.props.value).toBe('')
    panelProps(app.render()).onClose!()
    getProps(app.render(), TopBar)!.onToggleAi()
    expect(panelProps(app.render()).draft).toBe('')
    panel.unmount()
  })

  it('drops the unsent draft on exit so the next edit session starts empty', async () => {
    const app = setup()
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onDraftChange!('退出前的草稿')
    panelProps(tree).onTogglePick!()

    getProps(app.render(), TopBar)!.onToggleEdit()
    tree = await app.settle()
    // 运行态不挂编辑面板，也不会把草稿塞进 AI 抽屉。
    expect(getProps(tree, AiSidebar)).toBeUndefined()

    getProps(app.render(), TopBar)!.onToggleEdit()
    tree = await app.settle()
    expect(getProps(tree, EditorShell)?.rightPanel).toBe('props')
    expect(getProps(tree, EditorShell)?.aiPanel).toBeNull()
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(panelProps(tree).picking).toBe(false)
    expect(panelProps(tree).draft).toBe('')
  })

  it('clears the unsent draft when permission is revoked and never restores it later', async () => {
    const app = setup()
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onDraftChange!('权限收紧前的旧草稿')

    app.setRole('viewer')
    await authStore.refresh()
    tree = await app.settle()
    expect(getProps(tree, TopBar)!.aiAvailable).toBe(false)
    expect(getProps(tree, AiSidebar)).toBeUndefined()

    // 权限恢复后重新进入编辑：旧账号上下文里的草稿不得回填。
    app.setRole('engineer')
    await authStore.refresh()
    tree = await app.settle()
    getProps(tree, TopBar)!.onToggleEdit()
    tree = await app.settle()
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(panelProps(tree).draft).toBe('')
  })

  it('clears the unsent draft when the editor switches screen', async () => {
    const other: ScreenJson = { ...screen, id: 'aux', title: 'Aux' }
    const app = setup({ extraScreen: other })
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onDraftChange!('MAIN_DRAFT')

    getProps(app.render(), TopBar)!.onSelectScreen('aux')
    tree = await app.settle()
    tree = await app.settle()
    const panel = panelProps(tree)
    expect(panel.activeScreenId).toBe('aux')
    expect(panel.draft).toBe('')
  })

  const pendingAttachment: AiPendingAttachment = {
    id: 'att-app-1', name: '现场截图.png', mediaType: 'image/png', size: 12,
    dataBase64: 'iVBORw0KGgo=', previewUrl: 'data:image/png;base64,iVBORw0KGgo=',
  }

  it('keeps unsent attachments and the temporary model across AI → 属性 → AI', async () => {
    const app = setup()
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onAttachmentsChange!([pendingAttachment])
    panelProps(tree).onSelectedModelChange!('gpt-4.1-mini')

    panelProps(app.render()).onClose!()
    tree = app.render()
    expect(getProps(tree, EditorShell)?.aiPanel).toBeNull()

    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(panelProps(tree).attachments).toEqual([pendingAttachment])
    expect(panelProps(tree).selectedModel).toBe('gpt-4.1-mini')
  })

  it('drops only the temporary model when settings are saved, then clears all on screen switch', async () => {
    const other: ScreenJson = { ...screen, id: 'aux', title: 'Aux' }
    const app = setup({ extraScreen: other })
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onAttachmentsChange!([pendingAttachment])
    panelProps(tree).onSelectedModelChange!('gpt-4.1-mini')

    // 配置保存只清除临时模型，未发送附件保留。
    getProps(app.render(), AiSettingsModal)!.onSaved!({ ...aiConfig, model: 'gpt-4.1' })
    tree = app.render()
    expect(panelProps(tree).selectedModel).toBeNull()
    expect(panelProps(tree).attachments).toEqual([pendingAttachment])

    getProps(app.render(), TopBar)!.onSelectScreen('aux')
    tree = await app.settle()
    tree = await app.settle()
    expect(panelProps(tree).attachments).toEqual([])
    expect(panelProps(tree).selectedModel).toBeNull()
  })

  it('drops unsent attachments when permission is revoked and never restores them later', async () => {
    const app = setup()
    let tree = await enterEditor(app)
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    panelProps(tree).onAttachmentsChange!([pendingAttachment])
    panelProps(tree).onSelectedModelChange!('gpt-4.1-mini')

    app.setRole('viewer')
    await authStore.refresh()
    tree = await app.settle()
    expect(getProps(tree, AiSidebar)).toBeUndefined()

    app.setRole('engineer')
    await authStore.refresh()
    tree = await app.settle()
    getProps(tree, TopBar)!.onToggleEdit()
    tree = await app.settle()
    getProps(app.render(), TopBar)!.onToggleAi()
    tree = app.render()
    expect(panelProps(tree).attachments).toEqual([])
    expect(panelProps(tree).selectedModel).toBeNull()
  })
})
