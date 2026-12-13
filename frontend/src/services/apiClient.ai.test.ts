import { afterEach, expect, it, vi } from 'vitest'
import type { AiChatRequest, AiConfigView, AiConnectionResult, ScreenJson } from '../contracts'
import { apiClient, HmiApiError, MissingTagsEtagError, getTagsVersion } from './apiClient'

const response = (value: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(status === 204 ? null : JSON.stringify(value), { status, headers })

function stubFetch(...values: Response[]) {
  const fetch = vi.fn()
  for (const value of values) fetch.mockResolvedValueOnce(value)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

const configView: AiConfigView = {
  configured: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
  temperature: 0.2, maxToolSteps: 8, timeoutSec: 60, hasApiKey: true, apiKeyMasked: '****',
}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '主接线', revision: 1,
  canvas: { width: 900, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}

it('reads and saves the masked AI config with same-origin credentials', async () => {
  const fetch = stubFetch(response(configView), response(configView))

  expect(await apiClient.getAiConfig()).toEqual(configView)
  expect(fetch.mock.calls[0][0]).toBe('/api/ai/config')
  expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' })

  await apiClient.saveAiConfig({ model: 'gpt-4o', maxToolSteps: 6 })
  expect(fetch.mock.calls[1][0]).toBe('/api/ai/config')
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{"model":"gpt-4o","maxToolSteps":6}',
  })
})

it('tests connectivity with and without unsaved overrides', async () => {
  const ok: AiConnectionResult = {
    ok: true, statusCode: 200, latencyMs: 120, model: 'gpt-4o-mini', message: 'Connection successful.',
  }
  const fetch = stubFetch(response(ok), response(ok))

  // 不传 update：用已保存配置测试，请求体为空（后端只读已存配置）。
  expect(await apiClient.testAiConnection()).toEqual(ok)
  expect(fetch.mock.calls[0][0]).toBe('/api/ai/test')
  expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })
  expect(fetch.mock.calls[0][1]?.body).toBeUndefined()

  // 传 update：临时合并，不落盘。
  await apiClient.testAiConnection({ baseUrl: 'https://example.test/v1', apiKey: 'sk-x' })
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"baseUrl":"https://example.test/v1","apiKey":"sk-x"}',
  })
})

it('posts the chat request with the AbortSignal so a cancel really aborts the fetch', async () => {
  const answer = {
    reply: 'ok', toolCalls: [], screenProposal: null, tagsProposal: null,
  }
  const fetch = stubFetch(response(answer))
  const controller = new AbortController()
  const request: AiChatRequest = {
    messages: [{ role: 'user', content: '画图' }],
    screenId: 'main',
    selectedNodeId: 'n-1',
    currentDraftScreen: screen,
  }

  expect(await apiClient.chatWithAi(request, controller.signal)).toEqual(answer)
  expect(fetch.mock.calls[0][0]).toBe('/api/ai/chat')
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    signal: controller.signal,
    headers: { 'Content-Type': 'application/json' },
  })
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
    screenId: 'main', selectedNodeId: 'n-1',
  })
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body))
  expect(body).not.toHaveProperty('model')
  expect(body).not.toHaveProperty('attachments')
})

it('forwards the temporary model and current-turn attachments without a data URL prefix', async () => {
  const answer = { reply: 'ok', toolCalls: [], screenProposal: null, tagsProposal: null }
  const fetch = stubFetch(response(answer))
  const attachment = {
    name: '截图.png', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=',
  }
  await apiClient.chatWithAi({
    messages: [{ role: 'user', content: '' }],
    screenId: 'main',
    model: 'gpt-4.1-mini',
    attachments: [attachment],
  })
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body))
  expect(body.model).toBe('gpt-4.1-mini')
  expect(body.attachments).toEqual([attachment])
  expect(body.attachments[0].dataBase64).not.toContain('data:')
})

it('passes the request signal through all settings operations to fetch', async () => {
  const fetch = stubFetch(
    response(configView), response(configView), response({ models: ['m1'] }), response({ ok: true }),
  )
  const { signal } = new AbortController()
  await apiClient.getAiConfig(signal)
  await apiClient.saveAiConfig({ model: 'fixture-model' }, signal)
  await apiClient.listAiModels({ baseUrl: 'https://example.test/v1' }, signal)
  await apiClient.testAiConnection(undefined, signal)
  expect(fetch.mock.calls.map(([, init]) => init.signal)).toEqual([signal, signal, signal, signal])
})

it('discovers models on demand without inventing or masking a key', async () => {
  const fetch = stubFetch(response({ models: ['m1', 'm2'] }))
  const { signal } = new AbortController()

  expect(await apiClient.listAiModels({
    baseUrl: 'https://example.test/v1', timeoutSec: 30,
  }, signal)).toEqual({ models: ['m1', 'm2'] })

  expect(fetch.mock.calls[0][0]).toBe('/api/ai/models')
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: { 'Content-Type': 'application/json' },
  })
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
    baseUrl: 'https://example.test/v1', timeoutSec: 30,
  })
  expect(String(fetch.mock.calls[0][1]?.body)).not.toContain('apiKey')
  expect(String(fetch.mock.calls[0][1]?.body)).not.toContain('****')
})

it('ignores an unauthorized response from an already cancelled config read', async () => {
  let resolve!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((done) => { resolve = done })))
  const controller = new AbortController()
  const unauthorized = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(unauthorized)
  try {
    const read = apiClient.getAiConfig(controller.signal)
    controller.abort()
    resolve(response(null, 401))
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(unauthorized).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
  }
})

it('surfaces AI failures as structured status-bearing errors', async () => {
  stubFetch(response({ code: 'AI_DISABLED', message: 'AI is disabled.' }, 403))
  await expect(apiClient.getAiConfig()).rejects.toMatchObject({
    name: HmiApiError.name, status: 403,
  })
})

it('emits the global 401 hook for AI reads too', async () => {
  const fetch = stubFetch(response(null, 401))
  const listener = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(listener)
  try {
    await expect(apiClient.getAiConfig()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' })
  } finally {
    unsubscribe()
  }
})

it('keeps the tags ETag for the optimistic-lock PUT', async () => {
  const fetch = stubFetch(
    response({ devices: [], tags: [], values: {} }, 200, { ETag: '"tags-hash"' }),
  )

  const version = await getTagsVersion()
  expect(version.etag).toBe('"tags-hash"')
  expect(version.tags.tags).toEqual([])
  expect(fetch.mock.calls[0][0]).toBe('/api/tags')
  expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' })

  // 带 group 过滤时也必须走同一端点并保留 ETag。
  const grouped = stubFetch(response({ devices: [], tags: [], values: {} }, 200, { ETag: '"g"' }))
  expect((await getTagsVersion('3AH')).etag).toBe('"g"')
  expect(grouped.mock.calls[0][0]).toBe('/api/tags?group=3AH')
})

it('rejects a tags response without ETag instead of guessing a version', async () => {
  stubFetch(response({ devices: [], tags: [], values: {} }))
  await expect(getTagsVersion()).rejects.toBeInstanceOf(MissingTagsEtagError)
})
