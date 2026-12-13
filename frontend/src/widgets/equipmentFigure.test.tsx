import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TagQuality, TagRuntimeValue, TagValue, WidgetPort, WidgetRenderProps } from '../contracts'
import { getAssetUrl } from '../services/apiClient'
import EquipmentImage from './equipment-image'
import StateEquipment from './state-equipment'
import {
  chooseEquipmentLayout, equipmentGutter, equipmentLeadStyle, equipmentLeads,
  readEquipmentOverlays,
} from './_shared/equipmentFigure'

const widgetsCss = readFileSync(new URL('./_shared/widgets.css', import.meta.url), 'utf8')

const baseWidget: WidgetRenderProps = {
  nodeId: 'equipment-1',
  width: 200,
  height: 140,
  mode: 'run',
  props: {},
  values: {},
  topology: { state: 'unknown', ports: {} },
  selected: false,
  onOpenFaceplate: () => {},
}

function widget(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  return { ...baseWidget, ...overrides }
}

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

function render(Component: typeof EquipmentImage | typeof StateEquipment, props: WidgetRenderProps): string {
  return renderToStaticMarkup(<Component {...props} />)
}

/** 取某个选择器实际命中的第一条 CSS 规则体，避免在测试里复制样式值。 */
function cssRule(selector: string): { selector: string; body: string } {
  const start = widgetsCss.indexOf(selector)
  if (start < 0) throw new Error(`missing CSS rule: ${selector}`)
  const open = widgetsCss.indexOf('{', start)
  const close = widgetsCss.indexOf('}', open)
  if (open < 0 || close < 0) throw new Error(`malformed CSS rule: ${selector}`)
  return { selector: widgetsCss.slice(start, open).trim(), body: widgetsCss.slice(open + 1, close) }
}

function cssBlock(selector: string): string {
  return cssRule(selector).body
}

function leadGroup(markup: string, id: string): string {
  const match = markup.match(new RegExp(`<g data-lead="${id}"[^>]*>([\\s\\S]*?)</g>`))
  if (!match) throw new Error(`missing lead ${id}`)
  return match[0]
}

const t01Props = {
  src: 'transformer-35kv.svg',
  label: 'T01 主变压器',
  subtitle: '35kV/3.1kV · 12500kVA',
  overlays: [
    { kind: 'value', slot: 'temp1', x: 0.3, y: 0.12, unit: '℃', decimals: 1 },
    { kind: 'value', slot: 'temp2', x: 0.3, y: 0.34, unit: '℃', decimals: 1 },
    { kind: 'led', slot: 'led1', x: 0.62, y: 0.3, label: '瓦斯', color: 'alarm' },
  ],
}

const t01Values = {
  temp1: tag('T01.Temp1', 62.4),
  temp2: tag('T01.Temp2', 78.1),
  led1: tag('T01.GasAlarm', true),
}

const fourPorts: WidgetPort[] = [
  { id: 'top', side: 'top', offset: 0.25, electrical: true },
  { id: 'right', side: 'right', offset: 0.5, electrical: true },
  { id: 'bottom', side: 'bottom', offset: 0.75, electrical: true },
  { id: 'left', side: 'left', offset: 0.5, electrical: true },
]

