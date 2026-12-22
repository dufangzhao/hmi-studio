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
  '--hmi-font-mono': "'Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', ui-monospace, monospace",
}

const light = {
  /* 画布与壳层：纯净白底 + 清晰中性描边，不堆叠厚重灰底 */
  '--hmi-bg-shell': '#F8FAFC',
  '--hmi-bg-canvas': '#FFFFFF',
  '--hmi-grid-dot': '#CBD5E1',
  '--hmi-canvas-ring': '#CBD5E1',
  /* 表面层级 */
  '--hmi-surface': '#FFFFFF',
  '--hmi-surface-elevated': '#FAFBFD',
  '--hmi-surface-muted': '#F4F6F8',
  '--hmi-surface-alpha': 'rgba(255, 255, 255, 0.96)',
  /* 描边与文字 */
  '--hmi-border': '#CBD5E1',
  '--hmi-border-strong': '#94A3B8',
  '--hmi-text-primary': '#111827',
  '--hmi-text-muted': '#475569',
  '--hmi-text-inverse': '#FFFFFF',
  /* 强调色（公共外观，不参与安全状态判定） */
  '--hmi-accent': '#4F46E5',
  '--hmi-accent-soft': '#EEF2FF',
  '--hmi-focus-ring': 'rgba(79, 70, 229, 0.20)',
  /* 工业安全语义色：保持既有语义与足够对比 */
  '--hmi-energized': '#CF2420',
  '--hmi-deenergized': '#5B6B7F',
  '--hmi-unknown': '#B45309',
  '--hmi-good': '#15803D',
  '--hmi-alarm-high': '#B91C1C',
  '--hmi-alarm-warn': '#C2410C',
  '--hmi-interlock-bg': '#FEE2E2',
  /* 层次与浮层 */
  '--hmi-backdrop': 'rgba(15, 23, 42, 0.32)',
  '--hmi-shadow-sm': '0 1px 4px rgba(15, 23, 42, 0.05)',
  '--hmi-shadow-md': '0 8px 24px rgba(15, 23, 42, 0.09)',
  '--hmi-shadow-lg': '0 18px 42px rgba(15, 23, 42, 0.14)',
  '--hmi-scrollbar': '#CBD5E1',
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
