import { Children, isValidElement, useEffect, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceplateProps, TagQuality, TagRuntimeValue, TagValue, WidgetRenderProps } from '../contracts'
import { getWidgetManifest, widgetDefaults } from '../core/widgetRegistry'
import { realtimeStore } from '../services/realtimeStore'
import { apiClient, getAssetUrl } from '../services/apiClient'
import { authStore } from '../services/authStore'
import CommandPanel from '../faceplates/command-panel'
import AnalogGauge from './analog-gauge'
import {
  DEFAULT_GAUGE_ZONES, defaultZonesForRange, matchesDefaultGaugeZones, rescaleZonesForRange,
} from './analog-gauge/zones'
import NavButton from './nav-button'
import PushButton from './push-button'
import SelectorSwitch from './selector-switch'
import StateEquipment from './state-equipment'
import StatusBadge from './status-badge'
import ThermalRelay from './thermal-relay'
import Transformer2W from './transformer-2w'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useState: vi.fn(),
}))

/* ---------- Node 环境下的受控 hook 替身 ----------
 * SSR 没有 DOM，命令面板的 useState 必须由测试掌握状态才能连续点击；
 * 其他控件同样经过这个替身，但只取各自初始值。 */
const hookState: unknown[] = []
const hookEffects: Array<() => void | (() => void)> = []
let hookCursor = 0

function resetHooks(): void {
  hookState.length = 0
  hookEffects.length = 0
  hookCursor = 0
}

beforeEach(async () => {
  resetHooks()
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const index = hookCursor++
    if (index >= hookState.length) hookState.push(initial)
    return [hookState[index], (next: unknown) => {
      hookState[index] = typeof next === 'function'
        ? (next as (previous: unknown) => unknown)(hookState[index])
        : next
    }]
  })
  vi.mocked(useEffect).mockImplementation((effect) => { hookEffects.push(effect) })
  vi.stubGlobal('window', new EventTarget())
  realtimeStore.setConnectionStatus('connected')
  authStore.reset()
  vi.spyOn(apiClient, 'getMe').mockResolvedValue({
    authenticated: true,
    user: { id: 1, username: 'operator', role: 'operator' },
  })
  await authStore.refresh()
})

afterEach(() => {
  realtimeStore.setConnectionStatus('disconnected')
  authStore.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHooks()
})

const baseWidget: WidgetRenderProps = {
  nodeId: 'node1',
  width: 96,
  height: 96,
  mode: 'run',
  props: {},
  values: {},
  topology: { state: 'deenergized', ports: { top: 'deenergized', bottom: 'deenergized' } },
  selected: false,
  onOpenFaceplate: () => {},
}

function widget(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  hookState.length = 0
  hookEffects.length = 0
  hookCursor = 0
  return { ...baseWidget, ...overrides }
}

function renderWidget(Component: ComponentType<WidgetRenderProps>, props: WidgetRenderProps): string {
  return renderToStaticMarkup(<Component {...props} />)
}

function leadLine(markup: string, name: 'top' | 'bottom'): string {
  const match = markup.match(new RegExp(`<line data-lead="${name}"[^>]*>`))
  if (!match) throw new Error(`missing ${name} lead`)
  return match[0]
}

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

function findClickHandler(tree: ReactNode, label: string): (() => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; label?: string; onClick?: () => void }>(child)) continue
    if (child.props.onClick && (child.props.label === label || child.props.children === label)) {
      return child.props.onClick
    }
    const handler = findClickHandler(child.props.children, label)
    if (handler) return handler
  }
}

