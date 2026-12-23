import { describe, expect, it } from 'vitest'
import {
  classifyS7Address, describeAddress, describeAdsAddress, describeS7Address, formatModbusOffset, MODBUS_AREA_HEX_HINT,
  MODBUS_AREA_RELATION_HINTS, modbusNumberingHint, offsetToReference, parseModbusOffset, parseS7StringLengthFromSpec,
} from './tagAddress'

describe('Modbus zero-based offset parsing', () => {
  it('accepts explicit hexadecimal zero-based offsets and stores a number', () => {
    expect(parseModbusOffset('0x8000')).toMatchObject({ ok: true, value: 32768, source: 'hex' })
    expect(parseModbusOffset('16#8000')).toMatchObject({ ok: true, value: 32768, source: 'hex' })
    expect(parseModbusOffset(' 0X8000 ')).toMatchObject({ ok: true, value: 32768, source: 'hex' })
    expect(parseModbusOffset('0x0001')).toMatchObject({ ok: true, value: 1, source: 'hex' })
    expect(parseModbusOffset('32768')).toMatchObject({ ok: true, value: 32768, source: 'decimal' })
  })

  it('does not treat plain hexadecimal-looking text as hex without a prefix', () => {
    expect(parseModbusOffset('8000')).toMatchObject({ ok: true, value: 8000, source: 'decimal' })
    expect(parseModbusOffset('8A')).toMatchObject({ ok: false, value: null })
  })

  it('rejects malformed, negative and out-of-range offsets', () => {
    expect(parseModbusOffset('0x').ok).toBe(false)
    expect(parseModbusOffset('0x10000').ok).toBe(false)
    expect(parseModbusOffset('16#FFFFF').ok).toBe(false)
    expect(parseModbusOffset('-1').ok).toBe(false)
    expect(parseModbusOffset('1.5').ok).toBe(false)
  })

  it('treats an empty offset as unset, not as zero', () => {
    expect(parseModbusOffset('')).toMatchObject({ ok: true, value: null })
  })

  it('shows the decimal value while keeping the hex reading available', () => {
    expect(formatModbusOffset(32768)).toBe('32768（0x8000）')
    expect(formatModbusOffset(410)).toBe('410')
  })

  it('warns about 4xxxx/3xxxx reference numbers without converting them', () => {
    expect(modbusNumberingHint('holdingRegister', 40001)).toContain('不会自动减 40001')
    expect(modbusNumberingHint('inputRegister', 30001)).toContain('不会自动减 30001')
    expect(modbusNumberingHint('holdingRegister', 32768)).toBeNull()
    expect(modbusNumberingHint('inputRegister', 32768)).toBeNull()
    expect(modbusNumberingHint('inputRegister', 30001, 'hex')).toBeNull()
    expect(modbusNumberingHint('holdingRegister', 50000)).toBeNull()
    expect(modbusNumberingHint('coil', 0)).toBeNull()
  })

  it('explains region-specific reference numbering only for explicit checks', () => {
    expect(offsetToReference('holdingRegister', 0)).toContain('40001')
    expect(offsetToReference('coil', 0)).toContain('00001')
    expect(offsetToReference('inputRegister', 32768)).toContain('62769')
  })

  it('documents that the same 0x8000 may exist in several TF6250 regions', () => {
    expect(MODBUS_AREA_HEX_HINT).toContain('0x8000')
    expect(MODBUS_AREA_HEX_HINT).toContain('32768')
    expect(MODBUS_AREA_HEX_HINT).toContain('必须先选区域')
    for (const hint of Object.values(MODBUS_AREA_RELATION_HINTS)) expect(hint.length).toBeGreaterThan(8)
  })
})

