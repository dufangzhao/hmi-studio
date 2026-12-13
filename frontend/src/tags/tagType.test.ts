import { describe, expect, it } from 'vitest'
import type { TagDataType } from '../contracts'
import { MODBUS_BECKHOFF_HINT, tagTypeHint, tagTypeLabel, VISIBLE_TAG_TYPES } from './tagType'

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
})
