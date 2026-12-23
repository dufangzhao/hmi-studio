import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectResponse, SavedTagCatalog, ScreenVersion, TagsJson, TagsResponse, TagsVersion } from '../contracts'
import { isTagsMapUnitsVerified } from '../core/tagCatalogFreshness'
import { apiClient } from '../services/apiClient'
import { createHookRenderer } from '../test/renderHooks'
import { useProjectSession } from './useProjectSession'
import type { ProjectSession } from './useProjectSession'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

class TestSocket {
  static readonly OPEN = 1
  static instances: TestSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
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

  emit(type: string, payload: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type, tsMs: Date.now(), payload }) })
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

let renderer: ReturnType<typeof createHookRenderer> | undefined

afterEach(() => {
  renderer?.unmount()
  renderer = undefined
  TestSocket.instances.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function flush() {
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeTags(unit: string, name: string): TagsResponse {
  return {
    devices: [],
    tags: [{ id: 'sync.u', name, deviceId: 'sim', access: 'ro', dataType: 'float32', unit }],
    values: {},
  }
}

function makeCatalog(unit: string, name: string): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: [],
    tags: [{ id: 'sync.u', name, deviceId: 'sim', access: 'ro', dataType: 'float32', unit }],
  }
}

function mountSession(onAdoptScreen = vi.fn()) {
  const hookRenderer = createHookRenderer()
  renderer = hookRenderer
  let session!: ProjectSession
  const render = () => hookRenderer.render(() => {
    session = useProjectSession({
      requestedScreenId: null,
      readEdits: () => ({ dirty: false, editSeq: 0 }),
      onAdoptScreen,
    })
    return session
  })
  return { render, getSession: () => session, onAdoptScreen }
}

function mockBoot(read: (url: string) => Response) {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method ?? 'GET').toBe('GET')
    return read(url)
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function bootResponse(url: string) {
  if (url === '/api/project') return Response.json(project)
  if (url === '/api/tags') return Response.json(makeTags('V', 'voltage'), { headers: { ETag: '"tags-1"' } })
  if (url === '/api/screens/main') return Response.json(initial.screen, { headers: { ETag: initial.etag } })
  throw new Error(`Unexpected URL ${url}`)
}

it.each(['/api/project', '/api/tags', '/api/screens/main'])('recovers an interrupted boot read of %s without adopting partial data', async (failedUrl) => {
  let offline = true
  mockBoot(url => {
    if (url === failedUrl && offline) throw new TypeError('Failed to fetch')
    return bootResponse(url)
  })
  const { render, onAdoptScreen } = mountSession()
  render()
  await flush()
  expect(render()).toMatchObject({ loading: true, bootRetry: 1, controlRulesVerified: false, screen: null })
  expect(TestSocket.instances).toHaveLength(0)
  offline = false
  await vi.advanceTimersByTimeAsync(1000)
  expect(render()).toMatchObject({ loading: false, error: null, screen: initial.screen })
  expect(onAdoptScreen).toHaveBeenCalledExactlyOnceWith(initial.screen)
  expect(TestSocket.instances).toHaveLength(1)
})

it('bounds automatic attempts and leaves a working manual retry', async () => {
  let offline = true
  const fetch = mockBoot(url => {
    if (offline) throw new TypeError('Failed to fetch')
    return bootResponse(url)
  })
  const { render } = mountSession()
  render()
  await vi.advanceTimersByTimeAsync(30_000)
  const failed = render()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(failed.loading).toBe(false)
  expect(failed.error).toContain('无法连接 HMI 服务')
  offline = false
  failed.retry()
  render()
  await flush()
  expect(render()).toMatchObject({ loading: false, error: null, screen: initial.screen, bootRetry: 0 })
})

it.each([401, 403, 404, 500])('does not retry an HTTP %i response', async status => {
  const fetch = mockBoot(() => Response.json({}, { status }))
  const { render } = mountSession()
  render()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(render()).toMatchObject({ loading: false, errorStatus: status, bootRetry: 0 })
  expect(fetch).toHaveBeenCalledOnce()
})

it('does not restart after a pending retry loses access', async () => {
  const fetch = mockBoot(() => { throw new TypeError('Failed to fetch') })
  const { render } = mountSession()
  render()
  await flush()
  render().clearForAccessLoss('forbidden')
  await vi.advanceTimersByTimeAsync(30_000)
  expect(fetch).toHaveBeenCalledOnce()
  expect(render().errorStatus).toBe(403)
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
  const { render, getSession, onAdoptScreen } = mountSession()
  render()
  await flush()
  render()
  expect(onAdoptScreen).toHaveBeenCalledExactlyOnceWith(initial.screen)
  expect(getSession().tagsEtag).toBe('"tags-1"')

  const first = TestSocket.instances[0]
  first.open()
  expect(getProject).toHaveBeenCalledOnce()
  expect(getTags).toHaveBeenCalledOnce()
  expect(getScreen).toHaveBeenCalledExactlyOnceWith('main')
  expect(getSession().controlRulesVerified).toBe(false)
  first.emit('tag_snapshot', { values: {} })
  first.emit('tag_snapshot', { values: {} })
  await flush()
  render()
  expect(getSession().controlRulesVerified).toBe(true)
  expect(getProject).toHaveBeenCalledTimes(2)

  first.close()
  await vi.advanceTimersByTimeAsync(500)
  expect(getScreen).toHaveBeenCalledOnce()
  const reconnected = TestSocket.instances[1]
  reconnected.open()
  reconnected.open()
  render()
  expect(getSession().controlRulesVerified).toBe(false)
  reconnected.emit('tag_snapshot', { values: {} })
  await flush()
  render()

  expect(getSession().controlRulesVerified).toBe(true)
  expect(getProject).toHaveBeenCalledTimes(3)
  expect(getTags).toHaveBeenCalledTimes(3)
  expect(getScreen.mock.calls).toEqual([['main'], ['main']])
  expect(onAdoptScreen.mock.calls).toEqual([[initial.screen], [changed.screen]])
})

it('waits for a post-subscription read of cross-screen inhibits and ignores older responses', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  const pending = deferred<ProjectResponse>()
  const updated = { ...project, screenInterlocks: { close: ['elsewhere.trip'] } }
  vi.spyOn(apiClient, 'getProject').mockResolvedValueOnce(project).mockReturnValueOnce(pending.promise)
    .mockResolvedValue(updated)
  vi.spyOn(apiClient, 'getTagsVersion').mockResolvedValue({ tags: makeTags('V', 'A'), etag: '"1"' })
  vi.spyOn(apiClient, 'getScreen').mockResolvedValue(initial)
  const { render, getSession } = mountSession()
  render()
  await flush()
  const ws = TestSocket.instances[0]
  ws.open()
  ws.emit('tag_snapshot', { values: {} })
  await flush()
  render()
  expect(getSession().controlRulesVerified).toBe(false)
  ws.emit('project_reloaded', { scope: 'screen', screenId: 'elsewhere', etag: '"2"' })
  await flush()
  pending.resolve(project)
  await flush()
  render()
  expect(getSession().controlRulesVerified).toBe(true)
  expect(getSession().project?.screenInterlocks).toEqual(updated.screenInterlocks)
})

