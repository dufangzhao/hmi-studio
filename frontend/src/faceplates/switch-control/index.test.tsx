import { Children, isValidElement, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandWriteResponse, FaceplateProps } from '../../contracts'
import { getWidgetManifest } from '../../core/widgetRegistry'
import { HmiApiError } from '../../services/apiClient'
import { realtimeStore } from '../../services/realtimeStore'
import SwitchControl from './index'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useState: vi.fn(),
}))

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

// The Node test environment can render real markup but has no DOM for effects or clicks.
// Keep local state between renders and let tests choose when to run the effects.
function mountFaceplate() {
  const state: unknown[] = []
  const effects: Array<() => void | (() => void)> = []
  let cursor = 0
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const index = cursor++
    if (index === state.length) state.push(initial)
    return [state[index], (value: unknown) => { state[index] = value }]
  })
  vi.mocked(useEffect).mockImplementation((effect) => { effects.push(effect) })

  const manifest = getWidgetManifest('breaker-qf')
  if (!manifest) throw new Error('breaker-qf manifest is missing')
  const props: FaceplateProps = {
    screenId: 'main-power',
    node: {
      id: 'qf1', widgetId: 'breaker-qf', x: 0, y: 0, width: 56, height: 72,
      props: { label: '1AH.QF' },
      tagBindings: { cmdOpen: 'qf1.open', cmdClose: 'qf1.close', interlock: 'qf1.lock', status: 'qf1.status' },
    },
    manifest,
    values: { interlock: { id: 'qf1.lock', quality: 'good', value: false, tsMs: 1 } },
    readonly: false,
    onClose: vi.fn(),
    writeCommand: vi.fn(),
  }

  return {
    props,
    render() {
      cursor = 0
      effects.length = 0
      let tree: ReactNode
      function View() {
        tree = SwitchControl(props)
        return tree
      }
      const markup = renderToStaticMarkup(<View />)
      return {
        markup,
        click(label: string) {
          const handler = findClickHandler(tree, label)
          expect(handler, label).toBeDefined()
          handler?.()
        },
        flushEffects() {
          for (const effect of effects) effect()?.()
        },
      }
    },
  }
}

