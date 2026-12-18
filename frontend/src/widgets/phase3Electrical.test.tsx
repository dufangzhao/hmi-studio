import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TagQuality, TagRuntimeValue, TagValue, WidgetRenderProps } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import CableHead from './cable-head'
import EarthSwitch from './earth-switch'
import FlowArrow from './flow-arrow'
import Fuse from './fuse'
import Generator from './generator'
import Motor from './motor'
import SurgeArrester from './surge-arrester'
import {
  readStyle, resolveWidgetStyle, styleData, styleDefaults, styleFormProps, STYLE_DENSITIES, STYLE_RADII, STYLE_TONES,
  STYLE_VARIANTS,
} from './_shared/style'

const baseWidget: WidgetRenderProps = {
  nodeId: 'node1',
  width: 56,
  height: 72,
  mode: 'run',
  props: {},
  values: {},
  topology: { state: 'deenergized', ports: { top: 'deenergized', bottom: 'deenergized' } },
  selected: false,
  onOpenFaceplate: () => {},
}

function widget(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  return { ...baseWidget, ...overrides }
}

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

const NEW_WIDGETS = [
  'fuse', 'earth-switch', 'surge-arrester', 'cable-head', 'motor', 'generator', 'flow-arrow',
] as const

describe('phase 3 electrical manifests', () => {
  it.each(NEW_WIDGETS)('%s 声明样式能力、实例样式属性与主题 Token', (id) => {
    const manifest = getWidgetManifest(id)
    expect(manifest, id).toBeDefined()
    expect(manifest?.style?.tone).toEqual([...STYLE_TONES])
    expect(manifest?.style?.variant).toEqual([...STYLE_VARIANTS])
    expect(manifest?.style?.density).toEqual([...STYLE_DENSITIES])
    expect(manifest?.style?.radius).toEqual([...STYLE_RADII])
    for (const key of ['tone', 'variant', 'density', 'radius'] as const) {
      expect(manifest?.propsSchema[key], `${id}.${key}`).toBeDefined()
    }
    expect(manifest?.themeTokens).toContain('--hmi-energized')
    expect(manifest?.themeTokens).toContain('--hmi-deenergized')
    expect(manifest?.themeTokens).toContain('--hmi-unknown')
    expect(manifest?.themeTokens.every((token) => token.startsWith('--hmi-'))).toBe(true)
  })

  it('旧 Manifest 未声明 style：四维全部支持，装饰能力仍以自身属性为准', () => {
    // 旧控件（未声明 style）按 design §2.2 视为四个颜色/形状维度全部支持；
    // 但 showLabel/labelPosition/icon 必须真的由控件属性承载，不能凭空「全部支持」——
    // 否则命令行与属性面板会放行画布根本不会消费的字段。
    const breaker = getWidgetManifest('breaker-qf')
    const busbar = getWidgetManifest('busbar')
    expect(breaker?.style).toBeUndefined()
    expect(busbar?.style).toBeUndefined()

    const inherited = resolveWidgetStyle(breaker!)
    expect(inherited.inherited).toBe(true)
    expect(inherited.tone).toEqual(STYLE_TONES)
    expect(inherited.variant).toEqual(STYLE_VARIANTS)
    expect(inherited.density).toEqual(STYLE_DENSITIES)
    expect(inherited.radius).toEqual(STYLE_RADII)
    expect(inherited.native).toEqual([])
    expect(inherited.showLabel).toBe(true)
    expect(inherited.labelPosition).toEqual(['top', 'left', 'right', 'bottom'])
    expect(inherited.icon).toBe(false)

    const bare = resolveWidgetStyle(busbar!)
    expect(bare.showLabel).toBe(false)
    expect(bare.labelPosition).toEqual([])
    expect(bare.icon).toBe(false)

    // 属性面板只补旧控件真正可设置的四维；不生成 showLabel/labelPosition/icon。
    expect(Object.keys(styleFormProps(breaker!))).toEqual(['tone', 'variant', 'density', 'radius'])
    expect(Object.keys(styleFormProps(busbar!))).toEqual(['tone', 'variant', 'density', 'radius'])
    expect(styleDefaults(breaker!)).toEqual({ tone: 'auto', variant: 'solid', density: 'normal', radius: 'md' })
    // 老画面没有任何 style 取值时，默认值仍可被画布安全读出。
    expect(readStyle({})).toEqual({ tone: 'auto', variant: 'solid', density: 'normal', radius: 'md' })
  })

  it('显式 style 只开放声明维度，控件自有的同名旧属性保留原语义', () => {
    const label = resolveWidgetStyle(getWidgetManifest('text-label')!)
    expect(label.inherited).toBe(false)
    expect(label.native).toContain('variant')
    expect(label.variant).toEqual([])
    expect(label.tone).toEqual(STYLE_TONES)
    expect(label.showLabel).toBe(false)
    expect(label.labelPosition).toEqual([])
    expect(label.icon).toBe(true)
    expect(Object.keys(styleFormProps(getWidgetManifest('text-label')!)))
      .toEqual(['tone', 'density', 'radius', 'icon'])

    // 旧变体枚举由 propsSchema 自己定义，不参与通用 variant。
    expect(getWidgetManifest('text-label')?.propsSchema.variant).toMatchObject({
      options: ['plain', 'badge', 'card'],
    })
    expect(styleData(readStyle({ variant: 'ghost' }), ['variant'])).not.toHaveProperty('data-variant')
  })

  it('电气安全符号不开放图标覆盖，避免装饰挡住带电/开关/报警状态', () => {
    for (const id of NEW_WIDGETS) {
      const manifest = getWidgetManifest(id)
      expect(resolveWidgetStyle(manifest!), id).toMatchObject({ icon: false })
      expect(styleFormProps(manifest!), id).not.toHaveProperty('icon')
    }
  })

  it('样式实例值只收窄枚举，非法值回退默认', () => {
    expect(readStyle({})).toEqual({ tone: 'auto', variant: 'solid', density: 'normal', radius: 'md' })
    expect(readStyle({ tone: 'bogus', variant: 'bogus', density: 'bogus', radius: 'bogus' }))
      .toEqual({ tone: 'auto', variant: 'solid', density: 'normal', radius: 'md' })
    expect(styleData({ tone: 'alarm', variant: 'outline', density: 'compact', radius: 'pill' })).toEqual({
      'data-tone': 'alarm',
      'data-variant': 'outline',
      'data-density': 'compact',
      'data-radius': 'pill',
    })
  })
})

