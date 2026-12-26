import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { portAnchor } from '../canvas/serialization'
import type { ScreenNode } from '../contracts'
import { getWidgetComponent, getWidgetManifest, resolveBusbarPorts, widgetDefaults, widgetManifests } from '../core/widgetRegistry'
import { newWidgetExamples } from '../editor/newWidgetExamples'
import { fitSymbol } from './_shared/electrical'

const symbols = [...widgetManifests.values()].filter(m => m.category === 'electrical' && m.ports.length && !m.dynamicPorts)

function renderSymbol(id: string, size = getWidgetManifest(id)!.defaultSize, props: Record<string, unknown> = {}) {
  const manifest = getWidgetManifest(id)!
  const SymbolView = getWidgetComponent(id)
  const node: ScreenNode = {
    id: 'test', widgetId: id, x: 0, y: 0, ...size,
    props: { ...newWidgetExamples(id, widgetDefaults(manifest)), ...props }, tagBindings: {},
  }
  const ports = resolveBusbarPorts(node, manifest, [])
  const html = renderToStaticMarkup(
    <SymbolView {...size} nodeId={node.id} props={node.props} values={{}} visiblePorts={ports}
      topology={{ state: 'unknown', ports: {} }} mode="edit" selected onOpenFaceplate={() => {}} />,
  )
  return { html, ports, node }
}

function lead(html: string, id: string) {
  const tag = html.match(new RegExp(`<line [^>]*data-lead="${id}"[^>]*>`))?.[0]
  if (!tag) throw new Error(`Missing lead: ${id}`)
  return [1, 2].map(index => {
    const coord = (axis: string) => Number(tag.match(new RegExp(`${axis}${index}="([^"]+)"`))?.[1])
    return { x: coord('x'), y: coord('y') }
  })
}

describe('电气符号与端口', () => {
  it('母线左右端口始终在端面中心，上下支路独立计数和定位', () => {
    for (const size of [{ width: 320, height: 24 }, { width: 845, height: 21 }, { width: 22, height: 250 }]) {
      const { node, ports } = renderSymbol('busbar', size, {
        portCount: 2, portSides: ['top', 'bottom'], portOffsets: [0.25, 0.75],
      })
      const anchors = Object.fromEntries(ports.map(p => [p.id, portAnchor(node, p)]))
      expect(anchors).toEqual({
        left: { x: 0, y: size.height / 2, side: 'left' },
        right: { x: size.width, y: size.height / 2, side: 'right' },
        p1: { x: size.width / 4, y: 0, side: 'top' },
        p2: { x: size.width * 0.75, y: size.height, side: 'bottom' },
      })
      expect(ports.every(p => p.electrical)).toBe(true)
    }
    const standalone = renderSymbol('busbar', undefined, { portCount: 0 })
    expect(standalone.ports.map(p => p.id)).toEqual(['left', 'right'])
  })

  it.each(symbols)('$id 默认、拉宽和拉高时，引线都接到端口中心', manifest => {
    for (const size of [manifest.defaultSize, { width: 134, height: 48 }, { width: 41, height: 103 }]) {
      const { node, ports, html } = renderSymbol(manifest.id, size)
      expect(html).not.toMatch(/NaN|Infinity/)
      expect(html).toContain(`viewBox="0 0 ${size.width} ${size.height}"`)
      for (const port of ports) {
        const anchor = portAnchor(node, port)!
        const key = html.includes('data-lead="through"') ? 'through' : port.id
        const ends = lead(html, key)
        expect(ends.some(p => Math.hypot(p.x - anchor.x, p.y - anchor.y) < 0.001), port.id).toBe(true)
        for (const p of ends) {
          expect(p.x).toBeGreaterThanOrEqual(0)
          expect(p.x).toBeLessThanOrEqual(size.width)
          expect(p.y).toBeGreaterThanOrEqual(0)
          expect(p.y).toBeLessThanOrEqual(size.height)
        }
      }
    }
  })

  it('缩小互感器外框时保留 CT、霍尔、PT 本体和两端引线', () => {
    for (const kind of ['ct', 'hall', 'pt']) {
      const { node, html } = renderSymbol('instrument-transformer', undefined, { kind })
      expect([node.width, node.height]).toEqual([40, 44])
      expect(html).toContain('scale(1)')
      if (kind === 'pt') {
        expect(lead(html, 'top')[1].y).toBe(6)
        expect(lead(html, 'bottom')[0].y).toBe(38)
      } else {
        expect(lead(html, 'through')).toEqual([{ x: 20, y: 0 }, { x: 20, y: 44 }])
      }
    }
  })

  it('扭矩传感器两端各留 11 像素，拉宽时主体和短轴一起伸展', () => {
    const { node, html } = renderSymbol('torque-sensor')
    expect([node.width, node.height]).toEqual([64, 36])
    expect(lead(html, 'left')[1]).toEqual({ x: 11, y: 18 })
    expect(lead(html, 'right')[0]).toEqual({ x: 53, y: 18 })
    expect(html).toContain('hmi-torque-sensor__metrics')
    const wide = renderSymbol('torque-sensor', { width: 148, height: 48 }).html
    expect(lead(wide, 'left')[1].x).toBeLessThan(148 / 5)
    expect(lead(wide, 'right')[0].x).toBeGreaterThan(148 * 4 / 5)
  })

  it('非等比拖动时只按短边缩放图形，两个引线端点对称', () => {
    const frame = fitSymbol(96, 44, { width: 40, height: 44 }, 26, 32)
    expect(frame.scale).toBe(1)
    expect(frame.x(26)).toBe(48)
    expect(frame.y(16) + frame.y(48)).toBe(44)
  })

  it('新建竖向贯通符号时位号让开两端，保留旧控件明确选择的侧面', () => {
    for (const m of symbols) {
      const { node, ports } = renderSymbol(m.id)
      if (ports.some(p => p.side === 'top') && ports.some(p => p.side === 'bottom') &&
        Object.hasOwn(node.props, 'labelPosition')) {
        expect(['left', 'right'], m.id).toContain(node.props.labelPosition)
      }
    }
    expect(newWidgetExamples('breaker-qf', { labelPosition: 'left' }).labelPosition).toBe('left')
    expect(widgetDefaults(getWidgetManifest('breaker-qf')!).labelPosition).toBe('top')
  })
})
