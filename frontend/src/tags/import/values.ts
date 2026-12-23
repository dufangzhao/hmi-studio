import type {
  ModbusRawType, S7Address, TagAccess, TagAddress, TagAlarm, TagDataType, TagDefinition, TagDerivedIntCase, TagDerivedRule, TagQuality,
} from '../../contracts'
import { classifyS7Address, parseS7Address } from '../tagAddress'
import type { ParsedCell, ModbusNumberingMode } from './types'

export { tagTypeLabel } from '../tagType'

export type ParsedValue<T> = { ok: true; value: T } | { ok: false; message: string }

type ModbusArea = NonNullable<TagAddress['modbus']>['area']

/** 将表格值转为文本，保留文本单元格的原始字符。 */
export function cellText(cell: ParsedCell | undefined): string {
  return cell == null ? '' : String(cell)
}

export function isEmptyCell(cell: ParsedCell | undefined): boolean {
  if (cell === null || cell === undefined) return true
  return typeof cell === 'string' && cell.trim() === ''
}

export function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (value === '') return '（空）'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** 值标识归一化：全角转半角、去掉空白和常见分隔符、转小写。 */
export function token(raw: string): string {
  return raw
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-/\\]+/g, '')
}

const DATA_TYPE_ALIASES = new Map<string, TagDataType>([
  ['bool', 'bool'], ['boolean', 'bool'], ['bit', 'bool'],
  ['布尔', 'bool'], ['布尔量', 'bool'], ['布尔值', 'bool'], ['开关', 'bool'], ['开关量', 'bool'],
  ['开关信号', 'bool'], ['数字量', 'bool'], ['digit', 'bool'], ['digital', 'bool'], ['discrete', 'bool'],
  ['int16', 'int16'], ['int', 'int16'],
  ['有符号16位', 'int16'], ['16位有符号整数', 'int16'], ['16位整数', 'int16'],
  ['uint16', 'uint16'], ['uint', 'uint16'],
  ['无符号16位', 'uint16'], ['16位无符号整数', 'uint16'], ['16位无符号', 'uint16'],
  ['int32', 'int32'], ['dint', 'int32'], ['32位有符号整数', 'int32'],
  ['uint32', 'uint32'], ['udint', 'uint32'],
  ['32位无符号整数', 'uint32'], ['32位无符号', 'uint32'],
  ['float32', 'float32'], ['float', 'float32'], ['real', 'float32'], ['single', 'float32'],
  ['浮点', 'float32'], ['浮点数', 'float32'], ['实数', 'float32'], ['单精度', 'float32'],
  ['单精度浮点', 'float32'], ['32位浮点', 'float32'], ['32位浮点数', 'float32'],
  ['float64', 'float64'], ['double', 'float64'], ['lreal', 'float64'], ['双精度', 'float64'],
  ['双精度浮点', 'float64'], ['64位浮点', 'float64'], ['64位浮点数', 'float64'],
  ['string', 'string'], ['str', 'string'], ['text', 'string'], ['字符串', 'string'],
  ['文本', 'string'], ['字符', 'string'],
])

export function normalizeDataType(raw: string): ParsedValue<TagDataType> {
  const value = DATA_TYPE_ALIASES.get(token(raw))
  if (value) return { ok: true, value }
  const unsupported = token(raw)
  if (['byte', 'sint', 'usint', 'bitstring', 'word', 'dword', 'lword'].includes(unsupported)
    || /byte|bitstring|word|sint|usint/.test(unsupported)) {
    return {
      ok: false,
      message: `数据类型「${raw}」不在受支持列表，导入不会按位宽静默强转（尤其 BYTE、SINT、USINT、BITSTRING、WORD、DWORD）；请按点表实际语义填写 bool、int16、uint16、int32、uint32、float、double 或 string。`,
    }
  }
  return {
    ok: false,
    message: `数据类型「${raw}」无法识别。可用 bool、int16、uint16、int32、uint32、float、double、string，也接受 TwinCAT 的 BOOL/INT/UINT/DINT/UDINT/REAL/LREAL/STRING。`,
  }
}

const RAW_TYPE_ALIASES = new Map<string, ModbusRawType>([
  ['int16', 'int16'], ['int', 'int16'], ['有符号16位', 'int16'], ['16位有符号整数', 'int16'],
  ['uint16', 'uint16'], ['uint', 'uint16'], ['无符号16位', 'uint16'], ['16位无符号整数', 'uint16'],
  ['int32', 'int32'], ['dint', 'int32'], ['32位有符号整数', 'int32'],
  ['uint32', 'uint32'], ['udint', 'uint32'], ['32位无符号整数', 'uint32'],
  ['float32', 'float32'], ['float', 'float32'], ['real', 'float32'], ['single', 'float32'],
  ['浮点', 'float32'], ['浮点数', 'float32'], ['单精度', 'float32'], ['32位浮点', 'float32'],
  ['32位浮点数', 'float32'],
])

