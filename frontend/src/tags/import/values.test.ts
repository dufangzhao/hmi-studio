import { describe, expect, it } from 'vitest'
import { buildAutoMapping, buildMappingWarnings, detectHeaderContext } from './columns'
import type { ParsedTagRow } from './types'
import {
  normalizeByteOrder,
  normalizeDataType,
  normalizeModbusArea,
  normalizeRawType,
  parseModbusAddress,
  parseZeroBasedOffset,
  tagTypeLabel,
} from './values'

const headerRow = (cells: string[]): ParsedTagRow[] => [{ rowNumber: 1, cells }]

describe('可见类型短名与 TwinCAT 类型别名', () => {
  it('统一输出 bool、整型、float、double、string，内部仍为项目 float32/float64', () => {
    expect(tagTypeLabel('bool')).toBe('bool')
    expect(tagTypeLabel('int16')).toBe('int16')
    expect(tagTypeLabel('uint16')).toBe('uint16')
    expect(tagTypeLabel('int32')).toBe('int32')
    expect(tagTypeLabel('uint32')).toBe('uint32')
    expect(tagTypeLabel('float32')).toBe('float')
    expect(tagTypeLabel('float64')).toBe('double')
    expect(tagTypeLabel('string')).toBe('string')
  })

  it('接受项目与 TwinCAT 的常见写法，且 INT 映射为 int16 而不是 int32', () => {
    const cases: [string, string][] = [
      ['BOOL', 'bool'], ['bool', 'bool'], ['Boolean', 'bool'],
      ['INT', 'int16'], ['int16', 'int16'],
      ['UINT', 'uint16'], ['uint16', 'uint16'],
      ['DINT', 'int32'], ['int32', 'int32'],
      ['UDINT', 'uint32'], ['uint32', 'uint32'],
      ['REAL', 'float32'], ['float', 'float32'], ['float32', 'float32'],
      ['LREAL', 'float64'], ['double', 'float64'], ['float64', 'float64'],
      ['STRING', 'string'], ['string', 'string'],
    ]
    for (const [raw, expected] of cases) {
      expect(normalizeDataType(raw)).toEqual({ ok: true, value: expected })
    }
    expect(normalizeDataType('INT')).not.toEqual({ ok: true, value: 'int32' })
  })

  it('拒绝不会静默强转的字节/位串/字类型', () => {
    for (const raw of ['BYTE', 'SINT', 'USINT', 'BITSTRING', 'WORD', 'DWORD']) {
      const parsed = normalizeDataType(raw)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) {
        expect(parsed.message).toContain('不会按位宽静默强转')
      }
    }
  })

  it('无法识别类型时保留单元格原文，建议列表只用短名', () => {
    const parsed = normalizeDataType('float32_Custom')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) {
      expect(parsed.message).toContain('「float32_Custom」')
      expect(parsed.message).toContain('float、double')
      expect(parsed.message).not.toMatch(/\bfloat(?:32|64)\b/)
    }
  })

  it('四种字节序均接受大小写混合并统一输出大写', () => {
    for (const value of ['ABCD', 'BADC', 'CDAB', 'DCBA'] as const) {
      for (const raw of [value, value.toLowerCase(), `${value[0]}${value.slice(1).toLowerCase()}`]) {
        expect(normalizeByteOrder(raw)).toEqual({ ok: true, value })
      }
    }
    expect(normalizeByteOrder(' abcd ')).toEqual({ ok: true, value: 'ABCD' })
    expect(normalizeByteOrder('aBcD')).toEqual({ ok: true, value: 'ABCD' })
    expect(normalizeByteOrder('ACBD').ok).toBe(false)
  })
})

describe('寄存器原始类型', () => {
  it('接受英文短名与 TwinCAT 同义写法，float 统一为 float32', () => {
    const cases: [string, string][] = [
      ['INT', 'int16'], ['int16', 'int16'],
      ['UINT', 'uint16'], ['uint16', 'uint16'],
      ['DINT', 'int32'], ['int32', 'int32'],
      ['UDINT', 'uint32'], ['uint32', 'uint32'],
      ['REAL', 'float32'], ['float', 'float32'], ['float32', 'float32'],
    ]
    for (const [raw, expected] of cases) {
      expect(normalizeRawType(raw)).toEqual({ ok: true, value: expected })
    }
  })

  it('“随变量类型”和旧写法均表示显式清除，空单元格保留原值', () => {
    for (const raw of ['随变量类型', '随信号类型', '跟随信号', '自动', 'auto', 'none', '未设置']) {
      expect(normalizeRawType(raw)).toEqual({ ok: true, value: null })
    }
  })

  it('拒绝 bool、字符串、64 位和位串，不静默截断', () => {
    for (const raw of ['BOOL', 'STRING', 'LREAL', 'double', 'WORD', 'DWORD', 'BYTE']) {
      const parsed = normalizeRawType(raw)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.message).toMatch(/不适用|暂不支持|无法识别/)
    }
  })
})

