import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ScreenEdge, ScreenJson, ScreenNode } from '../contracts'
import { normalizeAppearanceColor, resolveAppearanceColor, widgetAppearanceVars } from '../core/appearanceColor'
import { getWidgetManifest } from '../core/widgetRegistry'
import GroupFrame from '../widgets/group-frame'
import TextLabel from '../widgets/text-label'
import { Inspector } from './Inspector'

const sampleScreen: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main',
  title: '测试画面',
  revision: 1,
  canvas: { width: 1200, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [],
  edges: [],
}

const sampleEdge: ScreenEdge = {
  id: 'e-1',
  source: { nodeId: 'n1', portId: 'bottom' },
  target: { nodeId: 'n2', portId: 'top' },
  kind: 'cable',
  color: 'accent',
}

const sampleNode: ScreenNode = {
  id: 'n-1',
  widgetId: 'breaker-qf',
  x: 100,
  y: 100,
  width: 56,
  height: 72,
  props: { label: '1QF', color: '#0EA5E9' },
  tagBindings: {},
}

describe('appearance color contract and inspector UI', () => {
  it('inherits the theme red without a circular CSS variable and scopes other colors to electrical hosts', () => {
    expect(widgetAppearanceVars(resolveAppearanceColor('energized'), true)).toEqual({
      '--hmi-appearance-color': 'var(--hmi-energized)',
    })
    const blue = resolveAppearanceColor('accent')
    expect(widgetAppearanceVars(blue, true)['--hmi-energized']).toBe('var(--hmi-accent)')
    expect(widgetAppearanceVars(blue, false)).not.toHaveProperty('--hmi-energized')
    expect(widgetAppearanceVars(resolveAppearanceColor('auto'), true)).toEqual({})
  })

  it('normalizes valid presets and 6-digit hex colors while rejecting unsafe strings', () => {
    expect(normalizeAppearanceColor('auto')).toBeUndefined()
    expect(normalizeAppearanceColor('')).toBeUndefined()
    expect(normalizeAppearanceColor('accent')).toBe('accent')
    expect(normalizeAppearanceColor('#0ea5e9')).toBe('#0EA5E9')
    expect(normalizeAppearanceColor('#123')).toBeUndefined()
    expect(normalizeAppearanceColor('red;background:url(x)')).toBeUndefined()
    expect(resolveAppearanceColor('energized')).toBe('var(--hmi-energized)')
    expect(resolveAppearanceColor('#0ea5e9')).toBe('#0EA5E9')
    expect(resolveAppearanceColor('auto')).toBeUndefined()
  })

  it('renders color swatches and custom hex picker in both EdgeInspector and NodeInspector appearance sections', () => {
    const common = {
      screen: sampleScreen,
      revision: 1,
      edges: [sampleEdge],
      tags: [],
      tagsMap: new Map(),
      meta: {},
      onUpdateNode: () => {},
      onUpdateEdge: () => {},
      onBind: () => {},
      onSwap: () => undefined,
      onMetaChange: () => {},
      onNotify: () => {},
    }

    const edgeHtml = renderToStaticMarkup(createElement(Inspector, {
      ...common,
      node: null,
      edge: sampleEdge,
      manifest: null,
    }))
    expect(edgeHtml).toContain('外观')
    expect(edgeHtml).toContain('连线颜色')
    expect(edgeHtml).toContain('工程蓝')
    expect(edgeHtml).toContain('恢复自动')
    expect(edgeHtml).toContain('type="color"')

    const nodeHtml = renderToStaticMarkup(createElement(Inspector, {
      ...common,
      node: sampleNode,
      edge: null,
      manifest: getWidgetManifest('breaker-qf')!,
    }))
    expect(nodeHtml).toContain('外观')
    expect(nodeHtml).toContain('控件颜色')
    expect(nodeHtml).toContain('#0EA5E9')
    expect(nodeHtml).toContain('恢复自动')
    expect(nodeHtml).not.toContain('通用样式')
  })

  it('applies custom appearance color on GroupFrame and TextLabel while yielding on unknown bound values', () => {
    const groupHtml = renderToStaticMarkup(createElement(GroupFrame, {
      nodeId: 'gf-1',
      props: { title: '测试柜', color: '#0EA5E9' },
      values: {},
      topology: { state: 'unknown', ports: {} },
      mode: 'run',
      selected: false,
      onOpenFaceplate: () => {},
      width: 240,
      height: 160,
      tagsMap: new Map(),
      tagBindings: {},
    }))
    expect(groupHtml).toContain('border-color:#0EA5E9')
    expect(groupHtml).toContain('color:#0EA5E9')

    const staticTextHtml = renderToStaticMarkup(createElement(TextLabel, {
      nodeId: 'txt-1',
      props: { text: 'DC 1500V', color: 'accent' },
      values: {},
      topology: { state: 'unknown', ports: {} },
      mode: 'run',
      selected: false,
      onOpenFaceplate: () => {},
      width: 120,
      height: 30,
      tagsMap: new Map(),
      tagBindings: {},
    }))
    expect(staticTextHtml).toContain('color:var(--hmi-accent)')

    const unknownBoundTextHtml = renderToStaticMarkup(createElement(TextLabel, {
      nodeId: 'txt-2',
      props: { text: '实时值', color: 'good' },
      values: { value: { id: 'T1', value: null, quality: 'bad', tsMs: 0 } },
      topology: { state: 'unknown', ports: {} },
      mode: 'run',
      selected: false,
      onOpenFaceplate: () => {},
      width: 120,
      height: 30,
      tagsMap: new Map(),
      tagBindings: { value: 'T1' },
    }))
    expect(unknownBoundTextHtml).not.toContain('color:var(--hmi-good)')
  })
})