const RAW_TYPE_CLEAR = new Set([
  '随变量类型',
  '随信号类型', '随信号', '跟随信号', '跟随信号类型', '自动', 'auto', 'none', '不设置', '未设置',
])

/**
 * 寄存器原始类型。空单元格保留旧值；显式写“随变量类型”才清除，兼容旧表用词。
 * 显示和导出统一用 float，内部保存 float32。
 */
export function normalizeRawType(raw: string): ParsedValue<ModbusRawType | null> {
  const value = token(raw)
  if (RAW_TYPE_CLEAR.has(value)) return { ok: true, value: null }
  const alias = RAW_TYPE_ALIASES.get(value)
  if (alias) return { ok: true, value: alias }
  if (['bool', 'boolean', 'bit', '布尔', '布尔量', '开关', '开关量', 'string', 'str', 'text', '字符串', '文本'].includes(value)) {
    return {
      ok: false,
      message: `寄存器原始类型「${raw}」不适用：位区请把画面类型设为 bool，文本暂不支持寄存器数值解码。`,
    }
  }
  if (['float64', 'double', 'lreal', '64位浮点', '64位浮点数', '64位', 'byte', 'sint', 'usint', 'word', 'dword', 'lword', 'bitstring'].includes(value)
    || /byte|word|sint|usint|64位/.test(value)) {
    return {
      ok: false,
      message: `寄存器原始类型「${raw}」暂不支持；本轮只支持 int16、uint16、int32、uint32、float（32 位），64 位和位串类型不会被静默截断。`,
    }
  }
  return {
    ok: false,
    message: `寄存器原始类型「${raw}」无法识别；可用 int16、uint16、int32、uint32、float（也接受 TwinCAT 的 INT、UINT、DINT、UDINT、REAL，或写“随变量类型”清除）。`,
  }
}

const ACCESS_ALIASES = new Map<string, TagAccess>([
  ['ro', 'ro'], ['read', 'ro'], ['readonly', 'ro'], ['只读', 'ro'], ['读', 'ro'], ['输入', 'ro'], ['监视', 'ro'],
  ['rw', 'rw'], ['readwrite', 'rw'], ['readwritepermission', 'rw'], ['读写', 'rw'], ['输入输出', 'rw'],
  ['wo', 'wo'], ['write', 'wo'], ['writeonly', 'wo'], ['只写', 'wo'], ['写', 'wo'], ['输出', 'wo'],
])

export function normalizeAccess(raw: string): ParsedValue<TagAccess> {
  const value = ACCESS_ALIASES.get(token(raw))
  return value
    ? { ok: true, value }
    : { ok: false, message: `读写权限「${raw}」无法识别；请使用 ro（只读）、rw（读写）或 wo（只写）。` }
}

const QUALITY_ALIASES = new Map<string, TagQuality>([
  ['good', 'good'], ['正常', 'good'], ['好', 'good'], ['有效', 'good'],
  ['bad', 'bad'], ['故障', 'bad'], ['坏', 'bad'], ['无效', 'bad'], ['错误', 'bad'],
  ['uncertain', 'uncertain'], ['不确定', 'uncertain'], ['可疑', 'uncertain'], ['未知', 'uncertain'],
  ['simulated', 'simulated'], ['仿真', 'simulated'], ['模拟', 'simulated'],
])

export function normalizeQuality(raw: string): ParsedValue<TagQuality> {
  const value = QUALITY_ALIASES.get(token(raw))
  return value
    ? { ok: true, value }
    : { ok: false, message: `初始质量「${raw}」无法识别；可用 good、bad、uncertain、simulated。` }
}

export type AlarmPriority = NonNullable<TagAlarm['priority']>

const PRIORITY_ALIASES = new Map<string, AlarmPriority>([
  ['low', 'low'], ['低', 'low'], ['一般', 'low'],
  ['medium', 'medium'], ['中', 'medium'], ['中等', 'medium'],
  ['high', 'high'], ['高', 'high'], ['重要', 'high'],
  ['critical', 'critical'], ['紧急', 'critical'], ['严重', 'critical'], ['危急', 'critical'],
])

export function normalizePriority(raw: string): ParsedValue<AlarmPriority> {
  const value = PRIORITY_ALIASES.get(token(raw))
  return value
    ? { ok: true, value }
    : { ok: false, message: `报警级别「${raw}」无法识别；可用 low、medium、high、critical。` }
}