function handlerOf(tree: ReactNode, name: string): (event: unknown) => void {
  if (!isValidElement(tree)) throw new Error('expected a rendered element')
  const handler = (tree.props as Record<string, unknown>)[name]
  if (typeof handler !== 'function') throw new Error(`missing ${name}`)
  return handler as (event: unknown) => void
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('transformer-2w', () => {
  it('colors the winding by reliable status and marks unreliable state as unknown', () => {
    const on = renderWidget(Transformer2W, widget({
      props: { label: 'T01', ratio: '35kV/3.1kV' },
      values: { status: tag('t01.status', true) },
    }))
    expect(on).toContain('T01')
    expect(on).toContain('35kV/3.1kV')
    expect(on).toContain('stroke="var(--hmi-energized)"')
    expect(on).toContain('带电')

    const off = renderWidget(Transformer2W, widget({
      props: { label: 'T01', ratio: '35kV/3.1kV' },
      values: { status: tag('t01.status', false) },
    }))
    expect(off).toContain('stroke="var(--hmi-deenergized)"')
    expect(off).toContain('失电')

    const unknown = renderWidget(Transformer2W, widget({
      props: { label: 'T01', ratio: '35kV/3.1kV' },
      values: { status: tag('t01.status', true, 'bad') },
    }))
    expect(unknown).toContain('stroke="var(--hmi-unknown)"')
    expect(unknown).toContain('stroke-dasharray="4 3"')
    expect(unknown).toContain('状态未知')
  })

  it('draws the three-winding PT variant', () => {
    const markup = renderWidget(Transformer2W, widget({
      props: { variant: 'pt' },
      values: { status: tag('pt.status', true) },
    }))
    expect((markup.match(/<circle/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })

  it('P1-4 仅在 status 可靠为真时按条件导通向 downstream 传播', () => {
    const manifest = getWidgetManifest('transformer-2w')
    expect(manifest?.topology).toMatchObject({
      role: 'switch',
      conduction: { mode: 'conditional', whenSlot: 'status', equals: true, pairs: [['top', 'bottom']] },
    })
  })

  it('P1-3 独立反送电时引线跟随各自端口拓扑，绕组仍保持失电态', () => {
    // 镜像数据 1：仅下端带电，节点汇总为 energized，上端与节点状态不同。
    const off = renderWidget(Transformer2W, widget({
      values: { status: tag('t01.status', false) },
      topology: { state: 'energized', ports: { top: 'deenergized', bottom: 'energized' } },
    }))
    expect(off).toContain('失电')
    expect(leadLine(off, 'top')).toContain('var(--hmi-deenergized)')
    expect(leadLine(off, 'bottom')).toContain('var(--hmi-energized)')
    expect(off).toContain('stroke="var(--hmi-deenergized)"')

    // 镜像数据 2：仅上端带电，节点汇总为 energized，下端与节点状态不同。
    const bad = renderWidget(Transformer2W, widget({
      values: { status: tag('t01.status', true, 'bad') },
      topology: { state: 'energized', ports: { top: 'energized', bottom: 'unknown' } },
    }))
    expect(bad).toContain('状态未知')
    expect(leadLine(bad, 'top')).toContain('var(--hmi-energized)')
    expect(leadLine(bad, 'bottom')).toContain('var(--hmi-unknown)')
    expect(bad).toContain('stroke="var(--hmi-unknown)"')
  })

  it('P2-3 96×144 时上下引线端点落在外框边缘', () => {
    const markup = renderWidget(Transformer2W, widget({
      width: 96, height: 144, values: { status: tag('t01.status', true) },
    }))
    expect(markup).toContain('viewBox="0 0 96 144"')
    const top = leadLine(markup, 'top')
    const bottom = leadLine(markup, 'bottom')
    expect(top).toContain('y1="0"')
    expect(bottom).toContain('y2="144"')
  })
})

describe('thermal-relay', () => {
  it('shows the action badge only for a reliable trip', () => {
    const tripped = renderWidget(ThermalRelay, widget({
      props: { label: 'FR1' },
      values: { tripped: tag('fr1.tripped', true) },
    }))
    expect(tripped).toContain('动作')
    expect(tripped).toContain('var(--hmi-alarm-high)')
    expect(tripped).toContain('FR1')

    const normal = renderWidget(ThermalRelay, widget({
      props: { label: 'FR1' },
      values: { tripped: tag('fr1.tripped', false) },
    }))
    expect(normal).not.toContain('hmi-thermal-badge')

    const unknown = renderWidget(ThermalRelay, widget({
      props: { label: 'FR1' },
      values: { tripped: tag('fr1.tripped', true, 'uncertain') },
    }))
    expect(unknown).not.toContain('hmi-thermal-badge')
    expect(unknown).toContain('stroke-dasharray="4 3"')
  })

  it('P2-3 96×144 时上下引线端点落在外框边缘', () => {
    const markup = renderWidget(ThermalRelay, widget({
      width: 96, height: 144, values: { tripped: tag('fr1.tripped', false) },
    }))
    expect(markup).toContain('viewBox="0 0 96 144"')
    expect(leadLine(markup, 'top')).toContain('y1="0"')
    expect(leadLine(markup, 'bottom')).toContain('y2="144"')
  })
})

describe('push-button', () => {
  it('shows the feedback lamp in run mode and keeps a static face in edit mode', () => {
    const run = renderWidget(PushButton, widget({ values: { feedback: tag('cmd.feedback', true) } }))
    expect(run).toContain('反馈：已动作')
    expect(run).toContain('data-state="on"')

    const edit = renderWidget(PushButton, widget({ mode: 'edit', values: { feedback: tag('cmd.feedback', true) } }))
    expect(edit).not.toContain('hmi-push-button-feedback')
  })

  it('does not claim a feedback state when the quality is bad', () => {
    const markup = renderWidget(PushButton, widget({ values: { feedback: tag('cmd.feedback', false, 'bad') } }))
    expect(markup).toContain('反馈：反馈未知')
    expect(markup).toContain('data-state="unknown"')
  })
})

describe('selector-switch', () => {
  it('filters non-string options and highlights the current position', () => {
    const markup = renderWidget(SelectorSwitch, widget({
      props: { options: ['远程', '就地', 42, ''] },
      values: { position: tag('mode.position', 1) },
    }))
    expect(markup).toContain('当前档位：就地')
    expect(markup).toMatch(/data-active="true" aria-current="true">就地</)
    expect(markup).not.toContain('42')
  })

  it('falls back to 未知 when the position is unknown', () => {
    const markup = renderWidget(SelectorSwitch, widget({ values: { position: tag('mode.position', 0, 'bad') } }))
    expect(markup).toContain('当前档位：未知')
    expect(markup).toContain('hmi-selector-unknown')
  })
})

describe('nav-button', () => {
  it('sends the original index ID, including surrounding spaces', () => {
    const captured: string[] = []
    window.addEventListener('hmi:navigate', e => {
      captured.push((e as CustomEvent<{screenId:string}>).detail.screenId)
    }, { once:true })
    let tree: ReactNode = null
    function View() {
      tree = NavButton(widget({props: {label:'详情', targetScreen:' alarm '}}))
      return tree
    }
    renderToStaticMarkup(<View/>)
    handlerOf(tree,'onClick')({})
    expect(captured).toEqual([' alarm '])
  })

  it('dispatches hmi:navigate on click in run mode', () => {
    const captured: string[] = []
    window.addEventListener('hmi:navigate', (event) => {
      captured.push((event as CustomEvent<{ screenId: string }>).detail.screenId)
    })
    let tree: ReactNode = null
    const props = widget({ props: { label: '报警历史', targetScreen: 'alarm-history' } })
    function View() {
      tree = NavButton(props)
      return tree
    }
    const markup = renderToStaticMarkup(<View />)
    expect(markup).toContain('aria-label="报警历史，跳转到 alarm-history"')

    handlerOf(tree, 'onClick')({})
    expect(captured).toEqual(['alarm-history'])
  })

  it('supports Enter and Space and ignores an empty target', () => {
    const captured: string[] = []
    window.addEventListener('hmi:navigate', (event) => {
      captured.push((event as CustomEvent<{ screenId: string }>).detail.screenId)
    })
    let tree: ReactNode = null
    function View() {
      tree = NavButton(widget({ props: { targetScreen: 'main-power' } }))
      return tree
    }
    renderToStaticMarkup(<View />)
    const keydown = handlerOf(tree, 'onKeyDown')
    const preventDefault = vi.fn()
    keydown({ key: 'Enter', preventDefault })
    keydown({ key: ' ', preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(captured).toEqual(['main-power', 'main-power'])

    let emptyTree: ReactNode = null
    function EmptyView() {
      emptyTree = NavButton(widget({ props: { targetScreen: '' } }))
      return emptyTree
    }
    const empty = renderToStaticMarkup(<EmptyView />)
    expect(empty).toContain('aria-disabled="true"')
    handlerOf(emptyTree, 'onClick')({})
    expect(captured).toHaveLength(2)
  })

  it('stays static in edit mode', () => {
    const markup = renderWidget(NavButton, widget({ mode: 'edit', props: { targetScreen: 'main-power' } }))
    expect(markup).not.toContain('role="button"')
    expect(markup).not.toContain('tabindex')
  })

  it('supports the outline variant', () => {
    const markup = renderWidget(NavButton, widget({ props: { label: '配电详情', variant: 'outline', targetScreen: 'main-power' } }))
    expect(markup).toContain('data-variant="outline"')
    expect(markup).toContain('配电详情')
  })
})

describe('status-badge', () => {
  it('uses the configured texts and tones', () => {
    const on = renderWidget(StatusBadge, widget({ values: { state: tag('grid.allow', true) } }))
    expect(on).toContain('允许并网')
    expect(on).toContain('data-tone="good"')

    const off = renderWidget(StatusBadge, widget({ values: { state: tag('grid.allow', false) } }))
    expect(off).toContain('禁止并网')
    expect(off).toContain('data-tone="alarm"')
  })

  it('shows 未知 and disables blink for unreliable quality', () => {
    const markup = renderWidget(StatusBadge, widget({
      props: { blink: true },
      values: { state: tag('grid.allow', true, 'bad') },
    }))
    expect(markup).toContain('未知')
    expect(markup).toContain('data-tone="unknown"')
    expect(markup).toContain('data-blink="false"')
  })

  it('blinks only when asked and reliable', () => {
    const markup = renderWidget(StatusBadge, widget({
      props: { blink: true },
      values: { state: tag('grid.allow', true) },
    }))
    expect(markup).toContain('data-blink="true"')
  })
})

describe('analog-gauge', () => {
  it('clamps an out-of-range value to the scale', () => {
    const markup = renderWidget(AnalogGauge, widget({ values: { value: tag('speed.value', 20) } }))
    expect(markup).toContain('>15.0</text>')
    expect(markup).not.toContain('>20.0</text>')
    expect(markup).toContain('data-pointer="true"')
    expect(markup).toContain('转速')
  })

  it('draws compact scale labels that never collide with the decimal reading', () => {
    const markup = renderWidget(AnalogGauge, widget({ values: { value: tag('speed.value', 20) } }))
    expect(markup).toContain('data-scale-label="true"')
    expect(markup).toContain('>15</text>')
    expect(markup).toContain('>0</text>')
    expect(markup.match(/>15\.0<\/text>/g) ?? []).toHaveLength(1)
  })

  it('draws the muted track and rescales untouched default zones to a custom range', () => {
    const markup = renderWidget(AnalogGauge, widget({
      props: { min: 0, max: 100 },
      values: { value: tag('speed.value', 50) },
    }))
    expect(markup).toContain('data-gauge-track="true"')
    expect(markup).toContain('stroke="var(--hmi-good)"')
    expect(markup).toContain('stroke="var(--hmi-alarm-warn)"')
    expect(markup).toContain('stroke="var(--hmi-alarm-high)"')
    expect(markup).toContain('>100</text>')

    const legacy = renderWidget(AnalogGauge, widget({
      props: { min: 0, max: 100, zones: DEFAULT_GAUGE_ZONES },
      values: { value: tag('speed.value', 50) },
    }))
    expect(legacy).toContain('stroke="var(--hmi-good)"')
    expect(legacy).toContain('stroke="var(--hmi-alarm-warn)"')
    expect(legacy).toContain('stroke="var(--hmi-alarm-high)"')
  })

  it('keeps custom user zones strictly clamped to the configured range', () => {
    const markup = renderWidget(AnalogGauge, widget({
      props: { min: 0, max: 100, zones: [{ from: -10, to: 20, color: 'good' }] },
      values: { value: tag('speed.value', 50) },
    }))
    expect(markup).toContain('stroke="var(--hmi-good)"')
    expect(markup).not.toContain('stroke="var(--hmi-alarm-warn)"')
    expect(markup).not.toContain('stroke="var(--hmi-alarm-high)"')
  })

  it('shares strict default-zone detection and linear rescaling helpers', () => {
    expect(matchesDefaultGaugeZones(DEFAULT_GAUGE_ZONES)).toBe(true)
    expect(matchesDefaultGaugeZones(undefined)).toBe(false)
    expect(matchesDefaultGaugeZones([{ from: 0, to: 10, color: 'good' }])).toBe(false)
    expect(matchesDefaultGaugeZones([{ from: 0, to: 10, color: 'warn' }])).toBe(false)
    expect(matchesDefaultGaugeZones([
      { from: 0, to: 10, color: 'good', note: 'A' },
      { from: 10, to: 13, color: 'warn' },
      { from: 13, to: 15, color: 'alarm' },
    ])).toBe(false)
    expect(defaultZonesForRange(0, 30)).toEqual([
      { from: 0, to: 20, color: 'good' },
      { from: 20, to: 26, color: 'warn' },
      { from: 26, to: 30, color: 'alarm' },
    ])
    expect(defaultZonesForRange(10, 10)).toEqual([])
    expect(rescaleZonesForRange(DEFAULT_GAUGE_ZONES, 0, 100, 0, 200))
      .toEqual(defaultZonesForRange(0, 200))
    expect(rescaleZonesForRange(
      [{ from: 0, to: 5, color: 'good', note: 'A', threshold: 4 }], 0, 10, 0, 100,
    )).toEqual([{ from: 0, to: 5, color: 'good', note: 'A', threshold: 4 }])
    expect(rescaleZonesForRange([], 0, 10, 0, 100)).toBeNull()
    expect(rescaleZonesForRange([{ from: 0, to: 5, color: 'good' }], 10, 10, 0, 100)).toBeNull()
  })

  it('keeps green/warn/alarm zones and finite geometry for sub-0.001 ranges', () => {
    const zones = defaultZonesForRange(0, 0.001)
    expect(zones).toHaveLength(3)
    expect(zones.every((zone) => Number.isFinite(zone.from) && Number.isFinite(zone.to) && zone.to > zone.from))
      .toBe(true)
    expect(zones.map((zone) => zone.color)).toEqual(['good', 'warn', 'alarm'])

    const markup = renderWidget(AnalogGauge, widget({
      props: { min: 0, max: 0.001, zones: DEFAULT_GAUGE_ZONES, majorTicks: 6 },
      values: { value: tag('speed.value', 0.0005) },
    }))
    expect(markup).not.toContain('NaN')
    expect(markup).not.toContain('data-invalid-range="true"')
    expect(markup).toContain('stroke="var(--hmi-good)"')
    expect(markup).toContain('stroke="var(--hmi-alarm-warn)"')
    expect(markup).toContain('stroke="var(--hmi-alarm-high)"')
    expect(markup).toContain('>0.0002</text>')
    expect(markup).toContain('>0.001</text>')
  })

  it('formats large-base small-span ticks distinctly instead of repeating scientific notation', () => {
    const markup = renderWidget(AnalogGauge, widget({
      props: { min: 100000, max: 100010, majorTicks: 6 },
      values: { value: tag('speed.value', 100005) },
    }))
    expect(markup).not.toContain('NaN')
    expect(markup).toContain('>100000</text>')
    expect(markup).toContain('>100002</text>')
    expect(markup).toContain('>100004</text>')
    expect(markup).toContain('>100006</text>')
    expect(markup).toContain('>100008</text>')
    expect(markup).toContain('>100010</text>')
    expect(markup).not.toContain('>1.00e+5</text>')
  })

  it('renders extreme huge ranges without NaN and rejects overflowing spans', () => {
    const zones = defaultZonesForRange(0, 1e307)
    expect(zones).toHaveLength(3)
    expect(zones.every((zone) => Number.isFinite(zone.from) && Number.isFinite(zone.to) && zone.to > zone.from))
      .toBe(true)
    const huge = renderWidget(AnalogGauge, widget({
      props: { min: 0, max: 1e307, zones: DEFAULT_GAUGE_ZONES, majorTicks: 6 },
      values: { value: tag('speed.value', 5e306) },
    }))
    expect(huge).not.toContain('NaN')
    expect(huge).not.toContain('Infinity')
    expect(huge).toContain('data-scale-label="true"')
    expect(huge).toContain('stroke="var(--hmi-good)"')

    expect(defaultZonesForRange(-1e308, 1e308)).toEqual([])
    const overflow = renderWidget(AnalogGauge, widget({
      props: { min: -1e308, max: 1e308, zones: DEFAULT_GAUGE_ZONES },
      values: { value: tag('speed.value', 0) },
    }))
    expect(overflow).toContain('data-invalid-range="true"')
    expect(overflow).not.toContain('NaN')
    expect(overflow).not.toContain('Infinity')
  })

  it('clamps below the minimum', () => {
    const markup = renderWidget(AnalogGauge, widget({ values: { value: tag('speed.value', -4) } }))
    expect(markup).toContain('>0.0</text>')
  })

  it('hides the pointer and shows ---- for bad quality', () => {
    const markup = renderWidget(AnalogGauge, widget({ values: { value: tag('speed.value', 20, 'bad') } }))
    expect(markup).toContain('----')
    expect(markup).toContain('data-pointer="false"')
    expect(markup).not.toContain('data-pointer="true"')
  })

  it('P2-2 非法量程隐藏指针并显示占位读数', () => {
    const markup = renderWidget(AnalogGauge, widget({
      props: { min: 15, max: 5 },
      values: { value: tag('speed.value', 12) },
    }))
    expect(markup).toContain('data-invalid-range="true"')
    expect(markup).toContain('----')
    expect(markup).toContain('data-pointer="false"')
    expect(markup).not.toContain('data-pointer="true"')
    expect(markup).not.toContain('>12.0</text>')
  })

  it.each([
    { min: NaN, max: 15 },
    { min: 0, max: Infinity },
    { min: -Infinity, max: 15 },
  ])('P2-1 显式非有限量程 $min..$max 不得回退默认值', (props) => {
    const markup = renderWidget(AnalogGauge, widget({
      props,
      values: { value: tag('speed.value', 12) },
    }))
    expect(markup).toContain('data-invalid-range="true"')
    expect(markup).toContain('----')
    expect(markup).toContain('data-pointer="false"')
    expect(markup).not.toContain('data-pointer="true"')
    expect(markup).not.toContain('>12.0</text>')
    expect(markup).not.toContain('>15.0</text>')
  })

  it('ignores invalid zones and keeps unique gradient ids per instance', () => {
    const props = widget({
      props: {
        zones: [
          { from: 0, to: 5, color: 'good' },
          { from: 'x', to: 3, color: 'good' },
          { from: 5, to: 2, color: 'warn' },
          { from: 6, to: 9, color: 'mystery' },
        ],
      },
      values: { value: tag('speed.value', 3) },
    })
    hookState.length = 0
    hookCursor = 0
    const markup = renderToStaticMarkup(
      <><AnalogGauge {...props} /><AnalogGauge {...props} /></>,
    )
    expect((markup.match(/stroke="var\(--hmi-good\)"/g) ?? []).length).toBe(2)
    expect(markup).not.toContain('var(--hmi-alarm-warn)')
    const ids = [...markup.matchAll(/id="hmi-gauge-grad-([^"]+)"/g)].map((match) => match[1])
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })
})

describe('state-equipment', () => {
  it('uses a stationary unknown motor only for a bare, unpictured motor placeholder', () => {
    const props = { label: 'M2', motorPlaceholder: true }
    const values = { state: tag('M2.state', 1), speed: tag('M2.speed', 1200) }
    const diagram = renderWidget(StateEquipment, widget({ props, values }))
    expect(diagram).toContain('hmi-motor-svg')
    expect(diagram).toContain('data-state="unknown"')
    expect(diagram).toContain('data-spin="false"')
    expect(diagram).toContain('M2')
    for (const extra of [{ src1: 'devices/motor.png' }, { subtitle: '铭牌' }, { clickAction: 'navigate', targetScreen: 'main' }]) {
      const configured = renderWidget(StateEquipment, widget({ props: { ...props, ...extra }, values }))
      expect(configured).toContain('hmi-state-equipment')
      expect(configured).not.toContain('hmi-motor-svg')
    }
  })

  it('starts without project-specific image paths on an empty canvas', () => {
    const props = widgetDefaults(getWidgetManifest('state-equipment')!)
    for (const slot of ['src0', 'src1', 'src2', 'src3']) expect(props).not.toHaveProperty(slot)
    const markup = renderWidget(StateEquipment, widget({ props, mode: 'edit' }))
    expect(markup).toContain('未选择状态图')
    expect(markup).not.toContain('<img')
  })

  const sources = {
    src0: 'fameview/devices/变频(0).png',
    src1: 'fameview/devices/变频(1).png',
    src2: 'fameview/devices/变频(2).png',
    src3: '',
  }

  it('selects the image by state', () => {
    const markup = renderWidget(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 1) },
    }))
    expect(markup).toContain(getAssetUrl(sources.src1))
    expect(markup).toContain('alt="变频器"')
  })

  it('falls back to src0 when the state is out of range or unreliable', () => {
    const overflow = renderWidget(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 9) },
    }))
    expect(overflow).toContain(getAssetUrl(sources.src0))
    expect(overflow).not.toContain(getAssetUrl(sources.src1))

    const unreliable = renderWidget(StateEquipment, widget({
      props: sources,
      values: { state: tag('vfd.state', 2, 'bad') },
    }))
    expect(unreliable).toContain(getAssetUrl(sources.src0))
  })

  it('shows the fallback text when src0 is empty', () => {
    const markup = renderWidget(StateEquipment, widget({
      props: { ...sources, src0: '', fallbackText: '设备图缺失' },
      values: { state: tag('vfd.state', 0) },
    }))
    expect(markup).toContain('设备图缺失')
  })

  it('spins only with a reliable positive speed', () => {
    const spinning = renderWidget(StateEquipment, widget({
      props: { ...sources, spin: true, spinSpeed: 1.2 },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 5, 'good') },
    }))
    expect(spinning).toContain('data-spin="true"')
    expect(spinning).toContain('animation-duration:0.24s')

    const stopped = renderWidget(StateEquipment, widget({
      props: { ...sources, spin: true },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 0) },
    }))
    expect(stopped).toContain('data-spin="false"')

    const bad = renderWidget(StateEquipment, widget({
      props: { ...sources, spin: true },
      values: { state: tag('vfd.state', 0), speed: tag('vfd.speed', 5, 'bad') },
    }))
    expect(bad).toContain('data-spin="false"')
  })
})

