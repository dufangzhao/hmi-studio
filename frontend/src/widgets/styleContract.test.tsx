import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createHookRenderer, findElement } from '../test/renderHooks'
import type { WidgetRenderProps } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { PropsForm } from '../editor/PropsForm'
import AnalogGauge from './analog-gauge'
import BreakerQf from './breaker-qf'
import Busbar from './busbar'
import EquipmentImage from './equipment-image'
import PowerSource from './power-source'
import StateEquipment from './state-equipment'
import ThermalRelay from './thermal-relay'
import TextLabel from './text-label'
import { resolveWidgetStyle, styleDefaults, styleFormProps } from './_shared/style'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

// Vitest 默认不处理 CSS（import 会被替换成空串），这里直接读宿主实际加载的样式文件。
const canvasCss = readFileSync(new URL('../canvas/canvas.css', import.meta.url), 'utf8')
const widgetsCss = readFileSync(new URL('./_shared/widgets.css', import.meta.url), 'utf8')

/**
 * G-P3-3 Fix C · 通用样式从「属性面板」到「实际渲染」的同一条链路。
 *
 * Inspector 只渲染 `styleFormProps(manifest)`，画布只合并 `styleDefaults(manifest)`；
 * 因此这两个函数输出的键与枚举必须正好等于控件真实消费的样式能力。测试不复制清单，
 * 而是用真实 Manifest 驱动 PropsForm 的 markup 与控件渲染，避免断言与实现各说各话。
 */

const baseWidget: WidgetRenderProps = {
  nodeId: 'label1',
  width: 160,
  height: 32,
  mode: 'run',
  props: {},
  values: {},
  topology: { state: 'deenergized', ports: {} },
  selected: false,
  onOpenFaceplate: () => {},
}

function widget(props: Record<string, unknown>): WidgetRenderProps {
  return { ...baseWidget, props }
}

function widgetWith(
  props: Record<string, unknown>,
  values: WidgetRenderProps['values'] = {},
  topology: WidgetRenderProps['topology'] = baseWidget.topology,
): WidgetRenderProps {
  return { ...baseWidget, props, values, topology }
}

/** 抽取真实 CSS 中选择器包含 `marker` 的全部规则，避免在测试里复制样式值。 */
function cssRules(css: string, marker: string): Array<{ selector: string; body: string }> {
  const rules: Array<{ selector: string; body: string }> = []
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim()
    if (selector.includes(marker)) rules.push({ selector, body: match[2] })
  }
  return rules
}

