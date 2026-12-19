import { Children, isValidElement, useEffect, useState } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CommandWriteResponse, FaceplateProps, ScreenJson, TagDataType, TagQuality, TagRuntimeValue, TagValue,
} from '../contracts'
import CommandPanel from '../faceplates/command-panel'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { FaceplateHost } from './FaceplateHost'

/* 与 expansion.test.tsx 相同的 Node 环境 hook 替身：SSR 下由测试掌握命令弹窗状态。 */
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useState: vi.fn(),
}))

const hookState: unknown[] = []
const hookEffects: Array<() => void | (() => void)> = []
let hookCursor = 0

function resetHooks(): void {
  hookState.length = 0
  hookEffects.length = 0
  hookCursor = 0
}

beforeEach(async () => {
  resetHooks()
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const index = hookCursor++
    if (index >= hookState.length) hookState.push(initial)
    return [hookState[index], (next: unknown) => {
      hookState[index] = typeof next === 'function'
        ? (next as (previous: unknown) => unknown)(hookState[index])
        : next
    }]
  })
  vi.mocked(useEffect).mockImplementation((effect) => { hookEffects.push(effect) })
  vi.stubGlobal('window', new EventTarget())
  realtimeStore.setConnectionStatus('connected')
  realtimeStore.applyFrame({ type: 'tag_snapshot', tsMs: 0, payload: { values: {} } })
  authStore.reset()
  vi.spyOn(apiClient, 'getMe').mockResolvedValue({
    authenticated: true,
    user: { id: 1, username: 'operator', role: 'operator' },
  })
  // FaceplateHost 使用 apiClient.writeCommand；测试一律替换为模拟传输，绝不接触真实服务。
  vi.spyOn(apiClient, 'writeCommand').mockResolvedValue({ ok: true, result: 'ok', requestId: 'unset' })
  await authStore.refresh()
})

afterEach(() => {
  realtimeStore.setConnectionStatus('disconnected')
  authStore.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHooks()
})

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function findClickHandler(tree: ReactNode, label: string): (() => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; label?: string; onClick?: () => void }>(child)) continue
    if (child.props.onClick && (child.props.label === label || child.props.children === label)) {
      return child.props.onClick
    }
    const handler = findClickHandler(child.props.children, label)
    if (handler) return handler
  }
}

function findNumberInput(tree: ReactNode): ((event: { target: { value: string } }) => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{
      children?: ReactNode; onChange?: (event: { target: { value: string } }) => void; type?: string
    }>(child)) continue
    if (child.props.type === 'number' && child.props.onChange) return child.props.onChange
    const handler = findNumberInput(child.props.children)
    if (handler) return handler
  }
}

function typesOf(entries: Record<string, TagDataType>): ReadonlyMap<string, TagDataType> {
  return new Map(Object.entries(entries))
}

function screenWithNode(widgetId: string, tagBindings: Record<string, string>, props: Record<string, unknown>): ScreenJson {
  return {
    id: 'main-power', schemaVersion: '1.0', revision: 3, title: '主接线',
    canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [{
      id: 'num1', widgetId, x: 0, y: 0, width: 132, height: 40, props, tagBindings,
    }],
    edges: [],
  }
}

/**
 * 走真实 `FaceplateHost`：App 会把它从当前工程点表得到的 `tagTypes` 传进来，
 * FaceplateHost 再交给注册的 Faceplate 组件。测试只替换 hook 提交与传输，不伪造 Manifest。
 */
