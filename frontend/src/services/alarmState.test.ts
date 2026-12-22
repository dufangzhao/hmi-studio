import { afterEach, expect, it, vi } from 'vitest'
import type { AlarmEvent, WsServerFrame } from '../contracts'
import { isAlarmHighPriority, isAlarmUnacknowledged, roleAllows } from '../contracts'
import { latestUrgentAlarm, urgentAlarms } from '../panels/AlarmBanner'
import { RealtimeStore } from './realtimeStore'
import { WsClient } from './wsClient'

class FakeSocket {
  static OPEN = 1
  static sockets: FakeSocket[] = []
  readyState = 0
  onopen = () => {}
  onclose = (_event?: { code?: number }) => {}
  onmessage = (_event: { data: string }) => {}
  send = vi.fn()

  constructor(readonly url: string) { FakeSocket.sockets.push(this) }
  open() { this.readyState = FakeSocket.OPEN; this.onopen() }
  close(code?: number) { this.readyState = 3; this.onclose(code === undefined ? undefined : { code }) }
  frame(value: unknown) { this.onmessage({ data: JSON.stringify(value) }) }
}

const alarm = (over: Partial<AlarmEvent> = {}): AlarmEvent => ({
  id: 1, tagId: 'N1.temp', ruleType: 'hh', priority: 'high', state: 'active_unack',
  raisedAtMs: 1_000, triggerValue: 95.5, message: '温度高限', ...over,
})