const AREA_ALIASES = new Map<string, ModbusArea>([
  ['coil', 'coil'], ['coils', 'coil'], ['0x', 'coil'], ['01', 'coil'], ['do', 'coil'],
  ['digitaloutput', 'coil'], ['digitaloutputs', 'coil'], ['digitaloutputcoils', 'coil'],
  ['digitaloutputscoils', 'coil'], ['digitaloutputs(coils)', 'coil'],
  ['线圈', 'coil'], ['输出线圈', 'coil'], ['输出位', 'coil'], ['数字输出', 'coil'],
  ['discreteinput', 'discreteInput'], ['discreteinputs', 'discreteInput'], ['discrete', 'discreteInput'],
  ['1x', 'discreteInput'], ['02', 'discreteInput'], ['di', 'discreteInput'],
  ['digitalinput', 'discreteInput'], ['digitalinputs', 'discreteInput'],
  ['离散输入', 'discreteInput'], ['输入位', 'discreteInput'], ['输入状态', 'discreteInput'], ['数字输入', 'discreteInput'],
  ['holdingregister', 'holdingRegister'], ['holdingregisters', 'holdingRegister'], ['holding', 'holdingRegister'],
  ['4x', 'holdingRegister'], ['03', 'holdingRegister'], ['hr', 'holdingRegister'],
  ['outputregister', 'holdingRegister'], ['outputregisters', 'holdingRegister'],
  ['输出寄存器', 'holdingRegister'], ['保持寄存器', 'holdingRegister'], ['保持区', 'holdingRegister'],
  ['保持寄存器区', 'holdingRegister'], ['输出寄存器区', 'holdingRegister'],
  ['inputregister', 'inputRegister'], ['inputregisters', 'inputRegister'], ['input', 'inputRegister'],
  ['3x', 'inputRegister'], ['04', 'inputRegister'], ['ir', 'inputRegister'],
  ['输入寄存器', 'inputRegister'], ['模拟输入', 'inputRegister'],
])

export function normalizeModbusArea(raw: string): ParsedValue<ModbusArea> {
  const value = AREA_ALIASES.get(token(raw))
  return value
    ? { ok: true, value }
    : { ok: false, message: `Modbus 区域「${raw}」无法识别；请使用线圈、离散输入、保持寄存器或输入寄存器。` }
}

const BYTE_ORDER_ALIASES = new Map<string, 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'>([
  ['abcd', 'ABCD'], ['badc', 'BADC'], ['cdab', 'CDAB'], ['dcba', 'DCBA'],
])

export function normalizeByteOrder(raw: string): ParsedValue<'ABCD' | 'BADC' | 'CDAB' | 'DCBA'> {
  // 别名表键保持小写；输入混合大小写（ABCD、abcd、AbCd）统一按大写输出。
  const value = BYTE_ORDER_ALIASES.get(raw.trim().toLowerCase())
  return value
    ? { ok: true, value }
    : { ok: false, message: `字节序「${raw}」无法识别；可用 ABCD、BADC、CDAB、DCBA。` }
}

const WRITE_FUNC_ALIASES = new Map<string, 'fc05' | 'fc06' | 'fc16'>([
  ['fc05', 'fc05'], ['05', 'fc05'], ['5', 'fc05'], ['fc5', 'fc05'],
  ['fc06', 'fc06'], ['06', 'fc06'], ['6', 'fc06'], ['fc6', 'fc06'],
  ['fc16', 'fc16'], ['16', 'fc16'], ['10', 'fc16'], ['fc10', 'fc16'],
])

export function normalizeWriteFunc(raw: string): ParsedValue<'fc05' | 'fc06' | 'fc16'> {
  const value = WRITE_FUNC_ALIASES.get(token(raw))
  return value
    ? { ok: true, value }
    : { ok: false, message: `写功能码「${raw}」无法识别；可用 fc05、fc06、fc16。` }
}

const TRUE_VALUES = new Set(['true', '1', 'yes', 'y', 'on', '是', '开', '启用', '投入', '真'])
const FALSE_VALUES = new Set(['false', '0', 'no', 'n', 'off', '否', '关', '停用', '退出', '假'])

export function parseBooleanText(raw: string): ParsedValue<boolean> {
  const value = token(raw)
  if (TRUE_VALUES.has(value)) return { ok: true, value: true }
  if (FALSE_VALUES.has(value)) return { ok: true, value: false }
  return { ok: false, message: `「${raw}」不是有效开关值；可用 是/否、true/false、1/0、开/关。` }
}

export function parseNumberText(raw: string): ParsedValue<number> {
  const text = raw.trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    return { ok: false, message: `「${raw}」不是有效数字（不会执行公式或表达式）。` }
  }
  const value = Number(text)
  return Number.isFinite(value)
    ? { ok: true, value }
    : { ok: false, message: `「${raw}」超出数值范围。` }
}

export function parseIntegerText(raw: string): ParsedValue<number> {
  const text = raw.trim()
  if (!/^[+-]?\d+$/.test(text)) return { ok: false, message: `「${raw}」不是有效整数。` }
  const value = Number(text)
  return Number.isSafeInteger(value)
    ? { ok: true, value }
    : { ok: false, message: `「${raw}」超出整数范围。` }
}

