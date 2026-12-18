/**
 * 指针仪表色段契约（WP-W1-C 渲染层与 WP-W1-D 属性面板共用）。
 *
 * 默认工厂色段按 [0, 15] 量程定义：0..10 good、10..13 warn、13..15 alarm。
 * 渲染与属性面板用同一份判定和线性缩放规则，避免存档旧节点与新建节点出现色段漂移。
 */
export type GaugeZoneTone = 'good' | 'warn' | 'alarm'

export interface GaugeZoneEntry {
  from: number
  to: number
  color: GaugeZoneTone
}

export const DEFAULT_GAUGE_MIN = 0
export const DEFAULT_GAUGE_MAX = 15

export const DEFAULT_GAUGE_ZONES: readonly GaugeZoneEntry[] = [
  { from: 0, to: 10, color: 'good' },
  { from: 10, to: 13, color: 'warn' },
  { from: 13, to: 15, color: 'alarm' },
]

const ZONE_TONES: readonly GaugeZoneTone[] = ['good', 'warn', 'alarm']

function validRange(min: number, max: number): boolean {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return false
  const span = max - min
  return Number.isFinite(span) && span > 0
}

/**
 * 按量程跨度自适应取整：普通量程保持两位小数兼容旧存档；
 * 小跨度增加小数位，避免 0..0.001 被固定 `*100` 舍入成 0 后丢段；
 * 极大数值改用有限有效位，避免 `value * 100` 溢出为 Infinity/NaN。
 */
function roundZoneValue(value: number, span: number): number {
  if (!Number.isFinite(value)) return value
  if (!Number.isFinite(span) || span <= 0) return value
  const abs = Math.abs(value)
  if (abs >= 1e12) {
    const ratio = abs / span
    const sigDigits = Number.isFinite(ratio) && ratio > 0
      ? Math.min(17, Math.max(6, Math.ceil(Math.log10(ratio)) + 3))
      : 12
    const rounded = Number(value.toPrecision(sigDigits))
    return Object.is(rounded, -0) ? 0 : rounded
  }
  const decimals = span >= 1
    ? 2
    : Math.min(305, Math.max(2, Math.ceil(-Math.log10(span)) + 3))
  const factor = 10 ** decimals
  const scaled = value * factor
  if (!Number.isFinite(factor) || !Number.isFinite(scaled)) {
    const rounded = Number(value.toPrecision(12))
    return Object.is(rounded, -0) ? 0 : rounded
  }
  const rounded = Math.round(scaled) / factor
  if (rounded === 0 && value !== 0) {
    const ratio = abs / span
    const sigDigits = Math.min(15, Math.max(3, Math.ceil(Math.log10(ratio)) + 2))
    const fallback = Number(value.toPrecision(sigDigits))
    return Object.is(fallback, -0) ? 0 : fallback
  }
  return Object.is(rounded, -0) ? 0 : rounded
}

function readZoneEntry(value: unknown): GaugeZoneEntry | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entry = value as Record<string, unknown>
  const { from, to, color } = entry
  if (typeof from !== 'number' || !Number.isFinite(from)) return undefined
  if (typeof to !== 'number' || !Number.isFinite(to) || !(to > from)) return undefined
  if (typeof color !== 'string' || !(ZONE_TONES as readonly string[]).includes(color)) return undefined
  return { from, to, color: color as GaugeZoneTone }
}

function zoneKey(zone: GaugeZoneEntry): string {
  return `${zone.from}:${zone.to}:${zone.color}`
}

function hasOnlyStandardKeys(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.keys(value as Record<string, unknown>)
    .every((key) => key === 'from' || key === 'to' || key === 'color')
}

/**
 * 判断已保存的 `zones` 是否仍是未定制的工厂默认 `[0..10, 10..13, 13..15]`。
 * 缺省、非数组、缺项、越界、附加扩展字段或自定义数值一律返回 false；调用方另行把缺失视为默认色段。
 */
export function matchesDefaultGaugeZones(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== DEFAULT_GAUGE_ZONES.length) return false
  const entries: GaugeZoneEntry[] = []
  for (const item of value) {
    if (!hasOnlyStandardKeys(item)) return false
    const entry = readZoneEntry(item)
    if (!entry) return false
    entries.push(entry)
  }
  const actual = entries.map(zoneKey).sort()
  const expected = DEFAULT_GAUGE_ZONES.map(zoneKey).sort()
  return actual.every((key, index) => key === expected[index])
}

/**
 * 按当前量程生成铺满 [min, max] 的默认色段（沿用 0..15 的默认比例线性映射）。
 * 非法量程（含跨度溢出为 Infinity）返回空数组，由调用方按空色段保守渲染。
 */
export function defaultZonesForRange(min: number, max: number): GaugeZoneEntry[] {
  if (!validRange(min, max)) return []
  const span = max - min
  const defaultSpan = DEFAULT_GAUGE_MAX - DEFAULT_GAUGE_MIN
  const scale = (value: number) => roundZoneValue(
    min + ((value - DEFAULT_GAUGE_MIN) / defaultSpan) * span,
    span,
  )
  return DEFAULT_GAUGE_ZONES
    .map((zone, index) => ({
      from: index === 0 ? min : scale(zone.from),
      to: index === DEFAULT_GAUGE_ZONES.length - 1 ? max : scale(zone.to),
      color: zone.color,
    }))
    .filter((zone) => Number.isFinite(zone.from) && Number.isFinite(zone.to) && zone.to > zone.from)
}

/**
 * 按新量程更新保存的色段：
 * - 未定制的工厂默认 `[0..10, 10..13, 13..15]` 直接按整段比例重算，兼容旧画面把量程改成
 *   0..100 等数值但 `zones` 仍为 0..15 的情况；
 * - 用户定制分区完整保留原对象、扩展字段与全部阈值，不因单纯修改 min/max 静默重缩放或丢弃；
 * - 旧/新量程非法或没有任何有效色段时返回 null，交由调用方决定保留原值。
 */
export function rescaleZonesForRange(
  zones: unknown,
  oldMin: number,
  oldMax: number,
  newMin: number,
  newMax: number,
): GaugeZoneEntry[] | null {
  if (!Array.isArray(zones) || zones.length === 0) return null
  if (!validRange(oldMin, oldMax) || !validRange(newMin, newMax)) return null
  if (matchesDefaultGaugeZones(zones)) {
    const defaults = defaultZonesForRange(newMin, newMax)
    return defaults.length > 0 ? defaults : null
  }
  // 用户定制分区：保留完整对象结构与扩展字段，不静默改写告警阈值或删除有效/自定义项。
  return [...zones] as GaugeZoneEntry[]
}
