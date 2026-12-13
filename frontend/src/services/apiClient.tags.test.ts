import { afterEach, expect, it, vi } from 'vitest'
import type { ScreenJson, TagsJson } from '../contracts'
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
