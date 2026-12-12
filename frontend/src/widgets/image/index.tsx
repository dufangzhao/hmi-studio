import { useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { getAssetUrl } from '../../services/apiClient'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

const fits = ['contain', 'cover'] as const

function safeAssetUrl(src: string): string | undefined {
  try {
    return getAssetUrl(src)
  } catch {
    // 绝对 URL、`..`、反斜杠等路径由既有资源校验统一拒绝，不在这里放宽。
    return undefined
  }
}

/**
 * 静态图片：品牌 LOGO、铭牌照与贴图统一入口，零端口/零拓扑/零点位。
 *
 * 只接受工程 `assets/` 下的相对路径，经 `getAssetUrl` 做越界与外部 URL 校验；
 * 未配置、路径非法或加载失败均退化为占位框，不发起任何写操作。
 */
export default function Image({ props, mode }: WidgetRenderProps) {
  const src = text(props, 'src')
  const title = text(props, 'title')
  const subtitle = text(props, 'subtitle')
  const alt = text(props, 'alt') || title || '图片'
  const fit = oneOf(props, 'fit', fits, 'contain')
  const opacity = Math.min(1, Math.max(0, numberValue(props, 'opacity', 1)))
  const darkBacking = booleanValue(props, 'darkBacking', true)
  const style = readStyle(props)
  const [failed, setFailed] = useState<string | null>(null)
  const url = src ? safeAssetUrl(src) : undefined
  const showImage = url !== undefined && failed !== url
  const state = !src ? 'empty' : url === undefined ? 'invalid' : failed === url ? 'failed' : 'ready'
  const accent = toneColor(style.tone) ?? 'var(--hmi-border)'
  const placeholder = state === 'empty' ? '未选择图片' : state === 'invalid' ? '图片路径无效' : '图片加载失败'

  return (
    <div
      className="hmi-widget hmi-image"
      data-state={state}
      data-fit={fit}
      data-dark-backing={darkBacking}
      data-run={mode === 'run'}
      {...styleData(style)}
      style={{ borderColor: accent }}
      title={subtitle || title || alt}
      aria-label={title ? `${title}${subtitle ? `，${subtitle}` : ''}` : alt}
    >
      {showImage && url !== undefined
        ? <div className="hmi-image__frame">
            <img
              className="hmi-image__media" src={url} alt={alt} draggable={false}
              style={{ opacity }} onError={() => setFailed(url)}
            />
          </div>
        : <div className="hmi-image__placeholder">
            <svg width={26} height={26} viewBox="0 0 26 26" aria-hidden="true" focusable="false">
              <rect x={3} y={5} width={20} height={16} rx={2} fill="none" stroke="currentColor" strokeWidth={1.5} />
              <circle cx={9} cy={10} r={1.8} fill="none" stroke="currentColor" strokeWidth={1.5} />
              <path d="M4.5 18.5l5-5 3.5 3.5 3.5-4 5 5.5" fill="none" stroke="currentColor" strokeWidth={1.5} />
            </svg>
            <span>{placeholder}</span>
          </div>}

      {(title || subtitle) && (
        <div className="hmi-image__caption">
          {title && <strong>{title}</strong>}
          {subtitle && <span>{subtitle}</span>}
        </div>
      )}
    </div>
  )
}
