import { describe, expect, it } from 'vitest'
import {
  draftKeyAction, formatNumberDraft, hasDraftChange, labelOwnerName, labelTypeName,
  normalizeHexColor, parseNumberDraft, resetAppearancePatch, resetPositionPatch,
  resolveColorDraft, toggleStylePatch,
} from './LabelInspector'

describe('parseNumberDraft', () => {
  it('accepts negative pixel offsets and keeps two decimals', () => {
    expect(parseNumberDraft('-12', { precision: 2 })).toEqual({ ok: true, value: -12 })
    expect(parseNumberDraft('-3.456', { precision: 2 })).toEqual({ ok: true, value: -3.46 })
    expect(parseNumberDraft('0.005', { precision: 2 })).toEqual({ ok: true, value: 0.01 })
  })

  it('clamps font size to 8–48 and decimals to 0–6', () => {
    expect(parseNumberDraft('100', { min: 8, max: 48, integer: true })).toEqual({ ok: true, value: 48 })
    expect(parseNumberDraft('2', { min: 8, max: 48, integer: true })).toEqual({ ok: true, value: 8 })
    expect(parseNumberDraft('11.6', { min: 8, max: 48, integer: true })).toEqual({ ok: true, value: 12 })
    expect(parseNumberDraft('9', { min: 0, max: 6, integer: true })).toEqual({ ok: true, value: 6 })
    expect(parseNumberDraft('-2', { min: 0, max: 6, integer: true })).toEqual({ ok: true, value: 0 })
  })

  it('reports empty and non-numeric drafts instead of committing zero', () => {
    expect(parseNumberDraft('')).toEqual({ ok: false, reason: 'empty' })
    expect(parseNumberDraft('   ')).toEqual({ ok: false, reason: 'empty' })
    expect(parseNumberDraft('abc')).toEqual({ ok: false, reason: 'invalid' })
    expect(parseNumberDraft('Infinity')).toEqual({ ok: false, reason: 'invalid' })
  })
})

describe('normalizeHexColor', () => {
  it('normalizes #RRGGBB and bare hex input to uppercase', () => {
    expect(normalizeHexColor('#a1b2c3')).toBe('#A1B2C3')
    expect(normalizeHexColor('a1b2c3')).toBe('#A1B2C3')
    expect(normalizeHexColor('  #FFAA00  ')).toBe('#FFAA00')
  })

  it('rejects CSS colors and malformed values', () => {
    expect(normalizeHexColor('red')).toBeNull()
    expect(normalizeHexColor('#12345')).toBeNull()
    expect(normalizeHexColor('#GGGGGG')).toBeNull()
    expect(normalizeHexColor('var(--hmi-accent)')).toBeNull()
    expect(normalizeHexColor('')).toBeNull()
  })
})

describe('resolveColorDraft', () => {
  it('clears the style key when the color input is emptied', () => {
    expect(resolveColorDraft('')).toEqual({ kind: 'clear' })
    expect(resolveColorDraft('   ')).toEqual({ kind: 'clear' })
  })

  it('commits a normalized color or reports an invalid format', () => {
    expect(resolveColorDraft(' #a1b2c3 ')).toEqual({ kind: 'set', color: '#A1B2C3' })
    expect(resolveColorDraft('red')).toEqual({ kind: 'invalid' })
  })
})

describe('toggleStylePatch', () => {
  it('writes bold only when it differs from the default off state', () => {
    expect(toggleStylePatch('bold', undefined, false)).toEqual({ style: { bold: true } })
    expect(toggleStylePatch('bold', true, false)).toEqual({ style: { bold: null } })
  })

  it('turns background/border off explicitly and clears them back to the default on', () => {
    expect(toggleStylePatch('background', undefined, true)).toEqual({ style: { background: false } })
    expect(toggleStylePatch('background', false, true)).toEqual({ style: { background: null } })
    expect(toggleStylePatch('border', true, true)).toEqual({ style: { border: false } })
    expect(toggleStylePatch('border', false, true)).toEqual({ style: { border: null } })
  })
})

describe('reset patches', () => {
  it('clears only the two offsets for automatic placement', () => {
    expect(resetPositionPatch()).toEqual({ style: { dx: null, dy: null } })
  })

  it('clears appearance keys without touching the text or readout format', () => {
    expect(resetAppearancePatch()).toEqual({
      style: { fontSize: null, bold: null, color: null, background: null, border: null },
    })
  })
})

describe('draftKeyAction', () => {
  it('confirms on Enter and cancels on Escape', () => {
    expect(draftKeyAction({ key: 'Enter' })).toBe('commit')
    expect(draftKeyAction({ key: 'Escape' })).toBe('cancel')
    expect(draftKeyAction({ key: 'a' })).toBe('none')
  })

  it('never confirms while the Chinese IME is composing a candidate', () => {
    expect(draftKeyAction({ key: 'Enter', isComposing: true })).toBe('none')
    expect(draftKeyAction({ key: 'Enter', keyCode: 229 })).toBe('none')
    expect(draftKeyAction({ key: 'Escape', isComposing: true })).toBe('none')
  })

  it('leaves Shift+Enter alone', () => {
    expect(draftKeyAction({ key: 'Enter', shiftKey: true })).toBe('none')
  })
})

describe('hasDraftChange', () => {
  it('does not write an unchanged value on blur', () => {
    expect(hasDraftChange(false, 'T02', 'T02')).toBe(false)
    expect(hasDraftChange(true, 'T02', 'T02')).toBe(false)
    expect(hasDraftChange(true, 'T02 试验变', 'T02')).toBe(true)
  })
})

describe('labelTypeName', () => {
  it('uses equipment, power and switch wording for the same label kind', () => {
    expect(labelTypeName('label', 'equipment-image')).toBe('设备名称')
    expect(labelTypeName('label', 'state-equipment')).toBe('设备名称')
    expect(labelTypeName('label', 'power-source')).toBe('电源名称')
    expect(labelTypeName('label', 'breaker-qf')).toBe('开关位号')
    expect(labelTypeName('label', 'busbar')).toBe('名称')
  })

  it('names readouts and indicators separately', () => {
    expect(labelTypeName('subtitle', 'equipment-image')).toBe('规格说明')
    expect(labelTypeName('value', 'equipment-image')).toBe('读数说明')
    expect(labelTypeName('led', 'equipment-image')).toBe('状态灯说明')
    expect(labelTypeName('badge', 'equipment-image')).toBe('状态说明')
    expect(labelTypeName('text', 'text-label')).toBe('独立文字')
  })
})

describe('labelOwnerName', () => {
  it('prefers the device label, then independent text, then the manifest name', () => {
    expect(labelOwnerName({ id: 'n1', props: { label: 'T02 主变压器' } }, '实物图')).toBe('T02 主变压器')
    expect(labelOwnerName({ id: 'n1', props: { text: '备注' } }, '文字标注')).toBe('备注')
    expect(labelOwnerName({ id: 'n1', props: {} }, '实物图')).toBe('实物图')
    expect(labelOwnerName({ id: 'n1', props: { label: '   ' } }, undefined)).toBe('n1')
  })
})

describe('formatNumberDraft', () => {
  it('keeps an unset style key visibly empty instead of materializing a default', () => {
    expect(formatNumberDraft(undefined)).toBe('')
    expect(formatNumberDraft(12)).toBe('12')
    expect(formatNumberDraft(-8)).toBe('-8')
  })
})