/* ---------- command-panel Faceplate ---------- */

type PanelWidgetId = 'push-button' | 'selector-switch' | 'numeric-input' | 'switch-pair' | 'toggle-switch'

interface PanelFixture {
  props: Record<string, unknown>
  tagBindings: Record<string, string>
  values: Record<string, TagRuntimeValue | undefined>
}

function panelFixture(widgetId: PanelWidgetId): PanelFixture {
  switch (widgetId) {
    case 'push-button':
      return {
        props: {},
        tagBindings: { cmd: 'cmd.start', feedback: 'cmd.feedback' },
        values: { feedback: tag('cmd.feedback', false) },
      }
    case 'selector-switch':
      return {
        props: {},
        tagBindings: { position: 'mode.position', cmd: 'cmd.mode' },
        values: { position: tag('mode.position', 0) },
      }
    case 'numeric-input':
      return {
        props: { label: '功率设定', unit: 'MW', min: 0, max: 100, step: 1, decimals: 1 },
        tagBindings: { cmd: 'setpoint.cmd', value: 'setpoint.value' },
        values: { value: tag('setpoint.value', 50) },
      }
    case 'switch-pair':
      return {
        props: { label: '1QF' },
        tagBindings: { cmdClose: 'qf.cmdClose', cmdOpen: 'qf.cmdOpen', status: 'qf.status' },
        values: { status: tag('qf.status', false) },
      }
    case 'toggle-switch':
      return {
        props: { label: '模式使能' },
        tagBindings: { cmd: 'mode.cmd', state: 'mode.state' },
        values: { state: tag('mode.state', false) },
      }
  }
}

