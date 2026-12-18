import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ScreenJson, ScreenNode, WidgetManifest } from '../contracts'
import breakerQf from '../widgets/breaker-qf/manifest.json'
import equipmentImage from '../widgets/equipment-image/manifest.json'
import powerSource from '../widgets/power-source/manifest.json'
import textLabel from '../widgets/text-label/manifest.json'
import { Inspector } from './Inspector'

const equipmentManifest = equipmentImage as unknown as WidgetManifest
const powerManifest = powerSource as unknown as WidgetManifest
const breakerManifest = breakerQf as unknown as WidgetManifest
const textManifest = textLabel as unknown as WidgetManifest
const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '画面', revision: 1, nodes: [], edges: [],
  canvas: { width: 1000, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
}

function nodeFor(props: Record<string, unknown>, overrides: Partial<ScreenNode> = {}): ScreenNode {
  return {
    id: 'eq-1', widgetId: 'equipment-image', x: 0, y: 0, width: 220, height: 160,
    props, tagBindings: {}, ...overrides,
  }
}

function inspector(
  node: ScreenNode | null, manifest: WidgetManifest | null, labelKey?: string | null,
): string {
  return renderToStaticMarkup(
    <Inspector
      screen={screen}
      revision={1}
      edges={[]}
      node={node}
      edge={null}
      manifest={manifest}
      tags={[]}
      tagsMap={new Map()}
      meta={{}}
      onUpdateNode={noop}
      onUpdateEdge={noop}
      onBind={noop}
      onSwap={() => undefined}
      onMetaChange={noop}
      onNotify={noop}
      selectedLabelKey={labelKey}
      onClearLabelSelection={noop}
    />,
  )
}

describe('dedicated label page routing', () => {
  it('replaces the node inspector when a real independent label is selected', () => {
    const markup = inspector(nodeFor({ label: 'T02 主变压器' }), equipmentManifest, 'label')

    expect(markup).toContain('hmi-label-inspector')
    expect(markup).toContain('data-label-key="label"')
    expect(markup).toContain('文字属性')
    expect(markup).toContain('返回控件属性')
    expect(markup).toContain('T02 主变压器')
    expect(markup).toContain('实物图')
    expect(markup).toContain('设备名称')
    expect(markup).toContain('value="T02 主变压器"')

    // 专用页只改标签；几何、连接点、动态属性和绑定仍由原控件页负责。
    expect(markup).not.toContain('几何与层')
    expect(markup).not.toContain('通用样式')
    expect(markup).not.toContain('动态属性')
    expect(markup).not.toContain('变量绑定')
    expect(markup).not.toContain('连接点')
    expect(markup).not.toContain('enabledPorts')
  })

  it('falls back to the original node properties for an unknown key or a plain text label', () => {
    const unknown = inspector(nodeFor({ label: 'T02' }), equipmentManifest, 'overlay:9')
    expect(unknown).toContain('几何与层')
    expect(unknown).not.toContain('文字属性')

    const textNode = nodeFor({ text: '普通文字' }, { id: 'txt-1', widgetId: 'text-label' })
    const plainText = inspector(textNode, textManifest, 'text')
    expect(plainText).toContain('几何与层')
    expect(plainText).toContain('文字内容')
    expect(plainText).toContain('value="普通文字"')
    expect(plainText).toContain('变量绑定')
    expect(plainText).toContain('aria-label="显示值/文本 绑定变量"')
    expect(plainText).toContain('未绑定变量')
    expect(plainText).not.toContain('这个控件无需绑定变量。')
    expect(plainText).not.toMatch(/动态属性说明|变量绑定说明/)
    expect(plainText).not.toContain('文字属性')
    expect(plainText).not.toContain('返回控件属性')
  })

  it('names the search and binding controls consistently without changing the original variable ID', () => {
    const breaker = nodeFor({}, { widgetId: 'breaker-qf', tagBindings: { cmdOpen: '原始信号.分闸' } })
    const markup = inspector(breaker, breakerManifest)
    expect(markup).toContain('变量绑定')
    expect(markup).toContain('aria-label="搜索变量"')
    expect(markup).toContain('按变量编号、名称或分组搜索')
    expect(markup).toContain('aria-label="合闸反馈 绑定变量"')
    expect(markup).toContain('必填，请选择变量')
    expect(markup).toContain('未绑定变量')
    expect(markup).toContain('aria-label="查看分闸指令的变量引用"')
    expect(markup).toContain('原始信号.分闸（点表中不存在）')
  })

  it('keeps the node inspector when no label is selected', () => {
    const markup = inspector(nodeFor({ label: 'T02' }), equipmentManifest)
    expect(markup).toContain('几何与层')
    expect(markup).not.toContain('文字属性')
    for (const title of ['动态属性', '变量绑定']) {
      expect(markup.split(`aria-label="${title}说明"`)).toHaveLength(2)
    }
    expect(markup).not.toContain('通用样式')
    expect(markup).toContain('叠加层（JSON 数组）')
    expect(markup).toContain('尚未绑定扩展变量')
    expect(markup).not.toMatch(/失焦后按|扩展绑定字段的名称格式|\^temp\[1-6\]/)
  })

  it('keeps the save and reload requirement visible in screen settings', () => {
    const markup = inspector(null, null)
    expect(markup).toContain('画布尺寸与网格在保存并重新加载后生效')
    expect(markup).not.toContain('Undo 栈')
  })

  it('shows the owning widget and the label type for switches and power sources', () => {
    const power = inspector(
      nodeFor({ label: '35kV 电源' }, { id: 'p-1', widgetId: 'power-source' }),
      powerManifest,
      'label',
    )
    expect(power).toContain('35kV 电源')
    expect(power).toContain('电源名称')

    const breaker = inspector(
      nodeFor({ label: '1QF' }, { id: 'q-1', widgetId: 'breaker-qf' }),
      breakerManifest,
      'label',
    )
    expect(breaker).toContain('1QF')
    expect(breaker).toContain('开关位号')
  })
})

