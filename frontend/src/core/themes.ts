import type { BuiltInThemeId } from '../contracts'

const foundation = {
  '--hmi-radius-sm': '3px',
  '--hmi-radius-md': '6px',
  '--hmi-radius-lg': '8px',
  '--hmi-font-sans': "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', system-ui, -apple-system, sans-serif",
  '--hmi-font-mono': "'Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Courier New', ui-monospace, monospace",
}

const light = {
  '--hmi-bg-shell': '#E6EEF5',
  '--hmi-bg-canvas': '#EDF4FA',
  '--hmi-grid-dot': '#C3D3E2',
  '--hmi-surface': '#FFFFFF',
  '--hmi-surface-elevated': '#F6F9FC',
  '--hmi-border': '#C6D4E1',
  '--hmi-text-primary': '#0F172A',
  '--hmi-text-muted': '#475569',
  '--hmi-energized': '#CF2420',
  '--hmi-deenergized': '#5B6B7F',
  '--hmi-unknown': '#B45309',
  '--hmi-good': '#15803D',
  '--hmi-alarm-high': '#B91C1C',
  '--hmi-alarm-warn': '#C2410C',
  '--hmi-interlock-bg': '#FEE2E2',
  '--hmi-accent': '#1D6FA5',
  '--hmi-text-inverse': '#FFFFFF',
  '--hmi-surface-alpha': 'rgba(255, 255, 255, 0.90)',
  '--hmi-backdrop': 'rgba(15, 23, 42, 0.35)',
  '--hmi-shadow-sm': '0 1px 2px rgba(15, 23, 42, 0.08)',
  '--hmi-shadow-md': '0 8px 24px rgba(15, 23, 42, 0.16)',
}

const dark: Record<keyof typeof light, string> = {
  '--hmi-bg-shell': '#0B1018',
  '--hmi-bg-canvas': '#111824',
  '--hmi-grid-dot': '#243247',
  '--hmi-surface': '#172131',
  '--hmi-surface-elevated': '#1F2C40',
  '--hmi-border': '#2D3E57',
  '--hmi-text-primary': '#E6EDF6',
  '--hmi-text-muted': '#90A2B9',
  '--hmi-energized': '#F45044',
  '--hmi-deenergized': '#7E90A8',
  '--hmi-unknown': '#F59E0B',
  '--hmi-good': '#22C55E',
  '--hmi-alarm-high': '#F87171',
  '--hmi-alarm-warn': '#FB923C',
  '--hmi-interlock-bg': '#45141A',
  '--hmi-accent': '#38BDF8',
  '--hmi-text-inverse': '#0B1018',
  '--hmi-surface-alpha': 'rgba(23, 33, 49, 0.90)',
  '--hmi-backdrop': 'rgba(4, 8, 15, 0.60)',
  '--hmi-shadow-sm': '0 1px 3px rgba(0, 0, 0, 0.40)',
  '--hmi-shadow-md': '0 10px 28px rgba(0, 0, 0, 0.55)',
}

export const themes = {
  'engineering-light': { ...foundation, ...light },
  'control-dark': { ...foundation, ...dark },
}
export type HmiThemeToken = keyof (typeof themes)['engineering-light']

export function applyTheme(
  themeId: BuiltInThemeId,
  overrides: Partial<Record<HmiThemeToken, string>> = {},
  root = document.documentElement,
): void {
  root.dataset.hmiTheme = themeId
  for (const [token, value] of Object.entries(themes[themeId])) {
    root.style.setProperty(token, overrides[token as HmiThemeToken] ?? value)
  }
}
