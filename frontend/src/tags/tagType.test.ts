import { describe, expect, it } from 'vitest'
import type { TagDataType } from '../contracts'
import {
  formatAdsTypeDisplay, mapAdsRawTypeToHmi, MODBUS_BECKHOFF_HINT, tagTypeHint, tagTypeLabel,
  twinCatTypeHint, VISIBLE_TAG_TYPES,
} from './tagType'

describe('visible tag type names', () => {
  it('maps internal schema types to the unified English short names', () => {
    const expected: Record<TagDataType, string> = {
      bool: 'bool',
      int16: 'int16',
      uint16: 'uint16',
      int32: 'int32',
      uint32: 'uint32',
      float32: 'float',
      float64: 'double',
      string: 'string',
    }
    for (const type of VISIBLE_TAG_TYPES) expect(tagTypeLabel(type)).toBe(expected[type])
    expect(VISIBLE_TAG_TYPES).toHaveLength(8)
  })

  it('keeps TwinCAT type explanations in hints only', () => {
    expect(tagTypeHint('float32')).toContain('REAL')
    expect(tagTypeHint('float64')).toContain('LREAL')
    expect(tagTypeHint('float32')).not.toContain('float32')
    expect(tagTypeHint('float64')).not.toContain('float64')
    expect(tagTypeHint('int16')).toContain('INT')
    expect(tagTypeHint('int32')).toContain('DINT')
    expect(tagTypeLabel('float32')).toBe('float')
    expect(tagTypeLabel('float64')).toBe('double')
  })

  it('states the Beckhoff Modbus mapping boundary without inventing addresses', () => {
    expect(MODBUS_BECKHOFF_HINT).toContain('变量名不等于寄存器地址')
    expect(MODBUS_BECKHOFF_HINT).toContain('映射表')
    expect(MODBUS_BECKHOFF_HINT).not.toMatch(/\b40001\b|\b32768\b/)
  })

  it('shows a single TwinCAT equivalent, preferring the matching ADS declaration', () => {
    expect(twinCatTypeHint('uint16')).toBe('对应 TwinCAT UINT')
    expect(twinCatTypeHint('float32')).toBe('对应 TwinCAT REAL')
    expect(twinCatTypeHint('float64')).toBe('对应 TwinCAT LREAL')
    expect(twinCatTypeHint('uint16', ' word ')).toBe('对应 TwinCAT WORD')
    expect(twinCatTypeHint('uint16', 'UINT')).toBe('对应 TwinCAT UINT')
    expect(twinCatTypeHint('string', 'string(64)')).toBe('对应 TwinCAT STRING(64)')
    expect(twinCatTypeHint('float64', 'REAL')).toBeUndefined()
    expect(twinCatTypeHint('int16', 'LINT')).toBeUndefined()
    expect(twinCatTypeHint('uint16', '')).toBeUndefined()
  })
})

function rejectionReason(rawType: string): string {
  const result = mapAdsRawTypeToHmi(rawType)
  expect(result.ok).toBe(false)
  return result.ok ? '' : result.reason
}

