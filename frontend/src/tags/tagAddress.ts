import type { TagAddress } from '../contracts'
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

/** 这些示例只说明格式，不能当作现场地址。 */
export const S7_ADDRESS_EXAMPLES: AddressExample[] = [
  { spec: 'DB2.DBX0.0', label: '数据块位', note: 'DB2 的第 0 字节第 0 位；位号只能是 0–7。' },
  { spec: 'DB1.DBW6', label: '数据块字', note: 'DB1 的第 6 字节起的 16 位字。' },
  { spec: 'DB1.DBD8', label: '数据块双字', note: 'DB1 的第 8 字节起的 32 位双字。' },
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

const ABSOLUTE_S7 = /^(?:DB(\d+)\.)?(DB)([XBWD])(\d+)(?:\.(\d+))?$/i
const GLOBAL_S7 = /^([IQM])([XBWD])(\d+)(?:\.(\d+))?$/i
const GLOBAL_BIT_S7 = /^([IQM])(\d+)\.(\d+)$/i
const S7_PREFIX = /^(?:DB\d+\.)?(?:DB[XBWD]|[IQM][XBWD])/i

/** 识别绝对地址；符号寻址只提示核实，不擅自推算设备地址。 */
export function classifyS7Address(spec: string): S7Classification {
  const text = spec.trim()
  if (!text) return { kind: 'empty', message: '' }
  const dbMatch = ABSOLUTE_S7.exec(text)
  const globalMatch = dbMatch ? null : GLOBAL_S7.exec(text)
  const globalBitMatch = dbMatch || globalMatch ? null : GLOBAL_BIT_S7.exec(text)
  if (!dbMatch && !globalMatch && !globalBitMatch) {
    if (S7_PREFIX.test(text) || GLOBAL_BIT_S7.test(text)) {
      return { kind: 'invalid', message: 'S7 地址格式不完整：位地址需写成 DB2.DBX0.0，字地址写成 DB1.DBW6。' }
    }
    return {
      kind: 'symbolic',
      message: '看起来是符号寻址。请对照 PLC 符号表或优化块说明核实，不要按字符串推算绝对地址。',
    }
  }
  if (globalBitMatch) {
    const bit = Number(globalBitMatch[3])
    if (!Number.isInteger(bit) || bit < 0 || bit > 7) {
      return { kind: 'invalid', message: '位号必须在 0–7 之间；字节偏移与位号不要写反。' }
    }
    return { kind: 'absolute', message: '' }
  }
  const area = (dbMatch ? dbMatch[3] : globalMatch![2]).toUpperCase()
  const bitText = dbMatch ? dbMatch[5] : globalMatch![4]
  if (area === 'X') {
    if (bitText === undefined) {
      return { kind: 'invalid', message: '位地址缺少位号：应写成 DB2.DBX0.0 这样的字节.位。' }
    }
    const bit = Number(bitText)
    if (!Number.isInteger(bit) || bit < 0 || bit > 7) {
      return { kind: 'invalid', message: '位号必须在 0–7 之间；字节偏移与位号不要写反。' }
    }
  } else if (bitText !== undefined) {
    return { kind: 'invalid', message: '字节、字、双字地址不带位号；只有 DBX 位地址才写 .0–.7。' }
  }
  return { kind: 'absolute', message: '' }
}

export function describeS7Address(address: TagAddress | undefined): string {
  return address?.s7?.spec?.trim() || ''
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
