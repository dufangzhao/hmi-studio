import type { WidgetRenderProps } from '../../contracts'
import {
  densityScale, radiusValue, readStyle, resolveWidgetIcon, styleData, toneColor,
} from '../_shared/style'
import { numberValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const weights = ['normal', 'medium', 'bold'] as const
const aligns = ['left', 'center', 'right'] as const
const variants = ['plain', 'badge', 'card'] as const

const weightValue = { normal: 400, medium: 500, bold: 700 } as const

/**
 * 自由文字标注：支持多行、字号/字重/对齐与 plain/badge/card 三种外观。
 *
 * 通用样式（design §2）：`tone` 只染文字装饰层，`density` 调整字号档位，`radius` 覆盖
 * badge/card 圆角；`variant` 已被旧外观语义占用，不参与通用 variant。`icon` 只接受内置
 * 图形名或工程 `assets/` 相对路径，非法资源不渲染图片、也不写入 SVG。
 * 老画面未设置这些属性时保持原有 plain/badge/card 外观与字号。
 */
export default function TextLabel({ props, mode }: WidgetRenderProps) {
  const content = text(props, 'text', '文字标注')
  const legacyVariant = oneOf(props, 'variant', variants, 'plain')
  const baseSize = Math.min(48, Math.max(8, numberValue(props, 'fontSize', 14)))
  const style = readStyle(props)
  const fontSize = Math.max(8, Math.min(56, baseSize * densityScale(style.density)))
  const tone = toneColor(style.tone)
  const icon = resolveWidgetIcon(props.icon)
  // 默认 md 不覆盖旧 badge(sm)/card(md) 的既有圆角；显式设置其他档位才改写。
  const radius = style.radius === 'md' ? undefined : radiusValue(style.radius)

  return (
    <div
      className="hmi-text-label"
      data-variant={legacyVariant}
      data-edit={mode === 'edit'}
      data-label-key="text"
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
