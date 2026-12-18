import { afterEach, expect, it, vi } from 'vitest'
import type { AdsTestRequest, TagsJson, TwinCatSnapshot } from '../contracts'
import { apiClient, HmiApiError } from './apiClient'

const snapshot: TwinCatSnapshot = {
  origin: 'tmc', complete: true, warnings: [],
  nodes: [
    { node: { symbolPath: 'MAIN', name: 'MAIN', rawType: '', hasChildren: true, canBind: false, isSystem: false } },
    { parentPath: 'MAIN', node: {
      symbolPath: 'MAIN.Speed', name: 'Speed', rawType: 'LREAL', hmiType: 'float64', comment: '  转速  ',
      hasChildren: false, canBind: true, isSystem: false, sourceIndexOffset: 0,
    } },
  ],
}
const target = { amsNetId: 'local', adsPort: 851 }
const { signal } = new AbortController()

function mockFetch(...responses: Response[]) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
  for (const response of responses) fetch.mockResolvedValueOnce(response)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function file(path: string, name = path.split('/').at(-1)!) {
  const item = new File([path], name)
  if (path.includes('/')) Object.defineProperty(item, 'webkitRelativePath', { value: path })
  return item
}

afterEach(() => vi.unstubAllGlobals())

it('pairs original filenames and relative paths in order, including nested duplicate basenames', async () => {
  const source = { ...snapshot, origin: 'source', complete: false, warnings: ['仅含静态声明'] }
  const fetch = mockFetch(Response.json(source))
  const paths = ['工程/主站.plcproj', '工程/甲/轴.TcDUT', '工程/乙/深层/轴.TcDUT', '工程/MAIN.TcPOU', '工程/G.TcGVL']
  const files = paths.map(path => file(path))
  files.splice(2, 0, file('工程/笔记.txt'), file('工程/编译/App.tmc'), file('工程/配置.xml'), file('工程/系统.tsproj'),
    file('其他工程/轴.TcDUT'))
  expect(await apiClient.readTwinCatFiles(files, signal)).toStrictEqual(source)
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/tags/import/twincat-symbols', {
    credentials: 'same-origin', method: 'POST', signal, body: expect.any(FormData),
  })
  const form = fetch.mock.calls[0][1].body as FormData
  expect(form.getAll('paths')).toEqual(paths)
  const uploaded = form.getAll('files') as File[]
  expect(uploaded.map(item => item.name)).toEqual(paths.map(path => path.split('/').at(-1)))
  expect(await Promise.all(uploaded.map(item => item.text()))).toEqual(paths)
  expect(new Set(form.keys())).toEqual(new Set(['files', 'paths']))
})

it.each([['工程/应用.TMC', 'tmc'], ['demo.tpy', 'tpy'], ['sample.XML', 'xml']])(
  'keeps omitted JSON fields absent for a single %s file', async (path, origin) => {
    const result = { ...snapshot, origin }
    const fetch = mockFetch(Response.json(result))
    expect(await apiClient.readTwinCatFiles([file(path)], signal)).toStrictEqual(result)
    expect((fetch.mock.calls[0][1].body as FormData).getAll('paths')).toEqual([path])
  },
)

