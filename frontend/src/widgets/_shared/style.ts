import type {
  WidgetLabelPosition, WidgetManifest, WidgetProp, WidgetStyleDensity, WidgetStyleRadius,
  WidgetStyleTone, WidgetStyleVariant,
} from '../../contracts'
import { getAssetUrl } from '../../services/apiClient'
import { oneOf } from './props'
import type { Props } from './props'

/**
 * 通用样式契约 v1（design §2）。
 *
 * **唯一能力来源**：Manifest 的 `style` + 既有 `propsSchema`。本模块把两者解析成
 * 属性面板、实际渲染、生成文档与后端 CLI 共用的能力集合：
 * - 整个 `style` 块缺省：旧控件按「四个颜色/形状维度全部支持」处理，属性面板补齐默认值。
 * - 显式 `style`：只声明列出的维度，未列出的维度不支持（不再回退为全部）。
 * - 同名旧属性优先：控件自有 `variant`（如 text-label 的 plain/badge/card）保留原有语义，
 *   不参与通用 variant，避免老画面被改写。
 * - 控件同义枚举若本身就是通用取值（如自有 `variant: solid/soft`），它的 options 就是属性
 *   面板实际可设置域；`style` 只能进一步收窄，不能反向扩大成「全部支持」。
 * - `showLabel` / `labelPosition` 以控件已有的同义属性为准；`icon` 必须显式声明，
 *   防止用装饰图标覆盖带电、开关、报警等安全状态。
 *
 * 实例取值仍写进节点 `props`，由现有 Schema、属性面板与 CLI 校验；本模块只负责把值
 * 收窄成稳定枚举并映射到主题 Token。
 */
export const STYLE_TONES = ['auto', 'neutral', 'accent', 'warning', 'alarm', 'success'] as const
export const STYLE_VARIANTS = ['solid', 'soft', 'outline', 'ghost'] as const
export const STYLE_DENSITIES = ['compact', 'normal', 'large'] as const
export const STYLE_RADII = ['none', 'sm', 'md', 'lg', 'pill'] as const
export const LABEL_POSITIONS = ['top', 'bottom', 'left', 'right', 'inside'] as const

export type StyleDimension = 'tone' | 'variant' | 'density' | 'radius'
export type StyleKey = StyleDimension | 'showLabel' | 'labelPosition' | 'icon'

const DIMENSION_VALUES = {
  tone: STYLE_TONES,
  variant: STYLE_VARIANTS,
  density: STYLE_DENSITIES,
  radius: STYLE_RADII,
} as const

const DIMENSION_DEFAULT: Record<StyleDimension, string> = {
  tone: 'auto',
  variant: 'solid',
  density: 'normal',
  radius: 'md',
}

const DIMENSION_TITLE: Record<StyleDimension, string> = {
  tone: '语义色调',
  variant: '填充风格',
  density: '密度',
  radius: '圆角',
}

export interface WidgetStyleValues {
  tone: WidgetStyleTone
  variant: WidgetStyleVariant
  density: WidgetStyleDensity
  radius: WidgetStyleRadius
}

export function readStyle(props: Props): WidgetStyleValues {
  return {
    tone: oneOf(props, 'tone', STYLE_TONES, 'auto'),
    variant: oneOf(props, 'variant', STYLE_VARIANTS, 'solid'),
    density: oneOf(props, 'density', STYLE_DENSITIES, 'normal'),
    radius: oneOf(props, 'radius', STYLE_RADII, 'md'),
  }
}

/** 把样式值落到 `data-*`；`except` 用于控件自有同名属性（如 text-label.variant）。 */
export function styleData(style: WidgetStyleValues, except: readonly StyleKey[] = []): Record<string, string> {
  const data: Record<string, string> = {
    'data-tone': style.tone,
    'data-variant': style.variant,
    'data-density': style.density,
    'data-radius': style.radius,
  }
  if (except.includes('variant')) delete data['data-variant']
  if (except.includes('tone')) delete data['data-tone']
  if (except.includes('density')) delete data['data-density']
  if (except.includes('radius')) delete data['data-radius']
  return data
}

const TONE_TOKEN: Record<Exclude<WidgetStyleTone, 'auto'>, string> = {
  neutral: 'var(--hmi-text-primary)',
  accent: 'var(--hmi-accent)',
  warning: 'var(--hmi-alarm-warn)',
  alarm: 'var(--hmi-alarm-high)',
  success: 'var(--hmi-good)',
}

/** `auto` 返回 undefined，由控件按遥信/拓扑状态决定颜色；显式色调只覆盖装饰层。 */
export function toneColor(tone: WidgetStyleTone): string | undefined {
  return tone === 'auto' ? undefined : TONE_TOKEN[tone]
}

/** 仅在正常态允许应用装饰色调；报警、故障、带电或数据未知时必须让位给安全语义色。 */
export function normalToneColor(tone: WidgetStyleTone, isNormal: boolean): string | undefined {
  return isNormal ? toneColor(tone) : undefined
}

