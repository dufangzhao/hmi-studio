import { afterEach, expect, it, vi } from 'vitest'
import {
  HmiApiError, ackAlarm, ackAllAlarms, createUser, getHistory, getMe, listAlarms, listUsers, login,
  apiClient, logout, queryAudit, saveTags, setSimulatorDrift, updateUser,
} from './apiClient'

const response = (value: unknown, status = 200) =>
  new Response(status === 204 ? null : JSON.stringify(value), { status })

function stubFetch(...values: Response[]) {
  const fetch = vi.fn()
  for (const value of values) fetch.mockResolvedValueOnce(value)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

/** 所有 Phase 2A 请求都必须带会话 Cookie，否则 HttpOnly 会话在浏览器里根本不会生效。 */
function expectSameOriginCredentials(fetch: ReturnType<typeof stubFetch>, index = 0) {
  expect(fetch.mock.calls[index][1]).toMatchObject({ credentials: 'same-origin' })
}

afterEach(() => vi.unstubAllGlobals())

it('logs in, reads the session and logs out with the HttpOnly cookie', async () => {
  const user = { id: 1, username: 'operator', role: 'operator' as const }
  const fetch = stubFetch(
    response({ user }),
    response({ authenticated: true, user, devQuickAccounts: ['admin', 'engineer', 'operator', 'viewer'] }),
    response(null, 204),
  )

  expect(await login({ username: 'operator', password: 'op123' })).toEqual({ user })
  expect(fetch.mock.calls[0][0]).toBe('/api/auth/login')
  expect(fetch.mock.calls[0][1]).toMatchObject({
    method: 'POST', credentials: 'same-origin', body: '{"username":"operator","password":"op123"}',
  })

  const me = await getMe()
  expect(me.user).toEqual(user)
  expect(me.devQuickAccounts).toContain('engineer')
  expectSameOriginCredentials(fetch, 1)

  expect(await logout()).toBeUndefined()
  expect(fetch.mock.calls[2][1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })
})

it('maps login failures to status-bearing errors without assuming a body', async () => {
  // 后端鉴权中间件返回**裸 401**（无 JSON body），前端不能因此崩溃。
  stubFetch(new Response(null, { status: 401 }))
  await expect(login({ username: 'x', password: 'y' })).rejects.toMatchObject({
    name: HmiApiError.name, status: 401,
  })
})

it('emits 401 for protected reads and structured write rejections, and skips auth probes and 403', async () => {
  const fetch = stubFetch(
    response(null, 401), response(null, 401), response(null, 403), response(null, 401),
    response({ ok: false, result: 'rejected_auth', requestId: 'write' }, 401),
    response(null, 401),
  )
  const listener = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(listener)
  try {
    await expect(apiClient.login({ username: 'x', password: 'y' })).rejects.toMatchObject({ status: 401 })
    await expect(apiClient.getMe()).rejects.toMatchObject({ status: 401 })
    await expect(apiClient.queryAudit()).rejects.toMatchObject({ status: 403 })
    expect(listener).not.toHaveBeenCalled()

    await expect(apiClient.getProject()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
    await expect(apiClient.writeCommand({ tagId: 'T', value: true, confirmed: true }))
      .resolves.toMatchObject({ result: 'rejected_auth' })
    expect(listener).toHaveBeenCalledTimes(2)
    expectSameOriginCredentials(fetch, 4)
    unsubscribe()
    await expect(apiClient.getProject()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
  }
})

it('keeps a former session 401 from expiring the new login', async () => {
  let finishAudit!: (value: Response) => void
  vi.stubGlobal('fetch', vi.fn()
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishAudit = resolve }))
    .mockResolvedValueOnce(response({ user: { id: 2, username: 'engineer-2', role: 'engineer' } }))
    .mockResolvedValueOnce(response(null, 401)))
  const listener = vi.fn()
  const unsubscribe = apiClient.onUnauthorized(listener)
  try {
    const formerAudit = expect(queryAudit()).rejects.toMatchObject({ name: 'AbortError' })
    await login({ username: 'engineer-2', password: 'test-password' })
    finishAudit(response(null, 401))
    await formerAudit
    expect(listener).not.toHaveBeenCalled()

    await expect(queryAudit()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe()
  }
})

it('lists, creates and patches users, surfacing LAST_ACTIVE_ADMIN and USERNAME_EXISTS', async () => {
  const operator = { id: 2, username: 'operator', role: 'operator' as const, isActive: true, createdAtMs: 10 }
  const fetch = stubFetch(
    response([operator]),
    response({ ...operator, id: 3, username: 'viewer', role: 'viewer' }, 201),
    response({ code: 'USERNAME_EXISTS' }, 409),
    response({ code: 'LAST_ACTIVE_ADMIN' }, 409),
    response({ ...operator, role: 'engineer' }),
  )

  expect(await listUsers()).toEqual([operator])
  expect(fetch.mock.calls[0][0]).toBe('/api/users')

  expect(await createUser({ username: 'viewer', password: 'view123', role: 'viewer' }))
    .toMatchObject({ username: 'viewer' })
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'POST', credentials: 'same-origin',
    body: '{"username":"viewer","password":"view123","role":"viewer"}',
  })

  await expect(createUser({ username: 'viewer', password: 'p', role: 'viewer' })).rejects.toMatchObject({
    status: 409,
  })
  await expect(updateUser(1, { isActive: false })).rejects.toMatchObject({ status: 409 })

  expect(await updateUser(2, { role: 'engineer' })).toMatchObject({ role: 'engineer' })
  expect(fetch.mock.calls[4][0]).toBe('/api/users/2')
  expect(fetch.mock.calls[4][1]).toMatchObject({ method: 'PATCH', body: '{"role":"engineer"}' })
})

