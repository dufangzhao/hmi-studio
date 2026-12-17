import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SimulatorDrawer } from './SimulatorDrawer'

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