describe('设备图自适应排版', () => {
  it('竖长图片在宽控件中改用右侧说明栏，其余保持底部说明条', () => {
    // 塔筒类 200×190 放入 220×140：说明条会明显压缩图片高度，改用右侧栏。
    expect(chooseEquipmentLayout(220, 140, 200 / 190)).toBe('rail')
    // 主变 220×120、环网柜 180×130、变频柜 200×150 保持底部说明条。
    expect(chooseEquipmentLayout(200, 140, 220 / 120)).toBe('footer')
    expect(chooseEquipmentLayout(180, 140, 180 / 130)).toBe('footer')
    expect(chooseEquipmentLayout(200, 140, 200 / 150)).toBe('footer')
    // 控件太窄/太矮时不强行分栏；未测量到图片比例时用安全的底部布局。
    expect(chooseEquipmentLayout(140, 140, 0.5)).toBe('footer')
    expect(chooseEquipmentLayout(160, 90, 0.5)).toBe('footer')
    expect(chooseEquipmentLayout(220, 140, undefined)).toBe('footer')
  })

  it('接线距离随尺寸收敛在 3–6 px', () => {
    expect(equipmentGutter(220, 140)).toBe(6)
    expect(equipmentGutter(180, 140)).toBe(6)
    expect(equipmentGutter(200, 120)).toBe(5)
    expect(equipmentGutter(160, 32)).toBe(3)
    expect(equipmentGutter(0, 0)).toBe(4)
  })

  it('旧 overlays 的 x/y 只用于恢复顺序，不再用于绝对定位', () => {
    const overlays = readEquipmentOverlays({
      overlays: [
        { kind: 'led', slot: 'led1', x: 0.62, y: 0.3, label: '瓦斯' },
        { kind: 'value', slot: 'temp2', x: 0.3, y: 0.34, unit: '℃', decimals: 1 },
        { kind: 'value', slot: 'temp1', x: 0.3, y: 0.12, unit: '℃', decimals: 1 },
      ],
    })
    // x 优先保留原图的左列/右列分组：两个温度相邻，瓦斯状态在其后。
    expect(overlays.map((overlay) => overlay.slot)).toEqual(['temp1', 'temp2', 'led1'])
    expect(overlays.map((overlay) => overlay.kind)).toEqual(['value', 'value', 'led'])
    expect(overlays[0].unit).toBe('℃')
    expect(overlays[0].decimals).toBe(1)
  })

  it('同一列按 y 排序，非法位置退回居中且未知类型按徽标显示', () => {
    const overlays = readEquipmentOverlays({
      overlays: [
        { kind: 'value', slot: 'b', x: 0.8, y: 0.2 },
        { kind: 'value', slot: 'a', x: 0.2, y: 0.2 },
        { kind: 'mystery', slot: 'c', x: 'bad', y: Number.NaN },
      ],
    })
    expect(overlays.map((overlay) => overlay.slot)).toEqual(['a', 'c', 'b'])
    expect(overlays[1].kind).toBe('badge')
    expect(overlays[1].x).toBe(0.5)
    expect(overlays[1].y).toBe(0.5)
  })

  it('实物图把图像、读数、状态灯和名称规格放进独立区域', () => {
    const markup = render(EquipmentImage, widget({ props: t01Props, values: t01Values }))
    expect(markup).toContain('data-layout="footer"')
    expect(markup).toContain('class="hmi-equipment-media"')
    expect(markup).toContain('class="hmi-equipment-media-image"')
    expect(markup).toContain(getAssetUrl('transformer-35kv.svg'))
    expect(markup).toContain('class="hmi-equipment-caption"')
    // 设备图在说明区之前，说明区在设备图之后，二者不共用绝对定位层。
    expect(markup.indexOf('hmi-equipment-media-image')).toBeLessThan(markup.indexOf('hmi-equipment-caption'))
    expect(markup).not.toMatch(/style="[^"]*(?:left|top|right|bottom):/)
    expect(markup).not.toContain('class="hmi-overlay"')
    // 名称、两个温度（含单位）、瓦斯状态和规格各自是一个完整小标签。
    expect(markup).toContain('class="hmi-equipment-name hmi-info-tag"')
    expect(markup).toContain('class="hmi-equipment-chip hmi-info-tag"')
    expect(markup).toContain('class="hmi-equipment-led hmi-info-tag"')
    expect(markup).toContain('class="hmi-equipment-subtitle hmi-info-tag"')
    expect(markup.match(/hmi-info-tag/g)).toHaveLength(5)
    // 两个温度、瓦斯状态灯、名称和规格都在说明区内可见。
    expect(markup).toContain('62.4')
    expect(markup).toContain('78.1')
    expect(markup).toContain('℃')
    expect(markup).toContain('瓦斯')
    expect(markup).toContain('T01 主变压器')
    expect(markup).toContain('35kV/3.1kV · 12500kVA')
    expect(markup).toContain('data-lit="true"')
    // 瓦斯灯按 overlays[].color 配置为 alarm；点亮时使用告警色，不改配置语义。
    expect(markup).toContain('background:var(--hmi-alarm-high)')
  })

  it('状态灯标签缺失时保留灯点，读数缺失时显示占位而不是隐藏', () => {
    const markup = render(EquipmentImage, widget({
      props: {
        ...t01Props,
        overlays: [
          { kind: 'value', slot: 'temp1', x: 0.3, y: 0.12, unit: '℃', decimals: 1 },
          { kind: 'led', slot: 'led1', x: 0.6, y: 0.3, color: 'warn' },
        ],
      },
      values: {},
    }))
    expect(markup).toContain('----')
    expect(markup).toContain('data-lit="false"')
    expect(markup).toContain('background:var(--hmi-deenergized)')
  })

  it('异常质量不伪装成确定读数，故障只在质量可靠时成立', () => {
    const unreliable = render(EquipmentImage, widget({
      props: t01Props,
      values: {
        ...t01Values,
        temp1: tag('T01.Temp1', 62.4, 'bad'),
        fault: tag('T01.GasAlarm', true, 'bad'),
      },
    }))
    expect(unreliable).toContain('data-quality="bad"')
    expect(unreliable).not.toContain('62.4')
    expect(unreliable).toContain('----')
    expect(unreliable).not.toContain('data-fault="true"')
    expect(unreliable).not.toContain('>故障<')

    const faulted = render(EquipmentImage, widget({
      props: t01Props,
      values: { ...t01Values, fault: tag('T01.GasAlarm', true) },
    }))
    expect(faulted).toContain('data-fault="true"')
    expect(faulted).toContain('>故障<')
  })

  it('未绑定、路径非法与缺图占位各有明确提示', () => {
    const empty = render(EquipmentImage, widget({ props: { ...t01Props, src: '' } }))
    expect(empty).toContain('未绑定设备图')

    const invalid = render(EquipmentImage, widget({ props: { ...t01Props, src: '../secret' } }))
    expect(invalid).toContain('设备图加载失败')

    const state = render(StateEquipment, widget({
      props: { src0: '', fallbackText: '设备图缺失' },
      values: { state: tag('vfd.state', 0) },
    }))
    expect(state).toContain('设备图缺失')
  })

  it('窄控件切换紧凑字号，但不隐藏名称与规格', () => {
    const markup = render(EquipmentImage, widget({
      width: 130,
      height: 90,
      props: t01Props,
      values: t01Values,
    }))
    expect(markup).toContain('data-compact="true"')
    expect(markup).toContain('T01 主变压器')
    expect(markup).toContain('35kV/3.1kV · 12500kVA')
  })

  it('160×120 缺省尺寸收紧标签字号，180×140 仍用标准字号', () => {
    // 缺省尺寸的图片高度不能被标签吃光；说明区标签降一档但内容完整。
    const compact = render(EquipmentImage, widget({
      width: 160,
      height: 120,
      props: t01Props,
      values: t01Values,
    }))
    expect(compact).toContain('data-compact="true"')
    expect(compact).toContain('class="hmi-equipment-name hmi-info-tag"')
    expect(compact).toContain('35kV/3.1kV · 12500kVA')
    expect(compact).toContain('62.4')
    expect(compact).toContain('78.1')
    expect(compact).toContain('瓦斯')

    const standard = render(EquipmentImage, widget({
      width: 180,
      height: 140,
      props: t01Props,
      values: t01Values,
    }))
    expect(standard).not.toContain('data-compact="true"')
  })
})

