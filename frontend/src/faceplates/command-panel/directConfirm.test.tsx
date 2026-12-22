import { Children, isValidElement, useEffect, useState } from 'react'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FaceplateProps, HmiRole, ScreenJson, TagQuality, TagRuntimeValue, TagValue,
} from '../../contracts'
import { apiClient } from '../../services/apiClient'
import { authStore } from '../../services/authStore'
import { realtimeStore } from '../../services/realtimeStore'
import { FaceplateHost } from '../../app/FaceplateHost'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useState: vi.fn(),
}))

const WORKSPACE_ID = '0123456789abcdef0123456789abcdef'
const VERSION_ID = 'fedcba9876543210fedcba9876543210'
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const hookState: unknown[] = []
const hookEffects: Array<() => void | (() => void)> = []
let hookCursor = 0

function resetHooks(): void {
  hookState.length = 0
  hookEffects.length = 0
  hookCursor = 0
}

function stubWindow(search = '') {
  const target = new EventTarget() as EventTarget & { location: { search: string } }
  Object.defineProperty(target, 'location', { value: { search }, configurable: true, writable: true })
  vi.stubGlobal('window', target)
  return target
}

async function signIn(role: HmiRole | null) {
  vi.spyOn(apiClient, 'getMe').mockResolvedValue(
    role
      ? { authenticated: true, user: { id: 1, username: role, role } }
      : { authenticated: false, user: null },
  )
  await authStore.refresh()
}

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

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

function pushButtonScreen(
  props: Record<string, unknown>,
  tagBindings: Record<string, string> = { cmd: 'VFD.StartCmd', interlock: 'VFD.Interlock' },
  screenId = 'popup-vfd-inu1',
  revision = 5,
): ScreenJson {
  return {
    id: screenId,
    schemaVersion: '1.0',
    revision,
    title: '变频器控制弹窗',
    canvas: { width: 640, height: 420, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [{
      id: 'btn-cmd',
      widgetId: 'push-button',
      x: 20,
      y: 20,
      width: 110,
      height: 36,
      props,
      tagBindings,
    }],
    edges: [],
  }
}

function mountDirectConfirmHost(options: {
  screen: ScreenJson
  values?: Record<string, TagRuntimeValue>
  readonly?: boolean
  expectedTagsEtag?: string | null
  expectedScreenRevision?: number | null
  requireVersionContext?: boolean
}) {
  resetHooks()
  realtimeStore.applyFrame({
    type: 'tag_snapshot',
    tsMs: 0,
    payload: { values: options.values ?? {} },
  })
  const hostProps: ComponentProps<typeof FaceplateHost> = {
    open: { faceplateId: 'command-panel', nodeId: 'btn-cmd' },
    screen: options.screen,
    readonly: options.readonly ?? false,
    expectedTagsEtag: 'expectedTagsEtag' in options ? options.expectedTagsEtag : 'tags-etag-12',
    expectedScreenRevision: 'expectedScreenRevision' in options ? options.expectedScreenRevision : options.screen.revision,
    requireVersionContext: options.requireVersionContext ?? true,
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
      return {
        markup,
        click(label: string) {
          const handler = findClickHandler(view.tree, label)
          expect(handler, label).toBeDefined()
          handler?.()
        },
      }
    },
  }
  return view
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
  stubWindow('')
  realtimeStore.setConnectionStatus('connected')
  realtimeStore.applyFrame({ type: 'tag_snapshot', tsMs: 0, payload: { values: {} } })
  authStore.reset()
  vi.spyOn(apiClient, 'writeCommand').mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-direct' })
  await signIn('operator')
})

afterEach(() => {
  realtimeStore.setConnectionStatus('disconnected')
  authStore.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHooks()
})