describe('text-label 通用样式：属性面板与渲染一致', () => {
  it('属性面板只提供 Manifest 声明的样式键与枚举', () => {
    const manifest = getWidgetManifest('text-label')!
    const schema = styleFormProps(manifest)
    // variant 是旧外观语义（plain/badge/card），不出现在通用样式区；
    // 未声明的 showLabel/labelPosition 也不会被凭空补出来。
    expect(Object.keys(schema)).toEqual(['tone', 'density', 'radius', 'icon'])
    expect(schema.variant).toBeUndefined()
    expect(schema.showLabel).toBeUndefined()
    expect(schema.labelPosition).toBeUndefined()
    expect(schema.tone).toMatchObject({ type: 'enum', default: 'auto' })
    expect(schema.icon).toMatchObject({ type: 'string' })

    const markup = renderToStaticMarkup(
      <PropsForm schema={schema} props={styleDefaults(manifest)} onChange={() => {}} />,
    )
    expect(markup).toContain('>语义色调<')
    expect(markup).toContain('>密度<')
    expect(markup).toContain('>圆角<')
    expect(markup).toContain('>icon<')
    expect(markup).toContain('<option value="pill">pill</option>')
    expect(markup).toContain('<option value="large">large</option>')
    expect(markup).not.toContain('<option value="plain">')
    expect(markup).not.toContain('>填充风格<')
    expect(markup).not.toContain('>文字位置<')
  })

  it('旧画面缺省时保持 plain/badge/card 原外观', () => {
    const manifest = getWidgetManifest('text-label')!
    const defaults = styleDefaults(manifest)
    const markup = renderToStaticMarkup(
      <TextLabel {...widget({ ...defaults, text: '并网', variant: 'badge' })} />,
    )
    expect(markup).toContain('data-variant="badge"')
    expect(markup).toContain('data-tone="auto"')
    expect(markup).toContain('data-density="normal"')
    expect(markup).toContain('data-radius="md"')
    // 默认档位不写内联色/圆角，字号仍是旧默认 14px。
    expect(markup).not.toContain('color:var(')
    expect(markup).not.toContain('border-radius:')
    expect(markup).toContain('font-size:14px')
    expect(markup).toContain('并网')
    expect(markup).not.toContain('hmi-generic-icon')
  })

  it('按属性面板设置 tone/density/radius/icon 后渲染出现对应变化', () => {
    const manifest = getWidgetManifest('text-label')!
    const markup = renderToStaticMarkup(
      <TextLabel {...widget({
        ...styleDefaults(manifest),
        text: '并网',
        variant: 'badge',
        tone: 'alarm',
        density: 'large',
        radius: 'pill',
        icon: 'bolt',
      })} />,
    )
    expect(markup).toContain('data-tone="alarm"')
    expect(markup).toContain('data-density="large"')
    expect(markup).toContain('data-radius="pill"')
    expect(markup).toContain('color:var(--hmi-alarm-high)')
    expect(markup).toContain('font-size:16.24px')
    expect(markup).toContain('border-radius:999px')
    expect(markup).toContain('data-variant="badge"')
    // 内置图形以受信任的内联 SVG 渲染，不接受任意字符串。
    expect(markup).toContain('data-icon-state="glyph"')
    expect(markup).toContain('<svg class="hmi-generic-icon"')
    expect(markup).toContain('<path')
  })

  it('工程 assets 图片走 /api/assets，非法或越界值不注入任何标记', () => {
    const asset = renderToStaticMarkup(
      <TextLabel {...widget({ text: '厂徽', icon: 'assets/fameview/logos/logo.jpg' })} />,
    )
    expect(asset).toContain('data-icon-state="asset"')
    expect(asset).toContain('<img class="hmi-generic-icon" src="/api/assets/fameview/logos/logo.jpg"')

    for (const icon of ['<svg onload="alert(1)">', 'https://evil.example/x.svg', 'assets/../project.json']) {
      const markup = renderToStaticMarkup(<TextLabel {...widget({ text: '厂徽', icon })} />)
      expect(markup, icon).toContain('data-icon-state="invalid"')
      expect(markup, icon).not.toContain('<img')
      expect(markup, icon).not.toContain('<svg class="hmi-generic-icon"')
    }
    // 非法值只作为转义后的提示文本出现，绝不成为标签或事件属性。
    const escaped = renderToStaticMarkup(
      <TextLabel {...widget({ text: '厂徽', icon: '<svg onload="alert(1)">' })} />,
    )
    expect(escaped).toContain('title="图标资源无效：&lt;svg onload=&quot;alert(1)&quot;&gt;"')
    expect(escaped).not.toContain('<svg onload')
  })

  it('图标首尾去除 BOM 但不去除 NEL，与服务端使用同一规则', () => {
    const builtin = renderToStaticMarkup(<TextLabel {...widget({ icon: '\uFEFFbolt\uFEFF' })} />)
    const invalid = renderToStaticMarkup(<TextLabel {...widget({ icon: '\u0085bolt\u0085' })} />)
    expect(builtin).toContain('data-icon-state="glyph"')
    expect(invalid).toContain('data-icon-state="invalid"')
  })
})