const RADIUS_TOKEN: Record<WidgetStyleRadius, string> = {
  none: '0',
  sm: 'var(--hmi-radius-sm)',
  md: 'var(--hmi-radius-md)',
  lg: 'var(--hmi-radius-lg)',
  pill: '999px',
}

export function radiusValue(radius: WidgetStyleRadius): string {
  return RADIUS_TOKEN[radius]
}

const DENSITY_SCALE: Record<WidgetStyleDensity, number> = {
  compact: 0.86,
  normal: 1,
  large: 1.16,
}

export function densityScale(density: WidgetStyleDensity): number {
  return DENSITY_SCALE[density]
}

/** 符号表面填充：solid 保持原表面色，outline/ghost 不铺底，soft 用抬升表面。 */
export function bodyFill(variant: WidgetStyleVariant): string {
  switch (variant) {
    case 'soft': return 'color-mix(in srgb, var(--hmi-surface-elevated) 72%, var(--hmi-surface))'
    case 'outline': return 'none'
    case 'ghost': return 'transparent'
    default: return 'var(--hmi-surface)'
  }
}

export interface ResolvedWidgetStyle {
  /** 四个颜色/形状维度的可用取值；空数组表示该维度不暴露。 */
  tone: readonly WidgetStyleTone[]
  variant: readonly WidgetStyleVariant[]
  density: readonly WidgetStyleDensity[]
  radius: readonly WidgetStyleRadius[]
  showLabel: boolean
  labelPosition: readonly WidgetLabelPosition[]
  icon: boolean
  /** 控件自有同名属性占用的维度：保留旧语义，不参与通用样式。 */
  native: readonly StyleDimension[]
  /** Manifest 未声明 `style`，四个维度按继承规则全部支持。 */
  inherited: boolean
}

function ownOptions(prop: WidgetProp | undefined): readonly string[] | undefined {
  return prop?.type === 'enum' ? prop.options : undefined
}

/**
 * 解析一个 Manifest 的实际样式能力。属性面板、渲染默认值、文档生成与后端 CLI 都应按
 * 这一份规则取值；任何一处额外的「全部支持」回退都会重新制造设置后无效的字段。
 */
export function resolveWidgetStyle(manifest: Pick<WidgetManifest, 'style' | 'propsSchema'>): ResolvedWidgetStyle {
  const declared = manifest.style
  const result = {
    tone: [] as WidgetStyleTone[],
    variant: [] as WidgetStyleVariant[],
    density: [] as WidgetStyleDensity[],
    radius: [] as WidgetStyleRadius[],
  }
  const native: StyleDimension[] = []
  for (const key of Object.keys(DIMENSION_VALUES) as StyleDimension[]) {
    const generic = DIMENSION_VALUES[key] as readonly string[]
    const own = manifest.propsSchema[key]
    const options = ownOptions(own)
    if (own !== undefined && (options === undefined || !options.every((option) => generic.includes(option)))) {
      native.push(key)
      continue
    }
    // 显式声明时未列出的维度即不支持；整个块缺省才回退为全部。
    const declaredValues = declared ? declared[key] ?? [] : undefined
    // 控件自有的通用枚举决定属性面板的实际域；声明只能收窄，不能再回退成「全部支持」。
    const values = own !== undefined && options !== undefined
      ? (declaredValues ? declaredValues.filter((value) => options.includes(value)) : options)
      : declaredValues ?? generic
    const target = result[key] as string[]
    target.splice(0, target.length, ...values)
  }

  const ownShowLabel = manifest.propsSchema.showLabel
  const showLabel = declared?.showLabel === true || (ownShowLabel !== undefined && ownShowLabel.type === 'boolean')
  const ownPositions = ownOptions(manifest.propsSchema.labelPosition)
  const labelPosition = (ownPositions?.filter((option): option is WidgetLabelPosition =>
    (LABEL_POSITIONS as readonly string[]).includes(option))
    ?? declared?.labelPosition
    ?? []) as readonly WidgetLabelPosition[]
  const icon = declared?.icon === true || manifest.propsSchema.icon !== undefined

  return {
    ...result,
    showLabel,
    labelPosition,
    icon,
    native,
    inherited: declared === undefined,
  }
}

/** 属性面板「通用样式」分区只补 propsSchema 尚未声明的键，避免重复控件。 */
export function styleFormProps(manifest: WidgetManifest): Record<string, WidgetProp> {
  const support = resolveWidgetStyle(manifest)
  const props: Record<string, WidgetProp> = {}
  for (const key of Object.keys(DIMENSION_VALUES) as StyleDimension[]) {
    const options = support[key] as readonly string[]
    if (options.length === 0 || manifest.propsSchema[key] !== undefined) continue
    props[key] = {
      type: 'enum',
      title: DIMENSION_TITLE[key],
      options: [...options],
      default: options.includes(DIMENSION_DEFAULT[key]) ? DIMENSION_DEFAULT[key] : options[0],
    }
  }
  if (support.icon && manifest.propsSchema.icon === undefined) {
    props.icon = {
      type: 'string',
      title: '图标（内置名或 assets/ 路径）',
      default: '',
    }
  }
  return props
}

