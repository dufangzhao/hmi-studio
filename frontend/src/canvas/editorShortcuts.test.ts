import type { ComponentType, MutableRefObject, ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../app/App'
import { TopBar } from '../app/TopBar'
import type { HmiCanvasHandle, HmiCanvasProps } from '../canvas/HmiCanvas'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { ProjectResponse, ScreenJson, TagDefinition } from '../contracts'
import { BatchCloneModal } from '../editor/BatchCloneModal'
import { ShortcutHelpModal } from '../editor/ShortcutHelpModal'
import { authStore } from '../services/authStore'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { editorShortcut } from './editorShortcuts'

const notify = vi.hoisted(() => vi.fn())
vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('./HmiCanvas', () => ({ HmiCanvas: () => null }))
vi.mock('../core/themes', () => ({ applyTheme: vi.fn() }))
vi.mock('../app/toast', () => ({ ToastProvider: () => null, useToast: () => notify }))

function keyEvent(
  overrides: Partial<KeyboardEvent> & { target?: unknown } = {},
): KeyboardEvent {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 0,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent
}

function fakeTarget(selectorMatches: string[] = [], isContentEditable = false) {
  return {
    isContentEditable,
    closest: (selector: string) =>
      selectorMatches.some((match) => selector.includes(match)) ? {} : null,
  }
}

describe('editorShortcut unit & guard matrix', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: true }) })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('maps new shortcuts (?, Shift+D, Shift+1) and preserves Ctrl+D/S/Z/Y/G', () => {
    expect(editorShortcut(keyEvent({ key: '?', shiftKey: true, code: 'Slash' }))).toBe('shortcutHelp')
    expect(editorShortcut(keyEvent({ key: '?', shiftKey: false }))).toBe('shortcutHelp')
    expect(editorShortcut(keyEvent({ key: 'D', shiftKey: true, code: 'KeyD' }))).toBe('batchClone')
    expect(editorShortcut(keyEvent({ key: '!', shiftKey: true, code: 'Digit1' }))).toBe('zoomToFit')
    expect(editorShortcut(keyEvent({ key: '1', shiftKey: true, code: 'Digit1' }))).toBe('zoomToFit')

    // Preserved existing shortcuts
    expect(editorShortcut(keyEvent({ key: 'd', ctrlKey: true }))).toBe('duplicate')
    expect(editorShortcut(keyEvent({ key: 's', ctrlKey: true }))).toBe('save')
    expect(editorShortcut(keyEvent({ key: 'z', ctrlKey: true }))).toBe('undo')
    expect(editorShortcut(keyEvent({ key: 'z', ctrlKey: true, shiftKey: true }))).toBe('redo')
    expect(editorShortcut(keyEvent({ key: 'y', ctrlKey: true }))).toBe('redo')
    expect(editorShortcut(keyEvent({ key: 'g', ctrlKey: true }))).toBe('group')
    expect(editorShortcut(keyEvent({ key: 'g', ctrlKey: true, shiftKey: true }))).toBe('ungroup')
    expect(editorShortcut(keyEvent({ key: 'Escape' }))).toBe('clear')
    expect(editorShortcut(keyEvent({ key: 'Delete' }))).toBe('delete')

    // Unbound / modifier-mismatched keys must not fire
    expect(editorShortcut(keyEvent({ key: '1', shiftKey: false, code: 'Digit1' }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: '/', shiftKey: false, code: 'Slash' }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: 'D', ctrlKey: true, shiftKey: true }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: '?', ctrlKey: true, shiftKey: true }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: 'D', altKey: true, shiftKey: true }))).toBeUndefined()
  })

  it('blocks new shortcuts inside inputs, IME composition, dialogs, menus, aside and text selections', () => {
    const candidates = [
      keyEvent({ key: '?', shiftKey: true }),
      keyEvent({ key: 'D', shiftKey: true }),
      keyEvent({ key: '!', shiftKey: true, code: 'Digit1' }),
    ]

    for (const base of candidates) {
      expect(editorShortcut({ ...base, target: fakeTarget(['input']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['textarea']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['select']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget([], true) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['[role="textbox"]']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['[role="dialog"]']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['[role="menu"]']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, target: fakeTarget(['aside']) as never })).toBeUndefined()
      expect(editorShortcut({ ...base, isComposing: true })).toBeUndefined()
      expect(editorShortcut({ ...base, keyCode: 229 })).toBeUndefined()
      expect(editorShortcut({ ...base, defaultPrevented: true })).toBeUndefined()
    }

    // Active text selection blocks shortcuts
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: false }) })
    expect(editorShortcut(keyEvent({ key: '?', shiftKey: true }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: 'D', shiftKey: true }))).toBeUndefined()
    expect(editorShortcut(keyEvent({ key: '!', shiftKey: true, code: 'Digit1' }))).toBeUndefined()
  })
})

const sampleScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: '主画面',
  revision: 2,
  canvas: { width: 1920, height: 1080, gridSize: 12, backgroundToken: '--hmi-bg-canvas' },
  nodes: [
    {
      id: 'card-1',
      widgetId: 'telemetry-card',
      x: 40,
      y: 40,
      width: 220,
      height: 260,
      props: { title: '1# 风机', rows: [{ key: 'row1', label: '电流' }] },
      tagBindings: { row1: 'WT01.Ia' },
    },
  ],
  edges: [],
}

const sampleTags: TagDefinition[] = [
  { id: 'WT01.Ia', name: '1# Ia', deviceId: 'sim', access: 'ro', dataType: 'float32' },
  { id: 'WT02.Ia', name: '2# Ia', deviceId: 'sim', access: 'ro', dataType: 'float32' },
]

const sampleProject: ProjectResponse = {
  mode: 'dev',
  themes: [],
  projectDirName: 'demo',
  project: {
    id: 'demo',
    schemaVersion: '1.0',
    name: 'Demo',
    defaultScreen: 'main',
    defaultTheme: 'engineering-light',
    dataSourceMode: 'simulator',
    screens: [{ id: 'main', title: '主画面', file: 'screens/main.json' }],
  },
}

class MockSocket {
  static readonly OPEN = 1
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onmessage?: () => void
  send = vi.fn()
  open() { this.readyState = MockSocket.OPEN; this.onopen?.() }
  close() { this.readyState = 3; this.onclose?.() }
}

const getProps = <P,>(tree: ReactNode, component: ComponentType<P>) =>
  findElement<P>(tree, (element) => element.type === component)?.props