describe('fuse', () => {
  it('熔断器复用条件导通：可靠 false 才导通，熔断动作不新增写通道', () => {
    const manifest = getWidgetManifest('fuse')
    expect(manifest?.topology).toMatchObject({
      role: 'switch',
      conduction: {
        mode: 'conditional',
        whenSlot: 'blown',
        equals: false,
        pairs: [['top', 'bottom']],
      },
    })
    expect(manifest?.tagSlots.blown.direction).toBe('read')
    expect(manifest?.tagSlots.blown.required).toBe(false)
  })

  it('未绑定熔断遥信时按未知态处理，不伪造正常导通', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget()} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="unbound"')
    expect(markup).toContain('stroke-dasharray="4 3"')
    expect(markup).toContain('>?</text>')
    expect(markup).toContain('状态未知')
    expect(markup).not.toContain('data-state="normal"')
  })

  it('可靠熔断真值显示红色熔断态与断口', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget({ values: { blown: tag('fu.blown', true) } })} />)
    expect(markup).toContain('data-state="blown"')
    expect(markup).toContain('data-feedback="true"')
    expect(markup).toContain('data-break="true"')
    expect(markup).toContain('stroke="var(--hmi-alarm-high)"')
    expect(markup).toContain('熔断')
  })

  it('可靠假值才显示正常贯穿线', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget({ values: { blown: tag('fu.blown', false) } })} />)
    expect(markup).toContain('data-state="normal"')
    expect(markup).toContain('data-feedback="false"')
    expect(markup).toContain('data-through="true"')
    expect(markup).not.toContain('data-break="true"')
    expect(markup).not.toContain('状态未知')
  })

  it.each(['bad', 'uncertain'] as const)('熔断遥信质量 %s 时按未知态处理', (quality) => {
    const markup = renderToStaticMarkup(<Fuse {...widget({ values: { blown: tag('fu.blown', true, quality) } })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="unreliable"')
    expect(markup).toContain('stroke-dasharray="4 3"')
    expect(markup).toContain('>?</text>')
    expect(markup).not.toContain('data-break="true"')
  })

  it.each([null, 'true', 1, 0] as const)('熔断遥信为 %s 等非布尔值时按未知态处理', (value) => {
    const markup = renderToStaticMarkup(<Fuse {...widget({ values: { blown: tag('fu.blown', value) } })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="invalid"')
    expect(markup).toContain('>?</text>')
    expect(markup).not.toContain('data-state="normal"')
    expect(markup).not.toContain('data-state="blown"')
  })

  it('已绑定但运行值缺失时按未知态处理', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget({ values: { blown: undefined } })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="missing"')
    expect(markup).toContain('>?</text>')
  })

  it('引线跟随各自端口拓扑，另一端来电仍被独立显示', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget({
      values: { blown: tag('fu.blown', true) },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'deenergized' } },
    })} />)
    expect(markup).toMatch(/data-lead="top"[^>]*var\(--hmi-energized\)/)
    expect(markup).toMatch(/data-lead="bottom"[^>]*var\(--hmi-deenergized\)/)
    expect(markup).toContain('data-port-top="energized"')
    expect(markup).toContain('data-port-bottom="deenergized"')

    const backfeed = renderToStaticMarkup(<Fuse {...widget({
      values: { blown: tag('fu.blown', true) },
      topology: { state: 'energized', ports: { top: 'deenergized', bottom: 'energized' } },
    })} />)
    expect(backfeed).toMatch(/data-lead="top"[^>]*var\(--hmi-deenergized\)/)
    expect(backfeed).toMatch(/data-lead="bottom"[^>]*var\(--hmi-energized\)/)
    expect(backfeed).toContain('data-port-top="deenergized"')
    expect(backfeed).toContain('data-port-bottom="energized"')
  })
})