function findNumberInput(tree: ReactNode): ((event: { target: { value: string } }) => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; onChange?: (event: { target: { value: string } }) => void; type?: string }>(child)) continue
    if (child.props.type === 'number' && child.props.onChange) return child.props.onChange
    const handler = findNumberInput(child.props.children)
    if (handler) return handler
  }
}

function mountCommandPanel(widgetId: PanelWidgetId, overrides: Partial<FaceplateProps> = {}) {
  resetHooks()
  const manifest = getWidgetManifest(widgetId)
  if (!manifest) throw new Error(`${widgetId} manifest is missing`)
  const fixture = panelFixture(widgetId)
  const props: FaceplateProps = {
    screenId: 'main-power',
    node: {
      id: 'node1', widgetId, x: 0, y: 0, width: 132, height: 40,
      props: fixture.props,
      tagBindings: fixture.tagBindings,
    },
    manifest,
    values: fixture.values,
    readonly: false,
    onClose: vi.fn(),
    writeCommand: vi.fn(),
    ...overrides,
  }
  let tree: ReactNode = null
  return {
    props,
    render() {
      hookCursor = 0
      hookEffects.length = 0
      function View() {
        tree = CommandPanel(props)
        return tree
      }
      const markup = renderToStaticMarkup(<View />)
      const clickHandler = (label: string) => {
        const handler = findClickHandler(tree, label)
        expect(handler, label).toBeDefined()
        return handler as () => void
      }
      return {
        markup,
        click(label: string) {
          clickHandler(label)()
        },
        clickHandler,
        input(value: string) {
          const handler = findNumberInput(tree)
          expect(handler, 'number input').toBeDefined()
          handler?.({ target: { value } })
        },
        flushEffects() {
          for (const effect of hookEffects) effect()?.()
        },
      }
    },
  }
}