describe('switch-control', () => {
  beforeEach(() => {
    vi.stubGlobal('window', new EventTarget())
    realtimeStore.setConnectionStatus('connected')
  })

  afterEach(() => {
    realtimeStore.setConnectionStatus('disconnected')
    vi.unstubAllGlobals()
  })

  it('只读模式保留实时状态并隐藏合闸和分闸按钮', () => {
    const view = mountFaceplate()
    view.props.readonly = true
    view.props.values.status = { id: 'qf1.status', value: false, quality: 'good', tsMs: 1 }
    const { markup } = view.render()

    expect(markup).toContain('1AH.QF')
    expect(markup).toContain('已分闸')
    expect(markup).toContain('data-quality="good"')
    expect(markup).toContain('qf1.status')
    expect(markup).toContain('当前为只读模式，仅可查看状态')
    expect(markup).not.toContain('hmi-faceplate-actions')
    expect(markup).not.toContain('hmi-faceplate-warning')
  })

  it('可写且无联锁时显示两个可用按钮', () => {
    const { markup } = mountFaceplate().render()
    expect(markup).toMatch(/<button[^>]+data-tone="close"[^>]*>合闸<\/button>/)
    expect(markup).toMatch(/<button[^>]+data-tone="open"[^>]*>分闸<\/button>/)
    expect(markup).not.toContain('disabled')
  })

  it.each(['interlocked', 'disconnected'])('进入只读模式撤回确认并保留警示 (%s)', (condition) => {
    const view = mountFaceplate()
    view.render().click('分闸')
    expect(view.render().markup).toContain('确认执行分闸')
    view.props.readonly = true
    if (condition === 'interlocked') {
      view.props.values.interlock = { id: 'qf1.lock', quality: 'good', value: true, tsMs: 2 }
    } else {
      realtimeStore.setConnectionStatus('disconnected')
    }

    const readonly = view.render()
    expect(readonly.markup).not.toContain('hmi-faceplate-confirm')
    expect(readonly.markup).not.toContain('hmi-faceplate-actions')
    expect(readonly.markup).toContain(condition === 'interlocked'
      ? '联锁生效：禁止并网'
      : '实时通讯已断开，禁止远程操作')
    readonly.flushEffects()
    view.props.readonly = false
    view.props.values.interlock = { id: 'qf1.lock', quality: 'good', value: false, tsMs: 3 }
    realtimeStore.setConnectionStatus('connected')
    const restored = view.render().markup
    expect(restored).toContain('hmi-faceplate-actions')
    expect(restored).not.toContain('hmi-faceplate-confirm')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it.each(['cmdOpen', 'cmdClose', 'interlock', 'status', '位号', '节点 ID'])(
    '%s 热重载后撤回分闸确认',
    (field) => {
      const view = mountFaceplate()
      view.render().click('分闸')
      expect(view.render().markup).toContain('<code>qf1.open</code>')

      const node = view.props.node
      view.props.node = field === '位号'
        ? { ...node, props: { label: '2AH.QF' } }
        : field === '节点 ID'
          ? { ...node, id: 'qf2' }
          : { ...node, tagBindings: { ...node.tagBindings, [field]: `qf2.${field}` } }
      const reloaded = view.render()
      expect(reloaded.markup).toMatch(/<button[^>]+disabled=""[^>]*>确认执行分闸<\/button>/)
      reloaded.flushEffects()

      const cancelled = view.render().markup
      expect(cancelled).not.toContain('确认执行分闸')
      expect(cancelled).toContain('节点绑定或位号已变更，已取消待确认指令，请重新核对')
      expect(view.props.writeCommand).not.toHaveBeenCalled()
    },
  )

  it.each(['cmdOpen', 'interlock'])('提交前拒绝已变更的 %s', (slot) => {
    const view = mountFaceplate()
    view.render().click('分闸')
    const confirmation = view.render()
    view.props.node.tagBindings[slot] = `qf2.${slot}`
    confirmation.click('确认执行分闸')

    expect(view.props.writeCommand).not.toHaveBeenCalled()
    expect(view.render().markup).toContain('已取消待确认指令')
  })

  it('目标保持一致时提交确认过的点位', () => {
    const view = mountFaceplate()
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, requestId: 'req-1', result: 'ok' })
    view.render().click('分闸')
    view.render().click('确认执行分闸')
    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'qf1.open', value: true, confirmed: true,
      screenId: 'main-power', nodeId: 'qf1', interlockTag: 'qf1.lock',
    })
  })

  // P2-4：失败即时反馈不得裸露 `code`/`result` 枚举，中文码名在前，原始码留在诊断括号里。
  type WriteFailure = Extract<CommandWriteResponse, { ok: false }>
  const feedbackCases: ReadonlyArray<{
    result: WriteFailure['result']
    code: string
    message: string
    label: string
  }> = [
    { result: 'driver_error', code: 'DRIVER_ERROR', message: 'No live driver is configured.', label: '驱动写入异常' },
    {
      result: 'rejected_validation', code: 'INVALID_VALUE', message: 'Expected a non-null bool value.',
      label: '数值类型不匹配',
    },
    {
      result: 'audit_error', code: 'AUDIT_WRITE_FAILED', message: 'The audit entry could not be recorded.',
      label: '审计写入失败',
    },
  ]

  it.each(feedbackCases)(
    '$result 即时反馈显示中文码名 $label 并保留原始码 $code',
    async ({ result, code, message, label }) => {
      const view = mountFaceplate()
      vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: false, result, code, message, requestId: 'req-fb' })
      view.render().click('分闸')
      view.render().click('确认执行分闸')
      // `submit()` 在已 resolve 的写命令 promise 后继续执行，冲刷微任务即可渲染反馈。
      await Promise.resolve()
      await Promise.resolve()

      const markup = view.render().markup
      expect(markup).toContain('hmi-faceplate-result')
      expect(markup).toContain(label)
      expect(markup).toContain(code) // 原始码可追溯
      expect(markup).toContain(`（${label} · ${code}）`)
      expect(markup).not.toContain(`（${code}）`)
    },
  )

  // P2-5：三个真实失败分支统一「中文主文案（中文码名 · 原始码）」，英文 message 只作诊断后缀。
  const branchCases: ReadonlyArray<{
    result: WriteFailure['result']
    code: string
    message: string
    label: string
    main: string
  }> = [
    {
      result: 'rejected_auth', code: 'AUTH_REQUIRED', message: 'Authentication is required.',
      label: '未登录', main: '未登录：请先登录操作员及以上账号后再下发控制指令',
    },
    {
      result: 'blocked_interlock', code: 'BLOCKED_INTERLOCK', message: 'Interlock active on qf1.lock.',
      label: '联锁条件未满足', main: '操作被后端联锁拦截',
    },
    {
      result: 'rejected_stale_binding', code: 'STALE_NODE_BINDING', message: 'Node binding has changed.',
      label: '控件绑定已变更', main: '节点绑定已过期，请刷新画面后重试',
    },
  ]

  it.each(branchCases)(
    '$result 使用中文主文案与可追溯的原始码 $code',
    async ({ result, code, message, label, main }) => {
      const view = mountFaceplate()
      vi.mocked(view.props.writeCommand).mockResolvedValue({
        ok: false, result, code, message, requestId: 'req-branch',
      })
      view.render().click('分闸')
      view.render().click('确认执行分闸')
      await Promise.resolve()
      await Promise.resolve()

      const markup = view.render().markup
      expect(markup).toContain(main)
      expect(markup).toContain(`（${label} · ${code}）`)
      expect(markup).toContain('req-branch')
      // 英文原因只允许作为后缀出现，不能替代中文主文案。
      expect(markup).toContain(message)
      expect(markup.indexOf(main)).toBeLessThan(markup.indexOf(message))
    },
  )
  it.each(['disconnected', 'connecting', 'reconnecting'] as const)(
    '通讯状态 %s 撤回确认并保持两种操作禁用',
    (status) => {
      const view = mountFaceplate()
      view.render().click('合闸')
      realtimeStore.setConnectionStatus(status)
      const interrupted = view.render()
      expect(interrupted.markup).toMatch(/<button[^>]+disabled=""[^>]*>确认执行合闸<\/button>/)
      interrupted.flushEffects()

      const blocked = view.render().markup
      expect(blocked).not.toContain('确认执行合闸')
      expect(blocked).toContain('实时通讯已断开，禁止远程操作')
      expect(blocked).toMatch(/<button[^>]+disabled=""[^>]*>合闸<\/button>/)
      expect(blocked).toMatch(/<button[^>]+disabled=""[^>]*>分闸<\/button>/)
      expect(view.props.writeCommand).not.toHaveBeenCalled()
    },
  )

  it('已连接但已绑定的联锁暂无运行值时保持禁用', () => {
    const view = mountFaceplate()
    view.props.values = {}
    const { markup } = view.render()
    expect(markup).toContain('联锁点通讯异常，禁止远程操作')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>合闸<\/button>/)
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>分闸<\/button>/)
  })

  it('P2-3 网络异常使用中文主文案并保留原始诊断', async () => {
    const view = mountFaceplate()
    vi.mocked(view.props.writeCommand).mockRejectedValue(new TypeError('Failed to fetch'))
    view.render().click('分闸')
    view.render().click('确认执行分闸')
    await Promise.resolve()
    await Promise.resolve()

    const markup = view.render().markup
    expect(markup).toContain('指令下发失败：网络或服务异常')
    expect(markup).toContain('Failed to fetch')
    expect(markup.indexOf('指令下发失败：网络或服务异常')).toBeLessThan(markup.indexOf('Failed to fetch'))
  })

  it('P2-3 HmiApiError 保留中文码名、原码与 requestId', async () => {
    const view = mountFaceplate()
    vi.mocked(view.props.writeCommand).mockRejectedValue(
      new HmiApiError(409, { code: 'BLOCKED_INTERLOCK', requestId: 'req-http' }),
    )
    view.render().click('分闸')
    view.render().click('确认执行分闸')
    await Promise.resolve()
    await Promise.resolve()

    const markup = view.render().markup
    expect(markup).toContain('指令被后端联锁或绑定校验拦截（409）')
    expect(markup).toContain('联锁条件未满足 · BLOCKED_INTERLOCK')
    expect(markup).toContain('req-http')
  })
})
