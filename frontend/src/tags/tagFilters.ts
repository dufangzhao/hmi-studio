import type { TagAccess, TagDataType } from '../contracts'
import { describeAddress } from './tagAddress'
import type { EditableDevice, EditableTag } from './tagDraft'
import { accessLabel } from './tagDraft'
import { tagTypeHint, tagTypeLabel } from './tagType'

export interface TagFilterState {
  query: string
  deviceId: string
  group: string
  dataType: '' | TagDataType
  access: '' | TagAccess
  history: '' | 'on' | 'off'
  alarm: '' | 'on' | 'off'
  changedOnly: boolean
}

export const EMPTY_TAG_FILTERS: TagFilterState = {
  query: '',
  deviceId: '',
  group: '',
  dataType: '',
  access: '',
  history: '',
  alarm: '',
  changedOnly: false,
}

export function hasActiveFilters(filters: TagFilterState): boolean {
  return Boolean(filters.query.trim()) || Boolean(filters.deviceId) || Boolean(filters.group) ||
    Boolean(filters.dataType) || Boolean(filters.access) || Boolean(filters.history) ||
    Boolean(filters.alarm) || filters.changedOnly
}

export function filterTags(
  tags: readonly EditableTag[],
  filters: TagFilterState,
  changedIds: ReadonlySet<string> = new Set(),
): EditableTag[] {
  const query = filters.query.trim().toLowerCase()
  return tags.filter((tag) => {
    if (filters.deviceId && tag.deviceId !== filters.deviceId) return false
    if (filters.group && (tag.group ?? '') !== filters.group) return false
    if (filters.dataType && tag.dataType !== filters.dataType) return false
    if (filters.access && tag.access !== filters.access) return false
    const historyOn = tag.history?.enabled === true
    if (filters.history === 'on' && !historyOn) return false
    if (filters.history === 'off' && historyOn) return false
    const alarmOn = tag.alarm?.enabled === true
    if (filters.alarm === 'on' && !alarmOn) return false
    if (filters.alarm === 'off' && alarmOn) return false
    if (filters.changedOnly && !changedIds.has(tag.id)) return false
    if (!query) return true
    const haystack = [
      tag.id, tag.name, tag.group ?? '', tag.deviceId, tag.unit ?? '', tag.format ?? '',
      `${tagTypeLabel(tag.dataType)} ${tagTypeHint(tag.dataType)}`, accessLabel(tag.access), describeAddress(tag.address),
    ].join('\n').toLowerCase()
    return haystack.includes(query)
  })
}

export type TagSortKey = 'id' | 'name' | 'group' | 'device' | 'dataType' | 'access'

export interface TagSort {
  key: TagSortKey
  direction: 'asc' | 'desc'
}

export const DEFAULT_TAG_SORT: TagSort = { key: 'id', direction: 'asc' }

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

function sortValue(tag: EditableTag, key: TagSortKey, devices: ReadonlyMap<string, EditableDevice>): string {
  switch (key) {
    case 'id': return tag.id
    case 'name': return tag.name
    case 'group': return tag.group ?? ''
    case 'device': return devices.get(tag.deviceId)?.id ?? tag.deviceId
    case 'dataType': return tag.dataType
    case 'access': return tag.access
  }
}

export function sortTags(
  tags: readonly EditableTag[],
  sort: TagSort,
  devices: readonly EditableDevice[] = [],
): EditableTag[] {
  const deviceMap = new Map(devices.map((device) => [device.id, device]))
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...tags].sort((left, right) => {
    const result = collator.compare(sortValue(left, sort.key, deviceMap), sortValue(right, sort.key, deviceMap))
    if (result !== 0) return result * factor
    return collator.compare(left.id, right.id) * factor
  })
}

export interface PageSlice<T> {
  items: T[]
  page: number
  pageCount: number
  total: number
  start: number
  end: number
}

/** 分页只改变视图；保存始终提交完整草稿。 */
export function paginate<T>(items: readonly T[], page: number, pageSize: number): PageSlice<T> {
  const size = Math.max(1, Math.floor(pageSize))
  const total = items.length
  const pageCount = Math.max(1, Math.ceil(total / size))
  const safePage = Math.min(Math.max(1, Math.floor(page)), pageCount)
  const start = total === 0 ? 0 : (safePage - 1) * size + 1
  const end = Math.min(total, safePage * size)
  return {
    items: items.slice((safePage - 1) * size, safePage * size),
    page: safePage,
    pageCount,
    total,
    start,
    end,
  }
}

export interface GroupOption {
  group: string
  count: number
}

export function groupOptions(tags: readonly EditableTag[]): GroupOption[] {
  const counts = new Map<string, number>()
  for (const tag of tags) {
    const group = tag.group ?? ''
    if (!group) continue
    counts.set(group, (counts.get(group) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([group, count]) => ({ group, count }))
    .sort((left, right) => collator.compare(left.group, right.group))
}

export interface DeviceOption {
  id: string
  count: number
}

export function deviceOptions(devices: readonly EditableDevice[], tags: readonly EditableTag[]): DeviceOption[] {
  const counts = new Map<string, number>()
  for (const tag of tags) counts.set(tag.deviceId, (counts.get(tag.deviceId) ?? 0) + 1)
  return [...devices]
    .map((device) => ({ id: device.id, count: counts.get(device.id) ?? 0 }))
    .sort((left, right) => collator.compare(left.id, right.id))
}

export function changedIdSet(changedTags: readonly EditableTag[]): ReadonlySet<string> {
  return new Set(changedTags.map((tag) => tag.id))
}

export const PAGE_SIZES = [25, 50, 100, 200] as const
export type PageSize = (typeof PAGE_SIZES)[number]
