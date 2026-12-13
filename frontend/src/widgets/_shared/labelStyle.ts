import type { CSSProperties } from 'react'
import { readLabelStyle } from '../../core/editableLabels'

export interface LabelStyleOptions {
  /**
   * 故障、坏质量等语义状态：保留控件自己的语义文字色和描边，
   * 只允许用户调整位置、字号、字重与底色。
   */
  preserveSemantic?: boolean
}

/**
 * 可单独编辑标签的显示样式。
 *
 * - 已存 dx/dy 与 J1 写在命中元素上的拖动增量合并到 CSS `translate`，
 *   不替换控件原有的 `transform`（自动位置、电源换边等）。
 * - 只写用户实际设置过的字段；缺省时完全沿用控件原有外观。
 * - 颜色只接受 `editableLabels` 校验过的 #RRGGBB，其余为固定主题 Token，
 *   不拼接未检查的 CSS。
 */
export function labelStyle(
  props: Record<string, unknown>,
  key: string,
  options: LabelStyleOptions = {},
): CSSProperties {
  const style = readLabelStyle(props, key)
  const dx = style.dx ?? 0
  const dy = style.dy ?? 0
  const css: CSSProperties = {
    translate: `calc(${dx}px + var(--hmi-label-drag-x, 0px)) calc(${dy}px + var(--hmi-label-drag-y, 0px))`,
  }
  if (style.fontSize !== undefined) {
    css.fontSize = `${style.fontSize}px`
    // 自定义字号时同步扩大可点击区域，换行的中文也要完整留在边框内。
    css.lineHeight = 1.3
  }
  if (style.bold !== undefined) css.fontWeight = style.bold ? 700 : 400
  if (!options.preserveSemantic && style.color !== undefined) css.color = style.color
  if (style.background !== undefined) {
    css.backgroundColor = style.background ? 'var(--hmi-surface)' : 'transparent'
  }
  if (!options.preserveSemantic && style.border !== undefined) {
    css.borderColor = style.border ? 'var(--hmi-border)' : 'transparent'
  }
  return css
}

/** 标签的稳定定位键：设备叠加项使用 props.overlays 的原始数组下标。 */
export function overlayLabelKey(index: number): string {
  return `overlay:${index}`
}
