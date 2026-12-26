import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { resolveAppearanceColor } from '../../core/appearanceColor'
import { isQualityReliable } from '../../core/quality'
import {
  densityScale, radiusValue, readStyle, resolveWidgetIcon, styleData, toneColor,
} from '../_shared/style'
import { numberValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const weights = ['normal', 'medium', 'bold'] as const
const aligns = ['left', 'center', 'right'] as const
const variants = ['plain', 'badge', 'card'] as const

const weightValue = { normal: 400, medium: 500, bold: 700 } as const

interface BoundTextDisplay {
  text: string
  state: 'ready' | 'unknown'
}

/**
 * 绑定 `value` 后的保守显示规则：
 * 质量可靠且值非空时按类型显示（string 原样、boolean 是/否、有限数字字符串），
 * 缺失、null、非有限数字或质量不可信一律显示 `----` 并标记未知，绝不显示虚假实时文本。
 */
function boundDisplay(runtime: TagRuntimeValue | undefined): BoundTextDisplay {
  if (!runtime || !isQualityReliable(runtime.quality)) {
    return { text: '----', state: 'unknown' }
  }
  const value = runtime.value
  if (value === null || value === undefined) return { text: '----', state: 'unknown' }
  if (typeof value === 'string') return { text: value, state: 'ready' }
  if (typeof value === 'boolean') return { text: value ? '是' : '否', state: 'ready' }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { text: '----', state: 'unknown' }
    return { text: String(value), state: 'ready' }
  }
  return { text: '----', state: 'unknown' }
}

/**
 * 自由文字标注：支持多行、字号/字重/对齐与 plain/badge/card 三种外观。
 *
 * 通用样式（design §2）：`tone` 只染文字装饰层，`density` 调整字号档位，`radius` 覆盖
 * badge/card 圆角；`variant` 已被旧外观语义占用，不参与通用 variant。`icon` 只接受内置
 * 图形名或工程 `assets/` 相对路径，非法资源不渲染图片、也不写入 SVG。
 * 老画面未设置这些属性时保持原有 plain/badge/card 外观与字号。
 *
 * 未绑定 `value` 时完全沿用 `props.text` 与行内编辑标记；绑定后改为只读实时显示，
 * 不再暴露可编辑的 `data-label-key="text"`，避免把采样值当手工字符串改写。
 */
export default function TextLabel({ props, values, mode }: WidgetRenderProps) {
  const bound = Object.hasOwn(values, 'value')
  const runtime = values.value
  const display = bound ? boundDisplay(runtime) : undefined
  const content = display ? display.text : text(props, 'text', '文字标注')
  const legacyVariant = oneOf(props, 'variant', variants, 'plain')
  const baseSize = Math.min(48, Math.max(8, numberValue(props, 'fontSize', 14)))
  const style = readStyle(props)
  const fontSize = Math.max(8, Math.min(56, baseSize * densityScale(style.density)))
  const tone = display?.state === 'unknown'
    ? undefined
    : (resolveAppearanceColor(props.color) ?? toneColor(style.tone))
  const icon = resolveWidgetIcon(props.icon)
  // 默认 md 不覆盖旧 badge(sm)/card(md) 的既有圆角；显式设置其他档位才改写。
  const radius = style.radius === 'md' ? undefined : radiusValue(style.radius)

  return (
    <div
      className="hmi-text-label"
      data-variant={legacyVariant}
      data-edit={mode === 'edit'}
      data-label-key={bound ? undefined : 'text'}
      data-state={display?.state}
      data-quality={bound ? runtime?.quality ?? 'bad' : undefined}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
      {...styleData(style, ['variant'])}
      style={{
        justifyContent: { left: 'flex-start', center: 'center', right: 'flex-end' }[
          oneOf(props, 'align', aligns, 'center')
        ],
        fontSize: `${fontSize}px`,
        fontWeight: weightValue[oneOf(props, 'fontWeight', weights, 'medium')],
        textAlign: oneOf(props, 'align', aligns, 'center'),
        color: tone,
        borderRadius: radius,
      }}
      title={icon.kind === 'invalid' ? `图标资源无效：${icon.value}` : undefined}
    >
      {icon.kind === 'asset' && (
        <img className="hmi-generic-icon" src={icon.url} alt="" draggable={false} />
      )}
      {icon.kind === 'glyph' && (
        <svg className="hmi-generic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          {icon.paths.map((path) => (
            <path key={path} d={path} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
      )}
      {content}
    </div>
  )
}
