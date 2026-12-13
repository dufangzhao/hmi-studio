import type { ScreenJson, TagRefsResponse } from '../contracts'

export type ReferenceSource = 'disk' | 'draft'

export interface TagUsageReference {
  screenId: string
  screenTitle: string
  nodeId: string
  widgetId: string
  label: string
  slotKey: string
  source: ReferenceSource
}

function nodeLabel(props: Record<string, unknown>, nodeId: string): string {
  for (const key of ['label', 'name', 'title'] as const) {
    const value = props[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return nodeId
}

/**
 * 当前画面未保存草稿中的绑定。服务端引用只包含磁盘内容，
 * 删除信号或保存前必须把这份草稿引用一起算进去。
 */
export function screenReferencesForTag(screen: ScreenJson | undefined, tagId: string): TagUsageReference[] {
  if (!screen) return []
  const references: TagUsageReference[] = []
  for (const node of screen.nodes) {
    for (const [slotKey, bound] of Object.entries(node.tagBindings)) {
      if (bound !== tagId) continue
      references.push({
        screenId: screen.id,
        screenTitle: screen.title,
        nodeId: node.id,
        widgetId: node.widgetId,
        label: nodeLabel(node.props ?? {}, node.id),
        slotKey,
        source: 'draft',
      })
    }
  }
  return references
}

function referenceKey(reference: TagUsageReference): string {
  return `${reference.screenId}\u0000${reference.nodeId}\u0000${reference.slotKey}`
}

/** 合并服务端引用与当前画面草稿引用；同一节点槽位只保留一条，并标记为草稿来源。 */
export function mergeTagReferences(
  server: TagRefsResponse | null,
  draft: readonly TagUsageReference[],
): TagUsageReference[] {
  const merged = new Map<string, TagUsageReference>()
  for (const reference of server?.nodeRefs ?? []) {
    const item: TagUsageReference = { ...reference, source: 'disk' }
    merged.set(referenceKey(item), item)
  }
  for (const reference of draft) {
    merged.set(referenceKey(reference), { ...reference, source: 'draft' })
  }
  return [...merged.values()].sort((left, right) =>
    left.screenTitle.localeCompare(right.screenTitle, 'zh-Hans-CN') ||
    left.nodeId.localeCompare(right.nodeId, 'en', { numeric: true }))
}

export function referencesByScreen(references: readonly TagUsageReference[]): { screenId: string; screenTitle: string; items: TagUsageReference[] }[] {
  const groups = new Map<string, { screenId: string; screenTitle: string; items: TagUsageReference[] }>()
  for (const reference of references) {
    const key = reference.screenId
    const group = groups.get(key)
    if (group) group.items.push(reference)
    else groups.set(key, { screenId: reference.screenId, screenTitle: reference.screenTitle, items: [reference] })
  }
  return [...groups.values()]
}

export function isTagInUse(server: TagRefsResponse | null, draft: readonly TagUsageReference[]): boolean {
  return (server?.nodeRefs.length ?? 0) > 0 || draft.length > 0
}

export function describeReferenceSource(source: ReferenceSource): string {
  return source === 'draft' ? '当前画面（未保存）' : '磁盘画面'
}
