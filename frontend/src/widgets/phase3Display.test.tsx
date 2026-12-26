import { useEffect, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TagQuality, TagRuntimeValue, TagValue, WidgetRenderProps } from '../contracts'
import { getWidgetManifest, widgetManifests } from '../core/widgetRegistry'
import { apiClient, getAssetUrl } from '../services/apiClient'
import ClockDisplay from './clock-display'
import GroupFrame from './group-frame'
import Image from './image'
import NumericInput from './numeric-input'
import SwitchPair from './switch-pair'
import Synchroscope from './synchroscope'
import TextLabel from './text-label'
import ToggleSwitch from './toggle-switch'
import TrendSparkline, {
  historySparklineSamples, mergeSparklineSamples, pushSparklineSample, sparklinePath,
} from './trend-sparkline'
import {
  STYLE_DENSITIES, STYLE_RADII, STYLE_TONES, STYLE_VARIANTS,
} from './_shared/style'

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useEffect: vi.fn(),
  useState: vi.fn(),
}))

/* ---------- Node 环境的受控 hook 替身 ----------
 * SSR 没有 DOM；趋势控件的滚动缓冲需要测试手动推进 effect 与状态，才能验证
 * 「有效 → 未知 → 恢复」的真实渲染，而不是只测样本数组运算。 */
const hookState: unknown[] = []
const hookEffects: Array<() => void | (() => void)> = []
let hookCursor = 0

function resetHooks(): void {
  hookState.length = 0
  hookEffects.length = 0
  hookCursor = 0
}

beforeEach(() => {
  resetHooks()
  vi.mocked(useState).mockImplementation((initial?: unknown) => {
    const index = hookCursor++
    if (index >= hookState.length) {
      hookState.push(typeof initial === 'function' ? (initial as () => unknown)() : initial)
    }
    return [hookState[index], (next: unknown) => {
      hookState[index] = typeof next === 'function'
        ? (next as (previous: unknown) => unknown)(hookState[index])
        : next
    }]
  })
  vi.mocked(useEffect).mockImplementation((effect) => { hookEffects.push(effect) })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetHooks()
})

const baseWidget: WidgetRenderProps = {
  nodeId: 'node1',
  width: 200,
  height: 140,
  mode: 'run',
  props: {},
  values: {},
  topology: { state: 'deenergized', ports: {} },
  selected: false,
  onOpenFaceplate: () => {},
}

function widgetProps(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  return { ...baseWidget, ...overrides }
}

function widget(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  resetHooks()
  return widgetProps(overrides)
}

function tag(id: string, value: TagValue, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

function sample(value: number, tsMs: number, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id: 'p.value', value, quality, tsMs }
}

const NEW_WIDGETS = [
  'numeric-input', 'switch-pair', 'toggle-switch', 'trend-sparkline',
  'clock-display', 'synchroscope', 'group-frame', 'image',
] as const

