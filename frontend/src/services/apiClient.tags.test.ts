import { afterEach, expect, it, vi } from 'vitest'
import type {
  AdsPreviewRequest, AdsPreviewResponse, AdsPreviewSelectedSymbol, AdsSymbolsRequest, AdsSymbolsResponse,
  AdsTestRequest, AdsTestResponse, ScreenJson, TagsJson,
} from '../contracts'
import { apiClient, HmiApiError } from './apiClient'

const catalog: TagsJson = {
  schemaVersion: '1.0', devices: [{ id: 'sim', enabled: true, protocol: 'simulator' }],
  tags: [
    { id: '001', name: '温度', dataType: 'float32', access: 'ro', deviceId: 'sim', initialValue: 0 },
    { id: '002', name: '运行', dataType: 'bool', access: 'ro', deviceId: 'sim', initialValue: false },
  ],
}

function mockFetch(...responses: Response[]) {
  const fetch = vi.fn<(url: string, options: RequestInit) => Promise<Response>>()
  for (const response of responses) fetch.mockResolvedValueOnce(response)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

it('reads only the saved device state using a cancellable, uncached GET without target parameters', async () => {
  const snapshot = { mode: 'live', tagsEtag: 'v1', devices: [
    { deviceId: 'bench-1', state: 'connecting', failureCount: 0, message: '正在连接。', issues: [] },
  ] }
  const fetch = mockFetch(Response.json(snapshot))
  const { signal } = new AbortController()
  expect(await apiClient.getDeviceStatus(signal)).toEqual(snapshot)
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/devices/status', {
    credentials: 'same-origin', cache: 'no-store', signal,
  })
})

it.each([
  ['.', '/api/tags/refs?tagId=.'],
  ['..', '/api/tags/refs?tagId=..'],
  ['a/b', '/api/tags/a%2Fb/refs'],
  ['a+b', '/api/tags/a%2Bb/refs'],
  ['%2F', '/api/tags/%252F/refs'],
  [' 001 ', '/api/tags/%20001%20/refs'],
  ['001', '/api/tags/001/refs'],
])('requests references for the original ID %j', async (tagId, path) => {
  const refs = { tagId, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }
  const fetch = mockFetch(Response.json(refs))
  const { signal } = new AbortController()

  expect(await apiClient.getTagRefs(tagId, signal)).toEqual(refs)
  expect(fetch).toHaveBeenCalledExactlyOnceWith(path, { credentials: 'same-origin', signal })
  const url = new URL(fetch.mock.calls[0][0], 'http://localhost')
  if (tagId === '.' || tagId === '..') {
    expect(url.pathname).toBe('/api/tags/refs')
    expect(url.searchParams.getAll('tagId')).toEqual([tagId])
  }
})

it('uploads the selected file and page using FormData and preserves worksheet errors and raw cells', async () => {
  const failure = { code: 'INVALID_TAG_CELL', message: '说明页 B2 有错误值', sheets: ['说明', '点表'], sheetIndex: 0 }
  const secondSheet = {
    sheets: failure.sheets, sheetIndex: 1,
    rows: [{ rowNumber: 2, cells: ['001', null, 0, false, ''] }], warnings: [],
  }
  const fetch = mockFetch(Response.json(failure, { status: 400 }), Response.json(secondSheet))
  const file = new File(['test'], '点表.xlsx')
  const { signal } = new AbortController()
  const first = await apiClient.parseTagFile(file, 0, 'auto', signal).catch((cause: unknown) => cause)
  expect(first).toBeInstanceOf(HmiApiError)
  expect(first).toMatchObject({ status: 400, detail: failure })
  expect(await apiClient.parseTagFile(file, 1, 'gb18030', signal)).toEqual(secondSheet)
  for (const [index, [url, request]] of fetch.mock.calls.entries()) {
    expect(url).toBe('/api/tags/import/parse')
    expect(request).toMatchObject({ method: 'POST', credentials: 'same-origin', signal })
    expect(new Headers(request.headers).has('Content-Type')).toBe(false)
    expect(request.body).toBeInstanceOf(FormData)
    const body = request.body as FormData
    expect(body.get('file')).toEqual(file)
    expect(body.get('sheetIndex')).toBe(String(index))
    expect(body.get('encoding')).toBe(index === 0 ? 'auto' : 'gb18030')
  }
})

