import { useMemo, useSyncExternalStore } from 'react'
import type { TagRuntimeValue, TopologyState, WsServerFrame } from '../contracts'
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
  return left?.value === right.value && left.quality === right.quality && left.tsMs === right.tsMs
}

export class RealtimeStore {
  private readonly tags = new Map<string, TagRuntimeValue>()
  private readonly topology = new Map<string, TopologyState>()
  private readonly tagListeners = new Map<string, Set<Listener>>()
  private readonly topologyListeners = new Map<string, Set<Listener>>()
  private readonly connectionListeners = new Set<Listener>()
  private status: ConnectionStatus = 'disconnected'

  getTag(tagId: string): TagRuntimeValue | undefined { return this.tags.get(tagId) }
  getTopology(screenId: string): TopologyState | undefined { return this.topology.get(screenId) }
  getConnectionStatus = (): ConnectionStatus => this.status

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

  applyFrame = (frame: WsServerFrame): void => {
    switch (frame.type) {
      case 'tag_snapshot':
        this.applyTags(Object.values(frame.payload.values), true)
        break
      case 'tag_delta':
        this.applyTags(frame.payload.changes, false)
        break
      case 'topology_state':
        this.topology.set(frame.payload.screenId, frame.payload)
        this.topologyListeners.get(frame.payload.screenId)?.forEach((listener) => listener())
        break
    }
  }

  setConnectionStatus = (status: ConnectionStatus): void => {
    if (this.status === status) return
    this.status = status
    if (status !== 'connected') {
      const screens = [...this.topology.keys()]
      this.topology.clear()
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
      if (this.topology.delete(id)) this.topologyListeners.get(id)?.forEach((listener) => listener())
    })
    return () => {
      frames()
      status()
      screen()
      this.setConnectionStatus('disconnected')
    }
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
      if (sameValue(this.tags.get(value.id), value)) continue
      this.tags.set(value.id, value)
      changed.add(value.id)
    }
    const listeners = new Set<Listener>()
    for (const id of changed) this.tagListeners.get(id)?.forEach((listener) => listeners.add(listener))
    listeners.forEach((listener) => listener())
  }
}

export const realtimeStore = new RealtimeStore()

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
