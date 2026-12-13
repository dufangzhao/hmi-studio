import { describe, expect, it } from 'vitest'
import type { ScreenNode } from '../contracts'
import { dragLabelPatch, patchLabelProps, readEditableLabel, readLabelStyle } from './editableLabels'

function node(widgetId: string, props: ScreenNode['props'] = {}): ScreenNode {
  return {
    id: 'device', widgetId, x: 0, y: 0, width: 100, height: 80, props,
    tagBindings: { temp1: 'motor.temperature', fault: 'motor.fault' },
  }
}

describe('editable labels', () => {
  it('拖动结束时只对实际移动的方向保留两位小数', () => {
    const style = { dx: 3.25, dy: 0.256789, bold: true }
    const source = node('equipment-image', { labelStyle: style })
    const move = dragLabelPatch(style, { x: -101.99993896484375, y: 0.00006103515625 })
    expect(patchLabelProps(source, 'label', move)).toEqual({ labelStyle: { ...style, dx: -98.75 } })
    expect(dragLabelPatch({}, { x: -43.99994, y: 12.3456 })).toEqual({ style: { dx: -44, dy: 12.35 } })
    expect(patchLabelProps(source, 'label', dragLabelPatch(style, { x: 0, y: 0 }))).toBe(source.props)
  })

  it('reads manifest defaults and leaves the original props untouched when nothing changes', () => {
    const source = node('breaker-qf', { labelStyle: { dx: 4 } })
    const label = readEditableLabel(source, 'label')
    expect(label).toEqual({ kind: 'label', text: '1QF', style: { dx: 4 } })
    expect(patchLabelProps(source, 'label', { text: label?.text, style: { dx: 4, dy: null } })).toBe(source.props)
    expect(readEditableLabel(source, 'subtitle')).toBeUndefined()
    expect(readEditableLabel(source, 'fault')).toBeUndefined()
  })

  it('writes the original overlay index and preserves readings, slots, connection points and sibling labels', () => {
    const other = { kind: 'badge', label: '状态', x: 0.2, y: 0.4 }
    const reading = {
      kind: 'value', slot: 'temp1', x: 0.8, y: 0.1, unit: '°C', decimals: 1, labelStyle: { dy: 10 },
    }
    const points = [{ id: 'top', side: 'top', offset: 0.25 }]
    const source = node('state-equipment', { label: '设备', connectionPoints: points, overlays: [null, reading, other] })
    expect(readEditableLabel(source, 'overlay:1')).toEqual({
      kind: 'value', slot: 'temp1', text: '', unit: '°C', decimals: 1, style: { dy: 10 },
    })
    expect(readEditableLabel(source, 'overlay:0')).toBeUndefined()
    expect(readEditableLabel(source, 'overlay:01')).toBeUndefined()
    const next = patchLabelProps(source, 'overlay:1', {
      text: '油温', unit: '℃', decimals: 3, style: { dx: -4.5 },
    })
    expect(next).toEqual({
      ...source.props,
      overlays: [null, { ...reading, label: '油温', unit: '℃', decimals: 3, labelStyle: { dx: -4.5, dy: 10 } }, other],
    })
    expect(next.connectionPoints).toBe(points)
    expect((next.overlays as unknown[])[2]).toBe(other)
    expect(source.props.overlays).toEqual([null, reading, other])
    expect(source.tagBindings).toEqual({ temp1: 'motor.temperature', fault: 'motor.fault' })
  })

  it('uses independent style fields and removes the style when its last setting is cleared', () => {
    const source = node('equipment-image', { labelStyle: { dy: 8 }, subtitleStyle: { bold: true, dx: 12 } })
    const edited = patchLabelProps(source, 'subtitle', { style: { dx: null, bold: false, color: '#0aB921' } })
    expect(edited).toEqual({ labelStyle: { dy: 8 }, subtitleStyle: { bold: false, color: '#0aB921' } })
    expect(patchLabelProps({ ...source, props: edited }, 'subtitle', { style: { bold: null, color: null } }))
      .toEqual({ labelStyle: { dy: 8 } })
  })

  it('only accepts own, allowlisted style fields and valid measurements', () => {
    const inherited = Object.assign(Object.create({ dx: 12, bold: true }), {
      dy: Infinity, fontSize: 49, color: 'red', border: false,
    })
    const source = node('equipment-image', {
      labelStyle: inherited,
      overlays: [{ kind: 'led', label: '就绪', slot: 'led1' }, { kind: 'value' }, { kind: '__proto__' }],
    })
    expect(readLabelStyle(source.props, 'label')).toEqual({ border: false })
    expect(readLabelStyle({ labelStyle: JSON.parse('{"color":"#123456","__proto__":{"bold":true},"cursor":"none"}') }, 'label'))
      .toEqual({ color: '#123456' })
    expect(patchLabelProps(source, 'label', { style: Object.assign(Object.create({ bold: true }), {
      fontSize: 7, color: '#abc', dx: NaN, cursor: 'none',
    }) })).toBe(source.props)
    expect(patchLabelProps(source, 'overlay:0', { decimals: 4, unit: 'K' })).toBe(source.props)
    expect(patchLabelProps(source, 'overlay:1', { decimals: 1 })).toBe(source.props)
    expect(patchLabelProps(source, 'overlay:1', { decimals: 6.25 })).toBe(source.props)
    expect(readEditableLabel(source, 'overlay:2')).toMatchObject({ kind: 'badge' })
    expect(patchLabelProps(source, 'overlay:2', { decimals: 4, unit: 'K' })).toBe(source.props)
    expect(patchLabelProps(source, '__proto__', { text: '无效' })).toBe(source.props)
  })

  it('keeps legacy readout precision until the user chooses a supported precision', () => {
    const overlay = { kind: 'value', slot: 'temp1', decimals: 8 }
    const source = node('equipment-image', { overlays: [overlay] })
    expect(patchLabelProps(source, 'overlay:0', { text: '温度' })).toEqual({
      overlays: [{ ...overlay, label: '温度' }],
    })
    expect(patchLabelProps(source, 'overlay:0', { decimals: 1 })).toEqual({
      overlays: [{ ...overlay, decimals: 1 }],
    })
  })

  it('uses the native text field for an independent text annotation', () => {
    const source = node('text-label', { fontSize: 16 })
    expect(readEditableLabel(source, 'text')).toEqual({ kind: 'text', text: '文字标注', style: {} })
    expect(patchLabelProps(source, 'text', { text: '两行\n标注', style: { dx: 24 } }))
      .toEqual({ fontSize: 16, text: '两行\n标注' })
    expect(patchLabelProps(node('breaker-qf'), 'text', { text: '普通标注' })).toEqual({})
  })
})
