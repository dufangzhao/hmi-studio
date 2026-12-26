import { readFileSync } from 'node:fs'
import type { ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import type { HmiRole, ProjectResponse, ScreenJson, ScreenVersion, WorkspaceProjectSummary } from '../contracts'
import { EditorShell } from '../editor/EditorShell'
import { Inspector } from '../editor/Inspector'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { setWorkspaceNavigatorForTest } from '../services/workspaceScope'
import { createHookRenderer, findElement } from '../test/renderHooks'
import App from './App'
import { ScreenOverlays } from './banners'
import { ConfirmDialog } from './confirm'
import { FaceplateHost } from './FaceplateHost'
import { PopupScreenHost } from './PopupScreenHost'
import { ProjectExplorerSidebar } from './ProjectExplorerSidebar'
import { ProjectOnboardingModal } from './ProjectOnboardingModal'
import { SimulatorDrawer } from './SimulatorDrawer'
import { TagManagementDialog } from './TagManagementDialog'
import { TopBar } from './TopBar'
import { WorkspaceManagerModal } from './WorkspaceManagerModal'

const notify = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('../canvas/HmiCanvas', () => ({ HmiCanvas: () => null }))
vi.mock('../core/themes', () => ({ applyTheme: vi.fn() }))
vi.mock('./toast', () => ({ ToastProvider: () => null, useToast: () => notify }))

const WS_A = '0123456789abcdef0123456789abcdef'
const WS_B = '11111111111111111111111111111111'
const VER_1 = 'fedcba9876543210fedcba9876543210'

const baseProject: ProjectResponse = {
  mode: 'dev',
  themes: [],
  projectDirName: 'demo',
  workspaceEnabled: true,
  project: {
    id: 'demo',
    schemaVersion: '1.0',
    name: 'Demo',
    defaultScreen: 'main',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    screens: [{ id: 'main', title: 'Main', file: 'screens/main.json' }],
  },
}

const baseScreen: ScreenJson = {
  id: 'main',
  schemaVersion: '1.0',
  revision: 1,
  title: 'Main',
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [],
  edges: [],
}

class TestSocket {
  static readonly OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number }) => void
  onmessage?: (event: { data: string }) => void
  send = vi.fn()

  constructor(readonly url: string) { TestSocket.instances.push(this) }
  open() { this.readyState = TestSocket.OPEN; this.onopen?.() }
  close(code = 1000) { this.readyState = 3; this.onclose?.({ code }) }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

function elementText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(elementText).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return elementText((node as { props?: { children?: unknown } }).props?.children)
  }
  return ''
}

function findButtonByText(tree: ReactNode, text: string) {
  return findElement<{ onClick?: () => void; disabled?: boolean }>(tree, (element) =>
    element.type === 'button' && elementText(element.props.children).trim() === text)
}

function deferred<T>() {
  let resolve!: (result: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

let renderer: ReturnType<typeof createHookRenderer>
const navigatedUrls: string[] = []

beforeEach(() => {
  navigatedUrls.length = 0
  setWorkspaceNavigatorForTest((url) => navigatedUrls.push(url))
  vi.stubGlobal('WebSocket', TestSocket)
})

afterEach(() => {
  renderer?.unmount()
  setWorkspaceNavigatorForTest(null)
  authStore.reset()
  realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 0, payload: { alarms: [] } })
  TestSocket.instances.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  notify.mockClear()
})

