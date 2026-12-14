import { describe, expect, it } from 'vitest'
import { applyTagPatch } from './tagDraft'
import { patchFromForm, tagFormFromTag } from './tagForm'
import { boolTag, doubleTag, modbusDevice, tempTag } from './tagFixtures'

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

describe('register raw type', () => {
  it('sets and clears rawType without touching other Modbus or S7 fields', () => {
    const setForm = { ...tagFormFromTag(tempTag), modbusRawType: 'uint16' as const }
    const set = patchFromForm(setForm, tempTag, modbusDevice)
    expect(set.errors).toEqual([])
    expect(set.patch.address?.modbus).toEqual({ rawType: 'uint16' })
    const applied = applyTagPatch(tempTag, set.patch)
    expect(applied.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 410, byteOrder: 'ABCD', scale: 0.1, bias: 0, rawType: 'uint16',
    })
    expect(applied.address?.s7?.spec).toBe('DB1.DBW6')

    const cleared = patchFromForm({ ...tagFormFromTag(applied), modbusRawType: '' }, applied, modbusDevice)
    expect(cleared.patch.address?.modbus).toEqual({ rawType: null })
    expect(applyTagPatch(applied, cleared.patch).address?.modbus?.rawType).toBeUndefined()
  })

  it('opening a legacy tag and changing only the name never adds rawType or a byte order', () => {
    const form = { ...tagFormFromTag(tempTag), name: 'T02 油温（改名）' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch).toEqual({ name: 'T02 油温（改名）' })
    const applied = applyTagPatch(tempTag, result.patch)
    expect(applied.address?.modbus?.rawType).toBeUndefined()
    expect(applied.address?.modbus?.byteOrder).toBe('ABCD')
  })

  it('allows clearing a previously stored byte order without resurrecting it', () => {
    const form = { ...tagFormFromTag(tempTag), modbusByteOrder: '' as const }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address?.modbus).toEqual({ byteOrder: null })
    expect(applyTagPatch(tempTag, result.patch).address?.modbus?.byteOrder).toBeUndefined()
  })

  it('blocks a rawType in a bit area and offers a clear path', () => {
    const coilWithRawType = {
      ...boolTag,
      address: { modbus: { area: 'coil' as const, offset: 33, rawType: 'uint16' as const } },
    }
    const form = tagFormFromTag(coilWithRawType)
    const blocked = patchFromForm(form, coilWithRawType)
    expect(blocked.errors).toContainEqual(expect.objectContaining({
      field: 'modbusRawType',
      message: expect.stringContaining('数字量区'),
    }))
    const cleared = patchFromForm({ ...form, modbusRawType: '' }, coilWithRawType)
    expect(cleared.errors).toEqual([])
    expect(cleared.patch.address?.modbus).toEqual({ rawType: null })
  })

  it('blocks non-bool types in a bit area with a clear reason', () => {
    const floatCoil = {
      ...tempTag,
      address: { modbus: { area: 'coil' as const, offset: 1 } },
    }
    const result = patchFromForm(tagFormFromTag(floatCoil), floatCoil)
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'dataType',
      message: expect.stringContaining('数字量区只接受 bool'),
    }))
  })

  it('warns about a bool in a register area but does not block saving', () => {
    const boolRegister = {
      ...boolTag,
      address: { modbus: { area: 'holdingRegister' as const, offset: 1, rawType: 'uint16' as const, byteOrder: 'ABCD' as const } },
    }
    const result = patchFromForm(tagFormFromTag(boolRegister), boolRegister, modbusDevice)
    expect(result.errors).toEqual([])
    expect(result.warnings.join('')).toContain('寄存器区不能直接把 bool')
  })

  it('warns when a two-register value has no confirmed byte order', () => {
    const noOrder = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'float32' as const } },
    }
    const result = patchFromForm(tagFormFromTag(noOrder), noOrder, modbusDevice)
    expect(result.errors).toEqual([])
    expect(result.warnings.join('')).toContain('字节顺序')
    expect(result.patch.address).toBeUndefined()
  })

  it('blocks a 32-bit value that crosses the last address 65535', () => {
    const over = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 65535, rawType: 'uint32' as const, byteOrder: 'ABCD' as const } },
    }
    const result = patchFromForm(tagFormFromTag(over), over, modbusDevice)
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'modbusOffset',
      message: expect.stringContaining('65535'),
    }))
  })

  it('changing only the unit does not change scale, but explains the integer conversion', () => {
    const integerSource = {
      ...tempTag,
      unit: '℃',
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'uint16' as const, byteOrder: 'ABCD' as const, scale: 1, bias: 0 } },
    }
    const form = { ...tagFormFromTag(integerSource), unit: 'K' }
    const result = patchFromForm(form, integerSource, modbusDevice)
    expect(result.patch).toEqual({ unit: 'K' })
    expect(result.warnings.join('')).toContain('624')
    expect(applyTagPatch(integerSource, result.patch).address?.modbus?.scale).toBe(1)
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
