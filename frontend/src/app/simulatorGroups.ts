import type { ControlCatalog, DeviceDefinition, TagDefinition } from '../contracts'

export const UNGROUPED_LABEL = '未分组'
export const ALL_GROUPS_LABEL = '全部分组'

export type GroupSelection =
  | { kind: 'all' }
  | { kind: 'ungrouped' }
  | { kind: 'group'; name: string }

export interface TagGroupBucket {
  /** 原始分组字符串，严格不做裁切或改写，用于精确匹配与完整展示。 */
  name: string
  total: number
  matched: number
}

export interface TagGroupsSummary {
  totalTags: number
  matchedAllCount: number
  ungroupedTotal: number
  ungroupedMatched: number
  groups: readonly TagGroupBucket[]
  groupSet: ReadonlySet<string>
  hasNamedGroupCollidingWithUngroupedLabel: boolean
}

export interface GroupPickerItem {
  key: string
  selection: GroupSelection
  label: string
  rawName?: string
  total: number
  matched: number
  hint?: string
}

export interface PausedSourceInfo {
  id: string
  protocol: DeviceDefinition['protocol']
  usesIndependentSim: boolean
}

export function isUngroupedTag(tag: Pick<TagDefinition, 'group'>): boolean {
  return typeof tag.group !== 'string' || tag.group.trim().length === 0
}

/**
 * 将带 `/` 的长分组路径拆成「父路径（含尾斜杠）+ 末级名」，保证 `prefix + leaf === rawName`。
 * 仅用于视觉层次与窄宽优先保留末级区分段，不改动原始分组名。
 */
export function splitGroupPath(rawName: string): { prefix: string; leaf: string } {
  const lastSlash = rawName.lastIndexOf('/')
  if (lastSlash <= 0 || lastSlash >= rawName.length - 1) {
    return { prefix: '', leaf: rawName }
  }
  return {
    prefix: rawName.slice(0, lastSlash + 1),
    leaf: rawName.slice(lastSlash + 1),
  }
}

export function normalizeQuery(query: string): string {
  return query.trim().toLowerCase()
}

export function matchesTagQuery(tag: TagDefinition, normalizedNeedle: string): boolean {
  if (!normalizedNeedle) return true
  if (tag.id.toLowerCase().includes(normalizedNeedle)) return true
  if (tag.name.toLowerCase().includes(normalizedNeedle)) return true
  if (isUngroupedTag(tag)) {
    return UNGROUPED_LABEL.includes(normalizedNeedle)
  }
  return tag.group!.toLowerCase().includes(normalizedNeedle)
}

export function matchesGroupSelection(tag: TagDefinition, selection: GroupSelection): boolean {
  if (selection.kind === 'all') return true
  if (selection.kind === 'ungrouped') return isUngroupedTag(tag)
  return !isUngroupedTag(tag) && tag.group === selection.name
}

export function isSameGroupSelection(left: GroupSelection, right: GroupSelection): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind === 'group' && right.kind === 'group') return left.name === right.name
  return true
}

export function buildTagGroupsSummary(tags: readonly TagDefinition[], query: string): TagGroupsSummary {
  const needle = normalizeQuery(query)
  const buckets = new Map<string, { total: number; matched: number }>()
  let matchedAllCount = 0
  let ungroupedTotal = 0
  let ungroupedMatched = 0

  for (const tag of tags) {
    const matched = matchesTagQuery(tag, needle)
    if (matched) matchedAllCount += 1

    if (isUngroupedTag(tag)) {
      ungroupedTotal += 1
      if (matched) ungroupedMatched += 1
      continue
    }

    const rawGroup = tag.group!
    const existing = buckets.get(rawGroup)
    if (existing) {
      existing.total += 1
      if (matched) existing.matched += 1
    } else {
      buckets.set(rawGroup, { total: 1, matched: matched ? 1 : 0 })
    }
  }

  const groups: TagGroupBucket[] = Array.from(buckets.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, counts]) => ({ name, total: counts.total, matched: counts.matched }))

  const groupSet = new Set(groups.map((item) => item.name))

  return {
    totalTags: tags.length,
    matchedAllCount,
    ungroupedTotal,
    ungroupedMatched,
    groups,
    groupSet,
    hasNamedGroupCollidingWithUngroupedLabel: groupSet.has(UNGROUPED_LABEL),
  }
}