function setupApp(options: {
  search?: string
  role?: HmiRole | null
  mode?: 'dev' | 'production'
  workspaceEnabled?: boolean
  projectStatus?: number
  projectErrorMessage?: string
  mountCanvas?: (props: HmiCanvasProps) => Partial<HmiCanvasHandle>
} = {}) {
  const search = options.search ?? ''
  let role = options.role === undefined ? 'engineer' : options.role
  let projectStatus = options.projectStatus ?? 200
  const mode = options.mode ?? 'dev'
  const workspaceEnabled = options.workspaceEnabled ?? true
  renderer = createHookRenderer()
  const browser = Object.assign(new EventTarget(), {
    location: { pathname: '/', search, assign: vi.fn() },
  })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', pathname: '/', search })
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })

  const fetch = vi.fn(async (url: string) => {
    const user = () => role === null ? null : { id: role === 'admin' ? 1 : 2, username: role, role }
    if (url === '/api/auth/me') return Response.json({ authenticated: role !== null, user: user() })
    if (url === '/api/auth/logout') { role = null; return new Response(null, { status: 204 }) }
    if (url.startsWith('/api/project')) {
      if (projectStatus !== 200) {
        return Response.json(
          { code: 'ERR', message: options.projectErrorMessage ?? '拒绝访问' },
          { status: projectStatus },
        )
      }
      return Response.json({ ...baseProject, mode, workspaceEnabled })
    }
    if (url.startsWith('/api/tags')) return Response.json({ devices: [], tags: [], values: {} }, { headers: { ETag: '"t1"' } })
    if (url.startsWith('/api/screens/main')) return Response.json(baseScreen, { headers: { ETag: '"r1"' } })
    if (url.startsWith('/api/diagnostics')) return Response.json({ valid: true, diagnostics: [], errorCount: 0, warningCount: 0 })
    if (url.startsWith('/api/simulator/drift')) return Response.json({ enabled: false })
    if (url === '/api/workspaces') return Response.json({ projects: [] })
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
  return {
    browser, fetch, render, settle,
    setProjectStatus: (status: number) => { projectStatus = status },
    setRole: (next: HmiRole | null) => { role = next },
  }
}

describe('App personal workspace integration and hmi:direct-write removal', () => {
  it('shows workspace sidebar manager and auto-opens onboarding only when workspaceEnabled + engineer+ + non-embed/readonly + zero personal projects', async () => {
    const enabled = setupApp({ workspaceEnabled: true, role: 'engineer' })
    enabled.render()
    await enabled.settle()
    const tree = await enabled.settle()
    expect(getProps(tree, TopBar)?.onToggleExplorer).toBeTypeOf('function')
    expect(getProps(tree, ProjectExplorerSidebar)?.workspaceManagerAvailable).toBe(true)
    expect(getProps(tree, ProjectOnboardingModal)?.open).toBe(true)
    expect(renderToStaticMarkup(<TopBar {...getProps(tree, TopBar)!} />)).not.toContain('返回默认工程')

    renderer.unmount()
    const opApp = setupApp({ workspaceEnabled: true, role: 'operator' })
    opApp.render()
    await opApp.settle()
    const opTree = await opApp.settle()
    expect(getProps(opTree, ProjectExplorerSidebar)?.workspaceManagerAvailable).toBe(false)
    expect(getProps(opTree, ProjectOnboardingModal)).toBeUndefined()

    renderer.unmount()
    const readonlyApp = setupApp({ workspaceEnabled: true, role: 'engineer', search: '?readonly=1' })
    readonlyApp.render()
    await readonlyApp.settle()
    const roTree = await readonlyApp.settle()
    expect(getProps(roTree, ProjectExplorerSidebar)?.workspaceManagerAvailable).toBe(false)
    expect(getProps(roTree, ProjectOnboardingModal)).toBeUndefined()

    renderer.unmount()
    const disabledApp = setupApp({ workspaceEnabled: false, role: 'engineer' })
    disabledApp.render()
    await disabledApp.settle()
    const disTree = await disabledApp.settle()
    expect(getProps(disTree, ProjectExplorerSidebar)?.workspaceManagerAvailable).toBe(false)
    expect(getProps(disTree, ProjectOnboardingModal)).toBeUndefined()
  })

  it('disables AI in personal draft, supports edit=1 entry, and keeps published version strictly read-only without return-to-root in TopBar', async () => {
    const draftApp = setupApp({ search: `?workspace=${WS_A}`, mode: 'dev', workspaceEnabled: true })
    draftApp.render()
    await draftApp.settle()
    const draftTree = await draftApp.settle()
    const draftTop = getProps(draftTree, TopBar)!
    expect(draftTop.aiAvailable).toBe(false)
    expect(draftTop.canEdit).toBe(true)
    expect(draftTop.workspaceMode).toBe('draft')
    expect(draftTop.onToggleExplorer).toBeTypeOf('function')
    expect(getProps(draftTree, ProjectOnboardingModal)?.open).toBe(false)
    expect(getProps(draftTree, HmiCanvas)?.fitPage).toBe(true)
    expect(TestSocket.instances[0]?.url).toBe(`ws://localhost/ws?workspace=${WS_A}`)
    draftTop.onToggleSimulator()
    const drawer = getProps(draftApp.render(), SimulatorDrawer)!
    expect(drawer.offline).toBe(true)
    expect(drawer.onOfflineChange).toBeUndefined()
    drawer.onClose()

    // 切入编辑态后必须关闭 fitPage，避免影响画布编辑缩放。
    draftTop.onToggleEdit()
    const draftEditTree = draftApp.render()
    expect(getProps(draftEditTree, HmiCanvas)?.fitPage).toBe(false)

    renderer.unmount()
    const autoEditApp = setupApp({ search: `?workspace=${WS_A}&edit=1`, mode: 'dev', workspaceEnabled: true })
    autoEditApp.render()
    await autoEditApp.settle()
    const autoEditTree = await autoEditApp.settle()
    expect(getProps(autoEditTree, EditorShell)).toBeDefined()

    renderer.unmount()
    const pubApp = setupApp({ search: `?workspace=${WS_A}&version=${VER_1}&edit=1`, mode: 'production', workspaceEnabled: true })
    pubApp.render()
    await pubApp.settle()
    const pubTree = await pubApp.settle()
    const pubTop = getProps(pubTree, TopBar)!
    expect(pubTop.workspaceMode).toBe('published')
    expect(pubTop.canEdit).toBe(false)
    expect(pubTop.simulatorAvailable).toBe(false)
    expect(pubTop.aiAvailable).toBe(false)
    expect(getProps(pubTree, EditorShell)).toBeUndefined()
    expect(getProps(pubTree, ProjectExplorerSidebar)?.workspaceManagerAvailable).toBe(true)
    expect(getProps(pubTree, HmiCanvas)?.fitPage).toBe(true)
    expect(getProps(pubTree, FaceplateHost)?.readonly).toBe(true)
    expect(getProps(pubTree, PopupScreenHost)?.readonly).toBe(true)
    const pubTopHtml = renderToStaticMarkup(<TopBar {...pubTop} />)
    expect(pubTopHtml).toContain('只读发布版')
    expect(pubTopHtml).not.toContain('返回默认工程')

    // 弹窗样式须使用复合选择器高于 .hmi-dialog 的 380px 默认宽度。
    const wsCss = readFileSync(new URL('./workspaceManager.css', import.meta.url), 'utf8')
    const cloneCss = readFileSync(new URL('../editor/batchClone.css', import.meta.url), 'utf8')
    expect(wsCss).toContain('.hmi-dialog.hmi-ws-modal')
    expect(cloneCss).toContain('.hmi-dialog.hmi-bclone-modal')
  })

  it.each([
    { role: 'operator', search: '', mode: 'dev' },
    { role: 'engineer', search: `?workspace=${WS_A}`, mode: 'dev' },
    { role: 'engineer', search: `?workspace=${WS_A}&version=${VER_1}`, mode: 'production' },
  ] as const)('手动刷新工程目录仍能采用当前工程，且只刷新一次诊断 ($role $mode $search)', async (options) => {
    const app = setupApp(options)
    app.render()
    await app.settle()
    const props = getProps(await app.settle(), ProjectExplorerSidebar)!
    const diagnostics = vi.spyOn(apiClient, 'getDiagnostics')
    vi.spyOn(apiClient, 'getProject').mockResolvedValueOnce({
      ...baseProject, mode: options.mode, project: { ...baseProject.project, name: '最新工程' },
    })
    await props.onProjectChanged()
    expect(getProps(await app.settle(), TopBar)?.projectName).toBe('最新工程')
    expect(diagnostics).toHaveBeenCalledOnce()
  })

  it('guards unsaved canvas edits before full-page workspace navigation', async () => {
    let publishEditor: HmiCanvasProps['onEditorStateChange']
    let baselineScreen: ScreenJson = baseScreen
    const app = setupApp({
      search: `?workspace=${WS_A}`,
      mountCanvas: (props) => {
        publishEditor = props.onEditorStateChange
        baselineScreen = props.screen
        return { exportScreen: () => baselineScreen }
      },
    })
    app.render()
    await app.settle()
    const runTree = await app.settle()
    getProps(runTree, TopBar)!.onToggleEdit()
    const editTree = app.render()
    const shellProps = getProps(editTree, EditorShell)
    expect(shellProps).toBeDefined()

    publishEditor?.(
      { selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: true, canRedo: false },
      baselineScreen,
      baselineScreen,
    )
    const dirtyTree = app.render()
    const explorerProps = getProps(getProps(dirtyTree, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
    explorerProps.onNavigateWorkspace({ kind: 'workspace', workspaceId: WS_B, screenId: 'main', edit: true })
    const confirmTree = app.render()
    const dialog = getProps(confirmTree, ConfirmDialog)
    expect(dialog?.request.title).toBe('存在未保存修改')
    expect(navigatedUrls).toEqual([])

    dialog!.request.onConfirm()
    expect(navigatedUrls).toEqual([`/?workspace=${WS_B}&screen=main&edit=1`])
  })

  it('re-checks workspace ownership on account switch and leaves the workspace on 403', async () => {
    const app = setupApp({ search: `?workspace=${WS_A}`, role: 'engineer' })
    app.render()
    await app.settle()
    const loadedTree = await app.settle()
    expect(getProps(loadedTree, TopBar)?.workspaceMode).toBe('draft')

    // 切换为其他无权账号后重新校验 /api/project?workspace=...，返回 403 时立即清退并提示回默认工程。
    app.setProjectStatus(403)
    app.setRole('operator')
    app.fetch.mockImplementationOnce(async () => Response.json({ user: { id: 9, username: 'other', role: 'operator' } }))
    await authStore.login('other', 'pw')
    const kickedTree = await app.settle()
    expect(getProps(kickedTree, TopBar)).toBeUndefined()
    expect(findButtonByText(kickedTree, '返回默认工程')).toBeDefined()
  })

  it('P1-1 / P1-A: hides engineer A workspaces on FIRST render after switch, exits personal workspace on 500 verify error, and keeps identity exact on B', async () => {
    // 1. 根工程下：切换为 B 后，在首次同步渲染（未等任何 effect/fetch）就立即清空 A 的工程列表，且 /api/auth/me 同步返回 B（id=99）
    const app = setupApp({ role: 'engineer', workspaceEnabled: true })
    let listShouldFail = false
    let currentUser: { id: number; username: string; role: HmiRole } = { id: 2, username: 'engineer', role: 'engineer' }
    const origFetch = app.fetch.getMockImplementation()!
    app.fetch.mockImplementation(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json({ authenticated: true, user: currentUser })
      }
      if (url === '/api/workspaces') {
        if (listShouldFail) return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
        return Response.json({
          projects: [{ id: WS_A, name: 'A的工程', defaultScreen: 'main', screens: [], versions: [] }],
        })
      }
      if (url === '/api/auth/login') {
        currentUser = { id: 99, username: 'engB', role: 'engineer' }
        return Response.json({ user: currentUser })
      }
      return origFetch(url)
    })

    app.render()
    await app.settle()
    const treeA = await app.settle()
    expect(getProps(treeA, ProjectExplorerSidebar)?.workspaces.map((w) => w.name)).toEqual(['A的工程'])

    listShouldFail = true
    await authStore.login('engB', 'pw')
    expect(authStore.getState().user?.id).toBe(99)
    // 紧接着的第一次同步渲染就不得包含 A 的工程
    const firstRenderB = app.render()
    expect(getProps(firstRenderB, ProjectExplorerSidebar)?.workspaces).toEqual([])
    await app.settle()
    const treeB = await app.settle()
    expect(getProps(treeB, ProjectExplorerSidebar)?.workspaces).toEqual([])
    expect(authStore.getState().user?.id).toBe(99)

    // 2. 个人工程下：延迟归属核验请求，切为 B 后首帧即遮罩核验（不露 A 的工程）；最终返回 500 时同样退出 A 的工程（不保留编辑权限）
    renderer.unmount()
    const wsApp = setupApp({ search: `?workspace=${WS_A}`, role: 'engineer', workspaceEnabled: true })
    let wsUser: { id: number; username: string; role: HmiRole } = { id: 2, username: 'engineer', role: 'engineer' }
    const origWsFetch = wsApp.fetch.getMockImplementation()!
    let resolveVerify!: (res: Response) => void
    let interceptProject = false
    wsApp.fetch.mockImplementation(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ authenticated: true, user: wsUser })
      if (url === '/api/auth/login') {
        wsUser = { id: 99, username: 'engB', role: 'engineer' }
        return Response.json({ user: wsUser })
      }
      if (interceptProject && url.startsWith('/api/project')) {
        return new Promise<Response>((resolve) => { resolveVerify = resolve })
      }
      return origWsFetch(url)
    })
    wsApp.render()
    await wsApp.settle()
    const wsTreeA = await wsApp.settle()
    expect(getProps(wsTreeA, TopBar)?.canEdit).toBe(true)

    interceptProject = true
    await authStore.login('engB', 'pw')
    expect(authStore.getState().user?.id).toBe(99)
    // 归属核验仍在途时，首帧已隐藏 A 的工程与 TopBar
    const pendingPersonalB = wsApp.render()
    expect(getProps(pendingPersonalB, TopBar)).toBeUndefined()
    expect(renderToStaticMarkup(pendingPersonalB as ReactElement)).toContain('正在核对个人工程权限')

    resolveVerify(Response.json({ code: 'ERR', message: '服务暂不可用' }, { status: 500 }))
    const after500 = await wsApp.settle()
    expect(getProps(after500, TopBar)).toBeUndefined()
    expect(findButtonByText(after500, '返回默认工程')).toBeDefined()
    expect(authStore.getState().user?.id).toBe(99)
  })

  it('P1-1 & P1-2: never re-shows personal workspace on WS 1008 expiry, consecutive identity switch mid-verify, or same-user role downgrade with 500', async () => {
    // 场景 A：WS 1008 会话失效后绝不重新显示旧个人工程或画布
    const app1 = setupApp({ search: `?workspace=${WS_A}`, role: 'engineer', workspaceEnabled: true })
    let meAuthed = true
    const meAfterExpireRef: { resolve: ((res: Response) => void) | null } = { resolve: null }
    const orig1 = app1.fetch.getMockImplementation()!
    app1.fetch.mockImplementation(async (url: string) => {
      if (url === '/api/auth/me') {
        if (!meAuthed) {
          return new Promise<Response>((resolve) => { meAfterExpireRef.resolve = resolve })
        }
        return Response.json({ authenticated: true, user: { id: 2, username: 'engA', role: 'engineer' } })
      }
      return orig1(url)
    })
    app1.render()
    await app1.settle()
    const tree1 = await app1.settle()
    expect(getProps(tree1, TopBar)?.workspaceMode).toBe('draft')

    meAuthed = false
    TestSocket.instances[0]!.open()
    TestSocket.instances[0]!.close(1008)
    const rightAfter1008 = app1.render()
    expect(authStore.getState().authenticated).toBe(false)
    expect(getProps(rightAfter1008, TopBar)).toBeUndefined()
    expect(getProps(rightAfter1008, HmiCanvas)).toBeUndefined()

    meAfterExpireRef.resolve?.(Response.json({ authenticated: false, user: null }))
    const afterMe1008 = await app1.settle()
    expect(getProps(afterMe1008, TopBar)).toBeUndefined()
    expect(getProps(afterMe1008, HmiCanvas)).toBeUndefined()
    expect(findButtonByText(afterMe1008, '立即登录')).toBeDefined()

    // 场景 B：A 重新登录触发核验 #1，核验期间 /api/auth/me 返回 B（id=99）触发核验 #2；迟到的 #1=200 绝不可放行旧工程与写权限
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    const app2 = setupApp({ search: `?workspace=${WS_A}`, role: 'engineer', workspaceEnabled: true })
    let phase: 'boot' | 'relogin' = 'boot'
    const pendingProjectChecks: Array<(res: Response) => void> = []
    let resolveMidMe!: (res: Response) => void
    const orig2 = app2.fetch.getMockImplementation()!
    app2.fetch.mockImplementation(async (url: string) => {
      if (phase === 'relogin' && url === '/api/auth/login') {
        return Response.json({ user: { id: 2, username: 'engA', role: 'engineer' } })
      }
      if (phase === 'relogin' && url === '/api/auth/me') {
        return new Promise<Response>((resolve) => { resolveMidMe = resolve })
      }
      if (phase === 'relogin' && url.startsWith('/api/project')) {
        return new Promise<Response>((resolve) => { pendingProjectChecks.push(resolve) })
      }
      return orig2(url)
    })
    app2.render()
    await app2.settle()
    const tree2 = await app2.settle()
    expect(getProps(tree2, TopBar)?.canEdit).toBe(true)

    phase = 'relogin'
    const loginPromise = authStore.login('engA', 'pw')
    await new Promise<void>((r) => setImmediate(r))
    // 核验 #1 正在途，此时页面进入核验遮罩且常驻 authStore 监听不解绑
    const midVerify1 = app2.render()
    expect(getProps(midVerify1, TopBar)).toBeUndefined()
    expect(pendingProjectChecks).toHaveLength(1)

    // /api/auth/me 返回 B（id=99），立即触发核验 #2
    resolveMidMe(Response.json({ authenticated: true, user: { id: 99, username: 'engB', role: 'engineer' } }))
    await loginPromise
    await app2.settle()
    expect(authStore.getState().user?.id).toBe(99)
    expect(pendingProjectChecks).toHaveLength(2)

    // A 的核验 #1 迟到返回 200 OK：必须被判定为 stale 忽略，绝不可显示旧工程或给 B 开 canEdit
    pendingProjectChecks[0]!(Response.json(baseProject))
    const afterStale200 = await app2.settle()
    expect(authStore.getState().user?.id).toBe(99)
    expect(getProps(afterStale200, TopBar)).toBeUndefined()
    expect(getProps(afterStale200, HmiCanvas)).toBeUndefined()
    expect(renderToStaticMarkup(afterStale200 as ReactElement)).toContain('正在核对个人工程权限')

    // B 的核验 #2 返回 403：进入错误页
    pendingProjectChecks[1]!(Response.json({ code: 'FORBIDDEN', message: '无权访问他人工程' }, { status: 403 }))
    const afterB403 = await app2.settle()
    expect(getProps(afterB403, TopBar)).toBeUndefined()
    expect(findButtonByText(afterB403, '返回默认工程')).toBeDefined()

    // 场景 C (P1-2)：同账号由 engineer 降权为 operator（sessionVersion 不变），同时 /api/project 返回 500 -> 立即清退个人工程
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    const app3 = setupApp({ search: `?workspace=${WS_A}`, role: 'engineer', workspaceEnabled: true })
    let downgraded = false
    const orig3 = app3.fetch.getMockImplementation()!
    app3.fetch.mockImplementation(async (url: string) => {
      if (downgraded && url === '/api/auth/me') {
        return Response.json({ authenticated: true, user: { id: 2, username: 'engineer', role: 'operator' } })
      }
      if (downgraded && url.startsWith('/api/project')) {
        return Response.json({ code: 'ERR', message: '内部错误' }, { status: 500 })
      }
      return orig3(url)
    })
    app3.render()
    await app3.settle()
    const tree3 = await app3.settle()
    const vBefore = authStore.getState().sessionVersion
    getProps(tree3, TopBar)!.onOpenTagManager!()
    const withTagMgr = app3.render()
    const tagDialog = getProps(withTagMgr, TagManagementDialog)!
    expect(tagDialog).toBeDefined()

    downgraded = true
    tagDialog.onAccessDenied()
    await app3.settle()
    const afterDowngrade = await app3.settle()
    expect(authStore.getState().user?.id).toBe(2)
    expect(authStore.getState().user?.role).toBe('operator')
    expect(authStore.getState().sessionVersion).toBe(vBefore)
    expect(getProps(afterDowngrade, TopBar)).toBeUndefined()
    expect(getProps(afterDowngrade, HmiCanvas)).toBeUndefined()
    expect(findButtonByText(afterDowngrade, '返回默认工程')).toBeDefined()
  })

  it('P1-B, P1-C & P1-3: protects post-confirm edits (during DELETE and fallback load), survives sidebar unmount on delete, and retries deleted-screen fallback at most once on 500', async () => {
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const apartScreen: ScreenJson = { ...baseScreen, id: 'apart', title: '独立画面' }
    const multiProject: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
          { id: 'apart', title: '独立画面', file: 'screens/apart.json', kind: 'screen' },
        ],
      },
    }
    let currentProject = multiProject
    let resolveDelete!: (res: Response) => void
    let deferMain = false
    const mainLoadRef: { resolve: ((res: Response) => void) | null } = { resolve: null }

    const createDeleteApp = () => {
      const a = setupApp({
        search: `?workspace=${WS_A}&screen=lv`,
        role: 'engineer',
        workspaceEnabled: true,
        mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
      })
      const base = a.fetch.getMockImplementation()!
      a.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/project')) return Response.json(currentProject)
        if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
          return new Promise<Response>((resolve) => { resolveDelete = resolve })
        }
        if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
        if (url.startsWith('/api/screens/apart')) return Response.json(apartScreen, { headers: { ETag: '"ap1"' } })
        if (url.startsWith('/api/screens/main')) {
          if (deferMain) {
            return new Promise<Response>((resolve) => { mainLoadRef.resolve = resolve })
          }
          return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
        }
        return base(url)
      })
      return a
    }

    // 场景 1 (P1-C)：先切到「工程」标签实际挂载 ProjectExplorerSidebar，触发删除后立刻切到「控件」卸载它，DELETE 成功后仍自动切回 main
    currentProject = multiProject
    const app1 = createDeleteApp()
    app1.render()
    await app1.settle()
    const run1 = await app1.settle()
    getProps(run1, TopBar)!.onToggleEdit()
    let edit1 = app1.render()
    getProps(edit1, EditorShell)!.onLibraryTabChange!('project')
    edit1 = app1.render()
    expect(getProps(edit1, EditorShell)!.libraryTab).toBe('project')

    const explorer1 = getProps(getProps(edit1, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
    const delPromise1 = explorer1.onDeleteScreen!(multiProject.project.screens[1], '"p1"', false)
    // 切换侧栏到控件，卸载工程目录组件
    getProps(edit1, EditorShell)!.onLibraryTabChange!('widgets')
    edit1 = app1.render()
    expect(getProps(edit1, EditorShell)!.libraryTab).toBe('widgets')

    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    resolveDelete(Response.json({ project: currentProject.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delPromise1
    await app1.settle()
    const afterC = await app1.settle()
    expect(getProps(afterC, EditorShell)?.screen.id).toBe('main')

    // 场景 2 (P1-B-a)：确认删除 lv 后、等待 DELETE 响应期间在 lv 上修改宽为 1212 -> 必须保留 lv 与 1212
    renderer.unmount()
    currentProject = multiProject
    const app2 = createDeleteApp()
    app2.render()
    await app2.settle()
    const run2 = await app2.settle()
    getProps(run2, TopBar)!.onToggleEdit()
    let edit2 = app2.render()
    const delPromise2 = getProps(getProps(edit2, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(multiProject.project.screens[1], '"p1"', false)
    getProps(edit2, EditorShell)!.onMetaChange({ width: 1212 })
    edit2 = app2.render()
    expect(getProps(edit2, EditorShell)?.meta.width).toBe(1212)

    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    resolveDelete(Response.json({ project: currentProject.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delPromise2
    await app2.settle()
    const afterBa = await app2.settle()
    expect(getProps(afterBa, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(afterBa, EditorShell)?.meta.width).toBe(1212)

    // 场景 3 (P1-B-b)：DELETE 完成后、等待默认画面 main 加载期间在 lv 上修改宽为 1313 -> main 返回后必须取消切屏并保留 lv 与 1313
    renderer.unmount()
    currentProject = multiProject
    deferMain = true
    mainLoadRef.resolve = null
    const app3 = createDeleteApp()
    app3.render()
    await app3.settle()
    const run3 = await app3.settle()
    getProps(run3, TopBar)!.onToggleEdit()
    let edit3 = app3.render()
    const delPromise3 = getProps(getProps(edit3, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(multiProject.project.screens[1], '"p1"', false)
    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    resolveDelete(Response.json({ project: currentProject.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delPromise3
    await app3.settle()
    expect(mainLoadRef.resolve).not.toBeNull()

    // 在 main 加载在途期间修改当前 lv 宽度为 1313
    edit3 = app3.render()
    getProps(edit3, EditorShell)!.onMetaChange({ width: 1313 })
    edit3 = app3.render()
    expect(getProps(edit3, EditorShell)?.meta.width).toBe(1313)

    mainLoadRef.resolve!(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await app3.settle()
    const afterBb = await app3.settle()
    expect(getProps(afterBb, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(afterBb, EditorShell)?.meta.width).toBe(1313)
    deferMain = false

    // 场景 4 (P1-B-c)：删除 lv 在途期间切到 apart 并修改宽为 1400 -> 删除返回后绝不可覆写 apart
    renderer.unmount()
    currentProject = multiProject
    const app4 = createDeleteApp()
    app4.render()
    await app4.settle()
    const run4 = await app4.settle()
    getProps(run4, TopBar)!.onToggleEdit()
    let edit4 = app4.render()
    const delPromise4 = getProps(getProps(edit4, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(multiProject.project.screens[1], '"p1"', false)
    getProps(edit4, TopBar)!.onSelectScreen('apart')
    await app4.settle()
    edit4 = await app4.settle()
    expect(getProps(edit4, EditorShell)?.screen.id).toBe('apart')
    getProps(edit4, EditorShell)!.onMetaChange({ width: 1400 })
    edit4 = app4.render()
    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    resolveDelete(Response.json({ project: currentProject.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delPromise4
    await app4.settle()
    const afterBc = await app4.settle()
    expect(getProps(afterBc, EditorShell)?.screen.id).toBe('apart')
    expect(getProps(afterBc, EditorShell)?.meta.width).toBe(1400)

    // 场景 5 (P1-3 & P2-1)：WS project_reloaded 与 DELETE 同版本重合时仅自动请求 1 次；手动重试先走未保存确认；新版本到达后恢复一次自动回退
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    currentProject = multiProject
    let mainStatus = 500
    let mainFetchCount = 0
    const app5 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const base5 = app5.fetch.getMockImplementation()!
    app5.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) return Response.json(currentProject)
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDelete = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainFetchCount += 1
        if (mainStatus !== 200) return Response.json({ code: 'ERR', message: '读取失败' }, { status: mainStatus })
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return base5(url)
    })
    app5.render()
    await app5.settle()
    const run5 = await app5.settle()
    const sock = TestSocket.instances[0]!
    sock.open()
    getProps(run5, TopBar)!.onToggleEdit()
    let edit5 = app5.render()

    // 发起删除 lv（挂起 DELETE 响应），同时模拟服务端先推 WS project_reloaded (etag="p2") 且 main 返回 500
    const delPromise5 = getProps(getProps(edit5, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(multiProject.project.screens[1], '"p1"', false)
    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    sock.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await app5.settle()
    await app5.settle()
    expect(mainFetchCount).toBe(1)

    // 再释放同版本 ("p2") 的 DELETE 响应：绝不可重复请求第二次 main
    resolveDelete(Response.json({ project: currentProject.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delPromise5
    await app5.settle()
    const failedTree = await app5.settle()
    expect(mainFetchCount).toBe(1)
    const findRetryButton = (tree: ReactNode) => {
      const overlayNode = getProps(tree, EditorShell)?.overlays ?? tree
      return findButtonByText(getProps(overlayNode, ScreenOverlays)?.leading, '重试切换默认画面')
    }
    const retryBtn = findRetryButton(failedTree)
    expect(retryBtn).toBeDefined()

    // P1-3：自动切屏失败后在保留的 lv 上产生新修改 (width=1388)，点击手动重试必须先弹确认框保护草稿
    getProps(failedTree, EditorShell)!.onMetaChange({ width: 1388 })
    const dirtyFailedTree = app5.render()
    expect(getProps(dirtyFailedTree, EditorShell)?.meta.width).toBe(1388)
    mainStatus = 200
    findRetryButton(dirtyFailedTree)!.props.onClick!()
    const confirmRetryTree = app5.render()
    const confirmDialog = getProps(confirmRetryTree, ConfirmDialog)
    expect(confirmDialog?.request.title).toBe('存在未保存修改')
    expect(mainFetchCount).toBe(1)

    // 用户取消后保留 lv 与 1388
    confirmDialog!.onCancel()
    const keptAfterCancel = app5.render()
    expect(getProps(keptAfterCancel, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(keptAfterCancel, EditorShell)?.meta.width).toBe(1388)

    // 再次点击手动重试并确认 -> 切换至 main
    findRetryButton(keptAfterCancel)!.props.onClick!()
    const confirmRetryTree2 = app5.render()
    getProps(confirmRetryTree2, ConfirmDialog)!.request.onConfirm()
    await app5.settle()
    const recoveredTree = await app5.settle()
    expect(mainFetchCount).toBe(2)
    expect(getProps(recoveredTree, EditorShell)?.screen.id).toBe('main')

    // 验证新工程版本 (etag="p3") 到达时恢复一次自动回退能力
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    currentProject = multiProject
    mainStatus = 500
    mainFetchCount = 0
    const app6 = setupApp({ search: `?workspace=${WS_A}&screen=lv`, role: 'engineer', workspaceEnabled: true })
    const base6 = app6.fetch.getMockImplementation()!
    app6.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/project')) return Response.json(currentProject)
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainFetchCount += 1
        if (mainStatus !== 200) return Response.json({ code: 'ERR', message: '读取失败' }, { status: mainStatus })
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return base6(url)
    })
    app6.render()
    await app6.settle()
    await app6.settle()
    const sock6 = TestSocket.instances[0]!
    sock6.open()
    currentProject = {
      ...multiProject,
      projectEtag: '"p2"',
      project: { ...multiProject.project, screens: multiProject.project.screens.filter((s) => s.id !== 'lv') },
    }
    sock6.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await app6.settle()
    await app6.settle()
    expect(mainFetchCount).toBe(1)
    // 推送新版本 p3 且 main 恢复 200 -> 允许自动恢复一次
    mainStatus = 200
    currentProject = { ...currentProject, projectEtag: '"p3"' }
    sock6.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p3"' } }) })
    await app6.settle()
    const autoRecovered = await app6.settle()
    expect(mainFetchCount).toBe(2)
    expect(getProps(autoRecovered, TopBar)?.activeScreenId).toBe('main')
  })

  it('Round 4 P1-1 & P1-2: clears personal workspace on embed WS 1008 and invalidates stale loadScreen/saveScreen across re-login', async () => {
    // 1. P1-1：个人工程嵌入页在 WS 1008 后立即隐藏画布，核对返回 401 后持续隐藏
    const embedApp = setupApp({
      search: `?workspace=${WS_A}&mode=embed&readonly=1`,
      role: 'engineer',
      workspaceEnabled: true,
    })
    let interceptEmbedProject = false
    let resolveEmbedProject!: (res: Response) => void
    const origEmbed = embedApp.fetch.getMockImplementation()!
    embedApp.fetch.mockImplementation(async (url: string) => {
      if (interceptEmbedProject && url.startsWith('/api/project')) {
        return new Promise<Response>((resolve) => { resolveEmbedProject = resolve })
      }
      return origEmbed(url)
    })
    embedApp.render()
    await embedApp.settle()
    const loadedEmbed = await embedApp.settle()
    expect(getProps(loadedEmbed, HmiCanvas)?.screen.id).toBe('main')

    interceptEmbedProject = true
    TestSocket.instances[0]!.open()
    TestSocket.instances[0]!.close(1008)
    const verifyingEmbed = embedApp.render()
    expect(getProps(verifyingEmbed, HmiCanvas)).toBeUndefined()
    resolveEmbedProject(Response.json({ code: 'UNAUTHORIZED', message: '需要登录' }, { status: 401 }))
    const after401Embed = await embedApp.settle()
    expect(getProps(after401Embed, HmiCanvas)).toBeUndefined()
    expect(renderToStaticMarkup(after401Embed as ReactElement)).toContain('此个人工程需要登录后才能查看')

    // 2. P1-2 (a)：旧会话挂起 loadScreen('main')，WS 1008 后同账号重登加载 lv，迟到的旧 main 响应不得切回 main 或改订阅
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const twoScreenProject: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
        ],
      },
    }
    let authed = true
    let resolveOldMainLoad!: (res: Response) => void
    let mainLoadCalls = 0
    const loadApp = setupApp({ search: `?workspace=${WS_A}&screen=lv`, role: 'engineer', workspaceEnabled: true })
    const origLoad = loadApp.fetch.getMockImplementation()!
    loadApp.fetch.mockImplementation(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json(authed ? { authenticated: true, user: { id: 2, username: 'eng', role: 'engineer' } } : { authenticated: false, user: null })
      }
      if (url === '/api/auth/login') {
        authed = true
        return Response.json({ user: { id: 2, username: 'eng', role: 'engineer' } })
      }
      if (url.startsWith('/api/project')) return Response.json(twoScreenProject)
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainLoadCalls += 1
        if (mainLoadCalls === 1) {
          return new Promise<Response>((resolve) => { resolveOldMainLoad = resolve })
        }
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origLoad(url)
    })
    loadApp.render()
    await loadApp.settle()
    const loadReady = await loadApp.settle()
    expect(getProps(loadReady, TopBar)?.activeScreenId).toBe('lv')

    // 旧会话发起切屏到 main（挂起）
    getProps(loadReady, TopBar)!.onSelectScreen('main')
    await new Promise<void>((r) => setImmediate(r))
    expect(mainLoadCalls).toBe(1)

    // WS 1008 过期并由同账号重新登录，恢复显示 lv 并建立新 WS 订阅
    authed = false
    TestSocket.instances[0]!.open()
    TestSocket.instances[0]!.close(1008)
    await loadApp.settle()
    await authStore.login('eng', 'pw')
    await loadApp.settle()
    const reloggedLoad = await loadApp.settle()
    expect(getProps(reloggedLoad, TopBar)?.activeScreenId).toBe('lv')
    const newSock1 = TestSocket.instances.at(-1)!
    newSock1.open()
    expect(newSock1.send.mock.calls.some(([raw]) => {
      const msg = JSON.parse(String(raw))
      return msg.type === 'subscribe_screen' && msg.screenId === 'lv'
    })).toBe(true)
    newSock1.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 1, payload: { values: {} } }) })
    await loadApp.settle()
    newSock1.send.mockClear()

    // 释放旧会话挂起的 GET /api/screens/main：画面必须维持 lv，新 WS 不得订阅 main
    resolveOldMainLoad(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await loadApp.settle()
    const afterOldLoad = await loadApp.settle()
    expect(getProps(afterOldLoad, TopBar)?.activeScreenId).toBe('lv')
    expect(newSock1.send).not.toHaveBeenCalled()

    // 3. P1-2 (b)：旧会话挂起 saveScreen('main')，WS 1008 后同账号重登切至 lv 并开启新保存；释放旧保存(200/409)不得覆盖 lv、不得提前结束新保存或弹冲突条
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    authed = true
    let resolveOldSave!: (res: Response) => void
    let resolveNewSave!: (res: Response) => void
    const saveApp = setupApp({
      search: `?workspace=${WS_A}&screen=main`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origSave = saveApp.fetch.getMockImplementation()!
    saveApp.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/auth/me') {
        return Response.json(authed ? { authenticated: true, user: { id: 2, username: 'eng', role: 'engineer' } } : { authenticated: false, user: null })
      }
      if (url === '/api/auth/login') {
        authed = true
        return Response.json({ user: { id: 2, username: 'eng', role: 'engineer' } })
      }
      if (url.startsWith('/api/project')) return Response.json(twoScreenProject)
      if (url.startsWith('/api/screens/main') && init?.method === 'PUT') {
        return new Promise<Response>((resolve) => { resolveOldSave = resolve })
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'PUT') {
        return new Promise<Response>((resolve) => { resolveNewSave = resolve })
      }
      if (url.startsWith('/api/screens/main')) return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      return origSave(url)
    })
    saveApp.render()
    await saveApp.settle()
    const saveRun = await saveApp.settle()
    getProps(saveRun, TopBar)!.onToggleEdit()
    const saveEdit = saveApp.render()
    getProps(saveEdit, EditorShell)!.onSave()
    await new Promise<void>((r) => setImmediate(r))

    // WS 1008 过期 -> 同账号重新登录 -> 切换到 lv -> 开启新保存（挂起中）
    authed = false
    TestSocket.instances[0]!.open()
    TestSocket.instances[0]!.close(1008)
    await saveApp.settle()
    await authStore.login('eng', 'pw')
    await saveApp.settle()
    const reloggedSave = await saveApp.settle()
    getProps(reloggedSave, TopBar)!.onSelectScreen('lv')
    await saveApp.settle()
    const onLvAfterRelogin = await saveApp.settle()
    expect(getProps(onLvAfterRelogin, TopBar)?.activeScreenId).toBe('lv')
    const newSock2 = TestSocket.instances.at(-1)!
    newSock2.open()
    newSock2.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 2, payload: { values: {} } }) })
    await saveApp.settle()

    // 在 lv 上发起新保存（挂起），此时释放旧会话的 PUT /api/screens/main（409 冲突）：新保存状态必须仍为 saving=true 且无冲突条
    getProps(onLvAfterRelogin, TopBar)!.onToggleEdit()
    const lvEditTree = saveApp.render()
    getProps(lvEditTree, EditorShell)!.onSave()
    const lvSavingTree = saveApp.render()
    expect(getProps(lvSavingTree, EditorShell)?.saving).toBe(true)

    resolveOldSave(Response.json({ code: 'CONFLICT', message: '旧版本冲突', currentRevision: 9 }, { status: 409 }))
    await saveApp.settle()
    const afterOldSave = await saveApp.settle()
    expect(getProps(afterOldSave, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(afterOldSave, EditorShell)?.saving).toBe(true)
    expect(getProps(getProps(afterOldSave, EditorShell)?.overlays, ScreenOverlays)?.conflict).toBeNull()

    // 释放新会话 lv 的保存响应：正常落盘 lv rev 2 且结束 saving
    resolveNewSave(Response.json({ ...lvScreen, revision: 2 }, { headers: { ETag: '"lv2"' } }))
    await saveApp.settle()
    const afterNewSave = await saveApp.settle()
    expect(getProps(afterNewSave, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(afterNewSave, EditorShell)?.saving).toBe(false)
    expect(getProps(afterNewSave, EditorShell)?.revision).toBe(2)
  })

  it('Round 5 P1-1 & P2-1: double-clicking screen navigation keeps subscribe_screen and topology in sync, and overlapping project refreshes on delete only fallback once', async () => {
    // 1. P1-1：连续两次点击切回 main，不能作废第一次有效切屏，必须发送 subscribe_screen=main 并接收最新失电拓扑
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const twoProject: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
        ],
      },
    }
    let mainDefer = false
    let mainGets = 0
    let resolveMainReturn!: (res: Response) => void
    const navApp = setupApp({ search: `?workspace=${WS_A}&screen=main`, role: 'engineer', workspaceEnabled: true })
    const origNav = navApp.fetch.getMockImplementation()!
    navApp.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/project')) return Response.json(twoProject)
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainGets += 1
        if (mainDefer) return new Promise<Response>((resolve) => { resolveMainReturn = resolve })
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origNav(url)
    })
    navApp.render()
    await navApp.settle()
    const treeMain = await navApp.settle()
    const sock = TestSocket.instances[0]!
    sock.open()
    // 在 main 上收到一条带电拓扑状态
    sock.onmessage?.({
      data: JSON.stringify({
        type: 'topology_state',
        tsMs: 1,
        payload: { screenId: 'main', nodes: { bus1: 'energized' }, edges: {} },
      }),
    })
    expect(realtimeStore.getTopology('main')?.nodes.bus1).toBe('energized')

    // 切到 lv
    getProps(treeMain, TopBar)!.onSelectScreen('lv')
    await navApp.settle()
    const treeLv = await navApp.settle()
    expect(getProps(treeLv, TopBar)?.activeScreenId).toBe('lv')

    // 准备挂起 main 读取，通过 hmi:navigate 事件（真实 NavButton 路径）连续触发两次切回 main
    mainGets = 0
    mainDefer = true
    notify.mockClear()
    sock.send.mockClear()
    navApp.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'main' } }))
    navApp.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'main' } }))
    await new Promise<void>((r) => setImmediate(r))
    const midSwitch = navApp.render()
    expect(mainGets).toBe(1)
    expect(getProps(midSwitch, TopBar)?.switching).toBe(true)

    // 释放第一次有效 main 响应：画面切至 main、零失败提示、WS 发送 subscribe_screen=main，且能接收失电更新
    resolveMainReturn(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await navApp.settle()
    const backMain = await navApp.settle()
    expect(getProps(backMain, TopBar)?.activeScreenId).toBe('main')
    expect(getProps(backMain, TopBar)?.switching).toBe(false)
    expect(notify.mock.calls.filter(([, level]) => level === 'error')).toEqual([])
    expect(sock.send.mock.calls.some(([raw]) => {
      const msg = JSON.parse(String(raw))
      return msg.type === 'subscribe_screen' && msg.screenId === 'main'
    })).toBe(true)

    sock.onmessage?.({
      data: JSON.stringify({
        type: 'topology_state',
        tsMs: 2,
        payload: { screenId: 'main', nodes: { bus1: 'deenergized' }, edges: {} },
      }),
    })
    expect(realtimeStore.getTopology('main')?.nodes.bus1).toBe('deenergized')

    // 2. P2-1：DELETE 返回 p2 后其触发的刷新 A 挂起，期间 WS p2 触发刷新 B（使 A 变为 stale）；先后释放 A/B 均返回 p2，默认画面仍只自动请求 1 次
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    const p2Project: ProjectResponse = {
      ...twoProject,
      projectEtag: '"p2"',
      project: { ...twoProject.project, screens: [twoProject.project.screens[0]!] },
    }
    let deferProjectReads = false
    const pendingProjectReads: Array<(res: Response) => void> = []
    let mainFailStatus = 500
    let mainCalls = 0
    const overlapApp = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origOverlap = overlapApp.fetch.getMockImplementation()!
    overlapApp.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (deferProjectReads) {
          return new Promise<Response>((resolve) => { pendingProjectReads.push(resolve) })
        }
        return Response.json(twoProject)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        deferProjectReads = true
        return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainCalls += 1
        if (mainFailStatus !== 200) return Response.json({ code: 'ERR', message: '读取失败' }, { status: mainFailStatus })
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origOverlap(url)
    })
    overlapApp.render()
    await overlapApp.settle()
    const ovRun = await overlapApp.settle()
    const ovSock = TestSocket.instances[0]!
    ovSock.open()
    getProps(ovRun, TopBar)!.onToggleEdit()
    const ovEdit = overlapApp.render()

    // 触发 DELETE lv -> 刷新 A 挂起 -> WS p2 到达触发刷新 B（使 A 过期）
    const delDone = getProps(getProps(ovEdit, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(twoProject.project.screens[1]!, '"p1"', false)
    await new Promise<void>((r) => setImmediate(r))
    expect(pendingProjectReads).toHaveLength(1)

    ovSock.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    expect(pendingProjectReads).toHaveLength(2)

    // 先释放 A（stale），再释放 B（同版本 p2）：默认画面 main 只能自动请求 1 次
    pendingProjectReads[0]!(Response.json(p2Project))
    await delDone
    await overlapApp.settle()
    expect(mainCalls).toBe(1)

    pendingProjectReads[1]!(Response.json(p2Project))
    await overlapApp.settle()
    await overlapApp.settle()
    expect(mainCalls).toBe(1)

    // 新版本 p3 到达且 main 恢复 200 -> 允许再次自动恢复一次
    mainFailStatus = 200
    const p3Project: ProjectResponse = { ...p2Project, projectEtag: '"p3"' }
    ovSock.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p3"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    pendingProjectReads[2]!(Response.json(p3Project))
    await overlapApp.settle()
    const recoveredP3 = await overlapApp.settle()
    expect(mainCalls).toBe(2)
    expect(getProps(recoveredP3, EditorShell)?.screen.id).toBe('main')
  })

  it('Round 6 P2-1/P2-2/P2-3: ignores late stale delete refresh after p3, preserves auto-fallback if concurrent manual switch fails, and re-enables fallback after same-ID screen restore', async () => {
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const p1Project: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
          { id: 'apart', title: '独立画面', file: 'screens/apart.json', kind: 'screen' },
        ],
      },
    }
    const p2Project: ProjectResponse = {
      ...p1Project,
      projectEtag: '"p2"',
      project: { ...p1Project.project, screens: p1Project.project.screens.filter((s) => s.id !== 'lv') },
    }
    const p3ProjectChangedDefault: ProjectResponse = {
      ...p2Project,
      projectEtag: '"p3"',
      project: { ...p2Project.project, defaultScreen: 'apart' },
    }

    // 1. P2-1：DELETE 返回 p2 后刷新 A 滞后于 WS p2 (B) 与 p3 (C, default=apart) 才返回 -> 不重复请求 main、不覆盖 p3 默认画面
    let deferReads = false
    const reads: Array<(res: Response) => void> = []
    let mainCount = 0
    let apartCount = 0
    const app1 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig1 = app1.fetch.getMockImplementation()!
    app1.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (deferReads) return new Promise<Response>((resolve) => { reads.push(resolve) })
        return Response.json(p1Project)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        deferReads = true
        return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainCount += 1
        return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
      }
      if (url.startsWith('/api/screens/apart')) {
        apartCount += 1
        return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
      }
      return orig1(url)
    })
    app1.render()
    await app1.settle()
    const run1 = await app1.settle()
    const sock1 = TestSocket.instances[0]!
    sock1.open()
    getProps(run1, TopBar)!.onToggleEdit()
    const edit1 = app1.render()

    const del1 = getProps(getProps(edit1, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    await new Promise<void>((r) => setImmediate(r))
    expect(reads).toHaveLength(1) // A

    sock1.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    reads[1]!(Response.json(p2Project)) // B 返回 p2 -> main 失败 1 次
    await app1.settle()
    await app1.settle()
    expect(mainCount).toBe(1)

    sock1.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p3"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    reads[2]!(Response.json(p3ProjectChangedDefault)) // C 返回 p3 (default=apart) -> apart 失败 1 次
    await app1.settle()
    await app1.settle()
    expect(apartCount).toBe(1)

    // 迟到的 A 返回 p2 (stale)：绝不可再请求 main 或重置 p3 尝试记录
    reads[0]!(Response.json(p2Project))
    await del1
    await app1.settle()
    await app1.settle()
    expect(mainCount).toBe(1)
    expect(apartCount).toBe(1)

    // 2. P2-2：删除 lv 在途期间用户手动切屏至 apart（挂起）-> 删除完成 -> apart 返回 500 -> 自动回退至 main 必须正常执行
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj2 = p1Project
    let resolveDel2!: (res: Response) => void
    let resolveApart2!: (res: Response) => void
    let mainCount2 = 0
    const app2 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig2 = app2.fetch.getMockImplementation()!
    app2.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) return Response.json(currentProj2)
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDel2 = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/apart')) {
        return new Promise<Response>((resolve) => { resolveApart2 = resolve })
      }
      if (url.startsWith('/api/screens/main')) {
        mainCount2 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return orig2(url)
    })
    app2.render()
    await app2.settle()
    const run2 = await app2.settle()
    getProps(run2, TopBar)!.onToggleEdit()
    const edit2 = app2.render()
    const del2 = getProps(getProps(edit2, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    // DELETE 返回前用户手动切向 apart（挂起）
    getProps(edit2, TopBar)!.onSelectScreen('apart')
    await new Promise<void>((r) => setImmediate(r))

    currentProj2 = p2Project
    resolveDel2(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await del2
    await app2.settle()
    expect(mainCount2).toBe(0) // 正在切 apart，尚未提前消耗自动回退机会

    // apart 返回 500 失败 -> 自动回退至默认画面 main 立即触发并成功
    resolveApart2(Response.json({ code: 'ERR', message: '读取失败' }, { status: 500 }))
    await app2.settle()
    const recovered2 = await app2.settle()
    expect(mainCount2).toBe(1)
    expect(getProps(recovered2, EditorShell)?.screen.id).toBe('main')

    // 3. P2-3：删除 lv (etag="p2") 切回 main -> 工程恢复同 ID 的 lv (etag="p1") -> 重新进入 lv -> 再次删除 lv（相同 etag="p2"）-> 必须再次自动切回 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj3 = p1Project
    let mainCount3 = 0
    const app3 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig3 = app3.fetch.getMockImplementation()!
    app3.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/project')) return Response.json(currentProj3)
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainCount3 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return orig3(url)
    })
    app3.render()
    await app3.settle()
    await app3.settle()
    const sock3 = TestSocket.instances[0]!
    sock3.open()

    // 第 1 次删除 lv -> p2 -> 自动切至 main
    currentProj3 = p2Project
    sock3.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await app3.settle()
    const afterFirstDel = await app3.settle()
    expect(mainCount3).toBe(1)
    expect(getProps(afterFirstDel, TopBar)?.activeScreenId).toBe('main')

    // 恢复同 ID 的 lv (etag="p1") 并重新进入 lv
    currentProj3 = p1Project
    sock3.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p1"' } }) })
    await app3.settle()
    const restoredTree = await app3.settle()
    getProps(restoredTree, TopBar)!.onSelectScreen('lv')
    await app3.settle()
    const backOnLv = await app3.settle()
    expect(getProps(backOnLv, TopBar)?.activeScreenId).toBe('lv')

    // 第 2 次删除 lv（产生完全相同的 etag="p2"）-> 必须再次自动切回 main
    currentProj3 = p2Project
    sock3.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 3, payload: { scope: 'project', etag: '"p2"' } }) })
    await app3.settle()
    const afterSecondDel = await app3.settle()
    expect(mainCount3).toBe(2)
    expect(getProps(afterSecondDel, TopBar)?.activeScreenId).toBe('main')
  })

  it('Round 7 P2-1/P2-2/P2-3: uses projectAcceptSeq to distinguish restored identical p1, checks live save state during delete, and falls back when both refresh and manual switch fail', async () => {
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const p1Project: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
          { id: 'apart', title: '独立画面', file: 'screens/apart.json', kind: 'screen' },
        ],
      },
    }
    const p2Project: ProjectResponse = {
      ...p1Project,
      projectEtag: '"p2"',
      project: { ...p1Project.project, screens: p1Project.project.screens.filter((s) => s.id !== 'lv') },
    }

    // 1. P2-1 Case A：DELETE lv 后刷新 A 暂挂 -> WS 推 p2 切至 main -> 外部恢复同内容 p1 并重进 lv -> 迟到 A 返回 p2 绝不可把用户切离已恢复的 lv
    let deferReads1 = false
    const reads1: Array<(res: Response) => void> = []
    let mainHits1 = 0
    const appA = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origA = appA.fetch.getMockImplementation()!
    appA.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (deferReads1) return new Promise<Response>((resolve) => { reads1.push(resolve) })
        return Response.json(p1Project)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        deferReads1 = true
        return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHits1 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origA(url)
    })
    appA.render()
    await appA.settle()
    const runA = await appA.settle()
    const sockA = TestSocket.instances[0]!
    sockA.open()
    getProps(runA, TopBar)!.onToggleEdit()
    const editA = appA.render()

    const delA = getProps(getProps(editA, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    await new Promise<void>((r) => setImmediate(r))
    expect(reads1).toHaveLength(1) // A

    // WS 推 p2 -> B 落盘 -> 自动切回 main
    sockA.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    reads1[1]!(Response.json(p2Project))
    await appA.settle()
    const onMainA = await appA.settle()
    expect(getProps(onMainA, EditorShell)?.screen.id).toBe('main')
    expect(mainHits1).toBe(1)

    // 外部恢复同内容同 ETag 的 p1 -> C 落盘 -> 用户重进 lv
    sockA.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p1"' } }) })
    await new Promise<void>((r) => setImmediate(r))
    reads1[2]!(Response.json(p1Project))
    await appA.settle()
    const restoredA = await appA.settle()
    getProps(restoredA, TopBar)!.onSelectScreen('lv')
    await appA.settle()
    const backLvA = await appA.settle()
    expect(getProps(backLvA, EditorShell)?.screen.id).toBe('lv')

    // 迟到的旧刷新 A 返回 p2：因 liveAcceptSeq > preDeleteAcceptSeq 且当前已恢复包含 lv，绝不可把用户切走
    reads1[0]!(Response.json(p2Project))
    await delA
    await appA.settle()
    const stillLvA = await appA.settle()
    expect(getProps(stillLvA, EditorShell)?.screen.id).toBe('lv')
    expect(mainHits1).toBe(1)

    // 2. P2-1 Case B：首次删除刷新失败保留旧 p1 + 首次切 main 500 失败 -> 外部重新推同内容 p1 恢复 -> 再次删除同 p2 仍自动切回 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let projStatusB = 200
    let currentProjB = p1Project
    let mainStatusB = 500
    let mainHitsB = 0
    const appB = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origB = appB.fetch.getMockImplementation()!
    appB.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (projStatusB !== 200) return Response.json({ code: 'ERR', message: '失败' }, { status: projStatusB })
        return Response.json(currentProjB)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        projStatusB = 500
        return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHitsB += 1
        if (mainStatusB !== 200) return Response.json({ code: 'ERR', message: '失败' }, { status: mainStatusB })
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origB(url)
    })
    appB.render()
    await appB.settle()
    const runB = await appB.settle()
    const sockB = TestSocket.instances[0]!
    sockB.open()
    getProps(runB, TopBar)!.onToggleEdit()
    const editB = appB.render()

    await getProps(getProps(editB, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    await appB.settle()
    const failedB = await appB.settle()
    expect(mainHitsB).toBe(1)
    expect(findButtonByText(getProps(getProps(failedB, EditorShell)?.overlays, ScreenOverlays)?.leading, '重试切换默认画面')).toBeDefined()

    // 外部恢复完全相同内容的 p1 并被接受（projectAcceptSeq 递增）：失败横幅与尝试记录均应清零
    projStatusB = 200
    currentProjB = p1Project
    sockB.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p1"' } }) })
    await appB.settle()
    const restoredB = await appB.settle()
    expect(findButtonByText(getProps(getProps(restoredB, EditorShell)?.overlays, ScreenOverlays)?.leading, '重试切换默认画面')).toBeUndefined()

    // 再次删除 lv 产生相同 p2，main 恢复 200 -> 必须正常自动切回 main
    mainStatusB = 200
    currentProjB = p2Project
    sockB.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p2"' } }) })
    await appB.settle()
    const recoveredB = await appB.settle()
    expect(mainHitsB).toBe(2)
    expect(getProps(recoveredB, EditorShell)?.screen.id).toBe('main')

    // 3. P2-2：确认删除 lv 后在途期间发起保存 -> 保存期间绝不报切换失败或消耗回退机会 -> 保存结束后自动切至 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProjC = p1Project
    let resolveDelC!: (res: Response) => void
    let resolveSaveC!: (res: Response) => void
    let mainHitsC = 0
    const appC = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origC = appC.fetch.getMockImplementation()!
    appC.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) return Response.json(currentProjC)
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDelC = resolve })
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'PUT') {
        return new Promise<Response>((resolve) => { resolveSaveC = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHitsC += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origC(url)
    })
    appC.render()
    await appC.settle()
    const runC = await appC.settle()
    getProps(runC, TopBar)!.onToggleEdit()
    const editC = appC.render()
    notify.mockClear()

    // 先触发删除 lv，在 DELETE 尚未返回时点击保存
    const delC = getProps(getProps(editC, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    getProps(editC, EditorShell)!.onSave()
    await new Promise<void>((r) => setImmediate(r))

    currentProjC = p2Project
    resolveDelC(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delC
    await appC.settle()
    // 保存仍在进行中：未请求 main，且没有误弹「画面切换失败」
    expect(mainHitsC).toBe(0)
    expect(notify.mock.calls.some(([msg]) => String(msg).includes('画面切换失败'))).toBe(false)

    // 保存结束（即便返回 500 失败）-> 自动回退至默认画面 main 立即执行并成功
    resolveSaveC(Response.json({ code: 'ERR', message: '保存失败' }, { status: 500 }))
    await appC.settle()
    const afterSaveEndC = await appC.settle()
    expect(mainHitsC).toBe(1)
    expect(getProps(afterSaveEndC, EditorShell)?.screen.id).toBe('main')

    // 4. P2-3：删除成功但工程刷新 500 + 手动切 apart 同时 500 -> apart 失败后仍按暂存的 DELETE 信息自动切至 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let failRefreshD = false
    let resolveDelD!: (res: Response) => void
    let resolveApartD!: (res: Response) => void
    let mainHitsD = 0
    const appD = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const origD = appD.fetch.getMockImplementation()!
    appD.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (failRefreshD) return Response.json({ code: 'ERR', message: '刷新失败' }, { status: 500 })
        return Response.json(p1Project)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        failRefreshD = true
        return new Promise<Response>((resolve) => { resolveDelD = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/apart')) {
        return new Promise<Response>((resolve) => { resolveApartD = resolve })
      }
      if (url.startsWith('/api/screens/main')) {
        mainHitsD += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return origD(url)
    })
    appD.render()
    await appD.settle()
    const runD = await appD.settle()
    getProps(runD, TopBar)!.onToggleEdit()
    const editD = appD.render()

    const delD = getProps(getProps(editD, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    getProps(editD, TopBar)!.onSelectScreen('apart')
    await new Promise<void>((r) => setImmediate(r))

    resolveDelD(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await delD
    await appD.settle()
    expect(mainHitsD).toBe(0)

    // 手动切换 apart 返回 500 -> 即便前面工程刷新也 500 了，仍按暂存的 DELETE 信息自动切至 main
    resolveApartD(Response.json({ code: 'ERR', message: '读取失败' }, { status: 500 }))
    await appD.settle()
    const recoveredD = await appD.settle()
    expect(mainHitsD).toBe(1)
    expect(getProps(recoveredD, EditorShell)?.screen.id).toBe('main')
  })

  it('Round 8 P2-1/P2-2/P2-3: ignores pre-delete project reads, reads live active screen when deleting from main, and cancels in-flight auto-fallback when screen is restored', async () => {
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const p1Project: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
          { id: 'apart', title: '独立画面', file: 'screens/apart.json', kind: 'screen' },
        ],
      },
    }
    const p2Project: ProjectResponse = {
      ...p1Project,
      projectEtag: '"p2"',
      project: { ...p1Project.project, screens: p1Project.project.screens.filter((s) => s.id !== 'lv') },
    }

    // 1. P2-1：删除前由 WS 快照发起的旧工程读取在删除期间返回 p1 + 删除后刷新 500 -> 不误判为恢复，仍自动切至 main
    let resolvePreDeleteRead!: (res: Response) => void
    let resolveDel1!: (res: Response) => void
    let projectReadStep = 0
    let mainHits1 = 0
    const app1 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig1 = app1.fetch.getMockImplementation()!
    app1.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        projectReadStep += 1
        if (projectReadStep === 1) return Response.json(p1Project) // 初始加载
        if (projectReadStep === 2) {
          // 删除前 WS tag_snapshot 触发的旧工程读取（挂起）
          return new Promise<Response>((resolve) => { resolvePreDeleteRead = resolve })
        }
        return Response.json({ code: 'ERR', message: '删除后刷新失败' }, { status: 500 })
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDel1 = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHits1 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return orig1(url)
    })
    app1.render()
    await app1.settle()
    const run1 = await app1.settle()
    const sock1 = TestSocket.instances[0]!
    sock1.open()
    // WS 首次快照在删除前发起工程读取 #2（暂不返回）
    sock1.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 1, payload: { values: {} } }) })
    await new Promise<void>((r) => setImmediate(r))
    getProps(run1, TopBar)!.onToggleEdit()
    const edit1 = app1.render()

    // 确认删除 lv，期间旧读取 #2 返回 p1
    const del1 = getProps(getProps(edit1, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    resolvePreDeleteRead(Response.json(p1Project))
    await app1.settle()

    // 删除成功返回 p2（随后刷新 #3 返回 500）-> 旧读取 #2 的发起水位在删除之前，绝不误判为恢复
    resolveDel1(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await del1
    await app1.settle()
    const after1 = await app1.settle()
    expect(mainHits1).toBe(1)
    expect(getProps(after1, EditorShell)?.screen.id).toBe('main')

    // 2. P2-2：当前位于默认画面 main 时发起删除 lv（暂缓）-> 用户进入 lv -> DELETE 返回 p2 -> 必须按实时画面 lv 自动切回 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj2 = p1Project
    let resolveDel2!: (res: Response) => void
    let mainHits2 = 0
    const app2 = setupApp({
      search: `?workspace=${WS_A}&screen=main`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig2 = app2.fetch.getMockImplementation()!
    app2.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) return Response.json(currentProj2)
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDel2 = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHits2 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return orig2(url)
    })
    app2.render()
    await app2.settle()
    const run2 = await app2.settle()
    getProps(run2, TopBar)!.onToggleEdit()
    const edit2 = app2.render()
    expect(getProps(edit2, EditorShell)?.screen.id).toBe('main')
    mainHits2 = 0

    // 在 main 上发起删除 lv，随后立即通过顶部标签进入 lv
    const del2 = getProps(getProps(edit2, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    getProps(edit2, TopBar)!.onSelectScreen('lv')
    await app2.settle()
    const onLv2 = await app2.settle()
    expect(getProps(onLv2, EditorShell)?.screen.id).toBe('lv')

    currentProj2 = p2Project
    resolveDel2(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await del2
    await app2.settle()
    const backMain2 = await app2.settle()
    expect(mainHits2).toBe(1)
    expect(getProps(backMain2, EditorShell)?.screen.id).toBe('main')

    // 3. P2-3：自动回退 main 挂起期间外部恢复 p1 -> 迟到 main (200 / 500) 均不得切离已恢复的 lv，也不得误弹失败提示
    for (const lateStatus of [200, 500] as const) {
      renderer.unmount()
      authStore.reset()
      TestSocket.instances.length = 0
      let currentProj3 = p1Project
      let failPostDelRefresh = false
      let resolveLateMain!: (res: Response) => void
      const app3 = setupApp({
        search: `?workspace=${WS_A}&screen=lv`,
        role: 'engineer',
        workspaceEnabled: true,
        mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
      })
      const orig3 = app3.fetch.getMockImplementation()!
      app3.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/project')) {
          if (failPostDelRefresh) return Response.json({ code: 'ERR', message: '刷新失败' }, { status: 500 })
          return Response.json(currentProj3)
        }
        if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
          failPostDelRefresh = true
          return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
        }
        if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
        if (url.startsWith('/api/screens/main')) {
          return new Promise<Response>((resolve) => { resolveLateMain = resolve })
        }
        return orig3(url)
      })
      app3.render()
      await app3.settle()
      const run3 = await app3.settle()
      const sock3 = TestSocket.instances[0]!
      sock3.open()
      getProps(run3, TopBar)!.onToggleEdit()
      const edit3 = app3.render()

      await getProps(getProps(edit3, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
        .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
      await app3.settle()
      // 此时自动回退 GET /api/screens/main 正挂起，外部恢复 p1 到达
      notify.mockClear()
      failPostDelRefresh = false
      currentProj3 = p1Project
      sock3.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p1"' } }) })
      await app3.settle()
      await app3.settle()

      // 释放迟到的 main 响应（200 或 500）：用户必须留在 lv，且不得出现切屏失败提示
      resolveLateMain(lateStatus === 200
        ? Response.json(baseScreen, { headers: { ETag: '"m1"' } })
        : Response.json({ code: 'ERR', message: '失败' }, { status: 500 }))
      await app3.settle()
      const afterLate = await app3.settle()
      expect(getProps(afterLate, EditorShell)?.screen.id).toBe('lv')
      expect(notify.mock.calls.some(([msg]) => String(msg).includes('画面切换失败'))).toBe(false)
    }
  })

  it('Round 9 P2-1..P2-5: blocks late auto-fallback before effect render, flushes deferred reload & reconnect after cancel, scopes cancel token per session, recovers from in-flight deleted target, and ignores late DELETE after p2->p1 restore', async () => {
    const lvScreen: ScreenJson = { ...baseScreen, id: 'lv', title: '低压柜' }
    const lvScreenRev2: ScreenJson = { ...lvScreen, revision: 2, title: '低压柜-新版' }
    const apartScreen: ScreenJson = { ...baseScreen, id: 'apart', title: '独立画面' }
    const p1Project: ProjectResponse = {
      ...baseProject,
      projectEtag: '"p1"',
      project: {
        ...baseProject.project,
        screens: [
          { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
          { id: 'lv', title: '低压柜', file: 'screens/lv.json', kind: 'screen' },
          { id: 'apart', title: '独立画面', file: 'screens/apart.json', kind: 'screen' },
        ],
      },
    }
    const p2Project: ProjectResponse = {
      ...p1Project,
      projectEtag: '"p2"',
      project: { ...p1Project.project, screens: p1Project.project.screens.filter((s) => s.id !== 'lv') },
    }

    // 1. P2-1：恢复工程已落盘但尚未触发 React 渲染/useEffect 时，迟到的 main (200 与 500) 均须被同步拦截
    for (const lateStatus of [200, 500] as const) {
      renderer.unmount()
      authStore.reset()
      TestSocket.instances.length = 0
      let currentProj = p1Project
      let failRefresh = false
      let resolveMain!: (res: Response) => void
      const app1 = setupApp({
        search: `?workspace=${WS_A}&screen=lv`,
        role: 'engineer',
        workspaceEnabled: true,
        mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
      })
      const orig1 = app1.fetch.getMockImplementation()!
      app1.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/project')) {
          if (failRefresh) return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
          return Response.json(currentProj)
        }
        if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
          failRefresh = true
          return Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' })
        }
        if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
        if (url.startsWith('/api/screens/main')) {
          return new Promise<Response>((resolve) => { resolveMain = resolve })
        }
        return orig1(url)
      })
      app1.render()
      await app1.settle()
      const run1 = await app1.settle()
      const sock1 = TestSocket.instances[0]!
      sock1.open()
      getProps(run1, TopBar)!.onToggleEdit()
      const edit1 = app1.render()

      await getProps(getProps(edit1, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
        .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
      await app1.settle()

      // 恢复 p1：仅等待异步刷新完成落盘，刻意不调用 render()/settle() 触发 useEffect，立刻释放迟到的 main 响应
      notify.mockClear()
      sock1.send.mockClear()
      failRefresh = false
      currentProj = p1Project
      sock1.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p1"' } }) })
      await new Promise<void>((r) => setImmediate(r))
      resolveMain(lateStatus === 200
        ? Response.json(baseScreen, { headers: { ETag: '"m1"' } })
        : Response.json({ code: 'ERR', message: '失败' }, { status: 500 }))
      await app1.settle()
      const after1 = await app1.settle()
      expect(getProps(after1, EditorShell)?.screen.id).toBe('lv')
      expect(notify.mock.calls.some(([msg]) => String(msg).includes('画面切换失败'))).toBe(false)
      expect(sock1.send.mock.calls.some(([raw]) => {
        const msg = JSON.parse(String(raw))
        return msg.type === 'subscribe_screen' && msg.screenId === 'main'
      })).toBe(false)
    }

    // 2. P2-2：自动回退期间收到当前画面 lv2 更新与重连核验，取消自动切屏后必须立即冲刷并拉取 lv2
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj2 = p1Project
    let lvRev = 1
    let resolveMain2!: (res: Response) => void
    const app2 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig2 = app2.fetch.getMockImplementation()!
    app2.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/project')) return Response.json(currentProj2)
      if (url.startsWith('/api/screens/lv')) {
        return lvRev === 2
          ? Response.json(lvScreenRev2, { headers: { ETag: '"lv2"' } })
          : Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      }
      if (url.startsWith('/api/screens/main')) {
        return new Promise<Response>((resolve) => { resolveMain2 = resolve })
      }
      return orig2(url)
    })
    app2.render()
    await app2.settle()
    await app2.settle()
    const sock2 = TestSocket.instances[0]!
    sock2.open()
    sock2.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 1, payload: { values: {} } }) })
    await app2.settle()

    // 删除 lv -> main 读取挂起
    currentProj2 = p2Project
    sock2.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p2"' } }) })
    await app2.settle()
    await app2.settle()

    // 期间收到 lv2 更新通知并恢复 p1（触发 cancelScreenSwitch -> cancelLoading -> flushDeferredReloads）
    lvRev = 2
    sock2.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 3, payload: { scope: 'screen', screenId: 'lv', revision: 2, etag: '"lv2"' } }) })
    currentProj2 = p1Project
    sock2.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 4, payload: { scope: 'project', etag: '"p1"' } }) })
    await app2.settle()
    const flushedTree = await app2.settle()
    expect(getProps(flushedTree, HmiCanvas)?.screen.id).toBe('lv')
    expect(getProps(flushedTree, HmiCanvas)?.screen.revision).toBe(2)
    resolveMain2(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await app2.settle()

    // 2b. P2-2 (重连场景)：自动回退期间发生 WS 重连并收到 tag_snapshot，取消自动切屏后必须冲刷重连核验并恢复可写（controlReadonly=false）
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj2b = p1Project
    let lvFetchCount2b = 0
    let resolveMain2b!: (res: Response) => void
    const app2b = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig2b = app2b.fetch.getMockImplementation()!
    app2b.fetch.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/project')) return Response.json(currentProj2b)
      if (url.startsWith('/api/screens/lv')) {
        lvFetchCount2b += 1
        return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      }
      if (url.startsWith('/api/screens/main')) {
        return new Promise<Response>((resolve) => { resolveMain2b = resolve })
      }
      return orig2b(url)
    })
    app2b.render()
    await app2b.settle()
    await app2b.settle()
    const sock2b1 = TestSocket.instances[0]!
    sock2b1.open()
    sock2b1.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 1, payload: { values: {} } }) })
    await app2b.settle()
    lvFetchCount2b = 0

    // 删除 lv -> 自动回退 main 挂起
    currentProj2b = p2Project
    sock2b1.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p2"' } }) })
    await app2b.settle()
    await app2b.settle()

    // 期间断线重连并收到新 tag_snapshot（触发 onReconnect -> reconnectUnverified=true），随后恢复 p1 取消自动回退
    sock2b1.close(1006)
    await new Promise<void>((r) => setTimeout(r, 1200))
    const sock2b2 = TestSocket.instances.at(-1)!
    sock2b2.open()
    sock2b2.onmessage?.({ data: JSON.stringify({ type: 'tag_snapshot', tsMs: 3, payload: { values: {} } }) })
    await app2b.settle()
    currentProj2b = p1Project
    sock2b2.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 4, payload: { scope: 'project', etag: '"p1"' } }) })
    await app2b.settle()
    const afterReconnectCancel = await app2b.settle()
    expect(lvFetchCount2b).toBeGreaterThanOrEqual(1)
    expect(getProps(afterReconnectCancel, HmiCanvas)?.controlReadonly).toBe(false)
    resolveMain2b(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await app2b.settle()

    // 3. P2-3：旧会话自动回退 main 挂起 -> 同账号重登 -> 新会话中用户手动切向 apart（挂起）-> 外部恢复 lv -> apart 必须正常成功不被误取消
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj3 = p1Project
    let mainCalls3 = 0
    let resolveMain3!: (res: Response) => void
    let resolveApart3!: (res: Response) => void
    const app3 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig3 = app3.fetch.getMockImplementation()!
    app3.fetch.mockImplementation(async (url: string) => {
      if (url === '/api/auth/login') return Response.json({ user: { id: 2, username: 'engineer', role: 'engineer' } })
      if (url.startsWith('/api/project')) return Response.json(currentProj3)
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainCalls3 += 1
        if (mainCalls3 === 1) return new Promise<Response>((resolve) => { resolveMain3 = resolve })
        return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
      }
      if (url.startsWith('/api/screens/apart')) {
        return new Promise<Response>((resolve) => { resolveApart3 = resolve })
      }
      return orig3(url)
    })
    app3.render()
    await app3.settle()
    await app3.settle()
    TestSocket.instances[0]!.open()
    // 旧会话删除 lv -> 自动回退 main #1 挂起
    currentProj3 = p2Project
    TestSocket.instances[0]!.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await app3.settle()
    await app3.settle()

    // 同账号重新登录 -> 待新会话就绪后手动切向 apart（挂起）
    await authStore.login('engineer', 'pw')
    await app3.settle()
    await app3.settle()
    const relogged3 = await app3.settle()
    const newSock3 = TestSocket.instances.at(-1)!
    newSock3.open()
    notify.mockClear()
    getProps(relogged3, TopBar)!.onSelectScreen('apart')
    await new Promise<void>((r) => setImmediate(r))

    // 外部恢复 p1（包含 lv），不得取消新会话用户手动切向 apart
    currentProj3 = p1Project
    newSock3.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p1"' } }) })
    await app3.settle()
    await app3.settle()

    resolveApart3(Response.json(apartScreen, { headers: { ETag: '"ap1"' } }))
    await app3.settle()
    const onApart3 = await app3.settle()
    expect(getProps(onApart3, TopBar)?.activeScreenId).toBe('apart')
    expect(notify.mock.calls.some(([msg]) => String(msg).includes('画面切换失败'))).toBe(false)
    resolveMain3(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await app3.settle()

    // 4. P2-4：在 main 发起删除 lv -> 用户点击 lv（读取挂起）-> DELETE 成功且刷新 500 -> 旧 lv 读取返回 200 -> 必须自动回退至 main
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let failRefresh4 = false
    let resolveDel4!: (res: Response) => void
    let resolveLv4!: (res: Response) => void
    let mainHits4 = 0
    const app4 = setupApp({
      search: `?workspace=${WS_A}&screen=main`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig4 = app4.fetch.getMockImplementation()!
    app4.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (failRefresh4) return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
        return Response.json(p1Project)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        failRefresh4 = true
        return new Promise<Response>((resolve) => { resolveDel4 = resolve })
      }
      if (url.startsWith('/api/screens/lv')) {
        return new Promise<Response>((resolve) => { resolveLv4 = resolve })
      }
      if (url.startsWith('/api/screens/main')) {
        mainHits4 += 1
        return Response.json(baseScreen, { headers: { ETag: '"m1"' } })
      }
      return orig4(url)
    })
    app4.render()
    await app4.settle()
    const run4 = await app4.settle()
    getProps(run4, TopBar)!.onToggleEdit()
    const edit4 = app4.render()
    mainHits4 = 0

    const del4 = getProps(getProps(edit4, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    getProps(edit4, TopBar)!.onSelectScreen('lv')
    await new Promise<void>((r) => setImmediate(r))

    resolveDel4(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await del4
    await app4.settle()

    resolveLv4(Response.json(lvScreen, { headers: { ETag: '"lv1"' } }))
    await app4.settle()
    const bouncedBack4 = await app4.settle()
    expect(mainHits4).toBe(1)
    expect(getProps(bouncedBack4, EditorShell)?.screen.id).toBe('main')

    // 5. P2-5：DELETE 挂起期间 WS 已依次推送 p2 -> 恢复 p1 -> 迟到 DELETE 返回且刷新 500 -> 绝不可第二次请求 main 或切离已恢复的 lv
    renderer.unmount()
    authStore.reset()
    TestSocket.instances.length = 0
    let currentProj5 = p1Project
    let failRefresh5 = false
    let resolveDel5!: (res: Response) => void
    let resolveMain5!: (res: Response) => void
    let mainHits5 = 0
    const app5 = setupApp({
      search: `?workspace=${WS_A}&screen=lv`,
      role: 'engineer',
      workspaceEnabled: true,
      mountCanvas: (props) => ({ exportScreen: () => props.screen, getUnsavedAiTxId: () => 0 }),
    })
    const orig5 = app5.fetch.getMockImplementation()!
    app5.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/project')) {
        if (failRefresh5) return Response.json({ code: 'ERR', message: '失败' }, { status: 500 })
        return Response.json(currentProj5)
      }
      if (url.startsWith('/api/screens/lv') && init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => { resolveDel5 = resolve })
      }
      if (url.startsWith('/api/screens/lv')) return Response.json(lvScreen, { headers: { ETag: '"lv1"' } })
      if (url.startsWith('/api/screens/main')) {
        mainHits5 += 1
        return new Promise<Response>((resolve) => { resolveMain5 = resolve })
      }
      return orig5(url)
    })
    app5.render()
    await app5.settle()
    const run5 = await app5.settle()
    const sock5 = TestSocket.instances[0]!
    sock5.open()
    getProps(run5, TopBar)!.onToggleEdit()
    const edit5 = app5.render()

    const del5 = getProps(getProps(edit5, EditorShell)!.projectPanel, ProjectExplorerSidebar)!
      .onDeleteScreen!(p1Project.project.screens[1]!, '"p1"', false)
    await new Promise<void>((r) => setImmediate(r))

    // WS 先推 p2（触发第 1 次自动切屏），随后恢复 p1（取消第 1 次自动切屏）
    currentProj5 = p2Project
    sock5.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project', etag: '"p2"' } }) })
    await app5.settle()
    await app5.settle()
    expect(mainHits5).toBe(1)

    currentProj5 = p1Project
    sock5.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project', etag: '"p1"' } }) })
    await app5.settle()
    await app5.settle()

    // 此时迟到的 DELETE 成功响应才到达，且其后续刷新返回 500：因已完整观测过 p2 -> p1，绝不可再次请求 main
    failRefresh5 = true
    resolveDel5(Response.json({ project: p2Project.project, projectEtag: '"p2"', deletedId: 'lv' }))
    await del5
    await app5.settle()
    const afterLateDel5 = await app5.settle()
    expect(mainHits5).toBe(1)
    expect(getProps(afterLateDel5, EditorShell)?.screen.id).toBe('lv')
    resolveMain5(Response.json(baseScreen, { headers: { ETag: '"m1"' } }))
    await app5.settle()
  })

  it('blocks invalid workspace URL without fetching root and offers return-to-root on 401/403', async () => {
    const invalidApp = setupApp({ search: `?workspace=${WS_A}&workspace=${WS_B}` })
    invalidApp.render()
    const invalidTree = await invalidApp.settle()
    expect(invalidApp.fetch.mock.calls.some(([u]) => String(u).startsWith('/api/project'))).toBe(false)
    const backBtn = findButtonByText(invalidTree, '返回默认工程')
    expect(backBtn).toBeDefined()
    backBtn!.props.onClick!()
    expect(navigatedUrls).toEqual(['/'])

    renderer.unmount()
    navigatedUrls.length = 0
    const deniedApp = setupApp({
      search: `?workspace=${WS_A}`,
      projectStatus: 403,
      projectErrorMessage: '无权访问他人工程',
    })
    deniedApp.render()
    const deniedTree = await deniedApp.settle()
    expect(findButtonByText(deniedTree, '切换账号登录')).toBeDefined()
    const returnFromDenied = findButtonByText(deniedTree, '返回默认工程')
    expect(returnFromDenied).toBeDefined()
    returnFromDenied!.props.onClick!()
    expect(navigatedUrls).toEqual(['/'])

    renderer.unmount()
    navigatedUrls.length = 0
    const unauthApp = setupApp({ search: `?workspace=${WS_A}`, role: null, projectStatus: 401 })
    unauthApp.render()
    const unauthTree = await unauthApp.settle()
    expect(findButtonByText(unauthTree, '立即登录')).toBeDefined()
    expect(findButtonByText(unauthTree, '返回默认工程')).toBeDefined()
  })

  it('removes hmi:direct-write listener while keeping PopupScreenHost props intact', async () => {
    const app = setupApp({ role: 'engineer' })
    app.render()
    await app.settle()
    const tree = await app.settle()

    const popupProps = getProps(tree, PopupScreenHost)
    expect(popupProps).toMatchObject({
      popupScreenId: null,
      readonly: false,
      requireVersionContext: false,
    })

    const writeSpy = vi.spyOn(apiClient, 'writeCommand')
    app.browser.dispatchEvent(new CustomEvent('hmi:direct-write', {
      detail: { nodeId: 'btn-1', tagId: 'VFD.Start', value: true },
    }))
    const after = app.render()
    expect(getProps(after, ConfirmDialog)).toBeUndefined()
    expect(writeSpy).not.toHaveBeenCalled()
  })
})

