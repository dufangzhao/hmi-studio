import type { TagDataType } from '../contracts'
import { trimBlankText } from './tagDraft'

/** 界面、预览、模板和导出共用短名，工程数据仍使用原类型。 */
export function tagTypeLabel(type: TagDataType): string {
  if (type === 'float32') return 'float'
  if (type === 'float64') return 'double'
  return type
}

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
  float32: { hint: '32 位浮点数，对应 TwinCAT REAL。', tcType: 'REAL' },
  float64: { hint: '64 位浮点数，对应 TwinCAT LREAL。', tcType: 'LREAL' },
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

export interface AdsTypeMappingSuccess {
  ok: true
  dataType: TagDataType
  normalizedRawType: string
  bitStringSemantic?: boolean
  stringLength?: number
}

export interface AdsTypeMappingFailure {
  ok: false
  reason: string
}

export type AdsTypeMappingResult = AdsTypeMappingSuccess | AdsTypeMappingFailure

const ADS_SCALAR_TYPES: Record<string, { dataType: TagDataType; bitStringSemantic?: boolean }> = {
  BOOL: { dataType: 'bool' },
  BIT: { dataType: 'bool' },
  SINT: { dataType: 'int16' },
  INT: { dataType: 'int16' },
  USINT: { dataType: 'uint16' },
  UINT: { dataType: 'uint16' },
  BYTE: { dataType: 'uint16', bitStringSemantic: true },
  WORD: { dataType: 'uint16', bitStringSemantic: true },
  DINT: { dataType: 'int32' },
  UDINT: { dataType: 'uint32' },
  DWORD: { dataType: 'uint32', bitStringSemantic: true },
  REAL: { dataType: 'float32' },
  LREAL: { dataType: 'float64' },
}

const ADS_PRECISION_LOSS_TYPES = new Set(['LINT', 'ULINT', 'LWORD'])
const ADS_TIME_TYPES = new Set([
  'TIME', 'LTIME', 'DATE', 'DT', 'TOD', 'DATE_AND_TIME', 'TIME_OF_DAY', 'LDATE', 'LDT', 'LTOD',
])
const ADS_DEFAULT_STRING_LENGTH = 80
const ADS_MAX_STRING_LENGTH = 65535

function adsMappingFailure(reason: string): AdsTypeMappingFailure {
  return { ok: false, reason }
}

/**
 * TwinCAT ADS 原始类型 -> HMI 规范类型（与后端 Hmi.Core AdsTypeMapper 对称的无损映射）。
 * 64 位整数（超出 JS 53 位安全整数精度）、时间类型、WSTRING 与未展开复合类型明确拒绝。
 */
export function mapAdsRawTypeToHmi(rawType: string): AdsTypeMappingResult {
  const raw = typeof rawType === 'string' ? rawType : ''
  const normalized = trimBlankText(raw).toUpperCase()
  if (!normalized) return adsMappingFailure('ADS 原始类型不能为空。')

  if (ADS_PRECISION_LOSS_TYPES.has(normalized)) {
    return adsMappingFailure(
      `不支持 64 位类型 ${normalized}：超出 JS 53 位安全整数精度，禁止静默截断。`,
    )
  }
  if (normalized === 'WSTRING') {
    return adsMappingFailure('暂不支持宽字符串类型 WSTRING。')
  }
  if (ADS_TIME_TYPES.has(normalized)) {
    return adsMappingFailure(`暂不支持时间/日期类型 ${normalized}。`)
  }
  if (normalized === 'STRING') {
    return {
      ok: true,
      dataType: 'string',
      normalizedRawType: 'STRING',
      stringLength: ADS_DEFAULT_STRING_LENGTH,
    }
  }
  if (normalized.startsWith('STRING(')) {
    if (!normalized.endsWith(')')) {
      return adsMappingFailure(
        `不支持的 STRING 长度定义「${normalized}」，长度须为 1 到 ${ADS_MAX_STRING_LENGTH} 的整数。`,
      )
    }
    const inner = normalized.slice(7, -1)
    if (inner === '0') {
      return adsMappingFailure(
        `不支持 STRING(0)，STRING 长度须在 1 到 ${ADS_MAX_STRING_LENGTH} 之间。`,
      )
    }
    if (/^[1-9][0-9]*$/.test(inner)) {
      const length = Number(inner)
      if (Number.isSafeInteger(length) && length >= 1 && length <= ADS_MAX_STRING_LENGTH) {
        return {
          ok: true,
          dataType: 'string',
          normalizedRawType: `STRING(${length})`,
          stringLength: length,
        }
      }
    }
    return adsMappingFailure(
      `不支持的 STRING 长度定义「${normalized}」，长度须为 1 到 ${ADS_MAX_STRING_LENGTH} 的整数。`,
    )
  }
  if (normalized.startsWith('WSTRING(')) {
    return adsMappingFailure(`暂不支持宽字符串类型 ${normalized}。`)
  }
  if (normalized === 'ARRAY' || normalized.startsWith('ARRAY[') || normalized.startsWith('ARRAY ')) {
    return adsMappingFailure(
      `不支持未展开的数组类型「${normalized}」，请展开至标量叶子成员后再绑定。`,
    )
  }
  if (
    normalized === 'STRUCT' || normalized === 'FB' || normalized === 'FUNCTION_BLOCK'
    || normalized.startsWith('STRUCT ') || normalized.startsWith('FB ')
    || normalized.startsWith('FB_') || normalized.startsWith('ST_')
    || normalized.startsWith('FUNCTION_BLOCK ')
  ) {
    return adsMappingFailure(
      `不支持未展开的结构体或功能块类型「${normalized}」，请展开至标量叶子成员后再绑定。`,
    )
  }

  const scalar = ADS_SCALAR_TYPES[normalized]
  if (scalar) {
    const result: AdsTypeMappingSuccess = {
      ok: true,
      dataType: scalar.dataType,
      normalizedRawType: normalized,
    }
    if (scalar.bitStringSemantic) result.bitStringSemantic = true
    return result
  }
  return adsMappingFailure(
    `不支持的 PLC 类型或未展开的复合类型「${normalized}」，请展开至标量叶子成员后再绑定。`,
  )
}

/** 同时显示画面类型和实际 PLC 原始类型，例如 `double · LREAL`、`uint16 · WORD`。 */
export function formatAdsTypeDisplay(dataType: TagDataType, rawType?: string): string {
  const label = tagTypeLabel(dataType)
  const raw = typeof rawType === 'string' ? trimBlankText(rawType) : ''
  if (!raw) return label
  const mapped = mapAdsRawTypeToHmi(raw)
  return `${label} · ${mapped.ok ? mapped.normalizedRawType : raw}`
}

/** ADS 有实际声明时以它为准。输入无效或冲突时，表单直接显示对应的错误。 */
export function twinCatTypeHint(dataType: TagDataType, adsRawType?: string): string | undefined {
  if (adsRawType === undefined) return `对应 TwinCAT ${tagTypeInfo(dataType).tcType}`
  const mapped = mapAdsRawTypeToHmi(adsRawType)
  if (!mapped.ok || mapped.dataType !== dataType) return undefined
  return `对应 TwinCAT ${mapped.normalizedRawType}`
}

export function adsTypeMismatchMessage(mapping: AdsTypeMappingSuccess, dataType: TagDataType): string {
  return `ADS 原始类型 ${mapping.normalizedRawType} 只能映射到 HMI 类型 ${tagTypeLabel(mapping.dataType)}，`
    + `与当前数据类型 ${tagTypeLabel(dataType)} 不一致。`
}
