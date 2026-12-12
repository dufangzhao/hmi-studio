import type { TagQuality, TagRuntimeValue } from '../contracts'

export function isQualityReliable(quality: TagQuality | undefined): boolean {
  return quality === 'good' || quality === 'simulated'
}

/**
 * 联锁生效判定与后端 `CommandGateway` 保持一致：只有「质量可靠且值为 false」
 * 才表示未联锁。`null`、`true`、非布尔值、缺值或质量不可信一律按生效处理。
 */
export function isInterlockActive(value: TagRuntimeValue | undefined, bound = value !== undefined): boolean {
  if (!bound) return false
  return !(value !== undefined && isQualityReliable(value.quality) && value.value === false)
}

export interface ValueFormat {
  unit?: string
  format?: string
  decimals?: number
}

export function formatTagValue(runtime: TagRuntimeValue | undefined, options: ValueFormat = {}): string {
  if (!runtime || !isQualityReliable(runtime.quality) || runtime.value === null) return '----'
  const { value } = runtime
  let display = String(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '----'
    const standard = options.format?.match(/^([fFnN])(\d+)$/)
    const mask = options.format?.match(/^0(?:\.(0+))?$/)
    const places = options.decimals ?? (standard ? Number(standard[2]) : mask ? (mask[1]?.length ?? 0) : undefined)
    if (places !== undefined && Number.isInteger(places) && places >= 0 && places <= 100) {
      display = standard?.[1].toLowerCase() === 'n'
        ? value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
        : value.toFixed(places)
    }
  }
  return options.unit ? `${display} ${options.unit}` : display
}