describe('earth-switch', () => {
  it('合位按 status=true 条件导通，与既有开关拓扑规则一致', () => {
    const manifest = getWidgetManifest('earth-switch')
    expect(manifest?.topology).toMatchObject({
      role: 'switch',
      conduction: { mode: 'conditional', whenSlot: 'status', equals: true, pairs: [['top', 'bottom']] },
    })
    expect(manifest?.tagSlots.status.required).toBe(true)
  })

  it('声明 switch-control 面板与可选写控/联锁槽位，端口与拓扑保持不变', () => {
    const manifest = getWidgetManifest('earth-switch')
    expect(manifest?.faceplate).toBe('switch-control')
    expect(manifest?.tagSlots.cmdClose).toMatchObject({
      dataTypes: ['bool'], direction: 'write', required: false,
    })
    expect(manifest?.tagSlots.cmdOpen).toMatchObject({
      dataTypes: ['bool'], direction: 'write', required: false,
    })
    expect(manifest?.tagSlots.interlock).toMatchObject({
      dataTypes: ['bool'], direction: 'read', required: false,
    })
    expect(manifest?.tagSlots.status.required).toBe(true)
    expect(manifest?.ports).toEqual([
      { id: 'top', side: 'top', offset: 0.5, electrical: true },
      { id: 'bottom', side: 'bottom', offset: 0.5, electrical: true },
    ])
  })

  it('仅在绑定 interlock 且生效或不可信时展示保守联锁徽标', () => {
    const active = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false), interlock: tag('qe.lock', true) },
    })} />)
    expect(active).toContain('hmi-interlock-badge')
    expect(active).toContain('禁止并网')

    const released = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false), interlock: tag('qe.lock', false) },
    })} />)
    expect(released).not.toContain('hmi-interlock-badge')

    const unreliable = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false), interlock: tag('qe.lock', false, 'bad') },
    })} />)
    expect(unreliable).toContain('hmi-interlock-badge')
    expect(unreliable).toContain('联锁异常')

    const missing = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false), interlock: undefined },
    })} />)
    expect(missing).toContain('hmi-interlock-badge')
    expect(missing).toContain('联锁异常')

    const unbound = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false) },
    })} />)
    expect(unbound).not.toContain('hmi-interlock-badge')
  })

  it('合位显示竖直刀闸、合位徽标与三横线接地符号', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', true) },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
    })} />)
    expect(markup).toContain('data-state="closed"')
    expect(markup).toContain('data-feedback="true"')
    expect(markup).toContain('data-blade="true" d="M28 50 L28 28"')
    expect(markup).toContain('data-earth="true"')
    expect((markup.match(/data-earth-line=/g) ?? [])).toHaveLength(3)
    expect(markup).toContain('合位')
  })

  it('分位显示斜向刀闸与分位徽标', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({ values: { status: tag('qe.status', false) } })} />)
    expect(markup).toContain('data-state="open"')
    expect(markup).toContain('data-feedback="false"')
    expect(markup).toContain('data-blade="true" d="M28 50 L17 30"')
    expect(markup).toContain('分位')
  })

  it('质量异常时画未知虚线并标注问号', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', true, 'bad') },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="unreliable"')
    expect(markup).toContain('stroke-dasharray="4 3"')
    expect(markup).toContain('>?</text>')
    expect(markup).not.toContain('合位')
    expect(markup).not.toContain('分位')
  })

  it('simulated + null 与求解器一致判未知，不画成确定分位', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', null, 'simulated') },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="invalid"')
    expect(markup).toContain('stroke-dasharray="4 3"')
    expect(markup).toContain('>?</text>')
    expect(markup).not.toContain('分位')
    expect(markup).not.toContain('合位')
  })

  it.each(['true', 1, 0] as const)('非布尔值 %s 不画成确定分位/合位', (value) => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', value) },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="invalid"')
    expect(markup).not.toContain('分位')
  })

  it('已绑定但运行值缺失按未知处理，不宣称分位', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({ values: { status: undefined } })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="missing"')
    expect(markup).not.toContain('分位')
  })

  it('未绑定合位反馈与坏质量都按未知处理，只有可靠布尔才给出确定状态', () => {
    const unbound = renderToStaticMarkup(<EarthSwitch {...widget()} />)
    expect(unbound).toContain('data-state="unknown"')
    expect(unbound).toContain('data-feedback="unbound"')
    expect(unbound).toContain('状态未知')
    expect(unbound).not.toContain('分位')

    const uncertain = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', false, 'uncertain') },
    })} />)
    expect(uncertain).toContain('data-state="unknown"')
    expect(uncertain).toContain('data-feedback="unreliable"')
    expect(uncertain).not.toContain('分位')
  })

  it('合位时接地符号跟随下端拓扑着色', () => {
    const markup = renderToStaticMarkup(<EarthSwitch {...widget({
      values: { status: tag('qe.status', true) },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
    })} />)
    expect(markup).toMatch(/data-earth="true" stroke="var\(--hmi-energized\)"/)
  })

  it('variant 从 solid 切 ghost 只改符号表面，状态/端口/标签保持可靠', () => {
    const render = (variant: string) => renderToStaticMarkup(<EarthSwitch {...widget({
      props: { variant, label: 'QE1' },
      values: { status: tag('qe.status', false) },
      topology: { state: 'deenergized', ports: { top: 'deenergized', bottom: 'deenergized' } },
    })} />)
    const solid = render('solid')
    const ghost = render('ghost')

    expect(solid).toContain('data-variant="solid"')
    expect(ghost).toContain('data-variant="ghost"')
    expect(solid).toMatch(/hmi-symbol-body[^>]*fill="var\(--hmi-surface\)"/)
    expect(ghost).toMatch(/hmi-symbol-body[^>]*fill="transparent"/)
    expect(solid).not.toBe(ghost)

    // 只允许表面填充与 variant 标记变化；刀闸、端口、状态与标签必须逐字一致。
    const normalize = (markup: string) => markup
      .replace(/data-variant="(solid|ghost)"/, 'data-variant="*"')
      .replace(/fill="(var\(--hmi-surface\)|transparent)"/, 'fill="*"')
    expect(normalize(solid)).toBe(normalize(ghost))
    for (const markup of [solid, ghost]) {
      expect(markup).toContain('data-state="open"')
      expect(markup).toContain('data-feedback="false"')
      expect(markup).toContain('data-port-top="deenergized"')
      expect(markup).toContain('data-port-bottom="deenergized"')
      expect(markup).toContain('data-blade="true" d="M28 50 L17 30"')
      expect(markup).toContain('stroke="var(--hmi-deenergized)"')
      expect(markup).toContain('>QE1</span>')
      expect(markup).toContain('分位')
    }
  })
})

