import type { WidgetRenderProps } from '../../contracts'
import { resolveAppearanceColor } from '../../core/appearanceColor'
import { booleanValue, text } from '../_shared/props'
import { readStyle, resolveWidgetIcon, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

/**
 * 分组框：标题条 + 圆角边框 + 可选语义色调。
 *
 * 零端口、零拓扑、零点位。运行态不拦截画布指针，避免遮住内部控件；
 * 编辑态仍可正常选中与调整。`icon` 只作为装饰标题图标，不影响内部控件。
 */
export default function GroupFrame({ props, mode }: WidgetRenderProps) {
  const title = text(props, 'title', '分组标题')
  const subtitle = text(props, 'subtitle')
  const showTitle = booleanValue(props, 'showTitle', true)
  const style = readStyle(props)
  const custom = resolveAppearanceColor(props.color)
  const accent = custom ?? toneColor(style.tone) ?? 'var(--hmi-border)'
  const titleColor = custom ?? toneColor(style.tone) ?? 'var(--hmi-text-primary)'
  const icon = resolveWidgetIcon(props.icon)

  return (
    <div
      className="hmi-widget hmi-group-frame"
      data-run={mode === 'run'}
      data-empty-title={!showTitle}
      data-icon-state={icon.kind === 'invalid' ? 'invalid' : icon.kind === 'empty' ? undefined : icon.kind}
      {...styleData(style)}
      style={{ borderColor: accent }}
      aria-label={showTitle ? `${title}${subtitle ? `，${subtitle}` : ''}` : '分组框'}
    >
      {showTitle && (
        <header className="hmi-group-frame__head" style={{ borderBottomColor: accent }}>
          {icon.kind === 'asset' && <img className="hmi-generic-icon" src={icon.url} alt="" draggable={false} />}
          {icon.kind === 'glyph' && (
            <svg className="hmi-generic-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              {icon.paths.map((path) => (
                <path key={path} d={path} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
              ))}
            </svg>
          )}
          <strong className="hmi-group-frame__title" style={{ color: titleColor }}>{title}</strong>
          {subtitle && <span className="hmi-group-frame__subtitle">{subtitle}</span>}
        </header>
      )}
      <div className="hmi-group-frame__body" />
    </div>
  )
}
