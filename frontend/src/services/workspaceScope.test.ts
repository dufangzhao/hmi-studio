import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectJson, ScreenJson, TagsJson } from '../contracts'
import {
  HmiApiError,
  ackAlarm,
  apiClient,
  chatWithAi,
  copyWorkspace,
  createWorkspace,
  duplicateScreen,
  exportWorkspace,
  getAssetUrl,
  getHistory,
  getMe,
  getProject,
  getScreen,
  importWorkspace,
  listAssets,
  listUsers,
  listWorkspaces,
  login,
  planModbusAddresses,
  previewDuplicateScreen,
  publishWorkspace,
  saveProject,
  saveScreen,
  saveTagCatalog,
  setSimulatorDrift,
  setSimulatorTag,
  testAdsConnection,
  uploadAsset,
  writeCommand,
} from './apiClient'
import { WsClient } from './wsClient'
import {
  appendWorkspaceQuery,
  buildWorkspacePageUrl,
  parseWorkspaceLocation,
} from './workspaceScope'

const WS_ID = '0123456789abcdef0123456789abcdef'
const VER_ID = 'fedcba9876543210fedcba9876543210'

const sampleScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: 'Main',
  revision: 1,
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [],
  edges: [],
}

const sampleProject: ProjectJson = {
  schemaVersion: '1.0',
  id: 'ws-proj',
  name: '个人仿真',
  defaultScreen: 'main',
  defaultTheme: 'engineering-light',
  dataSourceMode: 'simulator',
  screens: [{ id: 'main', title: 'Main', file: 'screens/main.json' }],
}

class SpySocket {
  static readonly OPEN = 1
  static urls: string[] = []
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onerror?: () => void
  onmessage?: () => void
  close = vi.fn()
  send = vi.fn()

  constructor(url: string) {
    SpySocket.urls.push(url)
  }
}

function setSearch(search: string) {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { pathname: '/', search } }))
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost', pathname: '/', search })
}