/** 初始值按最终数据类型解析；0、false 与空字符串分别按各自类型处理。 */
export function parseInitialValue(raw: string, dataType: TagDataType): ParsedValue<boolean | number | string> {
  if (dataType === 'bool') return parseBooleanText(raw)
  if (dataType === 'string') return { ok: true, value: raw }
  if (dataType === 'int16' || dataType === 'uint16' || dataType === 'int32' || dataType === 'uint32') {
    const parsed = parseIntegerText(raw)
    if (!parsed.ok) return parsed
    const [minimum, maximum] = INTEGER_RANGES[dataType]
    if (parsed.value < minimum || parsed.value > maximum) {
      return { ok: false, message: `初始值「${raw}」超出 ${dataType} 的范围（${minimum}–${maximum}）。` }
    }
    return parsed
  }
  return parseNumberText(raw)
}

const INTEGER_RANGES: Record<'int16' | 'uint16' | 'int32' | 'uint32', readonly [number, number]> = {
  int16: [-32768, 32767],
  uint16: [0, 65535],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
}

export function initialValueMatchesType(value: unknown, dataType: TagDataType): boolean {
  if (value === null || value === undefined) return true
  if (dataType === 'bool') return typeof value === 'boolean'
  if (dataType === 'string') return typeof value === 'string'
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (dataType === 'int16' || dataType === 'uint16' || dataType === 'int32' || dataType === 'uint32') {
    return Number.isInteger(value)
  }
  return true
}

export interface S7CheckResult {
  error?: string
  warning?: string
}

/**
 * S7 绝对地址检查。
 * - `strictS7Device = true` 时按西门子 S7 数据源规则严格校验类型、占用范围、字符串长度与比例/偏置；
 * - 否则按预留地址规则检查可识别绝对地址（支持 `DB1.DBS16.20`），符号寻址仅提示核实。
 */
export function checkS7Spec(
  raw: string,
  dataType: TagDataType,
  options?: { stringLength?: number; scale?: number; bias?: number; strictS7Device?: boolean },
): S7CheckResult {
  const clean = raw.trim()
  const address: S7Address = {
    spec: clean,
    ...(options?.stringLength !== undefined ? { stringLength: options.stringLength } : {}),
    ...(options?.scale !== undefined ? { scale: options.scale } : {}),
    ...(options?.bias !== undefined ? { bias: options.bias } : {}),
  }

  if (options?.strictS7Device) {
    const parsed = parseS7Address(address, dataType)
    return parsed.ok ? {} : { error: parsed.message }
  }

  // 非 S7 设备（如模拟器/Modbus 预留）：保留历史符号地址警告与常见绝对地址兼容（含 E/A/PI/PQ）。
  const classification = classifyS7Address(clean)
  if (classification.kind === 'invalid') {
    return { error: classification.message }
  }
  if (classification.kind === 'absolute') {
    const upper = clean.replace(/^%/, '').toUpperCase()
    const isBit = /^DB\d+\.DBX/.test(upper) || /^[IQM]X?\d+\./.test(upper)
    const isStr = /^DB\d+\.DBS/.test(upper)
    if (dataType === 'bool' && !isBit) {
      return { warning: `开关量使用非位地址「${raw}」较为少见，请确认位地址或数据类型。` }
    }
    if (dataType === 'string' && !isStr) {
      return { warning: `字符串使用非 DBS 地址「${raw}」较为少见，请确认字符串地址或数据类型。` }
    }
    if (dataType !== 'bool' && isBit) {
      return { warning: `数值量使用位地址「${raw}」较为少见，请确认是否为字/双字地址。` }
    }
    return {}
  }

  const stripped = clean.replace(/^%/, '').toUpperCase()
  const legacyBit = /^(?:E|A|PI|PQ)\d+\.[0-7]$/.test(stripped)
  const legacyWord = /^(?:E|A|PI|PQ)[BDW]\d+$/.test(stripped)
  if (legacyBit || legacyWord) {
    if (dataType === 'bool' && legacyWord) {
      return { warning: `开关量使用字地址「${raw}」较为少见，请确认位地址或数据类型。` }
    }
    if (dataType !== 'bool' && legacyBit) {
      return { warning: `数值量使用位地址「${raw}」较为少见，请确认是否为字/双字地址。` }
    }
    return {}
  }
  const looksLikeLegacyAbsolute = /^(?:E|A|PI|PQ)[BDW]?\d+/i.test(stripped)
  if (looksLikeLegacyAbsolute) {
    return {
      error: `S7 地址「${raw}」格式无效；位地址示例 %DB2.DBX0.0（位 0–7），字地址示例 %DB1.DBW6，字符串示例 DB1.DBS16.20。`,
    }
  }
  return {
    warning: `S7 地址「${raw}」不是可识别的绝对地址（可能是符号寻址），请对照 PLC 工程核实；导入不会推算地址。`,
  }
}

