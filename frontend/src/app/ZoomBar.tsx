import { Tooltip } from '../components/Tooltip'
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
      <Tooltip content="缩小">
        <button type="button" className="hmi-icon-btn" onClick={onZoomOut} aria-label="缩小">
          <IconZoomOut size={14} />
        </button>
      </Tooltip>
      <Tooltip content="当前缩放"><span className="hmi-zoombar__value tabular-nums">{zoomLabel}</span></Tooltip>
      <Tooltip content="放大">
        <button type="button" className="hmi-icon-btn" onClick={onZoomIn} aria-label="放大">
          <IconZoomIn size={14} />
        </button>
      </Tooltip>
      <Tooltip content="适配画面">
        <button type="button" className="hmi-icon-btn" onClick={onZoomToFit} aria-label="适配画面">
          <IconFit size={14} />
        </button>
      </Tooltip>
    </div>
  )
}
