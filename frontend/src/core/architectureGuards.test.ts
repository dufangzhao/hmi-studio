import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as apiClientModule from '../services/apiClient'
import { normalToneColor, resolveWidgetStyle } from '../widgets/_shared/style'
import { themes, type HmiThemeToken } from './themes'
import { getWidgetComponent, widgetManifests } from './widgetRegistry'

const SAFETY_TOKENS_LIGHT: Record<string, string> = {
  '--hmi-energized': '#CF2420',
  '--hmi-deenergized': '#5B6B7F',
  '--hmi-unknown': '#B45309',
  '--hmi-good': '#15803D',
  '--hmi-alarm-high': '#B91C1C',
  '--hmi-alarm-warn': '#C2410C',
  '--hmi-interlock-bg': '#FEE2E2',
}

const SAFETY_TOKENS_DARK: Record<string, string> = {
  '--hmi-energized': '#F45044',
  '--hmi-deenergized': '#7E90A8',
  '--hmi-unknown': '#F59E0B',
  '--hmi-good': '#22C55E',
  '--hmi-alarm-high': '#F87171',
  '--hmi-alarm-warn': '#FB923C',
  '--hmi-interlock-bg': '#45141A',
}

const EXPECTED_RADII: Record<string, string> = {
  '--hmi-radius-sm': '6px',
  '--hmi-radius-md': '10px',
  '--hmi-radius-lg': '14px',
  '--hmi-radius-xl': '18px',
  '--hmi-radius-pill': '999px',
}

const NEUTRAL_SURFACE_TOKENS: HmiThemeToken[] = [
  '--hmi-bg-shell',
  '--hmi-bg-canvas',
  '--hmi-grid-dot',
  '--hmi-canvas-ring',
  '--hmi-surface',
  '--hmi-surface-elevated',
  '--hmi-surface-muted',
  '--hmi-surface-alpha',
  '--hmi-border',
  '--hmi-border-strong',
  '--hmi-text-primary',
  '--hmi-text-muted',
  '--hmi-text-inverse',
  '--hmi-backdrop',
  '--hmi-scrollbar',
]

function parseRgb(value: string): [number, number, number] {
  const hex = value.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = parseInt(hex[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const rgba = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i)
  if (rgba) return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])]
  throw new Error(`Unsupported color token format: ${value}`)
}

describe('architecture & theme contract guards', () => {
  it('passes static repository architecture check script', () => {
    const script = resolve(process.cwd(), 'scripts/check-architecture.mjs')
    const out = execFileSync(process.execPath, [script], { encoding: 'utf8' })
    expect(out).toContain('Architecture guard check passed.')
  })

  it('keeps identical token keys, 5 fixed radii, and immutable industrial safety colors in both themes', () => {
    const light = themes['engineering-light']
    const dark = themes['control-dark']
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort())
    expect(Object.keys(light)).toHaveLength(35)

    for (const [k, v] of Object.entries(EXPECTED_RADII)) {
      expect(light[k as HmiThemeToken]).toBe(v)
      expect(dark[k as HmiThemeToken]).toBe(v)
    }
    for (const [k, v] of Object.entries(SAFETY_TOKENS_LIGHT)) {
      expect(light[k as HmiThemeToken]).toBe(v)
      expect(light['--hmi-accent'].toLowerCase()).not.toBe(v.toLowerCase())
    }
    for (const [k, v] of Object.entries(SAFETY_TOKENS_DARK)) {
      expect(dark[k as HmiThemeToken]).toBe(v)
      expect(dark['--hmi-accent'].toLowerCase()).not.toBe(v.toLowerCase())
    }
  })

  it('enforces pure neutral grayscale (R === G === B) on all chrome/surface tokens in both themes', () => {
    for (const themeId of ['engineering-light', 'control-dark'] as const) {
      for (const token of NEUTRAL_SURFACE_TOKENS) {
        const [r, g, b] = parseRgb(themes[themeId][token])
        expect([r, g, b], `${themeId} ${token}=${themes[themeId][token]}`).toEqual([r, r, r])
      }
    }
  })

  it('includes clean CJK sans-serif fallbacks in --hmi-font-mono', () => {
    const mono = themes['engineering-light']['--hmi-font-mono']
    expect(mono).toContain('Microsoft YaHei UI')
    expect(mono).toContain('PingFang SC')
    expect(mono).toContain('Noto Sans SC')
  })

  it('keeps named exports in apiClient.ts in exact 1:1 parity with apiClient object', () => {
    const { apiClient, ...rest } = apiClientModule
    const exportedFns = Object.entries(rest)
      .filter(([, value]) => typeof value === 'function' && !(value.prototype instanceof Error))
      .map(([name]) => name)
      .sort()
    const clientKeys = Object.keys(apiClient).sort()

    expect(clientKeys).toEqual(exportedFns)
    for (const name of exportedFns) {
      expect(apiClient[name as keyof typeof apiClient]).toBe(rest[name as keyof typeof rest])
    }
  })

  it('prevents decorative style.tone=success from overriding unknown-state border colors on electrical/display widgets', () => {
    expect(normalToneColor('success', true)).toBe('var(--hmi-good)')
    expect(normalToneColor('success', false)).toBeUndefined()
    expect(normalToneColor('auto', true)).toBeUndefined()

    const candidates = [...widgetManifests.values()].filter((manifest) => {
      if (manifest.category !== 'electrical' && manifest.category !== 'display') return false
      if (Object.keys(manifest.tagSlots).length === 0) return false
      return resolveWidgetStyle(manifest).tone.includes('success')
    })
    expect(candidates.length).toBeGreaterThan(0)

    for (const manifest of candidates) {
      const Component = getWidgetComponent(manifest.id)
      const html = renderToStaticMarkup(createElement(Component, {
        nodeId: `guard-${manifest.id}`,
        props: { tone: 'success' },
        values: {},
        topology: { state: 'unknown', ports: {} },
        mode: 'run',
        selected: false,
        onOpenFaceplate: () => {},
        width: manifest.defaultSize.width,
        height: manifest.defaultSize.height,
        tagsMap: new Map(),
        tagBindings: {},
      }))
      const rootTag = html.match(/^<[^>]+>/)?.[0] ?? ''
      expect(
        rootTag,
        `widget "${manifest.id}" must not paint root border/color with var(--hmi-good) when tag values are missing/unknown`,
      ).not.toMatch(/border-color\s*:\s*var\(--hmi-good\)/i)
    }
  })
})