describe('设备图端口短引线', () => {
  it('四个角点和靠近边角的点保留真实锚点，短引线接到外框直边', () => {
    const leads = equipmentLeads([
      { id: 'top', side: 'top', offset: 0, electrical: true },
      { id: 'right', side: 'right', offset: 0, electrical: true },
      { id: 'bottom', side: 'bottom', offset: 1, electrical: true },
      { id: 'left', side: 'left', offset: 1, electrical: true },
      { id: 'p1', side: 'top', offset: 0.01, electrical: true },
      { id: 'p2', side: 'bottom', offset: 0.97, electrical: true },
    ], 200, 140, 6)
    expect(leads.map(({ x1, y1, x2, y2 }) => [x1, y1, x2, y2])).toEqual([
      [0, 0, 12, 6], [200, 0, 194, 12], [200, 140, 188, 134], [0, 140, 6, 128],
      [2, 0, 13, 6], [194, 140, 185, 134],
    ])
    expect(leads[0].pad).toBeUndefined()
    expect(leads[4].pad).toBeUndefined()
  })

  it('按 offset×宽/高 从真实锚点接到外框，四条边各自独立', () => {
    const leads = equipmentLeads(fourPorts, 200, 140, 6)
    expect(leads.map((lead) => [lead.id, lead.x1, lead.y1, lead.x2, lead.y2])).toEqual([
      ['top', 50, 0, 50, 6],
      ['right', 200, 70, 194, 70],
      ['bottom', 150, 140, 150, 134],
      ['left', 0, 70, 6, 70],
    ])
    expect(leads[0].pad).toEqual({ x1: 46.5, y1: 6, x2: 53.5, y2: 6 })
    expect(leads[1].pad).toEqual({ x1: 194, y1: 66.5, x2: 194, y2: 73.5 })
  })

  it('同边多个自定义点都保留；过近的点省略端子短线避免视觉短接', () => {
    const ports: WidgetPort[] = [
      { id: 'p1', side: 'top', offset: 0.2, electrical: true },
      { id: 'p2', side: 'top', offset: 0.8, electrical: true },
      { id: 'p3', side: 'top', offset: 0.52, electrical: true },
      { id: 'p4', side: 'top', offset: 0.5, electrical: true },
    ]
    const leads = equipmentLeads(ports, 200, 140, 6)
    expect(leads).toHaveLength(4)
    expect(leads[0].pad).toBeDefined()
    expect(leads[1].pad).toBeDefined()
    // 0.52 与 0.5 仅差 4 px，两个端子短线会叠成一条，跳过。
    expect(leads[2].pad).toBeUndefined()
    expect(leads[3].pad).toBeUndefined()
  })

  it('无效端口、重复 id 和缺省 visiblePorts 不产生引线', () => {
    expect(equipmentLeads(undefined, 200, 140, 6)).toEqual([])
    expect(equipmentLeads([], 200, 140, 6)).toEqual([])
    expect(equipmentLeads([
      { id: 'bad-side', side: 'diagonal' as WidgetPort['side'], offset: 0.5, electrical: true },
      { id: 'bad-offset', side: 'top', offset: 2, electrical: true },
      { id: 'ok', side: 'top', offset: 0.5, electrical: true },
      { id: 'ok', side: 'bottom', offset: 0.5, electrical: true },
    ], 200, 140, 6).map((lead) => lead.id)).toEqual(['ok'])
    expect(equipmentLeads(fourPorts, 0, 140, 6)).toEqual([])
  })

  it('运行态按 topology.ports[id] 独立配色，未知态虚线且不伪装成失电', () => {
    expect(equipmentLeadStyle('energized', 'run')).toEqual({ stroke: 'var(--hmi-energized)', dash: undefined })
    expect(equipmentLeadStyle('deenergized', 'run')).toEqual({ stroke: 'var(--hmi-deenergized)', dash: undefined })
    expect(equipmentLeadStyle('unknown', 'run')).toEqual({ stroke: 'var(--hmi-unknown)', dash: '4 3' })
    expect(equipmentLeadStyle(undefined, 'run')).toEqual({ stroke: 'var(--hmi-unknown)', dash: '4 3' })
    // 编辑态使用半透明强调色，与画布端口手柄协调，不显示运行态「未知」虚线。
    expect(equipmentLeadStyle('unknown', 'edit')).toEqual({ stroke: 'var(--hmi-accent)', opacity: 0.55 })
    expect(equipmentLeadStyle(undefined, 'edit')).toEqual({ stroke: 'var(--hmi-accent)', opacity: 0.55 })
  })

  it('组件按端口逐条渲染，颜色互不串用，且不拦截交互', () => {
    const markup = render(EquipmentImage, widget({
      visiblePorts: fourPorts,
      topology: {
        state: 'energized',
        ports: { top: 'energized', right: 'deenergized', bottom: 'unknown' },
      },
    }))
    expect(markup).toContain('class="hmi-equipment-leads"')
    expect(markup).toContain('pointer-events="none"')
    expect(leadGroup(markup, 'top')).toContain('var(--hmi-energized)')
    expect(leadGroup(markup, 'right')).toContain('var(--hmi-deenergized)')
    expect(leadGroup(markup, 'bottom')).toContain('var(--hmi-unknown)')
    expect(leadGroup(markup, 'bottom')).toContain('stroke-dasharray="4 3"')
    expect(leadGroup(markup, 'left')).toContain('var(--hmi-unknown)')
    expect(leadGroup(markup, 'top')).not.toContain('stroke-dasharray')
  })

  it('编辑态引线使用强调色；缺省 visiblePorts 时不画引线', () => {
    const editing = render(EquipmentImage, widget({
      mode: 'edit',
      visiblePorts: fourPorts,
      topology: { state: 'unknown', ports: { top: 'energized' } },
    }))
    expect(leadGroup(editing, 'top')).toContain('stroke="var(--hmi-accent)"')
    expect(leadGroup(editing, 'top')).toContain('stroke-opacity="0.55"')
    expect(leadGroup(editing, 'top')).not.toContain('stroke-dasharray')

    const none = render(EquipmentImage, widget())
    expect(none).not.toContain('hmi-equipment-leads')
    expect(none).not.toContain('data-lead=')
  })
})