export interface ModbusAddressResult {
  offset: number
  area?: ModbusArea
}

/**
 * 零基偏移文本：支持十进制以及倍福 TF6250 常见的十六进制写法
 * `0x8000` / `16#8000`。十六进制只表示偏移数值，不附带任何区域含义。
 */
export function parseZeroBasedOffset(raw: string): ParsedValue<number> {
  const text = raw.trim()
  const hex = parseHexOffset(text)
  if (hex !== null) {
    if (!Number.isFinite(hex) || hex < 0 || hex > 65535) {
      return { ok: false, message: `十六进制偏移「${raw}」超出 0–65535（0xFFFF）范围。` }
    }
    return { ok: true, value: hex }
  }
  const parsed = parseIntegerText(text)
  if (!parsed.ok) {
    return {
      ok: false,
      message: `偏移「${raw}」不是有效整数；可写十进制 32768 或十六进制 0x8000 / 16#8000。`,
    }
  }
  if (parsed.value < 0 || parsed.value > 65535) {
    return { ok: false, message: `偏移「${raw}」超出 0–65535 范围。` }
  }
  return parsed
}

function parseHexOffset(text: string): number | null {
  const match = /^0[xX]([0-9a-fA-F]+)$/.exec(text) ?? /^16#([0-9a-fA-F]+)$/.exec(text)
  if (!match) return null
  const value = Number.parseInt(match[1], 16)
  return Number.isSafeInteger(value) ? value : Number.NaN
}

/** 按用户明确选择的编号规则解释 Modbus 地址；不做任何隐式减一或减 40001。 */
export function parseModbusAddress(raw: string, mode: ModbusNumberingMode): ParsedValue<ModbusAddressResult> {
  const text = raw.trim()
  const clean = text.replace(/[\s_]/g, '')
  const hex = parseHexOffset(text)
  if (hex !== null) {
    if (mode !== 'offset') {
      return {
        ok: false,
        message: `「${raw}」是十六进制零基偏移；当前选择的编号规则不是零基偏移，不会对十六进制做二次换算。请改用「直接作为从 0 起的偏移」或填写十进制区编号。`,
      }
    }
    if (!Number.isFinite(hex) || hex < 0 || hex > 65535) {
      return { ok: false, message: `十六进制偏移「${raw}」超出 0–65535（0xFFFF）范围。` }
    }
    return { ok: true, value: { offset: hex } }
  }
  if (!/^\+?\d+$/.test(clean)) {
    if (/[%]/.test(clean) || /[A-Za-z#]/.test(clean) || clean.includes('.')) {
      return {
        ok: false,
        message: `「${raw}」看起来是 PLC 符号、变量或非整数地址（如 %MW、MAIN.xxx）；导入不会自动把它换算成 Modbus 区域和偏移，请按明确的 Modbus 映射表填写区域与从 0 起的偏移。`,
      }
    }
    return { ok: false, message: `Modbus 地址「${raw}」不是整数。` }
  }
  const value = Number(clean)
  if (!Number.isSafeInteger(value)) return { ok: false, message: `Modbus 地址「${raw}」超出范围。` }

  if (mode === 'offset') {
    if (value < 0 || value > 65535) {
      return {
        ok: false,
        message: value >= 40001 && value <= 49999
          ? `「${raw}」超过从 0 起的偏移范围（0–65535）。若这是 4xxxx 区编号，请选择「4xxxx 区编号」规则：40001 → 保持寄存器偏移 0。`
          : `偏移「${raw}」超出 0–65535 范围。`,
      }
    }
    return { ok: true, value: { offset: value } }
  }

  if (mode === 'modbus-1-based') {
    if (value < 1 || value > 65536) {
      return { ok: false, message: `「${raw}」不是有效的 1 起编号（1–65536）；1 → 偏移 0。` }
    }
    return { ok: true, value: { offset: value - 1 } }
  }

  if (value >= 40001 && value <= 49999) {
    return { ok: true, value: { area: 'holdingRegister', offset: value - 40001 } }
  }
  if (value >= 30001 && value <= 39999) {
    return { ok: true, value: { area: 'inputRegister', offset: value - 30001 } }
  }
  if (value >= 10001 && value <= 19999) {
    return { ok: true, value: { area: 'discreteInput', offset: value - 10001 } }
  }
  if (value >= 1 && value <= 9999) {
    return { ok: true, value: { area: 'coil', offset: value - 1 } }
  }
  return {
    ok: false,
    message: `「${raw}」无法按 4xxxx/3xxxx/1xxxx/0xxxx 区编号识别；请检查地址，或改用从 0 起的偏移列。`,
  }
}

export function describeModbusMode(mode: ModbusNumberingMode): string {
  if (mode === 'offset') return '直接作为从 0 起的偏移（不做任何减一；可写十进制或 0x8000 / 16#8000）'
  if (mode === 'modbus-1-based') return '区域内从 1 起编号（1 → 偏移 0；十六进制不适用）'
  return 'Modbus 区编号：40001 → 保持寄存器偏移 0、30001 → 输入寄存器偏移 0、10001 → 离散输入偏移 0、00001 → 线圈偏移 0（十六进制不适用）'
}

export function isNumericId(text: string): boolean {
  return /^\d+$/.test(text)
}

const DERIVED_TOP_KEYS = new Set(['op', 'inputs', 'allTrue', 'allFalse', 'combineWithSource', 'cases', 'defaultValue'])
const DERIVED_CASE_KEYS = new Set(['allTrue', 'allFalse', 'value'])

function parseTagIdList(value: unknown, fieldName: string, minItems: number): ParsedValue<string[]> {
  if (!Array.isArray(value) || value.length < minItems) {
    return { ok: false, message: `派生规则的 ${fieldName} 必须为非空字符串数组。` }
  }
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0) {
      return { ok: false, message: `派生规则的 ${fieldName} 中每一项都必须是非空变量编号。` }
    }
    items.push(item)
  }
  return { ok: true, value: items }
}

