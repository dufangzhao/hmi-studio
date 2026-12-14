import type { ModbusRawType, TagAccess, TagAddress, TagAlarm, TagDataType, TagQuality } from '../../contracts'
import type { ParsedCell, ModbusNumberingMode } from './types'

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

const TYPE_LABELS: Record<TagDataType, string> = {
  bool: 'bool',
  int16: 'int16',
  uint16: 'uint16',
  int32: 'int32',
  uint32: 'uint32',
  float32: 'float',
  float64: 'double',
  string: 'string',
}

/** 界面、预览、模板与导出的统一可见类型短名；内部仍保存 schema 的 float32/float64。 */
export function tagTypeLabel(type: TagDataType): string {
  return TYPE_LABELS[type]
}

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
    message: `数据类型「${raw}」无法识别；可用 bool、int16、uint16、int32、uint32、float、double、string（也接受 float32/float64 与 TwinCAT 的 BOOL/INT/UINT/DINT/UDINT/REAL/LREAL/STRING）。`,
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
  '随信号类型', '随信号', '跟随信号', '跟随信号类型', '自动', 'auto', 'none', '不设置', '未设置',
])

/**
 * 寄存器原始类型。空单元格不调用本函数（保留旧值）；显式写“随信号类型”才清除。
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
    message: `寄存器原始类型「${raw}」无法识别；可用 int16、uint16、int32、uint32、float（也接受 TwinCAT 的 INT、UINT、DINT、UDINT、REAL，或写“随信号类型”清除）。`,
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
 * S7 绝对地址检查。可识别的格式检查数字与位索引；符号寻址只提示核对，
 * 绝不推算或改写地址。
 */
export function checkS7Spec(raw: string, dataType: TagDataType): S7CheckResult {
  const clean = raw.trim().replace(/^%/, '')
  const upper = clean.toUpperCase()
  const bitAddress = /^DB\d+\.DBX\d+\.[0-7]$/.test(upper)
    || /^(M|I|Q|E|A|PI|PQ)\d+\.[0-7]$/.test(upper)
  const wordAddress = /^DB\d+\.DB[BDW]\d+$/.test(upper)
    || /^(M|I|Q|E|A|PI|PQ)[BDW]\d+$/.test(upper)

  if (!bitAddress && !wordAddress) {
    const looksLikeAbsolute = /^DB/i.test(clean)
      || /\bDB[BDWX]\b/i.test(clean)
      || /^(M|I|Q|E|A|PI|PQ)[BDW]?\d+/i.test(clean)
    if (looksLikeAbsolute) {
      return {
        error: `S7 地址「${raw}」格式无效；位地址示例 %DB2.DBX0.0（位 0–7），字地址示例 %DB1.DBW6。`,
      }
    }
    return {
      warning: `S7 地址「${raw}」不是可识别的绝对地址（可能是符号寻址），请对照 PLC 工程核实；导入不会推算地址。`,
    }
  }

  if (dataType === 'bool' && wordAddress) {
    return { warning: `开关量使用字地址「${raw}」较为少见，请确认位地址或数据类型。` }
  }
  if (dataType !== 'bool' && bitAddress) {
    return { warning: `数值量使用位地址「${raw}」较为少见，请确认是否为字/双字地址。` }
  }
  return {}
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
