import type { ComponentProps, ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import { CanvasContextMenu } from '../canvas/CanvasContextMenu'
import * as selectInteraction from '../components/selectInteraction'
import { Tooltip } from '../components/Tooltip'
import type {
  AlarmEvent, AuthMeResponse, DataSourceMode, HmiRole, ProjectResponse, ScreenJson, TagDefinition,
} from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { EditorShell } from '../editor/EditorShell'
import { AiSidebar } from '../ai/AiSidebar'
import { AuditDrawer } from '../panels/AuditDrawer'
import { LoginModal } from '../panels/LoginModal'
import { UserManagementModal } from '../panels/UserManagementModal'
import { alarmAudio } from '../services/alarmAudio'
import { apiClient } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import App, { navScreenId } from './App'
import { ConfirmDialog } from './confirm'
import { DiagnosticsDialog } from './DiagnosticsDialog'
import { FaceplateHost } from './FaceplateHost'
import { RunQuickActionBar } from './RunQuickActionBar'
import { SimulatorDrawer } from './SimulatorDrawer'
import { ProjectOnboardingModal } from './ProjectOnboardingModal'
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
    screens: [
      { id: 'main', title: 'Main', file: 'screens/main.json' },
      { id: 'alarm', title: 'Alarm', file: 'screens/alarm.json' },
    ],
  },
}
const screen: ScreenJson = {
  id: 'main', schemaVersion: '1.0', revision: 1, title: 'Main',
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}
const urgent: AlarmEvent = {
  id: 1, tagId: 'temperature', priority: 'high', ruleType: 'h', state: 'active_unack',
  triggerValue: 72, raisedAtMs: 1, message: '温度高',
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

  frame(type: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, tsMs: Date.now(), payload }) })
  }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

function findButton(tree: ReactNode, label: string) {
  return findElement<{ onClick: () => void }>(tree,
    (element) => element.type === 'button' && element.props.children === label)
}

function setup(options: {
  role?: HmiRole | null
  readAuth?: boolean
  embed?: boolean
  initialDrift?: boolean
  tags?: TagDefinition[]
  initialScreen?: ScreenJson
  dataSourceMode?: DataSourceMode
  offlineSwitch?: 'allowed' | 'conflict'
  plcEnabled?: boolean
  liveControlEnabled?: boolean
  mountCanvas?: (props: HmiCanvasProps) => Partial<HmiCanvasHandle>
} = {}) {
  let role = options.role === undefined ? 'engineer' : options.role
  let readAuth = options.readAuth ?? false
  let drift = options.initialDrift ?? false
  let disk = options.initialScreen ?? screen
  let dataMode = options.dataSourceMode ?? 'simulator'
  let projectEtag = 'project-1'
  const browser = Object.assign(new EventTarget(), { location: { search: options.embed ? '?mode=embed&readonly=1' : '' } })
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const user = () => role === null ? null : { id: 1, username: role, role }
    if (url === '/api/auth/me') return Response.json({ authenticated: role !== null, user: user() })
    if (url === '/api/auth/login') {
      role = 'viewer'
      return Response.json({ user: user() })
    }
    if (url === '/api/auth/logout') {
      role = null
      return new Response(null, { status: 204 })
    }
    if (url === '/api/project') {
      if (readAuth && role === null) return new Response(null, { status: 401 })
      if (init?.method === 'PUT' && options.offlineSwitch) {
        if (options.offlineSwitch === 'conflict') return new Response(null, { status: 409 })
        dataMode = JSON.parse(String(init.body)).dataSourceMode
        projectEtag += '-next'
      }
      return Response.json({
        ...project, mode: readAuth ? 'production' : 'dev', liveControlEnabled: options.liveControlEnabled,
        ...(options.offlineSwitch ? { projectEtag, workspaceEnabled: dataMode === 'simulator' } : {}),
        project: { ...project.project, dataSourceMode: dataMode },
      })
    }
    if (url === '/api/devices/health') return Response.json({ mode: dataMode, devices: [] })
    if (url === '/api/workspaces' && options.offlineSwitch) return Response.json({ projects: [] })
    if (url === '/api/tags' && options.offlineSwitch) return Response.json({
      devices: [{ id: 'plc', protocol: 's7', enabled: !!options.plcEnabled }], tags: [], values: {},
    }, { headers: { ETag: '"tags-1"' } })
    if (url === '/api/tags') return Response.json({ devices: [], tags: options.tags ?? [], values: {} })
    if (url === '/api/screens/main') return Response.json(disk, { headers: { ETag: `"rev${disk.revision}"` } })
    if (url === '/api/screens/alarm') {
      return Response.json({ ...screen, id: 'alarm', title: 'Alarm' }, { headers: { ETag: '"rev1"' } })
    }
    if (url === '/api/diagnostics') return Response.json({ valid: true, diagnostics: [], errorCount: 0, warningCount: 0 })
    if (url === '/api/simulator/drift') {
      if (init?.method === 'POST') drift = JSON.parse(String(init.body)).enabled
      return Response.json({ enabled: drift })
    }
    if (url === '/api/audit') return new Response(null, { status: 401 })
    throw new Error(`Unexpected request ${url}`)
  })
  vi.stubGlobal('fetch', fetch)
  const render = () => renderer.render(() => {
    // Run the shell in the hook harness, leaving expensive child surfaces as JSX boundaries.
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
  return { browser, fetch, render, settle, setRole: (next: HmiRole | null) => { role = next },
    protectReads: () => { readAuth = true }, setDisk: (next: ScreenJson) => { disk = next } }
}

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  renderer = createHookRenderer()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
})

afterEach(() => {
  renderer.unmount()
  authStore.reset()
  realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 0, payload: { alarms: [] } })
  TestSocket.instances.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  notify.mockClear()
})

