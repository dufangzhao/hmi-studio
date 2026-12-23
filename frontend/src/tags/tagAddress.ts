import type { S7Address, TagAddress, TagDataType } from '../contracts'
import type { ModbusArea, ModbusByteOrder, ModbusWriteFunc } from './tagDraft'
import { rawTypeLabel } from './modbusMapping'

export interface AddressExample {
  spec: string
  label: string
  note: string
}

export const MODBUS_AREA_LABELS: Record<ModbusArea, string> = {
  coil: '线圈（可读写位）',
  discreteInput: '离散输入（只读位）',
  holdingRegister: '保持寄存器（可读写字）',
  inputRegister: '输入寄存器（只读字）',
}

export const MODBUS_AREAS: ModbusArea[] = ['coil', 'discreteInput', 'holdingRegister', 'inputRegister']

export const MODBUS_AREA_RELATION_HINTS: Record<ModbusArea, string> = {
  coil: '线圈：可读写的位区域。倍福映射表中的输出位可能落在此区，具体以实际映射表为准。',
  discreteInput: '离散输入：只读位区域。倍福映射表中的输入位可能落在此区，具体以实际映射表为准。',
  holdingRegister: '保持寄存器：可读写的 16 位字区域，过程数据常落在此区。',
  inputRegister: '输入寄存器：只读的 16 位字区域。倍福映射表的只读过程数据可能落在此区。',
}

export const MODBUS_AREA_HEX_HINT =
  'TF6250 映射表的不同区域都可能有 0x8000。必须先选区域，再按零基偏移填写 0x8000 / 16#8000；系统统一保存为十进制 32768，不会自动套到某个区，也不会猜测高低字顺序。'


export const MODBUS_BYTE_ORDERS: ModbusByteOrder[] = ['ABCD', 'BADC', 'CDAB', 'DCBA']

export const MODBUS_WRITE_FUNCS: { value: ModbusWriteFunc; label: string }[] = [
  { value: 'fc05', label: 'FC05 写单个线圈' },
  { value: 'fc06', label: 'FC06 写单个寄存器' },
  { value: 'fc16', label: 'FC16 写多个寄存器' },
]

export const S7_CPU_OPTIONS = ['S7-1200', 'S7-1500', 'S7-300', 'S7-400', 'S7-200Smart'] as const

const S7_ALLOWED_CPUS = new Set([
  'S7-1200', 'S7-1500', 'S7-300', 'S7-400', 'S7-200SMART',
  'S71200', 'S71500', 'S7300', 'S7400', 'S7200SMART',
])

const CANONICAL_IPV4 = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

/** 与后端 `S7AddressParser.ValidDevice` 对齐：忽略大小写，不自动去除首尾空白。 */
export function isValidS7Cpu(cpu: string): boolean {
  return S7_ALLOWED_CPUS.has(cpu.toUpperCase())
}

/** 与后端 `S7AddressParser.ValidDevice` 对齐：规范点分十进制 IPv4，拒绝 0.0.0.0、255.255.255.255、前导零、空白与主机名。 */
export function s7HostError(host: string): string | null {
  if (!host || !host.trim()) return '请填写西门子 PLC 的 IPv4 地址（例如 192.168.10.20）。'
  if (host !== host.trim()) return 'PLC 地址不能包含首尾空白字符。'
  if (host === '0.0.0.0' || host === '255.255.255.255') {
    return `PLC 地址不能为 ${host}，请填写实际目标 IPv4 地址。`
  }
  if (!CANONICAL_IPV4.test(host)) {
    return 'PLC 地址必须是规范点分十进制 IPv4 地址（不接受主机名、IPv6 或多余前导零，例如 192.168.10.20）。'
  }
  return null
}

/** 这些示例只说明格式，不能当作现场地址。 */
export const S7_ADDRESS_EXAMPLES: AddressExample[] = [
  { spec: 'DB2.DBX0.0', label: '数据块位', note: 'DB2 的第 0 字节第 0 位；位号只能是 0–7。' },
  { spec: 'DB1.DBW6', label: '数据块字', note: 'DB1 的第 6 字节起的 16 位字。' },
  { spec: 'DB1.DBD8', label: '数据块双字', note: 'DB1 的第 8 字节起的 32 位双字。' },
  { spec: 'DB1.DBS16.20', label: '数据块字符串', note: 'DB1 第 16 字节起、最大长度 20 的 S7 STRING（长度 1–254，也可省略 .20 改用 stringLength）。' },
  { spec: 'M10.0', label: '位存储器', note: 'M 区第 10 字节第 0 位；I/Q 区写法相同。' },
]

