import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagQuality, TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import Synchroscope, { resolveVoltageUnitScale } from './index'

function tag(id: string, value: number, quality: TagQuality = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1 }
}

function makeTagsMap(unit?: string): Map<string, TagDefinition> {
  return new Map([
    ['SYNC.FreqDiff', {
      id: 'SYNC.FreqDiff', name: '频差', dataType: 'float32', access: 'ro', deviceId: 'sim-1', unit: 'Hz',
    }],
    ['SYNC.PhaseDiff', {
      id: 'SYNC.PhaseDiff', name: '相差', dataType: 'float32', access: 'ro', deviceId: 'sim-1', unit: '°',
    }],
    ['SYNC.VoltageDiff', {
      id: 'SYNC.VoltageDiff',
      name: '同期压差',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'sim-1',
      ...(unit !== undefined ? { unit } : {}),
    }],
  ])
}

function renderSync(options: {
  voltageValue: number
  voltageQuality?: TagQuality
  tagsMap?: ReadonlyMap<string, TagDefinition>
  voltageTolerance?: number
}): string {
  const props: WidgetRenderProps = {
    nodeId: 'sync-1',
    width: 220,
    height: 220,
    mode: 'run',
    props: {
      label: '同期表',
      voltageTolerance: options.voltageTolerance ?? 5,
      frequencyTolerance: 0.2,
      phaseTolerance: 10,
      showReadings: true,
    },
    values: {
      voltageDiff: tag('SYNC.VoltageDiff', options.voltageValue, options.voltageQuality ?? 'good'),
      frequencyDiff: tag('SYNC.FreqDiff', 0.02),
      phaseDiff: tag('SYNC.PhaseDiff', 2.4),
    },
    tagBindings: {
      voltageDiff: 'SYNC.VoltageDiff',
      frequencyDiff: 'SYNC.FreqDiff',
      phaseDiff: 'SYNC.PhaseDiff',
    },
    tagsMap: options.tagsMap,
    topology: { state: 'deenergized', ports: {} },
    selected: false,
    onOpenFaceplate: () => {},
  }
  return renderToStaticMarkup(<Synchroscope {...props} />)
}

describe('synchroscope voltage unit conversion (V / kV -> V)', () => {
  it('converts kV to V for both threshold comparison and display without altering tolerance', () => {
    // 0.04 kV = 40 V > 5 V：绝不能误判为可同期。
    const outOfSync = renderSync({ voltageValue: 0.04, tagsMap: makeTagsMap('kV') })
    expect(outOfSync).toContain('data-sync="out-of-sync"')
    expect(outOfSync).toContain('不同期')
    expect(outOfSync).toContain('+40.00 V')
    expect(outOfSync).not.toContain('可同期')
    expect(outOfSync).not.toContain('data-sync-dot="true"')

    // 0.004 kV = 4 V <= 5 V：允许同期，显示 +4.00 V。
    const inSync = renderSync({ voltageValue: 0.004, tagsMap: makeTagsMap('kV') })
    expect(inSync).toContain('data-sync="in-sync"')
    expect(inSync).toContain('差值达标')
    expect(inSync).toContain('未接入')
    expect(inSync).not.toContain('可同期')
    expect(inSync).toContain('+4.00 V')
    expect(inSync).toContain('data-sync-dot="true"')

    // 精确边界：0.005 kV = 5 V <= 5 V 可同期，0.00501 kV = 5.01 V > 5 V 不同期。
    expect(renderSync({ voltageValue: 0.005, tagsMap: makeTagsMap('KV') })).toContain('data-sync="in-sync"')
    expect(renderSync({ voltageValue: -0.005, tagsMap: makeTagsMap(' kV ') })).toContain('data-sync="in-sync"')
    expect(renderSync({ voltageValue: 0.00501, tagsMap: makeTagsMap('kV') })).toContain('data-sync="out-of-sync"')
  })

  it('keeps V tags at 1:1 scale and reacts immediately when tagsMap unit changes', () => {
    const asV = renderSync({ voltageValue: 3.5, tagsMap: makeTagsMap('V') })
    expect(asV).toContain('data-sync="in-sync"')
    expect(asV).toContain('+3.50 V')

    const asKv = renderSync({ voltageValue: 3.5, tagsMap: makeTagsMap('kV') })
    expect(asKv).toContain('data-sync="out-of-sync"')
    expect(asKv).toContain('+3500.00 V')
  })

  it.each([
    ['missing unit', makeTagsMap(undefined)],
    ['empty unit', makeTagsMap('')],
    ['mV unit', makeTagsMap('mV')],
    ['A unit', makeTagsMap('A')],
    ['% unit', makeTagsMap('%')],
    ['missing tag in catalog', new Map<string, TagDefinition>()],
  ] as const)('falls back conservatively to unknown on %s', (_label, tagsMap) => {
    const html = renderSync({ voltageValue: 0.001, tagsMap })
    expect(html).toContain('data-sync="unknown"')
    expect(html).toContain('data-invalid-unit="true"')
    expect(html).toContain('数据未知')
    expect(html).toContain('----')
    expect(html).not.toContain('可同期')
    expect(html).not.toContain('data-sync-dot="true"')
    expect(html).toContain('stroke-dasharray="4 3"')
  })

  it('stays conservatively unknown on bad or uncertain quality even with valid kV unit', () => {
    for (const quality of ['bad', 'uncertain'] as const) {
      const html = renderSync({ voltageValue: 0.001, voltageQuality: quality, tagsMap: makeTagsMap('kV') })
      expect(html, quality).toContain('data-sync="unknown"')
      expect(html, quality).toContain('数据未知')
      expect(html, quality).not.toContain('可同期')
      expect(html, quality).not.toContain('data-sync-dot="true"')
    }
  })

  it('keeps backward compatibility when tagsMap is omitted', () => {
    expect(resolveVoltageUnitScale('SYNC.VoltageDiff', undefined)).toBe(1)
    expect(renderSync({ voltageValue: 2.5, tagsMap: undefined })).toContain('data-sync="in-sync"')
  })
})
