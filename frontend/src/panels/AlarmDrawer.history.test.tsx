import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlarmEvent } from '../contracts'
import { apiClient } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AlarmDrawer } from './AlarmDrawer'
import type { AlarmDrawerProps } from './AlarmDrawer'
import { STATE_LABEL } from './format'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
const waitDebounce = () => new Promise((resolve) => setTimeout(resolve, 250))

const alarm = (over: Partial<AlarmEvent> = {}): AlarmEvent => ({
  id: 1, tagId: 'N1.temp', ruleType: 'hh', priority: 'critical', state: 'active_unack',
  raisedAtMs: 1_700_000_000_000, triggerValue: 99.5, message: '绕组温度超高限', threshold: 95, ...over,
})

const historyAlarm = (over: Partial<AlarmEvent> = {}): AlarmEvent =>
  alarm({ id: 10, tagId: 'HIST.VFD', priority: 'high', state: 'active_ack', message: '历史报警', ...over })

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
}

function findButton(tree: ReactNode, label: string) {
  return findElement<{ onClick?: () => void; disabled?: boolean }>(tree, (el) =>
    el.type === 'button' && (el.props['aria-label'] === label || textOf(el.props.children) === label))
}

function findSearch(tree: ReactNode) {
  return findElement<{ onChange: (event: { target: { value: string } }) => void }>(tree, (el) =>
    el.type === 'input' && el.props['aria-label'] === '按变量编号或消息筛选')
}

function findInput(tree: ReactNode, label: string) {
  return findElement<{ value?: string; onChange: (event: { target: { value: string } }) => void }>(tree, (el) =>
    el.type === 'input' && el.props['aria-label'] === label)
}

function findStateButton(tree: ReactNode, label: string) {
  const group = findElement<{ children: ReactNode }>(tree, (el) =>
    el.props.role === 'group' && el.props['aria-label'] === '报警状态')
  return group
    ? findElement<{ onClick?: () => void }>(group.props.children, (el) =>
      el.type === 'button' && textOf(el.props.children) === label)
    : undefined
}

