import { describe, expect, it } from 'vitest'
import type { NumericDataType, TagDefinition } from '../contracts'
import { VARIABLE_DRAG_MIME, variableWidget } from './variableWidget'

function tag(
  overrides: Partial<TagDefinition> & Pick<TagDefinition, 'id' | 'dataType' | 'access'>,
): TagDefinition {
  return { name: overrides.id, deviceId: 'sim', ...overrides } as TagDefinition
}

function decimalsOf(dataType: NumericDataType, format?: string): unknown {
  const result = variableWidget(tag({ id: 'tag', dataType, access: 'ro', format }))
  return result.ok && result.widgetId === 'numeric-box' ? result.props.decimals : undefined
}

describe('variableWidget', () => {
  it('导出专用变量拖放 MIME', () => {
    expect(VARIABLE_DRAG_MIME).toBe('application/x-hmi-tag-id')
  })

  it.each(['int16', 'uint16', 'int32', 'uint32'] as const)(
    '整数类型 %s 创建默认 0 位小数的数值框并保留编号、名称和单位', (dataType) => {
      expect(variableWidget(tag({
        id: '3AH.U', name: '3AH 母线电压', dataType, access: 'ro', unit: 'kV',
      }))).toEqual({
        ok: true,
        widgetId: 'numeric-box',
        props: { label: '3AH 母线电压', unit: 'kV', decimals: 0 },
        tagBindings: { value: '3AH.U' },
        width: 180,
        height: 56,
      })
    })

  it.each(['float32', 'float64'] as const)(
    '浮点类型 %s 默认 1 位小数，无单位时留空', (dataType) => {
      expect(variableWidget(tag({
        id: 'T01.Temp1', name: 'T01 上层油温', dataType, access: 'rw',
      }))).toEqual({
        ok: true,
        widgetId: 'numeric-box',
        props: { label: 'T01 上层油温', unit: '', decimals: 1 },
        tagBindings: { value: 'T01.Temp1' },
        width: 180,
        height: 56,
      })
    })

  it('简单显示格式保留小数位，复杂或越界格式回落到类型默认值', () => {
    expect(decimalsOf('int16', '0')).toBe(0)
    expect(decimalsOf('float32', '0.0')).toBe(1)
    expect(decimalsOf('float32', '0.00')).toBe(2)
    expect(decimalsOf('float64', '0.000')).toBe(3)
    expect(decimalsOf('float32', 'F2')).toBe(2)
    expect(decimalsOf('float64', 'N3')).toBe(3)
    expect(decimalsOf('float32', 'F100')).toBe(100)
    expect(decimalsOf('float32', `0.${'0'.repeat(100)}`)).toBe(100)
    expect(decimalsOf('float32', '#,##0.00')).toBe(1)
    expect(decimalsOf('int32', '0.0 kW')).toBe(0)
    expect(decimalsOf('int32')).toBe(0)
    expect(decimalsOf('float32', 'F101')).toBe(1)
    expect(decimalsOf('float32', 'F999')).toBe(1)
    expect(decimalsOf('int32', 'F999')).toBe(0)
    expect(decimalsOf('float32', `0.${'0'.repeat(101)}`)).toBe(1)
    expect(decimalsOf('float32', `F${'9'.repeat(400)}`)).toBe(1)
  })

  it('布尔变量创建中性色状态徽标，文案为名称加分隔符和是或否', () => {
    const result = variableWidget(tag({
      id: '3AH.1QF.status', name: '1QF 状态', dataType: 'bool', access: 'ro',
    }))
    expect(result).toEqual({
      ok: true,
      widgetId: 'status-badge',
      props: {
        onText: '1QF 状态 · 是',
        offText: '1QF 状态 · 否',
        onTone: 'accent',
        offTone: 'accent',
      },
      tagBindings: { state: '3AH.1QF.status' },
      width: 168,
      height: 36,
    })
    expect(variableWidget(tag({ id: 'run', name: 'Run', dataType: 'bool', access: 'ro' })))
      .toMatchObject({
        ok: true,
        widgetId: 'status-badge',
        props: { onText: 'Run · 是', offText: 'Run · 否' },
      })
  })

  it('读写权限的显示控件仍只绑定显示槽位', () => {
    const result = variableWidget(tag({ id: 'rw.status', name: '允许', dataType: 'bool', access: 'rw' }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.tagBindings).toEqual({ state: 'rw.status' })
  })

  it('只写变量不创建显示控件', () => {
    for (const dataType of ['bool', 'float32', 'string'] as const) {
      const result = variableWidget(tag({ id: 'cmd', name: '合闸指令', dataType, access: 'wo' }))
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.reason).toMatch(/只写/)
    }
  })

  it('文本类型创建文字标注并绑定 value 槽位，名称为空时回退编号', () => {
    const result = variableWidget(tag({ id: 'name', name: '设备名称', dataType: 'string', access: 'ro' }))
    expect(result).toEqual({
      ok: true,
      widgetId: 'text-label',
      slotKey: 'value',
      label: '文字显示',
      props: { text: '设备名称', variant: 'card', align: 'left' },
      tagBindings: { value: 'name' },
      width: 160,
      height: 36,
    })

    expect(variableWidget(tag({ id: 'status.text', name: '', dataType: 'string', access: 'rw' })))
      .toMatchObject({
        ok: true,
        widgetId: 'text-label',
        slotKey: 'value',
        props: { text: 'status.text', variant: 'card', align: 'left' },
        tagBindings: { value: 'status.text' },
      })
  })

  it('不支持或未知类型拒绝并给出中文原因', () => {
    const result = variableWidget({
      ...tag({ id: 'x', dataType: 'bool', access: 'ro' }),
      dataType: 'int64',
    } as unknown as TagDefinition)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toContain('int64')
    expect(result.reason).toMatch(/不支持/)
  })
})