describe('工程默认主画面和主题', () => {
  const initial = {
    ...baseProject, projectEtag: '"p1"',
    project: {
      ...baseProject.project,
      defaultScreen: 'lv',
      screens: [...baseProject.project.screens, { id: 'lv', title: '低压柜', file: 'screens/lv.json' }],
    },
  }

  async function openSettings(search = `?workspace=${WS_A}&screen=main&edit=1`, start: ProjectResponse = initial) {
    const app = setupApp({ search })
    const base = app.fetch.getMockImplementation()!
    let current = start
    const puts: { url: string; etag: string | null; body: ProjectResponse['project']; finish: (status?: number) => void }[] = []
    app.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!url.startsWith('/api/project')) return base(url)
      if (init?.method !== 'PUT') return Response.json(current)
      const body = JSON.parse(String(init.body))
      return new Promise<Response>((resolve) => {
        puts.push({
          url, etag: new Headers(init.headers).get('If-Match'), body,
          finish(status = 200) {
            if (status === 200) current = { ...current, project: body, projectEtag: `"p${puts.length + 1}"` }
            resolve(Response.json(status === 200 ? current : { message: '保存失败' }, { status }))
          },
        })
      })
    })
    app.render()
    await app.settle()
    await app.settle()
    const top = () => getProps(app.render(), TopBar)!
    const shell = () => getProps(app.render(), EditorShell)!
    const settings = () => {
      const props = shell()
      const panel = createHookRenderer()
      const tree = panel.render(() => {
        const editor = EditorShell(props)
        const inspector = Inspector(getProps(editor, Inspector)!)
        return inspector.type(inspector.props) as ReactNode
      })
      panel.unmount()
      const select = findElement<{ disabled: boolean; onChange: (e: { target: { value: string } }) => void }>(
        tree, (el) => el.type === 'select' && el.props['aria-label'] === '工程默认主题')!.props
      return {
        themeDisabled: select.disabled,
        changeTheme: (value: string) => select.onChange({ target: { value } }),
        setDefault: findButtonByText(tree, '设为工程默认主画面')?.props,
      }
    }
    const getProject = vi.spyOn(apiClient, 'getProject')
    const workspaces = vi.spyOn(apiClient, 'listWorkspaces')
    const diagnostics = vi.spyOn(apiClient, 'getDiagnostics')
    const socket = TestSocket.instances[0]!
    socket.open()
    const reloadProject = () => socket.onmessage!({
      data: JSON.stringify({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'project' } }),
    })
    notify.mockClear()
    return { ...app, top, shell, settings, puts, getProject, workspaces, diagnostics, socket, reloadProject }
  }

  function openProjectMenu(app: Awaited<ReturnType<typeof openSettings>>) {
    app.shell().onLibraryTabChange!('project')
    Object.assign(document, { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const sidebar = createHookRenderer()
    const draw = () => {
      const props = getProps(app.shell().projectPanel, ProjectExplorerSidebar)!
      return sidebar.render(() => ProjectExplorerSidebar(props))
    }
    findElement<{ onClick: () => void }>(draw(), el => el.props['aria-label'] === 'Demo 更多操作')!.props.onClick()
    return { sidebar, draw }
  }

  it('画面设置保存时携带当前版本，两项共用保存状态，只有工程主题保存会清除快捷预览', async () => {
    const app = await openSettings()
    app.top().onToggleTheme()
    expect(app.top().theme).toBe('control-dark')
    const form = app.settings()
    form.changeTheme('engineering-light')
    expect(app.puts).toHaveLength(0)
    form.setDefault!.onClick!()
    form.changeTheme('control-dark')
    expect(app.puts).toHaveLength(1)
    expect(app.puts[0]).toMatchObject({
      url: `/api/project?workspace=${WS_A}`, etag: '"p1"', body: { ...initial.project, defaultScreen: 'main' },
    })
    expect(app.settings().themeDisabled).toBe(true)
    expect(app.settings().setDefault?.disabled).toBe(true)
    app.puts[0].finish()
    await app.settle()
    expect(app.shell().defaultScreenId).toBe('main')
    expect(app.settings().setDefault).toBeUndefined()
    expect(app.top().theme).toBe('control-dark')
    expect(app.getProject).toHaveBeenCalledOnce()
    expect(app.workspaces).toHaveBeenCalledOnce()
    expect(app.diagnostics).toHaveBeenCalledOnce()
    app.top().onToggleTheme()
    expect(app.top().theme).toBe('engineering-light')
    app.settings().changeTheme('control-dark')
    expect(app.puts[1]).toMatchObject({
      url: `/api/project?workspace=${WS_A}`, etag: '"p2"', body: { ...app.puts[0].body, defaultTheme: 'control-dark' },
    })
    app.puts[1].finish()
    await app.settle()
    expect(app.shell().projectDefaultTheme).toBe('control-dark')
    expect(app.top().theme).toBe('control-dark')
    expect(app.settings().themeDisabled).toBe(false)
  })

  it('从工程目录切换默认主题，切到控件页后仍会刷新工程，右侧不能重复提交', async () => {
    const app = await openSettings()
    app.top().onToggleTheme()
    app.top().onToggleTheme()
    const { sidebar, draw } = openProjectMenu(app)
    findButtonByText(draw(), '默认主题：切换为暗色中控')!.props.onClick!()
    app.shell().onLibraryTabChange!('widgets')
    sidebar.unmount()
    expect(app.settings().themeDisabled).toBe(true)
    app.settings().setDefault!.onClick!()
    expect(app.puts).toHaveLength(1)
    expect(app.puts[0].body).toEqual({ ...initial.project, defaultTheme: 'control-dark' })
    app.puts[0].finish()
    await app.settle()
    expect(app.top().theme).toBe('control-dark')
    expect(app.shell().projectDefaultTheme).toBe('control-dark')
    expect(app.workspaces).toHaveBeenCalledOnce()
  })

  it('卸载应用后旧保存不能触发刷新或提示', async () => {
    const app = await openSettings()
    app.settings().changeTheme('control-dark')
    renderer.unmount()
    const writes = renderer.stateWrites
    app.puts[0].finish()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(renderer.stateWrites).toBe(writes)
    expect(app.getProject).not.toHaveBeenCalled()
    expect(app.workspaces).not.toHaveBeenCalled()
    expect(app.diagnostics).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it.each([409, 500])('保存失败 (%i) 保留临时预览，发生版本冲突时重新读取工程', async (status) => {
    const app = await openSettings()
    app.top().onToggleTheme()
    app.settings().changeTheme('control-dark')
    app.puts[0].finish(status)
    await app.settle()
    expect(app.getProject).toHaveBeenCalledTimes(status === 409 ? 1 : 0)
    expect(app.workspaces).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(status === 409 ? '版本冲突' : '保存失败'), status === 409 ? 'warn' : 'error')
    expect(app.top().theme).toBe('control-dark')
    expect(app.shell().projectDefaultTheme).toBe('engineering-light')
    expect(app.settings().themeDisabled).toBe(false)
  })

  it('重新登录后可立即提交，旧保存成功不能刷新工程、清除预览或解锁新请求', async () => {
    const app = await openSettings('?screen=main&edit=1')
    app.settings().changeTheme('control-dark')
    vi.spyOn(apiClient, 'login').mockResolvedValue({ user: authStore.getState().user! })
    await authStore.login('engineer', 'pw')
    await app.settle()
    app.top().onToggleTheme()
    expect(app.settings().themeDisabled).toBe(false)
    app.settings().setDefault!.onClick!()
    expect(app.puts).toHaveLength(2)
    app.getProject.mockClear()
    app.workspaces.mockClear()
    app.diagnostics.mockClear()
    notify.mockClear()
    app.puts[0].finish()
    await app.settle()
    expect(app.top().theme).toBe('control-dark')
    expect(app.settings().themeDisabled).toBe(true)
    expect(app.getProject).not.toHaveBeenCalled()
    expect(app.workspaces).not.toHaveBeenCalled()
    expect(app.diagnostics).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    app.puts[1].finish()
    await app.settle()
    expect(app.shell().defaultScreenId).toBe('main')
    expect(app.settings().themeDisabled).toBe(false)
  })

  it('切换工作区后忽略旧工程的保存结果', async () => {
    const app = await openSettings()
    app.top().onToggleTheme()
    app.settings().changeTheme('control-dark')
    app.browser.location.search = `?workspace=${WS_B}`
    app.puts[0].finish()
    await app.settle()
    expect(app.getProject).not.toHaveBeenCalled()
    expect(app.top().theme).toBe('control-dark')
    expect(notify).not.toHaveBeenCalled()
  })

  it('刷新期间失去编辑权限，迟到的工程读取不能改变主题', async () => {
    const app = await openSettings('?screen=main&edit=1')
    let accept!: (project: ProjectResponse) => void
    app.getProject.mockReturnValueOnce(new Promise(resolve => { accept = resolve }))
    app.settings().changeTheme('control-dark')
    app.puts[0].finish()
    await app.settle()
    expect(app.getProject).toHaveBeenCalledOnce()
    app.setRole('operator')
    await authStore.refresh()
    accept({ ...initial, project: app.puts[0].body, projectEtag: '"p2"' })
    await app.settle()
    expect(app.top().theme).toBe('engineering-light')
    expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'success')
  })

  it.each(['降为操作员', '切换账号', '卸载应用', '切换工作区'])('根工程重命名遇到本地版本冲突，%s后旧刷新不能更新工程或请求诊断', async (change) => {
    const app = await openSettings('?screen=main&edit=1')
    const { sidebar, draw } = openProjectMenu(app)
    findButtonByText(draw(), '重命名工程')!.props.onClick!()
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      draw(), el => el.props['aria-label'] === '工程名称')!.props.onChange({ target: { value: '本地名称' } })
    app.getProject.mockResolvedValueOnce({ ...initial, projectEtag: '"p2"', project: { ...initial.project, name: '最新名称' } })
    app.reloadProject()
    await app.settle()
    expect(app.top().projectName).toBe('最新名称')
    const refresh = deferred<ProjectResponse>()
    app.getProject.mockReturnValueOnce(refresh.promise)
    findElement<{ onSubmit: (e: { preventDefault: () => void }) => void }>(draw(),
      el => el.type === 'form' && el.props.className === 'hmi-tree__rename')!.props.onSubmit({ preventDefault: vi.fn() })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('版本冲突'), 'warn')
    expect(app.puts).toHaveLength(0)
    expect(app.getProject.mock.results.at(-1)?.value).toBe(refresh.promise)
    await app.settle()
    sidebar.unmount()
    if (change === '卸载应用') {
      renderer.unmount()
    } else if (change === '切换工作区') {
      app.browser.location.search = `?workspace=${WS_B}`
    } else {
      const before = authStore.getState()
      app.setRole(change === '降为操作员' ? 'operator' : 'admin')
      const after = await authStore.refresh()
      if (change === '降为操作员') expect(after.sessionVersion).toBe(before.sessionVersion)
      else expect(after.user?.id).not.toBe(before.user?.id)
    }
    const writes = renderer.stateWrites
    app.diagnostics.mockClear()
    refresh.resolve({ ...initial, projectEtag: '"p3"', project: { ...initial.project, name: '迟到名称', defaultTheme: 'control-dark' } })
    await new Promise<void>(resolve => setImmediate(resolve))
    if (change === '卸载应用') expect(renderer.stateWrites).toBe(writes)
    else expect(app.top()).toMatchObject({ theme: 'engineering-light', projectName: '最新名称' })
    expect(app.diagnostics).not.toHaveBeenCalled()
  })

  it.each(['实时连接中断后重连', '另一次工程读取失败'])('保存主题时%s，保留顶栏暗色预览并提示工程尚未同步', async (change) => {
    const app = await openSettings()
    app.top().onToggleTheme()
    const refresh = deferred<ProjectResponse>()
    app.getProject.mockReturnValueOnce(refresh.promise)
    app.settings().changeTheme('control-dark')
    expect(app.puts[0].body.defaultTheme).toBe('control-dark')
    app.puts[0].finish()
    await app.settle()
    expect(app.getProject).toHaveBeenCalledOnce()
    if (change === '实时连接中断后重连') {
      app.socket.close(1006)
      app.browser.dispatchEvent(new Event('online'))
      expect(TestSocket.instances).toHaveLength(2)
      TestSocket.instances[1]!.open()
    } else {
      app.getProject.mockRejectedValueOnce(new HmiApiError(500, null))
      app.reloadProject()
      await app.settle()
      expect(app.getProject).toHaveBeenCalledTimes(2)
    }
    refresh.resolve({ ...initial, project: app.puts[0].body, projectEtag: '"p2"' })
    await app.settle()
    expect(app.shell().projectDefaultTheme).toBe('engineering-light')
    expect(app.top().theme).toBe('control-dark')
    expect(app.settings().themeDisabled).toBe(false)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('尚未同步'), 'warn')
    expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'success')
  })

  it.each(['主题', '主画面'])('另一轮刷新已采用新默认%s 时，较早读取失效仍确认保存成功', async (field) => {
    const app = await openSettings()
    const refresh = deferred<ProjectResponse>()
    app.getProject.mockReturnValueOnce(refresh.promise)
    app.top().onToggleTheme()
    if (field === '主题') {
      app.top().onToggleTheme()
      app.settings().changeTheme('control-dark')
    } else app.settings().setDefault!.onClick!()
    app.puts[0].finish()
    await app.settle()
    app.getProject.mockResolvedValueOnce({ ...initial, project: { ...app.puts[0].body, name: '新名称' }, projectEtag: '"p3"' })
    app.reloadProject()
    await app.settle()
    expect(app.top().projectName).toBe('新名称')
    refresh.resolve({ ...initial, project: app.puts[0].body, projectEtag: '"p2"' })
    await app.settle()
    expect(app.top()).toMatchObject({ theme: 'control-dark', projectName: '新名称' })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(field), 'success')
  })

  it('保存默认主画面后新目录仍指向原画面时，不提示已切换', async () => {
    const app = await openSettings()
    const refresh = deferred<ProjectResponse>()
    app.getProject.mockReturnValueOnce(refresh.promise)
    app.settings().setDefault!.onClick!()
    app.puts[0].finish()
    await app.settle()
    app.getProject.mockResolvedValueOnce({ ...initial, projectEtag: '"p3"' })
    app.reloadProject()
    await app.settle()
    refresh.resolve({ ...initial, project: app.puts[0].body, projectEtag: '"p2"' })
    await app.settle()
    expect(app.shell().defaultScreenId).toBe('lv')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('尚未同步'), 'warn')
    expect(notify).not.toHaveBeenCalledWith(expect.anything(), 'success')
  })

  it.each(['popup', 'screen'] as const)('外部删除 %s 后保留未保存的草稿，画面设置不再提供设为默认主画面的操作', async (kind) => {
    const screens = initial.project.screens.map(entry => entry.id === 'main' ? { ...entry, kind } : entry)
    const app = await openSettings('?screen=main&edit=1', { ...initial, project: { ...initial.project, screens } })
    expect(app.shell().screenEntries?.find(entry => entry.id === 'main')?.kind).toBe(kind)
    expect(Boolean(app.settings().setDefault)).toBe(kind === 'screen')
    app.shell().onMetaChange({ width: 1320 })
    app.getProject.mockResolvedValueOnce({
      ...initial, projectEtag: '"p2"', project: { ...initial.project, screens: screens.filter(entry => entry.id !== 'main') },
    })
    app.reloadProject()
    await app.settle()
    expect(app.shell().screen.id).toBe('main')
    expect(app.shell().meta.width).toBe(1320)
    expect(app.shell().screenEntries?.some(entry => entry.id === 'main')).toBe(false)
    expect(app.settings().setDefault).toBeUndefined()
    expect(app.shell().onSetDefaultScreen).toBeUndefined()
    expect(app.puts).toHaveLength(0)
  })
})

