import { describe, expect, it } from 'vitest'
import { applyTheme, themes } from './themes'

const REQUIRED_TOKENS = [
  '--hmi-radius-sm',
  '--hmi-radius-md',
  '--hmi-radius-lg',
  '--hmi-radius-xl',
  '--hmi-radius-pill',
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
  '--hmi-accent',
  '--hmi-accent-soft',
  '--hmi-focus-ring',
  '--hmi-shadow-sm',
  '--hmi-shadow-md',
  '--hmi-shadow-lg',
] as const

const SAFETY_TOKENS = [
  '--hmi-energized',
  '--hmi-deenergized',
  '--hmi-unknown',
  '--hmi-good',
  '--hmi-alarm-high',
  '--hmi-alarm-warn',
  '--hmi-interlock-bg',
] as const

interface FakeRoot {
  dataset: { hmiTheme?: string }
  style: { setProperty: (name: string, value: string) => void }
  values: Map<string, string>
}

function fakeRoot(): FakeRoot {
  const values = new Map<string, string>()
  return {
    dataset: {},
    style: { setProperty: (name, value) => values.set(name, value) },
    values,
  }
}

describe('方案 D 主题 Token', () => {
  it('keeps both built-in themes on exactly the same token names', () => {
    const light = Object.keys(themes['engineering-light']).sort()
    const dark = Object.keys(themes['control-dark']).sort()
    expect(dark).toEqual(light)
    for (const token of [...REQUIRED_TOKENS, ...SAFETY_TOKENS]) {
      expect(light).toContain(token)
    }
  })

  it('defines the shared radius, surface and shadow scale in both themes', () => {
    for (const theme of [themes['engineering-light'], themes['control-dark']]) {
      expect(theme['--hmi-radius-sm']).toBe('6px')
      expect(theme['--hmi-radius-md']).toBe('10px')
      expect(theme['--hmi-radius-lg']).toBe('14px')
      expect(theme['--hmi-radius-xl']).toBe('18px')
      expect(theme['--hmi-radius-pill']).toBe('999px')
      expect(theme['--hmi-shadow-sm']).not.toBe('')
      expect(theme['--hmi-shadow-md']).not.toBe('')
      expect(theme['--hmi-shadow-lg']).not.toBe('')
      expect(theme['--hmi-surface']).not.toBe(theme['--hmi-surface-elevated'])
    }
  })

  it('keeps industrial safety semantics separate from the decorative accent', () => {
    const light = themes['engineering-light']
    const dark = themes['control-dark']
    // 安全语义色保持既有取值，装饰强调色不得复用它们。
    expect(light['--hmi-energized']).toBe('#CF2420')
    expect(dark['--hmi-energized']).toBe('#F45044')
    expect(light['--hmi-alarm-high']).toBe('#B91C1C')
    expect(dark['--hmi-alarm-high']).toBe('#F87171')
    for (const theme of [light, dark]) {
      expect(theme['--hmi-accent']).not.toBe(theme['--hmi-energized'])
      expect(theme['--hmi-accent']).not.toBe(theme['--hmi-alarm-high'])
      expect(theme['--hmi-accent']).not.toBe(theme['--hmi-good'])
    }
  })

  it('writes the theme id and every token, applying explicit overrides', () => {
    const root = fakeRoot()
    applyTheme('control-dark', { '--hmi-accent': '#123456' }, root as unknown as HTMLElement)
    expect(root.dataset.hmiTheme).toBe('control-dark')
    expect(root.values.get('--hmi-accent')).toBe('#123456')
    expect(root.values.get('--hmi-bg-canvas')).toBe(themes['control-dark']['--hmi-bg-canvas'])
    expect(root.values.size).toBe(Object.keys(themes['control-dark']).length)

    // 切回明亮时所有 Token 都被覆盖，不残留暗色值。
    applyTheme('engineering-light', {}, root as unknown as HTMLElement)
    expect(root.dataset.hmiTheme).toBe('engineering-light')
    expect(root.values.get('--hmi-accent')).toBe(themes['engineering-light']['--hmi-accent'])
    expect(root.values.get('--hmi-bg-canvas')).toBe(themes['engineering-light']['--hmi-bg-canvas'])
    expect(root.values.size).toBe(Object.keys(themes['engineering-light']).length)
  })
})