describe('phase 3 control/display/annotation manifests', () => {
  it('registers all phase 3 display widgets', () => {
    for (const id of NEW_WIDGETS) expect(widgetManifests.has(id), id).toBe(true)
  })

  it.each(NEW_WIDGETS)('%s 声明完整样式能力且属性面板只暴露已声明选项', (id) => {
    const manifest = getWidgetManifest(id)
    expect(manifest, id).toBeDefined()
    expect(manifest?.style?.tone).toEqual([...STYLE_TONES])
    expect(manifest?.style?.variant).toEqual([...STYLE_VARIANTS])
    expect(manifest?.style?.density).toEqual([...STYLE_DENSITIES])
    expect(manifest?.style?.radius).toEqual([...STYLE_RADII])
    for (const key of ['tone', 'variant', 'density', 'radius'] as const) {
      const prop = manifest?.propsSchema[key]
      expect(prop, `${id}.${key}`).toBeDefined()
      expect(prop?.type, `${id}.${key}`).toBe('enum')
      if (prop?.type !== 'enum') continue
      expect(prop.options, `${id}.${key}`).toEqual([...(manifest?.style?.[key] ?? [])])
    }
    expect(manifest?.themeTokens.every((token) => token.startsWith('--hmi-'))).toBe(true)
  })

  it('图片/分组框/时钟/趋势为纯展示，零端口零拓扑', () => {
    for (const id of ['image', 'group-frame', 'clock-display', 'trend-sparkline'] as const) {
      const manifest = getWidgetManifest(id)
      expect(manifest?.ports, id).toEqual([])
      expect(manifest?.topology.role, id).toBe('none')
    }
    for (const id of ['image', 'group-frame', 'clock-display'] as const) {
      expect(getWidgetManifest(id)?.tagSlots, id).toEqual({})
    }
  })

  it('写控件统一声明 command-panel，且仅暴露写槽位与只读反馈', () => {
    for (const id of ['numeric-input', 'switch-pair', 'toggle-switch'] as const) {
      const manifest = getWidgetManifest(id)
      expect(manifest?.faceplate, id).toBe('command-panel')
      const writeSlots = Object.entries(manifest?.tagSlots ?? {})
        .filter(([, slot]) => slot.direction === 'write')
        .map(([key]) => key)
      expect(writeSlots.length, id).toBeGreaterThan(0)
      expect(manifest?.ports, id).toEqual([])
      expect(manifest?.topology.role, id).toBe('none')
    }
    expect(getWidgetManifest('numeric-input')?.tagSlots.cmd.direction).toBe('write')
    expect(getWidgetManifest('switch-pair')?.tagSlots.cmdClose.direction).toBe('write')
    expect(getWidgetManifest('switch-pair')?.tagSlots.cmdOpen.direction).toBe('write')
    expect(getWidgetManifest('toggle-switch')?.tagSlots.cmd.direction).toBe('write')
  })

  it('同期表三路读数均为必填只读遥测', () => {
    const manifest = getWidgetManifest('synchroscope')
    for (const slot of ['voltageDiff', 'frequencyDiff', 'phaseDiff'] as const) {
      expect(manifest?.tagSlots[slot].direction, slot).toBe('read')
      expect(manifest?.tagSlots[slot].required, slot).toBe(true)
    }
  })

  it('text-label 声明可选只读 value 槽位，支持字符串、布尔与数值', () => {
    const manifest = getWidgetManifest('text-label')
    expect(manifest?.tagSlots.value).toMatchObject({
      label: '显示值/文本',
      direction: 'read',
      required: false,
    })
    expect(manifest?.tagSlots.value.dataTypes).toEqual([
      'string', 'bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64',
    ])
  })
})

describe('numeric-input', () => {
  it('shows the reliable current value and unit', () => {
    const markup = renderToStaticMarkup(<NumericInput {...widget({
      props: { label: '功率设定', unit: 'MW' },
      values: { value: tag('setpoint.value', 42.5) },
    })} />)
    expect(markup).toContain('功率设定')
    expect(markup).toContain('42.5')
    expect(markup).toContain('MW')
    expect(markup).toContain('data-state="ready"')
  })

  it('shows ---- for bad quality and 未绑定 when unbound', () => {
    const bad = renderToStaticMarkup(<NumericInput {...widget({
      values: { value: tag('setpoint.value', 42.5, 'bad') },
    })} />)
    expect(bad).toContain('----')
    expect(bad).toContain('data-state="unknown"')
    expect(bad).toContain('当前值不可信')

    const unbound = renderToStaticMarkup(<NumericInput {...widget()} />)
    expect(unbound).toContain('未绑定')
    expect(unbound).toContain('data-state="unbound"')
  })

  it('输出样式 data-* 并只在运行态显示设定入口', () => {
    const run = renderToStaticMarkup(<NumericInput {...widget({
      props: { tone: 'accent', variant: 'outline', density: 'compact', radius: 'pill' },
      values: { value: tag('setpoint.value', 1) },
    })} />)
    expect(run).toContain('data-tone="accent"')
    expect(run).toContain('data-variant="outline"')
    expect(run).toContain('data-density="compact"')
    expect(run).toContain('data-radius="pill"')
    expect(run).toContain('hmi-numeric-input__hint')

    const edit = renderToStaticMarkup(<NumericInput {...widget({ mode: 'edit' })} />)
    expect(edit).not.toContain('hmi-numeric-input__hint')
  })
})

