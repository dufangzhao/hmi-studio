import type { TagDataType, TagDefinition } from '../contracts'

export const TELEMETRY_CARD_MAX_ROWS = 32
export const TELEMETRY_CARD_MAX_DECIMALS = 6
export const TELEMETRY_CARD_DEFAULT_DECIMALS = 1

const NUMERIC_TAG_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>([
  'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64',
])

const ROW_KEY_RE = /^row(?:[1-9]|[12][0-9]|3[0-2])$/

export interface TelemetryCardGroup {
  /** `deviceId + group` 的精确组合键，避免不同数据源的同名分组混在一起。 */
  key: string
  deviceId: string
  group: string
  tags: TagDefinition[]
}

export interface TelemetryCardGroupFill {
  rows: Record<string, unknown>[]
  bindings: Record<string, string>
}

export type TelemetryCardGroupFillResult =
  | ({ ok: true } & TelemetryCardGroupFill)
  | { ok: false; code: 'empty' | 'too_many' | 'duplicate_ids'; message: string }

export function isTelemetryCardRowKey(key: string): boolean {
  return ROW_KEY_RE.test(key)
}

export function telemetryCardGroupKey(deviceId: string, group: string): string {
  return `${deviceId.length}:${deviceId}${group}`
}

function isReadableNumericTag(tag: TagDefinition): boolean {
  return (tag.access === 'ro' || tag.access === 'rw') && NUMERIC_TAG_TYPES.has(tag.dataType)
}

/** 按点表原顺序收集有非空分组、可读且为数值类型的变量，并按 deviceId + group 精确分组。 */
export function groupTelemetryCardTags(tags: readonly TagDefinition[]): TelemetryCardGroup[] {
  const groups = new Map<string, TelemetryCardGroup>()
  for (const tag of tags) {
    if (!isReadableNumericTag(tag)) continue
    if (typeof tag.group !== 'string' || tag.group.trim() === '') continue
    const deviceId = typeof tag.deviceId === 'string' ? tag.deviceId : ''
    const key = telemetryCardGroupKey(deviceId, tag.group)
    const existing = groups.get(key)
    if (existing) {
      existing.tags.push(tag)
      continue
    }
    groups.set(key, { key, deviceId, group: tag.group, tags: [tag] })
  }
  return [...groups.values()]
}

/** 从点表显示格式提取小数位（0、0.0、0.00、F2、N2 等），最多 6 位，缺省或复杂格式默认 1 位。 */
export function telemetryCardDecimalsFromFormat(format: string | undefined): number {
  if (typeof format !== 'string') return TELEMETRY_CARD_DEFAULT_DECIMALS
  const text = format.trim()
  const mask = /^0(?:\.(0+))?$/.exec(text)
  if (mask) return Math.min(TELEMETRY_CARD_MAX_DECIMALS, mask[1]?.length ?? 0)
  const standard = /^[fFnN](\d+)$/.exec(text)
  if (standard) {
    const parsed = Number(standard[1])
    if (!Number.isFinite(parsed)) return TELEMETRY_CARD_MAX_DECIMALS
    return Math.min(TELEMETRY_CARD_MAX_DECIMALS, Math.max(0, Math.trunc(parsed)))
  }
  return TELEMETRY_CARD_DEFAULT_DECIMALS
}

export function buildTelemetryCardGroupFill(group: TelemetryCardGroup): TelemetryCardGroupFillResult {
  if (group.tags.length === 0) {
    return { ok: false, code: 'empty', message: '所选分组没有可填入的数值变量。' }
  }
  if (group.tags.length > TELEMETRY_CARD_MAX_ROWS) {
    return {
      ok: false,
      code: 'too_many',
      message: `所选分组有 ${group.tags.length} 个变量，超过 ${TELEMETRY_CARD_MAX_ROWS} 行上限，不能填入。`,
    }
  }
  const seen = new Set<string>()
  for (const tag of group.tags) {
    if (seen.has(tag.id)) {
      return {
        ok: false,
        code: 'duplicate_ids',
        message: `所选分组存在重复变量编号「${tag.id}」，不能填入。`,
      }
    }
    seen.add(tag.id)
  }

  const rows: Record<string, unknown>[] = []
  const bindings: Record<string, string> = {}
  group.tags.forEach((tag, index) => {
    const key = `row${index + 1}`
    rows.push({
      key,
      label: typeof tag.name === 'string' ? tag.name : '',
      unit: typeof tag.unit === 'string' ? tag.unit : '',
      decimals: telemetryCardDecimalsFromFormat(tag.format),
      format: 'decimal',
      valueTone: 'auto',
    })
    bindings[key] = tag.id
  })
  return { ok: true, rows, bindings }
}

/** 替换 row1..row32 绑定并保留其他键（含非 row 绑定）。 */
export function replaceTelemetryCardRowBindings(
  bindings: Readonly<Record<string, string>>,
  rowBindings: Readonly<Record<string, string>>,
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, tagId] of Object.entries(bindings)) {
    if (!isTelemetryCardRowKey(key)) next[key] = tagId
  }
  for (const [key, tagId] of Object.entries(rowBindings)) {
    next[key] = tagId
  }
  return next
}

export function hasTelemetryCardRowBindings(bindings: Readonly<Record<string, string>>): boolean {
  for (const [key, tagId] of Object.entries(bindings)) {
    if (isTelemetryCardRowKey(key) && typeof tagId === 'string' && tagId.length > 0) return true
  }
  return false
}

function sameRowConfig(left: unknown, right: unknown): boolean {
  const a = left && typeof left === 'object' && !Array.isArray(left) ? left as Record<string, unknown> : {}
  const b = right && typeof right === 'object' && !Array.isArray(right) ? right as Record<string, unknown> : {}
  const aKeys = Object.keys(a).filter((key) => a[key] !== undefined)
  const bKeys = Object.keys(b).filter((key) => b[key] !== undefined)
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
}

/** 判断当前行是否已偏离默认模板（用于将填入明确提示为替换）。 */
export function hasTelemetryCardCustomRows(
  rows: readonly unknown[],
  defaults: readonly unknown[],
): boolean {
  if (rows.length === 0) return false
  if (rows.length !== defaults.length) return true
  return rows.some((row, index) => !sameRowConfig(row, defaults[index]))
}

export function telemetryCardRowKey(row: Record<string, unknown>, index: number): string {
  return typeof row.key === 'string' && row.key.trim() ? row.key.trim() : `row${index + 1}`
}

/**
 * 新增行时按原顺序（1..32）选取首个空闲且未被现有绑定占用的槽位，
 * 避免删除较小编号后 row32 占用导致无法新增，也不覆盖其他绑定。
 */
export function nextTelemetryCardRowNumber(
  rows: readonly Record<string, unknown>[],
  tagBindings: Readonly<Record<string, string>> = {},
  maxRows = TELEMETRY_CARD_MAX_ROWS,
): number | undefined {
  if (rows.length >= maxRows) return undefined
  const used = new Set<string>()
  rows.forEach((row, index) => used.add(telemetryCardRowKey(row, index)))
  for (let n = 1; n <= maxRows; n += 1) {
    const key = `row${n}`
    if (used.has(key)) continue
    const bound = tagBindings[key]
    if (typeof bound === 'string' && bound.length > 0) continue
    return n
  }
  return undefined
}
