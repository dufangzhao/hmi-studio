import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { TagDeviceView } from './TagDeviceView'
import { editableDevices, editableTags } from './tagFixtures'

function markup(selectedId: string | null = 'meter-mb-1'): string {
  return renderToStaticMarkup(
    <TagDeviceView
      devices={editableDevices()}
      tags={editableTags()}
      selectedId={selectedId}
      mode={selectedId ? 'existing' : null}
      busy={false}
      onSelect={() => {}}
      onAdd={() => {}}
      onCreate={() => {}}
      onApply={() => {}}
      onDelete={() => {}}
      onBack={() => {}}
      onCancelCreate={() => {}}
    />,
  )
}

describe('device view', () => {
  it('puts Modbus TCP first and states the Beckhoff mapping boundary', () => {
    const html = markup()
    expect(html.indexOf('value="modbus-tcp"')).toBeLessThan(html.indexOf('value="s7"'))
    expect(html.indexOf('value="modbus-tcp"')).toBeLessThan(html.indexOf('value="simulator"'))
    expect(html).toContain('倍福 TwinCAT 通过实际 Modbus 映射表通信')
    expect(html).toContain('变量名不等于寄存器地址')
    expect(html).toContain('编辑参数不会连接现场设备')
  })

  it('renders protocol labels and endpoints without adding a fake protocol', () => {
    const html = markup('sim-1')
    expect(html).toContain('模拟器')
    expect(html).toContain('西门子 S7')
    expect(html).toContain('Modbus TCP')
    expect(html).toContain('本地模拟')
    expect(html).not.toContain('OPC UA')
    expect(html).not.toContain('ADS')
  })

  it('shows Modbus TCP host and station fields only for that protocol', () => {
    const html = markup('meter-mb-1')
    expect(html).toContain('主机地址')
    expect(html).toContain('站号（Unit ID）')
    expect(html).toContain('value="192.168.1.20"')
    expect(html).not.toContain('placeholder="COM1"')
    expect(html).not.toContain('波特率')
  })

  it('offers an explicit new device form with an empty host instead of a fake address', () => {
    const html = renderToStaticMarkup(
      <TagDeviceView
        devices={editableDevices()}
        tags={editableTags()}
        selectedId={null}
        mode="new"
        busy={false}
        onSelect={() => {}}
        onAdd={() => {}}
        onCreate={() => {}}
        onApply={() => {}}
        onDelete={() => {}}
        onBack={() => {}}
        onCancelCreate={() => {}}
      />,
    )
    expect(html).toContain('新增设备')
    expect(html).toContain('<option value="modbus-tcp" selected="">Modbus TCP</option>')
    expect(html).toContain('placeholder="192.168.1.20"')
    expect(html).not.toContain('value="192.168.1.20"')
  })
})