async function startDelayedSaveReconnect() {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  const tagsA = makeTags('V', 'A')
  const cRead = deferred<TagsVersion>()
  vi.spyOn(apiClient, 'getProject').mockResolvedValue(project)
  vi.spyOn(apiClient, 'getScreen').mockResolvedValue(initial)
  const getTags = vi.spyOn(apiClient, 'getTagsVersion')
    .mockResolvedValueOnce({ tags: tagsA, etag: '"tags-A"' })
    .mockReturnValueOnce(cRead.promise)
  const saveDeferred = deferred<SavedTagCatalog>()
  const saveSpy = vi.spyOn(apiClient, 'saveTagCatalog').mockReturnValue(saveDeferred.promise)
  const { render, getSession } = mountSession()
  render()
  await flush()
  render()
  expect(getSession().tagsEtag).toBe('"tags-A"')
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(true)

  const socket = TestSocket.instances[0]
  socket.open()
  const savePromise = getSession().saveTagCatalog(makeCatalog('V', 'B'), '"tags-A"', new AbortController().signal)
  expect(saveSpy).toHaveBeenCalledOnce()

  socket.close()
  render()
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(false)
  expect(getSession().tagsEtag).toBe('"tags-A"')

  await vi.advanceTimersByTimeAsync(500)
  TestSocket.instances[1].open()
  TestSocket.instances[1].emit('tag_snapshot', { values: {} })
  await flush()
  render()
  expect(getTags).toHaveBeenCalledTimes(2)
  // 重连后的新读取 C 尚未返回期间必须保持未知。
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(false)
  expect(getSession().tagsEtag).toBe('"tags-A"')

  // 旧保存 B 的 PUT 响应先于 C 返回，不得恢复单位可信度或覆盖点表。
  saveDeferred.resolve({ tags: makeCatalog('V', 'B'), etag: '"tags-B"' })
  const saved = await savePromise
  await flush()
  render()
  return { render, getSession, saved, cRead, getTags }
}