describe('surge-arrester', () => {
  it('避雷器按并联到地的 terminal 处理，不串入主回路', () => {
    const manifest = getWidgetManifest('surge-arrester')
    expect(manifest?.topology.role).toBe('terminal')
    expect(manifest?.tagSlots.status.required).toBe(true)
    expect(manifest?.tagSlots.count.required).toBe(false)
  })

  it('可靠带电/失电/未知三态着色', () => {
    const on = renderToStaticMarkup(<SurgeArrester {...widget({ values: { status: tag('f.status', true) } })} />)
    expect(on).toContain('data-state="energized"')
    expect(on).toContain('stroke="var(--hmi-energized)"')
    expect(on).toContain('data-arrow-head="true"')

    const off = renderToStaticMarkup(<SurgeArrester {...widget({ values: { status: tag('f.status', false) } })} />)
    expect(off).toContain('data-state="deenergized"')
    expect(off).toContain('stroke="var(--hmi-deenergized)"')

    const unknown = renderToStaticMarkup(<SurgeArrester {...widget({ values: { status: tag('f.status', true, 'bad') } })} />)
    expect(unknown).toContain('data-state="unknown"')
    expect(unknown).toContain('stroke-dasharray="4 3"')
    expect(unknown).toContain('>?</text>')
  })

  it('动作计数只在质量可靠时显示，异常显示 -- 次', () => {
    const reliable = renderToStaticMarkup(<SurgeArrester {...widget({
      values: { status: tag('f.status', true), count: tag('f.count', 7) },
    })} />)
    expect(reliable).toContain('7 次')
    expect(reliable).toContain('data-tone="accent"')

    const unreliable = renderToStaticMarkup(<SurgeArrester {...widget({
      values: { status: tag('f.status', true), count: tag('f.count', 7, 'bad') },
    })} />)
    expect(unreliable).toContain('-- 次')
    expect(unreliable).toContain('data-tone="unknown"')

    const unbound = renderToStaticMarkup(<SurgeArrester {...widget({
      values: { status: tag('f.status', true) },
    })} />)
    expect(unbound).not.toContain('hmi-symbol-badge')
  })
})

