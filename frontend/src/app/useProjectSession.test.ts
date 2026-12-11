import { createElement, useEffect } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectResponse, ScreenVersion } from '../contracts'
import { apiClient } from '../services/apiClient'
import { useProjectSession } from './useProjectSession'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
}))

class TestSocket {
  static readonly OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  send = vi.fn()

  constructor() { TestSocket.instances.push(this) }

  open() {
    this.readyState = TestSocket.OPEN
    this.onopen?.()
  }

  close() {
    this.readyState = 3
    this.onclose?.()
  }
}

const project: ProjectResponse = {
  project: {
    id: 'demo', schemaVersion: '1.0', name: 'Demo', defaultScreen: 'main',
    defaultTheme: 'engineering-light', dataSourceMode: 'simulator',
    screens: [{ id: 'main', title: 'Main', file: 'screens/main.json' }],
  },
  mode: 'dev', themes: [], projectDirName: 'demo',
}

const initial: ScreenVersion = {
  etag: '"abc123"',
  screen: {
    id: 'main', schemaVersion: '1.0', revision: 1, title: 'Main',
    canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [], edges: [],
  },
}

afterEach(() => {
  TestSocket.instances.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('refreshes project, tags and the active screen once on reconnect after initialization', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  const getProject = vi.spyOn(apiClient, 'getProject').mockResolvedValue(project)
  // 会话必须走带 `ETag` 的版本入口，否则点表提案无法携带 `If-Match`。
  const getTags = vi.spyOn(apiClient, 'getTagsVersion')
    .mockResolvedValue({ tags: { devices: [], tags: [], values: {} }, etag: '"tags-1"' })
  const changed = { etag: '"def456"', screen: { ...initial.screen, revision: 2, title: 'Rebound' } }
  const getScreen = vi.spyOn(apiClient, 'getScreen').mockResolvedValueOnce(initial).mockResolvedValueOnce(changed)
  const onAdoptScreen = vi.fn()
  const effects: Array<() => void | (() => void)> = []
  vi.mocked(useEffect).mockImplementation((effect) => { effects.push(effect) })
  function Session() {
    useProjectSession({ requestedScreenId: null, readEdits: () => ({ dirty: false, editSeq: 0 }), onAdoptScreen })
    return null
  }
  renderToStaticMarkup(createElement(Session))
  const cleanups = effects.map((effect) => effect())
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(onAdoptScreen).toHaveBeenCalledExactlyOnceWith(initial.screen)

    const first = TestSocket.instances[0]
    first.open()
    expect(getProject).toHaveBeenCalledOnce()
    expect(getTags).toHaveBeenCalledOnce()
    expect(getScreen).toHaveBeenCalledExactlyOnceWith('main')

    first.close()
    await vi.advanceTimersByTimeAsync(500)
    expect(getScreen).toHaveBeenCalledOnce()
    const reconnected = TestSocket.instances[1]
    reconnected.open()
    reconnected.open()
    await vi.advanceTimersByTimeAsync(0)

    expect(getProject).toHaveBeenCalledTimes(2)
    expect(getTags).toHaveBeenCalledTimes(2)
    expect(getScreen.mock.calls).toEqual([['main'], ['main']])
    expect(onAdoptScreen.mock.calls).toEqual([[initial.screen], [changed.screen]])
  } finally {
    cleanups.forEach((cleanup) => cleanup?.())
  }
})
