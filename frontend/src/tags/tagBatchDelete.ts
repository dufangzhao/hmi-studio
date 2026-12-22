import type { ScreenJson } from '../contracts'
import type { CatalogDraft } from './tagDraft'
import { screenReferencesForTag } from './tagRefs'

/** 单个引用查询的最大并发数，避免批量勾选时同时发出无界请求。 */
export const BATCH_REF_CONCURRENCY = 4

export type BatchDeleteBlockerKind = 'permissive' | 'interlock' | 'heartbeat' | 'draft-screen'

export interface BatchDeleteBlocker {
  kind: BatchDeleteBlockerKind
  tagId: string
  message: string
}

export function uniqueExactIds(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/**
 * 删除变量前检查草稿内其余变量的许可/联锁和心跳依赖。
 * 全部按原始编号精确比较，保留首尾空格、大小写和全角字符差异。
 */
export function findTagDependencyBlockers(catalog: CatalogDraft, ids: readonly string[]): BatchDeleteBlocker[] {
  const removed = new Set(uniqueExactIds(ids))
  if (removed.size === 0) return []
  const blockers: BatchDeleteBlocker[] = []
  for (const tag of catalog.tags) {
    if (removed.has(tag.id)) continue
    for (const ref of tag.permissives ?? []) {
      if (!removed.has(ref)) continue
      blockers.push({ kind: 'permissive', tagId: ref, message: `变量 ${tag.id} 的许可条件仍引用 ${ref}` })
    }
    for (const ref of tag.interlocks ?? []) {
      if (!removed.has(ref)) continue
      blockers.push({ kind: 'interlock', tagId: ref, message: `变量 ${tag.id} 的联锁仍引用 ${ref}` })
    }
  }
  for (const device of catalog.devices) {
    const heartbeat = device.modbus?.heartbeat?.tagId
    if (typeof heartbeat === 'string' && removed.has(heartbeat)) {
      blockers.push({ kind: 'heartbeat', tagId: heartbeat, message: `数据源 ${device.id} 的心跳变量仍引用 ${heartbeat}` })
    }
  }
  return blockers
}

/** 当前画面未保存草稿中的绑定也按精确原始编号保护。 */
export function findDraftScreenBlockers(
  draftScreen: ScreenJson | undefined,
  ids: readonly string[],
): BatchDeleteBlocker[] {
  const blockers: BatchDeleteBlocker[] = []
  for (const id of uniqueExactIds(ids)) {
    const refs = screenReferencesForTag(draftScreen, id)
    if (refs.length > 0) {
      blockers.push({ kind: 'draft-screen', tagId: id, message: `变量 ${id} 仍被当前画面引用 ${refs.length} 处` })
    }
  }
  return blockers
}

export function findLocalBatchDeleteBlockers(
  catalog: CatalogDraft,
  draftScreen: ScreenJson | undefined,
  ids: readonly string[],
): BatchDeleteBlocker[] {
  return [...findTagDependencyBlockers(catalog, ids), ...findDraftScreenBlockers(draftScreen, ids)]
}

export function batchDeleteCandidate(catalog: CatalogDraft, ids: readonly string[]): CatalogDraft {
  const removed = new Set(uniqueExactIds(ids))
  if (removed.size === 0 || !catalog.tags.some((tag) => removed.has(tag.id))) return catalog
  return { ...catalog, tags: catalog.tags.filter((tag) => !removed.has(tag.id)) }
}

export function pruneExactSelection(
  selected: ReadonlySet<string>,
  allowed: ReadonlySet<string>,
): ReadonlySet<string> {
  let changed = false
  const next = new Set<string>()
  for (const id of selected) {
    if (allowed.has(id)) next.add(id)
    else changed = true
  }
  return changed ? next : selected
}

export function describeBatchDeleteBlockers(blockers: readonly BatchDeleteBlocker[], limit = 4): string {
  const shown = blockers.slice(0, limit).map((item) => item.message)
  const remaining = blockers.length - shown.length
  return remaining > 0 ? `${shown.join('；')} 等 ${blockers.length} 项依赖` : shown.join('；')
}

/** 有界并发执行异步任务；某个任务失败后不再启动新任务，但已在途任务会等待结算。 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const size = Math.max(1, Math.min(Math.floor(limit) || 1, items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let stopped = false
  const runners = Array.from({ length: size }, async () => {
    while (!stopped) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      try {
        results[index] = await worker(items[index], index)
      } catch (cause) {
        stopped = true
        throw cause
      }
    }
  })
  await Promise.all(runners)
  return results
}
