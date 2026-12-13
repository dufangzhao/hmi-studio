import { describe, expect, it } from 'vitest'
import { applyTagPatch } from './tagDraft'
import { patchFromForm, tagFormFromTag } from './tagForm'
import { boolTag, doubleTag, tempTag } from './tagFixtures'

describe('tag detail form preserves original data until explicitly applied', () => {
  it('produces an empty patch when the form is only opened', () => {
    for (const tag of [tempTag, boolTag, doubleTag]) {
      const form = tagFormFromTag(tag)
      const result = patchFromForm(form, tag)
      expect(result.errors).toEqual([])
      expect(result.patch).toEqual({})
    }
  })

  it('changing only the name leaves all nested optional fields untouched', () => {
    const form = { ...tagFormFromTag(tempTag), name: 'T02 油温（改名）' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch).toEqual({ name: 'T02 油温（改名）' })
    expect(applyTagPatch(tempTag, result.patch)).toEqual({ ...tempTag, name: 'T02 油温（改名）' })
  })

  it('does not rewrite the original tag when a field is edited locally', () => {
    const form = { ...tagFormFromTag(tempTag), modbusScale: '0.01' }
    patchFromForm(form, tempTag)
    expect(tempTag.address?.modbus?.scale).toBe(0.1)
  })

  it('keeps the S7 address when the Modbus area is left empty', () => {
    const form = { ...tagFormFromTag(tempTag), modbusArea: '' as const }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address).toEqual({ modbus: null })
    expect(applyTagPatch(tempTag, result.patch).address?.s7?.spec).toBe('DB1.DBW6')
  })
})

describe('Modbus offset input', () => {
  it('stores explicit hexadecimal zero-based offsets as numbers', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '0x8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors).toEqual([])
    expect(result.patch.address?.modbus?.offset).toBe(32768)
    expect(result.warnings.join('\n')).toContain('32768')
    expect(applyTagPatch(tempTag, result.patch).address?.modbus).toMatchObject({
      area: 'inputRegister',
      offset: 32768,
      byteOrder: 'ABCD',
      scale: 0.1,
      bias: 0,
    })
  })

  it('accepts 16#8000 and shows the decimal result in warnings', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '16#8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors).toEqual([])
    expect(result.patch.address?.modbus?.offset).toBe(32768)
    expect(result.warnings.join('\n')).toContain('零基偏移')
  })

  it('rejects malformed hexadecimal and does not invent a value', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '0xZZ' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors.some((issue) => issue.field === 'modbusOffset')).toBe(true)
    expect(result.patch.address?.modbus?.offset).toBeUndefined()
  })

  it('requires an explicit area before an offset can be applied', () => {
    const form = { ...tagFormFromTag(tempTag), modbusArea: '' as const, modbusOffset: '0x8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address).toEqual({ modbus: null })
    expect(result.patch.address?.modbus).toBeNull()
  })
})

describe('initial value empty, zero and false stay distinct', () => {
  it('saves zero as a numeric value, not as cleared', () => {
    const form = { ...tagFormFromTag(tempTag), initialValue: '0' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.initialValue).toBe(0)
  })

  it('saves false for a bool and keeps false distinct from cleared', () => {
    const falseForm = { ...tagFormFromTag(boolTag), initialValue: 'false' }
    expect(patchFromForm(falseForm, boolTag).patch.initialValue).toBe(false)
    const clearedForm = { ...tagFormFromTag(boolTag), initialValue: '', initialValueCleared: true }
    expect(patchFromForm(clearedForm, boolTag).patch.initialValue).toBeNull()
  })

  it('clears an existing numeric initial value explicitly', () => {
    const form = { ...tagFormFromTag(tempTag), initialValue: '', initialValueCleared: true }
    expect(patchFromForm(form, tempTag).patch.initialValue).toBeNull()
  })
})

describe('alarm and history edits', () => {
  it('disables alarm without deleting thresholds already stored', () => {
    const form = { ...tagFormFromTag(tempTag), alarmEnabled: false }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.alarm).toEqual({ enabled: false })
    const next = applyTagPatch(tempTag, result.patch)
    expect(next.alarm).toEqual({ ...tempTag.alarm, enabled: false })
  })

  it('removes the alarm block only through the explicit remove action', () => {
    const form = { ...tagFormFromTag(tempTag), alarmConfigured: false }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.alarm).toBeNull()
    expect(applyTagPatch(tempTag, result.patch).alarm).toBeUndefined()
  })

  it('requires an interval when history is enabled in interval mode', () => {
    const form = {
      ...tagFormFromTag(doubleTag),
      historyMode: 'interval' as const,
      historyIntervalSec: '',
    }
    const result = patchFromForm(form, doubleTag)
    expect(result.errors.some((issue) => issue.field === 'history.interval')).toBe(true)
  })

  it('keeps existing history mode and interval when disabling', () => {
    const form = { ...tagFormFromTag(doubleTag), historyEnabled: false }
    const result = patchFromForm(form, doubleTag)
    expect(result.patch.history?.enabled).toBe(false)
    expect(applyTagPatch(doubleTag, result.patch).history?.intervalSec).toBe(10)
    expect(applyTagPatch(doubleTag, result.patch).history?.mode).toBe('interval')
  })
})
