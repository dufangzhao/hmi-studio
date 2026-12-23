import { screenTarget } from '../../core/screenTarget'
import type { WidgetRenderProps } from '../../contracts'
import { booleanValue, oneOf, text } from '../_shared/props'
import { readStyle, resolveWidgetIcon, styleData } from '../_shared/style'
import '../_shared/widgets.css'

const variants = ['tab', 'ghost', 'outline', 'primary'] as const
const openModes = ['screen', 'popup'] as const

/**
 * 画面导航按钮：支持跳转主画面（`hmi:navigate`）或打开业务弹窗（`hmi:open-popup`）。
 */
export default function NavButton({ props, mode, controlCatalog }: WidgetRenderProps) {
  const label = text(props, 'label', '画面导航')
  const openMode = oneOf(props, 'openMode', openModes, 'screen')
  const targetScreen = screenTarget(props.targetScreen)
  const targetPopup = screenTarget(props.targetPopup)
  const targetId = openMode === 'popup' ? (targetPopup || targetScreen) : targetScreen
  const variant = oneOf(props, 'variant', variants, 'tab')
  const active = booleanValue(props, 'active', false)
  const run = mode === 'run'
  const style = readStyle(props)
  const icon = resolveWidgetIcon(props.icon)
  const description = targetId
    ? `${label}，${openMode === 'popup' ? '打开弹窗' : '跳转到'} ${controlCatalog?.screenNames?.get(targetId) ?? targetId}`
    : `${label}，未配置目标`

  function activate() {
    if (!targetId) return
    if (openMode === 'popup') {
      window.dispatchEvent(new CustomEvent('hmi:open-popup', { detail: { screenId: targetId } }))
    } else {
      window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: targetId } }))
    }
  }

  return (
    <div
      className="hmi-widget hmi-nav-button" data-variant={variant} data-active={active} data-run={run}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
      {...styleData(style, ['variant'])}
      role={run ? 'button' : undefined}
      tabIndex={run ? 0 : undefined}
      aria-label={run ? description : undefined}
      aria-disabled={run && !targetId ? 'true' : undefined}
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
