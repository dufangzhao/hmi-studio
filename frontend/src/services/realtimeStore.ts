import { useMemo, useSyncExternalStore } from 'react'
import type { AlarmEvent, DataSourceMode, TagRuntimeValue, TopologyState, WsServerFrame } from '../contracts'
import { isQualityReliable } from '../core/quality'
import { invalidateAlarmHistory } from './alarmHistoryRevision'
import type { ConnectionStatus, WsClient } from './wsClient'

type Listener = () => void

function subscribeKey(map: Map<string, Set<Listener>>, key: string, listener: Listener): () => void {
  const listeners = map.get(key) ?? new Set<Listener>()
  listeners.add(listener)
  map.set(key, listeners)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) map.delete(key)
  }
}

function sameValue(left: TagRuntimeValue | undefined, right: TagRuntimeValue): boolean {
  return left?.value === right.value && left.quality === right.quality && left.tsMs === right.tsMs &&
    left.continuityId === right.continuityId
}

// A local break (disconnect, removal or an invalid legacy frame) can also be hidden by React batching.
const localSegment = Symbol()
type StoredTag = TagRuntimeValue & { [localSegment]?: symbol }

export function trendSegment(value: StoredTag | undefined) {
  return value?.[localSegment] ?? value?.continuityId
}

/** 报警按 `id` 去重：`alarm_event` 是增改语义，同一条状态迁移只保留最新一份。 */
function sameAlarm(left: AlarmEvent, right: AlarmEvent): boolean {
  return left.id === right.id && left.tagId === right.tagId && left.ruleType === right.ruleType &&
    left.raisedAtMs === right.raisedAtMs && left.threshold === right.threshold && left.ackedBy === right.ackedBy &&
    left.state === right.state && left.ackedAtMs === right.ackedAtMs &&
    left.returnedAtMs === right.returnedAtMs && left.message === right.message &&
    left.priority === right.priority && left.triggerValue === right.triggerValue
}

const EMPTY_ALARMS: readonly AlarmEvent[] = Object.freeze([])

export class RealtimeStore {
  private readonly tags = new Map<string, StoredTag>()
  private readonly topologyByScreen = new Map<string, TopologyState>()
  private readonly tagListeners = new Map<string, Set<Listener>>()
  private readonly topologyListeners = new Map<string, Set<Listener>>()
  private readonly connectionListeners = new Set<Listener>()
  private readonly alarmListeners = new Set<Listener>()
  private activeScreenId: string | null = null
  private alarms: readonly AlarmEvent[] = EMPTY_ALARMS
  private status: ConnectionStatus = 'disconnected'
  private sourceMode?: DataSourceMode

  getTag(tagId: string): TagRuntimeValue | undefined { return this.tags.get(tagId) }
  getTopology(screenId: string): TopologyState | undefined { return this.topologyByScreen.get(screenId) }
  /** 兼容主画面拓扑快捷访问：返回当前主订阅画面的拓扑状态。 */
  get topology(): TopologyState | undefined {
    return this.activeScreenId ? this.topologyByScreen.get(this.activeScreenId) : undefined
  }
  getConnectionStatus = (): ConnectionStatus => this.status
  /** 当前活动报警表（`state !== 'cleared'`），引用稳定，仅在真正变化时更换。 */
  getAlarms = (): readonly AlarmEvent[] => this.alarms
  getAlarm(id: number): AlarmEvent | undefined {
    return this.alarms.find((alarm) => alarm.id === id)
  }

  setTopology(topology: TopologyState): void {
    this.topologyByScreen.set(topology.screenId, topology)
    this.topologyListeners.get(topology.screenId)?.forEach((listener) => listener())
  }

  clearTopology(screenId: string): void {
    if (this.topologyByScreen.delete(screenId)) {
      this.topologyListeners.get(screenId)?.forEach((listener) => listener())
    }
  }

  /** 会话失效、登出或失去读取权限时清空本地活动报警缓存，避免界面残留过期计数或条目。 */
  clearAlarms = (): void => {
    if (this.alarms.length === 0) return
    this.alarms = EMPTY_ALARMS
    this.alarmListeners.forEach((listener) => listener())
  }

  subscribeTags(tagIds: Iterable<string>, listener: Listener): () => void {
    const disposers = Array.from(new Set(tagIds), (id) => subscribeKey(this.tagListeners, id, listener))
    return () => disposers.forEach((dispose) => dispose())
  }

  subscribeTopology(screenId: string, listener: Listener): () => void {
    return subscribeKey(this.topologyListeners, screenId, listener)
  }

  subscribeConnection = (listener: Listener): (() => void) => {
    this.connectionListeners.add(listener)
    return () => { this.connectionListeners.delete(listener) }
  }

  subscribeAlarms = (listener: Listener): (() => void) => {
    this.alarmListeners.add(listener)
    return () => { this.alarmListeners.delete(listener) }
  }

  applyFrame = (frame: WsServerFrame): void => {
    switch (frame.type) {
      case 'tag_snapshot':
        if (this.sourceMode && frame.payload.dataSourceMode && this.sourceMode !== frame.payload.dataSourceMode) {
          for (const id of this.topologyByScreen.keys()) this.clearTopology(id)
          this.applyTags([], true)
        }
        this.sourceMode = frame.payload.dataSourceMode
        this.applyTags(Object.values(frame.payload.values), true)
        break
      case 'tag_delta':
        this.applyTags(frame.payload.changes, false)
        break
      case 'topology_state':
        this.setTopology(frame.payload)
        break
      case 'alarm_snapshot':
        this.replaceAlarms(frame.payload.alarms)
        break
      case 'alarm_event':
        this.upsertAlarm(frame.payload.event, frame.payload.alarm)
        break
    }
  }