it('opens the same project check in run and edit mode and never shows an old success during a refresh', async () => {
  const app = setup()
  const top = (tree: ReactNode) => getProps(tree, TopBar)!
  const markup = (tree: ReactNode) => renderToStaticMarkup(<TopBar {...top(tree)} />)
  app.render()
  await app.settle()
  const run = await app.settle()
  const runBar = markup(run)
  expect(runBar).toContain('data-tone="good" aria-label="工程检查，未发现错误"')
  expect(runBar).toContain('工程检查</button>')
  expect(runBar).not.toContain('0 错误')

  const bar = createHookRenderer()
  const controls = bar.render(() => TopBar(top(run)))
  const check = findElement<{ onClick: () => void }>(controls,
    (item) => item.type === 'button' && item.props['aria-label'] === '工程检查，未发现错误')
  const hint = findElement<{ content: string }>(controls,
    (item) => item.type === Tooltip && item.props.children === check)
  expect(hint?.props.content).toContain('已保存的工程配置、画面和变量绑定')
  expect(hint?.props.content).toContain('不含未保存的草稿和现场报警')
  const diagnostics = vi.spyOn(apiClient, 'getDiagnostics').mockResolvedValueOnce({
    valid: false, errorCount: 2, warningCount: 1,
    diagnostics: (['error', 'warn', 'error'] as const).map((severity, index) => ({
      severity, message: '检查项', code: String(index), file: 'main.json', path: '',
    })),
  })
  check!.props.onClick()
  bar.unmount()
  const loading = app.render()
  expect(getProps(loading, DiagnosticsDialog)).toMatchObject({ open: true, loading: true, report: null })
  expect(markup(loading)).toContain('data-tone="muted" aria-label="工程检查，暂无结果"')

  const checked = await app.settle()
  expect(getProps(checked, DiagnosticsDialog)?.report?.errorCount).toBe(2)
  getProps(checked, DiagnosticsDialog)!.onClose()
  top(checked).onToggleEdit()
  const edit = app.render()
  expect(getProps(edit, EditorShell)).toBeDefined()
  const editBar = markup(edit)
  expect(editBar.match(/aria-label="工程检查/g)).toHaveLength(1)
  expect(editBar).toContain('data-tone="bad" aria-label="工程检查，2 项错误"')
  expect(editBar).toContain('>2 项错误</strong>')
  expect(editBar).toContain('aria-label="报警中心，0 条未确认"')

  diagnostics.mockRejectedValueOnce(new Error('offline'))
  top(edit).onOpenDiagnostics()
  const unavailable = await app.settle()
  expect(getProps(unavailable, DiagnosticsDialog)).toMatchObject({ open: true, loading: false, report: null })
  expect(markup(unavailable)).toContain('data-tone="muted" aria-label="工程检查，暂无结果"')
})

it.each(['users', 'audit'])('lets an open select handle Escape before closing %s', (panel) => {
  const browser = new EventTarget()
  vi.stubGlobal('window', browser)
  vi.spyOn(apiClient, 'listUsers').mockResolvedValue([])
  vi.spyOn(apiClient, 'queryAudit').mockResolvedValue({ items: [], total: 0 })
  const onClose = vi.fn()
  renderer.render(() => panel === 'users'
    ? UserManagementModal({ open: true, onClose, onNotify: notify })
    : AuditDrawer({ open: true, canQuery: true, onClose }))

  const isOpen = vi.spyOn(selectInteraction, 'isOpenSelectTarget').mockReturnValueOnce(true).mockReturnValue(false)
  const escape = () => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
  const first = escape()
  const stop = vi.spyOn(first, 'stopPropagation')
  browser.dispatchEvent(first)
  expect(isOpen).toHaveBeenCalledWith(browser)
  expect(first.defaultPrevented).toBe(false)
  expect(stop).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  browser.dispatchEvent(escape())
  expect(onClose).toHaveBeenCalledOnce()
})

describe('editing authorization', () => {
  it.each(['REST 401', 'WS 1008', 'logout', 'viewer login', 'operator downgrade'] as const)(
    'unmounts the editor and reloads a dirty disk baseline after %s', async (cause) => {
      const app = setup()
      app.render()
      getProps(await app.settle(), TopBar)!.onToggleEdit()
      const editing = app.render()
      getProps(editing, EditorShell)!.onMetaChange({ title: 'Unsaved title' })
      const dirty = app.render()
      expect(getProps(dirty, EditorShell)?.editorState.dirty).toBe(true)
      getProps(dirty, TopBar)!.onToggleEdit()
      expect(getProps(app.render(), ConfirmDialog)).toBeDefined()
      app.setDisk({ ...screen, revision: 2, title: 'Disk title' })

      if (cause === 'REST 401') {
        // Even if /me still returns engineer, expiry invalidates this edit session.
        await expect(apiClient.queryAudit()).rejects.toMatchObject({ status: 401 })
      } else if (cause === 'WS 1008') {
        app.setRole(null)
        TestSocket.instances[0].open()
        TestSocket.instances[0].close(1008)
      } else if (cause === 'logout') {
        getProps(dirty, TopBar)!.onLogout()
      } else if (cause === 'viewer login') {
        await authStore.login('viewer', 'password')
      } else {
        app.setRole('operator')
        await authStore.refresh()
      }

      const downgraded = await app.settle()
      expect(getProps(downgraded, EditorShell)).toBeUndefined()
      expect(getProps(downgraded, HmiCanvas)?.mode).toBe('run')
      const reloaded = await app.settle()
      expect(getProps(reloaded, HmiCanvas)?.screen.title).toBe('Disk title')
      expect(getProps(reloaded, ConfirmDialog)).toBeUndefined()
      expect(getProps(reloaded, LoginModal)?.open).toBe(cause === 'REST 401' || cause === 'WS 1008')
    },
  )

  it('waits for an in-flight save before discarding the draft on role downgrade', async () => {
    const app = setup()
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: 'Saving title' })
    let finishSave!: (version: { screen: ScreenJson; etag: string }) => void
    vi.spyOn(apiClient, 'saveScreen').mockImplementation(() => new Promise((resolve) => { finishSave = resolve }))
    getProps(app.render(), EditorShell)!.onSave()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: 'Newer draft' })

    app.setRole('viewer')
    await authStore.refresh()
    expect(getProps(app.render(), EditorShell)).toBeUndefined()
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/screens/main')).toHaveLength(1)
    const saved = { ...screen, revision: 2, title: 'Saving title' }
    app.setDisk(saved)
    finishSave({ screen: saved, etag: '"rev2"' })
    await app.settle()
    expect(getProps(await app.settle(), HmiCanvas)?.screen).toEqual(saved)
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/screens/main')).toHaveLength(2)
  })

  it('reloads a retained draft even when the canvas and metadata are locally clean', async () => {
    const app = setup()
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    const editing = app.render()
    const editor = getProps(editing, EditorShell)!
    const canvas = getProps(editing, HmiCanvas)!
    const saved = { ...screen, revision: 2, title: 'Saved revision' }
    vi.spyOn(apiClient, 'saveScreen').mockResolvedValue({ screen: saved, etag: '"rev2"' })
    editor.onSave()
    canvas.onDraftMutation?.(canvas.screen)
    canvas.onEditorStateChange?.({ ...editor.editorState, dirty: false }, screen, canvas.screen)
    app.setDisk(saved)
    const retained = getProps(await app.settle(), EditorShell)!
    expect(retained.revision).toBe(2)
    expect(retained.editorState.dirty).toBe(true)
    expect(retained.meta).toEqual({})

    app.setRole('viewer')
    await authStore.refresh()
    app.render()
    expect(getProps(await app.settle(), HmiCanvas)?.screen).toEqual(saved)
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/screens/main')).toHaveLength(2)
  })
})

it('opens the login modal on a protected production boot and loads screen and WS after login', async () => {
  const app = setup({ role: null, readAuth: true })
  app.render()
  const gated = await app.settle()
  expect(findButton(gated, '立即登录')).toBeDefined()
  expect(findButton(gated, '重试')).toBeDefined()
  expect(TestSocket.instances).toHaveLength(0)
  expect(app.fetch.mock.calls.some(([url]) => url === '/api/screens/main')).toBe(false)
  const modal = getProps(app.render(), LoginModal)!
  expect(modal.open).toBe(true)
  modal.onClose()
  findButton(app.render(), '立即登录')!.props.onClick()
  expect(getProps(app.render(), LoginModal)?.open).toBe(true)

  const user = await authStore.login('viewer', 'password')
  modal.onSuccess?.(user.username)
  modal.onClose()
  app.render()
  const loaded = await app.settle()
  expect(getProps(loaded, HmiCanvas)?.screen).toEqual(screen)
  expect(getProps(loaded, LoginModal)?.open).toBe(false)
  expect(TestSocket.instances).toHaveLength(1)
})

it('replaces the former session socket before /me completes and accepts expiry only from the current socket', async () => {
  const app = setup()
  app.render()
  const topBar = getProps(await app.settle(), TopBar)!
  const formerSocket = TestSocket.instances[0]
  formerSocket.open()
  topBar.onOpenLogin()
  const loginModal = getProps(app.render(), LoginModal)!
  const user = { id: 2, username: 'engineer-2', role: 'engineer' } as const
  let finishMe!: (me: AuthMeResponse) => void
  vi.spyOn(apiClient, 'getMe')
    .mockImplementationOnce(() => new Promise((resolve) => { finishMe = resolve }))
    .mockResolvedValueOnce({ authenticated: false, user: null })
  vi.spyOn(apiClient, 'login').mockResolvedValueOnce({ user })

  const login = authStore.login(user.username, 'test-password')
  await Promise.resolve()
  expect(TestSocket.instances).toHaveLength(2)
  expect(formerSocket.readyState).toBe(3)
  formerSocket.close(1008)
  expect(authStore.getState()).toMatchObject({ user, sessionExpired: false })
  const currentSocket = TestSocket.instances[1]
  currentSocket.open()

  finishMe({ authenticated: true, user })
  loginModal.onSuccess?.((await login).username)
  loginModal.onClose()
  const current = await app.settle()
  expect(TestSocket.instances).toHaveLength(2)
  expect(getProps(current, TopBar)?.aiAvailable).toBe(true)
  expect(notify).not.toHaveBeenCalledWith('会话已失效，请重新登录', 'warn')
  getProps(current, TopBar)!.onToggleEdit()
  expect(getProps(app.render(), EditorShell)).toBeDefined()

  currentSocket.close(1008)
  const expired = await app.settle()
  expect(authStore.getState().sessionExpired).toBe(true)
  expect(getProps(expired, LoginModal)?.open).toBe(true)
  expect(getProps(expired, EditorShell)).toBeUndefined()
  expect(getProps(expired, TopBar)?.aiAvailable).toBe(false)
})