describe('command-panel', () => {
  it('writes a confirmed bool command with the fixed operator reason', async () => {
    const view = mountCommandPanel('push-button')
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-1' })
    const { markup, click } = view.render()
    expect(markup).toContain('确认执行该操作？')
    expect(markup).toContain('cmd.start')

    click('执行')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'cmd.start',
      value: true,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
    expect(view.render().markup).toContain('「启动」指令已下发')
  })

  it('writes the confirmed int selection index', async () => {
    const view = mountCommandPanel('selector-switch')
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-2' })
    const initial = view.render()
    expect(initial.markup).toContain('远程')
    expect(initial.markup).toContain('就地')

    initial.click('就地')
    const confirmation = view.render()
    expect(confirmation.markup).toContain('确认切换至')
    confirmation.click('确认切换')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'cmd.mode',
      value: 1,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
  })

  it('disables every write operation in readonly mode', () => {
    const view = mountCommandPanel('push-button', { readonly: true })
    const { markup } = view.render()
    expect(markup).toContain('当前为只读会话')
    expect(markup).not.toContain('hmi-command-panel__actions')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('shows the localized audit code when the backend rejects the command', async () => {
    const view = mountCommandPanel('push-button')
    vi.mocked(view.props.writeCommand).mockResolvedValue({
      ok: false, result: 'blocked_interlock', code: 'BLOCKED_INTERLOCK', message: 'interlock active',
    })
    view.render().click('执行')
    await flush()
    const markup = view.render().markup
    expect(markup).toContain('联锁条件未满足')
    expect(markup).toContain('操作被后端联锁拦截')
  })

  it('P1-1 confirm=false 的档位选择仍先进入待确认，确认后才下发一次', async () => {
    const view = mountCommandPanel('selector-switch')
    view.props.node.props = { confirm: false }
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-confirm' })

    const initial = view.render()
    initial.click('就地')
    expect(view.props.writeCommand).not.toHaveBeenCalled()

    const confirmation = view.render()
    expect(confirmation.markup).toContain('确认切换至')
    confirmation.click('确认切换')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'cmd.mode',
      value: 1,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
  })

  it('P1-2 档位顺序变化后撤回旧确认且不下发', async () => {
    const view = mountCommandPanel('selector-switch')
    view.render().click('就地')
    expect(view.render().markup).toContain('确认切换至')

    view.props.node.props = { options: ['就地', '远程'] }
    const stale = view.render()
    stale.click('确认切换')
    await flush()

    expect(view.props.writeCommand).not.toHaveBeenCalled()
    const cancelled = view.render().markup
    expect(cancelled).not.toContain('确认切换至')
    expect(cancelled).toContain('配置或绑定已变更，请重新核对')
  })

  it('P1-2 position/feedback/cmd 绑定变化后撤回旧确认且不下发', async () => {
    for (const slot of ['position', 'feedback', 'cmd'] as const) {
      const view = mountCommandPanel('selector-switch')
      if (slot === 'feedback') view.props.values.feedback = tag('mode.feedback', false)
      view.render().click('就地')

      view.props.node = {
        ...view.props.node,
        tagBindings: { ...view.props.node.tagBindings, [slot]: `mode.${slot}.reloaded` },
      }
      const stale = view.render()
      stale.click('确认切换')
      await flush()

      expect(view.props.writeCommand, slot).not.toHaveBeenCalled()
      const cancelled = view.render().markup
      expect(cancelled, slot).not.toContain('确认切换至')
      expect(cancelled, slot).toContain('配置或绑定已变更，请重新核对')
    }
  })

  it('P1-3 auth.ready=false 时禁用写操作并提示正在校验身份', () => {
    authStore.reset()
    const view = mountCommandPanel('push-button')
    const { markup } = view.render()
    expect(markup).toContain('正在校验身份，暂不可下发')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)

    view.render().click('执行')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-3 已绑定的 feedback 质量不可信时禁止下发', () => {
    const view = mountCommandPanel('push-button')
    view.props.values.feedback = tag('cmd.feedback', true, 'bad')
    const { markup } = view.render()
    expect(markup).toContain('反馈点位质量不可信，禁止下发')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)

    view.render().click('执行')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-3 档位点质量不可信时禁止切换', () => {
    const view = mountCommandPanel('selector-switch')
    view.props.values.position = tag('mode.position', 0, 'bad')
    const { markup } = view.render()
    expect(markup).toContain('当前档位点位质量不可信，禁止切换')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)

    view.render().click('就地')
    expect(view.render().markup).not.toContain('确认切换至')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-3 联锁动作时禁止下发', () => {
    const view = mountCommandPanel('push-button')
    view.props.node.tagBindings.interlock = 'cmd.lock'
    view.props.values.interlock = tag('cmd.lock', true)
    const { markup } = view.render()
    expect(markup).toContain('联锁生效或联锁点不可信，禁止远程操作')

    view.render().click('执行')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it.each(['auth', 'feedback', 'position', 'interlock'] as const)(
    'P1-3 %s 条件出现时已打开的确认立即撤回',
    (condition) => {
      const view = mountCommandPanel('selector-switch')
      if (condition === 'feedback') {
        view.props.node.tagBindings.feedback = 'mode.feedback'
        view.props.values.feedback = tag('mode.feedback', false)
      }
      view.render().click('就地')
      expect(view.render().markup).toContain('确认切换至')

      if (condition === 'auth') authStore.reset()
      if (condition === 'feedback') view.props.values.feedback = tag('mode.feedback', false, 'bad')
      if (condition === 'position') view.props.values.position = tag('mode.position', 0, 'bad')
      if (condition === 'interlock') {
        view.props.node.tagBindings.interlock = 'mode.lock'
        view.props.values.interlock = tag('mode.lock', true)
      }

      view.render().flushEffects()
      expect(view.render().markup).not.toContain('确认切换至')
      expect(view.props.writeCommand).not.toHaveBeenCalled()
    },
  )

  it('P1-1 热重载读取期间撤回旧确认并禁止提交', () => {
    const view = mountCommandPanel('selector-switch')
    view.props.node.tagBindings.interlock = 'mode.lock'
    view.props.values.interlock = tag('mode.lock', false)
    view.render().click('就地')
    expect(view.render().markup).toContain('确认切换至')

    view.props.reloading = true
    const reloading = view.render()
    reloading.flushEffects()
    const cancelled = view.render().markup
    expect(cancelled).toContain('画面正在热重载，暂不可下发')
    expect(cancelled).not.toContain('确认切换至')
    expect(cancelled).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)

    reloading.click('就地')
    expect(view.render().markup).not.toContain('确认切换至')
    expect(view.props.writeCommand).not.toHaveBeenCalled()

    // 新版画面采纳后恢复操作。
    view.props.reloading = false
    view.render().click('就地')
    expect(view.render().markup).toContain('确认切换至')
  })

  it('P1-1 提交时携带冻结的 interlockTag', async () => {
    const view = mountCommandPanel('selector-switch')
    view.props.node.tagBindings.interlock = 'mode.lock'
    view.props.values.interlock = tag('mode.lock', false)
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-lock' })

    view.render().click('就地')
    view.render().click('确认切换')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'cmd.mode',
      value: 1,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
      interlockTag: 'mode.lock',
    })
  })

  it('P1-2 int 档位未绑定 position 时禁止切换', () => {
    const view = mountCommandPanel('selector-switch')
    delete view.props.node.tagBindings.position
    view.props.values = {}
    const { markup } = view.render()
    expect(markup).toContain('当前档位点位未绑定，禁止切换')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)

    view.render().click('就地')
    expect(view.render().markup).not.toContain('确认切换至')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-2 int 档位缺少运行时值或取值非法时禁止切换', () => {
    const missing = mountCommandPanel('selector-switch')
    missing.props.values.position = undefined
    const missingMarkup = missing.render().markup
    expect(missingMarkup).toContain('当前档位点位无有效运行值，禁止切换')
    expect(missingMarkup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)
    missing.render().click('就地')
    expect(missing.render().markup).not.toContain('确认切换至')
    expect(missing.props.writeCommand).not.toHaveBeenCalled()

    const invalid = mountCommandPanel('selector-switch')
    invalid.props.values.position = tag('mode.position', 1.5)
    const { markup } = invalid.render()
    expect(markup).toContain('当前档位点位取值不是有限整数，禁止切换')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)
    invalid.render().click('就地')
    expect(invalid.render().markup).not.toContain('确认切换至')
    expect(invalid.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-2 已绑定 feedback 缺少运行时值或取值非布尔时禁止下发', () => {
    const missing = mountCommandPanel('push-button')
    missing.props.values.feedback = undefined
    const missingMarkup = missing.render().markup
    expect(missingMarkup).toContain('反馈点位无有效运行值，禁止下发')
    expect(missingMarkup).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)
    missing.render().click('执行')
    expect(missing.props.writeCommand).not.toHaveBeenCalled()

    const invalid = mountCommandPanel('push-button')
    invalid.props.values.feedback = tag('cmd.feedback', null, 'simulated')
    const { markup } = invalid.render()
    expect(markup).toContain('反馈点位取值不是布尔量，禁止下发')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)
    invalid.render().click('执行')
    expect(invalid.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1-2 position/interlock 的 null/simulated 运行值全部失败关闭', () => {
    const position = mountCommandPanel('selector-switch')
    position.props.values.position = tag('mode.position', null, 'simulated')
    const positionMarkup = position.render().markup
    expect(positionMarkup).toContain('当前档位点位取值不是有限整数，禁止切换')
    expect(positionMarkup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)
    position.render().click('就地')
    expect(position.render().markup).not.toContain('确认切换至')
    expect(position.props.writeCommand).not.toHaveBeenCalled()

    const interlock = mountCommandPanel('push-button')
    interlock.props.node.tagBindings.interlock = 'cmd.lock'
    interlock.props.values.interlock = tag('cmd.lock', null, 'simulated')
    const interlockMarkup = interlock.render().markup
    expect(interlockMarkup).toContain('联锁生效或联锁点不可信，禁止远程操作')
    expect(interlockMarkup).toMatch(/<button[^>]+disabled=""[^>]*>执行<\/button>/)
    interlock.render().click('执行')
    expect(interlock.props.writeCommand).not.toHaveBeenCalled()
  })

  it.each([true, null] as const)('P1-2 已确认后 interlock 变为 %s 立即撤回', (next) => {
    const view = mountCommandPanel('selector-switch')
    view.props.node.tagBindings.interlock = 'mode.lock'
    view.props.values.interlock = tag('mode.lock', false)
    view.render().click('就地')
    expect(view.render().markup).toContain('确认切换至')

    view.props.values.interlock = tag('mode.lock', next, next === null ? 'simulated' : 'good')
    view.render().flushEffects()
    expect(view.render().markup).not.toContain('确认切换至')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it.each([-1, 2])('P1 越界档位 %i 禁用切换并在待确认后立即撤回', (outOfRange) => {
    const blocked = mountCommandPanel('selector-switch')
    blocked.props.values.position = tag('mode.position', outOfRange)
    const blockedMarkup = blocked.render().markup
    expect(blockedMarkup).toContain('当前档位点位取值超出有效档位范围，禁止切换')
    expect(blockedMarkup).toMatch(/<button[^>]+disabled=""[^>]*>就地<\/button>/)
    blocked.render().click('就地')
    expect(blocked.render().markup).not.toContain('确认切换至')
    expect(blocked.props.writeCommand).not.toHaveBeenCalled()

    const pending = mountCommandPanel('selector-switch')
    pending.render().click('就地')
    expect(pending.render().markup).toContain('确认切换至')

    pending.props.values.position = tag('mode.position', outOfRange)
    pending.render().flushEffects()
    expect(pending.render().markup).not.toContain('确认切换至')
    expect(pending.render().markup).toContain('当前档位点位取值超出有效档位范围，禁止切换')
    expect(pending.props.writeCommand).not.toHaveBeenCalled()
  })
})

