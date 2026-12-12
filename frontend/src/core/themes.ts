import type { BuiltInThemeId } from '../contracts'

/**
 * 方案 D（融合版）主题 Token。
 *
 * 明亮 `engineering-light` 与暗色 `control-dark` 共用同一组 Token 名，
 * 由 `applyTheme` 整体写入 `<html>`，换肤时不会残留上一套主题的值。
 * 颜色只服务于「公共外观 + 安全语义」两类角色：
 * - 表面/描边/文字/强调色来自定稿预览 D 的同一角色；
 * - 带电、失电、未知、告警、联锁保持既有工业安全语义，不随装饰色变化。
 */
const foundation = {
  '--hmi-radius-sm': '6px',
  '--hmi-radius-md': '10px',
  '--hmi-radius-lg': '14px',
  '--hmi-radius-xl': '18px',
  '--hmi-radius-pill': '999px',
  '--hmi-font-sans': "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', system-ui, -apple-system, sans-serif",
  '--hmi-font-mono': "'Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Courier New', ui-monospace, monospace",
}

const light = {
  /* 画布与壳层 */
  '--hmi-bg-shell': '#EEF1F8',
  '--hmi-bg-canvas': '#F4F6FB',
  '--hmi-grid-dot': '#D8DFEC',
  '--hmi-canvas-ring': 'rgba(255, 255, 255, 0.92)',
  /* 表面层级 */
  '--hmi-surface': '#FFFFFF',
  '--hmi-surface-elevated': '#F6F7FB',
  '--hmi-surface-muted': '#F1F3F9',
  '--hmi-surface-alpha': 'rgba(255, 255, 255, 0.92)',
  /* 描边与文字 */
  '--hmi-border': '#E4E8F1',
  '--hmi-border-strong': '#D3DAE7',
  '--hmi-text-primary': '#171B2B',
  '--hmi-text-muted': '#5D6579',
  '--hmi-text-inverse': '#FFFFFF',
  /* 强调色（公共外观，不参与安全状态判定） */
  '--hmi-accent': '#4F46E5',
  '--hmi-accent-soft': '#EEF0FF',
  '--hmi-focus-ring': 'rgba(79, 70, 229, 0.22)',
  /* 工业安全语义色：保持既有语义与足够对比 */
  '--hmi-energized': '#CF2420',
  '--hmi-deenergized': '#5B6B7F',
  '--hmi-unknown': '#B45309',
  '--hmi-good': '#15803D',
  '--hmi-alarm-high': '#B91C1C',
  '--hmi-alarm-warn': '#C2410C',
  '--hmi-interlock-bg': '#FEE2E2',
  /* 层次与浮层 */
  '--hmi-backdrop': 'rgba(15, 23, 42, 0.35)',
  '--hmi-shadow-sm': '0 2px 8px rgba(24, 34, 70, 0.06)',
  '--hmi-shadow-md': '0 10px 30px rgba(24, 34, 70, 0.10)',
  '--hmi-shadow-lg': '0 20px 48px rgba(24, 34, 70, 0.16)',
  '--hmi-scrollbar': '#D6D9E6',
}

const dark: Record<keyof typeof light, string> = {
  /* 画布与壳层 */
  '--hmi-bg-shell': '#080E19',
  '--hmi-bg-canvas': '#0B1220',
  '--hmi-grid-dot': 'rgba(148, 163, 184, 0.20)',
  '--hmi-canvas-ring': 'rgba(148, 163, 184, 0.12)',
  /* 表面层级 */
  '--hmi-surface': '#121A2B',
  '--hmi-surface-elevated': '#162034',
  '--hmi-surface-muted': 'rgba(2, 6, 23, 0.50)',
  '--hmi-surface-alpha': 'rgba(22, 32, 52, 0.82)',
  /* 描边与文字 */
  '--hmi-border': 'rgba(148, 163, 184, 0.16)',
  '--hmi-border-strong': 'rgba(148, 163, 184, 0.30)',
  '--hmi-text-primary': '#E2E8F0',
  '--hmi-text-muted': '#94A3B8',
  '--hmi-text-inverse': '#04121F',
  /* 强调色（公共外观，不参与安全状态判定） */
  '--hmi-accent': '#38BDF8',
  '--hmi-accent-soft': 'rgba(56, 189, 248, 0.12)',
  '--hmi-focus-ring': 'rgba(56, 189, 248, 0.30)',
  /* 工业安全语义色：保持既有语义与足够对比 */
  '--hmi-energized': '#F45044',
  '--hmi-deenergized': '#7E90A8',
  '--hmi-unknown': '#F59E0B',
  '--hmi-good': '#22C55E',
  '--hmi-alarm-high': '#F87171',
  '--hmi-alarm-warn': '#FB923C',
  '--hmi-interlock-bg': '#45141A',
  /* 层次与浮层 */
  '--hmi-backdrop': 'rgba(2, 6, 23, 0.65)',
  '--hmi-shadow-sm': '0 2px 10px rgba(2, 6, 23, 0.45)',
  '--hmi-shadow-md': '0 14px 34px rgba(2, 6, 23, 0.55)',
  '--hmi-shadow-lg': '0 22px 50px rgba(2, 6, 23, 0.65)',
  '--hmi-scrollbar': '#33415C',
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