it.each([false, true])('probes embedded WS expiry once and resumes only when reads are allowed (protected=%s)', async (protectedRead) => {
  const app = setup({ role: null, embed: true })
  app.render()
  await app.settle()
  const first = TestSocket.instances[0]
  first.open()
  if (protectedRead) app.protectReads()
  first.close(1008)
  const next = await app.settle()
  expect(app.fetch.mock.calls.filter(([url]) => url === '/api/project')).toHaveLength(2)
  expect(TestSocket.instances).toHaveLength(protectedRead ? 1 : 2)
  expect(getProps(next, LoginModal)).toBeUndefined()
  expect(notify).not.toHaveBeenCalled()

  const recovered = TestSocket.instances[1]
  if (recovered) {
    recovered.open()
    recovered.frame('tag_delta', { changes: [{ id: 'temperature', tsMs: 100, quality: 'good', value: 73 }] })
    expect(realtimeStore.getTag('temperature')?.value).toBe(73)
    await app.settle()
    const projectReads = app.fetch.mock.calls.filter(([url]) => url === '/api/project').length
    recovered.close(1008)
    await app.settle()
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/project')).toHaveLength(projectReads)
  }
  expect(wsClient.connectionStatus).toBe('disconnected')
  expect(TestSocket.instances).toHaveLength(protectedRead ? 1 : 2)
})

it('updates the status time only when telemetry crosses a second boundary', async () => {
  const app = setup()
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_001)
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('tag_delta', { changes: [] })
  const first = getProps(app.render(), TopBar)?.lastSyncLabel
  expect(first).not.toBe('—')
  const writes = renderer.stateWrites
  now.mockReturnValue(10_999)
  socket.frame('tag_delta', { changes: [] })
  expect(renderer.stateWrites).toBe(writes)
  expect(getProps(app.render(), TopBar)?.lastSyncLabel).toBe(first)
  now.mockReturnValue(11_000)
  socket.frame('tag_delta', { changes: [] })
  expect(getProps(app.render(), TopBar)?.lastSyncLabel).not.toBe(first)
})

it('keeps listening for another gesture after failed unlock and clears pending audio when urgency ends', async () => {
  const app = setup()
  const play = vi.spyOn(alarmAudio, 'play').mockReturnValue(false)
  const unlock = vi.spyOn(alarmAudio, 'unlock').mockResolvedValue(undefined)
  const unlocked = vi.spyOn(alarmAudio, 'isUnlocked', 'get').mockReturnValue(false)
  const clear = vi.spyOn(alarmAudio, 'clearPending')
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('alarm_snapshot', { alarms: [urgent] })
  app.render()
  expect(play).toHaveBeenCalledExactlyOnceWith('high')
  clear.mockClear()

  app.browser.dispatchEvent(new Event('pointerdown'))
  await app.settle()
  expect(unlock).toHaveBeenCalledTimes(1)
  socket.frame('alarm_snapshot', { alarms: [] })
  app.render()
  expect(clear).toHaveBeenCalledOnce()
  unlocked.mockReturnValue(true)
  app.browser.dispatchEvent(new Event('pointerdown'))
  await app.settle()
  app.browser.dispatchEvent(new Event('keydown'))
  expect(unlock).toHaveBeenCalledTimes(2)
})

it('keeps the simulator panel open through versioned mode changes without resuming a paused PLC', async () => {
  const app = setup({ dataSourceMode: 'live', offlineSwitch: 'allowed' })
  const bar = () => getProps(app.render(), TopBar)!
  const panel = () => getProps(app.render(), SimulatorDrawer)!
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'live' })
  await app.settle()
  const live = bar()
  const markup = renderToStaticMarkup(<TopBar {...live} />)
  expect(markup).not.toContain('type="checkbox"')
  expect(markup).toContain('aria-label="仿真面板"')
  expect(markup).toContain('采集暂停')
  live.onToggleSimulator()
  const initial = panel()
  expect(initial.sourceBusy).toBe(false)
  expect(initial.offline).toBe(false)
  expect(initial.fieldPaused).toBe(true)
  expect(initial.simulationValues).toBeUndefined()
  expect(renderToStaticMarkup(<SimulatorDrawer {...initial} />)).toContain('aria-label="离线模拟"')
  initial.onDriftChange(true)
  expect(app.fetch.mock.calls.some(([url]) => url.startsWith('/api/simulator/'))).toBe(false)
  initial.onOfflineChange!(true)
  initial.onOfflineChange!(true)
  expect(bar().dataSourceMode).toBe('live')
  await app.settle()
  expect(panel().sourceBusy).toBe(true)
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'simulator' })
  const offline = bar()
  expect(offline.dataSourceMode).toBe('simulator')
  expect(renderToStaticMarkup(<TopBar {...offline} />)).toContain('离线模拟')
  expect(renderToStaticMarkup(<TopBar {...offline} />)).not.toContain('type="checkbox"')
  expect(panel().offline).toBe(true)
  expect(renderToStaticMarkup(<SimulatorDrawer {...panel()} />)).toContain('checked=""')
  expect(offline.simulatorAvailable).toBe(true)
  await app.settle()
  expect(getProps(app.render(), ProjectOnboardingModal)?.open).toBe(false)
  const onDrift = panel().onDriftChange
  panel().onOfflineChange!(false)
  await app.settle()
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'live' })
  expect(bar().dataSourceMode).toBe('live')
  expect(panel().offline).toBe(false)
  expect(panel().fieldPaused).toBe(true)
  expect(panel().values).toEqual({})
  onDrift(true)
  expect(app.fetch.mock.calls.some(([url, opts]) => url.startsWith('/api/simulator/') && opts?.method === 'POST')).toBe(false)
  panel().onClose()
  expect(getProps(app.render(), SimulatorDrawer)).toBeUndefined()
  const writes = app.fetch.mock.calls.filter(([, opt]) => opt?.method === 'PUT')
  expect(writes.map(([url, opt]) => [url, JSON.parse(String(opt?.body)).dataSourceMode])).toEqual([
    ['/api/project', 'simulator'], ['/api/project', 'live'],
  ])
  expect(new Headers(writes[0][1]?.headers).get('If-Match')).toBe('project-1')
  expect(new Headers(writes[0][1]?.headers).get('X-Hmi-Tags-Etag')?.replaceAll('"', '')).toBe('tags-1')
})

it('asks before reconnecting an enabled PLC and leaves the checkbox checked on a conflict', async () => {
  const app = setup({ offlineSwitch: 'conflict', plcEnabled: true })
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'simulator' })
  const bar = getProps(await app.settle(), TopBar)!
  bar.onToggleSimulator()
  getProps(app.render(), SimulatorDrawer)!.onOfflineChange!(false)
  const dialog = getProps(app.render(), ConfirmDialog)!
  expect(dialog.request.message).toContain('plc')
  expect(app.fetch.mock.calls.some(([, opt]) => opt?.method === 'PUT')).toBe(false)
  dialog.request.onConfirm()
  expect(getProps(await app.settle(), TopBar)?.dataSourceMode).toBe('simulator')
  expect(getProps(app.render(), SimulatorDrawer)?.offline).toBe(true)
  expect(notify).toHaveBeenCalledWith(expect.stringContaining('工程版本冲突'), 'warn')
})

