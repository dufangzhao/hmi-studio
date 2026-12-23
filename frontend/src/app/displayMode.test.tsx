import type { ComponentType, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceHealthSnapshot, ProjectBranding, ProjectResponse, ScreenJson } from '../contracts'
import { AlarmDrawer } from '../panels/AlarmDrawer'
import { AlarmTrace } from '../panels/AlarmTrace'
import { LoginModal } from '../panels/LoginModal'
import { TrendDialog, type TrendTarget } from '../panels/TrendDialog'
import { apiClient, HmiReadConnectionError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import AlarmPanel from '../widgets/alarm-panel'
import TelemetryCard from '../widgets/telemetry-card'
import App from './App'
import { ReloadErrorBar } from './banners'
import { FaceplateHost } from './FaceplateHost'
import { ProjectExplorerSidebar } from './ProjectExplorerSidebar'
import { TopBar } from './TopBar'

const notify = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('../canvas/HmiCanvas', () => ({ HmiCanvas: () => null }))
vi.mock('../core/themes', () => ({ applyTheme: vi.fn() }))
vi.mock('./toast', () => ({ ToastProvider: () => null, useToast: () => notify }))

const crrcBranding: ProjectBranding = {
  title: '中车电驱试验监控系统',
  subtitle: '株洲研发中心 · 32" 现场监控',
  logo: 'assets/crrc-logo.png',
  hidePlatformBrand: true,
}

const benchProject: ProjectResponse = {
  mode: 'dev',
  themes: [],
  projectDirName: 'crrc-bench',
  project: {
    id: 'crrc-bench',
    schemaVersion: '1.0',
    name: 'CRRC 试验台',
    branding: crrcBranding,
    defaultScreen: 'bench-1',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'live',
    screens: [
      { id: 'bench-1', title: '1# 试验台', file: 'screens/bench-1.json' },
      { id: 'bench-2', title: '2# 试验台', file: 'screens/bench-2.json' },
      { id: 'detail-popup', title: '变频器弹窗', file: 'screens/detail-popup.json', kind: 'popup' },
    ],
  },
}

const benchScreen = (id: string, title: string): ScreenJson => ({
  id,
  title,
  schemaVersion: '1.0',
  revision: 1,
  canvas: { width: 1920, height: 1080, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [],
  edges: [],
})

const liveHealth: DeviceHealthSnapshot = {
  mode: 'live',
  tagsEtag: '"v1"',
  devices: [
    { deviceId: 'plc-s7-1', protocol: 's7', state: 'disconnected', lastSuccessMs: null },
  ],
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
  open() { this.readyState = TestSocket.OPEN; this.onopen?.() }
  close(code = 1000) { this.readyState = 3; this.onclose?.({ code }) }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  renderer = createHookRenderer()
  TestSocket.instances = []
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
})

afterEach(() => {
  renderer.unmount()
  authStore.reset()
  wsClient.disconnect()
  realtimeStore.setConnectionStatus('disconnected')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Display mode & strict brand purification', () => {
  it('purifies LoginModal when hidePlatformBrand is true and preserves default otherwise', () => {
    const defaultHtml = renderToStaticMarkup(
      <LoginModal open onClose={() => {}} />,
    )
    expect(defaultHtml).toContain('登录 HMI')

    const brandedHtml = renderToStaticMarkup(
      <LoginModal open branding={crrcBranding} projectName="CRRC 试验台" onClose={() => {}} />,
    )
    expect(brandedHtml).toContain('中车电驱试验监控系统')
    expect(brandedHtml).toContain('/api/assets/crrc-logo.png')
    expect(brandedHtml).not.toContain('HMI')

    // P2-1: Display mode before branding loads must show neutral '系统登录', never '登录 HMI'
    const displayPreBrandHtml = renderToStaticMarkup(
      <LoginModal open displayMode onClose={() => {}} />,
    )
    expect(displayPreBrandHtml).toContain('系统登录')
    expect(displayPreBrandHtml).not.toContain('HMI')
  })

  it('hides file paths and diagnostic details from ReloadErrorBar in display mode (P2-3)', () => {
    const html = renderToStaticMarkup(
      <ReloadErrorBar
        displayMode
        file="screens/special-bench.json"
        message="HMI001 parse error"
        diagnostics={[{ code: 'HMI001', severity: 'error', file: 'screens/special-bench.json', path: '/nodes', message: 'bad' }]}
        onDismiss={() => {}}
      />,
    )
    expect(html).toContain('画面更新失败')
    expect(html).not.toContain('special-bench.json')
    expect(html).not.toContain('展开详情')
    expect(html).not.toContain('HMI001')
  })

  it('blocks alarm acknowledgement in alarm-panel under ?mode=display and controlReadonly (P1-1)', () => {
    const browser = Object.assign(new EventTarget(), { location: { search: '?mode=display' } })
    vi.stubGlobal('window', browser)
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')
    const ackSelSpy = vi.spyOn(apiClient, 'ackSelectedAlarms')
    realtimeStore.applyFrame({
      type: 'alarm_snapshot',
      tsMs: 1_700_000_000_000,
      payload: {
        alarms: [{
          id: 1, tagId: 'S1.3DB.KM_CONFLICT', ruleType: 'bool', state: 'active_unack',
          priority: 'critical', raisedAtMs: 1_700_000_000_000, triggerValue: true, message: 'KM conflict',
        }],
      },
    })
    const html = renderToStaticMarkup(
      <AlarmPanel
        nodeId="ap-1"
        props={{ title: '报警' }}
        values={{}}
        topology={{ state: 'unknown', ports: {} }}
        width={400}
        height={240}
        mode="run"
        selected={false}
        controlReadonly
        onOpenFaceplate={() => {}}
      />,
    )
    expect(html).not.toContain('全部确认')
    expect(ackSpy).not.toHaveBeenCalled()
    expect(ackSelSpy).not.toHaveBeenCalled()
    realtimeStore.clearAlarms()
  })

  it('subscribes and unsubscribes auxiliary popup topology independently from main screen (P1-2)', () => {
    const unbind = realtimeStore.bind(wsClient)
    wsClient.connect()
    const socket = TestSocket.instances[0]
    socket.open()
    wsClient.subscribeScreen('special-bench')
    wsClient.subscribeAuxScreen('popup-1db-feeders')
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'subscribe_aux', screenId: 'popup-1db-feeders' }))

    socket.onmessage?.({
      data: JSON.stringify({
        type: 'topology_state',
        tsMs: 1_700_000_000_000,
        payload: { screenId: 'popup-1db-feeders', nodes: { qf1: 'energized' }, ports: {}, edges: { e1: 'energized' } },
      }),
    })
    expect(realtimeStore.getTopology('popup-1db-feeders')?.nodes.qf1).toBe('energized')

    wsClient.unsubscribeAuxScreen('popup-1db-feeders')
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ type: 'unsubscribe_aux', screenId: 'popup-1db-feeders' }))
    expect(realtimeStore.getTopology('popup-1db-feeders')).toBeUndefined()
    unbind()
  })

  it('renders dedicated 3-zone Display TopBar with logo badge, bench tabs, clock, PLC health and zero editor chrome', () => {
    const html = renderToStaticMarkup(
      <TopBar
        displayMode
        branding={crrcBranding}
        deviceHealth={liveHealth}
        isFullscreen={false}
        onToggleFullscreen={() => {}}
        projectName={benchProject.project.name}
        screens={benchProject.project.screens}
        activeScreenId="bench-1"
        status="connected"
        dataSourceMode="live"
        theme="control-dark"
        editing={false}
        canEdit={false}
        simulatorAvailable={false}
        simulatorOpen={false}
        diagnosticErrors={null}
        switching={false}
        saving={false}
        auth={{ ready: true, authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' }, devQuickAccounts: [], sessionExpired: false, sessionVersion: 1 }}
        unacknowledgedAlarms={2}
        urgentAlarms
        muted={false}
        alarmDrawerOpen={false}
        auditDrawerOpen={false}
        aiAvailable={false}
        aiOpen={false}
        onToggleAi={() => {}}
        onSelectScreen={() => {}}
        onToggleTheme={() => {}}
        onToggleEdit={() => {}}
        onToggleSimulator={() => {}}
        onOpenDiagnostics={() => {}}
        onToggleAlarmDrawer={() => {}}
        onToggleMute={() => {}}
        onOpenAudit={() => {}}
        onOpenLogin={() => {}}
        onOpenUsers={() => {}}
        onLogout={() => {}}
        lastSyncLabel="12:00:00"
      />,
    )
    expect(html).toContain('data-display="true"')
    expect(html).toContain('hmi-brand-logo-badge')
    expect(html).toContain('/api/assets/crrc-logo.png')
    expect(html).toContain('中车电驱试验监控系统')
    expect(html).toContain('株洲研发中心')
    expect(html).toContain('1# 试验台')
    expect(html).toContain('2# 试验台')
    expect(html).not.toContain('变频器弹窗')
    expect(html).toContain('aria-label="当前时间"')
    expect(html).toContain('PLC 离线')
    expect(html).toContain('全屏显示')
    expect(html).not.toContain('HMI')
    expect(html).not.toContain('编辑画面')
    expect(html).not.toContain('工程检查')
    expect(html).not.toContain('工程目录')
    expect(html).not.toContain('AI 助手')
    expect(html).not.toContain('仿真面板')
    expect(html).not.toContain('点表管理')
  })

  function mountApp(search: string) {
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json({ authenticated: true, user: { id: 1, username: 'engineer', role: 'engineer' } })
      }
      if (url === '/api/project') return Response.json(benchProject)
      if (url === '/api/tags') {
        return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      }
      if (url === '/api/devices/health') return Response.json(liveHealth)
      if (url === '/api/screens/bench-1') {
        return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      }
      if (url === '/api/screens/bench-2') {
        return Response.json(benchScreen('bench-2', '2# 试验台'), { headers: { ETag: '"rev1"' } })
      }
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    const settle = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return render()
    }
    return { doc, fetch, render, settle }
  }

  it('enforces readonly display mode, sets branded document.title, polls /api/devices/health and hides explorer', async () => {
    const app = mountApp('?mode=display&screen=bench-1')
    app.render()
    const tree = await app.settle()
    expect(app.doc.title).toBe('中车电驱试验监控系统')
    expect(app.fetch).toHaveBeenCalledWith('/api/devices/health', expect.anything())
    expect(getProps(tree, ProjectExplorerSidebar)).toBeUndefined()
    const topBar = getProps(tree, TopBar)!
    expect(topBar.displayMode).toBe(true)
    expect(topBar.canEdit).toBe(false)
    expect(topBar.aiAvailable).toBe(false)
    expect(topBar.simulatorAvailable).toBe(false)
    expect(topBar.onToggleExplorer).toBeUndefined()
    expect(topBar.onOpenTagManager).toBeUndefined()
    expect(topBar.branding).toEqual(crrcBranding)
    expect(topBar.deviceHealth).toEqual(liveHealth)
    expect(getProps(tree, FaceplateHost)?.readonly).toBe(true)
  })

  it('shows explicit missing-screen error with bench selector buttons in display mode instead of falling back', async () => {
    const app = mountApp('?mode=display&screen=missing-bench')
    app.render()
    const tree = await app.settle()
    // Must NOT have fetched defaultScreen bench-1 automatically!
    expect(app.fetch).not.toHaveBeenCalledWith('/api/screens/bench-1', expect.anything())

    const missingTitle = findElement<{ children: ReactNode }>(
      tree,
      (el) => el.type === 'h1' && el.props.className === 'hmi-missing-screen__title',
    )
    expect(missingTitle).toBeDefined()
    expect(renderToStaticMarkup(missingTitle!)).toContain('未找到指定画面：missing-bench')

    const bench2Btn = findElement<{ onClick: () => void; children: ReactNode }>(
      tree,
      (el) => el.type === 'button' && el.props.children === '2# 试验台',
    )
    expect(bench2Btn).toBeDefined()
    bench2Btn!.props.onClick()
    const afterSwitch = await app.settle()
    expect(app.fetch).toHaveBeenCalledWith('/api/screens/bench-2', expect.anything())
    expect(getProps(afterSwitch, TopBar)?.activeScreenId).toBe('bench-2')
  })

  it('rejects popup screen IDs in display mode instead of falling back to defaultScreen', async () => {
    const app = mountApp('?mode=display&screen=detail-popup')
    app.render()
    const tree = await app.settle()
    expect(app.fetch).not.toHaveBeenCalledWith('/api/screens/bench-1', expect.anything())
    const missingTitle = findElement<{ children: ReactNode }>(
      tree,
      (el) => el.type === 'h1' && el.props.className === 'hmi-missing-screen__title',
    )
    expect(missingTitle).toBeDefined()
    expect(renderToStaticMarkup(missingTitle!)).toContain('未找到指定画面：detail-popup')
  })

  it('rejects empty/whitespace ?screen= in display mode and avoids polling health in normal live mode (P1-10, P2-4)', async () => {
    for (const query of ['?mode=display&screen=', '?mode=display&screen=%20']) {
      const app = mountApp(query)
      app.render()
      const tree = await app.settle()
      expect(app.fetch, query).not.toHaveBeenCalledWith('/api/screens/bench-1', expect.anything())
      const missingTitle = findElement<{ children: ReactNode }>(
        tree,
        (el) => el.type === 'h1' && el.props.className === 'hmi-missing-screen__title',
      )
      expect(missingTitle, query).toBeDefined()
      renderer.unmount()
      renderer = createHookRenderer()
    }

    // P2-4: normal live mode must not poll /api/devices/health
    const normalApp = mountApp('?screen=bench-1')
    normalApp.render()
    await normalApp.settle()
    expect(normalApp.fetch).not.toHaveBeenCalledWith('/api/devices/health', expect.anything())
  })

  it('clears alarms and hides old screen when 1008 expires session under read-auth (P1-8)', async () => {
    let authed = true
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search: '?mode=display&screen=bench-1' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json(authed ? { authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' } } : { authenticated: false })
      }
      if (!authed) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })
      if (url === '/api/project') return Response.json(benchProject)
      if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url === '/api/devices/health') return Response.json(liveHealth)
      if (url === '/api/screens/bench-1') return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    const settle = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return render()
    }
    render()
    await settle()
    const sock = TestSocket.instances[0]
    sock.open()
    realtimeStore.applyFrame({
      type: 'alarm_snapshot',
      tsMs: 1_700_000_000_000,
      payload: {
        alarms: [{ id: 1, tagId: 'A1', ruleType: 'bool', state: 'active_unack', priority: 'high', raisedAtMs: 1_700_000_000_000, triggerValue: true, message: 'Alarm 1' }],
      },
    })
    expect(realtimeStore.getAlarms()).toHaveLength(1)

    authed = false
    sock.close(1008)
    const after = await settle()
    expect(realtimeStore.getAlarms()).toHaveLength(0)
    expect(getProps(after, TopBar)).toBeUndefined()
    expect(renderToStaticMarkup(after as never)).toContain('此工程需要登录后才能查看')
  })

  it('keeps retrying persistent 503/network boot failures in display mode and avoids duplicate health timers (P1-9, P1-11, P2-2)', async () => {
    vi.useFakeTimers()
    let bootCalls = 0
    let healthCalls = 0
    let failHealth = false
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search: '?mode=display&screen=bench-1' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' } })
      if (url === '/api/project') {
        bootCalls += 1
        if (bootCalls <= 5) return Response.json({}, { status: 503 })
        return Response.json(benchProject)
      }
      if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url === '/api/screens/bench-1') return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      if (url === '/api/devices/health') {
        healthCalls += 1
        if (failHealth) return Response.json({}, { status: 503 })
        return Response.json({ mode: 'live', tagsEtag: '"v1"', devices: [{ deviceId: 'plc-1', protocol: 's7', state: 'connected', lastSuccessMs: 1 }] })
      }
      throw new Error(`Unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })

    render()
    // Advance past the old 7s/4-attempt limit (1s + 2s + 4s + 5s + 5s = 17s) -> 6th attempt succeeds!
    await vi.advanceTimersByTimeAsync(18_000)
    const tree = render()
    expect(bootCalls).toBe(6)
    expect(getProps(tree, TopBar)?.activeScreenId).toBe('bench-1')

    // Trigger visibilitychange twice and confirm polling stays single-stream (1 request per 5s, not 2/4/8)
    const callsBefore = healthCalls
    doc.dispatchEvent(new Event('visibilitychange'))
    doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(10_500)
    // Immediate visibility poll + at most 2 scheduled polls in 10.5s
    expect(healthCalls - callsBefore).toBeLessThanOrEqual(4)

    // Consecutive 503 health failures mark status unavailable ('通信状态未知')
    failHealth = true
    await vi.advanceTimersByTimeAsync(11_000)
    const after503 = render()
    expect(getProps(after503, TopBar)?.deviceHealthUnavailable).toBe(true)
    vi.useRealTimers()
  })

  it('hides stale screen when an API returns 401 before WebSocket disconnects (P1-8 race)', async () => {
    let authed = true
    const gate: { resolve?: () => void } = {}
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search: '?mode=display&screen=bench-1' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json(authed ? { authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' } } : { authenticated: false })
      }
      if (url === '/api/project') {
        if (!authed) {
          await new Promise<void>((resolve) => { gate.resolve = resolve })
          return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })
        }
        return Response.json(benchProject)
      }
      if (!authed) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })
      if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url === '/api/devices/health') return Response.json(liveHealth)
      if (url === '/api/screens/bench-1') return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    const settle = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return render()
    }
    render()
    await settle()
    const sock = TestSocket.instances[0]
    sock.open()
    realtimeStore.applyFrame({
      type: 'alarm_snapshot',
      tsMs: 1_700_000_000_000,
      payload: {
        alarms: [{ id: 1, tagId: 'A1', ruleType: 'bool', state: 'active_unack', priority: 'high', raisedAtMs: 1_700_000_000_000, triggerValue: true, message: 'Alarm 1' }],
      },
    })

    // Step 1: API call returns 401 FIRST -> expireSession() starts refreshProject()
    authed = false
    await expect(apiClient.getDeviceHealth()).rejects.toThrow()
    // Step 2: While refreshProject() is still in flight, the old WebSocket closes
    sock.close(1008)
    // Step 3: Now the in-flight refreshProject() returns 401 -> must NOT be dropped as 'stale'!
    gate.resolve?.()
    const after = await settle()
    expect(realtimeStore.getAlarms()).toHaveLength(0)
    expect(getProps(after, TopBar)).toBeUndefined()
    expect(renderToStaticMarkup(after as never)).toContain('此工程需要登录后才能查看')
  })

  it('retries personal workspace (?workspace=<32hex>) boot across all 3 /api/auth/me and /api/project recovery orders (P1-11)', async () => {
    const wsId = '0123456789abcdef0123456789abcdef'
    const scenarios = [
      { name: 'both 503 then recover together', projectFails: 2, meFails: 2, finalAuthed: true },
      { name: 'project recovers first, auth/me fails once more', projectFails: 1, meFails: 3, finalAuthed: true },
      { name: 'project succeeds on first try, auth/me returns 503 twice', projectFails: 0, meFails: 2, finalAuthed: true },
      { name: 'auth/me recovers as unauthenticated -> denies immediately', projectFails: 0, meFails: 1, finalAuthed: false },
    ] as const

    for (const scenario of scenarios) {
      vi.useFakeTimers()
      renderer.unmount()
      renderer = createHookRenderer()
      authStore.reset()
      realtimeStore.clearAlarms()
      wsClient.disconnect()
      TestSocket.instances.length = 0

      let projectCalls = 0
      let meCalls = 0
      const requestedUrls: string[] = []
      const doc = Object.assign(new EventTarget(), {
        title: '工业监控系统',
        visibilityState: 'visible',
        fullscreenElement: null,
        querySelector: vi.fn(() => null),
      })
      const browser = Object.assign(new EventTarget(), {
        location: { pathname: '/', search: `?workspace=${wsId}&mode=display&screen=bench-1` },
      })
      vi.stubGlobal('window', browser)
      vi.stubGlobal('document', doc)
      const fetch = vi.fn(async (url: string) => {
        requestedUrls.push(url)
        if (url === '/api/auth/me') {
          meCalls += 1
          if (meCalls <= scenario.meFails) return Response.json({}, { status: 503 })
          return Response.json(scenario.finalAuthed
            ? { authenticated: true, user: { id: 2, username: 'engineer', role: 'engineer' } }
            : { authenticated: false })
        }
        if (url.startsWith('/api/project')) {
          projectCalls += 1
          if (projectCalls <= scenario.projectFails) return Response.json({}, { status: 503 })
          return Response.json(benchProject)
        }
        if (url.startsWith('/api/tags')) return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
        if (url.startsWith('/api/screens/bench-1')) return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
        if (url.startsWith('/api/devices/health')) return Response.json(liveHealth)
        throw new Error(`Unexpected request ${url}`)
      })
      vi.stubGlobal('fetch', fetch)
      const render = () => renderer.render(() => {
        const child = App().props.children
        return child.type(child.props) as ReactNode
      })

      render()
      await vi.advanceTimersByTimeAsync(200)
      render()
      // Confirm requests actually hit the personal workspace scope
      expect(requestedUrls.some((u) => u.includes(`workspace=${wsId}`)), scenario.name).toBe(true)

      // Advance through backoff retries
      for (let step = 0; step < 6; step++) {
        await vi.advanceTimersByTimeAsync(2_000)
        render()
      }
      const finalTree = render()
      if (scenario.finalAuthed) {
        expect(getProps(finalTree, TopBar)?.activeScreenId, scenario.name).toBe('bench-1')
      } else {
        expect(getProps(finalTree, TopBar), scenario.name).toBeUndefined()
        expect(renderToStaticMarkup(finalTree as never), scenario.name).toContain('此个人工程需要登录后才能查看')
      }
      vi.useRealTimers()
    }
  })

  it('clears stale screen when root logout succeeds (204) and subsequent /api/project returns 503 (P1-8)', async () => {
    let loggedOut = false
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search: '?mode=display&screen=bench-1' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json(loggedOut ? { authenticated: false } : { authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' } })
      }
      if (url === '/api/auth/logout') {
        loggedOut = true
        return new Response(null, { status: 204 })
      }
      if (url === '/api/project') {
        if (loggedOut) return Response.json({}, { status: 503 })
        return Response.json(benchProject)
      }
      if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url === '/api/devices/health') return Response.json(liveHealth)
      if (url === '/api/screens/bench-1') return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    const settle = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return render()
    }
    render()
    const initial = await settle()
    const topBar = getProps(initial, TopBar)
    expect(topBar?.activeScreenId).toBe('bench-1')
    topBar!.onLogout()
    const afterLogout = await settle()
    expect(getProps(afterLogout, TopBar)).toBeUndefined()
    expect(renderToStaticMarkup(afterLogout as never)).toContain('此工程需要登录后才能查看')
  })

  it('masks already-opened TrendDialog immediately when 2DB shared channel transitions to conflict/inactive/unknown (P0-2)', async () => {
    const browser = new EventTarget()
    vi.stubGlobal('window', browser)
    let capturedDetail: { tagId?: string; gate?: TrendTarget['gate'] } | null = null
    browser.addEventListener('hmi:open-trend', (ev) => {
      capturedDetail = (ev as CustomEvent).detail
    })

    // Step 1: Click DC voltage on TelemetryCard while DUT side is exclusively active
    const cardTree = TelemetryCard({
      nodeId: 'card-2db-dut',
      mode: 'run',
      selected: false,
      width: 240,
      height: 150,
      topology: { state: 'unknown', ports: {} },
      onOpenFaceplate: vi.fn(),
      props: {
        title: '2DB 直流测量（被试侧）',
        inactiveText: '未切入',
        conflictText: '通道冲突',
        rows: [{ key: 'row1', label: '直流电压', unit: 'V', decimals: 1 }],
      },
      tagBindings: {
        row1: 'S1.2DB.DUT_U_DC',
        activeGate: 'S1.2DB.DC_SIDE_DUT',
        conflict: 'S1.2DB.DC_SIDE_CONFLICT',
        exclusivePeer: 'S1.2DB.DC_SIDE_PEER',
      },
      values: {
        row1: { id: 'S1.2DB.DUT_U_DC', value: 749.8, quality: 'good', tsMs: 1 },
        activeGate: { id: 'S1.2DB.DC_SIDE_DUT', value: true, quality: 'good', tsMs: 1 },
        conflict: { id: 'S1.2DB.DC_SIDE_CONFLICT', value: false, quality: 'good', tsMs: 1 },
        exclusivePeer: { id: 'S1.2DB.DC_SIDE_PEER', value: false, quality: 'good', tsMs: 1 },
      },
    })
    const rowEl = findElement<{ onClick?: () => void }>(cardTree, (el) => el.props.className === 'hmi-telemetry-card-row')
    expect(rowEl?.props.onClick).toBeDefined()
    rowEl!.props.onClick!()
    expect(capturedDetail).toMatchObject({
      tagId: 'S1.2DB.DUT_U_DC',
      gate: {
        activeGateTag: 'S1.2DB.DC_SIDE_DUT',
        conflictTag: 'S1.2DB.DC_SIDE_CONFLICT',
        exclusivePeerTag: 'S1.2DB.DC_SIDE_PEER',
      },
    })

    // Step 2: Open TrendDialog with captured target while DUT active -> shows 749.8
    const historySpy = vi.spyOn(apiClient, 'getHistory').mockResolvedValue({
      tagId: 'S1.2DB.DUT_U_DC', name: '直流电压', unit: 'V', alarm: null, points: [], fromMs: 0, toMs: 1000,
    })
    const pushSnapshot = (values: Record<string, { id: string; value: number | boolean | null; quality: 'good' | 'bad' | 'uncertain' | 'simulated'; tsMs: number }>) => {
      realtimeStore.applyFrame({ type: 'tag_snapshot', tsMs: 100, payload: { values } })
    }
    pushSnapshot({
      'S1.2DB.DUT_U_DC': { id: 'S1.2DB.DUT_U_DC', value: 749.8, quality: 'good', tsMs: 100 },
      'S1.2DB.DC_SIDE_DUT': { id: 'S1.2DB.DC_SIDE_DUT', value: true, quality: 'good', tsMs: 100 },
      'S1.2DB.DC_SIDE_CONFLICT': { id: 'S1.2DB.DC_SIDE_CONFLICT', value: false, quality: 'good', tsMs: 100 },
      'S1.2DB.DC_SIDE_PEER': { id: 'S1.2DB.DC_SIDE_PEER', value: false, quality: 'good', tsMs: 100 },
    })

    const target: TrendTarget = { tagId: capturedDetail!.tagId!, label: '直流电压', gate: capturedDetail!.gate }
    const renderTrend = () => renderer.render(() => TrendDialog({ target, onClose: vi.fn(), neutralBrand: true }))
    const openHtml = renderToStaticMarkup(renderTrend() as never)
    expect(openHtml).toContain('749.8')
    const callsWhileActive = historySpy.mock.calls.length

    // Step 3: Peer becomes active (conflict!) and voltage updates to 987.6 -> TrendDialog MUST mask reading & block refresh!
    pushSnapshot({
      'S1.2DB.DUT_U_DC': { id: 'S1.2DB.DUT_U_DC', value: 987.6, quality: 'good', tsMs: 200 },
      'S1.2DB.DC_SIDE_DUT': { id: 'S1.2DB.DC_SIDE_DUT', value: true, quality: 'good', tsMs: 200 },
      'S1.2DB.DC_SIDE_CONFLICT': { id: 'S1.2DB.DC_SIDE_CONFLICT', value: true, quality: 'good', tsMs: 200 },
      'S1.2DB.DC_SIDE_PEER': { id: 'S1.2DB.DC_SIDE_PEER', value: true, quality: 'good', tsMs: 200 },
    })
    const conflictTree = renderTrend()
    const conflictHtml = renderToStaticMarkup(conflictTree as never)
    expect(conflictHtml).not.toContain('987.6')
    expect(conflictHtml).toContain('通道冲突')
    expect(conflictHtml).toContain('—')
    const refreshBtn = findElement<{ disabled?: boolean; onClick?: () => void }>(
      conflictTree,
      (el) => el.type === 'button' && el.props['aria-label'] === '刷新趋势数据',
    )
    expect(refreshBtn?.props.disabled).toBe(true)
    refreshBtn?.props.onClick?.()
    expect(historySpy.mock.calls.length).toBe(callsWhileActive)
    historySpy.mockRestore()
  })

  it('retains branding after 1008 in non-display branded project and neutralizes AlarmDrawer network errors (P2-1, P2-2, P2-3)', async () => {
    // P2-1 & P2-3: non-display branded project (hidePlatformBrand: true) retains CRRC title after 1008 and hides reload details
    let authed = true
    const doc = Object.assign(new EventTarget(), {
      title: '工业监控系统',
      visibilityState: 'visible',
      fullscreenElement: null,
      querySelector: vi.fn(() => null),
    })
    const browser = Object.assign(new EventTarget(), { location: { search: '?screen=bench-1' } })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('document', doc)
    const fetch = vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        return Response.json(authed ? { authenticated: true, user: { id: 1, username: 'viewer', role: 'viewer' } } : { authenticated: false })
      }
      if (!authed) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401 })
      if (url === '/api/project') return Response.json(benchProject)
      if (url === '/api/tags') return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url === '/api/diagnostics') return Response.json({ errorCount: 0, warningCount: 0, items: [] })
      if (url === '/api/screens/bench-1') return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    const settle = async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      render()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await new Promise<void>((resolve) => setImmediate(resolve))
      return render()
    }
    render()
    await settle()
    const sock = TestSocket.instances[0]
    sock.open()

    // P2-3: project_reload_error on branded non-display project hides path & diagnostics
    sock.onmessage?.({
      data: JSON.stringify({
        type: 'project_reload_error',
        tsMs: 1,
        payload: {
          file: 'screens/bench-1.json',
          message: 'HMI JSON parse failed',
          diagnostics: [{ severity: 'error', code: 'HMI001', file: 'screens/bench-1.json', message: 'bad' }],
        },
      }),
    })
    const reloadHtml = renderToStaticMarkup(render() as never)
    expect(reloadHtml).not.toContain('screens/bench-1.json')
    expect(reloadHtml).not.toContain('展开详情')

    // P2-1: 1008 clears project, but LoginModal still retains CRRC title (never falls back to "登录 HMI")
    authed = false
    sock.close(1008)
    const expiredTree = await settle()
    const loginProps = getProps(expiredTree, LoginModal)
    expect(loginProps?.open).toBe(true)
    const loginHtml = renderToStaticMarkup(<LoginModal {...loginProps!} />)
    expect(loginHtml).toContain('中车电驱试验监控系统')
    expect(loginHtml).not.toContain('登录 HMI')

    // P2-2: AlarmDrawer history error in display/branded mode never leaks "HMI"
    const listAlarmsSpy = vi.spyOn(apiClient, 'listAlarms').mockRejectedValue(new HmiReadConnectionError(new Error('down')))
    renderer.unmount()
    renderer = createHookRenderer()
    const renderDrawer = () => renderer.render(() => AlarmDrawer({
      open: true,
      activeAlarms: [],
      canAck: false,
      neutralBrand: true,
      onClose: vi.fn(),
      onNotify: vi.fn(),
    }))
    const initialDrawer = renderDrawer()
    const historyTab = findElement<{ onClick?: () => void; children?: ReactNode }>(
      initialDrawer,
      (el) => el.type === 'button' && el.props.children === '历史报警',
    )
    historyTab!.props.onClick!()
    renderDrawer()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const errDrawerHtml = renderToStaticMarkup(renderDrawer() as never)
    expect(errDrawerHtml).toContain('读取历史报警失败')
    expect(errDrawerHtml).not.toContain('HMI')
    listAlarmsSpy.mockRestore()

    // P2-2: AlarmTrace passes neutralBrand to TrendDialog and history network error never leaks "HMI"
    const traceAlarm = {
      id: 9, tagId: 'T1', ruleType: 'bool', state: 'active_unack' as const,
      priority: 'high' as const, raisedAtMs: 1_700_000_000_000, triggerValue: true, message: 'fault',
    }
    const traceListSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({ alarms: [traceAlarm] })
    const traceHistSpy = vi.spyOn(apiClient, 'getHistory').mockRejectedValue(new HmiReadConnectionError(new Error('down')))
    renderer.unmount()
    renderer = createHookRenderer()
    const renderTrace = () => renderer.render(() => AlarmTrace({
      alarm: traceAlarm, neutralBrand: true, onClose: vi.fn(), onNotify: vi.fn(),
    }))
    renderTrace()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const traceTree = renderTrace()
    const trendProps = getProps(traceTree, TrendDialog)
    expect(trendProps?.neutralBrand).toBe(true)
    const trendRenderer = createHookRenderer()
    trendRenderer.render(() => TrendDialog(trendProps!))
    await new Promise<void>((resolve) => setImmediate(resolve))
    const traceHtml = renderToStaticMarkup(trendRenderer.render(() => TrendDialog(trendProps!)) as never)
    trendRenderer.unmount()
    expect(traceHtml).toContain('读取历史数据失败')
    expect(traceHtml).not.toContain('HMI')
    traceListSpy.mockRestore()
    traceHistSpy.mockRestore()

    // P2-2: standalone AlarmPanel history error in display mode never leaks "HMI"
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '?mode=display&screen=bench-1' } }))
    const panelListSpy = vi.spyOn(apiClient, 'listAlarms').mockRejectedValue(new HmiReadConnectionError(new Error('down')))
    renderer.unmount()
    renderer = createHookRenderer()
    const renderPanel = () => renderer.render(() => AlarmPanel({
      nodeId: 'ap-1', mode: 'run', selected: false, width: 400, height: 240,
      topology: { state: 'unknown', ports: {} }, onOpenFaceplate: vi.fn(),
      props: { scope: 'all', title: '历史报警' }, tagBindings: {}, values: {},
    }))
    renderPanel()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const panelHtml = renderToStaticMarkup(renderPanel() as never)
    expect(panelHtml).toContain('读取历史报警失败')
    expect(panelHtml).not.toContain('HMI')
    panelListSpy.mockRestore()
  })

  it('survives delayed first /api/auth/me 503 and early auth recovery before /api/project recovers in personal workspace (P1-11)', async () => {
    const wsId = '0123456789abcdef0123456789abcdef'

    // Case A: /api/project succeeds immediately (t=0), /api/auth/me returns its FIRST 503 after 300ms, then recovers
    vi.useFakeTimers()
    renderer.unmount()
    renderer = createHookRenderer()
    authStore.reset()
    wsClient.disconnect()
    TestSocket.instances.length = 0
    let meCallsA = 0
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      location: { pathname: '/', search: `?workspace=${wsId}&mode=display&screen=bench-1` },
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      title: '工业监控系统', visibilityState: 'visible', fullscreenElement: null, querySelector: vi.fn(() => null),
    }))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/me') {
        meCallsA += 1
        if (meCallsA === 1) {
          await new Promise<void>((resolve) => setTimeout(resolve, 300))
          return Response.json({}, { status: 503 })
        }
        return Response.json({ authenticated: true, user: { id: 2, username: 'engineer', role: 'engineer' } })
      }
      if (url.startsWith('/api/project')) return Response.json(benchProject)
      if (url.startsWith('/api/tags')) return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url.startsWith('/api/screens/bench-1')) return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      if (url.startsWith('/api/devices/health')) return Response.json(liveHealth)
      throw new Error(`Unexpected ${url}`)
    }))
    const renderA = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    renderA()
    await vi.advanceTimersByTimeAsync(100)
    renderA() // /api/project already finished while /api/auth/me still in flight
    await vi.advanceTimersByTimeAsync(300)
    renderA() // /api/auth/me returns first 503 at t=300ms
    await vi.advanceTimersByTimeAsync(1_500)
    const treeA = renderA()
    expect(meCallsA).toBeGreaterThanOrEqual(2)
    expect(getProps(treeA, TopBar)?.activeScreenId).toBe('bench-1')
    vi.useRealTimers()

    // Case B: /api/auth/me recovers at t=1s while /api/project keeps returning 503 until t=2.5s
    vi.useFakeTimers()
    renderer.unmount()
    renderer = createHookRenderer()
    authStore.reset()
    wsClient.disconnect()
    TestSocket.instances.length = 0
    const startMs = Date.now()
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      location: { pathname: '/', search: `?workspace=${wsId}&mode=display&screen=bench-1` },
    }))
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      title: '工业监控系统', visibilityState: 'visible', fullscreenElement: null, querySelector: vi.fn(() => null),
    }))
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const elapsed = Date.now() - startMs
      if (url === '/api/auth/me') {
        if (elapsed < 900) return Response.json({}, { status: 503 })
        return Response.json({ authenticated: true, user: { id: 2, username: 'engineer', role: 'engineer' } })
      }
      if (url.startsWith('/api/project')) {
        if (elapsed < 2_500) return Response.json({}, { status: 503 })
        return Response.json(benchProject)
      }
      if (url.startsWith('/api/tags')) return Response.json({ devices: [], tags: [], values: {}, tagsEtag: '"v1"' }, { headers: { ETag: '"v1"' } })
      if (url.startsWith('/api/screens/bench-1')) return Response.json(benchScreen('bench-1', '1# 试验台'), { headers: { ETag: '"rev1"' } })
      if (url.startsWith('/api/devices/health')) return Response.json(liveHealth)
      throw new Error(`Unexpected ${url}`)
    }))
    const renderB = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    })
    renderB()
    for (let step = 0; step < 8; step++) {
      await vi.advanceTimersByTimeAsync(500)
      renderB()
    }
    const treeB = renderB()
    expect(getProps(treeB, TopBar)?.activeScreenId).toBe('bench-1')
    vi.useRealTimers()
  })
})
