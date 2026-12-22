import { afterEach, describe, expect, it, vi } from 'vitest'
import { ackSelectedAlarms, listAlarms } from './apiClient'

const emptyAlarms = () => new Response(JSON.stringify({ alarms: [] }), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('alarm history request URL', () => {
  it('keeps exact occurrence filters and explicit ids within the selected workspace', async () => {
    const workspace = '1234567890abcdef1234567890abcdef'
    vi.stubGlobal('window', { location: { search: '?workspace=' + workspace } })
    const fetch = vi.fn().mockImplementation(async () => emptyAlarms())
    vi.stubGlobal('fetch', fetch)
    await listAlarms({ scope: 'history', id: 7, state: 'cleared', fromMs: 0, toMs: 1200, limit: 1 })
    expect(fetch.mock.calls[0][0]).toBe('/api/alarms?scope=history&id=7&state=cleared&from=0&to=1200&limit=1&workspace=' + workspace)
    await ackSelectedAlarms([7, 11])
    expect(fetch.mock.calls[1][0]).toBe('/api/alarms/ack-selected?workspace=' + workspace)
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: 'POST', body: '{"ids":[7,11]}' })
    window.location.search += '&version=' + workspace
    await expect(ackSelectedAlarms([7])).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('sends history scope, priority, group filter and limit as real query parameters', async () => {
    vi.stubGlobal('window', { location: { search: '' } })
    const fetch = vi.fn().mockResolvedValue(emptyAlarms())
    vi.stubGlobal('fetch', fetch)

    await listAlarms({ scope: 'history', priority: 'critical', groupFilter: 'VFD', limit: 50 })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/alarms?scope=history&priority=critical&groupFilter=VFD&limit=50',
    )
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' })
  })

  it('omits all/blank filters and trims/encodes group filter values', async () => {
    vi.stubGlobal('window', { location: { search: '' } })
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(emptyAlarms()))
    vi.stubGlobal('fetch', fetch)

    await listAlarms({ scope: 'history', priority: 'all', groupFilter: '   ', limit: 50 })
    expect(fetch.mock.calls[0][0]).toBe('/api/alarms?scope=history&limit=50')

    await listAlarms({ scope: 'history', priority: 'high', groupFilter: ' 变频器 A&B ', limit: 25 })
    expect(fetch.mock.calls[1][0]).toBe(
      '/api/alarms?scope=history&priority=high&groupFilter=%E5%8F%98%E9%A2%91%E5%99%A8+A%26B&limit=25',
    )
  })
})