describe('多状态设备图', () => {
  const sources = {
    src0: 'fameview/devices/变频(0).png',
    src1: 'fameview/devices/变频(1).png',
    src2: 'fameview/devices/变频(2).png',
    src3: '',
  }

  it('按状态切换图片并保留名称、规格和状态档位', () => {
    const markup = render(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 1) },
    }))
    expect(markup).toContain(getAssetUrl(sources.src1))
    expect(markup).toContain('data-state="1"')
    expect(markup).toContain('变频器')
  })

  it('越界或质量异常回退状态 0，不显示伪造档位', () => {
    const overflow = render(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 9) },
    }))
    expect(overflow).toContain(getAssetUrl(sources.src0))
    expect(overflow).toContain('data-state="0"')
    expect(overflow).not.toContain(getAssetUrl(sources.src1))

    const unreliable = render(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 2, 'bad') },
    }))
    expect(unreliable).toContain(getAssetUrl(sources.src0))
    expect(unreliable).toContain('data-state="0"')
  })

  it('旋转只作用于图片帧，周期由可靠转速计算', () => {
    const spinning = render(StateEquipment, widget({
      props: { ...sources, spin: true, spinSpeed: 1.2 },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 5, 'good') },
    }))
    expect(spinning).toContain('data-spin="true"')
    expect(spinning).toContain('animation-duration:0.24s')
    expect(spinning).toContain('class="hmi-equipment-media-image"')

    const stopped = render(StateEquipment, widget({
      props: { ...sources, spin: true },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 0) },
    }))
    expect(stopped).toContain('data-spin="false"')

    const bad = render(StateEquipment, widget({
      props: { ...sources, spin: true },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 5, 'bad') },
    }))
    expect(bad).toContain('data-spin="false"')
  })
})

