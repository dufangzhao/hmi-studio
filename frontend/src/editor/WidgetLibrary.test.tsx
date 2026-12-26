import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { widgetManifests } from '../core/widgetRegistry'
import { WidgetGlyph, WidgetLibrary, widgetGlyphKind, widgetShortName } from './WidgetLibrary'

/** 内置控件必须各有专属图标，不能退化成同一个比例方框。 */
const BUILTIN_GLYPHS = [
  'breaker', 'disconnector', 'contactor', 'busbar', 'power-source',
  'numeric-box', 'status-led', 'equipment-image', 'text-label',
  'transformer', 'thermal-relay', 'push-button', 'selector-switch', 'nav-button',
  'status-badge', 'analog-gauge', 'state-equipment',
  'fuse', 'earth-switch', 'surge-arrester', 'cable-head', 'cable-terminal', 'motor', 'generator', 'flow-arrow',
  'numeric-input', 'switch-pair', 'toggle-switch', 'trend-sparkline', 'clock-display',
  'synchroscope', 'group-frame', 'image',
  'telemetry-card', 'telemetry-table', 'led-matrix', 'bar-gauge', 'multi-state-text',
  'alarm-panel', 'trend-panel', 'transformer-3w', 'instrument-transformer',
  'vfd-converter', 'bus-junction', 'torque-sensor',
  'load-switch-ql', 'relay-contact', 'ground-pe',
  'reactor', 'capacitor', 'resistor', 'diode-rectifier', 'battery-dc',
] as const

const noop = () => {}

const shapeCount = (markup: string) => (markup.match(/<(?:path|circle|rect|line|text)\b/g) ?? []).length