describe('S7 address classification', () => {
  it('accepts absolute bit, byte, word, double-word and DBS string addresses', () => {
    expect(classifyS7Address('DB2.DBX0.0').kind).toBe('absolute')
    expect(classifyS7Address('DB1.DBW6').kind).toBe('absolute')
    expect(classifyS7Address('DB1.DBD8').kind).toBe('absolute')
    expect(classifyS7Address('DB1.DBS16.20').kind).toBe('absolute')
    expect(classifyS7Address('DB1.DBS16').kind).toBe('absolute')
    expect(classifyS7Address('%DB10.DBD4').kind).toBe('absolute')
    expect(classifyS7Address('M10.0').kind).toBe('absolute')
    expect(classifyS7Address('IW4').kind).toBe('absolute')
    expect(parseS7StringLengthFromSpec('DB1.DBS16.20')).toBe(20)
    expect(parseS7StringLengthFromSpec('DB1.DBS16')).toBeNull()
  })

  it('rejects out-of-range bits, invalid DBS lengths and bits on word addresses', () => {
    expect(classifyS7Address('DB2.DBX0.8').kind).toBe('invalid')
    expect(classifyS7Address('DB2.DBX0').kind).toBe('invalid')
    expect(classifyS7Address('DB1.DBW6.0').kind).toBe('invalid')
    expect(classifyS7Address('DB1.DBS16.0').kind).toBe('invalid')
    expect(classifyS7Address('DB1.DBS16.255').kind).toBe('invalid')
    expect(classifyS7Address('DBS16.20').kind).toBe('invalid')
  })

  it('describes S7 address with optional stringLength, scale and bias', () => {
    expect(describeS7Address({ s7: { spec: 'DB1.DBS16', stringLength: 20 } })).toBe('DB1.DBS16 · 长度 20')
    expect(describeS7Address({ s7: { spec: 'DB1.DBS16.20', stringLength: 20 } })).toBe('DB1.DBS16.20')
    expect(describeS7Address({ s7: { spec: 'DB1.DBW6', scale: 0.1, bias: -5 } })).toBe('DB1.DBW6 · 比例 ×0.1 · 偏置 -5')
  })

  it('flags symbolic addressing for manual verification instead of inferring an address', () => {
    const result = classifyS7Address('"Motor".Speed')
    expect(result.kind).toBe('symbolic')
    expect(result.message).toContain('核实')
  })
})

describe('Beckhoff ADS address description', () => {
  it('describes symbolPath and rawType without inventing addresses', () => {
    expect(describeAdsAddress({
      ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' },
    })).toBe('ADS GVL.Temp · LREAL')
    expect(describeAdsAddress({
      ads: { symbolPath: 'MAIN.fbAxis.fPos', rawType: 'REAL' },
    })).toBe('ADS MAIN.fbAxis.fPos · REAL')
  })

  it('shows an optional STRING length once without duplicating STRING(N)', () => {
    expect(describeAdsAddress({
      ads: { symbolPath: 'GVL.Name', rawType: 'STRING', stringLength: 64 },
    })).toBe('ADS GVL.Name · STRING(64)')
    expect(describeAdsAddress({
      ads: { symbolPath: 'GVL.Name', rawType: 'string', stringLength: 32 },
    })).toBe('ADS GVL.Name · STRING(32)')
    expect(describeAdsAddress({
      ads: { symbolPath: 'GVL.Name', rawType: 'STRING(64)', stringLength: 64 },
    })).toBe('ADS GVL.Name · STRING(64)')
    expect(describeAdsAddress({
      ads: { symbolPath: 'GVL.Name', rawType: 'STRING' },
    })).toBe('ADS GVL.Name · STRING')
  })

  it('is included in describeAddress alongside existing S7 and Modbus formats', () => {
    expect(describeAddress({ ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' } }))
      .toBe('ADS GVL.Temp · LREAL')
    expect(describeAddress({
      s7: { spec: 'DB1.DBW6' },
      modbus: { area: 'inputRegister', offset: 410, byteOrder: 'ABCD' },
      ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' },
    })).toBe('输入寄存器（只读字） · 偏移 410 · 字节序 ABCD｜S7 DB1.DBW6｜ADS GVL.Temp · LREAL')
    expect(describeAddress(undefined)).toBe('未配置')
    expect(describeAdsAddress(undefined)).toBe('')
    expect(describeAddress({ ads: { symbolPath: '  ', rawType: '  ' } })).toBe('未配置')
  })
})