describe('power-source 旧控件通用样式：真实宿主装饰选择器与实际渲染', () => {
  const value = (active: boolean) => ({
    active: { id: 'power.active', value: active, quality: 'good' as const, tsMs: 1 },
  })

  function renderHost(markup: string, attrs: Record<string, string>): string {
    const hostAttrs = Object.entries(attrs).map(([key, item]) => ` ${key}="${item}"`).join('')
    return `<div class="hmi-widget-host"${hostAttrs}>${markup}</div>`
  }

  it('canvas.css 的 variant/density/radius 规则接到电源点真实装饰目标', () => {
    expect(typeof canvasCss).toBe('string')
    expect(canvasCss).toContain('.hmi-power-source-body')
    // 直接读 HmiCanvas 宿主加载的装饰样式。
    for (const variant of ['soft', 'outline', 'ghost']) {
      const rule = cssRules(canvasCss, `[data-style-variant='${variant}']`)
        .find((item) => item.selector.includes('.hmi-power-source-body'))
      expect(rule?.selector, variant).toContain('.hmi-power-source-body')
      expect(rule?.body, variant).toContain('fill:')
      expect(rule?.body, variant).not.toMatch(/(?:^|[;\s])(?:opacity|stroke(?:-opacity)?)\s*:/)
    }
    for (const density of ['compact', 'large']) {
      const rule = cssRules(canvasCss, `[data-style-density='${density}']`)
        .find((item) => item.selector.includes('.hmi-power-source-label'))
      expect(rule?.selector, density).toContain('.hmi-power-source-label')
      expect(rule?.body, density).toContain('font-size')
    }
    const radius = cssRules(canvasCss, '[data-style-radius]')
      .find((item) => item.body.includes('border-radius: var(--hmi-style-radius)'))
    expect(radius?.selector).toContain('.hmi-power-source-label')
    // 标签底片由共享小标签规则提供；显式圆角只替换圆角档位，不再重复铺底。
    expect(cssRules(canvasCss, '[data-style-radius] .hmi-power-source-label')).toHaveLength(0)
    expect(cssRules(widgetsCss, '.hmi-info-tag')[0]?.body).toContain('background: var(--hmi-surface)')
    expect(cssRules(widgetsCss, '.hmi-info-tag')[0]?.body).toContain('border: 1px solid var(--hmi-border)')
  })

  it('电源名称复用开关位号的小标签与 left 位置', () => {
    const markup = renderToStaticMarkup(
      <PowerSource {...widgetWith({ label: '35kV 电网电源' }, value(true))} />,
    )
    expect(markup).toContain('class="hmi-switch-label hmi-power-source-label"')
    expect(markup).toContain('data-position="left"')
    // 默认放在左侧，避免与上方开关位号重叠。
    expect(markup).not.toContain('data-position="top"')
    expect(markup).toContain('35kV 电网电源')
  })

  it('左侧空间不足时把电源标签移到上方，平移后恢复且释放观察器', () => {
    const renderer = createHookRenderer()
    const root = { getBoundingClientRect: () => ({ left: 14 }) }
    const anchor = { closest: () => root, getBoundingClientRect: () => ({ left: -17.1 }) }
    const disconnect = vi.fn()
    let move!: (x: number) => void
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: unknown[]) => void, options: IntersectionObserverInit) {
        expect(options.root).toBe(root)
        move = (left) => callback([{ boundingClientRect: { left }, rootBounds: { left: 14 } }])
      }
      observe = (element: unknown) => expect(element).toBe(anchor)
      disconnect = disconnect
    })
    try {
      const draw = () => renderer.render(
        () => PowerSource({ ...widget({ label: '400V 进线电源' }), width: 64, height: 48 }),
        tree => {
          const labelAnchor = findElement(tree, el => el.props.className === 'hmi-power-label-anchor')
          ;(labelAnchor as unknown as { ref: { current: unknown } }).ref.current = anchor
        },
      )
      draw()
      // 初次布局即选好位置，此时观察器还没有回报。
      const clipped = renderToStaticMarkup(draw())
      expect(clipped).toContain('data-position="top"')
      expect(clipped).toContain('400V 进线电源')
      move(35)
      expect(renderToStaticMarkup(draw())).toContain('data-position="left"')
      move(-17.1)
      expect(renderToStaticMarkup(draw())).toContain('data-position="top"')
    } finally {
      renderer.unmount()
      vi.unstubAllGlobals()
    }
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('带电/失电/未知语义色、交流符号、引线与端口不随装饰改变', () => {
    const active = renderToStaticMarkup(<PowerSource {...widgetWith({ label: '35kV' }, value(true))} />)
    expect(active).toContain('hmi-power-source-body')
    expect(active).toContain('stroke="var(--hmi-energized)"')
    expect(active).toContain('d="M24 20 Q28 13 32 20 T40 20"')
    expect(active).toContain('viewBox="0 0 160 32"')
    expect(active).toMatch(/data-lead="out" x1="80" y1="[\d.]+" x2="80" y2="32"/)
    expect(active).not.toContain('stroke-dasharray="4 3"')

    const off = renderToStaticMarkup(<PowerSource {...widgetWith({ label: '35kV' }, value(false))} />)
    expect(off).toContain('stroke="var(--hmi-deenergized)"')
    expect(off).toContain('fill="none"')

    const unknown = renderToStaticMarkup(<PowerSource {...widgetWith(
      { label: '35kV' }, {}, { state: 'unknown', ports: {} },
    )} />)
    expect(unknown).toContain('stroke="var(--hmi-unknown)"')
    expect(unknown).toContain('stroke-dasharray="4 3"')
    expect(unknown).toContain('>?</text>')
    expect(unknown.match(/data-lead="out"[^>]+?y2="32"/)?.[0]).toBe(active.match(/data-lead="out"[^>]+?y2="32"/)?.[0])
  })

  it('宿主同时设置 ghost/large/pill 时属性与目标类名完整，形成真实级联输入', () => {
    const markup = renderHost(
      renderToStaticMarkup(<PowerSource {...widgetWith({ label: '35kV' }, value(true))} />),
      { 'data-style-variant': 'ghost', 'data-style-density': 'large', 'data-style-radius': 'pill' },
    )
    expect(markup).toContain('data-style-variant="ghost"')
    expect(markup).toContain('data-style-density="large"')
    expect(markup).toContain('data-style-radius="pill"')
    expect(markup).toContain('class="hmi-power-source-body"')
    expect(markup).toContain('class="hmi-switch-label hmi-power-source-label"')
    expect(markup).toContain('data-position="left"')
    // 装饰只落在宿主与位号，不新增可点击元素，也不改变 SVG 的端口锚点。
    expect(markup).not.toContain('tabindex')
    expect(markup).not.toContain('role="button"')
    expect(markup).toMatch(/data-lead="out" x1="80" y1="[\d.]+" x2="80" y2="32"/)
  })
})

