import { describe, expect, it } from 'vitest'
import type { TagRuntimeValue } from '../contracts'
import { formatTagValue, isInterlockActive, isQualityReliable } from './quality'

const telemetry: TagRuntimeValue = { id: 'tag', value: 24.125, quality: 'simulated', tsMs: 1 }

describe('tag quality', () => {
  it.each(['bad', 'uncertain'] as const)('suppresses values and blocks a %s interlock', (quality) => {
    expect(formatTagValue({ ...telemetry, quality }, { unit: 'kV', decimals: 1 })).toBe('----')
    expect(isInterlockActive({ ...telemetry, value: false, quality })).toBe(true)
  })

  it('formats reliable values with decimals, format and unit', () => {
    expect(isQualityReliable('simulated')).toBe(true)
    expect(formatTagValue(telemetry, { format: '0.00', unit: 'kV' })).toBe('24.13 kV')
    expect(formatTagValue(telemetry, { format: 'F1' })).toBe('24.1')
    expect(formatTagValue(telemetry, { format: 'F3', decimals: 1 })).toBe('24.1')
    expect(formatTagValue({ ...telemetry, value: 12_345, quality: 'good' }, { format: 'N1' })).toBe('12,345.0')
  })

  it('distinguishes active, clear, unbound and unavailable configured interlocks', () => {
    expect(isInterlockActive({ ...telemetry, value: true })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: false })).toBe(false)
    expect(isInterlockActive(undefined)).toBe(false)
    expect(isInterlockActive(undefined, true)).toBe(true)
  })

  // P1-2：与 CommandGateway 对齐——只有可靠 false 才算未联锁。
  it('treats any non-false or unreliable interlock value as active', () => {
    expect(isInterlockActive({ ...telemetry, value: null, quality: 'simulated' })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: null, quality: 'good' })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: 0, quality: 'good' })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: 'false', quality: 'good' })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: false, quality: 'bad' })).toBe(true)
    expect(isInterlockActive({ ...telemetry, value: false, quality: 'simulated' })).toBe(false)
  })
})
