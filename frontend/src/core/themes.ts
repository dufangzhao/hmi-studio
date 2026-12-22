import type { BuiltInThemeId } from '../contracts'

/**
 * 安全状态色独立于装饰色，两套主题共用字体和圆角。
 * 明亮 `engineering-light` 与暗色 `control-dark` 共用同一组 Token 名，
 * 由 `applyTheme` 整体写入 `<html>`，换肤时不会残留上一套主题的值。
 */
const foundation = {
  '--hmi-radius-sm': '6px',
  '--hmi-radius-md': '10px',
  '--hmi-radius-lg': '14px',
  '--hmi-radius-xl': '18px',
  '--hmi-radius-pill': '999px',
  '--hmi-font-sans': "'Inter', 'Plus Jakarta Sans', 'MiSans', 'PingFang SC', 'HarmonyOS Sans SC', 'Microsoft YaHei UI', 'Noto Sans SC', system-ui, -apple-system, sans-serif",
  '--hmi-font-mono': "'JetBrains Mono', 'Cascadia Mono', 'Consolas', 'MiSans', 'PingFang SC', 'Microsoft YaHei UI', 'Noto Sans SC', ui-monospace, monospace",
}

const light = {
  /* 画布与壳层：纯净中性雾白 + 纯白表面 + 极淡中性细线 */
  '--hmi-bg-shell': '#F5F5F5',
  '--hmi-bg-canvas': '#FFFFFF',
  '--hmi-grid-dot': 'rgba(17, 17, 17, 0.14)',
  '--hmi-canvas-ring': 'rgba(17, 17, 17, 0.08)',
  /* 表面层级 */
  '--hmi-surface': '#FFFFFF',
  '--hmi-surface-elevated': '#F7F7F7',
  '--hmi-surface-muted': '#EFEFEF',
  '--hmi-surface-alpha': 'rgba(255, 255, 255, 0.96)',
  /* 描边与文字 */
  '--hmi-border': 'rgba(17, 17, 17, 0.09)',
  '--hmi-border-strong': 'rgba(17, 17, 17, 0.17)',
  '--hmi-text-primary': '#171717',
  '--hmi-text-muted': '#525252',
  '--hmi-text-inverse': '#FFFFFF',
  /* 强调色（公共外观，不参与安全状态判定） */
  '--hmi-accent': '#2563EB',
  '--hmi-accent-soft': 'rgba(37, 99, 235, 0.09)',
  '--hmi-focus-ring': 'rgba(37, 99, 235, 0.20)',
  /* 工业安全语义色：保持既有语义与足够对比 */
  '--hmi-energized': '#CF2420',
  '--hmi-deenergized': '#5B6B7F',
  '--hmi-unknown': '#B45309',
  '--hmi-good': '#15803D',
  '--hmi-alarm-high': '#B91C1C',
  '--hmi-alarm-warn': '#C2410C',
  '--hmi-interlock-bg': '#FEE2E2',
  /* 层次与浮层 */
  '--hmi-backdrop': 'rgba(17, 17, 17, 0.36)',
  '--hmi-shadow-sm': '0 1px 2px rgba(0, 0, 0, 0.05)',
  '--hmi-shadow-md': '0 6px 20px rgba(0, 0, 0, 0.08)',
  '--hmi-shadow-lg': '0 16px 40px rgba(0, 0, 0, 0.12)',
  '--hmi-scrollbar': 'rgba(17, 17, 17, 0.18)',
}

const dark: Record<keyof typeof light, string> = {
  /* 画布与壳层：纯中性炭黑，零蓝紫偏色 */
  '--hmi-bg-shell': '#0A0A0A',
  '--hmi-bg-canvas': '#101010',
  '--hmi-grid-dot': 'rgba(255, 255, 255, 0.12)',
  '--hmi-canvas-ring': 'rgba(255, 255, 255, 0.07)',
  /* 表面层级 */
  '--hmi-surface': '#161616',
  '--hmi-surface-elevated': '#1F1F1F',
  '--hmi-surface-muted': '#121212',
  '--hmi-surface-alpha': 'rgba(22, 22, 22, 0.96)',
  /* 描边与文字 */
  '--hmi-border': 'rgba(255, 255, 255, 0.08)',
  '--hmi-border-strong': 'rgba(255, 255, 255, 0.16)',
  '--hmi-text-primary': '#F5F5F5',
  '--hmi-text-muted': '#A3A3A3',
  '--hmi-text-inverse': '#FFFFFF',
  /* 强调色（公共外观，不参与安全状态判定） */
  '--hmi-accent': '#3B82F6',
  '--hmi-accent-soft': 'rgba(59, 130, 246, 0.15)',
  '--hmi-focus-ring': 'rgba(59, 130, 246, 0.30)',
  /* 工业安全语义色：保持既有语义与足够对比 */
  '--hmi-energized': '#F45044',
  '--hmi-deenergized': '#7E90A8',
  '--hmi-unknown': '#F59E0B',
  '--hmi-good': '#22C55E',
  '--hmi-alarm-high': '#F87171',
  '--hmi-alarm-warn': '#FB923C',
  '--hmi-interlock-bg': '#45141A',
  /* 层次与浮层 */
  '--hmi-backdrop': 'rgba(0, 0, 0, 0.64)',
  '--hmi-shadow-sm': '0 1px 3px rgba(0, 0, 0, 0.32)',
  '--hmi-shadow-md': '0 8px 24px rgba(0, 0, 0, 0.44)',
  '--hmi-shadow-lg': '0 20px 48px rgba(0, 0, 0, 0.56)',
  '--hmi-scrollbar': 'rgba(255, 255, 255, 0.18)',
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
