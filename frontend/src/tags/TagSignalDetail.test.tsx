import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { boolTag, draftScreen, editableDevices, runtimeValues, tempTag } from './tagFixtures'
import { TagCreateForm, TagSignalDetail } from './TagSignalDetail'
import { screenReferencesForTag } from './tagRefs'

function detail(tag = tempTag): string {
  return renderToStaticMarkup(
    <TagSignalDetail
      tag={tag}
      devices={editableDevices()}
      values={runtimeValues()}
      refs={screenReferencesForTag(draftScreen(), tag.id)}
      refsLoading={false}
      refsError={null}
      busy={false}
      onRetryRefs={() => {}}
      onApply={() => {}}
      onCopy={() => {}}
      onDelete={() => {}}
      onBack={() => {}}
    />,
  )
}

describe('signal detail', () => {
  it('shows the English type short name with the TwinCAT explanation as help', () => {
    const html = detail()
    expect(html).toMatch(/<option value="float32"[^>]*selected=""[^>]*>float<\/option>/)
    expect(html).toContain('32 位浮点数，对应 TwinCAT REAL')
    expect(html).toContain('float = TwinCAT REAL')
    expect(html).not.toContain('REAL32')
  })

  it('presents Modbus before S7 and explains Beckhoff mapping and zero-based hex offsets', () => {
    const html = detail()
    expect(html).toContain('Modbus 区域')
    expect(html).toContain('0x8000 / 16#8000')
    expect(html).toContain('32768')
    expect(html).toContain('变量名不等于寄存器地址')
    expect(html).toContain('S7 地址（非倍福首选路径）')
    expect(html.indexOf('Modbus 区域')).toBeLessThan(html.indexOf('S7 地址（非倍福首选路径）'))
  })

  it('does not auto-fill 32768 or invent an area/byte order', () => {
    const html = detail()
    expect(html).toContain('value="410"')
    expect(html).not.toContain('value="32768"')
    expect(html).toContain('<option value="ABCD" selected="">ABCD</option>')
    expect(html).toContain('<option value="inputRegister" selected="">输入寄存器（只读字）</option>')
  })

  it('shows the unsaved screen references and keeps delete protection visible', () => {
    const html = detail()
    expect(html).toContain('主接线图')
    expect(html).toContain('当前画面（未保存）')
    expect(html).toContain('2 处')
  })

  it('offers bool true/false/unset initial values without collapsing false into empty', () => {
    const withAlarm = { ...boolTag, alarm: { enabled: true, onState: true } }
    const html = detail(withAlarm)
    expect(html).toContain('<option value="true" selected="">合（true）</option>')
    expect(html).toContain('未设置')
    expect(html).toContain('动作值')
  })

  it('creates new tags with English type names and a unique id field', () => {
    const html = renderToStaticMarkup(
      <TagCreateForm
        mode="new"
        devices={editableDevices()}
        existingIds={['T02.Temp1', 'T02.PressureOk', 'GEN.Speed']}
        defaultDeviceId="sim-1"
        busy={false}
        onCancel={() => {}}
        onBack={() => {}}
        onCreate={() => {}}
      />,
    )
    expect(html).toContain('新增信号')
    expect(html).toContain('信号编号')
    expect(html).toMatch(/<option value="float32"[^>]*>float<\/option>/)
    expect(html).toMatch(/<option value="float64"[^>]*>double<\/option>/)
    expect(html).not.toContain('dataTypeLabel')
  })
})
