import type { TagDefinition, WidgetManifest, WidgetSlot } from '../contracts'
import { resolveWidgetSlot } from '../core/widgetRegistry'
import { tagTypeLabel } from '../tags/tagType'

/** 槽位与点位的合法性：数据类型 + 读写方向双向校验（对齐后端 HMI007/HMI008）。 */
export function isTagCompatible(tag: TagDefinition, slot: WidgetSlot): boolean {
  if (!slot.dataTypes.includes(tag.dataType)) return false
  return slot.direction === 'read' ? tag.access !== 'wo' : tag.access !== 'ro'
}

export function compatibleTags(
  tags: readonly TagDefinition[],
  slot: WidgetSlot,
  query = '',
): TagDefinition[] {
  const needle = query.trim().toLowerCase()
  return tags.filter((tag) => isTagCompatible(tag, slot) && (
    !needle || [tag.id, tag.name, tag.group].some((value) => value?.toLowerCase().includes(needle))
  ))
}

export function slotTypesLabel(slot: WidgetSlot): string {
  return slot.dataTypes.map(tagTypeLabel).join(' / ')
}

/** 节点上已绑定、但不在固定 `tagSlots` 内的动态槽位（如 `temp1..temp6` / `led1..led8`）。 */
export function dynamicBindingKeys(manifest: WidgetManifest, bindings: Record<string, string>): string[] {
  return Object.keys(bindings)
    .filter((key) => !Object.hasOwn(manifest.tagSlots, key))
    .filter((key) => resolveWidgetSlot(manifest, key) !== undefined)
    .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
}

/** 动态槽位模式的可读提示，如 `temp\d+`。 */
export function dynamicSlotPatterns(manifest: WidgetManifest): string[] {
  return Object.keys(manifest.dynamicSlots ?? {})
}