describe('widget library glyphs', () => {
  it('renders a dedicated glyph for each built-in widget', () => {
    const markup = renderToStaticMarkup(<WidgetLibrary onAdd={noop} />)
    for (const kind of BUILTIN_GLYPHS) {
      expect(markup).toContain(`data-glyph="${kind}"`)
    }

    const rendered = [...markup.matchAll(/data-glyph="([a-z0-9-]+)"/g)].map((match) => match[1])
    expect(rendered).toHaveLength(BUILTIN_GLYPHS.length)
    // 图标互不重复：任何两个控件都不共用同一个兜底图形。
    expect(new Set(rendered).size).toBe(BUILTIN_GLYPHS.length)
    expect(rendered.every((kind) => (BUILTIN_GLYPHS as readonly string[]).includes(kind))).toBe(true)
  })

  it('keeps the Chinese widget names and category groups', () => {
    const markup = renderToStaticMarkup(<WidgetLibrary onAdd={noop} />)
    for (const name of [
      '断路器 (QF)', '隔离开关 (QS)', '接触器 (KM)', '母线', '电源点',
      '双绕组变压器', '热继电器', '命令按钮', '档位选择', '画面导航',
      '数值框', '状态指示灯', '状态徽标', '指针仪表', '实物图容器', '多状态设备图', '文字标注',
      '熔断器 (FU)', '接地开关 (QE)', '避雷器 (F)', '电缆头', '电缆终端头', '电动机 (M)', '发电机 (G)', '潮流箭头',
      '数值设定', '分合闸组', '拨动开关', '迷你趋势', '时钟', '同期表', '分组框', '图片',
    ]) {
      expect(markup).toContain(name)
    }
    for (const group of ['电气一次', '操作控制', '监测显示', '实物设备', '标注文字']) {
      expect(markup).toContain(group)
    }
  })

  it('orders the control category between electrical and display', () => {
    const markup = renderToStaticMarkup(<WidgetLibrary onAdd={noop} />)
    const electrical = markup.indexOf('电气一次')
    const control = markup.indexOf('操作控制')
    const display = markup.indexOf('监测显示')
    expect(electrical).toBeGreaterThanOrEqual(0)
    expect(control).toBeGreaterThan(electrical)
    expect(display).toBeGreaterThan(control)
  })

  it('draws real icon geometry instead of a blank ratio box', () => {
    for (const manifest of widgetManifests.values()) {
      const glyph = renderToStaticMarkup(<WidgetGlyph manifest={manifest} />)
      expect(shapeCount(glyph)).toBeGreaterThanOrEqual(2)
      expect(glyph).not.toContain('stroke-dasharray')
    }
  })

  it('shows the hollow cable terminal and circled switches in the palette', () => {
    const icon = (id: string) => renderToStaticMarkup(<WidgetGlyph manifest={{ id, category: 'electrical' }} />)
    expect(icon('cable-terminal')).toContain('d="M5 9.5h14L12 21z"')
    for (const id of ['breaker-qf', 'disconnector-qs', 'contactor-km', 'load-switch-ql']) {
      expect(icon(id)).toContain('<circle cx="12" cy="12" r="7.8"')
    }
  })

  it('falls back to category glyphs for future custom widgets', () => {
    expect(widgetGlyphKind({ id: 'custom-meter', category: 'display' })).toBe('display')
    expect(widgetGlyphKind({ id: 'custom-transformer', category: 'electrical' })).toBe('electrical')
    expect(widgetGlyphKind({ id: 'custom-pump', category: 'equipment' })).toBe('equipment')
    expect(widgetGlyphKind({ id: 'custom-note', category: 'annotation' })).toBe('annotation')
    expect(widgetGlyphKind({ id: 'custom-button', category: 'control' })).toBe('control')
    expect(widgetGlyphKind({ id: 'custom-unknown', category: 'mystery' })).toBe('generic')

    expect(renderToStaticMarkup(<WidgetGlyph manifest={{ id: 'custom-meter', category: 'display' }} />))
      .toContain('data-glyph="display"')
    const control = renderToStaticMarkup(<WidgetGlyph manifest={{ id: 'custom-button', category: 'control' }} />)
    expect(control).toContain('data-glyph="control"')
    // 操作控制兜底图标同样有可辨识几何，不是空方框。
    expect(shapeCount(control)).toBeGreaterThanOrEqual(2)
    const generic = renderToStaticMarkup(<WidgetGlyph manifest={{ id: 'custom-unknown', category: 'mystery' }} />)
    expect(generic).toContain('data-glyph="generic"')
    // 兜底图标同样有可辨识的几何，不是空方框。
    expect(shapeCount(generic)).toBeGreaterThanOrEqual(2)
  })

  it('renders a compact grid with 24px glyphs and short names for all widgets', () => {
    const markup = renderToStaticMarkup(<WidgetLibrary onAdd={noop} />)
    expect(markup.match(/class="hmi-library__item"/g)).toHaveLength(BUILTIN_GLYPHS.length)
    expect(markup.match(/width="24" height="24"/g)).toHaveLength(BUILTIN_GLYPHS.length)
    // 可见名称使用短名，完整名称与型号仍在 title/aria-label 中，搜索与拖拽载荷不变。
    for (const manifest of widgetManifests.values()) {
      const short = widgetShortName(manifest)
      expect(short.length).toBeGreaterThan(0)
      expect(short.length).toBeLessThanOrEqual(6)
      expect(short).not.toContain('（')
      expect(markup).toContain(`>${short}</span>`)
      expect(markup).toContain(`aria-label="${manifest.name}（${manifest.id}）"`)
    }
    for (const short of ['断路器', '变压器', '状态灯', '设备图', '文本', '同期表', '扭矩转速']) {
      expect(markup).toContain(`>${short}</span>`)
    }
  })

  it('falls back to the full manifest name for unknown custom widgets', () => {
    expect(widgetShortName({ id: 'custom-meter', name: '自定义仪表' })).toBe('自定义仪表')
    expect(widgetShortName({ id: 'constructor', name: '构造器' })).toBe('构造器')
  })

  it('cannot be hijacked by inherited object properties', () => {
    // 自定义清单里的 `constructor` / `__proto__` 不能命中原型属性。
    for (const id of ['constructor', '__proto__', 'toString']) {
      expect(widgetGlyphKind({ id, category: 'constructor' })).toBe('generic')
    }
    const markup = renderToStaticMarkup(<WidgetGlyph manifest={{ id: 'constructor', category: '__proto__' }} />)
    expect(markup).toContain('data-glyph="generic"')
  })
})