it('rejects ambiguous projects, unsafe paths and oversized batches before upload', async () => {
  const fetch = mockFetch()
  const large = file('huge.tmc')
  Object.defineProperty(large, 'size', { value: 16 * 1024 * 1024 + 1 })
  for (const files of [
    [], [file('notes.txt')], [file('a.plcproj')], [file('a.plcproj'), file('b.plcproj'), file('A.TcPOU')],
    [file('a.tmc'), file('b.tpy')], [file('A.tmc'), file('A.TcGVL')], [file('dir/../A.TcGVL')],
    [file('C:/secret/A.TcDUT')], [file('/abs/X.TcPOU')], [file('Src/X.TcPOU', 'Y.TcPOU')],
    [file('Dir/X.TcPOU'), file('dir/x.tcpou')], [file(`${'字'.repeat(350)}/a.TcDUT`)],
    Array.from({ length: 257 }, (_, i) => file(`file${i}.TcDUT`)), [large],
  ]) await expect(apiClient.readTwinCatFiles(files, signal)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})

it('requests only a full snapshot of the explicit ADS target, preserving symbol version zero', async () => {
  const online = { ...snapshot, origin: 'ads-online', symbolVersion: 0 }
  const fetch = mockFetch(Response.json(online), Response.json(online))
  const extra = { ...target, timeoutMs: 1245, parentPath: 'MAIN', excludeSystemVars: true, targetHost: 'omit' }
  expect(await apiClient.readAdsSnapshot(extra, signal)).toStrictEqual(online)
  await apiClient.readAdsSnapshot(target, signal)
  expect(fetch.mock.calls.map(([url, init]) => [url, { ...init, body: JSON.parse(String(init.body)) }]))
    .toEqual([{ ...target, timeoutMs: 1245 }, target].map(body => ['/api/ads/snapshot', {
      credentials: 'same-origin', signal, method: 'POST', headers: { 'Content-Type': 'application/json' }, body, cache: 'no-store',
    }]))
})

it('never guesses the online address, port or timeout', async () => {
  const fetch = mockFetch()
  for (const body of [
    { amsNetId: 'local' } as AdsTestRequest, { ...target, amsNetId: '' }, { ...target, amsNetId: '0.0.0.0.0.0' },
    { ...target, adsPort: 0 }, { ...target, adsPort: 65536 }, { ...target, timeoutMs: NaN }, { ...target, timeoutMs: 199 },
  ]) await expect(apiClient.readAdsSnapshot(body, signal)).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
})

it('propagates file, access, target and transport errors, expiring only an unauthorized session', async () => {
  const errors = [
    [400, 'INVALID_TWINCAT_FILE'], [401, 'AUTH_REQUIRED'], [403, 'FORBIDDEN'],
    [403, 'ADS_TARGET_NOT_ALLOWED'], [502, 'HMI_ADS_SYMBOLS_CHANGED'],
  ] as const
  mockFetch(...errors.map(([status, code]) => Response.json({ code, message: '原始诊断' }, { status })))
  const expired = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(expired)
  try {
    for (const [status, code] of errors) {
      const read = status < 403 ? apiClient.readTwinCatFiles([file('a.tmc')], signal)
        : apiClient.readAdsSnapshot(target, signal)
      const error = await read.catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(HmiApiError)
      expect(error).toMatchObject({ status, code, detail: { code, message: '原始诊断' } })
    }
    expect(expired).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('discards canceled reads and late snapshot data after an account change', async () => {
  const canceled = new AbortController()
  const online = Response.json(snapshot)
  vi.spyOn(online, 'json').mockImplementation(async () => {
    canceled.abort()
    return { ...snapshot, origin: 'ads-online' }
  })
  const offline = Response.json(snapshot)
  vi.spyOn(offline, 'json').mockImplementation(async () => {
    await apiClient.logout()
    return snapshot
  })
  const fetch = mockFetch(online, offline, new Response(null, { status: 204 }))
  await expect(apiClient.readAdsSnapshot(target, canceled.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await expect(apiClient.readTwinCatFiles([file('a.tmc')], canceled.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await expect(apiClient.readTwinCatFiles([file('a.tmc')], signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('rejects a mismatched source or incomplete response envelope', async () => {
  mockFetch(Response.json(snapshot), Response.json({ ...snapshot, nodes: [{ node: {} }] }))
  await expect(apiClient.readAdsSnapshot(target, signal)).rejects.toThrow('变量树')
  await expect(apiClient.readTwinCatFiles([file('a.tmc')], signal)).rejects.toThrow('变量树')
})

it('passes optional source evidence unchanged through full validation and manual save', async () => {
  const catalog: TagsJson = {
    schemaVersion: '1.0', devices: [{ id: 'sim', protocol: 'simulator', enabled: true }],
    tags: [{
      id: 'stable', name: '自定义', dataType: 'float64', access: 'ro', deviceId: 'sim',
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Speed', rawType: 'LREAL', rawComment: '  转速  ' },
    }],
  }
  const fetch = mockFetch(Response.json({ valid: true, diagnostics: [] }), Response.json(catalog, { headers: { ETag: '"2"' } }))
  await apiClient.validateTagCatalog(catalog, undefined, signal)
  const saved = await apiClient.saveTagCatalog(catalog, '"1"', signal)
  expect(saved).toStrictEqual({ tags: catalog, etag: '"2"' })
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toStrictEqual([{ catalog }, catalog])
})