describe('switch-pair', () => {
  it('shows the reliable closed/open state and active action', () => {
    const closed = renderToStaticMarkup(<SwitchPair {...widget({
      props: { label: '1QF' },
      values: { status: tag('qf.status', true) },
    })} />)
    expect(closed).toContain('已合闸')
    expect(closed).toMatch(/data-action="close" data-active="true"/)
    expect(closed).toMatch(/data-action="open" data-active="false"/)

    const open = renderToStaticMarkup(<SwitchPair {...widget({
      props: { label: '1QF' },
      values: { status: tag('qf.status', false) },
    })} />)
    expect(open).toContain('已分闸')
    expect(open).toMatch(/data-action="open" data-active="true"/)
  })

  it('never renders unknown as a definite open/closed state', () => {
    const markup = renderToStaticMarkup(<SwitchPair {...widget({
      values: { status: tag('qf.status', false, 'bad') },
    })} />)
    expect(markup).toContain('状态未知')
    expect(markup).not.toContain('已分闸')
    expect(markup).toContain('data-state="unknown"')
    expect((markup.match(/data-disabled="true"/g) ?? [])).toHaveLength(2)
  })
})

describe('toggle-switch', () => {
  it('shows on/off from a reliable state', () => {
    const on = renderToStaticMarkup(<ToggleSwitch {...widget({
      props: { label: '模式使能' },
      values: { state: tag('mode.state', true) },
    })} />)
    expect(on).toContain('开启')
    expect(on).toContain('data-on="true"')
    expect(on).toContain('data-state="on"')

    const off = renderToStaticMarkup(<ToggleSwitch {...widget({
      props: { label: '模式使能' },
      values: { state: tag('mode.state', false) },
    })} />)
    expect(off).toContain('关闭')
    expect(off).toContain('data-on="false"')
    expect(off).toContain('data-state="off"')
  })

  it('shows 未知 for bad or missing state', () => {
    const bad = renderToStaticMarkup(<ToggleSwitch {...widget({
      values: { state: tag('mode.state', true, 'uncertain') },
    })} />)
    expect(bad).toContain('状态未知')
    expect(bad).toContain('data-state="unknown"')
    expect(bad).not.toContain('开启')
  })
})

