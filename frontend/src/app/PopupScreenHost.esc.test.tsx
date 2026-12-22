import type { ComponentProps, ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectResponse, ScreenJson, WidgetManifest } from '../contracts'
import { apiClient } from '../services/apiClient'
import { wsClient } from '../services/wsClient'
import { HmiCanvas } from '../canvas/HmiCanvas'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { FaceplateHost } from './FaceplateHost'
import { PopupScreenHost } from './PopupScreenHost'
import SwitchControl from '../faceplates/switch-control'
import breakerManifest from '../widgets/breaker-qf/manifest.json'

vi.mock('react', async (importOriginal) => ({
  ...(await import('../test/renderHooks')).mockReactHooks(await importOriginal()),
  useId: () => ':test-id:',
}))
vi.mock('../canvas/HmiCanvas', () => ({ HmiCanvas: () => null }))

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

interface FakeElement {
  classList: { contains: (cls: string) => boolean }
  contains: (other: unknown) => boolean
  focus: () => void
}

function makeFakeElement(classes: string[] = [], children: FakeElement[] = []): FakeElement {
  return {
    classList: { contains: (cls: string) => classes.includes(cls) },
    contains: (other: unknown) => children.includes(other as FakeElement),
    focus: () => {},
  }
}

function makeEscapeEvent(target: unknown = null) {
  let defaultPrevented = false
  let stopped = false
  const event = {
    type: 'keydown',
    key: 'Escape',
    keyCode: 27,
    isComposing: false,
    target,
    get defaultPrevented() { return defaultPrevented },
    preventDefault() { defaultPrevented = true },
    stopPropagation() { stopped = true },
    get stopped() { return stopped },
  }
  return event
}

