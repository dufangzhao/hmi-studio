import type { TagDataType, TagDefinition } from '../contracts'

/** 变量面板拖入画布时使用的专用 MIME，不把变量编号当控件编号解析。 */
export const VARIABLE_DRAG_MIME = 'application/x-hmi-tag-id'

export interface StandardVariableWidgetResult {
  ok: true
  widgetId: 'numeric-box' | 'status-badge'
  slotKey?: string
  label?: string
  props: Record<string, unknown>
  tagBindings: Record<string, string>
  width: number
  height: number
}

export interface TextVariableWidgetResult {
  ok: true
  widgetId: 'text-label'
  slotKey: 'value'
  label: '文字显示'
  props: Record<string, unknown>
  tagBindings: Record<string, string>
  width: number
  height: number
}

export type VariableWidgetResult =
  | StandardVariableWidgetResult
  | TextVariableWidgetResult
  | { ok: false; reason: string }

const NUMERIC_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>([
  'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64',
])

/** 与 `core/quality.ts` 一致，只接受 0..100 的有限整数小数位。 */
function validDecimals(decimals: number): number | undefined {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= 100 ? decimals : undefined
}

/** 只保留简单小数位写法（0、0.00、F2、N2），其他格式回落到类型默认值。 */
function formatDecimals(format: string | undefined): number | undefined {
  if (!format) return undefined
  const mask = /^0(?:\.(0+))?$/.exec(format)
  if (mask) return validDecimals(mask[1]?.length ?? 0)
  const standard = /^[fFnN](\d+)$/.exec(format)
  if (standard) return validDecimals(Number(standard[1]))
  return undefined
}

function numericWidget(tag: TagDefinition): StandardVariableWidgetResult {
  const floating = tag.dataType === 'float32' || tag.dataType === 'float64'
  return {
    ok: true,
    widgetId: 'numeric-box',
    props: {
      label: tag.name,
      unit: tag.unit ?? '',
      decimals: formatDecimals(tag.format) ?? (floating ? 1 : 0),
    },
    tagBindings: { value: tag.id },
    width: 180,
    height: 56,
  }
}

function boolWidget(tag: TagDefinition): StandardVariableWidgetResult {
  return {
    ok: true,
    widgetId: 'status-badge',
    props: {
      onText: `${tag.name} · 是`,
      offText: `${tag.name} · 否`,
      onTone: 'accent',
      offTone: 'accent',
    },
    tagBindings: { state: tag.id },
    width: 168,
    height: 36,
  }
}

function textWidget(tag: TagDefinition): TextVariableWidgetResult {
  return {
    ok: true,
    widgetId: 'text-label',
    slotKey: 'value',
    label: '文字显示',
    props: {
      text: tag.name || tag.id,
      variant: 'card',
      align: 'left',
    },
    tagBindings: { value: tag.id },
    width: 160,
    height: 36,
  }
}

/**
 * 把已保存变量转成只读显示控件描述；只写和未知类型不创建。
 * 调用方与控件清单默认值合并后使用，返回值不包含控制写入槽。
 */
export function variableWidget(tag: TagDefinition): VariableWidgetResult {
  if (tag.access === 'wo') return { ok: false, reason: '只写变量不能创建只读显示控件' }
  if (tag.dataType === 'bool') return boolWidget(tag)
  if (NUMERIC_TYPES.has(tag.dataType)) return numericWidget(tag)
  if (tag.dataType === 'string') return textWidget(tag)
  return { ok: false, reason: `不支持的变量类型：${String(tag.dataType)}` }
}
