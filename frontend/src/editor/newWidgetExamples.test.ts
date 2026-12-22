import { describe, expect, it } from 'vitest'
import { getWidgetManifest, widgetDefaults } from '../core/widgetRegistry'
import { EXAMPLE_SUFFIX, newWidgetExamples } from './newWidgetExamples'

describe('newWidgetExamples', () => {
  it('gives telemetry-card a single neutral editable row and keeps unrelated props', () => {
    const input = { title: '1# 风机', subtitle: '保留副标题', columns: '2', compact: false }
    const next = newWidgetExamples('telemetry-card', input)
    expect(next).toEqual({
      title: `监测卡${EXAMPLE_SUFFIX}`,
      subtitle: '保留副标题',
      columns: '2',
      compact: false,
      rows: [{
        key: 'row1',
        label: `参数 1${EXAMPLE_SUFFIX}`,
        unit: '',
        decimals: 1,
        format: 'decimal',
        valueTone: 'auto',
      }],
    })
    expect(input).toEqual({ title: '1# 风机', subtitle: '保留副标题', columns: '2', compact: false })
    expect(JSON.stringify(next.rows)).not.toMatch(/电流|电压|功率/)
  })

  it('gives telemetry-table one neutral row and one neutral column', () => {
    const next = newWidgetExamples('telemetry-table', {
      title: '三相电参量监测',
      rowHeaderTitle: '相别',
      striped: false,
    })
    expect(next).toMatchObject({
      title: `监测表${EXAMPLE_SUFFIX}`,
      rowHeaderTitle: '项目',
      striped: false,
      rows: [{ label: `行 1${EXAMPLE_SUFFIX}` }],
      columns: [{
        title: `列 1${EXAMPLE_SUFFIX}`,
        unit: '',
        decimals: 2,
        align: 'right',
        format: 'decimal',
      }],
    })
    expect(JSON.stringify(next)).not.toMatch(/A 相|B 相|C 相|电压|电流|频率/)
  })

  it('gives led-matrix one neutral lamp and keeps columns/label position', () => {
    const next = newWidgetExamples('led-matrix', {
      title: '故障与保护信号',
      columns: 3,
      labelPosition: 'left',
      compact: false,
    })
    expect(next).toMatchObject({
      title: `状态灯阵${EXAMPLE_SUFFIX}`,
      columns: 3,
      labelPosition: 'left',
      compact: false,
      items: [{
        key: 'led1',
        label: `指示灯 1${EXAMPLE_SUFFIX}`,
        onTone: 'good',
        offTone: 'off',
        invert: false,
      }],
    })
    expect(JSON.stringify(next.items)).not.toMatch(/过流|过压|欠压|过温/)
  })

  it('gives multi-state-text one neutral mapping', () => {
    const next = newWidgetExamples('multi-state-text', {
      label: '运行状态',
      fallbackText: '未知',
      align: 'left',
    })
    expect(next).toMatchObject({
      label: `状态${EXAMPLE_SUFFIX}`,
      fallbackText: '未知',
      align: 'left',
      mappings: [{ match: '0', text: `状态 1${EXAMPLE_SUFFIX}`, tone: 'neutral' }],
    })
    expect(JSON.stringify(next.mappings)).not.toMatch(/停机|运行中|预充磁|故障/)
  })

  it('gives trend-panel one neutral series', () => {
    const next = newWidgetExamples('trend-panel', {
      title: '实时趋势监测',
      windowMinutes: 30,
      showLegend: false,
    })
    expect(next).toMatchObject({
      title: `趋势图${EXAMPLE_SUFFIX}`,
      windowMinutes: 30,
      showLegend: false,
      series: [{ key: 'series1', label: `曲线 1${EXAMPLE_SUFFIX}`, unit: '', tone: 'accent' }],
    })
  })

  it('gives selector-switch one neutral option', () => {
    const next = newWidgetExamples('selector-switch', { label: '档位选择', confirm: false })
    expect(next).toEqual({
      label: `档位选择${EXAMPLE_SUFFIX}`,
      confirm: false,
      options: [`档位 1${EXAMPLE_SUFFIX}`],
    })
  })

  it('preserves an explicitly customized title/label and leaves other widgets unchanged', () => {
    const custom = newWidgetExamples('telemetry-card', { title: '我的监测卡' })
    expect(custom.title).toBe('我的监测卡')
    expect(custom.rows).toHaveLength(1)

    const other = { label: '保留', value: 3 }
    const result = newWidgetExamples('numeric-box', other)
    expect(result).toEqual(other)
    expect(result).not.toBe(other)
  })

  it('leaves legacy manifest defaults untouched so existing projects keep their rendering', () => {
    const card = getWidgetManifest('telemetry-card')!
    const table = getWidgetManifest('telemetry-table')!
    const led = getWidgetManifest('led-matrix')!
    const mapping = getWidgetManifest('multi-state-text')!
    const trend = getWidgetManifest('trend-panel')!
    expect((widgetDefaults(card).rows as unknown[]).length).toBe(3)
    expect((widgetDefaults(table).rows as unknown[]).length).toBe(3)
    expect((widgetDefaults(table).columns as unknown[]).length).toBe(3)
    expect((widgetDefaults(led).items as unknown[]).length).toBe(4)
    expect((widgetDefaults(mapping).mappings as unknown[]).length).toBe(4)
    expect((widgetDefaults(trend).series as unknown[]).length).toBe(2)

    const base = widgetDefaults(card)
    const next = newWidgetExamples('telemetry-card', base)
    expect(base.rows).toHaveLength(3)
    expect(next.rows).toHaveLength(1)
    expect(next.rows).not.toBe(base.rows)
  })
})
