import type { WidgetRenderProps } from '../../contracts'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, resolveWidgetIcon, styleData } from '../_shared/style'
import '../_shared/widgets.css'

const variants = ['tab', 'ghost', 'primary'] as const

/**
 * 画面导航按钮。
 *
 * 运行态通过 `hmi:navigate` 自定义事件请求壳层切换画面；保存中、脏草稿确认
 * 与只读校验全部复用 `App.tsx` 既有 `switchScreen`，控件不直接改画面状态。
 * 编辑态仅渲染静态外观，不派发事件。
 */
export default function NavButton({ props, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '画面导航')
  const targetScreen = text(props, 'targetScreen')
  const variant = oneOf(props, 'variant', variants, 'tab')
  const active = booleanValue(props, 'active', false)
  const run = mode === 'run'
  const style = readStyle(props)
  const icon = resolveWidgetIcon(props.icon)
  const description = targetScreen
    ? `${label}，跳转到 ${targetScreen}`
    : `${label}，未配置目标画面`

  function activate() {
    if (!targetScreen) return
    window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: targetScreen } }))
  }

  return (
    <div
      className="hmi-widget hmi-nav-button" data-variant={variant} data-active={active} data-run={run}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
      {...styleData(style, ['variant'])}
      role={run ? 'button' : undefined}
      tabIndex={run ? 0 : undefined}
      aria-label={run ? description : undefined}
      aria-disabled={run && !targetScreen ? 'true' : undefined}
      onClick={run ? activate : undefined}
      onKeyDown={run
        ? (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            activate()
          }
        : undefined}
    >
      {icon.kind === 'asset' && <img className="hmi-generic-icon" src={icon.url} alt="" draggable={false} />}
      {icon.kind === 'glyph' && (
        <svg className="hmi-generic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          {icon.paths.map((path) => (
            <path key={path} d={path} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </svg>
      )}
      <span className="hmi-nav-button-text">{label}</span>
    </div>
  )
}