describe('Modbus 零基十六进制偏移', () => {  it('0x8000 与 16#8000 在零基模式解释为数值 32768', () => {
    expect(parseModbusAddress('0x8000', 'offset')).toEqual({ ok: true, value: { offset: 32768 } })
    expect(parseModbusAddress('16#8000', 'offset')).toEqual({ ok: true, value: { offset: 32768 } })
    expect(parseZeroBasedOffset('0x8000')).toEqual({ ok: true, value: 32768 })
    expect(parseZeroBasedOffset('16#8000')).toEqual({ ok: true, value: 32768 })
  })

  it('边界值 0xFFFF 可用，0x10000 越界拒绝', () => {
    expect(parseModbusAddress('0xffff', 'offset')).toEqual({ ok: true, value: { offset: 65535 } })
    expect(parseZeroBasedOffset('0xFFFF')).toEqual({ ok: true, value: 65535 })
    const over = parseModbusAddress('0x10000', 'offset')
    expect(over.ok).toBe(false)
    if (!over.ok) expect(over.message).toContain('0xFFFF')
    const offsetOver = parseZeroBasedOffset('0x10000')
    expect(offsetOver.ok).toBe(false)
    if (!offsetOver.ok) expect(offsetOver.message).toContain('0xFFFF')
    expect(parseZeroBasedOffset('0xFFFFFFFFFFFFFFFF').ok).toBe(false)
  })

  it('非零基规则遇到十六进制明确报错，不进行二次换算', () => {
    for (const mode of ['modbus-area', 'modbus-1-based'] as const) {
      const parsed = parseModbusAddress('0x8000', mode)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.message).toContain('二次换算')
    }
  })

  it('符号名与 %MW 不会被当成数值地址', () => {
    for (const raw of ['%MW100', 'MAIN.fbMotor.nSpeed', 'GVL.mb_Input_Coils']) {
      const parsed = parseModbusAddress(raw, 'offset')
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.message).toContain('不会自动把它换算成 Modbus')
    }
  })
})

describe('倍福 TF6250 区域名称与中文表头', () => {
  it('映射 Digital inputs / Digital outputs / Input registers / Output registers', () => {
    expect(normalizeModbusArea('Digital inputs')).toEqual({ ok: true, value: 'discreteInput' })
    expect(normalizeModbusArea('Digital outputs (coils)')).toEqual({ ok: true, value: 'coil' })
    expect(normalizeModbusArea('Input registers')).toEqual({ ok: true, value: 'inputRegister' })
    expect(normalizeModbusArea('Output registers')).toEqual({ ok: true, value: 'holdingRegister' })
  })

  it.each([
    ['信号编号', '信号名称', '设备编号'],
    ['变量编号', '变量名称', '数据源编号'],
  ])('中文基础表头可直接自动匹配（%s、%s、%s）', (id, name, source) => {
    const rows = headerRow([id, name, source, '数据类型', '读写权限', '分组', '单位', '初始值'])
    const mapping = buildAutoMapping(rows, 0)
    expect(Object.values(mapping)).toEqual([
      'id', 'name', 'deviceId', 'dataType', 'access', 'group', 'unit', 'initialValue',
    ])
  })

  it('识别寄存器原始类型表头，且不会和 Modbus 区域混用', () => {
    const rows = headerRow(['信号编号', '寄存器原始类型', 'Modbus 区域', 'rawType'])
    const mapping = buildAutoMapping(rows, 0)
    expect(mapping[1]).toBe('modbusRawType')
    expect(mapping[2]).toBe('modbusArea')
    // 同一字段只采用最左侧一列，重复列留给用户手动处理。
    expect(mapping[3]).toBeNull()
  })

  it('西门子 PLCTags 的 Name/Comment/Path/Logical Address 有明确含义', () => {
    const rows = headerRow(['Name', 'Path', 'Data Type', 'Logical Address', 'Comment'])
    const mapping = buildAutoMapping(rows, 0, ['PLCTags'], 0)
    expect(Object.values(mapping)).toEqual(['id', 'group', 'dataType', 's7Spec', 'name'])
  })

  it('软件中的可写/可访问标志不会被自动映射为 HMI 读写权限', () => {
    const rows = headerRow(['信号编号', 'Accessible from HMI', '可写', '读写权限'])
    const mapping = buildAutoMapping(rows, 0)
    expect(mapping[1]).toBeNull()
    expect(mapping[2]).toBeNull()
    expect(mapping[3]).toBe('access')
    const headers = rows[0].cells.map(String)
    const warnings = buildMappingWarnings(headers, mapping, detectHeaderContext([], 0, headers))
    expect(warnings.join('')).toContain('不会据此授予')
  })
})