describe('label property content', () => {
  it('puts text first, then position, then appearance', () => {
    const markup = inspector(nodeFor({ label: 'T02' }), equipmentManifest, 'label')

    expect(markup).toContain('文字内容')
    expect(markup).toContain('横向偏移')
    expect(markup).toContain('纵向偏移')
    expect(markup).toContain('恢复自动位置')
    expect(markup).toContain('字号')
    expect(markup).toContain('加粗')
    expect(markup).toContain('文字颜色')
    expect(markup).toContain('标签底色')
    expect(markup).toContain('边框')
    expect(markup).toContain('恢复默认样式')
    expect(markup.match(/aria-label="位置说明"/g)).toHaveLength(1)
    expect(markup.match(/aria-label="外观说明"/g)).toHaveLength(1)
    expect(markup).not.toMatch(/向左或向上|底色与边框|只接受 #RRGGBB/)
    expect(markup).toContain('8–48 px')
    expect(markup).toContain('placeholder="#RRGGBB"')
    expect(markup.indexOf('文字内容')).toBeLessThan(markup.indexOf('位置'))
    expect(markup.indexOf('位置')).toBeLessThan(markup.indexOf('外观'))
  })

  it('separates defaults from explicit style values', () => {
    const defaults = inspector(nodeFor({ label: 'T02' }), equipmentManifest, 'label')
    expect(defaults).toContain('data-explicit="false"')
    expect(defaults).toContain('placeholder="默认"')
    expect(defaults).toMatch(/disabled=""[^>]*>恢复自动位置/)
    expect(defaults).toMatch(/disabled=""[^>]*>恢复默认样式/)

    const explicitNode = nodeFor({
      label: 'T02',
      labelStyle: {
        dx: 12, dy: -8, fontSize: 20, bold: true,
        color: '#FF0000', background: false, border: false,
      },
    })
    const explicit = inspector(explicitNode, equipmentManifest, 'label')
    expect(explicit).toContain('value="12"')
    expect(explicit).toContain('value="-8"')
    expect(explicit).toContain('value="20"')
    expect(explicit).toContain('value="#FF0000"')
    expect(explicit).toContain('data-explicit="true"')
    expect(explicit).toContain('data-on="true"')
    expect(explicit).toContain('data-on="false"')
    expect(explicit).not.toContain('disabled=""')
  })

  it('uses the raw overlay index rather than the display order', () => {
    const overlays = [
      { kind: 'value', slot: 'temp1', label: '油温', unit: '℃', decimals: 2, x: 1, y: 1 },
      { kind: 'value', slot: 'temp2', label: '绕组温度', unit: '℃', decimals: 1, x: 0, y: 0 },
    ]
    const node = nodeFor(
      { label: 'T02 主变压器', overlays },
      { tagBindings: { temp1: 'T02.Temp1', temp2: 'T02.Temp2' } },
    )

    const first = inspector(node, equipmentManifest, 'overlay:0')
    expect(first).toContain('油温')
    expect(first).not.toContain('绕组温度')
    expect(first).toContain('T02.Temp1')
    expect(first).not.toContain('T02.Temp2')
    expect(first).toContain('读数说明')
    expect(first).toContain('读数前的文字')
    expect(first).toContain('value="2"')
    expect(first).toContain('读数来自绑定变量')

    const second = inspector(node, equipmentManifest, 'overlay:1')
    expect(second).toContain('绕组温度')
    expect(second).not.toContain('油温')
    expect(second).toContain('T02.Temp2')
    expect(second).toContain('value="1"')
  })

  it('offers unit and decimals for a value label and explains the bound signal', () => {
    const node = nodeFor(
      {
        label: 'T02 主变压器',
        overlays: [{ kind: 'value', slot: 'temp1', label: '油温', unit: '℃', decimals: 2, x: 0, y: 0 }],
      },
      { tagBindings: { temp1: 'T02.Temp1' } },
    )
    const markup = inspector(node, equipmentManifest, 'overlay:0')

    expect(markup).toContain('单位')
    expect(markup).toContain('小数位')
    expect(markup).toContain('value="℃"')
    expect(markup).toContain('0–6，默认 1')
    expect(markup).toContain('变量编号')
    expect(markup).not.toContain('槽位')
    expect(markup).toContain('修改单位不会换算数值')
    expect(markup).toContain('T02.Temp1')
  })

  it('limits a status LED to its explanation and never edits the lamp state', () => {
    const node = nodeFor(
      {
        label: 'T02 主变压器',
        overlays: [{ kind: 'led', slot: 'led1', label: '气体', color: 'good', x: 0, y: 0 }],
      },
      { tagBindings: { led1: 'T02.GasAlarm' } },
    )
    const markup = inspector(node, equipmentManifest, 'overlay:0')

    expect(markup).toContain('状态灯说明')
    expect(markup).toContain('状态说明')
    expect(markup).toContain('气体')
    expect(markup).toContain('T02.GasAlarm')
    expect(markup).toContain('灯的亮灭由绑定的变量决定')
    expect(markup).not.toContain('小数位')
    expect(markup).not.toContain('单位')
  })

  it('uses the subtitle wording and value for a specification label', () => {
    const markup = inspector(
      nodeFor({ label: 'T02 主变压器', subtitle: '220kV / 35kV' }),
      equipmentManifest,
      'subtitle',
    )
    expect(markup).toContain('规格说明')
    expect(markup).toContain('规格文字')
    expect(markup).toContain('value="220kV / 35kV"')
  })

  it('locks every control while the node is locked', () => {
    const markup = inspector(nodeFor({ label: 'T02' }, { locked: true }), equipmentManifest, 'label')
    expect(markup).toContain('节点已锁定，解锁后才能修改文字属性。')
    expect((markup.match(/disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(10)
  })
})

describe('label inspector styling', () => {
  it('uses only theme tokens in the local stylesheet', () => {
    const css = readFileSync(new URL('./labelInspector.css', import.meta.url), 'utf8')
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(css).not.toMatch(/\brgba?\(/i)
    expect(css).toContain('var(--hmi-text-primary)')
    expect(css).toContain('var(--hmi-surface-muted)')
    expect(css).toContain('var(--hmi-accent)')
    expect(css).toContain('var(--hmi-alarm-warn)')
    expect(css).toContain('.hmi-label-inspector__signal')
  })
})
