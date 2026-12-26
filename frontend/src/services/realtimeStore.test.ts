import { afterEach, expect, it, vi } from 'vitest'
import type { TagRuntimeValue, WsServerFrame } from '../contracts'
import { RealtimeStore } from './realtimeStore'
import { WsClient } from './wsClient'

class FakeSocket {
  static OPEN = 1
  static sockets: FakeSocket[] = []
  readyState = 0
  onopen = () => {}
  onclose = () => {}
  onmessage = (_event: { data: string }) => {}
  send = vi.fn()

  constructor(readonly url: string) {
    FakeSocket.sockets.push(this)
  }
  open() { this.readyState = FakeSocket.OPEN; this.onopen() }
  close() { this.readyState = 3; this.onclose() }
  frame(value: unknown) { this.onmessage({ data: JSON.stringify(value) }) }
}

const value: TagRuntimeValue = { id: 'N1.status', value: false, quality: 'simulated', tsMs: 1 }

afterEach(() => {
  FakeSocket.sockets = []
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('drops simulated readings and both main and popup topology before accepting field data', () => {
  const store = new RealtimeStore()
  store.applyFrame({ type: 'tag_snapshot', tsMs: 1, payload: { dataSourceMode: 'simulator', values: { [value.id]: value } } })
  for (const screenId of ['main', 'popup']) {
    store.setTopology({ screenId, nodes: { breaker: 'energized' }, ports: {}, edges: {} })
  }
  store.applyFrame({ type: 'tag_snapshot', tsMs: 2, payload: { dataSourceMode: 'live', values: {} } })
  expect(store.getTag(value.id)).toBeUndefined()
  expect(store.getTopology('main')).toBeUndefined()
  expect(store.getTopology('popup')).toBeUndefined()
})

it('notifies only subscribers to changed tags and drops removed values on a snapshot', () => {
  const store = new RealtimeStore()
  const listener = vi.fn()
  const unrelated = vi.fn()
  store.subscribeTags([value.id, 'N2.status'], listener)
  store.subscribeTags(['unrelated'], unrelated)
  const second = { ...value, id: 'N2.status' }

  store.applyFrame({ type: 'tag_snapshot', tsMs: 1, payload: { values: { [value.id]: value } } })
  store.applyFrame({ type: 'tag_delta', tsMs: 2, payload: { changes: [{ ...value, value: true }, second] } })
  expect(listener).toHaveBeenCalledTimes(2)
  expect(unrelated).not.toHaveBeenCalled()
  store.applyFrame({ type: 'tag_snapshot', tsMs: 3, payload: { values: { [second.id]: second } } })
  expect(store.getTag(value.id)).toBeUndefined()
  expect(listener).toHaveBeenCalledTimes(3)
})

it('delivers a continuity-only change to both subscribers once and ignores a duplicate snapshot', () => {
  const store = new RealtimeStore()
  const reading = { id: 'BCDEMO.Temp', value: 25, quality: 'good' as const, tsMs: 100, continuityId: 1 }
  store.applyFrame({ type: 'tag_snapshot', tsMs: 100, payload: { values: { [reading.id]: reading } } })
  const first = vi.fn()
  const second = vi.fn()
  store.subscribeTags([reading.id], first)
  store.subscribeTags([reading.id], second)
  const next = { ...reading, continuityId: 2 }
  store.applyFrame({ type: 'tag_delta', tsMs: 101, payload: { changes: [next] } })
  const delivered = store.getTag(reading.id)
  expect(delivered?.continuityId).toBe(2)
  store.applyFrame({ type: 'tag_snapshot', tsMs: 102, payload: { values: { [reading.id]: { ...next } } } })
  expect(store.getTag(reading.id)).toBe(delivered)
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(1)
})

it('handles server frame payloads, clears stale values on disconnect and resubscribes after backoff', () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  const store = new RealtimeStore()
  const unbind = store.bind(client)
  const frames = vi.fn()
  client.onFrame(frames)
  client.subscribeScreen('power')
  client.connect()
  const first = FakeSocket.sockets[0]
  first.open()
  expect(store.getConnectionStatus()).toBe('connected')
  expect(first.send).toHaveBeenCalledWith('{"type":"subscribe_screen","screenId":"power"}')
  first.frame({ type: 'tag_snapshot', tsMs: 1, payload: { values: { [value.id]: value } } })
  first.frame({ type: 'topology_state', tsMs: 1, payload: { screenId: 'power', nodes: {}, ports: {}, edges: {} } })
  first.frame({ type: 'project_reloaded', tsMs: 1, payload: { scope: 'tags', etag: 'hash' } })
  expect(frames).toHaveBeenCalledTimes(3)
  expect(store.getTag(value.id)).toEqual(value)
  expect(store.getTopology('power')).toBeDefined()
  client.subscribeScreen('other')
  first.frame({ type: 'topology_state', tsMs: 2, payload: { screenId: 'power', nodes: { old: 'energized' }, ports: {}, edges: {} } })
  expect(store.getTopology('power')?.nodes).toEqual({})
  client.subscribeScreen('power')
  expect(store.getTopology('power')).toBeUndefined()
  first.close()
  expect(store.getConnectionStatus()).toBe('reconnecting')
  expect(store.getTag(value.id)).toBeUndefined()
  expect(store.getTopology('power')).toBeUndefined()
  vi.advanceTimersByTime(499)
  expect(FakeSocket.sockets).toHaveLength(1)
  vi.advanceTimersByTime(1)
  FakeSocket.sockets[1].open()
  expect(FakeSocket.sockets[1].send).toHaveBeenCalledWith('{"type":"subscribe_screen","screenId":"power"}')
  client.disconnect()
  unbind()
})

it('deserializes reload diagnostics with and without JSON error coordinates', () => {
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  const onFrame = vi.fn<(frame: WsServerFrame) => void>()
  client.onFrame(onFrame)
  client.connect()
  const file = 'screens/power.json'
  const frame = {
    type: 'project_reload_error',
    tsMs: 1,
    payload: {
      file, message: 'Reload failed',
      diagnostics: [
        { code: 'HMI001', severity: 'error', file, path: '$.nodes', message: 'Invalid JSON', line: 3, column: 12 },
        { code: 'HMI004', severity: 'error', file, path: '/nodes/0/widgetId', message: 'Unknown widget' },
      ],
    },
  } satisfies WsServerFrame

  FakeSocket.sockets[0].frame(frame)
  expect(onFrame).toHaveBeenCalledExactlyOnceWith(frame)
  client.disconnect()
})

it('keeps trying a reachable local HMI when the browser reports offline', () => {
  vi.useFakeTimers()
  const browser = new EventTarget()
  vi.stubGlobal('window', browser)
  vi.stubGlobal('navigator', { onLine: false })
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  client.connect()
  expect(FakeSocket.sockets).toHaveLength(1)
  FakeSocket.sockets[0].open()
  browser.dispatchEvent(new Event('offline'))
  expect(client.connectionStatus).toBe('reconnecting')
  vi.advanceTimersByTime(500)
  expect(FakeSocket.sockets).toHaveLength(2)
  FakeSocket.sockets[1].open()
  expect(client.connectionStatus).toBe('connected')
  client.disconnect()
  vi.runOnlyPendingTimers()
  expect(FakeSocket.sockets).toHaveLength(2)
})

it('invalidates live values immediately when the browser goes offline even before socket close', () => {
  vi.useFakeTimers()
  const browser = new EventTarget()
  const network = { onLine: true }
  vi.stubGlobal('window', browser)
  vi.stubGlobal('navigator', network)
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  const store = new RealtimeStore()
  const unbind = store.bind(client)
  client.connect()
  const old = FakeSocket.sockets[0]
  old.open()
  const frame = { type: 'tag_snapshot', tsMs: 1, payload: { values: { [value.id]: value } } }
  old.frame(frame)
  expect(store.getTag(value.id)).toEqual(value)
  network.onLine = false
  browser.dispatchEvent(new Event('offline'))
  old.frame(frame)
  expect(store.getConnectionStatus()).toBe('reconnecting')
  expect(store.getTag(value.id)).toBeUndefined()
  network.onLine = true
  browser.dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(500)
  expect(FakeSocket.sockets).toHaveLength(2)
  const latest = FakeSocket.sockets[1]
  latest.open()
  expect(store.getTag(value.id)).toBeUndefined()
  latest.frame(frame)
  expect(store.getTag(value.id)).toEqual(value)
  client.disconnect()
  unbind()
})