describe('cable-head', () => {
  it('电缆头是固定连接，按 conductor 恒导通且保留真实端口拓扑', () => {
    const manifest = getWidgetManifest('cable-head')
    expect(manifest?.topology).toMatchObject({
      role: 'conductor',
      conduction: { mode: 'always', pairs: [['top', 'bottom']] },
    })
  })

  it('遥信与端口一致时带电着色并画出三芯与终端头轮廓', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', true) },
      props: { spec: '3×95mm²' },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
    })} />)
    expect(markup).toContain('data-state="energized"')
    expect(markup).toContain('data-feedback="true"')
    expect(markup).toContain('data-port-top="energized"')
    expect(markup).toContain('data-port-bottom="energized"')
    expect(markup).not.toContain('data-conflict="true"')
    expect(markup).toContain('data-shell="true"')
    expect((markup.match(/data-core=/g) ?? [])).toHaveLength(3)
    expect(markup).toContain('stroke="var(--hmi-energized)"')
    expect(markup).toContain('3×95mm²')
  })

  it('可靠失电反馈与失电端口一致时画失电，不用未知兜底', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', false) },
      topology: { state: 'deenergized', ports: { top: 'deenergized', bottom: 'deenergized' } },
    })} />)
    expect(markup).toContain('data-state="deenergized"')
    expect(markup).toContain('data-feedback="false"')
    expect(markup).toContain('失电')
    expect(markup).toContain('stroke="var(--hmi-deenergized)"')
  })

  it('可靠带电反馈与失电端口冲突时标识矛盾，端口保留真实状态', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', true) },
      topology: { state: 'deenergized', ports: { top: 'deenergized', bottom: 'deenergized' } },
    })} />)
    expect(markup).toContain('data-state="conflict"')
    expect(markup).toContain('data-conflict="true"')
    expect(markup).toContain('data-feedback="true"')
    expect(markup).toContain('data-port-top="deenergized"')
    expect(markup).toContain('data-port-bottom="deenergized"')
    expect(markup).toContain('状态矛盾')
    expect(markup).toContain('>!</text>')
    expect(markup).toContain('data-tone="warning"')
    expect(markup).toContain('stroke="var(--hmi-alarm-warn)"')
    expect(markup).not.toContain('data-state="energized"')
  })

  it('可靠失电反馈与带电端口冲突时同样标识矛盾，不把端口涂灰', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', false) },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
    })} />)
    expect(markup).toContain('data-state="conflict"')
    expect(markup).toContain('data-port-top="energized"')
    expect(markup).toContain('data-port-bottom="energized"')
    expect(markup).toContain('aria-label="电缆头 状态矛盾，上端带电，下端带电"')
    expect(markup).toMatch(/data-lead="top"[^>]*var\(--hmi-energized\)/)
    expect(markup).toMatch(/data-lead="bottom"[^>]*var\(--hmi-energized\)/)
    expect(markup).not.toContain('data-state="deenergized"')
  })

  it('测试不只是状态文本：上下端口各自保留可区分状态', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', true) },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'deenergized' } },
    })} />)
    expect(markup).toContain('data-state="conflict"')
    expect(markup).toContain('data-port-top="energized"')
    expect(markup).toContain('data-port-bottom="deenergized"')
    expect(markup).toMatch(/data-lead="top"[^>]*var\(--hmi-energized\)/)
    expect(markup).toMatch(/data-lead="bottom"[^>]*var\(--hmi-deenergized\)/)
    expect(markup).toContain('下端失电')
  })

  it('空值与非布尔不宣称失电，保留真实端口状态', () => {
    for (const value of [null, 'true', 1, 0] as const) {
      const markup = renderToStaticMarkup(<CableHead {...widget({
        width: 64,
        values: { status: tag('w.status', value) },
        topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
      })} />)
      expect(markup, String(value)).toContain('data-state="unknown"')
      expect(markup, String(value)).toContain('data-feedback="invalid"')
      expect(markup, String(value)).toContain('状态未知')
      expect(markup, String(value)).not.toContain('失电')
      expect(markup, String(value)).not.toContain('data-state="deenergized"')
      expect(markup, String(value)).toContain('data-port-top="energized"')
    }
  })

  it('质量异常时三芯与外壳统一未知虚线，不冒称失电', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', true, 'uncertain') },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="unreliable"')
    expect(markup).toContain('stroke-dasharray="4 3"')
    expect(markup).toContain('>?</text>')
    expect(markup).not.toContain('失电')
  })

  it('可靠遥信但拓扑未知时明确显示拓扑未知，不伪造确定颜色', () => {
    const markup = renderToStaticMarkup(<CableHead {...widget({
      width: 64,
      values: { status: tag('w.status', true) },
      topology: { state: 'unknown', ports: { top: 'unknown', bottom: 'unknown' } },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).toContain('data-feedback="true"')
    expect(markup).toContain('data-port-top="unknown"')
    expect(markup).toContain('拓扑未知')
    expect(markup).not.toContain('data-state="energized"')
  })
})

describe('motor', () => {
  it('运行/停止/故障三态与旋转门控', () => {
    const running = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, values: { running: tag('m.running', true) },
    })} />)
    expect(running).toContain('data-state="running"')
    expect(running).toContain('data-spin="true"')
    expect(running).toContain('stroke="var(--hmi-good)"')
    expect(running).toContain('运行')

    const stopped = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, values: { running: tag('m.running', false) },
    })} />)
    expect(stopped).toContain('data-state="stopped"')
    expect(stopped).toContain('data-spin="false"')
    expect(stopped).toContain('停止')

    const fault = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, values: { running: tag('m.running', true), fault: tag('m.fault', true) },
    })} />)
    expect(fault).toContain('data-state="fault"')
    expect(fault).toContain('data-spin="false"')
    expect(fault).toContain('stroke="var(--hmi-alarm-high)"')
    expect(fault).toContain('故障')
  })

  it('关闭旋转后运行态也不转', () => {
    const markup = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, props: { spin: false }, values: { running: tag('m.running', true) },
    })} />)
    expect(markup).toContain('data-state="running"')
    expect(markup).toContain('data-spin="false"')
  })

  it('运行遥信未绑定或质量异常按未知态处理', () => {
    const unbound = renderToStaticMarkup(<Motor {...widget({ width: 88, height: 88 })} />)
    expect(unbound).toContain('data-state="unknown"')
    expect(unbound).toContain('data-spin="false"')
    expect(unbound).toContain('>?</text>')

    const bad = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, values: { running: tag('m.running', true, 'bad') },
    })} />)
    expect(bad).toContain('data-state="unknown"')
    expect(bad).toContain('stroke-dasharray="4 3"')
  })

  it('已绑定故障遥信质量异常时不得声称运行正常', () => {
    const markup = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, values: { running: tag('m.running', true), fault: tag('m.fault', false, 'bad') },
    })} />)
    expect(markup).toContain('data-state="unknown"')
    expect(markup).not.toContain('运行')
    expect(markup).toContain('>?</text>')
  })

  it('电动机按 terminal 参与拓扑，不把自身当作电源', () => {
    expect(getWidgetManifest('motor')?.topology.role).toBe('terminal')
  })
})