it.each([['PLC.XML', 'plcopen'], ['Signals.TcGVL', 'tcgvl']])('preserves raw TwinCAT fields from %s', async (name, sourceKind) => {
  const result = { sourceKind, sheets: ['BCDEMO'], sheetIndex: 0, warnings: [],
    rows: [
      { rowNumber: 1, cells: ['信号编号', '信号名称', '分组', '数据类型', '初始值'] },
      { rowNumber: 2, cells: ['BCDEMO.Temp', '模拟温度 [℃]', 'BCDEMO', 'REAL', '25.0'] },
      { rowNumber: 3, cells: ['BCDEMO.Speed', null, 'BCDEMO', 'UINT', null] },
    ],
  }
  const fetch = mockFetch(Response.json(result))
  const file = new File(['xml data'], name)
  const { signal } = new AbortController()
  expect(await apiClient.parseTagFile(file, 0, 'auto', signal)).toEqual(result)
  const [url, request] = fetch.mock.calls[0]
  expect(url).toBe('/api/tags/import/parse')
  expect(request).toMatchObject({ method: 'POST', signal })
  expect((request.body as FormData).get('file')).toEqual(file)
  expect((request.body as FormData).get('encoding')).toBe('auto')
})

const plcopen = {
  groupName: 'BCDEMO',
  variables: [
    { name: 'Run', dataType: 'bool', description: '模拟风机运行', initialValue: false },
    { name: 'Temp', dataType: 'float32', description: '模拟温度 [℃]', initialValue: 0 },
    { name: 'Count', dataType: 'uint32' },
  ],
} satisfies Parameters<typeof apiClient.exportPlcopenTags>[0]

it('posts only variable definitions, then reads XML bytes and the safe server filename', async () => {
  const xml = '<?xml version="1.0" encoding="utf-8"?><project>模拟温度 [℃]</project>'
  const fetch = mockFetch(new Response(xml, { headers: {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Disposition': 'attachment; filename="TwinCAT-BCDEMO.xml"; filename*=UTF-8\'\'TwinCAT-BCDEMO.xml',
  } }))
  const { signal } = new AbortController()
  const extra = { ...plcopen, project: catalog, variables: plcopen.variables.map(variable => ({
    ...variable, address: 'never send', credential: 'never send', value: 1234567,
  })) }
  const file = await apiClient.exportPlcopenTags(extra, signal)
  expect(await file.blob.text()).toBe(xml)
  expect(file.filename).toBe('TwinCAT-BCDEMO.xml')
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/tags/export/plcopen', {
    credentials: 'same-origin', method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(plcopen),
  })
})