/** 当工程点表重新加载导致当前选中分组消失（或已无未分组变量）时，自动回退到全部分组。 */
export function resolveEffectiveGroup(
  selection: GroupSelection,
  summary: Pick<TagGroupsSummary, 'groupSet' | 'ungroupedTotal'>,
): GroupSelection {
  if (selection.kind === 'group' && !summary.groupSet.has(selection.name)) {
    return { kind: 'all' }
  }
  if (selection.kind === 'ungrouped' && summary.ungroupedTotal === 0) {
    return { kind: 'all' }
  }
  return selection
}

export function buildGroupPickerItems(summary: TagGroupsSummary, groupQuery: string): GroupPickerItem[] {
  const needle = normalizeQuery(groupQuery)
  const items: GroupPickerItem[] = []

  if (!needle || '全部'.includes(needle) || ALL_GROUPS_LABEL.toLowerCase().includes(needle)) {
    items.push({
      key: 'all',
      selection: { kind: 'all' },
      label: ALL_GROUPS_LABEL,
      total: summary.totalTags,
      matched: summary.matchedAllCount,
    })
  }

  for (const bucket of summary.groups) {
    if (!needle || bucket.name.toLowerCase().includes(needle)) {
      items.push({
        key: `group:${bucket.name}`,
        selection: { kind: 'group', name: bucket.name },
        label: bucket.name,
        rawName: bucket.name,
        total: bucket.total,
        matched: bucket.matched,
      })
    }
  }

  if (summary.ungroupedTotal > 0 && (!needle || UNGROUPED_LABEL.includes(needle))) {
    items.push({
      key: 'ungrouped',
      selection: { kind: 'ungrouped' },
      label: UNGROUPED_LABEL,
      total: summary.ungroupedTotal,
      matched: summary.ungroupedMatched,
      hint: summary.hasNamedGroupCollidingWithUngroupedLabel ? '无分组属性' : undefined,
    })
  }

  return items
}

export function isProtectedSimulationTag(tag: TagDefinition, controlCatalog?: ControlCatalog): boolean {
  return tag.access !== 'ro' && Boolean(
    tag.minWriteRole ||
    tag.permissives?.length ||
    tag.interlocks?.length ||
    controlCatalog?.screenBlocks.has(tag.id) ||
    controlCatalog?.entryProtectedCommands?.has(tag.id) ||
    controlCatalog?.verified === false,
  )
}

export function summarizePausedSources(
  controlCatalog: ControlCatalog | undefined,
  rows: readonly TagDefinition[],
  simulationValues?: Record<string, number | boolean | string>,
): PausedSourceInfo[] {
  if (!controlCatalog?.devices.length || rows.length === 0) return []
  const result: PausedSourceInfo[] = []
  for (const device of controlCatalog.devices) {
    if (device.enabled) continue
    let hasRow = false
    let usesIndependentSim = false
    for (const tag of rows) {
      if (tag.deviceId !== device.id) continue
      hasRow = true
      if (simulationValues && Object.hasOwn(simulationValues, tag.id)) {
        usesIndependentSim = true
        break
      }
    }
    if (hasRow) {
      result.push({ id: device.id, protocol: device.protocol, usesIndependentSim })
    }
  }
  return result
}

export function describePausedSourcesSummary(paused: readonly PausedSourceInfo[]): string {
  const independentCount = paused.filter((item) => item.usesIndependentSim).length
  if (independentCount === paused.length) return '离线模拟使用独立的仿真数据'
  if (independentCount === 0) return '读数不会波动'
  return '部分使用独立仿真数据，其余读数不波动'
}

export function protocolShortLabel(protocol: DeviceDefinition['protocol']): string {
  switch (protocol) {
    case 'simulator': return '仿真'
    case 's7': return 'S7'
    case 'modbus-tcp': return 'Modbus TCP'
    case 'modbus-rtu': return 'Modbus RTU'
    case 'beckhoff-ads': return 'ADS'
  }
}
