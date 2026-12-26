import { isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { edgeLineAttrs } from '../canvas/serialization'
import type { NodeTopologyState, TagRuntimeValue, WidgetRenderProps } from '../contracts'
import { getWidgetManifest, widgetManifests } from '../core/widgetRegistry'
import AlarmPanel from './alarm-panel'
import BarGauge from './bar-gauge'
import BusJunction from './bus-junction'
import InstrumentTransformer from './instrument-transformer'
import LedMatrix from './led-matrix'
import MultiStateText from './multi-state-text'
import NavButton from './nav-button'
import NumericBox from './numeric-box'
import PushButton from './push-button'
import TelemetryCard, { formatCellReading, telemetryCardDefaultRows } from './telemetry-card'
import TelemetryTable from './telemetry-table'
import Transformer3W from './transformer-3w'
import TrendPanel from './trend-panel'
import VfdConverter from './vfd-converter'

const idleTopology: NodeTopologyState = { state: 'energized', ports: {} }

function val(id: string, value: TagRuntimeValue['value'], quality: TagRuntimeValue['quality'] = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1_700_000_000_000 }
}

function baseProps(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  return {
    nodeId: 'n1',
    props: {},
    values: {},
    topology: idleTopology,
    width: 200,
    height: 120,
    mode: 'run',
    selected: false,
    onOpenFaceplate: () => {},
    ...overrides,
  }
}

function collectClickable(node: ReactNode, out: ReactElement<{ onClick?: (e: unknown) => void; children?: ReactNode }>[] = []) {
  if (Array.isArray(node)) {
    node.forEach((child) => collectClickable(child, out))
    return out
  }
  if (!isValidElement<{ onClick?: (e: unknown) => void; children?: ReactNode }>(node)) return out
  if (typeof node.props.onClick === 'function') out.push(node)
  collectClickable(node.props.children, out)
  return out
}

afterEach(() => vi.unstubAllGlobals())