it('preserves Chinese export errors and normal authentication outcomes', async () => {
  const errors = [
    { status: 400, detail: { code: 'INVALID_TWINCAT_EXPORT', message: '第 2 个变量重名。' } },
    { status: 401, detail: { code: 'AUTH_REQUIRED' } },
    { status: 403, detail: { code: 'FORBIDDEN' } },
  ]
  mockFetch(...errors.map(({ detail, status }) => Response.json(detail, { status })))
  const expired = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(expired)
  try {
    for (const error of errors) {
      await expect(apiClient.exportPlcopenTags(plcopen, new AbortController().signal)).rejects.toMatchObject(error)
    }
    expect(expired).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('discards XML when canceled while reading the response body', async () => {
  const response = new Response('<project/>', { headers: { 'Content-Type': 'application/xml' } })
  const controller = new AbortController()
  vi.spyOn(response, 'blob').mockImplementation(async () => {
    controller.abort()
    return new Blob(['<project/>'])
  })
  mockFetch(response)
  await expect(apiClient.exportPlcopenTags(plcopen, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})

it('discards a former login’s successful file and denial when the response body finishes after login', async () => {
  const denied = Response.json({ code: 'FORBIDDEN' }, { status: 403 })
  let finishJson!: (value: unknown) => void
  const json = vi.spyOn(denied, 'json').mockImplementation(() => new Promise(resolve => { finishJson = resolve }))
  const xml = new Response('<project/>', { headers: { 'Content-Type': 'application/xml' } })
  let finishBlob!: (value: Blob) => void
  const blob = vi.spyOn(xml, 'blob').mockImplementation(() => new Promise(resolve => { finishBlob = resolve }))
  mockFetch(denied, xml, Response.json({ user: { id: 1, username: 'engineer', role: 'engineer' } }))
  const { signal } = new AbortController()
  const parse = apiClient.parseTagFile(new File(['xml'], 'table.xml'), 0, 'auto', signal)
  const download = apiClient.exportPlcopenTags(plcopen, signal)
  await vi.waitFor(() => {
    expect(json).toHaveBeenCalledTimes(1)
    expect(blob).toHaveBeenCalledTimes(1)
  })
  await apiClient.login({ username: 'engineer', password: 'test' })
  finishJson({ code: 'FORBIDDEN' })
  finishBlob(new Blob(['<project/>']))
  await expect(parse).rejects.toMatchObject({ name: 'AbortError' })
  await expect(download).rejects.toMatchObject({ name: 'AbortError' })
})

it('validates complete candidates and sends a draft only when one exists', async () => {
  const report = { valid: false, errorCount: 1, warningCount: 0, diagnostics: [{
    severity: 'error', code: 'HMI123', message: '画面绑定不兼容', file: 'draftScreen', path: '$.nodes[0]',
  }] }
  const fetch = mockFetch(Response.json(report), Response.json(report))
  const draft: ScreenJson = {
    schemaVersion: '1.0', id: 'screen', title: '草稿', revision: 2, nodes: [], edges: [],
    canvas: { width: 100, height: 100, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  }
  const { signal } = new AbortController()
  expect(await apiClient.validateTagCatalog(catalog, draft, signal)).toEqual(report)
  await apiClient.validateTagCatalog(catalog, undefined, signal)
  expect(fetch.mock.calls.map(([url, options]) => ({ url, ...options, body: JSON.parse(String(options.body)) }))).toEqual([
    { url: '/api/tags/validate', method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json' }, body: { catalog, draftScreen: draft } },
    { url: '/api/tags/validate', method: 'POST', credentials: 'same-origin', signal,
      headers: { 'Content-Type': 'application/json' }, body: { catalog } },
  ])
})

it('takes the manual save baseline from the PUT body and leaves the AI request marker on the AI path', async () => {
  const previous = '"original"'
  const saved = { ...catalog, tags: catalog.tags.slice().reverse() }
  const conflict = { code: 'REVISION_CONFLICT', currentEtag: 'external' }
  const fetch = mockFetch(Response.json(saved, { headers: { ETag: '"saved"' } }),
    Response.json(conflict, { status: 409 }), new Response(null, { status: 204 }))
  const { signal } = new AbortController()
  const withValues = { ...catalog, values: { '001': { value: 87 } } }
  expect(await apiClient.saveTagCatalog(withValues, previous, signal)).toEqual({ tags: saved, etag: '"saved"' })
  await expect(apiClient.saveTagCatalog(catalog, '"saved"', signal)).rejects.toMatchObject({ status: 409, detail: conflict })
  await apiClient.saveTags(catalog, '"external"', 'ai.apply', signal)
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/tags', '/api/tags', '/api/tags'])
  expect(fetch.mock.calls[0][1]).toEqual({ method: 'PUT', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', 'If-Match': previous }, body: JSON.stringify(catalog) })
  expect(fetch.mock.calls[1][1].headers).toMatchObject({ 'If-Match': '"saved"' })
  expect(fetch.mock.calls[2][1].headers).toMatchObject({ 'If-Match': '"external"', 'X-Hmi-Action': 'ai.apply' })
})

it('posts ADS connection tests with cancellation and returns the structured runtime state', async () => {
  const request: AdsTestRequest = { amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000 }
  const response: AdsTestResponse = {
    reachable: true, amsNetId: '127.0.0.1.1.1', adsPort: 851,
    adsState: 'Run', rawAdsState: 5, deviceState: 0, symbolVersion: 42,
    symbolCountEstimate: 7, latencyMs: 12, diagnostic: null,
  }
  const fetch = mockFetch(Response.json(response))
  const { signal } = new AbortController()
  expect(await apiClient.testAdsConnection(request, signal)).toEqual(response)
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/ads/test', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
})

it('posts ADS symbol tree queries with all lazy expansion fields intact', async () => {
  const request: AdsSymbolsRequest = {
    amsNetId: 'local', adsPort: 851, timeoutMs: 2000, parentPath: 'GVL',
    search: 'Temp', excludeSystemVars: true, maxNodes: 200, expandArrays: true, maxArrayExpand: 50,
  }
  const response: AdsSymbolsResponse = {
    amsNetId: 'local', adsPort: 851, adsState: 'Run', symbolVersion: 9,
    nodes: [{
      symbolPath: 'GVL.Temp', name: 'Temp', rawType: 'LREAL', hmiType: 'float64',
      canBind: true, rejectReason: null, hasChildren: false, arrayBounds: null, isSystem: false,
      isBitString: false, stringLength: null, comment: '油温', sourceIndexGroup: 4040,
      sourceIndexOffset: 8, childCount: 0, truncated: false,
    }],
    totalCount: 1, visibleCount: 1, systemHiddenCount: 0, bindableCount: 1, truncated: false, parentPath: 'GVL',
  }
  const fetch = mockFetch(Response.json(response))
  const { signal } = new AbortController()
  expect(await apiClient.fetchAdsSymbols(request, signal)).toEqual(response)
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/ads/symbols', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  })
})

it('projects ADS test and symbol requests to whitelisted fields and omits undefined values', async () => {
  const testResponse: AdsTestResponse = {
    reachable: false, amsNetId: 'local', adsPort: 851, adsState: null, rawAdsState: null,
    deviceState: null, symbolVersion: null, symbolCountEstimate: null, latencyMs: 1, diagnostic: null,
  }
  const symbolsResponse: AdsSymbolsResponse = {
    amsNetId: 'local', adsPort: 851, adsState: 'Run', symbolVersion: 9,
    nodes: [], totalCount: 0, visibleCount: 0, systemHiddenCount: 0, bindableCount: 0,
    truncated: false, parentPath: null,
  }
  const fetch = mockFetch(Response.json(testResponse), Response.json(symbolsResponse), Response.json(symbolsResponse))
  const { signal } = new AbortController()
  const testExtra = {
    amsNetId: 'local', adsPort: 851, timeoutMs: undefined, displayName: 'never send',
  } as unknown as AdsTestRequest
  await apiClient.testAdsConnection(testExtra, signal)
  const testSent = JSON.parse(String(fetch.mock.calls[0][1].body))
  expect(testSent).toEqual({ amsNetId: 'local', adsPort: 851 })
  expect(Object.keys(testSent).sort()).toEqual(['adsPort', 'amsNetId'])

  const symbolsExtra = {
    amsNetId: 'local', adsPort: 851, timeoutMs: 2000, parentPath: 'GVL', search: 'Temp',
    excludeSystemVars: true, maxNodes: 200, expandArrays: true, maxArrayExpand: 50,
    displayName: 'never send', hmiType: 'float64',
  } as unknown as AdsSymbolsRequest
  await apiClient.fetchAdsSymbols(symbolsExtra, signal)
  const symbolsSent = JSON.parse(String(fetch.mock.calls[1][1].body))
  expect(symbolsSent).toEqual({
    amsNetId: 'local', adsPort: 851, timeoutMs: 2000, parentPath: 'GVL', search: 'Temp',
    excludeSystemVars: true, maxNodes: 200, expandArrays: true, maxArrayExpand: 50,
  })
  expect(Object.keys(symbolsSent).sort()).toEqual([
    'adsPort', 'amsNetId', 'excludeSystemVars', 'expandArrays', 'maxArrayExpand', 'maxNodes',
    'parentPath', 'search', 'timeoutMs',
  ])

  await apiClient.fetchAdsSymbols({
    amsNetId: 'local', adsPort: 851, timeoutMs: undefined, parentPath: undefined, search: undefined,
    excludeSystemVars: undefined, maxNodes: undefined, expandArrays: undefined, maxArrayExpand: undefined,
  }, signal)
  expect(JSON.parse(String(fetch.mock.calls[2][1].body))).toEqual({ amsNetId: 'local', adsPort: 851 })
})

it('projects ADS preview symbols to exactly the seven backend fields and removes undefined or display fields', async () => {
  const response: AdsPreviewResponse = {
    deviceId: 'ads-1',
    summary: { total: 2, createCount: 2, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
    items: [],
    candidateTags: [],
  }
  const fetch = mockFetch(Response.json(response))
  const symbolWithExtras = {
    symbolPath: 'GVL.Temp', name: '油温', rawType: 'LREAL', comment: '上层油温',
    stringLength: undefined, sourceIndexGroup: 4040, sourceIndexOffset: undefined,
    hmiType: 'float64', canBind: true, rejectReason: null, hasChildren: false, arrayBounds: null,
    isSystem: false, isBitString: false, childCount: 0, truncated: false,
  } as unknown as AdsPreviewSelectedSymbol
  const request: AdsPreviewRequest = {
    deviceId: 'ads-1',
    selectedSymbols: [
      symbolWithExtras,
      { symbolPath: 'GVL.Name', rawType: 'STRING(64)', stringLength: 64, comment: '' },
    ],
    defaultGroup: 'HV/T01',
    catalog,
  }
  const { signal } = new AbortController()
  expect(await apiClient.previewAdsImport(request, signal)).toEqual(response)
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, options] = fetch.mock.calls[0]
  expect(url).toBe('/api/tags/import/ads-preview')
  expect(options).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    signal,
  })
  const sent = JSON.parse(String(options.body)) as AdsPreviewRequest
  expect(sent).toEqual({
    deviceId: 'ads-1',
    selectedSymbols: [
      { symbolPath: 'GVL.Temp', name: '油温', rawType: 'LREAL', comment: '上层油温', sourceIndexGroup: 4040 },
      { symbolPath: 'GVL.Name', rawType: 'STRING(64)', stringLength: 64, comment: '' },
    ],
    defaultGroup: 'HV/T01',
    catalog,
  })
  expect(Object.keys(sent.selectedSymbols[0]).sort()).toEqual([
    'comment', 'name', 'rawType', 'sourceIndexGroup', 'symbolPath',
  ])
  for (const forbidden of [
    'hmiType', 'canBind', 'rejectReason', 'hasChildren', 'arrayBounds', 'isSystem',
    'isBitString', 'childCount', 'truncated', 'stringLength', 'sourceIndexOffset',
  ]) {
    expect(Object.hasOwn(sent.selectedSymbols[0], forbidden)).toBe(false)
  }
})

it('omits undefined optional ADS preview request fields instead of serializing nulls', async () => {
  const response: AdsPreviewResponse = {
    deviceId: 'ads-1',
    summary: { total: 1, createCount: 1, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
    items: [],
    candidateTags: [],
  }
  const fetch = mockFetch(Response.json(response))
  const { signal } = new AbortController()
  await apiClient.previewAdsImport({
    deviceId: 'ads-1',
    selectedSymbols: [{ symbolPath: 'GVL.Flag', rawType: 'BOOL', name: undefined, comment: undefined }],
    defaultGroup: undefined,
    catalog: undefined,
  }, signal)
  const sent = JSON.parse(String(fetch.mock.calls[0][1].body))
  expect(sent).toEqual({
    deviceId: 'ads-1',
    selectedSymbols: [{ symbolPath: 'GVL.Flag', rawType: 'BOOL' }],
  })
})

it('passes through 403 ADS_TARGET_NOT_ALLOWED as HmiApiError without emitting a session-expiry notice', async () => {
  const failure = {
    code: 'ADS_TARGET_NOT_ALLOWED',
    message: 'ADS 目标「127.0.0.1.1.1:852」未列入允许读取的白名单（HMI_ADS_TARGETS）。',
  }
  const fetch = mockFetch(Response.json(failure, { status: 403 }))
  const expired = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(expired)
  const { signal } = new AbortController()
  try {
    const thrown = await apiClient.previewAdsImport({
      deviceId: 'ads-1',
      selectedSymbols: [{ symbolPath: 'GVL.Temp', rawType: 'LREAL' }],
    }, signal).catch((cause: unknown) => cause)
    expect(thrown).toBeInstanceOf(HmiApiError)
    expect(thrown).toMatchObject({ status: 403, detail: failure })
    expect((thrown as HmiApiError).code).toBe('ADS_TARGET_NOT_ALLOWED')
    expect(expired).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})