/* ---------- D2b command-panel write modes ---------- */

describe('command-panel new write modes', () => {
  it('numeric-input 两步确认后写入数值', async () => {
    const view = mountCommandPanel('numeric-input')
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-num' })
    const initial = view.render()
    expect(initial.markup).toContain('范围 0 ~ 100 MW')

    initial.input('42.5')
    expect(view.render().markup).not.toContain('确认下发该设定值？')
    view.render().click('下一步')
    const confirmation = view.render()
    expect(confirmation.markup).toContain('确认下发该设定值？')
    expect(confirmation.markup).toContain('42.5')
    confirmation.click('确认下发')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'setpoint.cmd',
      value: 42.5,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
    expect(view.render().markup).toContain('「功率设定 = 42.5 MW」指令已下发')
  })

  it('numeric-input 拒绝非有限、越界与整数写点的非整数值', () => {
    const nonFinite = mountCommandPanel('numeric-input')
    nonFinite.render().input('abc')
    const nanMarkup = nonFinite.render().markup
    expect(nanMarkup).toContain('设定值必须是有限数字')
    expect(nanMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    nonFinite.render().click('下一步')
    expect(nonFinite.props.writeCommand).not.toHaveBeenCalled()

    const outOfRange = mountCommandPanel('numeric-input')
    outOfRange.render().input('101')
    const rangeMarkup = outOfRange.render().markup
    expect(rangeMarkup).toContain('设定值必须在 0 ~ 100 之间')
    expect(rangeMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    outOfRange.render().click('下一步')
    expect(outOfRange.props.writeCommand).not.toHaveBeenCalled()

    const integerOnly = mountCommandPanel('numeric-input')
    integerOnly.props.manifest = {
      ...integerOnly.props.manifest,
      tagSlots: {
        ...integerOnly.props.manifest.tagSlots,
        cmd: { ...integerOnly.props.manifest.tagSlots.cmd, dataTypes: ['int16'] },
      },
    }
    integerOnly.render().input('1.5')
    const integerMarkup = integerOnly.render().markup
    expect(integerMarkup).toContain('该写点位只接受整数')
    expect(integerMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    integerOnly.render().click('下一步')
    expect(integerOnly.props.writeCommand).not.toHaveBeenCalled()

    const empty = mountCommandPanel('numeric-input')
    expect(empty.render().markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    empty.render().click('下一步')
    expect(empty.props.writeCommand).not.toHaveBeenCalled()
  })

  it('numeric-input 当前值缺失或质量不可信时禁止下发', () => {
    const bad = mountCommandPanel('numeric-input')
    bad.props.values.value = tag('setpoint.value', 50, 'bad')
    const badMarkup = bad.render().markup
    expect(badMarkup).toContain('当前值质量不可信，禁止下发')
    expect(badMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    bad.render().click('下一步')
    expect(bad.props.writeCommand).not.toHaveBeenCalled()

    const missing = mountCommandPanel('numeric-input')
    missing.props.values.value = undefined
    const missingMarkup = missing.render().markup
    expect(missingMarkup).toContain('当前值无有效运行值，禁止下发')
    expect(missingMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
  })

  it('numeric-input 绑定变化后撤回旧确认且不下发', async () => {
    const view = mountCommandPanel('numeric-input')
    view.render().input('42')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')

    view.props.node = {
      ...view.props.node,
      tagBindings: { ...view.props.node.tagBindings, cmd: 'setpoint.cmd.reloaded' },
    }
    const stale = view.render()
    stale.click('确认下发')
    await flush()

    expect(view.props.writeCommand).not.toHaveBeenCalled()
    const cancelled = view.render().markup
    expect(cancelled).not.toContain('确认下发该设定值？')
    expect(cancelled).toContain('配置或绑定已变更，请重新核对')
  })

  it('numeric-input 热重载期间撤回旧确认并禁止提交', () => {
    const view = mountCommandPanel('numeric-input')
    view.render().input('42')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')

    view.props.reloading = true
    const reloading = view.render()
    reloading.flushEffects()
    const cancelled = view.render().markup
    expect(cancelled).toContain('画面正在热重载，暂不可下发')
    expect(cancelled).not.toContain('确认下发该设定值？')
    expect(cancelled).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('numeric-input 重复确认只下发一次', async () => {
    const view = mountCommandPanel('numeric-input')
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-once' })
    view.render().input('42')
    view.render().click('下一步')
    const confirmation = view.render()
    const submit = confirmation.clickHandler('确认下发')
    submit()
    submit()
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledTimes(1)
  })

  it.each(['blocked_interlock', 'rejected_auth', 'rejected_stale_binding'] as const)(
    '撤回网关拒绝的分合闸组确认 %s', async result => {
      const view = mountCommandPanel('switch-pair')
      vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: false, result, code: 'BLOCKED_INTERLOCK', message: '拒绝', requestId: 'rejected' })
      view.render().click('合闸')
      view.render().click('确认下发')
      await flush()
      const html = view.render().markup
      expect(html).toContain('rejected')
      expect(html).not.toContain('确认下发')
    },
  )

  it('switch-pair 按反馈状态只允许相反动作并写入对应写点', async () => {
    const openView = mountCommandPanel('switch-pair')
    vi.mocked(openView.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-close' })
    openView.render().click('合闸')
    openView.render().click('确认下发')
    await flush()
    expect(openView.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'qf.cmdClose',
      value: true,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })

    const closedView = mountCommandPanel('switch-pair')
    closedView.props.values.status = tag('qf.status', true)
    vi.mocked(closedView.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-open' })
    const closedMarkup = closedView.render().markup
    expect(closedMarkup).toMatch(/<button[^>]+disabled=""[^>]*>合闸<\/button>/)
    closedView.render().click('分闸')
    closedView.render().click('确认下发')
    await flush()
    expect(closedView.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'qf.cmdOpen',
      value: true,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
  })

  it('switch-pair 反馈未知或未绑定时禁止操作', () => {
    const unknown = mountCommandPanel('switch-pair')
    unknown.props.values.status = tag('qf.status', false, 'bad')
    const unknownMarkup = unknown.render().markup
    expect(unknownMarkup).toContain('分合位反馈质量不可信，禁止远程操作')
    expect((unknownMarkup.match(/<button[^>]+disabled=""[^>]*>(?:合闸|分闸)<\/button>/g) ?? [])).toHaveLength(2)
    unknown.render().click('合闸')
    expect(unknown.props.writeCommand).not.toHaveBeenCalled()

    const missing = mountCommandPanel('switch-pair')
    delete missing.props.node.tagBindings.status
    missing.props.values = {}
    expect(missing.render().markup).toContain('状态反馈未绑定，禁止远程操作')
    missing.render().click('合闸')
    expect(missing.props.writeCommand).not.toHaveBeenCalled()
  })

  it('toggle-switch 按当前状态显式写入 true/false', async () => {
    const offView = mountCommandPanel('toggle-switch')
    vi.mocked(offView.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-on' })
    offView.render().click('开启')
    offView.render().click('确认下发')
    await flush()
    expect(offView.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'mode.cmd',
      value: true,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })

    const onView = mountCommandPanel('toggle-switch')
    onView.props.values.state = tag('mode.state', true)
    vi.mocked(onView.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-off' })
    const onMarkup = onView.render().markup
    expect(onMarkup).toMatch(/<button[^>]+disabled=""[^>]*>开启<\/button>/)
    onView.render().click('关闭')
    onView.render().click('确认下发')
    await flush()
    expect(onView.props.writeCommand).toHaveBeenCalledExactlyOnceWith({
      tagId: 'mode.cmd',
      value: false,
      confirmed: true,
      screenId: 'main-power',
      nodeId: 'node1',
      reason: '操作员手动操作',
    })
  })

  it('toggle-switch 状态未知时禁止切换', () => {
    const view = mountCommandPanel('toggle-switch')
    view.props.values.state = tag('mode.state', true, 'bad')
    const markup = view.render().markup
    expect(markup).toContain('当前状态质量不可信，禁止切换')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>开启<\/button>/)
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>关闭<\/button>/)
    view.render().click('开启')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('numeric-input 联锁生效时禁止下发', () => {
    const view = mountCommandPanel('numeric-input')
    view.props.node.tagBindings.interlock = 'setpoint.lock'
    view.props.values.interlock = tag('setpoint.lock', true)
    const markup = view.render().markup
    expect(markup).toContain('联锁生效或联锁点不可信，禁止远程操作')
    expect(markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    view.render().click('下一步')
    expect(view.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1 拨动开关双向：等待确认期间反馈变为目标值立即撤回且不下发', () => {
    for (const [action, from, to] of [['开启', false, true], ['关闭', true, false]] as const) {
      const view = mountCommandPanel('toggle-switch')
      view.props.values.state = tag('mode.state', from)
      view.render().click(action)
      expect(view.render().markup, action).toContain('确认下发')

      view.props.values.state = tag('mode.state', to)
      view.render().flushEffects()
      const pulled = view.render().markup
      expect(pulled, action).not.toContain('确认下发')
      expect(pulled, action).toContain('当前反馈状态已变化')
      expect(view.props.writeCommand, action).not.toHaveBeenCalled()
    }

    // 不等待 effect 撤回、直接点击旧确认时，提交瞬间也必须复核目标仍与当前反馈相反。
    const race = mountCommandPanel('toggle-switch')
    race.render().click('开启')
    race.props.values.state = tag('mode.state', true)
    race.render().click('确认下发')
    expect(race.props.writeCommand).not.toHaveBeenCalled()
    expect(race.render().markup).toContain('当前反馈状态已变化')
  })

  it('P1 分合闸组双向：等待确认期间分合位变为目标值立即撤回且不下发', () => {
    const closing = mountCommandPanel('switch-pair')
    closing.render().click('合闸')
    expect(closing.render().markup).toContain('确认下发')
    closing.props.values.status = tag('qf.status', true)
    closing.render().flushEffects()
    const closed = closing.render().markup
    expect(closed).not.toContain('确认下发')
    expect(closed).toContain('当前反馈状态已变化')
    expect(closing.props.writeCommand).not.toHaveBeenCalled()

    const opening = mountCommandPanel('switch-pair')
    opening.props.values.status = tag('qf.status', true)
    opening.render().click('分闸')
    expect(opening.render().markup).toContain('确认下发')
    opening.props.values.status = tag('qf.status', false)
    opening.render().flushEffects()
    const opened = opening.render().markup
    expect(opened).not.toContain('确认下发')
    expect(opened).toContain('当前反馈状态已变化')
    expect(opening.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1 等待确认期间反馈变得不可用时撤回，提交也被阻断且不下发', () => {
    const view = mountCommandPanel('toggle-switch')
    view.render().click('开启')
    expect(view.render().markup).toContain('确认下发')

    view.props.values.state = tag('mode.state', false, 'bad')
    view.render().flushEffects()
    const unavailable = view.render().markup
    expect(unavailable).not.toContain('确认下发')
    expect(unavailable).toContain('当前状态质量不可信，禁止切换')
    expect(view.props.writeCommand).not.toHaveBeenCalled()

    // 不刷新 effect 时直接点击旧确认，blocked 复核同样阻止下发。
    const race = mountCommandPanel('toggle-switch')
    race.render().click('开启')
    race.props.values.state = tag('mode.state', false, 'bad')
    race.render().click('确认下发')
    expect(race.props.writeCommand).not.toHaveBeenCalled()
  })

  it('P1 拨动开关与分合闸组重复确认只下发一次', async () => {
    const toggle = mountCommandPanel('toggle-switch')
    vi.mocked(toggle.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-toggle-once' })
    toggle.render().click('开启')
    const toggleSubmit = toggle.render().clickHandler('确认下发')
    toggleSubmit()
    toggleSubmit()
    await flush()
    expect(toggle.props.writeCommand).toHaveBeenCalledTimes(1)

    const pair = mountCommandPanel('switch-pair')
    vi.mocked(pair.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-pair-once' })
    pair.render().click('合闸')
    const pairSubmit = pair.render().clickHandler('确认下发')
    pairSubmit()
    pairSubmit()
    await flush()
    expect(pair.props.writeCommand).toHaveBeenCalledTimes(1)
  })

  it('P2 numeric-input 按工程点表 int16 类型拒绝 0.5，合法整数照常下发', async () => {
    const view = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'int16'], ['setpoint.value', 'int16']]),
    })
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-real-type' })

    view.render().input('0.5')
    const invalid = view.render()
    expect(invalid.markup).toContain('该写点位只接受整数')
    expect(invalid.markup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    invalid.click('下一步')
    expect(view.render().markup).not.toContain('确认下发该设定值？')
    expect(view.props.writeCommand).not.toHaveBeenCalled()

    view.render().input('42')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()
    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd', value: 42, confirmed: true,
    }))
  })

  it('P2 numeric-input 真实点位为 float64 时仍允许小数', async () => {
    const view = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'float64'], ['setpoint.value', 'float64']]),
    })
    vi.mocked(view.props.writeCommand).mockResolvedValue({ ok: true, result: 'ok', requestId: 'req-float-type' })
    view.render().input('42.5')
    view.render().click('下一步')
    expect(view.render().markup).toContain('42.5')
    view.render().click('确认下发')
    await flush()
    expect(view.props.writeCommand).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tagId: 'setpoint.cmd', value: 42.5, confirmed: true,
    }))
  })

  it('P2 numeric-input int16 类型可表示范围与配置范围取交集', () => {
    const view = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'int16'], ['setpoint.value', 'int16']]),
    })
    view.props.node.props = { ...view.props.node.props, min: -40000, max: 40000 }
    view.render().input('32768')
    const overflow = view.render().markup
    expect(overflow).toContain('设定值必须在 -32768 ~ 32767 之间')
    expect(overflow).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)

    view.render().input('-32768')
    expect(view.render().markup).not.toContain('设定值必须在')
  })

  it('P2 numeric-input 工程点表缺少写点位类型时保守阻止并撤回旧确认', async () => {
    const missing = mountCommandPanel('numeric-input', { tagTypes: new Map([['setpoint.value', 'int16']]) })
    const missingMarkup = missing.render().markup
    expect(missingMarkup).toContain('写点位的工程点表类型缺失，禁止下发')
    expect(missingMarkup).toMatch(/<button[^>]+disabled=""[^>]*>下一步<\/button>/)
    missing.render().input('42')
    missing.render().click('下一步')
    expect(missing.render().markup).not.toContain('确认下发该设定值？')
    expect(missing.props.writeCommand).not.toHaveBeenCalled()

    const pending = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'int16'], ['setpoint.value', 'int16']]),
    })
    pending.render().input('42')
    pending.render().click('下一步')
    expect(pending.render().markup).toContain('确认下发该设定值？')

    pending.props.tagTypes = new Map([['setpoint.value', 'int16']])
    const stale = pending.render()
    stale.click('确认下发')
    await flush()
    expect(pending.props.writeCommand).not.toHaveBeenCalled()
    const cancelled = pending.render().markup
    expect(cancelled).not.toContain('确认下发该设定值？')
    expect(cancelled).toContain('写点位的工程点表类型缺失，禁止下发')
  })

  it('P2 numeric-input 点位类型在等待确认期间变化时撤回旧确认且不下发', async () => {
    const view = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'int16'], ['setpoint.value', 'int16']]),
    })
    view.render().input('42')
    view.render().click('下一步')
    expect(view.render().markup).toContain('确认下发该设定值？')

    view.props.tagTypes = new Map([['setpoint.cmd', 'float32'], ['setpoint.value', 'float32']])
    const stale = view.render()
    stale.click('确认下发')
    await flush()
    expect(view.props.writeCommand).not.toHaveBeenCalled()
    expect(view.render().markup).toContain('配置或绑定已变更，请重新核对')
  })

  it('P2 numeric-input 服务端明确拒绝无效值时提示原因并撤回确认', async () => {
    const view = mountCommandPanel('numeric-input', {
      tagTypes: new Map([['setpoint.cmd', 'float64'], ['setpoint.value', 'float64']]),
    })
    vi.mocked(view.props.writeCommand).mockResolvedValue({
      ok: false, result: 'rejected_validation', code: 'INVALID_VALUE',
      message: 'Expected a non-null int16 value.',
    })
    view.render().input('0.5')
    view.render().click('下一步')
    view.render().click('确认下发')
    await flush()

    expect(view.props.writeCommand).toHaveBeenCalledTimes(1)
    const markup = view.render().markup
    expect(markup).toContain('写入值被服务端判定无效')
    expect(markup).toContain('Expected a non-null int16 value.')
    expect(markup).not.toContain('确认下发该设定值？')
  })
})