function mountHost(options: {
  tagTypes?: ReadonlyMap<string, TagDataType>
  screen?: ScreenJson
  values?: Record<string, TagRuntimeValue>
  faceplateId?: string
  expectedTagsEtag?: string | null
  expectedScreenRevision?: number | null
  requireVersionContext?: boolean
} = {}) {
  resetHooks()
  realtimeStore.applyFrame({
    type: 'tag_snapshot', tsMs: 0,
    payload: { values: Object.fromEntries((options.values ? Object.entries(options.values) : [])) },
  })
  const hostProps: ComponentProps<typeof FaceplateHost> = {
    open: { faceplateId: options.faceplateId ?? 'command-panel', nodeId: 'num1' },
    screen: options.screen ?? screenWithNode('numeric-input', { cmd: 'setpoint.cmd', value: 'setpoint.value' }, {}),
    tagTypes: options.tagTypes,
    readonly: false,
    expectedTagsEtag: options.expectedTagsEtag,
    expectedScreenRevision: options.expectedScreenRevision,
    requireVersionContext: options.requireVersionContext,
    onClose: vi.fn(),
  }
  const view = {
    props: hostProps,
    tree: null as ReactNode,
    render() {
      hookCursor = 0
      hookEffects.length = 0
      function HostView() {
        const host = FaceplateHost(hostProps)
        if (!host) throw new Error('FaceplateHost 未返回弹窗')
        const boundary = Children.only(
          (host.props as { children: ReactNode }).children,
        ) as ReactElement<Record<string, unknown>>
        const panel = (boundary.type as (props: Record<string, unknown>) => ReactNode)(boundary.props)
        if (!isValidElement(panel)) throw new Error('FaceplateBoundary 未渲染 Faceplate 组件')
        const element = panel as ReactElement<FaceplateProps>
        view.tree = (element.type as (props: FaceplateProps) => ReactNode)(element.props)
        return view.tree
      }
      const markup = renderToStaticMarkup(<HostView />)
      const clickHandler = (label: string) => {
        const handler = findClickHandler(view.tree, label)
        expect(handler, label).toBeDefined()
        return handler as () => void
      }
      return {
        markup,
        click(label: string) { clickHandler(label)() },
        clickHandler,
        input(value: string) {
          const handler = findNumberInput(view.tree)
          expect(handler, 'number input').toBeDefined()
          handler?.({ target: { value } })
        },
        flushEffects() {
          for (const effect of hookEffects) effect()?.()
        },
      }
    },
  }
  return view
}