describe('generator', () => {
  it('并网/脱网/未知三态与旋转门控', () => {
    const grid = renderToStaticMarkup(<Generator {...widget({
      width: 88, height: 88, values: { status: tag('g.status', true) },
    })} />)
    expect(grid).toContain('data-state="grid"')
    expect(grid).toContain('data-spin="true"')
    expect(grid).toContain('stroke="var(--hmi-good)"')
    expect(grid).toContain('并网')

    const offGrid = renderToStaticMarkup(<Generator {...widget({
      width: 88, height: 88, values: { status: tag('g.status', false) },
    })} />)
    expect(offGrid).toContain('data-state="off-grid"')
    expect(offGrid).toContain('data-spin="false"')
    expect(offGrid).toContain('脱网')

    const unknown = renderToStaticMarkup(<Generator {...widget({
      width: 88, height: 88, values: { status: tag('g.status', true, 'bad') },
    })} />)
    expect(unknown).toContain('data-state="unknown"')
    expect(unknown).toContain('stroke-dasharray="4 3"')
    expect(unknown).toContain('>?</text>')
    expect(unknown).not.toContain('并网')
  })

  it('发电机默认按 terminal 参与拓扑，不无条件作为电源根节点', () => {
    expect(getWidgetManifest('generator')?.topology.role).toBe('terminal')
  })
})