afterEach(() => {
  SpySocket.urls.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('workspaceScope URL parsing and propagation', () => {
  it('parses root, draft, published, and rejects malformed or duplicate parameters', () => {
    expect(parseWorkspaceLocation('')).toEqual({ kind: 'root' })
    expect(parseWorkspaceLocation('?screen=main&theme=control-dark')).toEqual({ kind: 'root' })
    expect(parseWorkspaceLocation(`?workspace=${WS_ID}`)).toEqual({
      kind: 'workspace', workspaceId: WS_ID, versionId: null,
    })
    expect(parseWorkspaceLocation(`?workspace=${WS_ID}&version=${VER_ID}`)).toEqual({
      kind: 'workspace', workspaceId: WS_ID, versionId: VER_ID,
    })

    // 缺失、非法格式、孤立 version 及重复参数均必须拒绝，不得静默回落为根工程。
    for (const bad of [
      '?workspace=',
      '?workspace=not-32-hex',
      `?workspace=${WS_ID.toUpperCase()}`,
      `?version=${VER_ID}`,
      `?workspace=${WS_ID}&version=bad`,
      `?workspace=${WS_ID}&workspace=${VER_ID}`,
      `?workspace=${WS_ID}&version=${VER_ID}&version=${WS_ID}`,
    ]) {
      expect(parseWorkspaceLocation(bad).kind, bad).toBe('invalid')
    }
  })

  it('appends workspace query idempotently and builds full-page navigation URLs cleanly', () => {
    expect(appendWorkspaceQuery('/api/project', { kind: 'root' })).toBe('/api/project')
    expect(appendWorkspaceQuery('/api/project', { kind: 'workspace', workspaceId: WS_ID, versionId: null }))
      .toBe(`/api/project?workspace=${WS_ID}`)
    expect(appendWorkspaceQuery('/api/screens/main?force=true', { kind: 'workspace', workspaceId: WS_ID, versionId: VER_ID }))
      .toBe(`/api/screens/main?force=true&workspace=${WS_ID}&version=${VER_ID}`)
    expect(appendWorkspaceQuery(`/api/assets/a.png?workspace=${WS_ID}`, { kind: 'workspace', workspaceId: WS_ID, versionId: VER_ID }))
      .toBe(`/api/assets/a.png?workspace=${WS_ID}&version=${VER_ID}`)
    expect(() => appendWorkspaceQuery('/api/project', { kind: 'invalid', reason: 'bad' })).toThrow('bad')

    expect(buildWorkspacePageUrl({ kind: 'workspace', workspaceId: WS_ID }, {
      pathname: '/', search: '?screen=old-screen&theme=control-dark',
    })).toBe(`/?theme=control-dark&workspace=${WS_ID}`)
    expect(buildWorkspacePageUrl({ kind: 'workspace', workspaceId: WS_ID, versionId: VER_ID }, {
      pathname: '/', search: `?workspace=${WS_ID}&screen=s1`,
    })).toBe(`/?workspace=${WS_ID}&version=${VER_ID}`)
    expect(buildWorkspacePageUrl({ kind: 'root' }, {
      pathname: '/', search: `?workspace=${WS_ID}&version=${VER_ID}&theme=control-dark`,
    })).toBe('/?theme=control-dark')
  })
})

describe('apiClient & wsClient workspace query routing and guards', () => {
  it('attaches ?workspace to project HTTP, assets and /ws while keeping auth/users/workspaces global', async () => {
    setSearch(`?workspace=${WS_ID}`)
    vi.stubGlobal('WebSocket', SpySocket)
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.startsWith('/api/screens/main')) {
        return new Response(JSON.stringify(sampleScreen), { status: 200, headers: { ETag: '"s1"' } })
      }
      if (url.startsWith('/api/assets/upload')) {
        return Response.json({ item: { path: 'eq/m.png', url: '/api/assets/eq/m.png', sizeBytes: 12, contentType: 'image/png', modifiedMs: 1 } })
      }
      if (url.startsWith('/api/assets')) {
        return Response.json({ items: [{ path: 'eq/m.png', url: '/api/assets/eq/m.png', sizeBytes: 12, contentType: 'image/png', modifiedMs: 1 }] })
      }
      if (url.startsWith('/api/workspaces')) {
        return Response.json({ projects: [] })
      }
      return Response.json({ ok: true })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await getProject()
    await getScreen('main')
    await getHistory({ tagId: 'WT01.Ia', fromMs: 1, toMs: 2 })
    const assets = await listAssets()
    const uploaded = await uploadAsset(new File(['png'], 'm.png', { type: 'image/png' }))
    await getMe()
    await login({ username: 'eng', password: 'p' })
    await listUsers()
    await listWorkspaces()

    expect(fetchSpy.mock.calls.map(([u]) => u)).toEqual([
      `/api/project?workspace=${WS_ID}`,
      `/api/screens/main?workspace=${WS_ID}`,
      `/api/history?tagId=WT01.Ia&from=1&to=2&workspace=${WS_ID}`,
      `/api/assets?workspace=${WS_ID}`,
      `/api/assets/upload?workspace=${WS_ID}`,
      '/api/auth/me',
      '/api/auth/login',
      '/api/users',
      '/api/workspaces',
    ])
    expect(getAssetUrl('assets/eq/m.png')).toBe(`/api/assets/eq/m.png?workspace=${WS_ID}`)
    expect(assets.items[0].url).toBe(`/api/assets/eq/m.png?workspace=${WS_ID}`)
    expect(uploaded.item.url).toBe(`/api/assets/eq/m.png?workspace=${WS_ID}`)

    const client = new WsClient()
    client.connect()
    expect(SpySocket.urls).toEqual([`ws://localhost/ws?workspace=${WS_ID}`])
    client.disconnect()
  })

  it('implements 12.1 workspace management endpoints and screen duplicate dryRun/includeLabels defaults', async () => {
    setSearch(`?workspace=${WS_ID}`)
    const summary = { id: WS_ID, name: 'Demo', versions: [] }
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/workspaces' && init?.method === 'POST') return Response.json(summary, { status: 201 })
      if (url === `/api/workspaces/${WS_ID}/publish`) return Response.json({ id: VER_ID, createdAt: 1700000000000 })
      if (url === `/api/workspaces/${WS_ID}/copy`) return Response.json({ ...summary, id: VER_ID })
      if (url.startsWith(`/api/workspaces/${WS_ID}/export`)) {
        return new Response(new Blob(['PK']), {
          status: 200,
          headers: { 'Content-Disposition': 'attachment; filename="backup-demo.zip"' },
        })
      }
      if (url === '/api/workspaces/import') return Response.json(summary, { status: 201 })
      if (url.startsWith('/api/screens/main/duplicate')) {
        return Response.json({ dryRun: true, remappedCount: 0, matchedTagCount: 0, missingTagIds: [], previewNodeCount: 1 })
      }
      return Response.json({ projects: [summary] })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await createWorkspace({ name: '空白工程', template: 'blank' })
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/workspaces')
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]?.body))).toEqual({ name: '空白工程', template: 'blank' })

    const published = await publishWorkspace(WS_ID)
    expect(published).toEqual({ id: VER_ID, createdAt: 1700000000000 })
    expect(fetchSpy.mock.calls[1][0]).toBe(`/api/workspaces/${WS_ID}/publish`)
    expect(fetchSpy.mock.calls[1][1]?.body).toBeUndefined()

    await copyWorkspace(WS_ID, { name: '副本' })
    expect(JSON.parse(String(fetchSpy.mock.calls[2][1]?.body))).toEqual({ name: '副本' })

    await copyWorkspace(WS_ID, { name: '恢复版', version: VER_ID })
    expect(JSON.parse(String(fetchSpy.mock.calls[3][1]?.body))).toEqual({ name: '恢复版', version: VER_ID })

    const exported = await exportWorkspace(WS_ID, { version: VER_ID })
    expect(fetchSpy.mock.calls[4][0]).toBe(`/api/workspaces/${WS_ID}/export?version=${VER_ID}`)
    expect(exported.filename).toBe('backup-demo.zip')

    await importWorkspace(new File(['PK'], 'ws.zip', { type: 'application/zip' }), { name: '导入工程' })
    expect(fetchSpy.mock.calls[5][0]).toBe('/api/workspaces/import')
    const importForm = fetchSpy.mock.calls[5][1]?.body as FormData
    expect(importForm.get('name')).toBe('导入工程')
    expect(importForm.get('file')).toBeInstanceOf(File)

    // 预览复制前缀为空时也必须显式发送 dryRun=true 与 includeLabels=true；正式复制带前缀默认 includeLabels=true。
    await previewDuplicateScreen('main', { newId: 'main2', newTitle: 'Main 2' })
    expect(JSON.parse(String(fetchSpy.mock.calls[6][1]?.body))).toMatchObject({
      newId: 'main2',
      prefixReplace: { from: '', to: '', includeLabels: true, dryRun: true },
    })

    await duplicateScreen('main', { newId: 'main3', newTitle: 'Main 3', prefixReplace: { from: 'WT01.', to: 'WT02.' } }, '"etag1"')
    expect(JSON.parse(String(fetchSpy.mock.calls[7][1]?.body))).toMatchObject({
      newId: 'main3',
      prefixReplace: { from: 'WT01.', to: 'WT02.', includeLabels: true, dryRun: false },
    })
  })

  it('enforces personal workspace AI/real-device guards while allowing disabled non-simulator placeholders', async () => {
    setSearch(`?workspace=${WS_ID}`)
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ schemaVersion: '1.0', devices: [], tags: [] }), {
        status: 200, headers: { ETag: '"t2"' },
      }))
    vi.stubGlobal('fetch', fetchSpy)

    await expect(chatWithAi({ messages: [], screenId: 'main' })).rejects.toThrow('个人工程不支持 AI')
    await expect(testAdsConnection({ amsNetId: '1.2.3.4.1.1', adsPort: 851 }, new AbortController().signal))
      .rejects.toThrow('个人工程仅支持仿真数据源')
    await expect(planModbusAddresses({ catalog: { schemaVersion: '1.0', devices: [], tags: [] }, deviceId: 'm1' }))
      .rejects.toThrow('个人工程仅支持仿真数据源')
    await expect(saveProject({ ...sampleProject, dataSourceMode: 'live' }, '"e1"'))
      .rejects.toThrow('个人工程仅支持仿真数据源')

    const enabledRealCatalog: TagsJson = {
      schemaVersion: '1.0',
      devices: [
        { id: 'sim-1', protocol: 'simulator', enabled: true },
        { id: 'plc-1', protocol: 'beckhoff-ads', enabled: true, ads: { amsNetId: '1.2.3.4.1.1', adsPort: 851 } },
      ],
      tags: [],
    }
    await expect(saveTagCatalog(enabledRealCatalog, '"t1"', new AbortController().signal))
      .rejects.toThrow('禁止启用真实设备')

    // 示例工程保留的 enabled=false 真实协议预留允许继续保存。
    const disabledPlaceholderCatalog: TagsJson = {
      schemaVersion: '1.0',
      devices: [
        { id: 'sim-1', protocol: 'simulator', enabled: true },
        { id: 'plc-1', protocol: 'beckhoff-ads', enabled: false, ads: { amsNetId: '1.2.3.4.1.1', adsPort: 851 } },
        { id: 'mb-1', protocol: 'modbus-tcp', enabled: false, modbus: { host: '127.0.0.1', port: 502, unitId: 1 } },
      ],
      tags: [],
    }
    await expect(saveTagCatalog(disabledPlaceholderCatalog, '"t1"', new AbortController().signal))
      .resolves.toMatchObject({ etag: '"t2"' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/tags?workspace=${WS_ID}`)
  })

  it('attaches version query and blocks mutations/writes/simulator on published snapshot, and blocks invalid URL', async () => {
    setSearch(`?workspace=${WS_ID}&version=${VER_ID}`)
    vi.stubGlobal('WebSocket', SpySocket)
    const fetchSpy = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetchSpy)

    await getProject()
    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/project?workspace=${WS_ID}&version=${VER_ID}`)
    expect(getAssetUrl('assets/icon.svg')).toBe(`/api/assets/icon.svg?workspace=${WS_ID}&version=${VER_ID}`)

    const client = new WsClient()
    client.connect()
    expect(SpySocket.urls).toEqual([`ws://localhost/ws?workspace=${WS_ID}&version=${VER_ID}`])
    client.disconnect()

    await expect(saveScreen(sampleScreen, '"e1"')).rejects.toThrow('只读发布版本')
    await expect(writeCommand({ tagId: 'A.cmd', value: true, confirmed: true })).rejects.toThrow('只读发布版本')
    await expect(setSimulatorTag({ tagId: 'A.v', value: 1 })).rejects.toThrow('只读发布版本')
    await expect(setSimulatorDrift(true)).rejects.toThrow('只读发布版本')
    await expect(ackAlarm(1)).rejects.toThrow('只读发布版本')
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // 参数异常（含重复参数）时禁止静默回落到根工程。
    setSearch(`?workspace=${WS_ID}&workspace=${VER_ID}`)
    await expect(apiClient.getProject()).rejects.toThrow('重复的个人工程参数')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    SpySocket.urls.length = 0
    const badClient = new WsClient()
    badClient.connect()
    expect(SpySocket.urls).toEqual([])
    expect(new HmiApiError(400, { code: 'BAD', message: '校验失败' }).serverMessage).toBe('校验失败')
  })
})
