import { useSyncExternalStore } from 'react'
import type { TagDefinition } from '../contracts'

interface FreshnessEntry {
  verified: boolean
  listeners: Set<() => void>
}

const freshnessByMap = new WeakMap<ReadonlyMap<string, TagDefinition>, FreshnessEntry>()

function getOrCreateEntry(map: ReadonlyMap<string, TagDefinition>): FreshnessEntry {
  let entry = freshnessByMap.get(map)
  if (!entry) {
    entry = { verified: true, listeners: new Set() }
    freshnessByMap.set(map, entry)
  }
  return entry
}

/**
 * 标记指定 `tagsMap` 快照的工程单位（如 V / kV）是否已完成当前点表版本与重连核验。
 *
 * - 仅对显式标记为 `false` 的会话快照失效；独立单测或直接构造的普通 `Map` 默认视为已核验；
 * - 标记变更时同步通知订阅者（如 `Synchroscope`），在不清空旧变量列表和编辑草稿、也不改变 `tagsMap`
 *   引用的前提下，立刻将同期表退化为保守未知态。
 */
export function setTagsMapUnitsVerified(
  map: ReadonlyMap<string, TagDefinition>,
  verified: boolean,
): void {
  const entry = getOrCreateEntry(map)
  if (entry.verified === verified) return
  entry.verified = verified
  for (const listener of [...entry.listeners]) listener()
}

/** 返回该 `tagsMap` 快照的工程单位是否可用于同期换算（未显式置失效时默认 `true`）。 */
export function isTagsMapUnitsVerified(
  map: ReadonlyMap<string, TagDefinition> | undefined,
): boolean {
  if (map === undefined) return true
  return freshnessByMap.get(map)?.verified !== false
}

/** 订阅指定 `tagsMap` 快照的单位核验状态变化。 */
export function subscribeTagsMapUnitsVerified(
  map: ReadonlyMap<string, TagDefinition> | undefined,
  listener: () => void,
): () => void {
  if (map === undefined) return () => {}
  const entry = getOrCreateEntry(map)
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
  }
}

/** React Hook：同步读取并订阅 `tagsMap` 快照的单位核验新鲜度（兼容 SSR 与真实 DOM）。 */
export function useTagsMapUnitsVerified(
  map: ReadonlyMap<string, TagDefinition> | undefined,
): boolean {
  return useSyncExternalStore(
    (listener) => subscribeTagsMapUnitsVerified(map, listener),
    () => isTagsMapUnitsVerified(map),
    () => isTagsMapUnitsVerified(map),
  )
}