function findRowButton(tree: ReactNode, tagId: string, label: string) {
  const row = findElement<{ children: ReactNode }>(tree, (el) =>
    el.type === 'article' && textOf(el.props.children).includes(tagId))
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

function baseProps(over: Partial<AlarmDrawerProps> = {}): AlarmDrawerProps {
  return {
    open: true,
    activeAlarms: [
      alarm({ id: 1, tagId: 'ACTIVE.Temp', priority: 'critical', message: '活动紧急' }),
      alarm({ id: 2, tagId: 'ACTIVE.Oil', priority: 'low', message: '活动低' }),
    ],
    canAck: true,
    onClose: noop,
    onNotify: noop,
    ...over,
  }
}

describe('AlarmDrawer history server-side filtering', () => {
  let renderer: ReturnType<typeof createHookRenderer>

  beforeEach(() => {
    renderer = createHookRenderer()
    vi.stubGlobal('window', new EventTarget())
  })

  afterEach(() => {
    renderer.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const renderDrawer = (over: Partial<AlarmDrawerProps> = {}) =>
    renderer.render(() => AlarmDrawer(baseProps(over)))

  it('queries history with priority and trimmed group filter, re-querying on clear and refresh', async () => {
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({ alarms: [historyAlarm()] })
    let tree = renderDrawer()
    expect(listSpy).not.toHaveBeenCalled()
    expect(renderToStaticMarkup(tree)).toContain('ACTIVE.Temp')

    findButton(tree, '历史报警')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[0]?.[0]).toEqual({ scope: 'history', limit: 200 })
    tree = renderDrawer()
    expect(renderToStaticMarkup(tree)).toContain('HIST.VFD')

    findButton(tree, '紧急')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[1]?.[0]).toEqual({ scope: 'history', limit: 200, priority: 'critical' })

    findSearch(tree)!.props.onChange({ target: { value: '  VFD  ' } })
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(2)
    await waitDebounce()
    tree = renderDrawer()
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(3)
    expect(listSpy.mock.calls[2]?.[0]).toEqual({
      scope: 'history', limit: 200, priority: 'critical', groupFilter: 'VFD',
    })

    tree = renderDrawer()
    findSearch(tree)!.props.onChange({ target: { value: '' } })
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(3)
    await waitDebounce()
    tree = renderDrawer()
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(4)
    expect(listSpy.mock.calls[3]?.[0]).toEqual({ scope: 'history', limit: 200, priority: 'critical' })

    tree = renderDrawer()
    findButton(tree, '全部')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(5)
    expect(listSpy.mock.calls[4]?.[0]).toEqual({ scope: 'history', limit: 200 })

    tree = renderDrawer()
    findButton(tree, '刷新')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(6)
    expect(listSpy.mock.calls[5]?.[0]).toEqual({ scope: 'history', limit: 200 })
  })

  it('ignores delayed successes and failures from older filters and hides old rows while loading', async () => {
    const pending: Array<{
      resolve: (value: { alarms: AlarmEvent[] }) => void
      reject: (reason: unknown) => void
    }> = []
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockImplementation(() => new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    }))

    let tree = renderDrawer()
    findButton(tree, '历史报警')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(1)
    expect(listSpy.mock.calls[0]?.[0]).toEqual({ scope: 'history', limit: 200 })

    pending[0].resolve({ alarms: [historyAlarm({ id: 11, tagId: 'OLD.Tag', message: '旧条件数据' })] })
    await flush()
    tree = renderDrawer()
    expect(renderToStaticMarkup(tree)).toContain('OLD.Tag')

    findButton(tree, '紧急')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(listSpy.mock.calls[1]?.[0]).toEqual({ scope: 'history', limit: 200, priority: 'critical' })
    let html = renderToStaticMarkup(tree)
    expect(html).not.toContain('OLD.Tag')
    expect(html).toContain('加载中…')

    findButton(tree, '高')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(3)
    expect(listSpy.mock.calls[2]?.[0]).toEqual({ scope: 'history', limit: 200, priority: 'high' })

    pending[2].resolve({ alarms: [historyAlarm({ id: 12, tagId: 'NEW.Tag', message: '最新条件数据' })] })
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('NEW.Tag')
    expect(html).not.toContain('OLD.Tag')

    pending[1].resolve({ alarms: [historyAlarm({ id: 13, tagId: 'STALE.Tag', message: '过期成功' })] })
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('NEW.Tag')
    expect(html).not.toContain('STALE.Tag')

    findButton(tree, '低')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(4)
    findButton(tree, '中')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(5)
    pending[4].resolve({
      alarms: [historyAlarm({ id: 14, tagId: 'LATEST.Tag', priority: 'medium', message: '最新中' })],
    })
    await flush()
    tree = renderDrawer()
    pending[3].reject(new Error('旧请求失败'))
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('LATEST.Tag')
    expect(html).not.toContain('读取历史报警失败')
    expect(html).not.toContain('旧请求失败')

    findButton(tree, '刷新')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(6)
    pending[5].reject(new Error('新请求失败'))
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('读取历史报警失败')
    expect(html).not.toContain('LATEST.Tag')
  })

  it('shows a failed request again when typing is undone before the debounce expires', async () => {
    let fail!: (error: Error) => void
    const list = vi.spyOn(apiClient, 'listAlarms')
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockResolvedValue({ alarms: [historyAlarm()] })
    findButton(renderDrawer(), '历史报警')!.props.onClick!()
    findSearch(renderDrawer())!.props.onChange({ target: { value: 'a' } })
    renderDrawer()
    fail(new Error('offline'))
    await flush()
    const typing = renderDrawer()
    expect(renderToStaticMarkup(typing)).not.toContain('读取历史报警失败')
    findSearch(typing)!.props.onChange({ target: { value: '' } })
    const cleared = renderDrawer()
    expect(list).toHaveBeenCalledTimes(1)
    const html = renderToStaticMarkup(cleared)
    expect(html).toContain('读取历史报警失败')
    expect(html).not.toContain('加载中…')
    findButton(cleared, '刷新')!.props.onClick!()
    renderDrawer()
    await flush()
    expect(renderToStaticMarkup(renderDrawer())).toContain('HIST.VFD')
  })

  it('keeps active alarms on local realtime filtering and ignores history responses after switching back', async () => {
    const pending: Array<{
      resolve: (value: { alarms: AlarmEvent[] }) => void
      reject: (reason: unknown) => void
    }> = []
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockImplementation(() => new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    }))

    let tree = renderDrawer()
    expect(listSpy).not.toHaveBeenCalled()
    let html = renderToStaticMarkup(tree)
    expect(html).toContain('ACTIVE.Temp')
    expect(html).toContain('ACTIVE.Oil')

    findButton(tree, '历史报警')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(1)

    findButton(tree, '当前活动')!.props.onClick!()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('ACTIVE.Temp')
    expect(html).not.toContain('加载中…')

    pending[0].resolve({ alarms: [historyAlarm({ id: 20, tagId: 'HIST.Late', message: '迟到历史' })] })
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('ACTIVE.Temp')
    expect(html).not.toContain('HIST.Late')
    expect(listSpy).toHaveBeenCalledTimes(1)

    findButton(tree, '低')!.props.onClick!()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('ACTIVE.Oil')
    expect(html).not.toContain('ACTIVE.Temp')
    expect(listSpy).toHaveBeenCalledTimes(1)

    findButton(tree, '全部')!.props.onClick!()
    tree = renderDrawer()
    findSearch(tree)!.props.onChange({ target: { value: 'Temp' } })
    tree = renderDrawer()
    await waitDebounce()
    tree = renderDrawer()
    await flush()
    html = renderToStaticMarkup(tree)
    expect(html).toContain('ACTIVE.Temp')
    expect(html).not.toContain('ACTIVE.Oil')
    expect(listSpy).toHaveBeenCalledTimes(1)
  })

  it('batch acknowledges only visible unacknowledged rows and labels hidden ones', async () => {
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms').mockResolvedValue({ count: 2, alarms: [] })
    const ackAllSpy = vi.spyOn(apiClient, 'ackAllAlarms')
    const active = [
      alarm({ id: 1, tagId: 'ACTIVE.Temp', priority: 'critical', state: 'active_unack' }),
      alarm({ id: 2, tagId: 'ACTIVE.Oil', priority: 'low', state: 'active_unack' }),
      alarm({ id: 3, tagId: 'ACTIVE.Flow', priority: 'critical', state: 'returned_unack' }),
    ]
    let tree = renderDrawer({ activeAlarms: active })
    expect(renderToStaticMarkup(tree)).toContain('全部确认（3）')

    findButton(tree, '紧急')!.props.onClick!()
    tree = renderDrawer({ activeAlarms: active })
    let html = renderToStaticMarkup(tree)
    expect(html).toContain('确认本页（2）')
    expect(html).not.toContain('全部确认（3）')
    findButton(tree, '确认本页（2）')!.props.onClick!()
    await flush()
    expect(ackSelectedSpy).toHaveBeenCalledExactlyOnceWith([1, 3])
    expect(ackAllSpy).not.toHaveBeenCalled()

    // 只读门控：按钮禁用，即使直接触发点击处理也不发起确认。
    tree = renderDrawer({ activeAlarms: active, canAck: false })
    const readonlyBatch = findButton(tree, '确认本页（2）')!
    expect(readonlyBatch.props.disabled).toBe(true)
    readonlyBatch.props.onClick!()
    await flush()
    expect(ackSelectedSpy).toHaveBeenCalledTimes(1)
  })

  it('keeps single-row and batch acknowledgement mutually exclusive', async () => {
    let resolveBatch!: (value: { count: number; alarms: AlarmEvent[] }) => void
    const batchSpy = vi.spyOn(apiClient, 'ackSelectedAlarms')
      .mockImplementation(() => new Promise((resolve) => { resolveBatch = resolve }))
    let resolveAck!: (value: { alarm: AlarmEvent }) => void
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')
      .mockImplementation(() => new Promise((resolve) => { resolveAck = resolve }))

    let tree = renderDrawer()
    findButton(tree, '全部确认（2）')!.props.onClick!()
    tree = renderDrawer()
    let single = findRowButton(tree, 'ACTIVE.Temp', '确认')!
    expect(single.props.disabled).toBe(true)
    resolveBatch({ count: 2, alarms: [] })
    await flush()
    tree = renderDrawer()
    single = findRowButton(tree, 'ACTIVE.Temp', '确认')!
    expect(single.props.disabled).toBe(false)

    single.props.onClick!()
    tree = renderDrawer()
    expect(findButton(tree, '全部确认（2）')!.props.disabled).toBe(true)
    resolveAck({ alarm: alarm({ id: 1, tagId: 'ACTIVE.Temp', state: 'active_ack' }) })
    await flush()
    expect(ackSpy).toHaveBeenCalledExactlyOnceWith(1)
    expect(batchSpy).toHaveBeenCalledExactlyOnceWith([1, 2])
  })

  it('dispatches trace for the clicked row without acknowledging, including history and readonly', async () => {
    const ackSpy = vi.spyOn(apiClient, 'ackAlarm')
    const ackSelectedSpy = vi.spyOn(apiClient, 'ackSelectedAlarms')
    const trace = captureTrace()
    try {
      let tree = renderDrawer({ canAck: false })
      expect(renderToStaticMarkup(tree)).toContain('追溯')
      const activeTrace = findRowButton(tree, 'ACTIVE.Oil', '追溯')!
      expect(activeTrace.props.disabled).toBeFalsy()
      activeTrace.props.onClick!()
      expect(trace.seen).toHaveLength(1)
      expect(trace.seen[0]).toEqual(baseProps().activeAlarms[1])
      expect(ackSpy).not.toHaveBeenCalled()
      expect(ackSelectedSpy).not.toHaveBeenCalled()

      const hist = historyAlarm({ id: 31, tagId: 'HIST.Trace', message: '历史追溯' })
      vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({ alarms: [hist] })
      findButton(tree, '历史报警')!.props.onClick!()
      tree = renderDrawer({ canAck: false })
      await flush()
      tree = renderDrawer({ canAck: false })
      const historyTrace = findRowButton(tree, 'HIST.Trace', '追溯')!
      expect(historyTrace.props.disabled).toBeFalsy()
      historyTrace.props.onClick!()
      expect(trace.seen).toHaveLength(2)
      expect(trace.seen[1]).toBe(hist)
      expect(ackSpy).not.toHaveBeenCalled()
      expect(ackSelectedSpy).not.toHaveBeenCalled()
    } finally {
      trace.stop()
    }
  })

  it('closes on Escape only when no higher modal is open', () => {
    const onClose = vi.fn()
    const modals: unknown[] = []
    vi.stubGlobal('document', { querySelectorAll: vi.fn(() => modals) })
    renderDrawer({ onClose })
    const pressEscape = () => window.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))

    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
    modals.push({})
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
    modals.length = 0
    pressEscape()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('filters history by state and local minute range, clears filters, and skips invalid ranges', async () => {
    const inRangeMs = new Date(2026, 0, 2, 4, 0, 0, 0).getTime()
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockResolvedValue({
      alarms: [historyAlarm({ raisedAtMs: inRangeMs })],
    })
    let tree = renderDrawer()
    findButton(tree, '历史报警')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[0]?.[0]).toEqual({ scope: 'history', limit: 200 })

    findStateButton(tree, STATE_LABEL.active_ack)!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[1]?.[0]).toEqual({
      scope: 'history', limit: 200, state: 'active_ack',
    })

    const fromMs = new Date(2026, 0, 2, 3, 4, 0, 0).getTime()
    const toMinuteStartMs = new Date(2026, 0, 2, 5, 6, 0, 0).getTime()
    findInput(tree, '发生起始时间')!.props.onChange({ target: { value: '2026-01-02T03:04' } })
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[2]?.[0]).toEqual({
      scope: 'history', limit: 200, state: 'active_ack', fromMs,
    })
    findInput(tree, '发生截止时间')!.props.onChange({ target: { value: '2026-01-02T05:06' } })
    tree = renderDrawer()
    await flush()
    tree = renderDrawer()
    expect(listSpy.mock.calls[3]?.[0]).toEqual({
      scope: 'history', limit: 200, state: 'active_ack', fromMs, toMs: toMinuteStartMs + 59_999,
    })
    expect(renderToStaticMarkup(tree)).toContain('HIST.VFD')

    findButton(tree, '清空筛选')!.props.onClick!()
    tree = renderDrawer()
    await flush()
    expect(listSpy.mock.calls[4]?.[0]).toEqual({ scope: 'history', limit: 200 })
    expect(findInput(tree, '发生起始时间')!.props.value).toBe('')
    expect(findInput(tree, '发生截止时间')!.props.value).toBe('')

    const callsBeforeInvalid = listSpy.mock.calls.length
    findInput(tree, '发生起始时间')!.props.onChange({ target: { value: '2026-01-02T05:07' } })
    findInput(tree, '发生截止时间')!.props.onChange({ target: { value: '2026-01-02T05:06' } })
    tree = renderDrawer()
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(callsBeforeInvalid)
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('起始时间不能晚于截止时间')
    expect(html).not.toContain('HIST.VFD')
    expect(html).not.toContain('加载中…')
  })

  it('ignores stale history responses across state/time changes and invalid ranges', async () => {
    const pending: Array<{
      resolve: (value: { alarms: AlarmEvent[] }) => void
      reject: (reason: unknown) => void
    }> = []
    const listSpy = vi.spyOn(apiClient, 'listAlarms').mockImplementation(() => new Promise((resolve, reject) => {
      pending.push({ resolve, reject })
    }))

    let tree = renderDrawer()
    findButton(tree, '历史报警')!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(1)

    findStateButton(tree, STATE_LABEL.active_ack)!.props.onClick!()
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(2)
    expect(listSpy.mock.calls[1]?.[0]).toEqual({
      scope: 'history', limit: 200, state: 'active_ack',
    })

    pending[1].resolve({ alarms: [historyAlarm({ id: 22, tagId: 'NEW.State', message: '最新状态' })] })
    await flush()
    tree = renderDrawer()
    expect(renderToStaticMarkup(tree)).toContain('NEW.State')
    pending[0].resolve({ alarms: [historyAlarm({ id: 21, tagId: 'OLD.State', message: '旧状态' })] })
    await flush()
    tree = renderDrawer()
    let html = renderToStaticMarkup(tree)
    expect(html).toContain('NEW.State')
    expect(html).not.toContain('OLD.State')

    findInput(tree, '发生起始时间')!.props.onChange({ target: { value: '2026-01-02T03:04' } })
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(3)
    findInput(tree, '发生起始时间')!.props.onChange({ target: { value: '2026-01-02T05:07' } })
    findInput(tree, '发生截止时间')!.props.onChange({ target: { value: '2026-01-02T05:06' } })
    tree = renderDrawer()
    expect(listSpy).toHaveBeenCalledTimes(3)
    pending[2].resolve({ alarms: [historyAlarm({ id: 23, tagId: 'LATE.Range', message: '非法范围迟到' })] })
    await flush()
    tree = renderDrawer()
    html = renderToStaticMarkup(tree)
    expect(html).not.toContain('LATE.Range')
    expect(html).not.toContain('NEW.State')
    expect(html).toContain('起始时间不能晚于截止时间')
  })
})