describe('G-P3-3-R2 · 旧控件剩余样式缺口：宿主选择器接到真实装饰目标', () => {
  function hasRule(marker: string, target: string, body?: string): boolean {
    return cssRules(canvasCss, marker)
      .some((rule) => rule.selector.includes(target) && (body === undefined || rule.body.includes(body)))
  }

  it('变压器/热继电器：variant 落在符号本体，density/圆角落在位号与变比小字', () => {
    const thermal = renderToStaticMarkup(<ThermalRelay {...widgetWith(
      { label: 'FR1' },
      { tripped: { id: 'fr.tripped', value: false, quality: 'good', tsMs: 1 } },
    )} />)
    expect(thermal).toContain('class="hmi-symbol-body"')

    for (const variant of ['soft', 'outline', 'ghost']) {
      expect(hasRule(`[data-style-variant='${variant}']`, '.hmi-symbol-body', 'fill'), variant).toBe(true)
    }
    for (const density of ['compact', 'large']) {
      expect(hasRule(`[data-style-density='${density}']`, '.hmi-symbol-label', 'font-size'), density).toBe(true)
      expect(hasRule(`[data-style-density='${density}']`, '.hmi-symbol-caption', 'font-size'), density).toBe(true)
    }
    // 变比小字同样要响应圆角；旧实现只覆盖了位号。
    expect(hasRule('[data-style-radius]', '.hmi-symbol-caption', 'border-radius: var(--hmi-style-radius)')).toBe(true)
    // 状态描边、动作徽标与上下引线仍由遥信/拓扑决定。
    expect(thermal).toContain('stroke="var(--hmi-deenergized)"')
    expect(thermal).toContain('data-lead="top"')
    expect(thermal).toContain('data-lead="bottom"')
  })

  it('三类开关：variant 只改圆框内表面，外圈/刀闸/静触点/端口保持原样', () => {
    const breaker = renderToStaticMarkup(<BreakerQf {...widgetWith(
      { label: '1QF' },
      { status: { id: 'qf.status', value: false, quality: 'good', tsMs: 1 } },
    )} />)
    expect(breaker).toContain('hmi-switch')
    expect(breaker).toContain('hmi-switch-svg')

    for (const variant of ['soft', 'outline', 'ghost']) {
      expect(hasRule(
        `[data-style-variant='${variant}']`,
        '.hmi-switch > .hmi-switch-svg > circle:first-of-type',
        'fill',
      ), variant).toBe(true)
    }
    // 状态色与端口引线仍在真实渲染中，variant 规则只写 fill。
    expect(breaker).toContain('stroke="var(--hmi-deenergized)"')
    expect(breaker).toMatch(/data-lead="bottom" x1="80" y1="[\d.]+" x2="80" y2="32"/)
    expect(breaker).toContain('class="hmi-switch-label"')
  })

  it('status-led：圆角没有合法装饰目标，Manifest 不再声明，面板/CLI/文档一致', () => {
    const manifest = getWidgetManifest('status-led')!
    expect(resolveWidgetStyle(manifest).radius).toEqual([])
    expect(styleFormProps(manifest)).not.toHaveProperty('radius')
    expect(styleDefaults(manifest)).not.toHaveProperty('radius')
    // 其余三维仍有真实装饰目标，不能一并砍掉。
    expect(styleFormProps(manifest)).toHaveProperty('tone')
    expect(styleFormProps(manifest)).toHaveProperty('variant')
    expect(styleFormProps(manifest)).toHaveProperty('density')
  })

  it('指针仪表：tone/variant/density 接到表盘与文字，radius 明确不声明', () => {
    const gauge = renderToStaticMarkup(<AnalogGauge {...widgetWith(
      { label: '转速', unit: 'rpm', zones: [{ from: 0, to: 10, color: 'good' }] },
      { value: { id: 'g.value', value: 12.4, quality: 'good', tsMs: 1 } },
    )} />)
    expect(gauge).toContain('hmi-gauge-body')
    expect(gauge).toContain('hmi-gauge-label')
    expect(gauge).toContain('hmi-gauge-reading')
    expect(gauge).toContain('hmi-gauge-unit')

    expect(hasRule('[data-style-tone]', '.hmi-gauge-label', 'fill: var(--hmi-style-tone)')).toBe(true)
    for (const variant of ['soft', 'outline', 'ghost']) {
      expect(hasRule(`[data-style-variant='${variant}']`, '.hmi-gauge-body', 'fill'), variant).toBe(true)
    }
    expect(hasRule("[data-style-density='compact']", '.hmi-gauge-label', 'font-size: 10px')).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-gauge-reading', 'font-size: 21px')).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-gauge-unit', 'font-size: 11px')).toBe(true)

    const manifest = getWidgetManifest('analog-gauge')!
    expect(resolveWidgetStyle(manifest).radius).toEqual([])
    expect(styleFormProps(manifest)).not.toHaveProperty('radius')
    // 指针/分区弧仍由遥测与质量决定，样式标记不得替换这些语义色。
    expect(gauge).toContain('stroke="var(--hmi-accent)"')
    expect(gauge).toContain('stroke="var(--hmi-good)"')
  })

  it('母线：tone/variant 只作用于母线名装饰片，density/radius 只调字号与本体圆角', () => {
    const busbar = renderToStaticMarkup(<Busbar {...widgetWith(
      { label: '1AH' },
      {},
      { state: 'energized', ports: {} },
    )} />)
    expect(busbar).toContain('class="hmi-busbar"')
    expect(busbar).toContain('<span>1AH</span>')
    // 带电填充仍是内联语义色，不能被通用样式改写。
    expect(busbar).toContain('background:var(--hmi-energized)')

    expect(hasRule('[data-style-tone]', '.hmi-busbar > span', 'color: var(--hmi-style-tone)')).toBe(true)
    expect(hasRule("[data-style-variant='soft']", '.hmi-busbar > span', 'background-color')).toBe(true)
    // soft 浅色装饰片上不能继续用白色母线名，未显式 tone 时改正文色。
    expect(hasRule("[data-style-variant='soft']", '.hmi-busbar > span', 'color: var(--hmi-text-primary)')).toBe(true)
    expect(hasRule("[data-style-variant='outline']", '.hmi-busbar > span', 'background-color')).toBe(true)
    expect(hasRule("[data-style-variant='ghost']", '.hmi-busbar > span', 'opacity: 0.72')).toBe(true)
    expect(hasRule("[data-style-density='compact']", '.hmi-busbar', 'font-size: 10px')).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-busbar', 'font-size: 13px')).toBe(true)
    expect(hasRule('[data-style-radius]', '.hmi-busbar', 'border-radius: var(--hmi-style-radius)')).toBe(true)
  })

  it('equipment-image / state-equipment：说明条 density 只调内边距、间距与标签字号', () => {
    const equipment = renderToStaticMarkup(
      <EquipmentImage {...widget({ label: '主变', subtitle: 'T01 · 2MVA' })} />,
    )
    const state = renderToStaticMarkup(
      <StateEquipment {...widget({ label: '变频器', subtitle: 'INV01', fallbackText: '设备图缺失' })} />,
    )
    expect(equipment).toContain('hmi-equipment-caption')
    expect(state).toContain('hmi-equipment-caption')

    expect(hasRule("[data-style-density='compact']", '.hmi-equipment-caption', 'padding: 1px 2px 2px')).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-equipment-caption', 'padding: 3px 4px 4px')).toBe(true)
    expect(hasRule("[data-style-density='compact']", '.hmi-info-tag', 'font-size: 10px')).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-info-tag', 'font-size: 13px')).toBe(true)
    // 标签的边框、底色与等宽字体仍由共享小标签规则提供，density 不复制外观。
    expect(hasRule('[data-style-tone]', '.hmi-equipment-caption strong', 'color: var(--hmi-style-tone)'))
      .toBe(true)
  })

  it('同批发现：分段选择轨道圆角与状态徽标密度也接到宿主', () => {
    expect(hasRule(
      '[data-style-radius]',
      '.hmi-selector[data-orientation] .hmi-selector-track',
      'border-radius: var(--hmi-style-radius)',
    )).toBe(true)
    expect(hasRule("[data-style-density='large']", '.hmi-status-badge', 'font-size: 13px')).toBe(true)

    const badge = getWidgetManifest('status-badge')!
    expect(Object.keys(styleFormProps(badge)).sort()).toEqual(['density', 'radius'])
    expect(badge.propsSchema.onTone).toMatchObject({ type: 'enum', options: expect.arrayContaining(['good']) })
    expect(badge.propsSchema.offTone).toMatchObject({ type: 'enum', options: expect.arrayContaining(['alarm']) })
  })

  it('档位选择器可区分沿用原圆角与明确选中 md', () => {
    const schema = styleFormProps(getWidgetManifest('selector-switch')!)
    const form = (props: Record<string, unknown>) => renderToStaticMarkup(
      <PropsForm schema={schema} props={props} onChange={() => {}} resettableEnum="radius" />,
    )
    expect(form({})).toContain('<option value="" selected="">沿用控件默认</option>')
    expect(form({ radius: 'md' })).toContain('<option value="md" selected="">md</option>')
  })
})