describe('设备图样式契约', () => {
  it('媒体图等比 contain，外框保留接线间距，引线不拦截交互', () => {
    expect(cssBlock('.hmi-equipment-media-image')).toContain('object-fit: contain')
    const shell = cssBlock('.hmi-equipment-shell')
    expect(shell).toContain('inset: var(--hmi-equipment-gutter, 6px)')
    expect(shell).toContain('border: 1px solid var(--hmi-border-strong)')
    expect(cssBlock('.hmi-equipment-leads')).toContain('pointer-events: none')
  })

  it('说明区与状态标签不脱离文档流，不覆盖设备图', () => {
    const caption = cssBlock('.hmi-equipment-caption')
    expect(caption).toContain('flex-wrap: wrap')
    expect(caption).not.toContain('position: absolute')
    // 标签都是说明区的直接流内子项，不再额外包一层状态条或绝对定位层。
    const markup = render(EquipmentImage, widget({ props: t01Props, values: t01Values }))
    expect(markup).not.toContain('hmi-equipment-status')
    expect(widgetsCss).not.toContain('.hmi-equipment-caption > .hmi-equipment-status')
    expect(widgetsCss).not.toMatch(/(?:^|\n)\.hmi-overlay\s*\{/)
  })

  it('说明区不再是整条白色横幅，内层文字也不再套第二层边框', () => {
    const caption = cssBlock('.hmi-equipment-caption')
    expect(caption).toContain('background: transparent')
    expect(caption).not.toContain('border-top')
    expect(caption).not.toContain('border-left')
    // 灯点文字只继承标签字体，没有自己的边框/底色。
    const ledLabel = cssBlock('.hmi-equipment-caption .hmi-equipment-led-label')
    expect(ledLabel).toContain('font: inherit')
    expect(ledLabel).not.toContain('border')
    expect(ledLabel).not.toContain('background')
    // 单位是标签内部的行内文本，不是第二个胶囊。
    const unit = cssBlock('.hmi-equipment-caption .hmi-equipment-chip em')
    expect(unit).not.toContain('border')
    expect(unit).not.toContain('background')
  })

  it('名称、规格、读数与状态复用开关位号的小标签规则', () => {
    const shared = cssRule('.hmi-switch-label')
    expect(shared.selector).toContain('.hmi-info-tag')
    expect(shared.body).toContain('padding: 0 4px')
    expect(shared.body).toContain('border: 1px solid var(--hmi-border)')
    expect(shared.body).toContain('border-radius: var(--hmi-radius-sm)')
    expect(shared.body).toContain('background: var(--hmi-surface)')
    expect(shared.body).toContain('font-family: var(--hmi-font-mono)')
    expect(shared.body).toContain('font-size: 11px')
    expect(shared.body).toContain('font-weight: 600')
    expect(shared.body).toContain('line-height: 14px')
    // 标签外观只定义一次，说明区不复制字号/颜色/边框。
    const tag = cssBlock('.hmi-equipment-caption .hmi-info-tag')
    expect(tag).not.toContain('border')
    expect(tag).not.toContain('background')
    expect(tag).not.toContain('font-size')
  })

  it('名称、规格、单位与状态不被省略号截断，窄侧栏允许换行', () => {
    expect(widgetsCss).not.toMatch(
      /\.hmi-equipment-(?:name|subtitle|chip|led|fault|badge)[^{}]*\{[^}]*text-overflow:\s*ellipsis/,
    )
    const railTag = cssBlock(
      ".hmi-equipment-image[data-layout='rail'] .hmi-equipment-caption .hmi-info-tag",
    )
    expect(railTag).toContain('white-space: normal')
    expect(railTag).toContain('overflow-wrap: anywhere')
    const freeText = cssBlock('.hmi-equipment-caption .hmi-equipment-name')
    expect(freeText).toContain('white-space: normal')
    expect(freeText).toContain('overflow-wrap: anywhere')
  })

  it('保留正常态指示灯、故障红色和坏质量虚线', () => {
    const markup = render(EquipmentImage, widget({
      props: t01Props,
      values: { ...t01Values, temp1: tag('T01.Temp1', 62.4, 'bad') },
    }))
    expect(markup).toContain('class="hmi-equipment-chip hmi-info-tag" data-quality="bad"')
    expect(markup).toContain('class="hmi-equipment-led hmi-info-tag"')
    const badChip = cssBlock(".hmi-equipment-caption .hmi-equipment-chip[data-quality='bad']")
    expect(badChip).toContain('border-style: dashed')
    expect(badChip).toContain('var(--hmi-unknown)')
    const badLed = cssBlock(".hmi-equipment-caption .hmi-equipment-led[data-quality='bad']")
    expect(badLed).toContain('border-style: dashed')
    const dot = cssBlock('.hmi-equipment-caption .hmi-equipment-led-dot')
    expect(dot).toContain('border-radius: 50%')
    const fault = cssBlock('.hmi-equipment-caption .hmi-equipment-fault')
    expect(fault).toContain('var(--hmi-alarm-high)')
    expect(fault).toContain('var(--hmi-interlock-bg)')
  })

  it('主变、环网柜、变频柜、风机与缺省尺寸都保留完整标签', () => {
    const cases = [
      { width: 200, height: 140, props: t01Props, values: t01Values },
      {
        width: 180,
        height: 140,
        props: {
          src: 'ring-main-unit.svg',
          label: 'AH02 环网柜',
          subtitle: '35kV RMU · 并网间隔',
          overlays: [{ kind: 'led', slot: 'led1', x: 0.15, y: 0.12, label: '合位', color: 'good' }],
        },
        values: { led1: tag('AH02.1QF.status', true) },
      },
      {
        width: 200,
        height: 140,
        props: {
          src: 'vfd-cabinet.svg',
          label: '1UC-1 变频柜',
          subtitle: '12MW 水冷变频',
          overlays: [{ kind: 'led', slot: 'led1', x: 0.87, y: 0.11, label: '水冷', color: 'good' }],
        },
        values: { led1: tag('VFD.WaterCooling', true) },
      },
      {
        width: 220,
        height: 140,
        props: {
          src: 'wind-turbine-gen.svg',
          label: '12MW 风电机组',
          subtitle: '对拖电机 · 额定 9.6rpm',
          overlays: [{ kind: 'value', slot: 'temp1', x: 0.26, y: 0.1, unit: '℃', decimals: 1 }],
        },
        values: { temp1: tag('GEN.WindingTemp1', 62.4) },
      },
      { width: 160, height: 120, props: t01Props, values: t01Values },
    ]
    for (const item of cases) {
      const markup = render(EquipmentImage, widget(item))
      const label = `${item.width}×${item.height}`
      expect(markup, label).toContain(item.props.label)
      expect(markup, label).toContain(item.props.subtitle)
      expect((markup.match(/hmi-info-tag/g) ?? []), label)
        .toHaveLength(item.props.overlays.length + 2)
    }
  })

  it('竖长图片的右侧说明栏、故障描边与明暗主题共用 Token', () => {
    expect(widgetsCss).toContain(".hmi-equipment-image[data-layout='rail'] .hmi-equipment-shell")
    expect(widgetsCss).toContain(".hmi-equipment-image[data-layout='rail'] .hmi-equipment-caption")
    expect(widgetsCss).toContain(
      ".hmi-equipment-image[data-compact='true'] .hmi-equipment-caption :where(.hmi-info-tag)",
    )
    const fault = cssBlock(".hmi-equipment-image[data-fault='true'] .hmi-equipment-shell")
    expect(fault).toContain('var(--hmi-alarm-high)')
    expect(cssBlock(".hmi-widget-host[data-style-variant='ghost'] .hmi-equipment-shell"))
      .toContain('background: transparent')
  })
})
