import type { ElectricalState, Size, TagRuntimeValue } from '../../contracts'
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

/**
 * 清单尺寸对应符号的原始绘图比例。origin 是原图对准节点中心的点。
 * 只等比缩放主体。引线从节点边界画到主体，保留端口坐标和实际线宽。
 */
export function fitSymbol(
  width: number, height: number, frame: Size, originX: number, originY: number, angle = 0,
) {
  const w = width > 0 ? width : frame.width
  const h = height > 0 ? height : frame.height
  const sideways = Math.abs(angle % 180) === 90
  const scale = sideways
    ? Math.min(w / frame.height, h / frame.width)
    : Math.min(w / frame.width, h / frame.height)
  const cx = w / 2
  const cy = h / 2
  const rotate = angle ? ` rotate(${angle})` : ''
  return {
    w, h, cx, cy, scale,
    transform: `translate(${cx} ${cy}) scale(${scale})${rotate} translate(${-originX} ${-originY})`,
    x: (x: number) => cx + (x - originX) * scale,
    y: (y: number) => cy + (y - originY) * scale,
  }
}