export const MODBUS_ADDRESS_EXAMPLES: AddressExample[] = [
  { spec: '保持寄存器 · 偏移 0', label: '从 0 起', note: 'Modbus 请求里的起始地址是 0；40001 只在部分手册里对应偏移 0。' },
  { spec: '输入寄存器 · 偏移 410', label: '当前示例点表', note: '示例工程已有变量使用 410 等偏移；不要批量减 1 或减 40001。' },
  { spec: '线圈 · 偏移 0', label: '布尔量', note: '线圈和离散输入按位寻址，偏移同样从 0 起。' },
]

export type S7AddressKind = 'empty' | 'absolute' | 'symbolic' | 'invalid'

export interface S7Classification {
  kind: S7AddressKind
  message: string
}

const S7_ABSOLUTE_PARSER = /^%?(?:DB([+-]?\d+)\.DB([XBWDS])|([IQM])([XBWD]?))([0-9.+-]*)$/i
const S7_PREFIX = /^%?(?:DB(?:\d+\.)?DB[XBWDS]|DB[XBWDS]|[IQM][XBWD])/i
const S7_DBS_PATTERN = /^%?DB(\d+)\.DBS(\d+)(?:\.(\d+))?$/i
const S7_MAX_DB = 65535
const S7_MAX_BYTE_LIMIT = 1 << 21 // 2097152

export interface S7ParsedMapping {
  area: string
  areaCode: number
  dbNumber: number
  byteOffset: number
  bit: number | null
  byteLength: number
  bitOffset: number
  bitWidth: number
}

export type S7ParseResult =
  | { ok: true; mapping: S7ParsedMapping; recognizable: true }
  | {
      ok: false
      recognizable: boolean
      field: 'spec' | 'stringLength' | 'scale' | 'bias'
      message: string
    }

