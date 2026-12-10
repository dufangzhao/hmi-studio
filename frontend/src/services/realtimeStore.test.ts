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