describe('trend-sparkline', () => {
  it('trims the rolling window, dedupes the same timestamp and keeps order', () => {
    const samples = [
      { tsMs: 1000, value: 1 },
      { tsMs: 2000, value: 2 },
      { tsMs: 3000, value: 3 },
    ]
    const next = pushSparklineSample(samples, { tsMs: 4000, value: 4 }, 1500)
    expect(next.map((sample) => sample.tsMs)).toEqual([3000, 4000])

    const replaced = pushSparklineSample(next, { tsMs: 4000, value: 9 }, 10_000)
    expect(replaced.map((sample) => sample.value)).toEqual([3, 9])

    const ignored = pushSparklineSample(next, { tsMs: Number.NaN, value: 9 }, 10_000)
    expect(ignored).toEqual(next)
  })

  it('keeps newer samples when a late older sample arrives', () => {
    const current = [
      { tsMs: 3000, value: 3 },
      { tsMs: 4000, value: 4 },
    ]
    expect(pushSparklineSample(current, { tsMs: 2000, value: 2 }, 5000))
      .toEqual([
        { tsMs: 2000, value: 2 },
        { tsMs: 3000, value: 3 },
        { tsMs: 4000, value: 4 },
      ])
    expect(pushSparklineSample(current, { tsMs: 1000, value: 1 }, 1000))
      .toEqual(current)
    expect(pushSparklineSample(current, { tsMs: 3000, value: 9 }, 5000))
      .toEqual([
        { tsMs: 3000, value: 9 },
        { tsMs: 4000, value: 4 },
      ])
  })

  it('a late old live sample never clears newer samples in the widget buffer', () => {
    let current = widget({
      props: { windowMinutes: 1 },
      values: { value: sample(2, 100_000) },
    })
    const render = () => {
      hookCursor = 0
      hookEffects.length = 0
      return renderToStaticMarkup(<TrendSparkline {...current} />)
    }
    const flush = () => {
      for (const effect of [...hookEffects]) effect()
    }
    render()
    flush()
    let markup = render()
    expect(markup).toContain('data-points="1"')

    current = { ...current, values: { value: sample(1, 0) } }
    render()
    flush()
    markup = render()
    expect(markup).toContain('data-state="ready"')
    expect(markup).toContain('data-points="1"')
    expect(markup).toContain('data-sparkline-dot="true"')
  })

  it('maps values into the chart box and centers a flat series', () => {
    const geometry = sparklinePath([
      { tsMs: 1000, value: 0 },
      { tsMs: 2000, value: 10 },
    ], 200, 56, 4)
    expect(geometry).not.toBeNull()
    expect(geometry?.points).toHaveLength(2)
    expect(geometry?.points[0]).toEqual({ x: 4, y: 52 })
    expect(geometry?.points[1]).toEqual({ x: 196, y: 4 })
    expect(geometry?.path).toBe('M 4 52 L 196 4')

    const flat = sparklinePath([
      { tsMs: 1000, value: 5 },
      { tsMs: 2000, value: 5 },
    ], 100, 40)
    expect(flat?.points.every((point) => point.y === 20)).toBe(true)

    expect(sparklinePath([], 100, 40)).toBeNull()
    expect(sparklinePath([{ tsMs: 1, value: Number.NaN }], 100, 40)).toBeNull()
  })

  it('does not claim a trend for unbound, bad quality or edit mode', () => {
    const unbound = renderToStaticMarkup(<TrendSparkline {...widget()} />)
    expect(unbound).toContain('未绑定趋势点位')
    expect(unbound).toContain('data-state="unbound"')

    const bad = renderToStaticMarkup(<TrendSparkline {...widget({
      values: { value: tag('p.value', 1, 'bad') },
    })} />)
    expect(bad).toContain('趋势未知（数据不可信）')
    expect(bad).toContain('data-state="unknown"')
    expect(bad).not.toContain('data-sparkline="true"')

    const edit = renderToStaticMarkup(<TrendSparkline {...widget({ mode: 'edit' })} />)
    expect(edit).toContain('趋势预览（运行态采样）')
    expect(edit).toContain('data-preview="schematic"')
    expect(edit).not.toContain('data-sparkline="true"')
    expect(edit).not.toContain('data-sparkline-dot="true"')
  })

  it('merges history with live samples, keeps live values on duplicate timestamps and keeps the last reliable segment', () => {
    expect(historySparklineSamples([
      { tsMs: 1000, value: 1, quality: 'good' },
      { tsMs: 2000, value: 2, quality: 'good' },
      { tsMs: 3000, value: 99, quality: 'bad' },
      { tsMs: 4000, value: 4, quality: 'good' },
      { tsMs: 5000, value: 5, quality: 'simulated' },
    ])).toEqual([
      { tsMs: 4000, value: 4 },
      { tsMs: 5000, value: 5 },
    ])
    expect(historySparklineSamples([
      { tsMs: 1000, value: 1, quality: 'good' },
      { tsMs: 2000, value: Number.NaN, quality: 'good' },
    ])).toEqual([])

    const merged = mergeSparklineSamples(
      [{ tsMs: 1000, value: 1 }, { tsMs: 3000, value: 3 }],
      [{ tsMs: 3000, value: 33 }, { tsMs: 4000, value: 4 }],
      2500,
    )
    expect(merged).toEqual([
      { tsMs: 3000, value: 33 },
      { tsMs: 4000, value: 4 },
    ])
  })

  it('loads history in run mode when window and fetch exist without overwriting live samples', async () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('fetch', vi.fn())
    const getHistory = vi.spyOn(apiClient, 'getHistory').mockResolvedValue({
      tagId: 'p.value', name: '有功功率', unit: 'MW', fromMs: 0, toMs: 5000, alarm: null,
      points: [
        { tsMs: 1000, value: 1, quality: 'good' },
        { tsMs: 2000, value: 2, quality: 'good' },
        { tsMs: 5000, value: 99, quality: 'good' },
      ],
    })
    let current = widget({
      props: { windowMinutes: 10 },
      values: { value: sample(5, 5000) },
      tagBindings: { value: 'p.value' },
    })
    const render = () => {
      hookCursor = 0
      hookEffects.length = 0
      return renderToStaticMarkup(<TrendSparkline {...current} />)
    }
    render()
    for (const effect of [...hookEffects]) effect()
    await Promise.resolve()
    await Promise.resolve()
    const markup = render()
    expect(getHistory).toHaveBeenCalledWith({
      tagId: 'p.value', fromMs: expect.any(Number), toMs: expect.any(Number), maxPoints: 120,
    })
    expect(markup).toContain('data-points="3"')
    expect(markup).toContain('data-sparkline="true"')
    expect(markup).toContain('5.0 MW')
  })

  it('renders the latest reliable reading and waits for samples', () => {
    const markup = renderToStaticMarkup(<TrendSparkline {...widget({
      props: { label: '有功功率', unit: 'MW', decimals: 1 },
      values: { value: tag('p.value', 12.34) },
    })} />)
    expect(markup).toContain('有功功率')
    expect(markup).toContain('12.3 MW')
    expect(markup).toContain('等待采样…')
  })

  it('有效→未知→恢复：清除断线前样本，恢复首个点不与旧折线相连', () => {
    let current = widget({
      props: { windowMinutes: 10 },
      values: { value: sample(1, 1000) },
    })
    const render = () => {
      hookCursor = 0
      hookEffects.length = 0
      return renderToStaticMarkup(<TrendSparkline {...current} />)
    }
    const flush = () => {
      for (const effect of [...hookEffects]) effect()
    }

    let markup = render()
    expect(markup).toContain('data-state="ready"')
    expect(markup).toContain('data-points="0"')
    flush()
    markup = render()
    expect(markup).toContain('data-points="1"')
    expect(markup).not.toContain('data-sparkline="true"')
    expect(markup).toContain('data-sparkline-baseline="true"')
    expect(markup).toContain('data-sparkline-dot="true"')
    expect(markup).toContain('已采 1 点 · 等待下周期')

    current = { ...current, values: { value: sample(2, 2000) } }
    markup = render()
    flush()
    markup = render()
    expect(markup).toContain('data-points="2"')
    expect(markup).toContain('data-sparkline="true"')

    current = { ...current, values: { value: sample(3, 3000, 'bad') } }
    markup = render()
    expect(markup).toContain('data-state="unknown"')
    flush()
    markup = render()
    expect(markup).toContain('data-points="0"')
    expect(markup).not.toContain('data-sparkline="true"')

    current = { ...current, values: { value: sample(9, 4000) } }
    markup = render()
    flush()
    markup = render()
    expect(markup).toContain('data-state="ready"')
    expect(markup).toContain('data-points="1"')
    expect(markup).not.toContain('data-sparkline="true"')
    expect(markup).toContain('data-sparkline-dot="true"')

    current = { ...current, values: { value: sample(10, 5000) } }
    markup = render()
    flush()
    markup = render()
    expect(markup).toContain('data-points="2"')
    expect(markup).toContain('data-sparkline="true"')
  })
})