describe('App keyboard shortcut integration (?, Shift+D, Shift+1)', () => {
  let renderer: ReturnType<typeof createHookRenderer>

  afterEach(() => {
    renderer?.unmount()
    authStore.reset()
    realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 0, payload: { alarms: [] } })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    notify.mockClear()
  })

  it('ignores shortcuts in run mode, fires ?, Shift+1, Shift+D in edit mode, and closes shortcut help on Esc', async () => {
    renderer = createHookRenderer()
    const browser = Object.assign(new EventTarget(), {
      location: { pathname: '/', search: '' },
      getSelection: () => ({ isCollapsed: true }),
    })
    vi.stubGlobal('window', browser)
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', pathname: '/', search: '' })
    vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
    vi.stubGlobal('WebSocket', MockSocket)

    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/auth/me') return Response.json({ authenticated: true, user: { id: 1, username: 'eng', role: 'engineer' } })
      if (url === '/api/project') return Response.json(sampleProject)
      if (url === '/api/tags') return Response.json({ devices: [], tags: sampleTags, values: {} }, { headers: { ETag: '"t1"' } })
      if (url === '/api/screens/main') return Response.json(sampleScreen, { headers: { ETag: '"s1"' } })
      if (url === '/api/diagnostics') return Response.json({ valid: true, diagnostics: [], errorCount: 0, warningCount: 0 })
      if (url === '/api/simulator/drift') return Response.json({ enabled: false })
      throw new Error(`Unexpected fetch ${url}`)
    }))

    const zoomToFit = vi.fn()
    const runCommand = vi.fn()
    let onEditorStateChange: HmiCanvasProps['onEditorStateChange']
    let baseline = sampleScreen

    const render = () => renderer.render(() => {
      const child = App().props.children
      return child.type(child.props) as ReactNode
    }, (tree) => {
      const el = findElement<HmiCanvasProps>(tree, (node) => node.type === HmiCanvas) as
        (ReactElement<HmiCanvasProps> & { ref: MutableRefObject<Partial<HmiCanvasHandle>> }) | undefined
      if (el) {
        onEditorStateChange = el.props.onEditorStateChange
        baseline = el.props.screen
        el.ref.current = {
          exportScreen: () => sampleScreen,
          zoomToFit,
          runCommand,
          flushLabelEditor: () => true,
        }
      }
    })
    const settle = async () => {
      await new Promise<void>((r) => setImmediate(r))
      return render()
    }

    const dispatchKey = (init: Record<string, unknown>) => {
      const ev = Object.assign(new Event('keydown', { cancelable: true }), init)
      browser.dispatchEvent(ev)
      return ev
    }

    render()
    await settle()
    const runTree = await settle()

    // Run mode: none of ?, Shift+1, Shift+D should trigger
    dispatchKey({ key: '?', shiftKey: true, code: 'Slash' })
    dispatchKey({ key: '!', shiftKey: true, code: 'Digit1' })
    dispatchKey({ key: 'D', shiftKey: true, code: 'KeyD' })
    expect(getProps(render(), ShortcutHelpModal)).toBeUndefined()
    expect(getProps(render(), BatchCloneModal)).toBeUndefined()
    expect(zoomToFit).not.toHaveBeenCalled()

    // Enter edit mode
    getProps(runTree, TopBar)!.onToggleEdit()
    render()

    // Shift+1 -> zoomToFit
    dispatchKey({ key: '!', shiftKey: true, code: 'Digit1' })
    expect(zoomToFit).toHaveBeenCalledTimes(1)

    // Shift+D without selection -> does not open BatchCloneModal
    dispatchKey({ key: 'D', shiftKey: true, code: 'KeyD' })
    expect(getProps(render(), BatchCloneModal)).toBeUndefined()

    // Select node -> Shift+D opens BatchCloneModal; Ctrl+D still runs duplicate when modal closed
    onEditorStateChange?.(
      {
        selectedNodeId: 'card-1',
        selectedNodeIds: ['card-1'],
        selectedNodeCount: 1,
        selectionCount: 1,
        selectedEdgeId: null,
        dirty: false,
        canUndo: false,
        canRedo: false,
      },
      sampleScreen,
      baseline,
    )
    render()

    dispatchKey({ key: 'd', ctrlKey: true })
    expect(runCommand).toHaveBeenCalledWith('duplicate')

    dispatchKey({ key: 'D', shiftKey: true, code: 'KeyD' })
    const withClone = render()
    expect(getProps(withClone, BatchCloneModal)?.open).toBe(true)

    // While BatchCloneModal is open, ? and Shift+1 must NOT fire
    dispatchKey({ key: '?', shiftKey: true, code: 'Slash' })
    dispatchKey({ key: '!', shiftKey: true, code: 'Digit1' })
    expect(getProps(render(), ShortcutHelpModal)).toBeUndefined()
    expect(zoomToFit).toHaveBeenCalledTimes(1)

    // Close BatchCloneModal -> ? opens ShortcutHelpModal
    getProps(withClone, BatchCloneModal)!.onClose()
    render()
    dispatchKey({ key: '?', shiftKey: true, code: 'Slash' })
    const helpTree = render()
    expect(getProps(helpTree, ShortcutHelpModal)?.open).toBe(true)

    // ShortcutHelpModal closes on Esc cleanly without forwarding clear to canvas
    const modalRenderer = createHookRenderer()
    const onClose = vi.fn()
    modalRenderer.render(() => ShortcutHelpModal({ open: true, onClose }))
    const esc = dispatchKey({ key: 'Escape' })
    expect(esc.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)
    modalRenderer.unmount()
  })
})