function createFakeWindow() {
  const captureListeners: Array<(event: ReturnType<typeof makeEscapeEvent>) => void> = []
  const bubbleListeners: Array<(event: ReturnType<typeof makeEscapeEvent>) => void> = []
  return {
    location: { search: '' },
    addEventListener(type: string, fn: (event: ReturnType<typeof makeEscapeEvent>) => void, opts?: boolean | { capture?: boolean }) {
      if (type !== 'keydown') return
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
      ;(capture ? captureListeners : bubbleListeners).push(fn)
    },
    removeEventListener(type: string, fn: (event: ReturnType<typeof makeEscapeEvent>) => void, opts?: boolean | { capture?: boolean }) {
      if (type !== 'keydown') return
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
      const list = capture ? captureListeners : bubbleListeners
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchEscape(target: unknown = null) {
      const event = makeEscapeEvent(target)
      for (const fn of [...captureListeners]) {
        fn(event)
        if (event.stopped) return event
      }
      for (const fn of [...bubbleListeners]) {
        fn(event)
        if (event.stopped) return event
      }
      return event
    },
  }
}

const popupScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'popup-vfd',
  title: '变频器控制',
  revision: 2,
  canvas: { width: 600, height: 400, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [{
    id: 'btn-1',
    widgetId: 'push-button',
    x: 10,
    y: 10,
    width: 100,
    height: 36,
    props: { label: '启动', action: 'write', directConfirm: true },
    tagBindings: { cmd: 'VFD.Start' },
  }],
  edges: [],
}

const project: ProjectResponse = {
  mode: 'dev',
  themes: ['engineering-light', 'control-dark'],
  projectDirName: 'demo',
  project: {
    schemaVersion: '1.0',
    id: 'demo',
    name: '测试工程',
    defaultScreen: 'main',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    screens: [
      { id: 'main', title: '主画面', file: 'screens/main.json', kind: 'screen' },
      { id: 'popup-vfd', title: '变频器控制', file: 'screens/popup-vfd.json', kind: 'popup' },
    ],
  },
}

describe('PopupScreenHost / FaceplateHost / SwitchControl layered Escape handling', () => {
  let fakeWindow: ReturnType<typeof createFakeWindow>
  let queriedModals: FakeElement[]
  let queriedBackdrops: FakeElement[]

  beforeEach(() => {
    fakeWindow = createFakeWindow()
    queriedModals = []
    queriedBackdrops = []
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('document', {
      querySelectorAll(selector: string) {
        if (selector.includes('hmi-modal-backdrop')) return queriedBackdrops
        return queriedModals
      },
    })
    vi.spyOn(apiClient, 'getScreen').mockResolvedValue({ screen: popupScreen, etag: 'etag-1' })
    vi.spyOn(wsClient, 'onFrame').mockReturnValue(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function mountPopup(onClose: () => void) {
    const renderer = createHookRenderer()
    const props: ComponentProps<typeof PopupScreenHost> = {
      popupScreenId: 'popup-vfd',
      project,
      tagsMap: new Map(),
      tagTypes: new Map(),
      sessionVersion: 1,
      embed: false,
      readonly: false,
      expectedTagsEtag: 'tags-1',
      requireVersionContext: false,
      onClose,
      onNotify: () => {},
    }
    const render = () => renderer.render(() => PopupScreenHost(props) as ReactElement)
    return { renderer, render, props }
  }

  it('discards stale popup conditions on disconnect and reads again after subscribing', async () => {
    const status = vi.spyOn(wsClient, 'onConnectionStatus')
    const popup = mountPopup(vi.fn())
    const canvas = () => findElement<ComponentProps<typeof HmiCanvas>>(popup.render(), el => el.type === HmiCanvas)
    try {
      popup.render()
      await flush()
      expect(canvas()?.props.screen.revision).toBe(2)
      const disconnect = status.mock.calls[0][0]
      const frame = vi.mocked(wsClient.onFrame).mock.calls[0][0]
      const snapshot = () => frame({type:'tag_snapshot', tsMs: 100, payload: { values:{} }})
      disconnect('reconnecting')
      expect(canvas()).toBeUndefined()
      const updated = { ...popupScreen, revision: 3, nodes: popupScreen.nodes.map(n =>
        ({...n, tagBindings: { ...n.tagBindings, entryBlock1: 'Trip' }})) }
      vi.mocked(apiClient.getScreen).mockResolvedValueOnce({screen:updated,etag:'etag-3'})
      snapshot()
      expect(canvas()).toBeUndefined()
      await flush()
      expect(canvas()?.props.screen.nodes[0].tagBindings.entryBlock1).toBe('Trip')
      snapshot()
      expect(apiClient.getScreen).toHaveBeenCalledTimes(2)
      disconnect('disconnected')
      vi.mocked(apiClient.getScreen).mockRejectedValueOnce(new Error('offline'))
      snapshot()
      await flush()
      expect(canvas()).toBeUndefined()
    } finally {
      popup.renderer.unmount()
    }
  })

  it('closes PopupScreenHost on Escape when no higher modal is open', async () => {
    const onClose = vi.fn()
    const popup = mountPopup(onClose)
    popup.render()
    await flush()
    popup.render()

    const event = fakeWindow.dispatchEscape()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    expect(event.stopped).toBe(true)
    popup.renderer.unmount()
  })

  it('closes FaceplateHost first and PopupScreenHost only on the second Escape', async () => {
    const onClosePopup = vi.fn()
    const onCloseFaceplate = vi.fn()
    const popup = mountPopup(onClosePopup)
    popup.render()
    await flush()
    popup.render()

    const fpRenderer = createHookRenderer()
    const fpBackdrop = makeFakeElement(['hmi-modal-backdrop'])
    const fpDialog = makeFakeElement(['hmi-command-panel'])
    const fpBackdropWithChild = makeFakeElement(['hmi-modal-backdrop'], [fpDialog])
    queriedModals = [fpDialog]
    queriedBackdrops = [fpBackdropWithChild]

    const fpProps: ComponentProps<typeof FaceplateHost> = {
      open: { faceplateId: 'command-panel', nodeId: 'btn-1' },
      screen: popupScreen,
      readonly: false,
      onClose: onCloseFaceplate,
    }
    fpRenderer.render(() => FaceplateHost(fpProps), (tree) => {
      // 模拟 DOM 中已挂载弹窗与 Faceplate 的 backdrop/dialog。
      const refHolder = (tree as unknown as { ref?: { current: unknown } } | null)?.ref
      if (refHolder) refHolder.current = fpBackdropWithChild
    })

    // 第一次 Esc：仅关闭上层 Faceplate，不关底层 Popup。
    fakeWindow.dispatchEscape()
    expect(onCloseFaceplate).toHaveBeenCalledTimes(1)
    expect(onClosePopup).not.toHaveBeenCalled()

    // Faceplate 关闭并卸载后，第二次 Esc 才关闭 Popup。
    fpRenderer.unmount()
    queriedModals = []
    queriedBackdrops = []
    fakeWindow.dispatchEscape()
    expect(onClosePopup).toHaveBeenCalledTimes(1)

    void fpBackdrop
    popup.renderer.unmount()
  })

  it('does not close PopupScreenHost when a top-level modal (TrendDialog / ConfirmDialog / LoginModal) is open', async () => {
    const onClosePopup = vi.fn()
    const popup = mountPopup(onClosePopup)
    popup.render()
    await flush()
    popup.render()

    const trendDialog = makeFakeElement(['hmi-dialog', 'hmi-trend'])
    queriedModals = [trendDialog]
    fakeWindow.dispatchEscape()
    expect(onClosePopup).not.toHaveBeenCalled()

    queriedModals = []
    fakeWindow.dispatchEscape()
    expect(onClosePopup).toHaveBeenCalledTimes(1)
    popup.renderer.unmount()
  })

  it('yields Escape in SwitchControl when a higher modal (e.g. LoginModal) is open above it, and otherwise closes SwitchControl before PopupScreenHost', async () => {
    const onClosePopup = vi.fn()
    const onCloseSwitch = vi.fn()
    const popup = mountPopup(onClosePopup)
    popup.render()
    await flush()
    popup.render()

    const swRenderer = createHookRenderer()
    const swDialog = makeFakeElement(['hmi-faceplate'])
    const loginDialog = makeFakeElement(['hmi-dialog', 'hmi-login-dialog'])
    const popupDialog = makeFakeElement(['hmi-dialog', 'hmi-popup-dialog'])

    swRenderer.render(() => SwitchControl({
      screenId: 'popup-vfd',
      node: {
        id: 'qf-1',
        widgetId: 'breaker-qf',
        x: 0,
        y: 0,
        width: 48,
        height: 72,
        props: { label: '1AH.QF' },
        tagBindings: { status: 'QF.St', cmdClose: 'QF.Close', cmdOpen: 'QF.Open', interlock: 'QF.Lock' },
      },
      manifest: breakerManifest as unknown as WidgetManifest,
      values: {},
      readonly: false,
      onClose: onCloseSwitch,
      writeCommand: vi.fn(),
    }), (tree) => {
      const dialogEl = (tree as unknown as { props?: { children?: { ref?: { current: unknown } } } })?.props?.children
      if (dialogEl?.ref) dialogEl.ref.current = swDialog
    })

    // 若 SwitchControl 之上还有登录框等更高顶层模态框，让更上层先关，SwitchControl 与 Popup 都不关。
    queriedModals = [popupDialog, swDialog, loginDialog]
    fakeWindow.dispatchEscape()
    expect(onCloseSwitch).not.toHaveBeenCalled()
    expect(onClosePopup).not.toHaveBeenCalled()

    // 登录框关闭后仅剩 popupDialog 与 swDialog：第一次 Esc 关闭 SwitchControl 并阻止传播到 PopupScreenHost。
    queriedModals = [popupDialog, swDialog]
    fakeWindow.dispatchEscape()
    expect(onCloseSwitch).toHaveBeenCalledTimes(1)
    expect(onClosePopup).not.toHaveBeenCalled()

    swRenderer.unmount()
    queriedModals = []
    fakeWindow.dispatchEscape()
    expect(onClosePopup).toHaveBeenCalledTimes(1)
    popup.renderer.unmount()
  })

  it('does not close PopupScreenHost when Escape originates from an open native select option', async () => {
    class FakeElementClass {
      closest(selector: string) {
        if (selector === 'select') return { multiple: false, size: 1, matches: () => true }
        if (selector === 'option') return this
        return null
      }
    }
    vi.stubGlobal('Element', FakeElementClass)

    const onClosePopup = vi.fn()
    const popup = mountPopup(onClosePopup)
    popup.render()
    await flush()
    popup.render()

    fakeWindow.dispatchEscape(new FakeElementClass())
    expect(onClosePopup).not.toHaveBeenCalled()
    popup.renderer.unmount()
  })
})
