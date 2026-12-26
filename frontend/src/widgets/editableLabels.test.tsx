import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TagRuntimeValue, WidgetRenderProps } from '../contracts'
import BreakerQf from './breaker-qf'
import CableHead from './cable-head'
import CableTerminal from './cable-terminal'
import ContactorKm from './contactor-km'
import DisconnectorQs from './disconnector-qs'
import EarthSwitch from './earth-switch'
import EquipmentImage from './equipment-image'
import FlowArrow from './flow-arrow'
import Fuse from './fuse'
import Generator from './generator'
import Motor from './motor'
import PowerSource from './power-source'
import StateEquipment from './state-equipment'
import SurgeArrester from './surge-arrester'
import TextLabel from './text-label'
import ThermalRelay from './thermal-relay'
import Transformer2W from './transformer-2w'
import { readEquipmentOverlays } from './_shared/equipmentFigure'
import { labelStyle } from './_shared/labelStyle'

const widgetsCss = readFileSync(new URL('./_shared/widgets.css', import.meta.url), 'utf8')

const baseWidget: WidgetRenderProps = {
  nodeId: 'node-1',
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

function tag(id: string, value: boolean | number, quality: 'good' | 'bad' = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

function render(Component: (props: WidgetRenderProps) => JSX.Element, props: WidgetRenderProps): string {
  return renderToStaticMarkup(<Component {...props} />)
}

/** 取出带指定 data-label-key 的完整开始标签，避免用整段 markup 断言误伤相邻标签。 */
function labelTag(markup: string, key: string): string {
  const match = markup.match(new RegExp(`<[a-z]+[^>]*data-label-key="${key}"[^>]*>`))
  if (!match) throw new Error(`missing label tag: ${key}`)
  return match[0]
}

function cssBlock(selector: string): string {
  // 只匹配行首选择器，避免命中注释或组合选择器里的同名片段。
  const start = widgetsCss.indexOf(`\n${selector}`)
  if (start < 0) throw new Error(`missing CSS rule: ${selector}`)
  const open = widgetsCss.indexOf('{', start)
  const close = widgetsCss.indexOf('}', open)
  if (open < 0 || close < 0) throw new Error(`malformed CSS rule: ${selector}`)
  return widgetsCss.slice(open + 1, close)
}

const styledLabel = {
  dx: 12,
  dy: -8,
  fontSize: 14,
  bold: true,
  color: '#ff0000',
  background: true,
  border: false,
}

describe('可单独编辑标签的命中标记', () => {
  it('自定义字号撑开标签行高，普通标签沿用默认大小', () => {
    const markup = render(EquipmentImage, widget({
      props: { label: '主变压器', labelStyle: { fontSize: 38 }, subtitle: '35kV' },
    }))
    expect(labelTag(markup, 'label')).toContain('line-height:1.3')
    expect(labelTag(markup, 'subtitle')).not.toContain('line-height:')
    expect(cssBlock('.hmi-equipment-caption .hmi-equipment-chip em')).toContain('max(9px, 0.8em)')
  })

  it('开关位号、电源名与电气符号位号都标记 label 并叠加位移', () => {
    const breaker = render(BreakerQf, widget({ props: { label: '1QF', labelStyle: styledLabel } }))
    const breakerLabel = labelTag(breaker, 'label')
    expect(breakerLabel).toContain('class="hmi-switch-label"')
    expect(breakerLabel).toContain(
      'translate:calc(12px + var(--hmi-label-drag-x, 0px)) calc(-8px + var(--hmi-label-drag-y, 0px))',
    )
    expect(breakerLabel).toContain('font-size:14px')
    expect(breakerLabel).toContain('font-weight:700')
    expect(breakerLabel).toContain('color:#ff0000')
    expect(breakerLabel).toContain('background-color:var(--hmi-surface)')
    expect(breakerLabel).toContain('border-color:transparent')

    const source = render(PowerSource, widget({ props: { label: '35kV 电源', labelStyle: { dx: 3 } } }))
    expect(labelTag(source, 'label')).toContain('class="hmi-switch-label hmi-power-source-label"')
    expect(labelTag(source, 'label')).toContain('data-position="left"')
    expect(labelTag(source, 'label')).toContain('translate:calc(3px + var(--hmi-label-drag-x, 0px))')

    for (const [name, Component] of Object.entries({
      transformer: Transformer2W,
      thermal: ThermalRelay,
      fuse: Fuse,
      surge: SurgeArrester,
      cable: CableHead,
      terminal: CableTerminal,
      generator: Generator,
      motor: Motor,
      earth: EarthSwitch,
      flow: FlowArrow,
    })) {
      const markup = render(Component, widget({
        props: { label: 'X1', showLabel: true, labelStyle: { dy: 6 } },
      }))
      const label = labelTag(markup, 'label')
      expect(label, name).toContain('class="hmi-symbol-label"')
      expect(label, name).toContain('translate:calc(0px + var(--hmi-label-drag-x, 0px)) calc(6px + var(--hmi-label-drag-y, 0px))')
    }
  })

  it('缺省样式不覆盖原有字号、字重、颜色、底色和边框', () => {
    const markup = render(BreakerQf, widget({ props: { label: '1QF' } }))
    const label = labelTag(markup, 'label')
    expect(label).toContain('translate:calc(0px + var(--hmi-label-drag-x, 0px))')
    expect(label).not.toContain('font-size')
    expect(label).not.toContain('font-weight')
    expect(label).not.toContain('color:')
    expect(label).not.toContain('background')
    expect(label).not.toContain('border')
    // 原自动位置规则与 transform 仍在 CSS 中，位移不替换它们。
    expect(cssBlock(".hmi-switch-label[data-position='top']")).toContain('transform: translateX(-50%)')
  })

  it('非法样式值不写入内联样式，也不注入任意 CSS', () => {
    const markup = render(BreakerQf, widget({
      props: {
        label: '1QF',
        labelStyle: { fontSize: 60, color: 'red; background: url(x)', dx: '3', background: 'yes' },
      },
    }))
    const label = labelTag(markup, 'label')
    expect(label).not.toContain('font-size')
    expect(label).not.toContain('color:')
    expect(label).not.toContain('background')
    expect(label).not.toContain('translate:calc(3px')
    expect(label).toContain('translate:calc(0px + var(--hmi-label-drag-x, 0px))')
  })

  it('编辑态标签可命中，运行态不拦截指针', () => {
    const editing = render(BreakerQf, widget({ mode: 'edit', props: { label: '1QF' } }))
    expect(editing).toContain('data-edit="true"')
    const running = render(BreakerQf, widget({ mode: 'run', props: { label: '1QF' } }))
    expect(running).not.toContain('data-edit=')

    expect(widgetsCss).toContain(
      ".hmi-widget-host:not([data-locked]) .hmi-widget[data-edit='true']",
    )
    expect(widgetsCss).toContain('pointer-events: auto')
    expect(cssBlock('.hmi-switch-label')).toContain('pointer-events: none')
    expect(cssBlock('.hmi-symbol-label')).toContain('pointer-events: none')
    // 设备说明区整体不拦截，只有编辑态的具体标签例外。
    expect(cssBlock('.hmi-equipment-caption')).toContain('pointer-events: none')
    expect(widgetsCss).toContain(
      ".hmi-widget-host:not([data-locked]) .hmi-equipment-image[data-edit='true'] .hmi-info-tag[data-label-key]",
    )
  })
})

describe('设备名称、规格、读数与状态标签', () => {
  const overlays = [
    {
      kind: 'value', slot: 'temp1', x: 0.8, y: 0.2, unit: '℃', decimals: 1, label: '绕组温度',
      labelStyle: { dx: 12, dy: -8, fontSize: 14, bold: true, color: '#ff0000', background: true },
    },
    {
      kind: 'led', slot: 'led1', x: 0.2, y: 0.2, label: '瓦斯', color: 'alarm',
      labelStyle: { color: '#00ff00' },
    },
    { kind: 'badge', slot: 'mode', x: 0.5, y: 0.5, label: '自动' },
  ]

  const values = {
    temp1: tag('T01.Temp1', 62.4),
    led1: tag('T01.GasAlarm', true),
  }

  function equipment(overrides: Partial<WidgetRenderProps> = {}): string {
    return render(EquipmentImage, widget({
      props: {
        src: 'transformer-35kv.svg',
        label: 'T01 主变压器',
        subtitle: '35kV/3.1kV · 12500kVA',
        labelStyle: { fontSize: 12 },
        subtitleStyle: { bold: false },
        overlays,
      },
      values,
      ...overrides,
    }))
  }

  it('名称与规格标记 label/subtitle，缺省字段保持原样', () => {
    const markup = equipment()
    const name = labelTag(markup, 'label')
    expect(name).toContain('class="hmi-equipment-name hmi-info-tag"')
    expect(name).toContain('font-size:12px')
    const subtitle = labelTag(markup, 'subtitle')
    expect(subtitle).toContain('class="hmi-equipment-subtitle hmi-info-tag"')
    expect(subtitle).toContain('font-weight:400')
  })

  it('overlay:N 使用原始数组下标，不受显示排序影响', () => {
    // x=0.2 的灯排在前面显示，但它的 key 仍是原始下标 1；badge 是下标 2。
    const markup = equipment()
    expect(markup.indexOf('data-label-key="overlay:1"')).toBeLessThan(markup.indexOf('data-label-key="overlay:0"'))
    expect(labelTag(markup, 'overlay:1')).toContain('class="hmi-equipment-led hmi-info-tag"')
    expect(labelTag(markup, 'overlay:0')).toContain('class="hmi-equipment-chip hmi-info-tag"')
    expect(labelTag(markup, 'overlay:2')).toContain('class="hmi-equipment-badge hmi-info-tag"')

    const withHole = readEquipmentOverlays({
      overlays: [null, { kind: 'value', slot: 'temp1' }, 'bad', { kind: 'led', slot: 'led1' }],
    })
    expect(withHole.map((overlay) => overlay.index)).toEqual([1, 3])
  })

  it('读数说明作为同一标签的前缀，保留实时值、单位和 decimals', () => {
    const markup = equipment()
    const chip = labelTag(markup, 'overlay:0')
    expect(chip).toContain('font-size:14px')
    expect(chip).toContain('font-weight:700')
    expect(chip).toContain('color:#ff0000')
    expect(markup).toContain('<span class="hmi-equipment-chip-label">绕组温度</span>')
    expect(markup).toContain('62.4')
    expect(markup).toContain('<em>℃</em>')
    // 说明前缀是标签内部行内文本，不是第二个可编辑标签。
    expect(markup.match(/data-label-key=/g)).toHaveLength(5)
  })

  it('状态灯只改说明，不覆盖灯点；故障、联锁和自动状态没有编辑入口', () => {
    const markup = equipment()
    const led = labelTag(markup, 'overlay:1')
    expect(led).toContain('color:#00ff00')
    expect(markup).toContain('class="hmi-equipment-led-dot"')
    expect(markup).toContain('data-lit="true"')
    expect(markup).toContain('background:var(--hmi-alarm-high)')

    const faulted = equipment({ values: { ...values, fault: tag('T01.GasAlarm', true) } })
    expect(faulted).toContain('class="hmi-equipment-fault hmi-info-tag"')
    const faultTag = faulted.match(/<span class="hmi-equipment-fault hmi-info-tag"[^>]*>/)?.[0] ?? ''
    expect(faultTag).not.toContain('data-label-key')

    const interlocked = render(BreakerQf, widget({
      props: { label: '1QF' },
      values: { status: tag('qf.status', false), interlock: tag('qf.interlock', true) },
    }))
    expect(interlocked).toContain('hmi-interlock-badge')
    const interlockTag = interlocked.match(/<span class="hmi-interlock-badge"[^>]*>/)?.[0] ?? ''
    expect(interlockTag).not.toContain('data-label-key')

    const tripped = render(ThermalRelay, widget({
      props: { label: 'FR1' },
      values: { tripped: tag('fr.tripped', true) },
    }))
    expect(tripped).toContain('hmi-thermal-badge')
    expect(tripped.match(/<span class="hmi-thermal-badge"[^>]*>/)?.[0] ?? '').not.toContain('data-label-key')

    const blown = render(Fuse, widget({
      props: { label: 'FU1' },
      values: { status: tag('fu.status', true), blown: tag('fu.blown', true) },
    }))
    expect(blown).toContain('hmi-symbol-badge')
    for (const badge of blown.match(/<span class="hmi-symbol-badge"[^>]*>/g) ?? []) {
      expect(badge).not.toContain('data-label-key')
    }
  })

  it('坏质量读数保留虚线语义色，用户文字色不覆盖质量提示', () => {
    const markup = equipment({ values: { ...values, temp1: tag('T01.Temp1', 62.4, 'bad') } })
    const chip = labelTag(markup, 'overlay:0')
    expect(chip).toContain('data-quality="bad"')
    expect(chip).not.toContain('color:#ff0000')
    expect(chip).toContain('background-color:var(--hmi-surface)')
    expect(cssBlock(".hmi-equipment-caption .hmi-equipment-chip[data-quality='bad']"))
      .toContain('border-style: dashed')
  })

  it('多状态设备图同样标记名称、规格与叠加项', () => {
    const markup = render(StateEquipment, widget({
      props: {
        label: '1UC-1 变频柜',
        subtitle: '12MW 水冷变频',
        overlays: [{ kind: 'led', slot: 'led1', x: 0.9, y: 0.1, label: '水冷' }],
      },
      values: { led1: tag('VFD.WaterCooling', true), state: tag('vfd.state', 0) },
    }))
    expect(labelTag(markup, 'label')).toContain('class="hmi-equipment-name hmi-info-tag"')
    expect(labelTag(markup, 'subtitle')).toContain('class="hmi-equipment-subtitle hmi-info-tag"')
    expect(labelTag(markup, 'overlay:0')).toContain('class="hmi-equipment-led hmi-info-tag"')
  })

  it('设备外框放开裁切，媒体区仍裁切并保留外框圆角', () => {
    expect(cssBlock('.hmi-equipment-shell')).toContain('overflow: visible')
    expect(cssBlock('.hmi-equipment-media')).toContain('overflow: hidden')
    expect(cssBlock(".hmi-equipment-image[data-layout='footer'] .hmi-equipment-media"))
      .toContain('border-bottom-left-radius: 0')
    expect(cssBlock(".hmi-equipment-image[data-layout='rail'] .hmi-equipment-media"))
      .toContain('border-top-right-radius: 0')
    const railCaption = cssBlock(
      ".hmi-equipment-image[data-layout='rail'] .hmi-equipment-caption",
    )
    expect(railCaption).not.toContain('overflow: hidden')
    expect(cssBlock('.hmi-equipment-caption .hmi-equipment-chip-label')).toContain('opacity')
  })
})

describe('独立文字标注', () => {
  it('根节点标记 text，保留原有节点样式与拖动，不叠加标签位移', () => {
    const markup = render(TextLabel, widget({
      props: { text: '说明文字', fontSize: 20, labelStyle: styledLabel },
    }))
    const root = labelTag(markup, 'text')
    expect(root).toContain('class="hmi-text-label"')
    expect(root).toContain('font-size:20px')
    expect(root).not.toContain('translate:')
    expect(root).not.toContain('color:#ff0000')
  })
})

describe('标签样式叠加', () => {
  it('保留原有 transform，只通过 translate 叠加已存位移与拖动增量', () => {
    const css = labelStyle({ labelStyle: { dx: -4, dy: 9 } }, 'label')
    expect(css.transform).toBeUndefined()
    expect(css.translate).toBe(
      'calc(-4px + var(--hmi-label-drag-x, 0px)) calc(9px + var(--hmi-label-drag-y, 0px))',
    )
  })

  it('语义状态只允许位置、字号、字重和底色，不覆盖文字色与描边', () => {
    const css = labelStyle({
      labelStyle: { color: '#112233', border: false, background: false, bold: true },
    }, 'label', { preserveSemantic: true })
    expect(css.color).toBeUndefined()
    expect(css.borderColor).toBeUndefined()
    expect(css.backgroundColor).toBe('transparent')
    expect(css.fontWeight).toBe(700)
  })
})