it('keeps the drawer in sync when another page goes live during a drift request', async () => {
  const app = setup({ offlineSwitch: 'allowed' })
  const original = app.fetch.getMockImplementation()!
  let reply: (response: Response) => void = () => {}
  let live = false
  app.fetch.mockImplementation((url, init) => {
    if (url === '/api/simulator/drift' && init?.method === 'POST') {
      return new Promise<Response>(resolve => { reply = resolve })
    }
    if (live && url === '/api/project') return Promise.resolve(Response.json({
      ...project, projectEtag: 'project-2', project: { ...project.project, dataSourceMode: 'live' },
    }))
    return original(url, init)
  })
  const drawer = () => getProps(app.render(), SimulatorDrawer)!
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'simulator' })
  getProps(await app.settle(), TopBar)!.onToggleSimulator()
  drawer().onDriftChange(true)
  expect(drawer().driftPending).toBe(true)
  live = true
  socket.frame('project_reloaded', { scope: 'project', etag: 'project-2' })
  socket.frame('tag_snapshot', { values: {}, dataSourceMode: 'live' })
  await app.settle()
  reply(Response.json({ enabled: true, eligibleCount: 20 }))
  await app.settle()
  expect(drawer()).toMatchObject({ offline: false, drift: false, fieldPaused: true, sourceBusy: false, values: {} })
  expect(app.fetch.mock.calls.filter(([url, init]) => url === '/api/simulator/drift' && init?.method === 'POST')).toHaveLength(1)
})

it.each(['viewer', 'operator'] as const)('does not offer mode switching to a %s', async role => {
  const app = setup({ role, offlineSwitch: 'allowed' })
  app.render()
  const bar = getProps(await app.settle(), TopBar)!
  expect(bar.simulatorAvailable).toBe(false)
  expect(renderToStaticMarkup(<TopBar {...bar} />)).not.toContain('aria-label="仿真面板"')
  bar.onToggleSimulator()
  expect(getProps(app.render(), SimulatorDrawer)).toBeUndefined()
})

it('keeps only the requested drawer visible when opening simulation from alarms or audit', async () => {
  const app = setup()
  const bar = () => getProps(app.render(), TopBar)!
  app.render()
  await app.settle()
  bar().onToggleAlarmDrawer()
  expect(bar().alarmDrawerOpen).toBe(true)
  bar().onToggleSimulator()
  expect(bar().alarmDrawerOpen).toBe(false)
  expect(bar().simulatorOpen).toBe(true)
  bar().onOpenAudit()
  expect(bar().simulatorOpen).toBe(false)
  expect(bar().auditDrawerOpen).toBe(true)
  bar().onToggleSimulator()
  expect(bar().auditDrawerOpen).toBe(false)
  bar().onToggleAlarmDrawer()
  expect(bar().simulatorOpen).toBe(false)
})

it('preserves the simulator switch and its pending request across drawer remounts', async () => {
  const app = setup()
  app.render()
  const toggle = getProps(await app.settle(), TopBar)!.onToggleSimulator
  toggle()
  await app.settle()
  const drawer = () => getProps(app.render(), SimulatorDrawer)
  const markup = (props: ComponentProps<typeof SimulatorDrawer>) => renderToStaticMarkup(<SimulatorDrawer {...props} />)
  expect(markup(drawer()!)).toContain('aria-pressed="false"')
  expect(markup(drawer()!)).toContain('aria-label="仿真变量面板"')
  expect(markup(drawer()!)).toContain('搜索变量名称或编号')

  drawer()!.onDriftChange(true)
  drawer()!.onClose()
  expect(drawer()).toBeUndefined()
  toggle()
  expect(drawer()?.driftPending).toBe(true)
  await app.settle()
  expect(markup(drawer()!)).toContain('aria-pressed="true"')

  drawer()!.onDriftChange(false)
  await app.settle()
  drawer()!.onClose()
  toggle()
  expect(markup(drawer()!)).toContain('aria-pressed="false"')
  expect(app.fetch.mock.calls.filter(([url, init]) => url === '/api/simulator/drift' && init?.method === 'POST').map(([, init]) => init?.body))
    .toEqual(['{"enabled":true}', '{"enabled":false}'])
})

it('syncs the simulator drift toggle from backend state after a full page reload', async () => {
  const app = setup({ initialDrift: true })
  app.render()
  const toggle = getProps(await app.settle(), TopBar)!.onToggleSimulator
  toggle()
  const drawer = getProps(await app.settle(), SimulatorDrawer)!
  const markup = renderToStaticMarkup(<SimulatorDrawer {...drawer} />)
  expect(markup).toContain('aria-pressed="true"')

  drawer.onDriftChange(false)
  await app.settle()
  expect(app.fetch.mock.calls.filter(([url, init]) => url === '/api/simulator/drift' && init?.method === 'POST').map(([, init]) => init?.body))
    .toEqual(['{"enabled":false}'])
})

it('downgrades pending audio priority when a critical alarm is acknowledged before unlock', async () => {
  const app = setup()
  const syncPending = vi.spyOn(alarmAudio, 'syncPending')
  const play = vi.spyOn(alarmAudio, 'play').mockReturnValue(false)
  const critical: AlarmEvent = {
    id: 2, tagId: 'gas', priority: 'critical', ruleType: 'hh', state: 'active_unack',
    triggerValue: 99, raisedAtMs: 2, message: '瓦斯报警',
  }
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('alarm_snapshot', { alarms: [urgent] })
  app.render()
  expect(play).toHaveBeenLastCalledWith('high')

  socket.frame('alarm_event', { event: 'raised', alarm: critical })
  app.render()
  expect(play).toHaveBeenLastCalledWith('critical')

  syncPending.mockClear()
  socket.frame('alarm_event', { event: 'acked', alarm: { ...critical, state: 'active_ack' } })
  app.render()
  expect(syncPending).toHaveBeenCalledWith('high')
})

it('stops reconnecting WS and opens login on explicit logout when readAuth is enabled', async () => {
  const app = setup({ role: 'operator', readAuth: true })
  app.render()
  const topBar = getProps(await app.settle(), TopBar)!
  expect(TestSocket.instances).toHaveLength(1)
  TestSocket.instances[0].open()

  topBar.onLogout()
  const next = await app.settle()
  expect(TestSocket.instances).toHaveLength(1)
  expect(wsClient.connectionStatus).toBe('disconnected')
  expect(findButton(next, '立即登录')).toBeDefined()
  expect(getProps(app.render(), LoginModal)?.open).toBe(true)
})

it('does not open the session-expired modal when WS 1008 races with explicit logout in dev mode', async () => {
  const app = setup({ role: 'engineer', readAuth: false })
  const originalFetch = app.fetch.getMockImplementation()!
  app.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/auth/logout') {
      // 模拟服务端吊销会话瞬间抢先下发 1008。
      TestSocket.instances[0]?.close(1008)
    }
    return originalFetch(url, init)
  })
  app.render()
  const topBar = getProps(await app.settle(), TopBar)!
  TestSocket.instances[0].open()

  topBar.onLogout()
  const next = await app.settle()
  expect(getProps(next, LoginModal)?.open).toBe(false)
  expect(TestSocket.instances).toHaveLength(2)
  expect(notify).not.toHaveBeenCalledWith('会话已失效，请重新登录', 'warn')
})