describe('flow-arrow', () => {
  it('零端口、零拓扑、零写通道', () => {
    const manifest = getWidgetManifest('flow-arrow')
    expect(manifest?.ports).toEqual([])
    expect(manifest?.topology.role).toBe('none')
    expect(manifest?.tagSlots.power.direction).toBe('read')
    expect(manifest?.tagSlots.status.direction).toBe('read')
  })

  it('功率正负切换方向与颜色，并显示读数', () => {
    const forward = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, props: { showValue: true },
      values: { power: tag('p.flow', 2.5) },
    })} />)
    expect(forward).toContain('data-flow="forward"')
    expect(forward).toContain('data-direction="down"')
    expect(forward).toContain('stroke="var(--hmi-energized)"')
    expect(forward).toContain('2.5 MW')

    const reverse = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, props: { showValue: true },
      values: { power: tag('p.flow', -2.5) },
    })} />)
    expect(reverse).toContain('data-flow="reverse"')
    expect(reverse).toContain('data-direction="up"')
    expect(reverse).toContain('-2.5 MW')
  })

  it('功率为零显示无流灰色，质量异常显示未知虚线', () => {
    const zero = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, values: { power: tag('p.flow', 0) },
    })} />)
    expect(zero).toContain('data-flow="none"')
    expect(zero).toContain('stroke="var(--hmi-deenergized)"')

    const bad = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, values: { power: tag('p.flow', 2.5, 'bad') },
    })} />)
    expect(bad).toContain('data-flow="unknown"')
    expect(bad).toContain('stroke-dasharray="4 3"')
    expect(bad).toContain('>?</text>')
    expect(bad).not.toContain('data-direction="up"')
  })

  it('无功率时回退到带电状态或拓扑', () => {
    const status = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, values: { status: tag('p.live', true) },
    })} />)
    expect(status).toContain('data-flow="forward"')
    expect(status).toContain('stroke="var(--hmi-energized)"')

    const statusBad = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, values: { status: tag('p.live', true, 'bad') },
    })} />)
    expect(statusBad).toContain('data-flow="unknown"')

    const topologyUnknown = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64,
      topology: { state: 'unknown', ports: {} },
    })} />)
    expect(topologyUnknown).toContain('data-flow="unknown"')
  })

  it('显式方向覆盖自动方向并保持四向旋转', () => {
    const markup = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, props: { direction: 'left' }, values: { power: tag('p.flow', -1) },
    })} />)
    expect(markup).toContain('data-direction="left"')
    expect(markup).toContain('rotate(90)')
  })
})

