import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SimulatorDrawer } from './SimulatorDrawer'

it.each(['simulator', 'modbus-tcp'] as const)('shows a paused %s source even with drift on', protocol => {
  const html = renderToStaticMarkup(<SimulatorDrawer
    tags={[{ id: '3D_1KM_IA', name: 'A相电流', dataType: 'float64', deviceId: 'sim-2', access: 'ro' }]}
    controlCatalog={{ tags: new Map(), screenBlocks: new Map(), duplicates: new Set(), live: false, verified: true,
      devices: [protocol === 'simulator' ? { id: 'sim-2', protocol, enabled: false }
        : { id: 'sim-2', protocol, enabled: false, modbus: { unitId: 1, host: '127.0.0.1', port: 502 } }] }}
    values={{}} drift driftCount={0} driftPending={false} onDriftChange={() => {}} onOpenDevice={() => {}}
    onClose={() => {}} onNotify={() => {}} />)
  expect(html).toContain('0 个变量参与')
  expect(html).toContain('sim-2')
  expect(html).toContain('已暂停采集')
  expect(html).toContain('管理数据源')
})

it('仿真面板显示类型短名和已有的 ADS 原始类型，保留用户名称', () => {
  const html = renderToStaticMarkup(
    <SimulatorDrawer
      tags={[
        { id: 'A', name: 'float32 温度', dataType: 'float32', deviceId: 'sim', access: 'ro' },
        { id: 'B', name: '转速', dataType: 'float64', deviceId: 'plc', access: 'ro',
          address: { ads: { symbolPath: 'GVL.Speed', rawType: 'LREAL' } } },
      ]}
      values={{}}
      drift={false}
      driftPending={false}
      onDriftChange={() => {}}
      onClose={() => {}}
      onNotify={() => {}}
    />,
  )
  expect(html).toContain('>float32 温度</span>')
  expect(html).toContain('>float</span>')
  expect(html).toContain('>double · LREAL</span>')
})
