import { IconFit, IconZoomIn, IconZoomOut } from './icons'

export interface ZoomBarProps {
  zoomLabel: string
  variant?: 'run' | 'embed'
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomToFit: () => void
}

/** 运行态左下角轻量缩放浮条；嵌入态改为悬停画布才淡入的极简浮条。 */
export function ZoomBar({ zoomLabel, variant = 'run', onZoomIn, onZoomOut, onZoomToFit }: ZoomBarProps) {
  return (
    <div className="hmi-zoombar" data-variant={variant} role="group" aria-label="画布缩放">
      <button type="button" className="hmi-icon-btn" onClick={onZoomOut} title="缩小" aria-label="缩小">
        <IconZoomOut size={14} />
      </button>
      <span className="hmi-zoombar__value tabular-nums" title="当前缩放">{zoomLabel}</span>
      <button type="button" className="hmi-icon-btn" onClick={onZoomIn} title="放大" aria-label="放大">
        <IconZoomIn size={14} />
      </button>
      <button type="button" className="hmi-icon-btn" onClick={onZoomToFit} title="适配画面" aria-label="适配画面">
        <IconFit size={14} />
      </button>
    </div>
  )
}