describe('push-button directConfirm=true via controlled command-panel', () => {
  it('opens explicit confirmation first screen without sending writes until 执行 is clicked (supports writeValue=false and popup scope)', async () => {
    const screen = pushButtonScreen({
      label: '停止变频器',
      action: 'write',
      directConfirm: true,
      confirm: false,
      writeValue: false,
      confirmText: '确认下发停机复位（写入 false）？',
    })
    const view = mountDirectConfirmHost({
      screen,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
    })

    // 第一屏仅展示确认文案、目标写点位、写入值与「执行 / 取消」，不得自动下发任何写请求。
    const first = view.render()
    expect(first.markup).toContain('确认下发停机复位（写入 false）？')
    expect(first.markup).toContain('VFD.StartCmd')
    expect(first.markup).toContain('写入值 <b>false</b>')
    expect(first.markup).toContain('>执行</button>')
    expect(first.markup).toContain('>取消</button>')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()

    // 显式点击「执行」后携带弹窗画面范围、版本凭据、联锁点与幂等编号下发。
    first.click('执行')
    await flush()
    expect(apiClient.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'VFD.StartCmd',
      value: false,
      confirmed: true,
      screenId: 'popup-vfd-inu1',
      nodeId: 'btn-cmd',
      interlockTag: 'VFD.Interlock',
      expectedTagsEtag: 'tags-etag-12',
      expectedScreenRevision: 5,
      clientCommandId: expect.any(String),
    }))
  })

  it('revokes frozen confirmation snapshot when writeValue or revision changes before 执行', async () => {
    const screen = pushButtonScreen({
      label: '启动',
      action: 'write',
      directConfirm: true,
      writeValue: true,
      confirmText: '确认启动？',
    })
    const view = mountDirectConfirmHost({
      screen,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
    })

    const initial = view.render()
    expect(initial.markup).toContain('写入值 <b>true</b>')

    // 等待确认期间配置把 writeValue 从 true 改为 false：旧确认快照立即撤回，不得发送。
    view.props.screen = pushButtonScreen({
      label: '启动',
      action: 'write',
      directConfirm: true,
      writeValue: false,
      confirmText: '确认启动？',
    })
    const withdrawn = view.render()
    expect(withdrawn.markup).toContain('重新确认准备')
    expect(withdrawn.markup).toContain('已自动撤回待确认')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('blocks writes when interlock is active or version context is missing', () => {
    const screen = pushButtonScreen({
      label: '启动',
      action: 'write',
      directConfirm: true,
      writeValue: true,
      confirmText: '确认启动？',
    })
    const locked = mountDirectConfirmHost({
      screen,
      values: { 'VFD.Interlock': tag('VFD.Interlock', true) },
    })
    const lockedHtml = locked.render().markup
    expect(lockedHtml).toContain('联锁生效')
    expect(lockedHtml).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)
    expect(apiClient.writeCommand).not.toHaveBeenCalled()

    const missingVer = mountDirectConfirmHost({
      screen,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
      expectedTagsEtag: null,
      requireVersionContext: true,
    })
    const missingHtml = missingVer.render().markup
    expect(missingHtml).toContain('等待配置就绪')
    expect(missingHtml).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
  })

  it('forces readonly on published workspace pages and still enforces operator+ RBAC on personal drafts and root project', async () => {
    const screen = pushButtonScreen({
      label: '启动',
      action: 'write',
      directConfirm: true,
      writeValue: true,
      confirmText: '确认启动？',
    })

    // 1. 发布页即使 admin 也必须只读禁写
    stubWindow(`?workspace=${WORKSPACE_ID}&version=${VERSION_ID}`)
    await signIn('admin')
    const published = mountDirectConfirmHost({
      screen,
      readonly: false,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
    })
    const pubHtml = published.render().markup
    expect(pubHtml).toContain('当前为只读会话')
    expect(pubHtml).not.toContain('>执行</button>')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()

    // 2. 个人草稿仍执行 RBAC：viewer 被拦截，engineer 确认后才可下发
    stubWindow(`?workspace=${WORKSPACE_ID}`)
    await signIn('viewer')
    const draftViewer = mountDirectConfirmHost({
      screen,
      readonly: false,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
    })
    const viewerHtml = draftViewer.render().markup
    expect(viewerHtml).toContain('无权下发控制指令')
    expect(viewerHtml).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)

    await signIn('engineer')
    const draftEngineer = mountDirectConfirmHost({
      screen,
      readonly: false,
      values: { 'VFD.Interlock': tag('VFD.Interlock', false) },
    })
    const engView = draftEngineer.render()
    expect(engView.markup).toContain('>执行</button>')
    expect(apiClient.writeCommand).not.toHaveBeenCalled()
    engView.click('执行')
    await flush()
    expect(apiClient.writeCommand).toHaveBeenCalledTimes(1)
  })
})