it('disables the simulator drift switch until the initial backend state GET resolves', async () => {
  let resolveDrift!: (value: Response) => void
  const app = setup({ initialDrift: true })
  const originalFetch = app.fetch.getMockImplementation()!
  app.fetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/simulator/drift' && init?.method !== 'POST') {
      return new Promise<Response>((resolve) => { resolveDrift = resolve })
    }
    return originalFetch(url, init)
  })
  app.render()
  const topBar = getProps(await app.settle(), TopBar)!
  topBar.onToggleSimulator()
  const pendingDrawer = getProps(app.render(), SimulatorDrawer)!
  expect(pendingDrawer.driftPending).toBe(true)
  expect(renderToStaticMarkup(<SimulatorDrawer {...pendingDrawer} />)).toContain('disabled=""')
  // 首次同步未完成前，即使程序化触发也不会提交错误的 enabled: true。
  pendingDrawer.onDriftChange(true)
  await app.settle()
  expect(app.fetch.mock.calls.filter(([url, init]) => url === '/api/simulator/drift' && init?.method === 'POST')).toHaveLength(0)

  resolveDrift(Response.json({ enabled: true }))
  const syncedDrawer = getProps(await app.settle(), SimulatorDrawer)!
  expect(syncedDrawer.driftPending).toBe(false)
  expect(syncedDrawer.drift).toBe(true)
})

it('does not let a stale drift GET clear the in-flight guard of a newer session GET', async () => {
  const driftResolvers: Array<(value: Response) => void> = []
  const app = setup({ role: 'engineer', initialDrift: true })
  const originalFetch = app.fetch.getMockImplementation()!
  app.fetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/simulator/drift' && init?.method !== 'POST') {
      return new Promise<Response>((resolve) => { driftResolvers.push(resolve) })
    }
    return originalFetch(url, init)
  })
  app.render()
  const topBar = getProps(await app.settle(), TopBar)!
  expect(driftResolvers).toHaveLength(1)

  // 注销后再以工程师重登：触发第 2 次 GET，此时第 1 次旧 GET 仍在途。
  topBar.onLogout()
  await app.settle()
  app.setRole('engineer')
  await authStore.refresh()
  app.render()
  expect(driftResolvers).toHaveLength(2)

  // 旧 GET 先返回，绝不能清掉新 GET 的在途锁。
  driftResolvers[0](Response.json({ enabled: false }))
  const afterStale = await app.settle()
  getProps(afterStale, TopBar)!.onToggleSimulator()
  const pendingDrawer = getProps(app.render(), SimulatorDrawer)!
  expect(pendingDrawer.driftPending).toBe(true)
  expect(driftResolvers).toHaveLength(2)

  driftResolvers[1](Response.json({ enabled: true }))
  const syncedDrawer = getProps(await app.settle(), SimulatorDrawer)!
  expect(syncedDrawer.driftPending).toBe(false)
  expect(syncedDrawer.drift).toBe(true)
  expect(driftResolvers).toHaveLength(2)
})

it('P1-1 当前画面热重载读取期间向 FaceplateHost 暴露 reloading，旧响应不得提前解锁', async () => {
  const app = setup()
  app.render()
  await app.settle()
  const socket = TestSocket.instances[0]
  socket.open()

  const screenResolvers: Array<(value: Response) => void> = []
  const originalFetch = app.fetch.getMockImplementation()!
  app.fetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/screens/main') {
      return new Promise<Response>((resolve) => { screenResolvers.push(resolve) })
    }
    return originalFetch(url, init)
  })

  socket.frame('project_reloaded', { scope: 'screen', screenId: 'main', etag: '"rev2"', revision: 2 })
  const reloading1 = await app.settle()
  expect(screenResolvers).toHaveLength(1)
  expect(getProps(reloading1, FaceplateHost)?.reloading).toBe(true)

  // 第 1 次热重载仍在途时收到 rev3，触发第 2 次 GET。
  socket.frame('project_reloaded', { scope: 'screen', screenId: 'main', etag: '"rev3"', revision: 3 })
  const reloading2 = await app.settle()
  expect(screenResolvers).toHaveLength(2)
  expect(getProps(reloading2, FaceplateHost)?.reloading).toBe(true)

  // 旧 GET (rev2) 先返回，绝不能提前清除新 GET (rev3) 的 reloading 锁，也不能采纳旧版本。
  screenResolvers[0](Response.json({ ...screen, revision: 2 }, { headers: { ETag: '"rev2"' } }))
  const afterStale = await app.settle()
  expect(getProps(afterStale, FaceplateHost)?.reloading).toBe(true)
  expect(getProps(afterStale, HmiCanvas)?.screen.revision).toBe(screen.revision)

  // 新 GET (rev3) 返回后才解除 reloading 并采纳最新 revision。
  screenResolvers[1](Response.json({ ...screen, revision: 3 }, { headers: { ETag: '"rev3"' } }))
  const settled = await app.settle()
  expect(getProps(settled, FaceplateHost)?.reloading).toBe(false)
  expect(getProps(settled, HmiCanvas)?.screen.revision).toBe(3)
})

describe('P2-1 hmi:navigate target validation', () => {
  it('accepts only a trimmed, exactly known screen id', () => {
    const screens = project.project.screens
    expect(navScreenId(screens, ' alarm ')).toBe('alarm')
    expect(navScreenId(screens, 'missing')).toBeNull()
    expect(navScreenId(screens, '   ')).toBeNull()
    expect(navScreenId(screens, 42)).toBeNull()
    expect(navScreenId(undefined, 'alarm')).toBeNull()
  })

  it('P2-2 原始 ID 精确匹配优先于 trim 后匹配', () => {
    const screens = [{ id: ' alarm ' }, { id: 'alarm' }, { id: 'main' }]
    expect(navScreenId(screens, ' alarm ')).toBe(' alarm ')
    expect(navScreenId(screens, ' alarm')).toBe('alarm')
    expect(navScreenId(screens, 'alarm ')).toBe('alarm')
    const mixed = [{id:'alarm'}, {id:' alarm ', kind:'popup' as const}]
    expect(navScreenId(mixed, ' alarm ', 'popup')).toBe(' alarm ')
    expect(navScreenId(mixed, ' alarm ', 'screen')).toBeNull()
    expect(navScreenId(mixed, 'alarm', 'popup')).toBeNull()
    expect(navScreenId(mixed, 'alarm', 'screen')).toBe('alarm')
    expect(navScreenId(screens, '   ')).toBeNull()
  })

  it('opens a trend using the exact imported identifier even when a trimmed sibling exists', async () => {
    const id = ' 2#.Ia '
    const app = setup({ tags: [
      { id, name: '原编号', deviceId: 'sim', dataType: 'float64', access: 'ro' },
      { id: id.trim(), name: '另一个变量', deviceId: 'sim', dataType: 'float64', access: 'ro' },
    ] })
    app.render()
    await app.settle()
    app.browser.dispatchEvent(new CustomEvent('hmi:open-trend', { detail: { tagId: id } }))
    const trend = findElement<{ target: { tagId: string; label: string } }>(app.render(),
      el => typeof el.props.target?.tagId === 'string')
    expect(trend?.props.target).toEqual({ tagId: id, label: '原编号' })
  })

  it('silently ignores unknown and blank ids but loads a known screen through switchScreen', async () => {
    const app = setup()
    app.render()
    await app.settle()
    const alarmLoads = () => app.fetch.mock.calls.filter(([url]) => url === '/api/screens/alarm')

    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'missing' } }))
    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: '   ' } }))
    await app.settle()
    expect(alarmLoads()).toHaveLength(0)
    expect(getProps(app.render(), ConfirmDialog)).toBeUndefined()
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('切换失败'), 'error')

    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'alarm' } }))
    await app.settle()
    expect(alarmLoads()).toHaveLength(1)
  })

  it('P2-2 编辑态下未知与已知导航均被编辑保护拦截，不弹脏草稿确认', async () => {
    const app = setup()
    app.render()
    getProps(await app.settle(), TopBar)!.onToggleEdit()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: 'Unsaved title' })
    const dirty = app.render()
    expect(getProps(dirty, EditorShell)?.editorState.dirty).toBe(true)
    const alarmLoads = () => app.fetch.mock.calls.filter(([url]) => url === '/api/screens/alarm')

    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'missing' } }))
    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'alarm' } }))
    await app.settle()

    // 编辑态下 hmi:navigate 直接返回，不切页也不弹确认框。
    expect(alarmLoads()).toHaveLength(0)
    expect(getProps(app.render(), ConfirmDialog)).toBeUndefined()
    expect(getProps(app.render(), EditorShell)).toBeDefined()
    expect(getProps(app.render(), HmiCanvas)?.screen.id).toBe('main')
    expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('切换失败'), 'error')
  })

  it('P2-2 运行态保留脏草稿时未知导航静默忽略，已知导航触发脏草稿确认', async () => {
    const app = setup()
    app.render()
    await app.settle()
    getProps(app.render(), TopBar)!.onToggleEdit()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: 'Draft v1' })

    let finishSave!: (value: Response) => void
    let finishReload!: (value: Response) => void
    const originalFetch = app.fetch.getMockImplementation()!
    app.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/screens/main' && init?.method === 'PUT') {
        return new Promise<Response>((resolve) => { finishSave = resolve })
      }
      if (url === '/api/screens/main' && (!init?.method || init.method === 'GET')) {
        return new Promise<Response>((resolve) => { finishReload = resolve })
      }
      return originalFetch(url, init)
    })

    // 保存期间产生新编辑并降权退出编辑态，使运行态暂留 retainedDraft（重读在途）。
    getProps(app.render(), EditorShell)!.onSave()
    getProps(app.render(), EditorShell)!.onMetaChange({ title: 'Draft v2 during save' })
    app.setRole('viewer')
    await authStore.refresh()
    await app.settle()

    finishSave(Response.json({ ...screen, revision: 2 }, { headers: { ETag: '"rev2"' } }))
    await app.settle()
    expect(getProps(app.render(), EditorShell)).toBeUndefined()

    // 运行态存在 retainedDraft 时：未知目标必须静默忽略（不发读取请求、不弹确认框、不触发提示）。
    notify.mockClear()
    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'missing' } }))
    await app.settle()
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/screens/missing')).toHaveLength(0)
    expect(getProps(app.render(), ConfirmDialog)).toBeUndefined()
    expect(notify).not.toHaveBeenCalled()

    // 已知目标必须走 switchScreen -> guardDirty 并弹出未保存修改确认框。
    app.browser.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: 'alarm' } }))
    await app.settle()
    expect(app.fetch.mock.calls.filter(([url]) => url === '/api/screens/alarm')).toHaveLength(0)
    const dialog = getProps(app.render(), ConfirmDialog)
    expect(dialog).toBeDefined()
    expect(dialog?.request.message).toContain('未保存')

    finishReload(Response.json({ ...screen, revision: 2 }, { headers: { ETag: '"rev2"' } }))
    await app.settle()
  })
})