function hasOverlap(allTrue: readonly string[] | undefined, allFalse: readonly string[] | undefined): boolean {
  if (!allTrue?.length || !allFalse?.length) return false
  const trueSet = new Set(allTrue)
  return allFalse.some((id) => trueSet.has(id))
}

function intInRange(value: number, dataType: TagDataType | undefined): boolean {
  if (!dataType || !(dataType in INTEGER_RANGES)) return true
  const [min, max] = INTEGER_RANGES[dataType as keyof typeof INTEGER_RANGES]
  return value >= min && value <= max
}

/** 解析并校验导出/导入表格中的 `derived` 规则 JSON，确保与后端 `tags.schema.json` 与 `DerivedTagPlan` 一致。 */
export function parseDerivedRuleText(raw: string, dataType?: TagDataType): ParsedValue<TagDerivedRule> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, message: '派生规则必须是合法 JSON 对象。' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: '派生规则必须是 JSON 对象。' }
  }
  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!DERIVED_TOP_KEYS.has(key)) {
      return { ok: false, message: `派生规则包含未知字段「${key}」。` }
    }
  }
  const op = record.op
  if (op !== 'allTrue' && op !== 'anyTrue' && op !== 'boolMatch' && op !== 'intCases') {
    return { ok: false, message: '派生规则 op 必须为 allTrue、anyTrue、boolMatch 或 intCases。' }
  }
  if (record.combineWithSource !== undefined && typeof record.combineWithSource !== 'boolean') {
    return { ok: false, message: '派生规则 combineWithSource 必须为布尔值。' }
  }
  const combineWithSource = record.combineWithSource as boolean | undefined

  if (op === 'allTrue' || op === 'anyTrue') {
    if (dataType && dataType !== 'bool') {
      return { ok: false, message: `派生规则 ${op} 仅适用于 bool 类型变量。` }
    }
    if (record.allTrue !== undefined || record.allFalse !== undefined || record.cases !== undefined || record.defaultValue !== undefined) {
      return { ok: false, message: `派生规则 ${op} 只能配置 inputs 与可选的 combineWithSource。` }
    }
    const inputs = parseTagIdList(record.inputs, 'inputs', 1)
    if (!inputs.ok) return inputs
    const rule: TagDerivedRule = { op, inputs: inputs.value }
    if (combineWithSource !== undefined) rule.combineWithSource = combineWithSource
    return { ok: true, value: rule }
  }

  if (op === 'boolMatch') {
    if (dataType && dataType !== 'bool') {
      return { ok: false, message: '派生规则 boolMatch 仅适用于 bool 类型变量。' }
    }
    if (record.inputs !== undefined || record.cases !== undefined || record.defaultValue !== undefined) {
      return { ok: false, message: '派生规则 boolMatch 只能配置 allTrue、allFalse 与可选的 combineWithSource。' }
    }
    const rule: TagDerivedRule = { op }
    let count = 0
    if (record.allTrue !== undefined) {
      const list = parseTagIdList(record.allTrue, 'allTrue', 0)
      if (!list.ok) return list
      rule.allTrue = list.value
      count += list.value.length
    }
    if (record.allFalse !== undefined) {
      const list = parseTagIdList(record.allFalse, 'allFalse', 0)
      if (!list.ok) return list
      rule.allFalse = list.value
      count += list.value.length
    }
    if (count === 0) {
      return { ok: false, message: '派生规则 boolMatch 至少需要一个 allTrue 或 allFalse 输入点位。' }
    }
    if (hasOverlap(rule.allTrue, rule.allFalse)) {
      return { ok: false, message: '派生规则 boolMatch 不能要求同一信号同时为真和假。' }
    }
    if (combineWithSource !== undefined) rule.combineWithSource = combineWithSource
    return { ok: true, value: rule }
  }

  // intCases（与后端 DerivedTagPlan 一致：允许兜底分支仅包含 value，不含 allTrue/allFalse）
  if (dataType && dataType !== 'int16' && dataType !== 'uint16' && dataType !== 'int32' && dataType !== 'uint32') {
    return { ok: false, message: '派生规则 intCases 仅适用于整数类型变量（int16/uint16/int32/uint32）。' }
  }
  if (record.inputs !== undefined || record.allTrue !== undefined || record.allFalse !== undefined || combineWithSource === true) {
    return { ok: false, message: '派生规则 intCases 只能配置 cases 与可选的 defaultValue。' }
  }
  if (!Array.isArray(record.cases) || record.cases.length === 0) {
    return { ok: false, message: '派生规则 intCases 必须包含至少一个分支（cases）。' }
  }
  const cases: TagDerivedIntCase[] = []
  for (const item of record.cases) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: '派生规则 cases 中的每一项都必须是对象。' }
    }
    const branch = item as Record<string, unknown>
    for (const key of Object.keys(branch)) {
      if (!DERIVED_CASE_KEYS.has(key)) {
        return { ok: false, message: `派生规则分支包含未知字段「${key}」。` }
      }
    }
    if (typeof branch.value !== 'number' || !Number.isSafeInteger(branch.value)) {
      return { ok: false, message: '派生规则分支的 value 必须是整数。' }
    }
    if (!intInRange(branch.value, dataType)) {
      return { ok: false, message: `派生规则分支的结果 ${branch.value} 超出 ${dataType} 的范围。` }
    }
    const nextCase: TagDerivedIntCase = { value: branch.value }
    if (branch.allTrue !== undefined) {
      const list = parseTagIdList(branch.allTrue, 'cases[].allTrue', 0)
      if (!list.ok) return list
      nextCase.allTrue = list.value
    }
    if (branch.allFalse !== undefined) {
      const list = parseTagIdList(branch.allFalse, 'cases[].allFalse', 0)
      if (!list.ok) return list
      nextCase.allFalse = list.value
    }
    if (hasOverlap(nextCase.allTrue, nextCase.allFalse)) {
      return { ok: false, message: '派生规则 intCases 分支不能要求同一信号同时为真和假。' }
    }
    cases.push(nextCase)
  }
  const rule: TagDerivedRule = { op: 'intCases', cases }
  if (record.defaultValue !== undefined) {
    if (typeof record.defaultValue !== 'number' || !Number.isSafeInteger(record.defaultValue)) {
      return { ok: false, message: '派生规则 defaultValue 必须是整数。' }
    }
    if (!intInRange(record.defaultValue, dataType)) {
      return { ok: false, message: `派生规则 defaultValue ${record.defaultValue} 超出 ${dataType} 的范围。` }
    }
    rule.defaultValue = record.defaultValue
  }
  if (combineWithSource === false) rule.combineWithSource = false
  return { ok: true, value: rule }
}

