import { expect, it } from 'vitest'
import type { AlarmEvent, ScreenJson } from '../contracts'
import { matchesLocation, matchesOccurrence, traceLimit, traceRange, traceSteps } from './alarmTraceModel'

const event: AlarmEvent = {
  id: 71, tagId: ' TR01.OilTemp ', ruleType: 'h', raisedAtMs: 1_000_000,
  state: 'returned_unack', priority: 'medium', triggerValue: 82, threshold: 80, message: null,
  returnedAtMs: 1_050_000,
}

it('centers historical windows on the occurrence, not the current time', () => {
  expect(traceRange(event, '30s', 9_000_000)).toEqual({ fromMs: 970_000, toMs: 1_030_000 })
  expect(traceRange(event, '5m', 9_000_000)).toEqual({ fromMs: 700_000, toMs: 1_300_000 })
  expect(traceRange(event, '30m', 9_000_000)).toEqual({ fromMs: -800_000, toMs: 2_800_000 })
})

it('orders recovery before late acknowledgement and includes both in the full range', () => {
  expect(traceRange(event, 'event', 9_000_000).toMs).toBe(1_080_000)
  const late = { ...event, ackedAtMs: 1_090_000 }
  expect(traceSteps(late).map(s => s.kind)).toEqual(['raised', 'return', 'ack'])
  expect(traceRange(late, 'event', 9_000_000).toMs).toBe(1_120_000)
  expect(traceRange({ ...event, returnedAtMs: null }, 'event', 9_000_000).toMs).toBe(9_030_000)
})

it('retains the threshold that actually triggered and distinguishes successive events', () => {
  expect(traceLimit(event)).toEqual({ enabled: true, h: 80 })
  expect(traceLimit({ ...event, ruleType: 'l', threshold: 0 })).toEqual({ enabled: true, l: 0 })
  expect(traceLimit({ ...event, ruleType: 'di_state', threshold: null })).toBeNull()
  expect(matchesOccurrence(event, { ...event, state: 'cleared' })).toBe(true)
  for (const change of [{ id: 70 }, { tagId: event.tagId.trim() }, { raisedAtMs: 123 }, { ruleType: 'hh' }])
    expect(matchesOccurrence(event, { ...event, ...change })).toBe(false)
})

it('requires the same current screen, widget, node, slot and unmodified tag identifier before highlighting', () => {
  const target = { screenId: 'plant', screenTitle: '主变', nodeId: 'one', widgetId: 'bar-gauge',
    tagId: event.tagId, label: '油温', slotKey: 'value' }
  const page: ScreenJson = { schemaVersion: '1.0', id: 'plant', title: '主变', revision: 2,
    canvas: { width: 500, height: 500, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [{ id: 'one', widgetId: 'bar-gauge', x: 55, y: 55, width: 120, height: 38, props: {},
      tagBindings: { value: event.tagId } }], edges: [] }
  expect(matchesLocation(page, target)).toBe(true)
  for (const change of [{ screenId: 'new' }, { nodeId: 'new' }, { widgetId: 'push-button' },
    { tagId: event.tagId.trim() }, { slotKey: 'status' }])
    expect(matchesLocation(page, { ...target, ...change })).toBe(false)
})
