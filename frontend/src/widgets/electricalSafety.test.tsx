import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { WidgetRenderProps } from '../contracts'
import Breaker from './breaker-qf'
import PowerSource from './power-source'

const widget: WidgetRenderProps = {
  nodeId: 'node1', width: 64, height: 48, mode: 'run', props: {}, values: {},
  topology: { state: 'energized', ports: { out: 'energized' } },
  selected: false, onOpenFaceplate: () => {},
}

describe('power-source', () => {
  it.each(['energized', 'deenergized', 'unknown'] as const)(
    'active 已绑定但无运行值时显示未知，当前拓扑为 %s',
    (state) => {
      const html = renderToStaticMarkup(
        <PowerSource {...widget} values={{ active: undefined }} topology={{ state, ports: { out: state } }} />,
      )
      expect(html).toContain('stroke="var(--hmi-unknown)"')
      expect(html).toContain('stroke-dasharray="4 3"')
      expect(html).toContain('>?</text>')
      expect(html).not.toContain('--hmi-energized')
    },
  )

  it('拓扑未知时覆盖可靠的 active 真值', () => {
    const html = renderToStaticMarkup(
      <PowerSource
        {...widget}
        values={{ active: { id: 'supply.active', quality: 'good', value: true, tsMs: 1 } }}
        topology={{ state: 'unknown', ports: { out: 'unknown' } }}
      />,
    )
    expect(html).toContain('stroke="var(--hmi-unknown)"')
    expect(html).not.toContain('--hmi-energized')
  })

  it('拓扑已知且未绑定 active 时默认带电', () => {
    const html = renderToStaticMarkup(<PowerSource {...widget} />)
    expect(html).toContain('stroke="var(--hmi-energized)"')
  })
})

it('开关只在联锁已绑定但运行值缺失时显示通讯异常徽标', () => {
  const unavailable = renderToStaticMarkup(<Breaker {...widget} values={{ interlock: undefined }} />)
  expect(unavailable).toContain('class="hmi-interlock-badge" title="联锁异常"')
  expect(renderToStaticMarkup(<Breaker {...widget} />)).not.toContain('hmi-interlock-badge')
})