it('P2 numeric-input 经正常 App 入口把工程点表里的绑定点位真实类型传给命令弹窗', async () => {
  const numericNode: ScreenJson['nodes'][number] = {
    id: 'num1', widgetId: 'numeric-input', x: 0, y: 0, width: 132, height: 40,
    props: { label: '功率设定' },
    tagBindings: { cmd: 'setpoint.cmd', value: 'setpoint.value' },
  }
  const numericScreen: ScreenJson = { ...screen, nodes: [numericNode] }
  const numericTags: TagDefinition[] = [
    { id: 'setpoint.cmd', name: '设定值', access: 'rw', deviceId: 'sim', dataType: 'int16' },
    { id: 'setpoint.value', name: '当前值', access: 'ro', deviceId: 'sim', dataType: 'int16' },
  ]
  // 缺陷前提：真实 Manifest 同时接受 int 与 float，单看 Manifest 无法区分 int16 点位。
  const numericManifest = getWidgetManifest('numeric-input')!
  expect(numericManifest.tagSlots.cmd.dataTypes).toEqual(expect.arrayContaining(['int16', 'float64']))

  const app = setup({ initialScreen: numericScreen, tags: numericTags })
  app.render()
  const loaded = await app.settle()
  getProps(loaded, HmiCanvas)!.onOpenFaceplate!('command-panel', 'num1')
  const opened = await app.settle()

  const host = getProps(opened, FaceplateHost)!
  expect(host.open).toEqual({ faceplateId: 'command-panel', nodeId: 'num1' })
  expect(host.screen.nodes.find(({ id }) => id === 'num1')?.tagBindings.cmd).toBe('setpoint.cmd')
  expect(host.tagTypes?.get('setpoint.cmd')).toBe('int16')
  expect(host.tagTypes?.get('setpoint.value')).toBe('int16')
})

const groupedScreen: ScreenJson = {
  ...screen,
  nodes: [
    { id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60, props: { label: '1QF' }, tagBindings: {}, groupId: 'g1' },
    { id: 'n2', widgetId: 'disconnector-qs', x: 80, y: 0, width: 60, height: 60, props: { label: '1QS' }, tagBindings: {}, groupId: 'g1' },
  ],
}

const runtimeNodeScreen: ScreenJson = {
  ...screen,
  nodes: [{
    id: 'n1', widgetId: 'numeric-box', x: 0, y: 0, width: 100, height: 40,
    props: { label: '温度' }, tagBindings: { value: 'temp' },
  }],
}