function parseUnsignedInt(text: string): number | null {
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/**
 * 与后端 `S7AddressParser.TryParse` 对齐的完整 S7 地址校验。
 * - `dataType` 传入时校验地址宽度与信号类型匹配、24 位字节占用上限、`stringLength` 以及 `scale/bias`。
 * - `dataType` 省略时按预留地址模式（`TryParseReservation`）仅校验可识别绝对地址的语法与边界。
 */
export function parseS7Address(address: S7Address, dataType?: TagDataType): S7ParseResult {
  const spec = (address.spec ?? '').trim()
  const match = S7_ABSOLUTE_PARSER.exec(spec)
  const dbText = match?.[1]
  const dbKind = match?.[2]
  const areaText = match?.[3]
  const globalKind = match?.[4]
  const offsetText = match?.[5] ?? ''
  const kind = (dbKind ?? globalKind ?? '').toUpperCase()
  const isDb = dbText !== undefined
  const recognizable = spec.length === 0 || (
    match !== null && (isDb || kind.length > 0 || spec.includes('.') || spec.startsWith('%'))
  ) || S7_PREFIX.test(spec)

  if (!match) {
    return {
      ok: false,
      recognizable,
      field: 'spec',
      message: recognizable
        ? '请填写 S7 绝对地址，例如 DB1.DBX0.3、DB1.DBW2、DB1.DBS16.20 或 MW10。'
        : '请填写 S7 绝对地址（例如 DB1.DBX0.3、DB1.DBW2、DB1.DBS16.20 或 MW10）；符号地址请对照 PLC 符号表换算为绝对地址。',
    }
  }

  const parts = offsetText.split('.')
  let block = 0
  if (isDb) {
    const parsedDb = parseUnsignedInt(dbText)
    if (parsedDb === null || parsedDb > S7_MAX_DB) {
      return {
        ok: false,
        recognizable: true,
        field: 'spec',
        message: 'S7 数据块编号须在 0 到 65535 之间，字节范围须在 0 到 2097151 之间。',
      }
    }
    block = parsedDb
  }
  const start = parseUnsignedInt(parts[0] ?? '')
  if (start === null || start >= S7_MAX_BYTE_LIMIT) {
    return {
      ok: false,
      recognizable: true,
      field: 'spec',
      message: 'S7 数据块编号须在 0 到 65535 之间，字节范围须在 0 到 2097151 之间。',
    }
  }

  let bit: number | null = null
  let length: number | undefined = address.stringLength
  if (kind === 'X' || kind === '') {
    const bitIndex = parts.length === 2 ? parseUnsignedInt(parts[1] ?? '') : null
    if (parts.length !== 2 || bitIndex === null || bitIndex > 7) {
      return {
        ok: false,
        recognizable: true,
        field: 'spec',
        message: '位号必须在 0–7 之间；S7 位地址应写成 DB1.DBX0.3 或 I0.0。',
      }
    }
    bit = bitIndex
  } else if (kind === 'S') {
    if (parts.length > 2) {
      return {
        ok: false,
        recognizable: true,
        field: 'spec',
        message: 'S7 STRING 须指定 1 到 254 的最大字节数，地址后缀与 stringLength 须一致。',
      }
    }
    if (parts.length === 2) {
      const suffix = parseUnsignedInt(parts[1] ?? '')
      if (suffix === null || suffix < 1 || suffix > 254) {
        return {
          ok: false,
          recognizable: true,
          field: 'spec',
          message: 'S7 STRING 须指定 1 到 254 的最大字节数，地址后缀与 stringLength 须一致。',
        }
      }
      if (length !== undefined && length !== suffix) {
        return {
          ok: false,
          recognizable: true,
          field: 'stringLength',
          message: `S7 字符串长度 ${length} 与地址中的长度 ${suffix} 冲突。`,
        }
      }
      length = suffix
    }
    if (length === undefined || !Number.isInteger(length) || length < 1 || length > 254) {
      return {
        ok: false,
        recognizable: true,
        field: 'stringLength',
        message: 'S7 STRING 须指定 1 到 254 的最大字节数，地址后缀与 stringLength 须一致。',
      }
    }
  } else if (parts.length !== 1) {
    return {
      ok: false,
      recognizable: true,
      field: 'spec',
      message: 'S7 数值地址不应包含位号或长度后缀。',
    }
  }

  const effectiveType: TagDataType = dataType ?? (
    kind === 'X' || kind === '' ? 'bool'
      : kind === 'S' ? 'string'
        : kind === 'D' ? 'uint32'
          : 'uint16'
  )

  if (length !== undefined && kind !== 'S') {
    return {
      ok: false,
      recognizable: true,
      field: 'stringLength',
      message: `S7 地址与信号类型 ${effectiveType} 不匹配，只有 STRING 可以设置 stringLength。`,
    }
  }

  let bytes = 0
  if ((kind === 'X' || kind === '') && effectiveType === 'bool') bytes = 1
  else if (kind === 'B' && (effectiveType === 'int16' || effectiveType === 'uint16')) bytes = 1
  else if (kind === 'W' && (effectiveType === 'int16' || effectiveType === 'uint16')) bytes = 2
  else if (kind === 'D' && (effectiveType === 'int32' || effectiveType === 'uint32' || effectiveType === 'float32')) bytes = 4
  else if ((kind === 'D' || kind === 'B') && effectiveType === 'float64' && isDb) bytes = 8
  else if (kind === 'S' && effectiveType === 'string' && length !== undefined) bytes = length + 2

  if (bytes === 0) {
    return {
      ok: false,
      recognizable: true,
      field: 'spec',
      message: `S7 地址与信号类型 ${effectiveType} 不匹配，只有 STRING 可以设置 stringLength。`,
    }
  }

  if (start > S7_MAX_BYTE_LIMIT - bytes) {
    return {
      ok: false,
      recognizable: true,
      field: 'spec',
      message: 'S7 地址占用范围超过 24 位寻址上限。',
    }
  }

  const scale = address.scale ?? 1
  const bias = address.bias ?? 0
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale === 0) {
    return {
      ok: false,
      recognizable: true,
      field: 'scale',
      message: 'S7 比例必须为非零有限数字。',
    }
  }
  if (typeof bias !== 'number' || !Number.isFinite(bias)) {
    return {
      ok: false,
      recognizable: true,
      field: 'bias',
      message: 'S7 偏置必须为有限数字。',
    }
  }
  if (effectiveType === 'bool' || effectiveType === 'string') {
    if (scale !== 1) {
      return {
        ok: false,
        recognizable: true,
        field: 'scale',
        message: '布尔和字符串信号只能使用默认比例（1）和偏置（0）。',
      }
    }
    if (bias !== 0) {
      return {
        ok: false,
        recognizable: true,
        field: 'bias',
        message: '布尔和字符串信号只能使用默认比例（1）和偏置（0）。',
      }
    }
  }

  const upperArea = (areaText ?? '').toUpperCase()
  const areaCode = upperArea === 'I' ? 0x81 : upperArea === 'Q' ? 0x82 : upperArea === 'M' ? 0x83 : 0x84
  const area = upperArea || `DB${block}`
  const bitOffset = start * 8 + (bit ?? 0)
  const bitWidth = bit !== null ? 1 : bytes * 8
  return {
    ok: true,
    recognizable: true,
    mapping: { area, areaCode, dbNumber: block, byteOffset: start, bit, byteLength: bytes, bitOffset, bitWidth },
  }
}