describe('ADS raw type mapping', () => {
  it('maps supported scalar types losslessly and normalizes the raw type', () => {
    const scalars: Array<[string, TagDataType]> = [
      ['BOOL', 'bool'], ['BIT', 'bool'],
      ['SINT', 'int16'], ['INT', 'int16'],
      ['USINT', 'uint16'], ['UINT', 'uint16'],
      ['DINT', 'int32'], ['UDINT', 'uint32'],
      ['REAL', 'float32'], ['LREAL', 'float64'],
    ]
    for (const [raw, dataType] of scalars) {
      expect(mapAdsRawTypeToHmi(` ${raw.toLowerCase()} `)).toEqual({
        ok: true, dataType, normalizedRawType: raw,
      })
    }
    for (const raw of ['BYTE', 'WORD', 'DWORD']) {
      expect(mapAdsRawTypeToHmi(raw.toLowerCase())).toEqual({
        ok: true, dataType: raw === 'DWORD' ? 'uint32' : 'uint16',
        normalizedRawType: raw, bitStringSemantic: true,
      })
    }
  })

  it('accepts NEL and BOM padding around ADS raw types', () => {
    for (const raw of ['\u0085REAL\u0085', '\uFEFF\u0085\uFEFFREAL', '\uFEFF real \u0085']) {
      expect(mapAdsRawTypeToHmi(raw)).toEqual({
        ok: true, dataType: 'float32', normalizedRawType: 'REAL',
      })
    }
    expect(mapAdsRawTypeToHmi('\u0085string(64)\uFEFF')).toEqual({
      ok: true, dataType: 'string', normalizedRawType: 'STRING(64)', stringLength: 64,
    })
  })

  it('maps STRING and STRING(N) with an explicit default of 80 bytes', () => {
    expect(mapAdsRawTypeToHmi('STRING')).toEqual({
      ok: true, dataType: 'string', normalizedRawType: 'STRING', stringLength: 80,
    })
    expect(mapAdsRawTypeToHmi(' string(64) ')).toEqual({
      ok: true, dataType: 'string', normalizedRawType: 'STRING(64)', stringLength: 64,
    })
    expect(mapAdsRawTypeToHmi('STRING(1)')).toMatchObject({ ok: true, stringLength: 1 })
    expect(mapAdsRawTypeToHmi('STRING(65535)')).toMatchObject({ ok: true, stringLength: 65535 })
  })

  it('rejects 64-bit integers instead of silently truncating them', () => {
    for (const raw of ['LINT', 'ULINT', 'LWORD']) {
      const reason = rejectionReason(raw)
      expect(reason).toContain(raw)
      expect(reason).toMatch(/53 位|安全整数|精度/)
      expect(reason).toContain('截断')
    }
  })

  it('rejects wide strings and time types with explicit reasons', () => {
    expect(rejectionReason('WSTRING')).toMatch(/WSTRING|宽字符串/)
    expect(rejectionReason('WSTRING(64)')).toMatch(/WSTRING|宽字符串/)
    for (const raw of ['TIME', 'LTIME', 'DATE', 'DT', 'TOD']) {
      const reason = rejectionReason(raw)
      expect(reason).toContain(raw)
      expect(reason).toMatch(/时间|暂不支持/)
    }
  })

  it('rejects malformed, leading-zero or out-of-range STRING lengths', () => {
    for (const raw of [
      'STRING(0)', 'STRING(65536)', 'STRING(-1)', 'STRING(abc)', 'STRING()', 'STRING(64',
      'STRING(1.5)', 'STRING( 64 )', 'STRING(080)', 'STRING(9999999999)', 'STRING[80]',
    ]) {
      const reason = rejectionReason(raw)
      expect(reason).toMatch(/1 到 65535|不支持/)
    }
  })

  it('rejects unexpanded composite types and unknown types', () => {
    for (const raw of [
      'STRUCT', 'FB', 'FUNCTION_BLOCK', 'ARRAY[1..3] OF INT', 'ARRAY [0..1] OF REAL',
      'UNION', 'POINTER TO INT', 'FB_Axis', 'ST_Pose',
    ]) {
      const reason = rejectionReason(raw)
      expect(reason).toContain(raw.toUpperCase())
      expect(reason).toMatch(/未展开|不支持/)
    }
    const unknown = rejectionReason('T_MyAlias')
    expect(unknown).toContain('T_MYALIAS')
    expect(unknown).toMatch(/不支持|未展开/)
    expect(rejectionReason('   ')).toContain('不能为空')
    expect(rejectionReason('\u0085')).toContain('不能为空')
    expect(rejectionReason('\uFEFF')).toContain('不能为空')
  })

  it('formats HMI and PLC types for dual display and diagnostics', () => {
    expect(formatAdsTypeDisplay('float64', 'lreal')).toBe('double · LREAL')
    expect(formatAdsTypeDisplay('uint16', 'WORD')).toBe('uint16 · WORD')
    expect(formatAdsTypeDisplay('uint16', 'UINT')).toBe('uint16 · UINT')
    expect(formatAdsTypeDisplay('bool', 'bit')).toBe('bool · BIT')
    expect(formatAdsTypeDisplay('string', 'string(64)')).toBe('string · STRING(64)')
    expect(formatAdsTypeDisplay('int16')).toBe('int16')
    expect(formatAdsTypeDisplay('int16', '   ')).toBe('int16')
    expect(formatAdsTypeDisplay('int16', '\u0085')).toBe('int16')
    expect(formatAdsTypeDisplay('int16', '\uFEFF\u0085\uFEFF')).toBe('int16')
    expect(formatAdsTypeDisplay('float32')).toBe('float')
    expect(formatAdsTypeDisplay('float64', ' \u0085\uFEFF')).toBe('double')
    expect(formatAdsTypeDisplay('float32', '\u0085real\u0085')).toBe('float · REAL')
    expect(formatAdsTypeDisplay('float64', 'T_Alias')).toBe('double · T_Alias')
    expect(formatAdsTypeDisplay('int16', 'LINT')).toBe('int16 · LINT')
  })
})