describe('删除画面时的工程刷新与实时订阅', () => {
  const entry = { id: 'lv', title: '低压柜', file: 'screens/lv.json' }
  const lv = { screen: { ...baseScreen, id: entry.id, title: entry.title }, etag: '"lv1"' }
  const main = { screen: baseScreen, etag: '"m1"' }
  const p1 = {
    ...baseProject, projectEtag: '"p1"',
    project: { ...baseProject.project, screens: [...baseProject.project.screens, entry] },
  }
  const p2 = { ...baseProject, projectEtag: '"p2"' }
  const deleted = { deletedId: entry.id, project: p2.project, projectEtag: p2.projectEtag }

  async function openLowVoltageScreen(search = `?workspace=${WS_A}&screen=lv`) {
    const app = setupApp({ search })
    const getProject = vi.spyOn(apiClient, 'getProject').mockResolvedValue(p1)
    const getScreen = vi.spyOn(apiClient, 'getScreen').mockResolvedValueOnce(lv).mockResolvedValue(main)
    const remove = vi.spyOn(apiClient, 'deleteScreen').mockResolvedValue(deleted)
    app.render()
    await app.settle()
    const run = await app.settle()
    const socket = TestSocket.instances[0]!
    socket.open()
    const emit = (type: string, payload: unknown) => {
      socket.onmessage?.({ data: JSON.stringify({ type, tsMs: 1, payload }) })
    }
    const reload = (next: ProjectResponse | Promise<ProjectResponse>) => {
      getProject.mockReturnValueOnce(Promise.resolve(next))
      emit('project_reloaded', { scope: 'project' })
    }
    const startDelete = () => {
      getProps(run, TopBar)!.onToggleEdit()
      const { projectPanel } = getProps(app.render(), EditorShell)!
      return getProps(projectPanel, ProjectExplorerSidebar)!.onDeleteScreen!(entry, p1.projectEtag, false)
    }
    expect(getProps(run, HmiCanvas)?.screen.id).toBe('lv')
    getScreen.mockClear()
    socket.send.mockClear()
    return { ...app, socket, emit, reload, getScreen, getProject, remove, startDelete }
  }

  async function loginAgain() {
    vi.spyOn(apiClient, 'login').mockResolvedValue({ user: authStore.getState().user! })
    await authStore.login('engineer', 'pw')
    expect(TestSocket.instances).toHaveLength(2)
    const replacement = TestSocket.instances[1]!
    replacement.open()
    return replacement
  }

  function expectNoFallbackError(tree: ReactNode) {
    const overlays = getProps(getProps(tree, EditorShell)?.overlays ?? tree, ScreenOverlays)!
    expect(notify).not.toHaveBeenCalledWith('画面切换失败，请检查服务端连接。', 'error')
    expect(findButtonByText(overlays.leading, '重试切换默认画面')).toBeUndefined()
  }

  it.each([200, 500])('根工程删除后刷新失败，重新登录后忽略旧的自动切屏响应 %i', async (status) => {
    const app = await openLowVoltageScreen('?screen=lv')
    const target = deferred<ScreenVersion>()
    app.getProject.mockRejectedValueOnce(new HmiApiError(500, null))
    app.getScreen.mockReturnValueOnce(target.promise)
    await app.startDelete()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('main')

    const replacement = await loginAgain()
    expect(getProps(app.render(), TopBar)?.switching).toBe(false)
    if (status === 200) target.resolve(main)
    else target.reject(new HmiApiError(status, null))
    const tree = await app.settle()
    expect(getProps(tree, EditorShell)?.screen.id).toBe('lv')
    expect(getProps(tree, TopBar)?.switching).toBe(false)
    expect(replacement.send.mock.calls.map(([raw]) => JSON.parse(String(raw)))).toEqual([
      { type: 'subscribe_screen', screenId: 'lv' },
    ])
    expect(app.getScreen).toHaveBeenCalledOnce()
    expectNoFallbackError(tree)
  })

  it('根工程重新登录后，旧目录不重复触发自动切屏，新目录确认缺失后仍可切屏', async () => {
    const app = await openLowVoltageScreen('?screen=lv')
    const first = deferred<ScreenVersion>()
    app.getScreen.mockReturnValueOnce(first.promise)
    app.reload(p2)
    await app.settle()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('main')

    const replacement = await loginAgain()
    await app.settle()
    expect(getProps(await app.settle(), HmiCanvas)?.screen.id).toBe('lv')
    expect(app.getScreen).toHaveBeenCalledOnce()

    app.getProject.mockResolvedValueOnce(p2)
    replacement.onmessage?.({ data: JSON.stringify({ type: 'project_reloaded', tsMs: 2, payload: { scope: 'project' } }) })
    await app.settle()
    expect(getProps(await app.settle(), HmiCanvas)?.screen.id).toBe('main')
    expect(app.getScreen.mock.calls).toEqual([['main'], ['main']])
    first.reject(new HmiApiError(500, null))
    expectNoFallbackError(await app.settle())
  })

  it.each([true, false])('根工程删除后等待手动切屏失败，仅原会话自动切至 main（重新登录 %s）', async (relogin) => {
    const app = await openLowVoltageScreen('?screen=lv')
    const apart = { id: 'apart', title: '其他画面', file: 'screens/apart.json' }
    app.reload({ ...p1, project: { ...p1.project, screens: [...p1.project.screens, apart] } })
    await app.settle()
    const manual = deferred<ScreenVersion>()
    app.getScreen.mockReturnValueOnce(manual.promise)
    app.getProject.mockRejectedValueOnce(new HmiApiError(500, null))
    const done = app.startDelete()
    getProps(app.render(), TopBar)!.onSelectScreen('apart')
    await done
    await app.settle()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('apart')

    if (relogin) await loginAgain()
    manual.reject(new HmiApiError(500, null))
    await app.settle()
    const tree = await app.settle()
    expect(app.getScreen.mock.calls).toEqual(relogin ? [['apart']] : [['apart'], ['main']])
    expect(getProps(tree, EditorShell)?.screen.id).toBe(relogin ? 'lv' : 'main')
  })

  it.each([200, 404])('手动重载 lv 期间收到删除通知，重载返回 %i 后只切一次 main', async (status) => {
    const app = await openLowVoltageScreen()
    // 自动读取新版失败，用户点击提示条上的「重新加载磁盘版本」。
    app.getScreen.mockRejectedValueOnce(new HmiApiError(500, null))
    app.emit('project_reloaded', { scope: 'screen', screenId: 'lv', revision: 2, etag: 'lv2' })
    const overlays = getProps(await app.settle(), ScreenOverlays)!
    expect(overlays.pendingReload?.revision).toBe(2)
    const reload = deferred<ScreenVersion>()
    app.getScreen.mockClear().mockReturnValueOnce(reload.promise)
    overlays.onReload()
    app.reload(p2)
    await app.settle()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('lv')
    expectNoFallbackError(await app.settle())

    const writes = renderer.stateWrites
    if (status === 200) reload.resolve(lv)
    else reload.reject(new HmiApiError(status, null))
    await new Promise<void>((resolve) => setImmediate(resolve))
    // 失败时也必须通知 React，不能依赖无关的下次渲染重新检查删除。
    expect(renderer.stateWrites).toBeGreaterThan(writes)
    app.render()
    const tree = await app.settle()
    expect(app.getScreen.mock.calls).toEqual([['lv'], ['main']])
    expect(getProps(tree, HmiCanvas)?.screen.id).toBe('main')
    expectNoFallbackError(tree)
  })

  it('采用 main 后立即恢复 lv 时，main 的订阅和失电状态仍与画布一致', async () => {
    const app = await openLowVoltageScreen()
    const target = deferred<ScreenVersion>()
    const restored = deferred<ProjectResponse>()
    app.getScreen.mockReturnValueOnce(target.promise)
    app.reload(p2)
    await app.settle()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('main')

    // 同一轮依次排入画面采用、工程恢复，恢复会先于切屏调用方的 await 返回。
    app.reload(restored.promise)
    target.resolve(main)
    restored.resolve(p1)
    const tree = await app.settle()
    expect(getProps(tree, HmiCanvas)?.screen.id).toBe('main')
    expect(getProps(tree, TopBar)?.screens).toContainEqual(entry)
    expect(app.socket.send.mock.calls.map(([raw]) => JSON.parse(String(raw)))).toEqual([
      { type: 'subscribe_screen', screenId: 'main' },
    ])
    app.emit('topology_state', { screenId: 'main', nodes: { supply: 'deenergized' }, edges: {} })
    expect(realtimeStore.getTopology('main')?.nodes.supply).toBe('deenergized')
  })

  it('取消自动切屏后补读 lv 时，画布和操作面板一直保持只读直到新版返回', async () => {
    const app = await openLowVoltageScreen()
    const target = deferred<ScreenVersion>()
    const revised = deferred<ScreenVersion>()
    app.getScreen.mockReturnValueOnce(target.promise).mockReturnValueOnce(revised.promise)
    app.reload(p2)
    await app.settle()
    app.getProject.mockResolvedValueOnce(p2)
    app.emit('project_reloaded', { scope: 'screen', screenId: 'lv', revision: 2, etag: 'lv2' })
    const queued = await app.settle()
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('main')
    expect(getProps(queued, HmiCanvas)?.controlReadonly).toBe(true)
    expect(getProps(queued, FaceplateHost)?.reloading).toBe(true)
    app.reload(p1)
    await app.settle()
    target.resolve(main)
    const reading = await app.settle()
    expect(app.getScreen.mock.calls).toEqual([['main'], ['lv']])
    expect(getProps(reading, HmiCanvas)?.screen).toMatchObject({ id: 'lv', revision: 1 })
    expect(getProps(reading, HmiCanvas)?.controlReadonly).toBe(true)
    expect(getProps(reading, FaceplateHost)?.reloading).toBe(true)

    revised.resolve({ screen: { ...lv.screen, revision: 2 }, etag: '"lv2"' })
    const updated = await app.settle()
    expect(getProps(updated, HmiCanvas)?.screen.revision).toBe(2)
    expect(getProps(updated, HmiCanvas)?.controlReadonly).toBe(false)
    expect(getProps(updated, FaceplateHost)?.reloading).toBe(false)
  })

  it('删除前发出的 p1 先返回时，之后收到的 p2 不能把旧 p1 当成恢复', async () => {
    const app = await openLowVoltageScreen()
    const oldRead = deferred<ProjectResponse>()
    const deletion = deferred<typeof deleted>()
    const target = deferred<ScreenVersion>()
    app.reload(oldRead.promise)
    app.remove.mockReturnValueOnce(deletion.promise)
    app.getScreen.mockReturnValueOnce(target.promise)
    const done = app.startDelete()
    oldRead.resolve(p1)
    await app.settle()
    app.getProject.mockRejectedValueOnce(new Error('工程暂不可读'))
    deletion.resolve(deleted)
    await done
    expect(app.getScreen).toHaveBeenCalledExactlyOnceWith('main')
    app.reload(p2)
    await app.settle()
    target.resolve(main)
    const tree = await app.settle()
    expect(getProps(tree, EditorShell)?.screen.id).toBe('main')
    expect(app.getScreen).toHaveBeenCalledOnce()
  })

  it.each(['前', '后'])('两次相同 p2 之间恢复 p1 且没有中间渲染，旧请求在第二次切屏%s返回', async (when) => {
    const app = await openLowVoltageScreen()
    const first = deferred<ScreenVersion>()
    const second = deferred<ScreenVersion>()
    app.getScreen.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    app.reload(p2)
    await app.settle()
    expect(app.getScreen).toHaveBeenCalledOnce()
    app.reload(p1)
    await Promise.resolve()
    app.reload(p2)
    await Promise.resolve()
    if (when === '前') first.resolve(main)
    const pending = await app.settle()
    expect(getProps(pending, HmiCanvas)?.screen.id).toBe('lv')
    expect(app.getScreen.mock.calls).toEqual([['main'], ['main']])
    if (when === '后') {
      first.resolve(main)
      const stillLoading = await app.settle()
      expect(getProps(stillLoading, TopBar)?.switching).toBe(true)
      expect(getProps(stillLoading, HmiCanvas)?.screen.id).toBe('lv')
    }
    second.resolve(main)
    expect(getProps(await app.settle(), HmiCanvas)?.screen.id).toBe('main')
    expect(app.socket.send).toHaveBeenCalledOnce()
  })

  it('同账号重新登录后，旧删除请求的刷新结果不能再触发提示、诊断和切屏', async () => {
    const app = await openLowVoltageScreen()
    const refresh = deferred<ProjectResponse>()
    app.getProject.mockReturnValueOnce(refresh.promise)
    const done = app.startDelete()
    await app.settle()
    expect(app.getProject.mock.results.at(-1)?.value).toBe(refresh.promise)
    vi.spyOn(apiClient, 'login').mockResolvedValue({ user: authStore.getState().user! })
    await authStore.login('engineer', 'pw')
    await app.settle()
    const diagnostics = vi.spyOn(apiClient, 'getDiagnostics')
    const workspaces = vi.spyOn(apiClient, 'listWorkspaces')
    notify.mockClear()
    refresh.resolve(p2)
    await done
    const tree = await app.settle()
    expect(notify).not.toHaveBeenCalledWith('已删除「低压柜」', 'success')
    expect(diagnostics).not.toHaveBeenCalled()
    expect(workspaces).not.toHaveBeenCalled()
    expect(app.getScreen).not.toHaveBeenCalled()
    expect(getProps(tree, TopBar)?.activeScreenId).toBe('lv')
  })

  it('根工程删除后刷新期间失去编辑权限，即使登录编号不变也忽略这次刷新', async () => {
    const app = await openLowVoltageScreen('?screen=lv')
    const refresh = deferred<ProjectResponse>()
    const version = authStore.getState().sessionVersion
    app.getProject.mockReturnValueOnce(refresh.promise)
    const done = app.startDelete()
    await app.settle()
    expect(app.getProject.mock.results.at(-1)?.value).toBe(refresh.promise)
    app.setRole('operator')
    await authStore.refresh()
    expect(authStore.getState().sessionVersion).toBe(version)
    const diagnostics = vi.spyOn(apiClient, 'getDiagnostics')
    notify.mockClear()
    refresh.resolve(p2)
    await done
    await app.settle()
    expect(app.getScreen).not.toHaveBeenCalled()
    expect(diagnostics).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalledWith('已删除「低压柜」', 'success')
  })

  it('迟到的 DELETE 仍记得 p2 后的恢复，即使又接受了 205 次相同 p1', async () => {
    const app = await openLowVoltageScreen()
    const deletion = deferred<typeof deleted>()
    app.remove.mockReturnValueOnce(deletion.promise)
    const done = app.startDelete()
    app.reload(p2)
    await Promise.resolve()
    app.reload(p1)
    await app.settle()
    for (let i = 0; i < 205; i++) {
      app.reload(p1)
      await Promise.resolve()
    }
    expect(app.getScreen).not.toHaveBeenCalled()
    app.getProject.mockRejectedValueOnce(new Error('工程暂不可读'))
    deletion.resolve(deleted)
    await done
    expect(getProps(await app.settle(), EditorShell)?.screen.id).toBe('lv')
    expect(app.getScreen).not.toHaveBeenCalled()
  })
})