it('wires edit-mode CanvasContextMenu to canvas commands, grid/snap and clears on AI/save/mode switches', async () => {
  const handle = {
    runCommand: vi.fn(), paste: vi.fn(() => true), batchEdit: vi.fn(), updateNode: vi.fn(), focusGroupMember: vi.fn(),
    focusGroup: vi.fn(), addNode: vi.fn(() => 'new-node'), zoomToFit: vi.fn(),
    toggleGrid: vi.fn(() => false), toggleSnap: vi.fn(() => false), undo: vi.fn(), redo: vi.fn(),
    flushLabelEditor: vi.fn(() => true), getUnsavedAiTxId: vi.fn(() => 0),
    exportScreen: vi.fn(() => groupedScreen),
  }
  const app = setup({ initialScreen: groupedScreen, mountCanvas: () => handle })
  app.render()
  await app.settle()
  expect(getProps(app.render(), CanvasContextMenu)).toBeUndefined()
  getProps(app.render(), TopBar)!.onToggleEdit()
  let tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.target).toBeNull()

  const canvas = getProps(tree, HmiCanvas)!
  canvas.onEditorStateChange!(
    {
      selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
      selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2,
      canPaste: true, canGroup: true, canUngroup: false,
    },
    groupedScreen,
    canvas.screen,
  )
  tree = app.render()
  getProps(tree, HmiCanvas)!.onCanvasContextMenu!({
    kind: 'selection', clientX: 20, clientY: 30, nodeIds: ['n1', 'n2'], groupId: null,
  })
  tree = app.render()
  const menu = getProps(tree, CanvasContextMenu)!
  expect(menu.target).toEqual({
    kind: 'selection', clientX: 20, clientY: 30, nodeIds: ['n1', 'n2'], groupId: null,
  })
  expect(menu.selectedNodes.map(({ id }) => id)).toEqual(['n1', 'n2'])
  expect(menu.canPaste).toBe(true)
  expect(menu.canGroup).toBe(true)
  expect(menu.canUngroup).toBe(false)
  expect(menu.showGrid).toBe(true)
  expect(menu.snapEnabled).toBe(true)

  menu.onCopy()
  expect(handle.runCommand).toHaveBeenLastCalledWith('copy')
  expect(getProps(app.render(), CanvasContextMenu)?.target).toBeNull()

  menu.onCut()
  menu.onDuplicate()
  menu.onDelete()
  menu.onSelectAll()
  menu.onAlign('alignLeft')
  menu.onDistribute('distributeX')
  menu.onReorder('bringToFront')
  menu.onGroup()
  menu.onUngroup()
  expect(handle.runCommand.mock.calls.map(([command]) => command)).toEqual([
    'copy', 'cut', 'duplicate', 'delete', 'selectAll',
    'alignLeft', 'distributeX', 'bringToFront', 'group', 'ungroup',
  ])

  menu.onPasteAt({ x: 12, y: 34 })
  expect(handle.paste).toHaveBeenLastCalledWith({ at: { x: 12, y: 34 } })
  menu.onToggleLock(true)
  expect(handle.batchEdit).toHaveBeenLastCalledWith({ locked: true })
  expect(handle.updateNode).not.toHaveBeenCalled()
  menu.onInspectMember('n1')
  expect(handle.focusGroupMember).toHaveBeenLastCalledWith('n1')
  menu.onInsertText({ x: 50, y: 60 })
  expect(handle.addNode).toHaveBeenLastCalledWith('text-label', { x: 50, y: 60 })
  menu.onFitView()
  expect(handle.zoomToFit).toHaveBeenCalledOnce()
  menu.onToggleGrid()
  expect(handle.toggleGrid).toHaveBeenCalledOnce()
  menu.onToggleSnap()
  expect(handle.toggleSnap).toHaveBeenCalledOnce()
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.showGrid).toBe(false)
  expect(getProps(tree, CanvasContextMenu)?.snapEnabled).toBe(false)

  // 打开 AI 清空菜单；AI 拾取状态不渲染菜单。
  getProps(tree, HmiCanvas)!.onCanvasContextMenu!({
    kind: 'blank', clientX: 5, clientY: 6, canvasPoint: { x: 7, y: 8 },
  })
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.target).not.toBeNull()
  getProps(tree, TopBar)!.onToggleAi()
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.target).toBeNull()
  getProps(getProps(tree, EditorShell)!.aiPanel, AiSidebar)!.onTogglePick!()
  expect(getProps(app.render(), CanvasContextMenu)).toBeUndefined()
  getProps(getProps(app.render(), EditorShell)!.aiPanel, AiSidebar)!.onTogglePick!()

  // 保存清空菜单。
  const save = vi.spyOn(apiClient, 'saveScreen').mockResolvedValue({
    screen: { ...groupedScreen, revision: 2 }, etag: '"rev2"',
  })
  tree = app.render()
  getProps(tree, HmiCanvas)!.onCanvasContextMenu!({
    kind: 'node', clientX: 1, clientY: 2, nodeId: 'n1', groupId: 'g1',
  })
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.target).not.toBeNull()
  getProps(tree, EditorShell)!.onSave()
  expect(getProps(app.render(), CanvasContextMenu)?.target).toBeNull()
  await app.settle()
  save.mockRestore()

  // 切模式清空菜单。
  tree = app.render()
  getProps(tree, HmiCanvas)!.onCanvasContextMenu!({
    kind: 'node', clientX: 1, clientY: 2, nodeId: 'n1', groupId: 'g1',
  })
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)?.target).not.toBeNull()
  getProps(tree, TopBar)!.onToggleEdit()
  tree = app.render()
  expect(getProps(tree, CanvasContextMenu)).toBeUndefined()
  getProps(tree, TopBar)!.onToggleEdit()
  expect(getProps(app.render(), CanvasContextMenu)?.target).toBeNull()
})

it('wires focused group member context and group actions between HmiCanvas, EditorShell and the canvas handle', async () => {
  const handle = {
    runCommand: vi.fn(), exportScreen: vi.fn(() => groupedScreen), focusGroupMember: vi.fn(), focusGroup: vi.fn(),
  }
  const app = setup({ initialScreen: groupedScreen, mountCanvas: () => handle })
  app.render()
  await app.settle()
  getProps(app.render(), TopBar)!.onToggleEdit()
  let tree = app.render()
  const canvas = getProps(tree, HmiCanvas)!
  expect(canvas.onFocusedGroupMemberChange).toBeTypeOf('function')
  canvas.onFocusedGroupMemberChange!({ nodeId: 'n1', groupId: 'g1' })
  tree = app.render()
  let shell = getProps(tree, EditorShell)!
  expect(shell.focusedGroupInfo).toEqual({ nodeId: 'n1', groupId: 'g1' })
  shell.onInspectMember!('n1')
  expect(handle.focusGroupMember).toHaveBeenCalledExactlyOnceWith('n1')
  shell.onReturnToGroup!('g1')
  expect(handle.focusGroup).toHaveBeenCalledExactlyOnceWith('g1')

  // 孤立选中单一成员时进入单节点 Inspector 分支。
  getProps(tree, HmiCanvas)!.onEditorStateChange!(
    {
      selectedNodeId: 'n1', selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
      selectionCount: 1, selectedNodeCount: 1, selectedNodeIds: ['n1'],
    },
    groupedScreen,
    getProps(tree, HmiCanvas)!.screen,
  )
  tree = app.render()
  shell = getProps(tree, EditorShell)!
  expect(shell.selectedNode?.id).toBe('n1')
  expect(shell.focusedGroupInfo).toEqual({ nodeId: 'n1', groupId: 'g1' })

  getProps(tree, HmiCanvas)!.onFocusedGroupMemberChange!(null)
  expect(getProps(app.render(), EditorShell)?.focusedGroupInfo).toBeNull()

  // 退出编辑清空聚焦上下文，重返编辑不残留。
  getProps(app.render(), HmiCanvas)!.onFocusedGroupMemberChange!({ nodeId: 'n1', groupId: 'g1' })
  app.render()
  getProps(app.render(), TopBar)!.onToggleEdit()
  expect(getProps(app.render(), EditorShell)).toBeUndefined()
  getProps(app.render(), TopBar)!.onToggleEdit()
  expect(getProps(app.render(), EditorShell)?.focusedGroupInfo).toBeNull()
})

it('wires RunQuickActionBar to runtime right-click, full panel and notify, and clears on mode/screen/full panel', async () => {
  const handle = { exportScreen: vi.fn(() => runtimeNodeScreen), toggleGrid: vi.fn(() => true), toggleSnap: vi.fn(() => true) }
  const app = setup({ initialScreen: runtimeNodeScreen, mountCanvas: () => handle })
  app.render()
  await app.settle()
  let tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).toBeNull()

  const canvas = getProps(tree, HmiCanvas)!
  canvas.onRunWidgetContextMenu!({ nodeId: 'n1', faceplateId: 'trend-chart', clientX: 50, clientY: 60 })
  tree = app.render()
  let bar = getProps(tree, RunQuickActionBar)!
  expect(bar.request).toEqual({ nodeId: 'n1', faceplateId: 'trend-chart', clientX: 50, clientY: 60 })
  expect(bar.screen).toEqual(runtimeNodeScreen)
  expect(bar.readonly).toBe(false)
  expect(bar.reloading).toBe(false)
  expect(bar.tagTypes).toBeInstanceOf(Map)

  bar.onNotify!('warn', '快捷栏提示')
  expect(notify).toHaveBeenCalledWith('快捷栏提示', 'warn')
  bar.onClose!()
  expect(getProps(app.render(), RunQuickActionBar)?.request).toBeNull()

  // 完整面板入口：清空快捷栏并打开 FaceplateHost。
  getProps(app.render(), HmiCanvas)!.onRunWidgetContextMenu!({
    nodeId: 'n1', faceplateId: 'numeric-box', clientX: 10, clientY: 20,
  })
  tree = app.render()
  getProps(tree, RunQuickActionBar)!.onOpenFullPanel!('numeric-box', 'n1')
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).toBeNull()
  expect(getProps(tree, FaceplateHost)?.open).toEqual({ faceplateId: 'numeric-box', nodeId: 'n1' })

  // 双击/画布直接打开完整面板同样收起快捷栏。
  getProps(tree, HmiCanvas)!.onRunWidgetContextMenu!({
    nodeId: 'n1', faceplateId: 'numeric-box', clientX: 10, clientY: 20,
  })
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).not.toBeNull()
  getProps(tree, HmiCanvas)!.onOpenFaceplate!('switch-control', 'n1')
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).toBeNull()
  expect(getProps(tree, FaceplateHost)?.open).toEqual({ faceplateId: 'switch-control', nodeId: 'n1' })

  // 聚焦节点随运行态保持，切到编辑模式时清空。
  getProps(tree, HmiCanvas)!.onFocusRunNode!('n1')
  tree = app.render()
  expect(getProps(tree, HmiCanvas)?.focusedRunNodeId).toBe('n1')
  getProps(tree, TopBar)!.onToggleEdit()
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)).toBeUndefined()
  expect(getProps(tree, HmiCanvas)?.mode).toBe('edit')
  expect(getProps(tree, HmiCanvas)?.focusedRunNodeId).toBeNull()
  getProps(tree, TopBar)!.onToggleEdit()
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).toBeNull()

  // 切画面清空快捷栏。
  getProps(tree, HmiCanvas)!.onRunWidgetContextMenu!({
    nodeId: 'n1', faceplateId: 'numeric-box', clientX: 10, clientY: 20,
  })
  tree = app.render()
  expect(getProps(tree, RunQuickActionBar)?.request).not.toBeNull()
  getProps(tree, TopBar)!.onSelectScreen('alarm')
  tree = await app.settle()
  expect(getProps(tree, RunQuickActionBar)?.request).toBeNull()
})

