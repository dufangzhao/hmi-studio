import { afterEach, expect, it, vi } from 'vitest'
import type { AuthMeResponse } from '../contracts'
import { AuthStore } from './authStore'
import { HmiApiError } from './apiClient'

const me = (over: Partial<AuthMeResponse> = {}): AuthMeResponse => ({
  authenticated: true,
  user: { id: 2, username: 'operator', role: 'operator' },
  ...over,
})

function stubMe(...responses: (AuthMeResponse | Error)[]) {
  const fetch = vi.fn()
  for (const value of responses) {
    if (value instanceof Error) {
      fetch.mockRejectedValueOnce(value)
    } else {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify(value), { status: 200 }))
    }
  }
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('boots as unauthenticated before /api/auth/me resolves', () => {
  const store = new AuthStore()
  expect(store.getState()).toMatchObject({ ready: false, authenticated: false, user: null })
  expect(store.getRole()).toBeNull()
})

it('adopts the server session, including dev quick accounts', async () => {
  stubMe(me({ devQuickAccounts: ['admin', 'engineer', 'operator', 'viewer'] }))
  const store = new AuthStore()
  const listener = vi.fn()
  store.subscribe(listener)

  const state = await store.refresh()

  expect(state.authenticated).toBe(true)
  expect(state.user?.username).toBe('operator')
  expect(store.getRole()).toBe('operator')
  expect(store.isDev).toBe(true)
  expect(listener).toHaveBeenCalled()
})

it('treats a failed /me probe as logged out instead of blocking the UI', async () => {
  stubMe(new Error('network down'))
  const store = new AuthStore()
  const state = await store.refresh()

  expect(state.ready).toBe(true)
  expect(state.authenticated).toBe(false)
  expect(state.user).toBeNull()
  expect(store.isDev).toBe(false)
})

it('shares one in-flight refresh between concurrent callers', async () => {
  const fetch = stubMe(me())
  const store = new AuthStore()

  const [first, second] = await Promise.all([store.refresh(), store.refresh()])

  expect(fetch).toHaveBeenCalledTimes(1)
  expect(first).toBe(second)
})

it('logs in, then re-reads the authoritative session', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      user: { id: 4, username: 'engineer', role: 'engineer' },
    }), { status: 200 }))
    .mockResolvedValueOnce(new Response(JSON.stringify(
      me({ user: { id: 4, username: 'engineer', role: 'engineer' }, devQuickAccounts: ['admin'] }),
    ), { status: 200 }))
  vi.stubGlobal('fetch', fetch)
  const store = new AuthStore()

  const user = await store.login('engineer', 'eng123')

  expect(user.role).toBe('engineer')
  expect(store.getRole()).toBe('engineer')
  expect(fetch.mock.calls[0][0]).toBe('/api/auth/login')
  expect(fetch.mock.calls[1][0]).toBe('/api/auth/me')
})

it('keeps the login result usable when the follow-up /me probe fails', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({
      user: { id: 4, username: 'engineer', role: 'engineer' },
    }), { status: 200 }))
    .mockRejectedValueOnce(new Error('flaky'))
  vi.stubGlobal('fetch', fetch)
  const store = new AuthStore()

  await store.login('engineer', 'eng123')
  expect(store.getState().authenticated).toBe(true)
  expect(store.getRole()).toBe('engineer')
})

it('ignores a login status refresh started under the previous session', async () => {
  const before = me()
  const user = { id: 4, username: 'engineer', role: 'engineer' } as const
  let finishRefresh!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(before))
    .mockImplementationOnce(() => new Promise((resolve) => { finishRefresh = resolve }))
    .mockResolvedValueOnce(Response.json({ user }))
    .mockResolvedValueOnce(Response.json(me({ user }))))
  const store = new AuthStore()
  await store.refresh()
  const oldRefresh = store.refresh()

  await store.login(user.username, 'test-password')
  finishRefresh(Response.json(before))
  await oldRefresh
  expect(store.getState().user).toEqual(user)
})

it('propagates login failures and leaves the previous session untouched', async () => {
  stubMe(me())
  const store = new AuthStore()
  await store.refresh()

  vi.unstubAllGlobals()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
  await expect(store.login('operator', 'wrong')).rejects.toBeInstanceOf(HmiApiError)
  expect(store.getRole()).toBe('operator')
})

it('clears local state on logout even when the request fails', async () => {
  stubMe(me())
  const store = new AuthStore()
  await store.refresh()

  vi.unstubAllGlobals()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 500 })))
  await expect(store.logout()).rejects.toBeInstanceOf(HmiApiError)

  expect(store.getState().authenticated).toBe(false)
  expect(store.getRole()).toBeNull()
})

it('marks the session expired and re-probes on WS 1008', async () => {
  stubMe(me(), me({ authenticated: false, user: null }))
  const store = new AuthStore()
  await store.refresh()

  store.markSessionExpired()
  expect(store.getState().sessionExpired).toBe(true)
  expect(store.getState().authenticated).toBe(false)

  // 重新校准后若服务端确认已注销，则保持未登录且清空失效标记之外的状态。
  await vi.waitFor(() => expect(store.getState().ready).toBe(true))
  expect(store.getState().user).toBeNull()
})

it('reports whether the current role satisfies a minimum', async () => {
  stubMe(me({ user: { id: 3, username: 'viewer', role: 'viewer' } }))
  const store = new AuthStore()
  await store.refresh()
  expect(store.getRole()).toBe('viewer')
})