describe('command-panel 经 FaceplateHost 的真实入口', () => {
  it('P2 真实 numeric-input Manifest + int16 点位：拒绝 0.5，合法整数照常确认下发', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-int16' })
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'int16', 'setpoint.value': 'int16' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    const initial = view.render()
    expect(initial.markup).toContain('仅接受整数')

    initial.input('0.5')
    const invalid = view.render()
    expect(invalid.markup).toContain('该写点位只接受整数')
    expect(invalid.markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    invalid.click('下一步')
    expect(view.render().markup).not.toContain('确认下发该设定值？')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()

    view.render().input('42')
    view.render().click('下一步')
    const confirmation = view.render()
    expect(confirmation.markup).toContain('确认下发该设定值？')
    confirmation.click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd',
      value: 42,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'num1',
      reason: '操作员手动操作',
      clientCommandId: expect.any(String),
    }))
  })

  it('P2 真实点位为 float32 时仍允许小数写入', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-float' })
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'float32', 'setpoint.value': 'float32' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    view.render().input('42.5')
    view.render().click('下一步')
    const confirmation = view.render()
    expect(confirmation.markup).not.toContain('该写点位只接受整数')
    expect(confirmation.markup).toContain('42.5')
    confirmation.click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd', value: 42.5, confirmed: true,
    }))
  })

  /**
   * 实际清单 + 真实 tagTypes 入口：float32 点位即使 `max=1e40` 是合法 double 配置，
   * 也必须按后端 `TryGetSingle + float.IsFinite` 拦截单精度无法表示的值。
   */
  const wideScreen = () => screenWithNode(
    'numeric-input',
    { cmd: 'setpoint.cmd', value: 'setpoint.value' },
    { min: -1e40, max: 1e40, step: 1, decimals: 1 },
  )

  it('P2 float32 超限 4e38/-4e38 在准备阶段即被拦截且请求计数为零', () => {
    const view = mountHost({
      screen: wideScreen(),
      tagTypes: typesOf({ 'setpoint.cmd': 'float32', 'setpoint.value': 'float32' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })

    for (const raw of ['4e38', '-4e38']) {
      view.render().input(raw)
      const markup = view.render().markup
      expect(markup, raw).toContain('设定值超出该 float 变量的可表示范围')
      expect(markup, raw).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
      view.render().click('下一步')
      expect(view.render().markup, raw).not.toContain('确认下发该设定值？')
    }
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('P2 float32 合理大数仍可写，且 payload 保持用户输入的 double 不被 fround 改写', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-f32-ok' })
    const view = mountHost({
      screen: wideScreen(),
      tagTypes: typesOf({ 'setpoint.cmd': 'float32', 'setpoint.value': 'float32' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })

    view.render().input('3e38')
    expect(view.render().markup).not.toContain('设定值超出该 float 变量的可表示范围')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')
    view.render().click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd', value: 3e38, confirmed: true,
    }))
  })

  it('P2 相同大数在合法 float64 配置仍可写', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-f64-ok' })
    const view = mountHost({
      screen: wideScreen(),
      tagTypes: typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })

    view.render().input('4e38')
    expect(view.render().markup).not.toContain('设定值超出该 float 变量的可表示范围')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd', value: 4e38, confirmed: true,
    }))
  })

  it('P2 float64→float32→float64 来回改类型后旧确认仍被撤回且不下发', async () => {
    const view = mountHost({
      screen: wideScreen(),
      tagTypes: typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })

    // float64 配置下 4e38 是合法值，可以先进入确认；改到 float32 后同一确认不得再下发。
    view.render().input('4e38')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')

    view.props.tagTypes = typesOf({ 'setpoint.cmd': 'float32', 'setpoint.value': 'float32' })
    view.render()
    // 不等待 effect 撤回，立刻改回原类型：只比较当前签名会误判为「未变化」。
    view.props.tagTypes = typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' })
    const flipped = view.render()
    flipped.click('确认下发')
    await flush()

    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发该设定值？')
    expect(markup).toContain('配置或绑定已变更，请重新核对')
  })

  it('P2 int16 点位按可表示范围校验，未超出范围的负整数可下发', async () => {
    const screen = screenWithNode(
      'numeric-input',
      { cmd: 'setpoint.cmd', value: 'setpoint.value' },
      { min: -40000, max: 40000, step: 1, decimals: 1, unit: 'MW' },
    )
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-range' })
    const view = mountHost({
      screen,
      tagTypes: typesOf({ 'setpoint.cmd': 'int16', 'setpoint.value': 'int16' }),
      values: { 'setpoint.value': tag('setpoint.value', 0) },
    })

    view.render().input('32768')
    const overflow = view.render()
    expect(overflow.markup).toContain('设定值必须在 -32768 ~ 32767 之间')
    expect(overflow.markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    overflow.click('下一步')
    expect(view.render().markup).not.toContain('确认下发该设定值？')

    view.render().input('-32768')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()
    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ value: -32768 }))
  })

  it('P2 工程点表缺少该写点位类型时保守阻止数值写入', () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-missing' })
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.value': 'int16' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    const markup = view.render().markup
    expect(markup).toContain('写点位的工程点表类型缺失，禁止下发')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)

    view.render().input('42')
    view.render().click('下一步')
    expect(view.render().markup).not.toContain('确认下发该设定值？')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('P2 点位类型在等待确认期间变化时撤回旧确认且不下发', async () => {
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'int16', 'setpoint.value': 'int16' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    view.render().input('42')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')

    view.props.tagTypes = typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' })
    const stale = view.render()
    stale.click('确认下发')
    await flush()

    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发该设定值？')
    expect(markup).toContain('配置或绑定已变更，请重新核对')
  })

  it('P2 服务端明确拒绝无效值时提示原因并撤回该确认', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({
      ok: false, result: 'rejected_validation', code: 'INVALID_VALUE',
      message: 'Expected a non-null int16 value.',
    })
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    view.render().input('0.5')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
    const markup = view.render().markup
    expect(markup).toContain('写入值被服务端判定无效')
    expect(markup).toContain('Expected a non-null int16 value.')
    expect(markup).not.toContain('确认下发该设定值？')
  })

  it('P2 HTTP 400 回退路径同样撤回无效确认', async () => {
    vi.mocked(apiClient.writeCommand).mockRejectedValue(new HmiApiError(400, { message: 'bad numeric value' }))
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'float64', 'setpoint.value': 'float64' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
    })
    view.render().input('0.5')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()

    const markup = view.render().markup
    expect(markup).toContain('bad numeric value')
    expect(markup).not.toContain('确认下发该设定值？')
  })

  it('P1 拨动开关经 FaceplateHost 等待确认期间反馈变为目标值后撤回且不下发', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-toggle' })
    const view = mountHost({ screen, values: { 'mode.state': tag('mode.state', false) } })

    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')

    realtimeStore.applyFrame({
      type: 'tag_delta', tsMs: 2,
      payload: { changes: [tag('mode.state', true)] },
    })
    const stale = view.render()
    stale.click('确认下发')
    await flush()

    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发')
    expect(markup).toContain('当前反馈状态已变化')
  })

  it('P1 command-panel 响应 result=state_unknown 明示状态未知并撤回确认，禁止盲目重试', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    vi.mocked(apiClient.writeCommand).mockResolvedValue({
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-unknown',
      message: 'Write timed out after dispatch.',
    })
    const view = mountHost({ screen, values: { 'mode.state': tag('mode.state', false) } })

    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')
    view.render().click('确认下发')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
    const markup = view.render().markup
    expect(markup).toContain('指令已发出但状态未知，请现场或待下一轮只读采样确认，切勿盲目重试')
    expect(markup).toContain('data-kind="state_unknown"')
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('WRITE_TIMEOUT')
    expect(markup).toContain('req-unknown')
    expect(markup).toContain('Write timed out after dispatch.')
    expect(markup).not.toContain('确认下发')
  })

  it.each([
    ['HTTP 504 且 detail.result=state_unknown', new HmiApiError(504, {
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-http', message: 'Write timeout.',
    })],
    ['非 504 状态但 detail.result=state_unknown', new HmiApiError(502, {
      result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-http',
    })],
    ['HTTP 504 缺少 detail.result', new HmiApiError(504, { code: 'WRITE_TIMEOUT', requestId: 'req-http' })],
  ] as const)(
    'P1 command-panel HmiApiError（%s）同样映射为状态未知警告并撤回确认',
    async (_label, error) => {
      const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
      vi.mocked(apiClient.writeCommand).mockRejectedValue(error)
      const view = mountHost({ screen, values: { 'mode.state': tag('mode.state', false) } })

      view.render().click('开启')
      view.render().click('确认下发')
      await flush()

      expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
      const markup = view.render().markup
      expect(markup).toContain('指令已发出但状态未知，请现场或待下一轮只读采样确认，切勿盲目重试')
      expect(markup).toContain('data-kind="state_unknown"')
      expect(markup).toContain('role="alert"')
      expect(markup).toContain('WRITE_TIMEOUT')
      expect(markup).toContain('req-http')
      expect(markup).not.toContain('确认下发')
    },
  )

  function switchScreen() {
    return screenWithNode('breaker-qf', {
      cmdClose: 'qf1.close', cmdOpen: 'qf1.open', interlock: 'qf1.lock', status: 'qf1.status',
    }, { label: '1AH.QF' })
  }

  it('P1 switch-control 响应 result=state_unknown 明示状态未知并撤回确认，禁止盲目重试', async () => {
    vi.mocked(apiClient.writeCommand).mockResolvedValue({
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-sw-unknown',
      message: 'Write timed out after dispatch.',
    })
    const view = mountHost({
      faceplateId: 'switch-control',
      screen: switchScreen(),
      values: {
        'qf1.lock': tag('qf1.lock', false),
        'qf1.status': tag('qf1.status', false),
      },
    })

    view.render().click('分闸')
    expect(view.render().markup).toContain('确认执行分闸')
    view.render().click('确认执行分闸')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
    const markup = view.render().markup
    expect(markup).toContain('指令已发出但状态未知，请现场或待下一轮只读采样确认，切勿盲目重试')
    expect(markup).toContain('data-kind="state_unknown"')
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('WRITE_TIMEOUT')
    expect(markup).toContain('req-sw-unknown')
    expect(markup).not.toContain('确认执行分闸')
  })

  it('P1 switch-control HTTP 504 携带 detail.result=state_unknown 同样映射警告且撤回确认', async () => {
    vi.mocked(apiClient.writeCommand).mockRejectedValue(new HmiApiError(504, {
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-sw-http',
      message: 'Write timeout.',
    }))
    const view = mountHost({
      faceplateId: 'switch-control',
      screen: switchScreen(),
      values: {
        'qf1.lock': tag('qf1.lock', false),
        'qf1.status': tag('qf1.status', false),
      },
    })

    view.render().click('分闸')
    view.render().click('确认执行分闸')
    await flush()

    expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
    const markup = view.render().markup
    expect(markup).toContain('指令已发出但状态未知，请现场或待下一轮只读采样确认，切勿盲目重试')
    expect(markup).toContain('data-kind="state_unknown"')
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('WRITE_TIMEOUT')
    expect(markup).toContain('req-sw-http')
    expect(markup).not.toContain('确认执行分闸')
  })

  it('Phase 11 command-panel 确认提交带出 clientCommandId 与版本凭据，双重点击共用同一编号且每次新确认生成新编号', async () => {
    const write = vi.mocked(apiClient.writeCommand)
    const resolves: Array<(res: CommandWriteResponse) => void> = []
    write.mockImplementation(() => new Promise<CommandWriteResponse>((resolve) => { resolves.push(resolve) }))
    const view = mountHost({
      tagTypes: typesOf({ 'setpoint.cmd': 'int16', 'setpoint.value': 'int16' }),
      values: { 'setpoint.value': tag('setpoint.value', 10) },
      expectedTagsEtag: 'tags-rev-11',
      expectedScreenRevision: 7,
    })

    view.render().input('42')
    view.render().click('下一步')
    const confirm1 = view.render().clickHandler('确认下发')
    confirm1()
    confirm1()
    await Promise.resolve()
    expect(write).toHaveBeenCalledTimes(1)
    const first = write.mock.calls[0][0]
    expect(first).toEqual(expect.objectContaining({
      tagId: 'setpoint.cmd',
      value: 42,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'num1',
      expectedTagsEtag: 'tags-rev-11',
      expectedScreenRevision: 7,
      clientCommandId: expect.any(String),
    }))
    expect(String(first.clientCommandId).length).toBeGreaterThan(0)
    resolves.shift()!({ ok: true, result: 'ok', requestId: 'req-phase11-1' })
    await flush()

    view.render().input('43')
    view.render().click('下一步')
    view.render().click('确认下发')
    await Promise.resolve()
    expect(write).toHaveBeenCalledTimes(2)
    const second = write.mock.calls[1][0]
    expect(second).toEqual(expect.objectContaining({
      tagId: 'setpoint.cmd',
      value: 43,
      expectedTagsEtag: 'tags-rev-11',
      expectedScreenRevision: 7,
      clientCommandId: expect.any(String),
    }))
    expect(second.clientCommandId).not.toBe(first.clientCommandId)
    resolves.shift()!({ ok: true, result: 'ok', requestId: 'req-phase11-2' })
    await flush()
  })

  it('Phase 11 switch-control 确认提交带出 clientCommandId 与版本凭据且拦截双击重复下发', async () => {
    const write = vi.mocked(apiClient.writeCommand)
    const resolves: Array<(res: CommandWriteResponse) => void> = []
    write.mockImplementation(() => new Promise<CommandWriteResponse>((resolve) => { resolves.push(resolve) }))
    const view = mountHost({
      faceplateId: 'switch-control',
      screen: switchScreen(),
      values: {
        'qf1.lock': tag('qf1.lock', false),
        'qf1.status': tag('qf1.status', false),
      },
      expectedTagsEtag: 'tags-sw-11',
      expectedScreenRevision: 9,
    })

    view.render().click('分闸')
    const confirm = view.render().clickHandler('确认执行分闸')
    confirm()
    confirm()
    await Promise.resolve()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0][0]).toEqual(expect.objectContaining({
      tagId: 'qf1.open',
      value: true,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'num1',
      interlockTag: 'qf1.lock',
      expectedTagsEtag: 'tags-sw-11',
      expectedScreenRevision: 9,
      clientCommandId: expect.any(String),
    }))
    resolves.shift()!({ ok: true, result: 'ok', requestId: 'req-sw-11' })
    await flush()
  })

  it.each([
    [
      'DUPLICATE_COMMAND_ID',
      { ok: false, result: 'rejected_duplicate', code: 'DUPLICATE_COMMAND_ID', requestId: 'req-dup' },
      '该指令请求已提交过，系统已拦截重复下发，请关闭确认后重新核对实时状态再操作。',
    ],
    [
      'WRITE_POLICY_REQUIRED',
      { ok: false, result: 'rejected_validation', code: 'WRITE_POLICY_REQUIRED', requestId: 'req-policy' },
      '该测点未满足真机写入条件（需设为读写或只写，数值须设写入上下限，Modbus 须配对应写功能码），当前保持只读保护。',
    ],
    [
      'WRITE_LIMIT_EXCEEDED',
      { ok: false, result: 'rejected_validation', code: 'WRITE_LIMIT_EXCEEDED', requestId: 'req-limit' },
      '输入数值超出该测点允许的安全写入范围（writeLimits）。',
    ],
  ] as const)(
    'Phase 11 command-panel 响应 %s 在反馈条展示中文说明并撤回确认',
    async (code, response, expected) => {
      vi.mocked(apiClient.writeCommand).mockResolvedValue(response as unknown as CommandWriteResponse)
      const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
      const view = mountHost({
        screen,
        values: { 'mode.state': tag('mode.state', false) },
        expectedTagsEtag: 'tags-err-11',
        expectedScreenRevision: 3,
      })

      view.render().click('开启')
      expect(view.render().markup).toContain('确认下发')
      view.render().click('确认下发')
      await flush()

      const markup = view.render().markup
      expect(markup).toContain(expected)
      expect(markup).not.toContain('确认下发')
      expect(markup).toContain(response.requestId)
    },
  )

  it.each([
    [
      'DUPLICATE_COMMAND_ID',
      new HmiApiError(409, {
        ok: false, result: 'rejected_duplicate', code: 'DUPLICATE_COMMAND_ID', requestId: 'req-dup-http',
      }),
      '该指令请求已提交过，系统已拦截重复下发，请关闭确认后重新核对实时状态再操作。',
    ],
    [
      'WRITE_POLICY_REQUIRED',
      new HmiApiError(400, {
        ok: false, result: 'rejected_validation', code: 'WRITE_POLICY_REQUIRED', requestId: 'req-policy-http',
      }),
      '该测点未满足真机写入条件（需设为读写或只写，数值须设写入上下限，Modbus 须配对应写功能码），当前保持只读保护。',
    ],
    [
      'WRITE_LIMIT_EXCEEDED',
      new HmiApiError(400, {
        ok: false, result: 'rejected_validation', code: 'WRITE_LIMIT_EXCEEDED', requestId: 'req-limit-http',
      }),
      '输入数值超出该测点允许的安全写入范围（writeLimits）。',
    ],
  ] as const)(
    'Phase 11 command-panel HmiApiError detail.code=%s 同样展示中文说明并撤回确认',
    async (code, error, expected) => {
      vi.mocked(apiClient.writeCommand).mockRejectedValue(error)
      const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
      const view = mountHost({
        screen,
        values: { 'mode.state': tag('mode.state', false) },
        expectedTagsEtag: 'tags-err-11',
        expectedScreenRevision: 3,
      })

      view.render().click('开启')
      view.render().click('确认下发')
      await flush()

      const markup = view.render().markup
      expect(markup).toContain(expected)
      expect(markup).not.toContain('确认下发')
      expect(markup).toContain(String((error.detail as { requestId?: unknown }).requestId))
      expect(code).toBeTruthy()
    },
  )

  it('FaceplateHost 未传版本上下文时仍生成 clientCommandId', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-id' })
    const view = mountHost({ screen, values: { 'mode.state': tag('mode.state', false) } })
    view.render().click('开启')
    view.render().click('确认下发')
    await flush()
    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'mode.cmd',
      clientCommandId: expect.any(String),
    }))
  })

  it('P0-1 live 工程缺失 expectedTagsEtag 时拦截提交并提示等待配置就绪', () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    const view = mountHost({
      screen,
      values: { 'mode.state': tag('mode.state', false) },
      requireVersionContext: true,
    })
    const markup = view.render().markup
    expect(markup).toContain('等待配置就绪')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>开启<\/button>/)
    view.render().click('开启')
    expect(view.render().markup).not.toContain('确认下发')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('P0-1 command-panel 进入确认后 expectedTagsEtag 变化自动撤回并提示，提交数为 0', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    const view = mountHost({
      screen,
      values: { 'mode.state': tag('mode.state', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })
    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')

    view.props.expectedTagsEtag = 'tags-B'
    const stale = view.render()
    expect(stale.markup).toMatch(/<button[^>]+disabled=""[^>]*>确认下发<\/button>/)
    stale.click('确认下发')
    await flush()
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发')
    expect(markup).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 command-panel 进入确认后 expectedScreenRevision 变化自动撤回并提示，提交数为 0', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    const view = mountHost({
      screen,
      values: { 'mode.state': tag('mode.state', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })
    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')

    view.props.expectedScreenRevision = 4
    const stale = view.render()
    stale.flushEffects()
    await flush()
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发')
    expect(markup).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 command-panel 进入确认后 auth 变化自动撤回并提示，提交数为 0', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    const view = mountHost({
      screen,
      values: { 'mode.state': tag('mode.state', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })
    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')

    vi.mocked(apiClient.getMe).mockResolvedValue({
      authenticated: true,
      user: { id: 2, username: 'operator2', role: 'operator' },
    })
    await authStore.refresh()
    const stale = view.render()
    stale.flushEffects()
    await flush()
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    const markup = view.render().markup
    expect(markup).not.toContain('确认下发')
    expect(markup).toContain('点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对')
  })

  it('P0-1 command-panel 强触旧确认提交也只携带冻结时的版本凭据', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    vi.mocked(apiClient.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-frozen' })
    const view = mountHost({
      screen,
      values: { 'mode.state': tag('mode.state', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })
    view.render().click('开启')
    const confirm = view.render().clickHandler('确认下发')
    view.props.expectedTagsEtag = 'tags-B'
    view.props.expectedScreenRevision = 4
    confirm()
    await flush()
    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
      clientCommandId: expect.any(String),
    }))
  })

  it('P1-2 push-button state_unknown 后锁态阻断重复下发，核实后才重新准备确认', async () => {
    const screen = screenWithNode('push-button', { cmd: 'cmd.start', feedback: 'cmd.feedback' }, { label: '启动' })
    const write = vi.mocked(apiClient.writeCommand)
    write.mockResolvedValueOnce({
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-u1',
    }).mockResolvedValueOnce({ ok: true, result: 'ok', requestId: 'req-u2' })
    const view = mountHost({ screen, values: { 'cmd.feedback': tag('cmd.feedback', false) } })

    const run = view.render().clickHandler('执行')
    run()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)
    let markup = view.render().markup
    expect(markup).toContain('已核实状态，重新准备确认')
    expect(markup).toContain('上一条指令状态未知，禁止盲目重发')
    expect(markup).not.toMatch(/>执行<\/button>/)

    // 旧按钮引用再次触发同样不得产生第二次写入。
    run()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)

    view.render().click('已核实状态，重新准备确认')
    markup = view.render().markup
    expect(markup).toContain('执行')
    view.render().click('执行')
    await flush()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['expectedTagsEtag', 'tags-B', 3, { cmd: 'cmd.start', feedback: 'cmd.feedback' }, 'cmd.start'],
    ['expectedScreenRevision', 'tags-A', 4, { cmd: 'cmd.start', feedback: 'cmd.feedback' }, 'cmd.start'],
    ['cmd 绑定', 'tags-A', 3, { cmd: 'cmd.next', feedback: 'cmd.feedback' }, 'cmd.next'],
    ['interlock 绑定', 'tags-A', 3, { cmd: 'cmd.start', feedback: 'cmd.feedback', interlock: 'cmd.lock' }, 'cmd.start'],
  ] as const)(
    'P0-1-R2 push-button 打开后 %s 变化自动撤回待确认，旧提交为 0，重新确认准备后冻结新快照才可提交',
    async (_label, nextTagsEtag, nextRevision, nextBindings, expectedTag) => {
      const screen = screenWithNode('push-button', { cmd: 'cmd.start', feedback: 'cmd.feedback' }, { label: '启动' })
      const write = vi.mocked(apiClient.writeCommand)
      write.mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-bool-freeze' })
      const view = mountHost({
        screen,
        values: {
          'cmd.feedback': tag('cmd.feedback', false),
          'cmd.lock': tag('cmd.lock', false),
        },
        expectedTagsEtag: 'tags-A',
        expectedScreenRevision: 3,
      })

      const opened = view.render()
      expect(opened.markup).toMatch(/>执行<\/button>/)
      const staleRun = opened.clickHandler('执行')

      view.props.expectedTagsEtag = nextTagsEtag
      view.props.expectedScreenRevision = nextRevision
      screen.nodes[0] = { ...screen.nodes[0], tagBindings: nextBindings }
      const withdrawn = view.render()
      withdrawn.flushEffects()

      expect(withdrawn.markup).not.toMatch(/>执行<\/button>/)
      expect(withdrawn.markup).toContain('重新确认准备')
      expect(withdrawn.markup).toContain(
        '当前配置、版本或会话状态已变化，已自动撤回待确认，请重新核对后准备执行',
      )

      staleRun()
      await flush()
      expect(write).not.toHaveBeenCalled()

      withdrawn.click('重新确认准备')
      const ready = view.render()
      expect(ready.markup).toMatch(/>执行<\/button>/)
      ready.click('执行')
      await flush()
      expect(write).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        tagId: expectedTag,
        value: true,
        confirmed: true,
        expectedTagsEtag: nextTagsEtag,
        expectedScreenRevision: nextRevision,
        clientCommandId: expect.any(String),
      }))
    },
  )

  it('P0-1-R2 push-button 非 504 普通失败后重置待确认，不自动以新编号重发，须重新确认准备', async () => {
    const screen = screenWithNode('push-button', { cmd: 'cmd.start', feedback: 'cmd.feedback' }, { label: '启动' })
    const write = vi.mocked(apiClient.writeCommand)
    write.mockRejectedValueOnce(new HmiApiError(500, {
      ok: false, result: 'driver_error', code: 'DRIVER_ERROR', requestId: 'req-500', message: 'Write failed',
    })).mockResolvedValueOnce({ ok: true, result: 'ok', requestId: 'req-ok' })
    const view = mountHost({
      screen,
      values: { 'cmd.feedback': tag('cmd.feedback', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })

    const run = view.render().clickHandler('执行')
    run()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)
    const firstCommandId = write.mock.calls[0]?.[0].clientCommandId
    expect(firstCommandId).toEqual(expect.any(String))

    const failed = view.render()
    expect(failed.markup).toContain('重新确认准备')
    expect(failed.markup).not.toMatch(/>执行<\/button>/)

    // 同一旧确认再次触发绝不带着新编号或旧编号重复下发。
    run()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)

    failed.click('重新确认准备')
    const ready = view.render()
    expect(ready.markup).toMatch(/>执行<\/button>/)
    ready.click('执行')
    await flush()
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1]?.[0].clientCommandId).not.toBe(firstCommandId)
  })

  it('P2 同账号会话过期恢复（sessionVersion 变化）后 command-panel bool 确认自动撤回且不下发', async () => {
    const screen = screenWithNode('push-button', { cmd: 'cmd.start', feedback: 'cmd.feedback' }, { label: '启动' })
    const view = mountHost({
      screen,
      values: { 'cmd.feedback': tag('cmd.feedback', false) },
      expectedTagsEtag: 'tags-A',
      expectedScreenRevision: 3,
    })
    const opened = view.render()
    expect(opened.markup).toMatch(/>执行<\/button>/)
    const staleRun = opened.clickHandler('执行')

    const versionBefore = authStore.getState().sessionVersion
    authStore.markSessionExpired()
    await flush()
    const renewed = authStore.getState()
    expect(renewed.ready).toBe(true)
    expect(renewed.user).toMatchObject({ username: 'operator', role: 'operator' })
    expect(renewed.sessionVersion).toBeGreaterThan(versionBefore)

    const withdrawn = view.render()
    withdrawn.flushEffects()
    expect(withdrawn.markup).not.toMatch(/>执行<\/button>/)
    expect(withdrawn.markup).toContain('重新确认准备')
    expect(withdrawn.markup).toContain(
      '当前配置、版本或会话状态已变化，已自动撤回待确认，请重新核对后准备执行',
    )
    staleRun()
    await flush()
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-2 toggle-switch 504 后须核实并重新进入待确认，确认前不产生第二次写入', async () => {
    const screen = screenWithNode('toggle-switch', { cmd: 'mode.cmd', state: 'mode.state' }, { label: '模式使能' })
    const write = vi.mocked(apiClient.writeCommand)
    write.mockRejectedValueOnce(new HmiApiError(504, {
      ok: false, result: 'state_unknown', code: 'WRITE_TIMEOUT', requestId: 'req-504',
    })).mockResolvedValueOnce({ ok: true, result: 'ok', requestId: 'req-ok' })
    const view = mountHost({ screen, values: { 'mode.state': tag('mode.state', false) } })

    view.render().click('开启')
    const confirm = view.render().clickHandler('确认下发')
    confirm()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)
    let markup = view.render().markup
    expect(markup).toContain('已核实状态，重新准备确认')
    expect(markup).toContain('data-kind="state_unknown"')
    expect(markup).not.toContain('开启')

    // 旧确认引用在锁态下也不得再次下发。
    confirm()
    await flush()
    expect(write).toHaveBeenCalledTimes(1)

    view.render().click('已核实状态，重新准备确认')
    markup = view.render().markup
    expect(markup).not.toContain('确认下发')
    view.render().click('开启')
    expect(write).toHaveBeenCalledTimes(1)
    expect(view.render().markup).toContain('确认下发')
    view.render().click('确认下发')
    await flush()
    expect(write).toHaveBeenCalledTimes(2)
  })

  it('switch-pair 在 cmdClose===cmdOpen 同点位时合闸写 true、分闸写 false', async () => {
    const write = vi.mocked(apiClient.writeCommand)
    write.mockResolvedValue({ ok: true, requestId: 'req-pair', result: 'ok' })
    const pairScreen = screenWithNode('switch-pair', {
      status: 'Ctrl.MainSwitch',
      cmdClose: 'Ctrl.MainSwitch',
      cmdOpen: 'Ctrl.MainSwitch',
    }, { label: '1QF 联动开关' })

    const openView = mountHost({
      screen: pairScreen,
      values: { 'Ctrl.MainSwitch': tag('Ctrl.MainSwitch', true) },
    })
    openView.render().click('分闸')
    expect(openView.render().markup).toContain('<b>false</b>')
    openView.render().click('确认下发')
    await flush()
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({
      tagId: 'Ctrl.MainSwitch',
      value: false,
      confirmed: true,
    }))

    resetHooks()
    const closeView = mountHost({
      screen: pairScreen,
      values: { 'Ctrl.MainSwitch': tag('Ctrl.MainSwitch', false) },
    })
    closeView.render().click('合闸')
    expect(closeView.render().markup).toContain('<b>true</b>')
    closeView.render().click('确认下发')
    await flush()
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({
      tagId: 'Ctrl.MainSwitch',
      value: true,
      confirmed: true,
    }))
  })
})