export function isS7StringSpec(spec: string): boolean {
  return S7_DBS_PATTERN.test(spec.trim())
}

export function parseS7StringLengthFromSpec(spec: string): number | null {
  const match = S7_DBS_PATTERN.exec(spec.trim())
  if (!match || match[3] === undefined) return null
  const len = Number(match[3])
  return Number.isInteger(len) ? len : null
}

/** 识别绝对地址；符号寻址只提示核实，不擅自推算设备地址。允许裸 DB1.DBS16 待配对 stringLength。 */
export function classifyS7Address(spec: string): S7Classification {
  const text = spec.trim()
  if (!text) return { kind: 'empty', message: '' }
  const bareDbs = /^%?DB(\d+)\.DBS(\d+)$/i.exec(text)
  const parsed = parseS7Address({ spec: text, ...(bareDbs ? { stringLength: 1 } : {}) })
  if (parsed.ok) return { kind: 'absolute', message: '' }
  if (parsed.recognizable) return { kind: 'invalid', message: parsed.message }
  return {
    kind: 'symbolic',
    message: '看起来是符号寻址。请对照 PLC 符号表或优化块说明核实，不要按字符串推算绝对地址。',
  }
}

export function describeS7Address(address: TagAddress | undefined): string {
  const s7 = address?.s7
  const spec = s7?.spec?.trim() || ''
  if (!spec) return ''
  const parts = [spec]
  if (s7?.stringLength !== undefined && parseS7StringLengthFromSpec(spec) === null) {
    parts.push(`长度 ${s7.stringLength}`)
  }
  if (s7?.scale !== undefined) parts.push(`比例 ×${s7.scale}`)
  if (s7?.bias !== undefined) parts.push(`偏置 ${s7.bias >= 0 ? '+' : ''}${s7.bias}`)
  return parts.join(' · ')
}

export function describeModbusAddress(address: TagAddress | undefined): string {
  const modbus = address?.modbus
  if (!modbus) return ''
  const offsetText = modbus.bitOffset !== undefined
    ? `${modbus.offset}.bit${modbus.bitOffset}${modbus.offset >= 0x1000 ? `（0x${modbus.offset.toString(16).toUpperCase()}）` : ''}`
    : formatModbusOffset(modbus.offset)
  const parts = [`${MODBUS_AREA_LABELS[modbus.area] ?? modbus.area} · 偏移 ${offsetText}`]
  if (modbus.rawType) parts.push(`原始 ${rawTypeLabel(modbus.rawType)}`)
  if (modbus.byteOrder) parts.push(`字节序 ${modbus.byteOrder}`)
  if (modbus.scale !== undefined) parts.push(`比例 ×${modbus.scale}`)
  if (modbus.bias !== undefined) parts.push(`偏置 ${modbus.bias >= 0 ? '+' : ''}${modbus.bias}`)
  if (modbus.writeFunc) parts.push(`写入 ${modbus.writeFunc.toUpperCase()}`)
  return parts.join(' · ')
}

/** Beckhoff ADS 符号地址摘要；裸 STRING 附加已保存的 stringLength 便于识别。 */
export function describeAdsAddress(address: TagAddress | undefined): string {
  const ads = address?.ads
  if (!ads) return ''
  const symbolPath = typeof ads.symbolPath === 'string' ? ads.symbolPath.trim() : ''
  let rawType = typeof ads.rawType === 'string' ? ads.rawType.trim() : ''
  if (/^STRING$/i.test(rawType) && ads.stringLength !== undefined && ads.stringLength !== null) {
    rawType = `STRING(${ads.stringLength})`
  }
  if (!symbolPath && !rawType) return ''
  return `ADS ${symbolPath} · ${rawType}`
}

export function describeAddress(address: TagAddress | undefined): string {
  const s7 = describeS7Address(address)
  const modbus = describeModbusAddress(address)
  const ads = describeAdsAddress(address)
  const parts: string[] = []
  if (modbus) parts.push(modbus)
  if (s7) parts.push(`S7 ${s7}`)
  if (ads) parts.push(ads)
  return parts.length > 0 ? parts.join('｜') : '未配置'
}

/**
 * 只提示疑似 4xxxx/3xxxx 参考编号，绝不自动换算。
 * 十六进制输入明确按零基偏移解释；TF6250 的 0x8000（32768）不能被误报成 3xxxx 编号。
 */