afterEach(() => {
  FakeSocket.sockets = []
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('replaces the whole active alarm table on alarm_snapshot and drops cleared rows', () => {
  const store = new RealtimeStore()
  const listener = vi.fn()
  store.subscribeAlarms(listener)

  store.applyFrame({
    type: 'alarm_snapshot', tsMs: 1,
    payload: { alarms: [alarm(), alarm({ id: 2, state: 'cleared' })] },
  })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(store.getAlarms().map(({ id }) => id)).toEqual([1])

  // 快照是权威覆盖：服务端不再返回的报警必须消失。
  store.applyFrame({ type: 'alarm_snapshot', tsMs: 2, payload: { alarms: [] } })
  expect(store.getAlarms()).toEqual([])
  expect(listener).toHaveBeenCalledTimes(2)
})

it('keeps newly raised rows ahead of older rows even when a panel limits its row count', () => {
  const store = new RealtimeStore()
  store.applyFrame({ type: 'alarm_snapshot', tsMs: 1, payload: { alarms: [alarm()] } })
  for (const [id, raisedAtMs] of [[2, 1250], [3, 1200], [4, 1250]]) {
    store.applyFrame({ type: 'alarm_event', tsMs: 2, payload: { event: 'raised', alarm: alarm({ id, raisedAtMs }) } })
  }
  expect(store.getAlarms().map(a => a.id)).toEqual([4, 2, 3, 1])
})

it('upserts alarm_event by id and removes on cleared', () => {
  const store = new RealtimeStore()
  const listener = vi.fn()
  store.subscribeAlarms(listener)

  store.applyFrame({ type: 'alarm_event', tsMs: 1, payload: { event: 'raised', alarm: alarm() } })
  expect(store.getAlarm(1)?.state).toBe('active_unack')

  store.applyFrame({
    type: 'alarm_event', tsMs: 2,
    payload: { event: 'updated', alarm: alarm({ state: 'active_ack', ackedBy: 'operator' }) },
  })
  expect(store.getAlarms()).toHaveLength(1)
  expect(store.getAlarm(1)?.ackedBy).toBe('operator')

  store.applyFrame({ type: 'alarm_event', tsMs: 3, payload: { event: 'cleared', alarm: alarm({ state: 'cleared' }) } })
  expect(store.getAlarms()).toEqual([])
  expect(listener).toHaveBeenCalledTimes(3)
})

it('replaces an identical-looking occurrence on reconnect and never resurrects the old ID', () => {
  const store = new RealtimeStore()
  for (const id of [41, 42]) {
    store.applyFrame({ type: 'alarm_snapshot', tsMs: id, payload: { alarms: [alarm({ id, raisedAtMs: id * 1000 })] } })
    expect(store.getAlarms().map(row => row.id)).toEqual([id])
  }
  store.applyFrame({ type: 'alarm_event', tsMs: 43, payload: { event: 'updated', alarm: alarm({ id: 42, state: 'active_ack' }) } })
  store.applyFrame({ type: 'alarm_event', tsMs: 44, payload: { event: 'cleared', alarm: alarm({ id: 42, state: 'cleared' }) } })
  expect(store.getAlarms()).toHaveLength(0)
})

it('keeps the alarm table stable across frames that change nothing', () => {
  const store = new RealtimeStore()
  store.applyFrame({ type: 'alarm_event', tsMs: 1, payload: { event: 'raised', alarm: alarm() } })
  const snapshot = store.getAlarms()
  const listener = vi.fn()
  store.subscribeAlarms(listener)

  store.applyFrame({ type: 'alarm_event', tsMs: 2, payload: { event: 'updated', alarm: alarm() } })
  expect(listener).not.toHaveBeenCalled()
  expect(store.getAlarms()).toBe(snapshot)
})

it('stops reconnecting on close code 1008 and notifies the shell', () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  const store = new RealtimeStore()
  store.bind(client)
  const expired = vi.fn()
  client.onSessionExpired(expired)
  client.connect()
  FakeSocket.sockets[0].open()

  FakeSocket.sockets[0].close(1008)
  expect(expired).toHaveBeenCalledTimes(1)
  expect(store.getConnectionStatus()).toBe('disconnected')

  vi.advanceTimersByTime(5_000)
  expect(FakeSocket.sockets).toHaveLength(1)
})

it('still retries on ordinary close codes', () => {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  client.connect()
  FakeSocket.sockets[0].open()
  FakeSocket.sockets[0].close(1006)
  vi.advanceTimersByTime(500)
  expect(FakeSocket.sockets).toHaveLength(2)
  client.disconnect()
})

it('classifies alarm priority/state and role ranks like the backend', () => {
  expect(isAlarmUnacknowledged(alarm({ state: 'returned_unack' }))).toBe(true)
  expect(isAlarmUnacknowledged(alarm({ state: 'active_ack' }))).toBe(false)
  expect(isAlarmHighPriority(alarm({ priority: 'critical' }))).toBe(true)
  expect(isAlarmHighPriority(alarm({ priority: 'medium' }))).toBe(false)

  expect(roleAllows('viewer', 'operator')).toBe(false)
  expect(roleAllows('operator', 'operator')).toBe(true)
  expect(roleAllows('engineer', 'operator')).toBe(true)
  expect(roleAllows('admin', 'engineer')).toBe(true)
  expect(roleAllows(null, 'viewer')).toBe(false)
})

it('picks the newest unacknowledged high-priority alarm for the banner', () => {
  const alarms = [
    alarm({ id: 1, raisedAtMs: 10 }),
    alarm({ id: 2, raisedAtMs: 30 }),
    alarm({ id: 3, raisedAtMs: 20, priority: 'medium' }),
    alarm({ id: 4, raisedAtMs: 40, state: 'active_ack' }),
  ]
  expect(latestUrgentAlarm(alarms)?.id).toBe(2)
  expect(urgentAlarms(alarms).map(({ id }) => id)).toEqual([1, 2])
  expect(latestUrgentAlarm([])).toBeNull()
})

it('accepts alarm frames and rejects malformed ones', () => {
  vi.stubGlobal('WebSocket', FakeSocket)
  const client = new WsClient('ws://localhost/ws')
  const frames = vi.fn<(frame: WsServerFrame) => void>()
  client.onFrame(frames)
  client.connect()
  const socket = FakeSocket.sockets[0]

  socket.frame({ type: 'alarm_snapshot', tsMs: 1, payload: { alarms: [alarm()] } })
  socket.frame({ type: 'alarm_event', tsMs: 2, payload: { event: 'raised', alarm: alarm() } })
  socket.frame({ type: 'alarm_snapshot', tsMs: 3, payload: { alarms: 'nope' } })
  socket.frame({ type: 'alarm_event', tsMs: 4, payload: { event: 'raised' } })

  expect(frames).toHaveBeenCalledTimes(2)
  client.disconnect()
})