describe('style instance props', () => {
  it('控件根节点输出样式 data-*，显式色调覆盖装饰层', () => {
    const markup = renderToStaticMarkup(<Fuse {...widget({
      props: { tone: 'alarm', variant: 'outline', density: 'compact', radius: 'pill' },
      values: { blown: tag('fu.blown', false) },
    })} />)
    expect(markup).toContain('data-tone="alarm"')
    expect(markup).toContain('data-variant="outline"')
    expect(markup).toContain('data-density="compact"')
    expect(markup).toContain('data-radius="pill"')
    expect(markup).toContain('stroke="var(--hmi-alarm-high)"')
  })

  it('auto 色调不覆盖电气状态颜色', () => {
    const markup = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, props: { tone: 'auto' }, values: { running: tag('m.running', true) },
    })} />)
    expect(markup).toContain('data-tone="auto"')
    expect(markup).toContain('stroke="var(--hmi-good)"')
  })

  it('显式色调不得覆盖熔断、故障、带电与有流等安全状态', () => {
    const blown = renderToStaticMarkup(<Fuse {...widget({
      props: { tone: 'success' }, values: { blown: tag('fu.blown', true) },
    })} />)
    expect(blown).toContain('stroke="var(--hmi-alarm-high)"')
    expect(blown).not.toContain('stroke="var(--hmi-good)"')

    const running = renderToStaticMarkup(<Motor {...widget({
      width: 88, height: 88, props: { tone: 'alarm' }, values: { running: tag('m.running', true) },
    })} />)
    expect(running).toContain('stroke="var(--hmi-good)"')
    expect(running).not.toContain('stroke="var(--hmi-alarm-high)"')

    const energized = renderToStaticMarkup(<SurgeArrester {...widget({
      props: { tone: 'neutral' }, values: { status: tag('f.status', true) },
    })} />)
    expect(energized).toContain('stroke="var(--hmi-energized)"')
    expect(energized).not.toContain('stroke="var(--hmi-text-primary)"')

    const flow = renderToStaticMarkup(<FlowArrow {...widget({
      width: 40, height: 64, props: { tone: 'neutral' }, values: { power: tag('p.flow', 1.5) },
    })} />)
    expect(flow).toContain('stroke="var(--hmi-energized)"')
    expect(flow).not.toContain('stroke="var(--hmi-text-primary)"')
  })
})