it('queries history through the tagId query parameter and clamps maxPoints', async () => {
  const body = {
    tagId: '3AH.1QF.status', name: '断路器状态', unit: null,
    fromMs: 1, toMs: 2, alarm: { enabled: true, hh: 95 }, points: [{ tsMs: 1, value: true, quality: 'good' }],
  }
  const fetch = stubFetch(response(body))

  expect(await getHistory({ tagId: '3AH.1QF.status', fromMs: 1, toMs: 2, maxPoints: 800 })).toEqual(body)
  const [url, init] = fetch.mock.calls[0]
  // 必须走查询参数入口：路径式入口会被 URL 规范化吃掉 `.` / `..` 段。
  expect(url).toBe('/api/history?tagId=3AH.1QF.status&from=1&to=2&maxPoints=800')
  expect(url).not.toContain('/api/history/')
  expect(init).toMatchObject({ credentials: 'same-origin' })

  // 省略 maxPoints 时不下发该参数，交由后端默认 500；点段 ID 也必须原样保留。
  const second = stubFetch(response(body))
  await getHistory({ tagId: 'a..b', fromMs: 5, toMs: 9 })
  expect(second.mock.calls[0][0]).toBe('/api/history?tagId=a..b&from=5&to=9')
})

it('queries audit entries with filters, limit and offset', async () => {
  const entry = {
    tsMs: 5, actor: 'operator', role: 'operator', clientIp: '127.0.0.1', action: 'command.write',
    tagId: 'qf1.open', requestId: 'req', result: 'ok', oldValue: false, newValue: true,
  }
  const fetch = stubFetch(response({ items: [entry], total: 1 }))

  const page = await queryAudit({
    fromMs: 1, toMs: 2, actor: 'operator', tagId: 'qf1.open', action: 'command.write', result: 'ok',
    limit: 50, offset: 100,
  })
  expect(page.total).toBe(1)
  expect(page.items[0]).toEqual(entry)
  expect(fetch.mock.calls[0][0]).toBe(
    '/api/audit?from=1&to=2&actor=operator&tagId=qf1.open&action=command.write&result=ok&limit=50&offset=100',
  )
  expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' })
})

it('lists and acknowledges alarms through the documented endpoints', async () => {
  const active = {
    id: 7, tagId: 'N1.temp', ruleType: 'hh', priority: 'critical', state: 'active_unack',
    raisedAtMs: 10, triggerValue: 99, message: '超温',
  }
  const fetch = stubFetch(
    response({ alarms: [active] }),
    response({ alarm: { ...active, state: 'active_ack', ackedBy: 'operator' } }),
    response({ count: 2, alarms: [active] }),
  )

  expect((await listAlarms({ scope: 'active', priority: 'critical', limit: 100 })).alarms).toHaveLength(1)
  expect(fetch.mock.calls[0][0]).toBe('/api/alarms?scope=active&priority=critical&limit=100')

  expect((await ackAlarm(7)).alarm.ackedBy).toBe('operator')
  expect(fetch.mock.calls[1][0]).toBe('/api/alarms/7/ack')
  expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })

  expect((await ackAllAlarms()).count).toBe(2)
  expect(fetch.mock.calls[2][0]).toBe('/api/alarms/ack-all')
})

it('toggles simulator drift and saves tags with If-Match', async () => {
  const fetch = stubFetch(response({ enabled: true }), response(null, 200))

  expect(await setSimulatorDrift(true)).toEqual({ enabled: true })
  expect(fetch.mock.calls[0][0]).toBe('/api/simulator/drift')
  expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"enabled":true}' })

  await saveTags({ schemaVersion: '1.0', tags: [] }, '"hash"')
  expect(fetch.mock.calls[1][0]).toBe('/api/tags')
  expect(fetch.mock.calls[1][1]).toMatchObject({
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'If-Match': '"hash"' },
  })
})

it('surfaces tag save conflicts as structured 409 errors', async () => {
  stubFetch(response({ code: 'REVISION_CONFLICT', currentEtag: 'hash-2' }, 409))
  await expect(saveTags({ tags: [] }, '"hash"')).rejects.toMatchObject({
    name: HmiApiError.name, status: 409,
  })
})
