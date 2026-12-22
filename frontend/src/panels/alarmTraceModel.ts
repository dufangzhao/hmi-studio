import type { AlarmEvent, ScreenJson, TagAlarm, TagReference } from '../contracts'

export type AlarmLocation = TagReference & { tagId: string }
export type TraceWindow = '30s' | '5m' | '30m' | 'event'
export const traceWindows = [
  ['30s', '前后 30 秒'], ['5m', '前后 5 分钟'], ['30m', '前后 30 分钟'], ['event', '完整事件'],
] as const

export function traceRange(alarm: AlarmEvent, window: TraceWindow, now: number) {
  const padding = window === '5m' ? 300_000 : window === '30m' ? 1_800_000 : 30_000
  const start = alarm.raisedAtMs
  const end = window === 'event'
    ? Math.max(start, alarm.ackedAtMs ?? start, alarm.returnedAtMs ?? now)
    : start
  return { fromMs: start - padding, toMs: end + padding }
}

// Historical thresholds must come from the occurrence, not today's point catalog.
export function traceLimit(alarm: AlarmEvent): TagAlarm | null {
  if (!['hh', 'h', 'l', 'll'].includes(alarm.ruleType) || !Number.isFinite(alarm.threshold)) return null
  return { enabled: true, [alarm.ruleType]: alarm.threshold }
}

export function traceSteps(alarm: AlarmEvent) {
  return [
    { kind: 'raised', label: '触发', at: alarm.raisedAtMs },
    { kind: 'ack', label: '确认', at: alarm.ackedAtMs },
    { kind: 'return', label: '恢复', at: alarm.returnedAtMs },
  ].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
}

export function matchesOccurrence(a: AlarmEvent, b: AlarmEvent) {
  return a.id === b.id && a.tagId === b.tagId && a.raisedAtMs === b.raisedAtMs && a.ruleType === b.ruleType
}

export function matchesLocation(screen: ScreenJson, location: AlarmLocation) {
  if (screen.id !== location.screenId) return false
  const matches = screen.nodes.filter(n => n.id === location.nodeId)
  return matches.length === 1 && matches[0].widgetId === location.widgetId &&
    matches[0].tagBindings[location.slotKey] === location.tagId
}