/** 渲染与属性面板共用的默认值：只给实际支持、且 propsSchema 未声明的键补默认。 */
export function styleDefaults(manifest: WidgetManifest): Record<string, unknown> {
  const support = resolveWidgetStyle(manifest)
  const defaults: Record<string, unknown> = {}
  for (const key of Object.keys(DIMENSION_VALUES) as StyleDimension[]) {
    if (support[key].length === 0 || manifest.propsSchema[key] !== undefined) continue
    defaults[key] = DIMENSION_DEFAULT[key]
  }
  if (support.icon && manifest.propsSchema.icon === undefined) defaults.icon = ''
  return defaults
}

/* ---------- 图标覆盖（非安全状态用途） ---------- */

/**
 * 内置图形白名单。`icon` 只接受这里的名字或 `assets/` 相对路径；
 * 绝对 URL、`..`、反斜杠与未知名字一律拒绝，绝不把外部内容当 SVG 文本注入。
 */
export const BUILTIN_ICONS = {
  power: ['M12 3v8', 'M6.4 6.4a7 7 0 1 0 11.2 0'],
  bolt: ['M13 2 4 14h7l-1 8 10-13h-7z'],
  breaker: ['M4 4h16', 'M12 4v5', 'M12 15v5', 'M8 12l8-3'],
  motor: ['M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'M8 16V8l4 4 4-4v8'],
  fan: ['M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4', 'M12 10c0-5 1-7 3-7 1.5 0 2 2 2 3 0 2-2 3-5 4', 'M14 13c4-2 6-2 7 .5.5 1.5-1 2.5-2.5 2.5-2 0-3.5-2-4.5-3', 'M11 14c-3 3-5 3.5-6.5 1.5C3.5 13.5 5 12 6.5 12c2 0 3.5 1 4.5 2z'],
  warning: ['M12 3 2 20h20z', 'M12 9v5', 'M12 17v.5'],
  alarm: ['M6 17h12l-1.5-3v-4a4.5 4.5 0 0 0-9 0v4z', 'M10 20a2 2 0 0 0 4 0'],
  info: ['M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'M12 11v6', 'M12 8v.5'],
  check: ['M4 12l5 5L20 6'],
  close: ['M5 5l14 14', 'M19 5L5 19'],
  gear: ['M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6', 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3', 'M5 5l2 2', 'M17 17l2 2', 'M19 5l-2 2', 'M7 17l-2 2'],
  clock: ['M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0', 'M12 7v5l3 2'],
  trend: ['M4 18l5-6 4 3 7-9'],
  link: ['M9 15l6-6', 'M8 7l2-2a4 4 0 0 1 6 6l-2 2', 'M16 17l-2 2a4 4 0 0 1-6-6l2-2'],
  water: ['M3 13c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2', 'M3 18c2 0 2-2 4-2s2 2 4 2 2-2 4-2 2 2 4 2'],
  oil: ['M12 3c3 4 5 7 5 10a5 5 0 0 1-10 0c0-3 2-6 5-10z'],
  arrow: ['M4 12h16', 'M13 5l7 7-7 7'],
  sync: ['M4 12a8 8 0 0 1 14-5', 'M20 12a8 8 0 0 1-14 5', 'M18 3v4h-4', 'M6 21v-4h4'],
  home: ['M3 11l9-8 9 8', 'M6 10v10h12V10'],
  settings: ['M4 7h16', 'M4 17h16', 'M9 5v4', 'M15 15v4'],
} as const satisfies Record<string, readonly string[]>

export type BuiltinIconName = keyof typeof BUILTIN_ICONS

export type ResolvedWidgetIcon =
  | { kind: 'empty' }
  | { kind: 'glyph'; name: BuiltinIconName; paths: readonly string[] }
  | { kind: 'asset'; url: string }
  | { kind: 'invalid'; value: string }

/**
 * 解析 `props.icon`：
 * - 空值：使用控件默认图形；
 * - 内置名：返回受信任的内联路径；
 * - `assets/...`：经 `getAssetUrl` 的既有包含性校验后作为 `<img>` 地址；
 * - 其他：拒绝（不渲染图片，也不把字符串写入 SVG）。
 */
export function resolveWidgetIcon(value: unknown): ResolvedWidgetIcon {
  if (typeof value !== 'string') return { kind: 'empty' }
  const icon = value.trim()
  if (icon === '') return { kind: 'empty' }
  if (Object.hasOwn(BUILTIN_ICONS, icon)) {
    const name = icon as BuiltinIconName
    return { kind: 'glyph', name, paths: BUILTIN_ICONS[name] }
  }
  if (!icon.startsWith('assets/')) return { kind: 'invalid', value: icon }
  try {
    return { kind: 'asset', url: getAssetUrl(icon) }
  } catch {
    return { kind: 'invalid', value: icon }
  }
}
