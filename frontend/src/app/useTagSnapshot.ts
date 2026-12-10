import { useMemo, useSyncExternalStore } from 'react'
import type { TagRuntimeValue } from '../contracts'
import { realtimeStore } from '../services/realtimeStore'
import type { RealtimeStore } from '../services/realtimeStore'

const SEPARATOR = '\u0000'

/** 按 Tag ID 列表订阅实时值，返回 `id → 最新值` 映射（引用稳定，仅值变化时更新）。 */
export function useTagSnapshot(
  tagIds: readonly string[],
  store: RealtimeStore = realtimeStore,
): Record<string, TagRuntimeValue | undefined> {
  const key = tagIds.join(SEPARATOR)
  const selector = useMemo(() => {
    const ids = key ? key.split(SEPARATOR) : []
    let previous: Record<string, TagRuntimeValue | undefined> | undefined
    return {
      subscribe: (listener: () => void) => store.subscribeTags(ids, listener),
      snapshot: () => {
        if (previous && ids.every((id) => previous?.[id] === store.getTag(id))) return previous
        previous = Object.fromEntries(ids.map((id) => [id, store.getTag(id)]))
        return previous
      },
    }
  }, [key, store])
  return useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
}
