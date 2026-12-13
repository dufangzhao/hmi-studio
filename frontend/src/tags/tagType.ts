import type { TagDataType } from '../contracts'
import { tagTypeLabel } from './import'

export { tagTypeLabel }

export interface TagTypeInfo {
  /** 界面统一使用的英文短名。 */
  label: string
  /** 中文辅助解释，放在 title、帮助提示或筛选说明里。 */
  hint: string
  /** TwinCAT / IEC 61131-3 中常见的对应类型，仅作说明。 */
  tcType: string
}

const TYPES: Record<TagDataType, { hint: string; tcType: string }> = {
  bool: { hint: '开关量，对应 TwinCAT BOOL。', tcType: 'BOOL' },
  int16: { hint: '16 位有符号整数，对应 TwinCAT INT。', tcType: 'INT' },
  uint16: { hint: '16 位无符号整数，对应 TwinCAT UINT。', tcType: 'UINT' },
  int32: { hint: '32 位有符号整数，对应 TwinCAT DINT。', tcType: 'DINT' },
  uint32: { hint: '32 位无符号整数，对应 TwinCAT UDINT。', tcType: 'UDINT' },
  float32: { hint: '32 位浮点数，对应 TwinCAT REAL；点表内部仍保存 float32。', tcType: 'REAL' },
  float64: { hint: '64 位浮点数，对应 TwinCAT LREAL；点表内部仍保存 float64。', tcType: 'LREAL' },
  string: { hint: '文本，对应 TwinCAT STRING。', tcType: 'STRING' },
}

export function tagTypeHint(type: TagDataType): string {
  return TYPES[type]?.hint ?? `未知类型 ${String(type)}。`
}

export function tagTypeInfo(type: TagDataType): TagTypeInfo {
  return TYPES[type]
    ? { label: tagTypeLabel(type), ...TYPES[type] }
    : { label: String(type), hint: `未知类型 ${String(type)}。`, tcType: '—' }
}

/** 下拉和筛选用的统一顺序，英文短名。 */
export const VISIBLE_TAG_TYPES: TagDataType[] = [
  'bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64', 'string',
]

export const MODBUS_BECKHOFF_HINT =
  '倍福 TwinCAT 通过实际 Modbus 映射表通信：PLC 变量名不等于寄存器地址，不能按变量名推算偏移或字节序。'
