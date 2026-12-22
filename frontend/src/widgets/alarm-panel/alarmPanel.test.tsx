import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlarmEvent, HmiRole, WidgetRenderProps } from '../../contracts'
import { apiClient } from '../../services/apiClient'
import { authStore } from '../../services/authStore'
import { realtimeStore } from '../../services/realtimeStore'
import { createHookRenderer, findElement } from '../../test/renderHooks'
import AlarmPanel from './index'
import { AlarmDrawer } from '../../panels/AlarmDrawer'

vi.mock('react', async (importOriginal) => (await import('../../test/renderHooks')).mockReactHooks(await importOriginal()))

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const WORKSPACE_ID = '0123456789abcdef0123456789abcdef'
const VERSION_ID = 'fedcba9876543210fedcba9876543210'

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
}

function makeAlarm(overrides: Partial<AlarmEvent> = {}): AlarmEvent {
  return {
    id: 1,
    tagId: 'T01.Temp',
    priority: 'high',
    state: 'active_unack',
    ruleType: 'h',
    message: '绕组温度高',
    triggerValue: 95.2,
    threshold: 90,
    raisedAtMs: 1_700_000_000_000,
    ackedAtMs: null,
    ackedBy: null,
    returnedAtMs: null,
    ...overrides,
  }
}

function baseProps(): WidgetRenderProps {
  return {
    nodeId: 'ap-1',
    width: 640,
    height: 320,
    mode: 'run',
    props: { title: '报警记录', scope: 'active', priorityFilter: 'all', showAckActions: true },
    values: {},
    topology: { state: 'deenergized', ports: {} },
    selected: false,
    onOpenFaceplate: () => {},
  }
}

function setSearch(search: string) {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search } }))
}

function findButton(tree: ReactNode, label: string) {
  return findElement<{ onClick?: () => void; disabled?: boolean }>(tree, (el) =>
    el.type === 'button' && textOf(el.props.children) === label)
}

function findRowButton(tree: ReactNode, tagId: string, label: string) {
  const row = findElement<{ children: ReactNode }>(tree, (el) =>
    el.type === 'tr' && textOf(el.props.children).includes(tagId))
  return row
    ? findElement<{ onClick?: () => void; disabled?: boolean }>(row.props.children, (el) =>
      el.type === 'button' && textOf(el.props.children) === label)
    : undefined
}

function captureTrace() {
  const seen: AlarmEvent[] = []
  const listener = (event: Event) => {
    seen.push((event as CustomEvent<{ alarm: AlarmEvent }>).detail.alarm)
  }
  window.addEventListener('hmi:trace-alarm', listener)
  return { seen, stop: () => window.removeEventListener('hmi:trace-alarm', listener) }
}

async function signIn(role: HmiRole | null) {
  vi.spyOn(apiClient, 'getMe').mockResolvedValue(
    role
      ? { authenticated: true, user: { id: 1, username: role, role } }
      : { authenticated: false, user: null },
  )
  await authStore.refresh()
}