describe('text-label value binding', () => {
  it('keeps props.text and inline edit key when value slot is unbound', () => {
    const markup = renderToStaticMarkup(<TextLabel {...widget({
      props: { text: '说明文字', fontSize: 20 },
      values: {},
    })} />)
    expect(markup).toContain('data-label-key="text"')
    expect(markup).toContain('说明文字')
    expect(markup).not.toContain('data-state=')
  })

  it('shows reliable string, boolean and numeric values by type', () => {
    const textMarkup = renderToStaticMarkup(<TextLabel {...widget({
      props: { text: '占位文本' },
      values: { value: tag('status.text', '运行中') },
    })} />)
    expect(textMarkup).toContain('data-state="ready"')
    expect(textMarkup).toContain('运行中')
    expect(textMarkup).not.toContain('占位文本')
    expect(textMarkup).not.toContain('data-label-key')

    const yes = renderToStaticMarkup(<TextLabel {...widget({ values: { value: tag('flag', true) } })} />)
    expect(yes).toContain('>是</div>')
    const no = renderToStaticMarkup(<TextLabel {...widget({ values: { value: tag('flag', false) } })} />)
    expect(no).toContain('>否</div>')
    const number = renderToStaticMarkup(<TextLabel {...widget({ values: { value: tag('num', 42.5) } })} />)
    expect(number).toContain('42.5')
  })

  it.each([
    ['bad', tag('status.text', '秘密文本', 'bad')],
    ['uncertain', tag('status.text', '秘密文本', 'uncertain')],
    ['null', tag('status.text', null, 'simulated')],
    ['missing', undefined],
  ] as const)('shows ---- and unknown for %s values without leaking fake text', (_label, runtime) => {
    const markup = renderToStaticMarkup(<TextLabel {...widget({
      props: { text: '占位文本' },
      values: { value: runtime },
    })} />)
    expect(markup).toContain('----')
    expect(markup).toContain('data-state="unknown"')
    expect(markup).not.toContain('秘密文本')
    expect(markup).not.toContain('占位文本')
  })
})