export function modbusNumberingHint(
  area: ModbusArea | '',
  offset: number | null,
  source: 'decimal' | 'hex' = 'decimal',
): string | null {
  if (offset === null || !Number.isFinite(offset)) return null
  if (source === 'hex') return null
  if (area === 'holdingRegister' && offset >= 40001 && offset <= 49999) {
    return `偏移 ${offset} 看起来像 4xxxx 参考编号。若手册规定 40001 对应保持寄存器偏移 0，请把偏移改为 0；系统不会自动减 40001。`
  }
  if (area === 'inputRegister' && offset >= 30001 && offset <= 39999 && offset !== 0x8000) {
    return `偏移 ${offset} 看起来像 3xxxx 参考编号。若手册规定 30001 对应输入寄存器偏移 0，请把偏移改为 0；系统不会自动减 30001。`
  }
  return null
}

export function offsetToReference(area: ModbusArea, offset: number): string | null {
  if (!Number.isInteger(offset) || offset < 0) return null
  switch (area) {
    case 'coil': return `00001 + ${offset} = ${String(offset + 1).padStart(5, '0')}（0xxxx 规则）`
    case 'discreteInput': return `10001 + ${offset} = ${String(10001 + offset)}（1xxxx 规则）`
    case 'inputRegister': return `30001 + ${offset} = ${String(30001 + offset)}（3xxxx 规则）`
    case 'holdingRegister': return `40001 + ${offset} = ${String(40001 + offset)}（4xxxx 规则）`
  }
}

export interface ParsedNumber {
  ok: boolean
  value: number | null
  message?: string
}

/** 空文本等于“未设置”，与数字 0 严格区分。 */
export interface ParsedModbusOffset {
  ok: boolean
  value: number | null
  source: 'decimal' | 'hex'
  /** 原始输入，用于在界面回显（保留 0x / 16# 写法）。 */
  raw: string
  message?: string
}

/**
 * Modbus 偏移只接受“从 0 起”的数值。十六进制必须带显式前缀，
 * 0x8000 / 16#8000 都解析为 32768；绝不套用 4xxxx/3xxxx 参考编号规则。
 */
export function parseModbusOffset(text: string): ParsedModbusOffset {
  const raw = text.trim()
  if (!raw) return { ok: true, value: null, source: 'decimal', raw }
  const hexMatch = /^(?:0x|16#)([0-9a-f]+)$/i.exec(raw)
  if (hexMatch) {
    const value = Number.parseInt(hexMatch[1], 16)
    if (!Number.isFinite(value) || value < 0 || value > 0xffff) {
      return { ok: false, value: null, source: 'hex', raw, message: '十六进制偏移需在 0x0000–0xFFFF 之间。' }
    }
    return { ok: true, value, source: 'hex', raw }
  }
  if (/^0x|^16#/i.test(raw)) {
    return { ok: false, value: null, source: 'hex', raw, message: '十六进制偏移格式不完整，请写成 0x8000 或 16#8000。' }
  }
  if (!/^\d+$/.test(raw)) {
    return {
      ok: false,
      value: null,
      source: 'decimal',
      raw,
      message: '偏移需填写从 0 起的整数；十六进制请写成 0x8000 或 16#8000。',
    }
  }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value > 0xffff) {
    return { ok: false, value: null, source: 'decimal', raw, message: 'Modbus 偏移需在 0–65535 之间。' }
  }
  return { ok: true, value, source: 'decimal', raw }
}

/** 表单回显：始终给出十进制；较大的值附带十六进制便于和映射表核对。 */
export function formatModbusOffset(value: number): string {
  if (!Number.isInteger(value) || value < 0) return String(value)
  return value >= 0x1000 ? `${value}（0x${value.toString(16).toUpperCase()}）` : String(value)
}

export function parseOptionalNumber(text: string, label: string): ParsedNumber {
  const trimmed = text.trim()
  if (!trimmed) return { ok: true, value: null }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { ok: false, value: null, message: `${label}需填写有效数字。` }
  return { ok: true, value }
}

export function parseInteger(text: string, label: string, min: number, max: number): ParsedNumber {
  const parsed = parseOptionalNumber(text, label)
  if (!parsed.ok || parsed.value === null) return parsed
  if (!Number.isInteger(parsed.value)) return { ok: false, value: null, message: `${label}需填写整数。` }
  if (parsed.value < min || parsed.value > max) {
    return { ok: false, value: null, message: `${label}需在 ${min}–${max} 之间。` }
  }
  return parsed
}

export function parseS7Bit(spec: string): number | null {
  const match = /\.(\d+)$/.exec(spec.trim())
  return match ? Number(match[1]) : null
}