describe('alarm-panel interactive history, filter, and auth/scope-gated ack', () => {
  let renderer: ReturnType<typeof createHookRenderer>

  beforeEach(() => {
    renderer = createHookRenderer()
    setSearch('')
    authStore.reset()
    realtimeStore.applyFrame({
      type: 'alarm_snapshot',
      tsMs: 1,
      payload: {
        alarms: [
          makeAlarm({ id: 1, tagId: 'T01.Temp', priority: 'high', state: 'active_unack' }),
          makeAlarm({ id: 2, tagId: 'T02.Oil', priority: 'low', state: 'active_unack', message: '油位偏低' }),
        ],
      },
    })
  })

  afterEach(() => {
    renderer.unmount()
    authStore.reset()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('matches the filter within either field without joining a tag and message', () => {
    const props = baseProps()
    realtimeStore.applyFrame({
      type: 'alarm_snapshot', tsMs: 2, payload: { alarms: [
        makeAlarm({ id: 1, tagId: 'WT01', message: '温度高' }),
        makeAlarm({ id: 2, tagId: 'older', message: 'WT01 温度高' }),
      ] },
    })
    const tree = renderer.render(() => AlarmPanel({ ...props, props: { ...props.props, groupFilter: 'wt01 温度' } }))
    const html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('older')
    expect(html).not.toContain('>WT01<')
  })

  it('switches to history, filters by priority, and acks rows for operator in root project', async () => {
    await signIn('operator')

    const histAlarm = makeAlarm({ id: 9, tagId: 'VFD.OC', priority: 'critical', state: 'active_unack', message: '过流报警' })
    const ackedAlarm = { ...histAlarm, state: 'active_ack' as const, ackedAtMs: 1_700_000_010_000, ackedBy: 'operator' }
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({ alarms: [histAlarm] })
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm').mockResolvedValue({ alarm: ackedAlarm })
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms').mockResolvedValue({ count: 1, alarms: [] })
    const ackAllSpy = vi.spyOn(apiClient, 'ackAllAlarms')

    let tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('T01.Temp')
    expect(html).toContain('T02.Oil')
    expect(html).toContain('全部确认 (2)')

    // 优先级过滤：点击「高」只保留高优先级报警。
    const highBtn = findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '高')
    expect(highBtn).toBeDefined()
    highBtn!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('T01.Temp')
    expect(html).not.toContain('T02.Oil')
    expect(html).toContain('确认本页（1）')

    // 批量确认：只确认当前可见行的未确认 ID，不调用全局 ack-all。
    const ackAllBtn = findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children).includes('确认本页'))
    expect(ackAllBtn).toBeDefined()
    ackAllBtn!.props.onClick!()
    await flush()
    expect(ackSelectedSpy).toHaveBeenCalledExactlyOnceWith([1])
    expect(ackAllSpy).not.toHaveBeenCalled()

    // 切回「全部」并切到「历史记录」：触发 listAlarms(scope=history) 并渲染历史记录。
    findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '全部')!.props.onClick!()
    findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '历史记录')!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    await flush()
    expect(listSpy).toHaveBeenCalledWith({ scope: 'history', limit: 50 })

    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('VFD.OC')
    expect(html).toContain('>确认</button>')

    // 历史视图中单条确认，完成后该行实时变为已确认。
    const rowAckBtn = findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '确认')
    expect(rowAckBtn).toBeDefined()
    rowAckBtn!.props.onClick!()
    await flush()
    expect(ackSpy).toHaveBeenCalledExactlyOnceWith(9)

    listSpy.mockResolvedValue({ alarms: [ackedAlarm] })
    renderer.render(() => AlarmPanel(baseProps()))
    await flush()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('已确认')
  })

  it.each([false, true])('invalidates delayed drawer history when the panel confirms, including after reopen (%s)', async reopen => {
    await signIn('operator')
    const old = makeAlarm()
    const updated = { ...old, state: 'active_ack' as const, ackedBy: 'operator', ackedAtMs: old.raisedAtMs + 1000 }
    let finishRead!: (value: { alarms: AlarmEvent[] }) => void
    let finishAck!: (value: { alarm: AlarmEvent }) => void
    const list = vi.spyOn(apiClient, 'listAlarms')
      .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
      .mockResolvedValue({ alarms: [updated] })
    vi.spyOn(apiClient, 'ackAlarm').mockImplementation(() => new Promise(resolve => { finishAck = resolve }))
    let drawer = createHookRenderer()
    const renderDrawer = () => drawer.render(() => AlarmDrawer({
      open: true, activeAlarms: [old], canAck: true, onClose: vi.fn(), onNotify: vi.fn(),
    }))
    try {
      if (reopen) {
        renderDrawer()
        drawer.unmount()
        drawer = createHookRenderer()
      }
      const table = renderer.render(() => AlarmPanel(baseProps()))
      findRowButton(table, old.tagId, '确认')!.props.onClick!()
      findButton(renderDrawer(), '历史报警')!.props.onClick!()
      renderDrawer()
      if (reopen) renderer.unmount()
      finishAck({ alarm: updated })
      await flush()
      finishRead({ alarms: [old] })
      await flush()
      expect(textOf(renderDrawer())).not.toContain(old.tagId)
      await flush()
      const html = renderToStaticMarkup(renderDrawer() as JSX.Element)
      expect(list).toHaveBeenCalledTimes(2)
      expect(html).toContain('data-state="active_ack">活动 · 已确认')
      expect(html).toContain('operator')
    } finally { drawer.unmount() }
  })

  it('invalidates history reads started before an acknowledgement finishes', async () => {
    await signIn('operator')
    const original = makeAlarm({ id: 9 })
    const acked = { ...original, state: 'active_ack' as const, ackedBy: 'operator' }
    let finishRead!: (value: { alarms: AlarmEvent[] }) => void
    let finishAck!: (value: { alarm: AlarmEvent }) => void
    const list = vi.spyOn(apiClient, 'listAlarms')
      .mockResolvedValueOnce({ alarms: [original] })
      .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
      .mockResolvedValue({ alarms: [acked] })
    vi.spyOn(apiClient, 'ackAlarm').mockImplementation(() => new Promise(resolve => { finishAck = resolve }))
    const render = () => renderer.render(() => AlarmPanel(baseProps()))
    findButton(render(), '历史记录')!.props.onClick!()
    render()
    await flush()
    findButton(render(), '确认')!.props.onClick!()
    findButton(render(), '刷新')!.props.onClick!()
    render()
    finishAck({ alarm: acked })
    await flush()
    render()
    await flush()
    finishRead({ alarms: [original] })
    await flush()
    const tree = render()
    expect(list).toHaveBeenCalledTimes(3)
    expect(findButton(tree, '确认')).toBeUndefined()
    expect(textOf(tree)).toContain('已确认')
  })

  it('hides ack controls for viewer and unauthenticated sessions in root project while allowing history and filters', async () => {
    await signIn('viewer')

    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({
      alarms: [makeAlarm({ id: 10, tagId: 'HIST.Tag', priority: 'medium', state: 'active_unack' })],
    })
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')

    let tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')

    findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '历史记录')!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    await flush()
    expect(listSpy).toHaveBeenCalledWith({ scope: 'history', limit: 50 })

    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('HIST.Tag')
    expect(html).not.toContain('>确认</button>')
    expect(ackSpy).not.toHaveBeenCalled()

    await signIn(null)
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')
  })

  it('disables alarm acknowledgement on published workspace pages even for admin while keeping read interactions', async () => {
    setSearch(`?workspace=${WORKSPACE_ID}&version=${VERSION_ID}`)
    await signIn('admin')

    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({
      alarms: [makeAlarm({ id: 21, tagId: 'PUB.Alarm', priority: 'high', state: 'active_unack' })],
    })
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')
    const ackAllSpy = vi.spyOn(apiClient, 'ackAllAlarms')

    let tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('T01.Temp')
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')

    findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '历史记录')!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    await flush()
    expect(listSpy).toHaveBeenCalledWith({ scope: 'history', limit: 50 })

    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('PUB.Alarm')
    expect(html).not.toContain('>确认</button>')
    expect(ackSpy).not.toHaveBeenCalled()
    expect(ackAllSpy).not.toHaveBeenCalled()
  })

  it('keeps RBAC enforcement in personal draft workspaces: engineer can ack, viewer/anonymous cannot', async () => {
    setSearch(`?workspace=${WORKSPACE_ID}`)
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm').mockResolvedValue({
      alarm: makeAlarm({ id: 1, state: 'active_ack', ackedAtMs: 1_700_000_020_000, ackedBy: 'engineer' }),
    })

    await signIn('viewer')
    let tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')

    await signIn('engineer')
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('全部确认 (2)')
    expect(html).toContain('>确认</button>')

    const rowAckBtn = findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button' && textOf(el.props.children) === '确认')
    expect(rowAckBtn).toBeDefined()
    rowAckBtn!.props.onClick!()
    await flush()
    expect(ackSpy).toHaveBeenCalledExactlyOnceWith(1)

    // 会话失效后立即禁止确认
    authStore.markSessionExpired()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')
  })

  it('disables alarm acknowledgement on readonly=1 or invalid workspace URL even for admin', async () => {
    await signIn('admin')

    setSearch('?readonly=1')
    let tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')

    setSearch('?workspace=bad-id')
    tree = renderer.render(() => AlarmPanel(baseProps()))
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('全部确认')
    expect(html).not.toContain('>确认</button>')
  })

  it('reloads history when priority/group filters clear and ignores delayed stale responses or failures', async () => {
    await signIn('operator')

    const pending: Array<{
      resolve: (value: { alarms: AlarmEvent[] }) => void
      reject: (reason: unknown) => void
    }> = []
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockImplementation(() => new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    }))

    const renderPanel = (groupFilter: string) => renderer.render(() => AlarmPanel({
      ...baseProps(),
      props: {
        ...baseProps().props,
        scope: 'all',
        priorityFilter: 'critical',
        groupFilter,
      },
    }))

    let tree = renderPanel('VFD')
    expect(listSpy.mock.calls[0]?.[0]).toEqual({
      scope: 'history', priority: 'critical', groupFilter: 'VFD', limit: 50,
    })

    // 优先级切回“全部”：重新读取并省略 priority。
    findElement<{ onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children) === '全部',
    )!.props.onClick!()
    tree = renderPanel('VFD')
    expect(listSpy.mock.calls[1]?.[0]).toEqual({
      scope: 'history', groupFilter: 'VFD', limit: 50,
    })

    // 分组过滤清空：重新读取并省略 groupFilter。
    tree = renderPanel('')
    expect(listSpy.mock.calls[2]?.[0]).toEqual({ scope: 'history', limit: 50 })
    expect(pending).toHaveLength(3)

    // 最新筛选先返回。
    pending[2].resolve({
      alarms: [makeAlarm({ id: 31, tagId: 'NEW.Tag', priority: 'low', message: '最新筛选结果' })],
    })
    await flush()
    tree = renderPanel('')
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('NEW.Tag')
    expect(html).toContain('最新筛选结果')

    // 旧筛选的延迟成功响应不能覆盖最新筛选结果。
    pending[1].resolve({
      alarms: [makeAlarm({ id: 32, tagId: 'STALE.OLD', priority: 'high', message: '旧筛选结果' })],
    })
    await flush()
    tree = renderPanel('')
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('NEW.Tag')
    expect(html).not.toContain('STALE.OLD')

    // 旧筛选的延迟失败不能覆盖最新结果或显示错误。
    pending[0].reject(new Error('旧请求失败'))
    await flush()
    tree = renderPanel('')
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('NEW.Tag')
    expect(html).not.toContain('读取历史报警失败')
    expect(html).not.toContain('旧请求失败')
  })

  it('labels partial-page batch ack and acknowledges only visible unacknowledged IDs', async () => {
    await signIn('operator')
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms').mockResolvedValue({ count: 1, alarms: [] })
    const ackAllSpy = vi.spyOn(apiClient, 'ackAllAlarms')

    let tree = renderer.render(() => AlarmPanel(baseProps()))
    expect(renderToStaticMarkup(tree as JSX.Element)).toContain('全部确认 (2)')

    findButton(tree, '高')!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('确认本页（1）')
    expect(html).not.toContain('全部确认 (2)')
    findButton(tree, '确认本页（1）')!.props.onClick!()
    await flush()
    expect(ackSelectedSpy).toHaveBeenCalledExactlyOnceWith([1])
    expect(ackAllSpy).not.toHaveBeenCalled()
  })

  it('limits batch acknowledgement to the visible maxRows window', async () => {
    await signIn('operator')
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms').mockResolvedValue({ count: 5, alarms: [] })
    realtimeStore.applyFrame({
      type: 'alarm_snapshot',
      tsMs: 4,
      payload: {
        alarms: Array.from({ length: 7 }, (_, index) =>
          makeAlarm({ id: index + 1, tagId: `T0${index + 1}.Temp`, priority: 'high' })),
      },
    })
    const props = baseProps()
    const tree = renderer.render(() => AlarmPanel({
      ...props,
      props: { ...props.props, maxRows: 5 },
    }))
    const html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('确认本页（5）')
    findButton(tree, '确认本页（5）')!.props.onClick!()
    await flush()
    expect(ackSelectedSpy).toHaveBeenCalledExactlyOnceWith([1, 2, 3, 4, 5])
  })

  it('keeps single-row and batch acknowledgement mutually exclusive', async () => {
    await signIn('operator')
    let resolveBatch!: (value: { count: number; alarms: AlarmEvent[] }) => void
    vi.spyOn(apiClient, 'ackSelectedAlarms')
      .mockImplementation(() => new Promise((resolve) => { resolveBatch = resolve }))
    let resolveAck!: (value: { alarm: AlarmEvent }) => void
    vi.spyOn(apiClient, 'ackAlarm')
      .mockImplementation(() => new Promise((resolve) => { resolveAck = resolve }))

    let tree = renderer.render(() => AlarmPanel(baseProps()))
    findButton(tree, '全部确认 (2)')!.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    expect(findRowButton(tree, 'T01.Temp', '确认')!.props.disabled).toBe(true)
    resolveBatch({ count: 2, alarms: [] })
    await flush()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    const rowAck = findRowButton(tree, 'T01.Temp', '确认')!
    expect(rowAck.props.disabled).toBe(false)

    rowAck.props.onClick!()
    tree = renderer.render(() => AlarmPanel(baseProps()))
    expect(findButton(tree, '全部确认 (2)')!.props.disabled).toBe(true)
    resolveAck({ alarm: makeAlarm({ id: 1, state: 'active_ack' }) })
    await flush()
  })

  it('renders trace on every run row even readonly or showAckActions=false, dispatches exact alarm, and omits it in edit mode', async () => {
    await signIn('viewer')
    const trace = captureTrace()
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms')
    try {
      const props = baseProps()
      let tree = renderer.render(() => AlarmPanel({
        ...props,
        props: { ...props.props, showAckActions: false },
      }))
      let html = renderToStaticMarkup(tree as JSX.Element)
      expect(html).toContain('追溯')
      expect(html).not.toContain('全部确认')
      expect(html).not.toContain('>确认</button>')
      findRowButton(tree, 'T02.Oil', '追溯')!.props.onClick!()
      expect(trace.seen).toHaveLength(1)
      expect(trace.seen[0]?.id).toBe(2)
      expect(trace.seen[0]?.tagId).toBe('T02.Oil')
      expect(ackSpy).not.toHaveBeenCalled()
      expect(ackSelectedSpy).not.toHaveBeenCalled()

      const hist = makeAlarm({ id: 9, tagId: 'HIST.Trace', priority: 'high', state: 'active_unack', message: '历史待追溯' })
      vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({ alarms: [hist] })
      findButton(tree, '历史记录')!.props.onClick!()
      tree = renderer.render(() => AlarmPanel({
        ...props,
        props: { ...props.props, showAckActions: false },
      }))
      await flush()
      tree = renderer.render(() => AlarmPanel({
        ...props,
        props: { ...props.props, showAckActions: false },
      }))
      html = renderToStaticMarkup(tree as JSX.Element)
      expect(html).toContain('HIST.Trace')
      expect(html).toContain('追溯')
      findRowButton(tree, 'HIST.Trace', '追溯')!.props.onClick!()
      expect(trace.seen).toHaveLength(2)
      expect(trace.seen[1]).toBe(hist)
      expect(ackSpy).not.toHaveBeenCalled()
      expect(ackSelectedSpy).not.toHaveBeenCalled()

      const editTree = renderer.render(() => AlarmPanel({ ...props, mode: 'edit' }))
      expect(renderToStaticMarkup(editTree as JSX.Element)).not.toContain('追溯')
    } finally {
      trace.stop()
    }
  })

  it('refreshes history, hides old rows while switching/loading/error, and ignores stale responses', async () => {
    await signIn('operator')
    const pending: Array<{
      resolve: (value: { alarms: AlarmEvent[] }) => void
      reject: (reason: unknown) => void
    }> = []
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockImplementation(() => new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    }))
    const props = baseProps()
    const renderHistory = () => renderer.render(() => AlarmPanel({
      ...props,
      props: { ...props.props, scope: 'all' },
    }))

    let tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(1)
    expect(listSpy.mock.calls[0]?.[0]).toEqual({ scope: 'history', limit: 50 })
    let html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('正在加载历史报警…')

    pending[0].resolve({ alarms: [makeAlarm({ id: 30, tagId: 'FIRST.Tag', message: '首次结果' })] })
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('FIRST.Tag')

    // 刷新：立即隐藏旧记录并显示加载中，请求条件不变。
    findButton(tree, '刷新')!.props.onClick!()
    tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(listSpy.mock.calls[1]?.[0]).toEqual({ scope: 'history', limit: 50 })
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('FIRST.Tag')
    expect(html).toContain('正在加载历史报警…')

    // 筛选变化产生更新请求；最新结果先返回，旧刷新响应不得覆盖。
    findButton(tree, '高')!.props.onClick!()
    tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(3)
    expect(listSpy.mock.calls[2]?.[0]).toEqual({ scope: 'history', limit: 50, priority: 'high' })
    pending[2].resolve({ alarms: [makeAlarm({ id: 31, tagId: 'LATEST.Tag', message: '最新筛选' })] })
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('LATEST.Tag')
    pending[1].resolve({ alarms: [makeAlarm({ id: 32, tagId: 'STALE.Refresh', message: '旧刷新' })] })
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('LATEST.Tag')
    expect(html).not.toContain('STALE.Refresh')

    // 刷新失败：显示错误，不显示旧查询记录；再次刷新可恢复。
    findButton(tree, '刷新')!.props.onClick!()
    tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(4)
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('LATEST.Tag')
    expect(html).toContain('正在加载历史报警…')
    pending[3].reject(new Error('刷新失败'))
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('读取历史报警失败')
    expect(html).not.toContain('LATEST.Tag')

    findButton(tree, '刷新')!.props.onClick!()
    tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(5)
    pending[4].resolve({ alarms: [makeAlarm({ id: 33, tagId: 'RETURNED.Tag', message: '刷新恢复' })] })
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('RETURNED.Tag')
    expect(html).not.toContain('读取历史报警失败')

    // 切换回当前活动：不显示历史记录或旧错误；再切回历史重新加载且不显示旧记录。
    findButton(tree, '当前活动')!.props.onClick!()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('T01.Temp')
    expect(html).not.toContain('RETURNED.Tag')
    expect(html).not.toContain('读取历史报警失败')
    expect(listSpy).toHaveBeenCalledTimes(5)

    findButton(tree, '历史记录')!.props.onClick!()
    tree = renderHistory()
    expect(listSpy).toHaveBeenCalledTimes(6)
    expect(listSpy.mock.calls[5]?.[0]).toEqual({ scope: 'history', limit: 50, priority: 'high' })
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).not.toContain('RETURNED.Tag')
    expect(html).toContain('正在加载历史报警…')
    pending[5].resolve({ alarms: [makeAlarm({ id: 34, tagId: 'FINAL.Tag', message: '重新进入' })] })
    await flush()
    tree = renderHistory()
    html = renderToStaticMarkup(tree as JSX.Element)
    expect(html).toContain('FINAL.Tag')
    expect(html).not.toContain('RETURNED.Tag')
  })
})