describe('Phase 12 widget library', () => {
  it('registers all widgets including Phase 12 widgets, torque-sensor and electrical symbols', () => {
    expect(widgetManifests.size).toBe(53)
    expect(getWidgetManifest('connector-plug')).toBeUndefined()
    const newIds = [
      'telemetry-card', 'telemetry-table', 'led-matrix', 'bar-gauge', 'multi-state-text',
      'alarm-panel', 'trend-panel', 'transformer-3w', 'instrument-transformer', 'vfd-converter', 'bus-junction',
      'torque-sensor',
      'load-switch-ql', 'relay-contact', 'ground-pe', 'cable-terminal', 'reactor',
      'capacitor', 'resistor', 'diode-rectifier', 'battery-dc',
    ]
    for (const id of newIds) {
      expect(getWidgetManifest(id)).toBeDefined()
    }
  })

  it.each([
    [1, 1, [false]],
    [1, 3, [true, true, false]],
    [2, 2, [false, false]],
    [2, 3, [true, false, false]],
    [2, 4, [true, true, false, false]],
  ] as const)('telemetry-card places dividers only between readings in the same column (%i columns, %i readings)', (columns, count, expected) => {
    const rows = Array.from({ length: count }, (_, index) => ({ key: `row${index + 1}`, label: String(index) }))
    const html = renderToStaticMarkup(<TelemetryCard {...baseProps({ props: { columns: String(columns), rows } })} />)
    const markers = [...html.matchAll(/<div class="hmi-telemetry-card-row"[^>]*>/g)]
    expect(markers.map(m => m[0].includes('data-divider="true"'))).toEqual(expected)
  })

  it('telemetry-card renders rows, formats hex, and degrades bad quality to ----', () => {
    const html = renderToStaticMarkup(
      <TelemetryCard
        {...baseProps({
          props: {
            title: '1# 风机',
            rows: [
              { key: 'row1', label: 'A相电流', unit: 'A', decimals: 1, valueTone: 'good' },
              { key: 'row2', label: '故障码', format: 'hex' },
              { key: 'row3', label: '坏质量点' },
            ],
          },
          values: {
            row1: val('WT1.Ia', 125.4),
            row2: val('WT1.FaultCode', 15),
            row3: val('WT1.Bad', 99, 'bad'),
          },
        })}
      />,
    )
    expect(html).toContain('1# 风机')
    expect(html).toContain('125.4')
    expect(html).toContain('0F')
    expect(html).toContain('----')
    expect(formatCellReading(val('x', 10, 'uncertain'), { format: 'decimal', decimals: 1 })).toBe('----')
    expect(formatCellReading(val('x', 255), { format: 'hex', decimals: 0 })).toBe('FF')
  })

  it('flags only the unavailable measurements and never shows a previous device after rebinding', () => {
    const render = (reading?: TagRuntimeValue) => renderToStaticMarkup(<TelemetryCard {...baseProps({
      props: { title: '10# 风机', rows: [
        { key: 'row1', label: '功率因数', decimals: 2 },
        { key: 'row2', label: '视在功率', unit: 'kVA' },
        { key: 'row3', label: '未配置行' },
      ] },
      tagBindings: { row1: '10.PF', row2: '10.S' },
      values: { row1: val('10.PF', 0.8), row2: reading },
    })} />)
    for (const sample of [undefined, val('10.S', 99, 'bad'), val('10.S', 99, 'uncertain'), val('10.S', null), val('1.S', 99)]) {
      const html = render(sample)
      expect(html).toContain('1 项未知')
      expect(html).toContain('0.80')
      expect(html).not.toContain('99.0')
      expect(html.match(/data-missing="true"/g)).toHaveLength(1)
    }
    const restored = render(val('10.S', 0, 'simulated'))
    expect(restored).not.toContain('项未知')
    expect(restored).toContain('0.0')
  })

  it('telemetry-table renders matrix cells and degrades uncertain quality', () => {
    const html = renderToStaticMarkup(
      <TelemetryTable
        {...baseProps({
          props: {
            title: '三相参数',
            rows: [{ label: 'A相' }],
            columns: [{ title: '电压', unit: 'kV', decimals: 2 }, { title: '电流', unit: 'A', decimals: 1 }],
          },
          values: {
            cell_r1_c1: val('Grid.Ua', 35.12),
            cell_r1_c2: val('Grid.Ia', 12.3, 'uncertain'),
          },
        })}
      />,
    )
    expect(html).toContain('35.12')
    expect(html).toContain('----')
  })

  it('telemetry-card defaults row 2 to auto (never red alarm) and renders explicit tones', () => {
    const defaults = telemetryCardDefaultRows()
    expect(defaults).toHaveLength(3)
    expect(defaults[1].valueTone).toBe('auto')
    expect(defaults[1].valueTone).not.toBe('alarm')

    const html = renderToStaticMarkup(
      <TelemetryCard
        {...baseProps({
          props: {
            title: '默认卡片',
            rows: defaults,
          },
          values: {
            row1: val('WT1.I', 100),
            row2: val('WT1.U', 690),
            row3: val('WT1.P', 2500),
          },
        })}
      />,
    )
    expect(html).not.toContain('data-tone="alarm"')
    expect(html).toContain('data-tone="good"')
    expect(html).toContain('data-tone="auto"')
    expect(html).toContain('data-tone="accent"')
  })

  it('led-matrix renders active/normal lamps, treats legacy muted as off, and marks bad/null quality unknown', () => {
    const html = renderToStaticMarkup(
      <LedMatrix
        {...baseProps({
          props: {
            title: '保护灯阵',
            columns: 2,
            items: [
              { key: 'led1', label: '过流', onTone: 'alarm', offTone: 'good' },
              { key: 'led2', label: '断线', onTone: 'alarm', offTone: 'good' },
              { key: 'led3', label: '预充磁', onTone: 'good', offTone: 'muted' },
              { key: 'led4', label: '预警', onTone: 'warn', offTone: 'off' },
              { key: 'led5', label: '空值', onTone: 'alarm', offTone: 'off' },
            ],
          },
          values: {
            led1: val('VFD.OC', true),
            led2: val('VFD.Lost', false, 'bad'),
            led3: val('SYNC.PreMag', false),
            led4: val('VFD.Warn', true),
            led5: val('VFD.Null', null),
          },
        })}
      />,
    )
    expect(html).toContain('过流')
    expect(html).toContain('data-tone="alarm"')
    expect(html).toContain('data-tone="warn"')
    expect(html).toContain('data-tone="off"')
    expect(html).not.toContain('data-tone="good"')
    expect(html).toContain('data-tone="unknown"')
    expect(html).toContain('?')
  })

  it('multi-state-text maps integer state and degrades bad quality to ----', () => {
    const goodHtml = renderToStaticMarkup(
      <MultiStateText
        {...baseProps({
          props: {
            label: '状态',
            mappings: [{ match: '1', text: '运行中', tone: 'good' }],
          },
          values: { state: val('VFD.State', 1) },
        })}
      />,
    )
    expect(goodHtml).toContain('运行中')

    const badHtml = renderToStaticMarkup(
      <MultiStateText
        {...baseProps({
          props: {
            label: '状态',
            mappings: [{ match: '1', text: '运行中', tone: 'good' }],
          },
          values: { state: val('VFD.State', 1, 'bad') },
        })}
      />,
    )
    expect(badHtml).toContain('----')
  })

  it('bar-gauge renders reading and degrades bad quality', () => {
    const html = renderToStaticMarkup(
      <BarGauge
        {...baseProps({
          props: { label: '油位', unit: '%', min: 0, max: 100, decimals: 0 },
          values: { value: val('Oil.Level', 68) },
        })}
      />,
    )
    expect(html).toContain('68 %')

    const badHtml = renderToStaticMarkup(
      <BarGauge
        {...baseProps({
          props: { label: '油位', unit: '%', min: 0, max: 100, decimals: 0 },
          values: { value: val('Oil.Level', 68, 'bad') },
        })}
      />,
    )
    expect(badHtml).toContain('----')
  })

  it('renders alarm-panel and trend-panel cleanly in edit mode', () => {
    const alarmHtml = renderToStaticMarkup(<AlarmPanel {...baseProps({ mode: 'edit', props: { title: '报警记录' } })} />)
    expect(alarmHtml).toContain('报警记录（编辑态预览）')

    const trendHtml = renderToStaticMarkup(<TrendPanel {...baseProps({ mode: 'edit', props: { title: '实时曲线' } })} />)
    expect(trendHtml).toContain('实时曲线')
  })

  it('renders 4 new electrical widgets and vfd-converter dispatches hmi:open-popup', () => {
    const html = renderToStaticMarkup(
      <>
        <Transformer3W {...baseProps({ props: { label: 'T01' }, values: { status: val('T01.Live', true) } })} />
        <InstrumentTransformer {...baseProps({ props: { label: 'CT1', kind: 'ct' } })} />
        <BusJunction {...baseProps({ props: { variant: 'marker', label: 'k1' } })} />
        <VfdConverter
          {...baseProps({
            props: { label: 'INU1', clickAction: 'open-popup', targetPopup: 'popup-vfd-inu1' },
            values: { running: val('INU1.Run', true) },
          })}
        />
      </>,
    )
    expect(html).toContain('T01')
    expect(html).toContain('CT1')
    expect(html).toContain('k1')
    expect(html).toContain('INU1')

    const dispatched: CustomEvent[] = []
    vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent) => { dispatched.push(e); return true } })
    const tree = VfdConverter(
      baseProps({
        props: { label: 'INU1', clickAction: 'open-popup', targetPopup: 'popup-vfd-inu1' },
        values: { running: val('INU1.Run', true) },
      }),
    )
    const buttons = collectClickable(tree)
    expect(buttons.length).toBeGreaterThan(0)
    buttons[0].props.onClick?.({ stopPropagation() {} })
    expect(dispatched).toHaveLength(1)
    expect(dispatched[0].type).toBe('hmi:open-popup')
    expect(dispatched[0].detail).toEqual({ screenId: 'popup-vfd-inu1' })
  })

  it('enhanced numeric-box, nav-button, push-button, and edgeLineAttrs work as specified', () => {
    const numHtml = renderToStaticMarkup(
      <NumericBox
        {...baseProps({
          props: { format: 'hex', alarmHigh: 1 },
          values: { value: val('VFD.FaultWord', 0) },
        })}
      />,
    )
    expect(numHtml).toContain('00')

    const dispatched: CustomEvent[] = []
    vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent) => { dispatched.push(e); return true } })

    const navTree = NavButton(baseProps({ props: { label: '同期表', openMode: 'popup', targetPopup: 'popup-sync' } }))
    const navButtons = collectClickable(navTree)
    navButtons[0].props.onClick?.({ stopPropagation() {} })
    expect(dispatched[0].type).toBe('hmi:open-popup')
    expect(dispatched[0].detail).toEqual({ screenId: 'popup-sync' })

    const onOpenFaceplate = vi.fn()
    const pushTree = PushButton(
      baseProps({
        nodeId: 'btn-start',
        props: { label: '直触启动', action: 'write', directConfirm: true, writeValue: true, confirmText: '确认启动？' },
        values: { cmd: val('INU1.Start', false) },
        onOpenFaceplate,
      }),
    )
    const pushButtons = collectClickable(pushTree)
    pushButtons[0].props.onClick?.({ stopPropagation() {} })
    // directConfirm=true 必须复用受控 command-panel，严禁派发旧 hmi:direct-write 自定义事件。
    expect(dispatched).toHaveLength(1)
    expect(dispatched.some((e) => e.type === 'hmi:direct-write')).toBe(false)
    expect(onOpenFaceplate).toHaveBeenCalledExactlyOnceWith('command-panel', 'btn-start')

    const pushPopupTree = PushButton(
      baseProps({
        nodeId: 'btn-popup',
        props: { label: '打开同期', action: 'open-popup', targetPopup: 'popup-synchroscope' },
      }),
    )
    collectClickable(pushPopupTree)[0].props.onClick?.({ stopPropagation() {} })
    expect(dispatched[1].type).toBe('hmi:open-popup')
    expect(dispatched[1].detail).toEqual({ screenId: 'popup-synchroscope' })

    const pushNavTree = PushButton(
      baseProps({
        nodeId: 'btn-nav',
        props: { label: '去报警页', action: 'navigate', targetScreen: 'alarm-center' },
      }),
    )
    collectClickable(pushNavTree)[0].props.onClick?.({ stopPropagation() {} })
    expect(dispatched[2].type).toBe('hmi:navigate')
    expect(dispatched[2].detail).toEqual({ screenId: 'alarm-center' })

    const endArrow = edgeLineAttrs('dashed', 'energized', 'end')
    expect(endArrow.sourceMarker).toBeNull()
    expect(endArrow.targetMarker).not.toBeNull()

    const bothArrow = edgeLineAttrs('cable', 'deenergized', 'both')
    expect(bothArrow.sourceMarker).not.toBeNull()
    expect(bothArrow.targetMarker).not.toBeNull()
  })
})