describe('WorkspaceManagerModal UI workflows', () => {
  it('renders project list, creates blank/current, publishes with dirty confirmation, copies/restores, exports, and navigates', async () => {
    const projects: WorkspaceProjectSummary[] = [
      {
        id: WS_A,
        name: '试验站仿真A',
        versions: [
          { id: VER_1, createdAt: 1734600000000 },
        ],
      },
    ]
    const listSpy = vi.spyOn(apiClient, 'listWorkspaces').mockResolvedValue({ projects })
    const createSpy = vi.spyOn(apiClient, 'createWorkspace').mockResolvedValue({ id: WS_B, name: '空白新工程', versions: [] })
    const publishSpy = vi.spyOn(apiClient, 'publishWorkspace').mockResolvedValue({ id: '22222222222222222222222222222222', createdAt: 1734605000000 })
    const copySpy = vi.spyOn(apiClient, 'copyWorkspace').mockResolvedValue({ id: WS_B, name: '试验站仿真A 恢复草稿', versions: [] })
    const exportSpy = vi.spyOn(apiClient, 'exportWorkspace').mockResolvedValue({ blob: new Blob(['PK']), filename: 'a.zip' })
    const onNavigate = vi.fn()
    const onClose = vi.fn()

    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
    renderer = createHookRenderer()
    const renderModal = (hasUnsavedChanges = true) => renderer.render(() =>
      WorkspaceManagerModal({
        open: true,
        currentWorkspaceId: WS_A,
        currentVersionId: null,
        hasUnsavedChanges,
        onClose,
        onNavigate,
        onNotify: notify,
      }),
    )

    renderModal(true)
    await new Promise<void>((r) => setImmediate(r))
    const loaded = renderModal(true)
    expect(listSpy).toHaveBeenCalledTimes(1)

    // 创建空白工程
    const nameInput = findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      loaded,
      (el) => el.type === 'input' && el.props['aria-label'] === '新工程名称',
    )!
    nameInput.props.onChange({ target: { value: '空白新工程' } })
    const withName = renderModal(true)
    findButtonByText(withName, '新建空白')!.props.onClick!()
    await new Promise<void>((r) => setImmediate(r))
    expect(createSpy).toHaveBeenCalledWith({ name: '空白新工程', template: 'blank' })

    // 复制站点默认工程
    const afterCreate = renderModal(true)
    findElement<{ onChange: (e: { target: { value: string } }) => void }>(
      afterCreate,
      (el) => el.type === 'input' && el.props['aria-label'] === '新工程名称',
    )!.props.onChange({ target: { value: '样例副本' } })
    const withCopyName = renderModal(true)
    findButtonByText(withCopyName, '复制默认工程')!.props.onClick!()
    await new Promise<void>((r) => setImmediate(r))
    expect(createSpy).toHaveBeenLastCalledWith({ name: '样例副本', template: 'current' })

    // 当前草稿有未保存修改时，发布前弹出内联确认。
    const beforePub = renderModal(true)
    findButtonByText(beforePub, '发布只读版本')!.props.onClick!()
    expect(publishSpy).not.toHaveBeenCalled()
    const confirming = renderModal(true)
    findButtonByText(confirming, '发布已保存版本')!.props.onClick!()
    await new Promise<void>((r) => setImmediate(r))
    expect(publishSpy).toHaveBeenCalledWith(WS_A)

    // 从历史发布版恢复为新草稿（不覆盖旧草稿）。
    const afterPub = renderModal(true)
    findButtonByText(afterPub, '恢复为新草稿')!.props.onClick!()
    const restoreTree = renderModal(true)
    findButtonByText(restoreTree, '确认生成')!.props.onClick!()
    await new Promise<void>((r) => setImmediate(r))
    expect(copySpy).toHaveBeenCalledWith(WS_A, { name: '试验站仿真A 恢复草稿', version: VER_1 })

    // 导出备份与打开历史只读版 / 返回默认工程
    const exportTree = renderModal(true)
    findButtonByText(exportTree, '导出备份')!.props.onClick!()
    await new Promise<void>((r) => setImmediate(r))
    expect(exportSpy).toHaveBeenCalledWith(WS_A, { version: undefined })

    findButtonByText(exportTree, '打开只读版')!.props.onClick!()
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: WS_A, versionId: VER_1 })
    expect(findButtonByText(exportTree, '返回默认工程')).toBeUndefined()
  })
})