it('P1-4 App 将未保存组合/取消组合的实时草稿节点传给 EditorShell 供 BatchInspector 成员清单同步', async () => {
  const baseNodes: ScreenJson['nodes'] = [
    { id: 'n1', widgetId: 'breaker-qf', x: 0, y: 0, width: 60, height: 60, props: { label: '1QF' }, tagBindings: {} },
    { id: 'n2', widgetId: 'disconnector-qs', x: 80, y: 0, width: 60, height: 60, props: { label: '1QS' }, tagBindings: {} },
  ]
  const baseScreen: ScreenJson = { ...screen, nodes: baseNodes, edges: [] }
  const handle = {
    runCommand: vi.fn(), exportScreen: vi.fn(() => baseScreen), clearSelection: vi.fn(),
    toggleGrid: vi.fn(() => true), toggleSnap: vi.fn(() => true),
  }
  const app = setup({ initialScreen: baseScreen, mountCanvas: () => handle })
  app.render()
  await app.settle()
  getProps(app.render(), TopBar)!.onToggleEdit()
  let tree = app.render()
  let shell = getProps(tree, EditorShell)!
  expect(shell.screen.nodes.every((node) => node.groupId === undefined)).toBe(true)
  expect(shell.draftNodes?.every((node) => node.groupId === undefined)).toBe(true)

  const canvas = getProps(tree, HmiCanvas)!
  const baseline = canvas.screen
  const groupedDraft: ScreenJson = {
    ...baseline,
    nodes: baseline.nodes.map((node) => ({ ...node, groupId: 'g-unsaved' })),
  }
  canvas.onEditorStateChange!({
    selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: true, canRedo: false,
    selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2,
    selectionUnitCount: 1, canGroup: false, canUngroup: true,
  }, groupedDraft, baseline)
  tree = app.render()
  shell = getProps(tree, EditorShell)!
  // 保存基线 screen 保持原样，仅 draftNodes 反映未保存组合。
  expect(shell.screen.nodes.every((node) => node.groupId === undefined)).toBe(true)
  expect(shell.draftNodes?.map((node) => node.groupId)).toEqual(['g-unsaved', 'g-unsaved'])
  let markup = renderToStaticMarkup(<EditorShell {...shell} />)
  expect(markup).toContain('已组合单元')
  expect(markup).toContain('组成员清单')
  expect(markup).toContain('1QF')
  expect(markup).toContain('1QS')

  // 未保存取消组合后草稿节点 groupId 消失，成员清单与组合卡片实时撤回。
  const ungroupedDraft: ScreenJson = {
    ...baseline,
    nodes: baseline.nodes.map((node) => ({ ...node })),
  }
  getProps(app.render(), HmiCanvas)!.onEditorStateChange!({
    selectedNodeId: null, selectedEdgeId: null, dirty: true, canUndo: true, canRedo: true,
    selectedNodeIds: ['n1', 'n2'], selectionCount: 2, selectedNodeCount: 2,
    selectionUnitCount: 2, canGroup: true, canUngroup: false,
  }, ungroupedDraft, baseline)
  tree = app.render()
  shell = getProps(tree, EditorShell)!
  expect(shell.draftNodes?.every((node) => node.groupId === undefined)).toBe(true)
  markup = renderToStaticMarkup(<EditorShell {...shell} />)
  expect(markup).not.toContain('已组合单元')
  expect(markup).not.toContain('组成员清单')
  expect(markup).toContain('组合为整体')
})

it.each([
  [undefined, true],
  [false, true],
  [true, false],
] as const)(
  'shares the live write readonly gate between FaceplateHost and RunQuickActionBar (liveControlEnabled=%s → readonly %s)',
  async (liveControlEnabled, readonly) => {
    const app = setup({ dataSourceMode: 'live', liveControlEnabled, initialScreen: runtimeNodeScreen })
    app.render()
    const tree = await app.settle()
    expect(getProps(tree, FaceplateHost)?.readonly).toBe(readonly)
    expect(getProps(tree, RunQuickActionBar)?.readonly).toBe(readonly)
    expect(getProps(tree, FaceplateHost)?.requireVersionContext).toBe(true)
    expect(getProps(tree, RunQuickActionBar)?.requireVersionContext).toBe(true)
  },
)

it('P0-1 useProjectSession 收到 tags 热重载通知后，点表本体与 tagsEtag 同步发布并反映到控制入口', async () => {
  const initialTags: TagDefinition[] = [
    { id: 'qf.status', name: '分合位', deviceId: 'sim', access: 'ro', dataType: 'bool' },
  ]
  const nextTags: TagDefinition[] = [
    ...initialTags,
    { id: 'qf.new', name: '新点', deviceId: 'sim', access: 'ro', dataType: 'bool' },
  ]
  const app = setup({ initialScreen: runtimeNodeScreen })
  const originalFetch = app.fetch.getMockImplementation()!
  let resolveTags: ((value: Response) => void) | undefined
  let tagReads = 0
  app.fetch.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/tags') {
      tagReads += 1
      if (tagReads === 1) {
        return Promise.resolve(Response.json(
          { devices: [], tags: initialTags, values: {}, tagsEtag: '"tags-A"' },
          { headers: { ETag: '"tags-A"' } },
        ))
      }
      if (tagReads === 2) {
        return new Promise<Response>((resolve) => { resolveTags = resolve })
      }
    }
    return originalFetch(url, init)
  })

  app.render()
  const loaded = await app.settle()
  expect(getProps(loaded, RunQuickActionBar)?.expectedTagsEtag).toBe('tags-A')
  expect(getProps(loaded, FaceplateHost)?.expectedTagsEtag).toBe('tags-A')

  const socket = TestSocket.instances[0]
  socket.open()
  socket.frame('project_reloaded', { scope: 'tags', etag: 'tags-B' })
  const pending = await app.settle()
  // 新版本通知立即推进版本凭据以阻断旧版本写入；新版点表本体尚未返回时不伪造数据。
  expect(getProps(pending, RunQuickActionBar)?.expectedTagsEtag).toBe('tags-B')
  expect(getProps(pending, FaceplateHost)?.expectedTagsEtag).toBe('tags-B')
  expect(getProps(pending, RunQuickActionBar)?.tagTypes?.has('qf.new')).toBe(false)
  expect(resolveTags).toBeTypeOf('function')

  resolveTags!(Response.json(
    { devices: [], tags: nextTags, values: {}, tagsEtag: '"tags-B"' },
    { headers: { ETag: '"tags-B"' } },
  ))
  const refreshed = await app.settle()
  expect(getProps(refreshed, RunQuickActionBar)?.expectedTagsEtag).toBe('tags-B')
  expect(getProps(refreshed, FaceplateHost)?.expectedTagsEtag).toBe('tags-B')
  expect(getProps(refreshed, RunQuickActionBar)?.tagTypes?.has('qf.new')).toBe(true)
})
