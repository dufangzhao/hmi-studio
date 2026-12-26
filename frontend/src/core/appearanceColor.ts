import type { AppearanceColor, AppearanceColorPreset } from '../contracts'

export interface AppearanceColorOption {
  readonly value: AppearanceColorPreset
  readonly label: string
  /** 对应的主题 CSS 变量（`auto` 为空，表示跟随拓扑/状态自动着色）。 */
  readonly cssVar?: string
  /** 仅用于原生 `<input type="color">` 初始回显的基准色。 */
  readonly previewHex: string
}

/**
 * 工程外观颜色预设（连线与控件共用）：
 * - 预设全部绑定主题 CSS Token，自动适配明亮工程与暗色中控两套主题；
 * - 自定义色仅接受严格 6 位 `#RRGGBB`，杜绝任意 CSS 文本注入；
 * - 运行态遇到失电、故障、告警或未知质量时，组件与连线仍优先让位给工业安全语义色。
 */
export const APPEARANCE_COLOR_PRESETS: readonly AppearanceColorOption[] = [
  { value: 'auto', label: '自动跟随', previewHex: '#CF2420' },
  { value: 'energized', label: '带电红', cssVar: 'var(--hmi-energized)', previewHex: '#CF2420' },
  { value: 'accent', label: '工程蓝', cssVar: 'var(--hmi-accent)', previewHex: '#2563EB' },
  { value: 'good', label: '正常绿', cssVar: 'var(--hmi-good)', previewHex: '#15803D' },
  { value: 'warning', label: '琥珀黄', cssVar: 'var(--hmi-unknown)', previewHex: '#B45309' },
  { value: 'deenergized', label: '失电灰蓝', cssVar: 'var(--hmi-deenergized)', previewHex: '#5B6B7F' },
  { value: 'neutral', label: '中性灰', cssVar: 'var(--hmi-text-muted)', previewHex: '#525252' },
]

const PRESET_MAP = new Map<string, AppearanceColorOption>(
  APPEARANCE_COLOR_PRESETS.map((item) => [item.value, item]),
)

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/

export function isHexAppearanceColor(value: unknown): value is `#${string}` {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
}

/**
 * 规范化待写入 JSON 的颜色取值：
 * `'auto'`、空字符串或非法值返回 `undefined`（落盘省略，保持默认与最小 diff）。
 */
export function normalizeAppearanceColor(value: unknown): AppearanceColor | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'auto') return undefined
  if (PRESET_MAP.has(trimmed)) return trimmed as AppearanceColorPreset
  if (HEX_COLOR_RE.test(trimmed)) return trimmed.toUpperCase() as `#${string}`
  return undefined
}

/**
 * 解析为可直接用于 SVG `stroke` / CSS 变量的安全颜色值。
 * 未配置、`'auto'` 或非法值返回 `undefined`。
 */
export function resolveAppearanceColor(value: unknown): string | undefined {
  const normalized = normalizeAppearanceColor(value)
  if (!normalized) return undefined
  const preset = PRESET_MAP.get(normalized)
  return preset ? preset.cssVar : normalized
}

export function widgetAppearanceVars(color: string | undefined, electrical: boolean): Record<string, string> {
  if (!color) return {}
  const vars: Record<string, string> = { '--hmi-appearance-color': color }
  // “带电红”直接继承主题色，避免 CSS 变量引用自身后失效。
  if (electrical && color !== 'var(--hmi-energized)') vars['--hmi-energized'] = color
  return vars
}

export function appearanceColorLabel(value: unknown): string {
  const normalized = normalizeAppearanceColor(value)
  if (!normalized) return '自动跟随'
  return PRESET_MAP.get(normalized)?.label ?? normalized
}

/** 给原生 `<input type="color">` 提供的 `#RRGGBB` 初始值。 */
export function appearanceColorPickerHex(value: unknown): string {
  const normalized = normalizeAppearanceColor(value)
  if (!normalized) return '#CF2420'
  if (HEX_COLOR_RE.test(normalized)) return normalized.toLowerCase()
  return (PRESET_MAP.get(normalized)?.previewHex ?? '#CF2420').toLowerCase()
}