describe('clock-display', () => {
  it('formats date and time with a valid IANA timezone', () => {
    const markup = renderToStaticMarkup(<ClockDisplay {...widget({
      props: { label: '站控时间', timeZone: 'Asia/Shanghai', showDate: true, showSeconds: true },
    })} />)
    expect(markup).toContain('data-timezone="Asia/Shanghai"')
    expect(markup).toContain('data-timezone-invalid="false"')
    expect(markup).toContain('站控时间')
    expect(markup).toMatch(/\d{2}:\d{2}:\d{2}/)
    expect(markup).toMatch(/\d{4}/)
  })

  it('falls back to local time and warns for an invalid timezone', () => {
    const markup = renderToStaticMarkup(<ClockDisplay {...widget({
      props: { timeZone: 'Mars/Olympus', showSeconds: false },
    })} />)
    expect(markup).toContain('data-timezone-invalid="true"')
    expect(markup).toContain('时区无效，已回退本地')
    expect(markup).toMatch(/\d{2}:\d{2}/)
  })
})

describe('synchroscope', () => {
  const readings = {
    voltageDiff: tag('sync.voltage', 1.2),
    frequencyDiff: tag('sync.frequency', 0.05),
    phaseDiff: tag('sync.phase', 3),
  }

  it('claims in-sync only when all three reliable readings are within tolerance', () => {
    const markup = renderToStaticMarkup(<Synchroscope {...widget({
      props: { label: '同期', voltageTolerance: 5, frequencyTolerance: 0.2, phaseTolerance: 10 },
      values: readings,
    })} />)
    expect(markup).toContain('data-sync="in-sync"')
    expect(markup).toContain('data-sync-dot="true"')
    expect(markup).toContain('差值达标')
    expect(markup).toContain('未接入')
    expect(markup).not.toContain('可同期')
    expect(markup).toContain('+1.20 V')
    expect(markup).toContain('+0.05 Hz')
    expect(markup).toContain('+3.0 °')
  })

  it('shows out-of-sync without the green sync dot', () => {
    const markup = renderToStaticMarkup(<Synchroscope {...widget({
      props: { voltageTolerance: 5, frequencyTolerance: 0.2, phaseTolerance: 10 },
      values: { ...readings, phaseDiff: tag('sync.phase', 45) },
    })} />)
    expect(markup).toContain('data-sync="out-of-sync"')
    expect(markup).toContain('不同期')
    expect(markup).not.toContain('data-sync-dot="true"')
    expect(markup).toContain('data-phase-marker="true"')
  })

  it('never claims sync from missing or bad-quality data', () => {
    const bad = renderToStaticMarkup(<Synchroscope {...widget({
      values: { ...readings, phaseDiff: tag('sync.phase', 3, 'bad') },
    })} />)
    expect(bad).toContain('data-sync="unknown"')
    expect(bad).toContain('数据未知')
    expect(bad).not.toContain('可同期')
    expect(bad).not.toContain('data-sync-dot="true"')
    expect(bad).toContain('stroke-dasharray="4 3"')

    const missing = renderToStaticMarkup(<Synchroscope {...widget({ values: {} })} />)
    expect(missing).toContain('data-sync="unknown"')
    expect(missing).not.toContain('可同期')
    expect(missing).toContain('----')
  })

  it('treats invalid tolerances as unknown rather than widening the sync claim', () => {
    const markup = renderToStaticMarkup(<Synchroscope {...widget({
      props: { voltageTolerance: Number.NaN },
      values: readings,
    })} />)
    expect(markup).toContain('data-sync="unknown"')
    expect(markup).toContain('data-invalid-tolerance="true"')
    expect(markup).not.toContain('data-sync-dot="true"')
    expect(markup).not.toContain('可同期')
  })

  it('outputs style data-* without letting tone override the sync state color', () => {
    const markup = renderToStaticMarkup(<Synchroscope {...widget({
      props: { tone: 'alarm', variant: 'ghost', density: 'compact', radius: 'lg' },
      values: readings,
    })} />)
    expect(markup).toContain('data-tone="alarm"')
    expect(markup).toContain('data-variant="ghost"')
    expect(markup).toContain('data-density="compact"')
    expect(markup).toContain('data-radius="lg"')
    expect(markup).toContain('data-sync="in-sync"')
    expect(markup).toContain('var(--hmi-good)')
  })

  const tolerance = { voltageTolerance: 5, frequencyTolerance: 0.2, phaseTolerance: 10 }
  function phaseMarkup(value: TagValue, quality: TagQuality = 'good'): string {
    return renderToStaticMarkup(<Synchroscope {...widget({
      props: tolerance,
      values: { ...readings, phaseDiff: tag('sync.phase', value, quality) },
    })} />)
  }

  it('Gate 样例 10.004° 与阈值 10° 不得出现绿点，读数格式化只用于展示', () => {
    const markup = phaseMarkup(10.004)
    expect(markup).toContain('data-sync="out-of-sync"')
    expect(markup).toContain('不同期')
    expect(markup).not.toContain('data-sync-dot="true"')
    expect(markup).toContain('data-phase-marker="true"')
    // 显示额外小数以解释为什么 10° 的限值被超过。
    expect(markup).toContain('+10.004 °')
    expect(markup).toContain('相差超限')
  })

  it.each([
    [10, 'in-sync'],
    [9.996, 'in-sync'],
    [10.0001, 'out-of-sync'],
    [10 - 1e-9, 'in-sync'],
    [10 + 1e-9, 'out-of-sync'],
    [350, 'in-sync'],
    [350.004, 'in-sync'],
    [349.996, 'out-of-sync'],
    [-10, 'in-sync'],
    [-10.004, 'out-of-sync'],
    [-350, 'in-sync'],
    [370, 'in-sync'],
    [370.004, 'out-of-sync'],
    [360, 'in-sync'],
    [359.9999999, 'in-sync'],
    [0.0000001, 'in-sync'],
    [180, 'out-of-sync'],
  ] as const)('相差 %s° 的同期结论为 %s', (value, expected) => {
    const markup = phaseMarkup(value)
    expect(markup).toContain(`data-sync="${expected}"`)
    if (expected === 'in-sync') {
      expect(markup).toContain('data-sync-dot="true"')
      expect(markup).not.toContain('data-phase-marker="true"')
    } else {
      expect(markup).not.toContain('data-sync-dot="true"')
      expect(markup).toContain('data-phase-marker="true"')
    }
  })

  it('坏质量或缺失的相差仍按未知处理，不出现绿点', () => {
    for (const quality of ['bad', 'uncertain'] as const) {
      const markup = phaseMarkup(3, quality)
      expect(markup, quality).toContain('data-sync="unknown"')
      expect(markup, quality).not.toContain('data-sync-dot="true"')
      expect(markup, quality).not.toContain('data-phase-marker="true"')
      expect(markup, quality).toContain('数据未知')
    }

    const missing = renderToStaticMarkup(<Synchroscope {...widget({
      props: tolerance,
      values: { voltageDiff: readings.voltageDiff, frequencyDiff: readings.frequencyDiff },
    })} />)
    expect(missing).toContain('data-sync="unknown"')
    expect(missing).not.toContain('data-sync-dot="true"')
  })

  it('相差阈值本身非法时不因边界值放宽同期结论', () => {
    const markup = renderToStaticMarkup(<Synchroscope {...widget({
      props: { ...tolerance, phaseTolerance: Number.NaN },
      values: { ...readings, phaseDiff: tag('sync.phase', 0) },
    })} />)
    expect(markup).toContain('data-sync="unknown"')
    expect(markup).toContain('data-invalid-tolerance="true"')
    expect(markup).not.toContain('data-sync-dot="true"')
  })
})