export interface DerivedCatalogIssue {
  tagId: string
  inputTagId?: string
  field: 'access' | 'derived'
  message: string
}

/**
 * 目录级派生规则校验（与后端 `DerivedTagPlan.Compile` 一致）：
 * 核查只读约束、combineWithSource 硬件地址要求、输入点位存在且为可读布尔、真假条件互斥、整数范围与循环依赖。
 */
export function validateDerivedCatalog(
  tags: readonly Pick<TagDefinition, 'id' | 'dataType' | 'access' | 'address' | 'derived'>[],
): DerivedCatalogIssue[] {
  const issues: DerivedCatalogIssue[] = []
  const byId = new Map<string, Pick<TagDefinition, 'id' | 'dataType' | 'access' | 'address' | 'derived'>[]>()
  for (const tag of tags) {
    const list = byId.get(tag.id) ?? []
    list.push(tag)
    byId.set(tag.id, list)
  }

  const derivedSteps = new Map<string, string[]>()
  const seenDerived = new Set<string>()
  for (const tag of tags) {
    const rule = tag.derived
    if (!rule || seenDerived.has(tag.id)) continue
    seenDerived.add(tag.id)
    const inputs = new Set<string>()

    const checkInputs = (ids: readonly string[] | undefined) => {
      if (!ids) return
      for (const id of ids) {
        inputs.add(id)
        const matches = byId.get(id)
        const target = matches?.length === 1 ? matches[0] : undefined
        if (!id.trim() || !target || target.dataType !== 'bool' || (target.access !== 'ro' && target.access !== 'rw')) {
          issues.push({
            tagId: tag.id,
            inputTagId: id,
            field: 'derived',
            message: `派生信号「${tag.id}」引用的「${id}」必须是唯一存在且可读取的布尔信号。`,
          })
        }
      }
    }

    const checkMatch = (on: readonly string[] | undefined, off: readonly string[] | undefined) => {
      checkInputs(on)
      checkInputs(off)
      if (hasOverlap(on, off)) {
        issues.push({
          tagId: tag.id,
          field: 'derived',
          message: `派生信号「${tag.id}」不能要求同一信号同时为真和假。`,
        })
      }
    }

    if (tag.access !== 'ro') {
      issues.push({ tagId: tag.id, field: 'access', message: `派生信号「${tag.id}」必须设为只读（ro）。` })
    }
    const hasHardwareAddress = Boolean(tag.address?.s7 || tag.address?.modbus || tag.address?.ads)
    if (rule.combineWithSource && (tag.dataType !== 'bool' || !hasHardwareAddress)) {
      issues.push({
        tagId: tag.id,
        field: 'derived',
        message: `派生信号「${tag.id}」只有具备硬件地址的布尔信号才能合并原始读数。`,
      })
    }

    const hasMatches = rule.allTrue !== undefined || rule.allFalse !== undefined
    const hasIntOpts = rule.cases !== undefined || rule.defaultValue !== undefined
    if (rule.op === 'allTrue' || rule.op === 'anyTrue') {
      if (tag.dataType !== 'bool' || !rule.inputs?.length || hasMatches || hasIntOpts) {
        issues.push({
          tagId: tag.id,
          field: 'derived',
          message: `派生信号「${tag.id}」必须是布尔类型，且只使用非空的 inputs 列表作为条件。`,
        })
      }
      checkInputs(rule.inputs)
    } else if (rule.op === 'boolMatch') {
      checkMatch(rule.allTrue, rule.allFalse)
      if (tag.dataType !== 'bool' || inputs.size === 0 || rule.inputs !== undefined || hasIntOpts) {
        issues.push({
          tagId: tag.id,
          field: 'derived',
          message: `派生信号「${tag.id}」必须是布尔类型，且只使用 allTrue 或 allFalse 指定至少一个条件。`,
        })
      }
    } else if (rule.op === 'intCases') {
      const isInt = tag.dataType === 'int16' || tag.dataType === 'uint16' || tag.dataType === 'int32' || tag.dataType === 'uint32'
      if (!isInt || !rule.cases?.length || hasMatches || rule.inputs !== undefined) {
        issues.push({
          tagId: tag.id,
          field: 'derived',
          message: `派生信号「${tag.id}」必须是整数类型，且只使用非空的 cases 列表作为条件。`,
        })
      }
      if (rule.defaultValue !== undefined && !intInRange(rule.defaultValue, tag.dataType)) {
        issues.push({
          tagId: tag.id,
          field: 'derived',
          message: `派生信号「${tag.id}」的结果 ${rule.defaultValue} 超出 ${tag.dataType} 的范围。`,
        })
      }
      for (const branch of rule.cases ?? []) {
        checkMatch(branch.allTrue, branch.allFalse)
        if (!intInRange(branch.value, tag.dataType)) {
          issues.push({
            tagId: tag.id,
            field: 'derived',
            message: `派生信号「${tag.id}」的结果 ${branch.value} 超出 ${tag.dataType} 的范围。`,
          })
        }
      }
    } else {
      issues.push({ tagId: tag.id, field: 'derived', message: `派生信号「${tag.id}」的计算方式无效。` })
    }

    derivedSteps.set(tag.id, [...inputs])
  }

  // Kahn's algorithm cycle detection matching DerivedTagPlan.cs
  const remaining = new Map<string, number>()
  const dependents = new Map<string, string[]>()
  const queue: string[] = []
  for (const [id, inputs] of derivedSteps) {
    let count = 0
    for (const input of inputs) {
      if (!derivedSteps.has(input)) continue
      const list = dependents.get(input) ?? []
      list.push(id)
      dependents.set(input, list)
      count += 1
    }
    remaining.set(id, count)
    if (count === 0) queue.push(id)
  }
  let resolved = 0
  while (queue.length > 0) {
    const id = queue.shift()!
    resolved += 1
    for (const next of dependents.get(id) ?? []) {
      const nextCount = (remaining.get(next) ?? 0) - 1
      remaining.set(next, nextCount)
      if (nextCount === 0) queue.push(next)
    }
  }
  if (resolved < derivedSteps.size) {
    for (const [id, count] of remaining) {
      if (count > 0) {
        issues.push({
          tagId: id,
          field: 'derived',
          message: `派生信号「${id}」存在循环依赖或依赖了循环中的信号。`,
        })
      }
    }
  }

  return issues
}
