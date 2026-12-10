import type { ElectricalState, TagRuntimeValue } from '../../contracts'
import { isQualityReliable } from '../../core/quality'

/** 电气三态统一映射到主题 Token，控件内不出现任何颜色字面量。 */
export function colorOf(state: ElectricalState | undefined): string {
  return `var(--hmi-${state ?? 'unknown'})`
}

/** 未知态统一使用虚线，避免操作员把「不确定」误读为确定失电。 */
export function dashOf(state: ElectricalState | undefined): string | undefined {
  return state === 'unknown' ? '4 3' : undefined
}

export function isUnreliable(value: TagRuntimeValue | undefined): boolean {
  return !isQualityReliable(value?.quality)
}