  setConnectionStatus = (status: ConnectionStatus): void => {
    if (this.status === status) return
    this.status = status
    if (status !== 'connected') {
      this.sourceMode = undefined
      const screens = [...this.topologyByScreen.keys()]
      this.topologyByScreen.clear()
      this.applyTags([], true)
      for (const screen of screens) this.topologyListeners.get(screen)?.forEach((listener) => listener())
    }
    this.connectionListeners.forEach((listener) => listener())
  }

  bind(client: WsClient): () => void {
    this.setConnectionStatus(client.connectionStatus)
    const frames = client.onFrame(this.applyFrame)
    const status = client.onConnectionStatus(this.setConnectionStatus)
    const screen = client.onScreenSubscription((id) => {
      this.activeScreenId = id
      this.clearTopology(id)
    })
    const auxUnsub = client.onAuxUnsubscribe((id) => {
      this.clearTopology(id)
    })
    return () => {
      frames()
      status()
      screen()
      auxUnsub()
      this.activeScreenId = null
      this.setConnectionStatus('disconnected')
    }
  }

  /** `alarm_snapshot` 是整体替换语义：服务端权威快照覆盖本地活动报警表。 */
  private replaceAlarms(next: readonly AlarmEvent[]): void {
    const active = next.filter((alarm) => alarm.state !== 'cleared')
    const same = active.length === this.alarms.length &&
      active.every((alarm, index) => sameAlarm(alarm, this.alarms[index]))
    if (same) return
    this.alarms = active.length === 0 ? EMPTY_ALARMS : active
    this.alarmListeners.forEach((listener) => listener())
  }

  /** `alarm_event`：`raised`/`updated` 按 `id` 增改，`cleared` 从活动表移除。 */
  private upsertAlarm(kind: 'raised' | 'updated' | 'cleared', alarm: AlarmEvent): void {
    const existing = this.alarms.findIndex((item) => item.id === alarm.id)
    const cleared = kind === 'cleared' || alarm.state === 'cleared'
    if (cleared) {
      if (existing < 0) return
      this.alarms = this.alarms.filter((item) => item.id !== alarm.id)
      if (this.alarms.length === 0) this.alarms = EMPTY_ALARMS
      this.alarmListeners.forEach((listener) => listener())
      return
    }
    if (existing >= 0) {
      if (sameAlarm(this.alarms[existing], alarm)) return
      this.alarms = this.alarms.map((item) => item.id === alarm.id ? alarm : item)
    } else {
      // The initial snapshot is newest first. A capped panel must also show newly raised alarms.
      this.alarms = [alarm, ...this.alarms].sort((a, b) => b.raisedAtMs - a.raisedAtMs || b.id - a.id)
    }
    this.alarmListeners.forEach((listener) => listener())
  }

  private applyTags(values: readonly TagRuntimeValue[], replace: boolean): void {
    const changed = new Set<string>()
    if (replace) {
      const snapshotIds = new Set(values.map(({ id }) => id))
      for (const id of this.tags.keys()) {
        if (snapshotIds.has(id)) continue
        this.tags.delete(id)
        changed.add(id)
      }
    }
    for (const value of values) {
      const previous = this.tags.get(value.id)
      if (sameValue(previous, value)) continue
      if (isQualityReliable(value.quality) && typeof value.value === 'number' && Number.isFinite(value.value)) {
        const segment = previous?.continuityId === value.continuityId ? previous?.[localSegment] : undefined
        this.tags.set(value.id, { ...value, [localSegment]: segment ?? Symbol() })
      } else {
        this.tags.set(value.id, value)
      }
      changed.add(value.id)
    }
    const listeners = new Set<Listener>()
    for (const id of changed) this.tagListeners.get(id)?.forEach((listener) => listeners.add(listener))
    listeners.forEach((listener) => listener())
  }
}

export const realtimeStore = new RealtimeStore()
// A different client may have acknowledged or cleared an event.
realtimeStore.subscribeAlarms(invalidateAlarmHistory)

export function useTagValues(
  bindings: Readonly<Record<string, string>>,
  store = realtimeStore,
): Record<string, TagRuntimeValue | undefined> {
  const selector = useMemo(() => {
    const entries = Object.entries(bindings)
    let previous: Record<string, TagRuntimeValue | undefined> | undefined
    return {
      subscribe: (listener: Listener) => store.subscribeTags(entries.map(([, id]) => id), listener),
      snapshot: () => {
        if (previous && entries.every(([slot, id]) => previous?.[slot] === store.getTag(id))) return previous
        previous = Object.fromEntries(entries.map(([slot, id]) => [slot, store.getTag(id)]))
        return previous
      },
    }
  }, [bindings, store])
  return useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
}

export function useConnectionStatus(store = realtimeStore): ConnectionStatus {
  return useSyncExternalStore(store.subscribeConnection, store.getConnectionStatus, store.getConnectionStatus)
}

/** 订阅当前活动报警表（已按 `id` 去重，`cleared` 自动移除）。 */
export function useActiveAlarms(store = realtimeStore): readonly AlarmEvent[] {
  return useSyncExternalStore(store.subscribeAlarms, store.getAlarms, store.getAlarms)
}

/** 按画面编号订阅指定画面的实时拓扑状态（支持主画面与弹窗辅助画面）。 */
export function useScreenTopology(screenId: string | null, store = realtimeStore): TopologyState | undefined {
  const selector = useMemo(() => ({
    subscribe: (listener: Listener) => screenId ? store.subscribeTopology(screenId, listener) : () => {},
    snapshot: () => (screenId ? store.getTopology(screenId) : undefined),
  }), [screenId, store])
  return useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
}