describe('group-frame', () => {
  it('renders title, subtitle and tone without topology', () => {
    const manifest = getWidgetManifest('group-frame')
    expect(manifest?.ports).toEqual([])
    expect(manifest?.tagSlots).toEqual({})
    expect(manifest?.topology.role).toBe('none')

    const markup = renderToStaticMarkup(<GroupFrame {...widget({
      props: { title: '主变区域', subtitle: '35kV', tone: 'accent', radius: 'lg' },
    })} />)
    expect(markup).toContain('主变区域')
    expect(markup).toContain('35kV')
    expect(markup).toContain('data-tone="accent"')
    expect(markup).toContain('data-radius="lg"')
    expect(markup).toContain('data-run="true"')
  })
})

describe('image', () => {
  it('loads a project assets path with fit, opacity and caption', () => {
    const src = 'fameview/logos/CMIE.png'
    const markup = renderToStaticMarkup(<Image {...widget({
      props: { src, title: 'CMIE', subtitle: '品牌标识', fit: 'cover', opacity: 0.5 },
    })} />)
    expect(markup).toContain(`src="${getAssetUrl(src)}"`)
    expect(markup).toContain('data-fit="cover"')
    expect(markup).toContain('opacity:0.5')
    expect(markup).toContain('CMIE')
    expect(markup).toContain('品牌标识')
    expect(markup).toContain('data-state="ready"')
  })

  it('rejects external URLs and path traversal without rendering an image', () => {
    for (const src of ['https://example.com/logo.png', '//cdn.example.com/logo.png', '../secret.png', 'C:\\secret.png']) {
      const markup = renderToStaticMarkup(<Image {...widget({ props: { src } })} />)
      expect(markup, src).toContain('图片路径无效')
      expect(markup, src).not.toContain('<img')
      expect(markup, src).toContain('data-state="invalid"')
    }
  })

  it('shows an empty placeholder and keeps dark backing opt-in metadata', () => {
    const empty = renderToStaticMarkup(<Image {...widget()} />)
    expect(empty).toContain('未选择图片')
    expect(empty).toContain('data-state="empty"')
    expect(empty).toContain('data-dark-backing="true"')

    const noBacking = renderToStaticMarkup(<Image {...widget({ props: { darkBacking: false } })} />)
    expect(noBacking).toContain('data-dark-backing="false"')
  })

  it('declares zero ports, zero topology and zero tag slots', () => {
    const manifest = getWidgetManifest('image')
    expect(manifest?.ports).toEqual([])
    expect(manifest?.tagSlots).toEqual({})
    expect(manifest?.topology.role).toBe('none')
  })
})
