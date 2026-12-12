import { Children, isValidElement, useEffect, useState } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FaceplateProps, ScreenJson, TagDataType, TagQuality, TagRuntimeValue, TagValue,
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
} = {}) {
  resetHooks()
  realtimeStore.applyFrame({
    type: 'tag_snapshot', tsMs: 0,
    payload: { values: Object.fromEntries((options.values ? Object.entries(options.values) : [])) },
  })
  const hostProps: ComponentProps<typeof FaceplateHost> = {
    open: { faceplateId: 'command-panel', nodeId: 'num1' },
    screen: options.screen ?? screenWithNode('numeric-input', { cmd: 'setpoint.cmd', value: 'setpoint.value' }, {}),
    tagTypes: options.tagTypes,
    readonly: false,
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

    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'setpoint.cmd',
      value: 42,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'num1',
      reason: '操作员手动操作',
    })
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
      expect(markup, raw).toContain('设定值超出该 float32 点位的可表示范围')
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
    expect(view.render().markup).not.toContain('设定值超出该 float32 点位的可表示范围')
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
    expect(view.render().markup).not.toContain('设定值超出该 float32 点位的可表示范围')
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
})
