import type { ComponentProps, ComponentType, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { AlarmEvent, AuthMeResponse, HmiRole, ProjectResponse, ScreenJson } from '../contracts'
import { EditorShell } from '../editor/EditorShell'
import { LoginModal } from '../panels/LoginModal'
import { alarmAudio } from '../services/alarmAudio'
import { apiClient } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import App from './App'
import { ConfirmDialog } from './confirm'
import { SimulatorDrawer } from './SimulatorDrawer'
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

function setup(options: { role?: HmiRole | null; readAuth?: boolean; embed?: boolean; initialDrift?: boolean } = {}) {
  let role = options.role === undefined ? 'engineer' : options.role
  let readAuth = options.readAuth ?? false
  let drift = options.initialDrift ?? false
  let disk = screen
  const browser = Object.assign(new EventTarget(), { location: { search: options.embed ? '?mode=embed&readonly=1' : '' } })
  vi.stubGlobal('window', browser)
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
      return Response.json({ ...project, mode: readAuth ? 'production' : 'dev' })
    }
    if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {} })
    if (url === '/api/screens/main') return Response.json(disk, { headers: { ETag: `"rev${disk.revision}"` } })
    if (url === '/api/diagnostics') return Response.json({ errorCount: 0, warningCount: 0 })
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

it('preserves the simulator switch and its pending request across drawer remounts', async () => {
  const app = setup()
  app.render()
  const toggle = getProps(await app.settle(), TopBar)!.onToggleSimulator
  toggle()
  await app.settle()
  const drawer = () => getProps(app.render(), SimulatorDrawer)
  const markup = (props: ComponentProps<typeof SimulatorDrawer>) => renderToStaticMarkup(<SimulatorDrawer {...props} />)
  expect(markup(drawer()!)).toContain('aria-pressed="false"')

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