it('ignores a delayed old save response across reconnect and trusts only the new C read on success', async () => {
  const race = await startDelayedSaveReconnect()
  expect(race.saved.etag).toBe('"tags-B"')
  expect(isTagsMapUnitsVerified(race.getSession().tagsMap)).toBe(false)
  expect(race.getSession().tagsEtag).toBe('"tags-A"')
  expect(race.getSession().readTagsEtag()).toBe('"tags-A"')
  expect(race.getSession().tags?.tags[0]).toMatchObject({ name: 'A', unit: 'V' })

  race.cRead.resolve({ tags: makeTags('kV', 'C'), etag: '"tags-C"' })
  await flush()
  race.render()
  expect(race.getTags).toHaveBeenCalledTimes(2)
  expect(isTagsMapUnitsVerified(race.getSession().tagsMap)).toBe(true)
  expect(race.getSession().tagsEtag).toBe('"tags-C"')
  expect(race.getSession().tags?.tagsEtag).toBe('"tags-C"')
  expect(race.getSession().tags?.tags[0]).toMatchObject({ name: 'C', unit: 'kV' })
  expect(race.getSession().tagsMap.get('sync.u')).toMatchObject({ name: 'C', unit: 'kV' })
})

it('keeps units unknown when the new C read fails after a delayed old save response', async () => {
  const race = await startDelayedSaveReconnect()
  expect(race.saved.etag).toBe('"tags-B"')
  expect(isTagsMapUnitsVerified(race.getSession().tagsMap)).toBe(false)

  race.cRead.reject(new Error('offline'))
  await flush()
  race.render()
  expect(isTagsMapUnitsVerified(race.getSession().tagsMap)).toBe(false)
  expect(race.getSession().tagsEtag).toBe('"tags-A"')
  expect(race.getSession().tags?.tags[0]).toMatchObject({ name: 'A', unit: 'V' })
  expect(race.getSession().tagsMap.get('sync.u')).toMatchObject({ name: 'A', unit: 'V' })
})

it('keeps normal saves trusted and preserves same-version tags notification behavior', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  vi.spyOn(apiClient, 'getProject').mockResolvedValue(project)
  vi.spyOn(apiClient, 'getScreen').mockResolvedValue(initial)
  const getTags = vi.spyOn(apiClient, 'getTagsVersion')
    .mockResolvedValueOnce({ tags: makeTags('V', 'A'), etag: '"tags-A"' })
    .mockResolvedValueOnce({ tags: makeTags('V', 'B'), etag: '"tags-B"' })
  vi.spyOn(apiClient, 'saveTagCatalog').mockResolvedValue({ tags: makeCatalog('V', 'B'), etag: '"tags-B"' })
  const { render, getSession } = mountSession()
  render()
  await flush()
  render()
  const socket = TestSocket.instances[0]
  socket.open()

  const saved = await getSession().saveTagCatalog(makeCatalog('V', 'B'), '"tags-A"', new AbortController().signal)
  expect(saved.etag).toBe('"tags-B"')
  await flush()
  render()
  expect(getSession().tagsEtag).toBe('"tags-B"')
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(true)
  expect(getSession().tags?.tags[0]).toMatchObject({ name: 'B', unit: 'V' })

  socket.emit('project_reloaded', { scope: 'tags', etag: '"tags-B"' })
  await flush()
  render()
  expect(getTags).toHaveBeenCalledTimes(2)
  expect(getSession().tagsEtag).toBe('"tags-B"')
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(true)
  expect(getSession().tags?.tags[0]).toMatchObject({ name: 'B', unit: 'V' })
})

it('revokes a delayed save response when a newer tags notification arrives', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', TestSocket)
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost' })
  const cRead = deferred<TagsVersion>()
  vi.spyOn(apiClient, 'getProject').mockResolvedValue(project)
  vi.spyOn(apiClient, 'getScreen').mockResolvedValue(initial)
  vi.spyOn(apiClient, 'getTagsVersion')
    .mockResolvedValueOnce({ tags: makeTags('V', 'A'), etag: '"tags-A"' })
    .mockReturnValueOnce(cRead.promise)
  const saveDeferred = deferred<SavedTagCatalog>()
  vi.spyOn(apiClient, 'saveTagCatalog').mockReturnValue(saveDeferred.promise)
  const { render, getSession } = mountSession()
  render()
  await flush()
  render()
  const socket = TestSocket.instances[0]
  socket.open()

  const savePromise = getSession().saveTagCatalog(makeCatalog('V', 'B'), '"tags-A"', new AbortController().signal)
  socket.emit('project_reloaded', { scope: 'tags', etag: '"tags-C"' })
  await flush()
  render()
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(false)
  expect(getSession().tagsEtag).toBe('"tags-C"')

  saveDeferred.resolve({ tags: makeCatalog('V', 'B'), etag: '"tags-B"' })
  expect((await savePromise).etag).toBe('"tags-B"')
  await flush()
  render()
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(false)
  expect(getSession().tagsEtag).toBe('"tags-C"')
  expect(getSession().tags?.tags[0]).toMatchObject({ name: 'A', unit: 'V' })

  cRead.resolve({ tags: makeTags('kV', 'C'), etag: '"tags-C"' })
  await flush()
  render()
  expect(isTagsMapUnitsVerified(getSession().tagsMap)).toBe(true)
  expect(getSession().tagsEtag).toBe('"tags-C"')
  expect(getSession().tags?.tags[0]).toMatchObject({ name: 'C', unit: 'kV' })
})
