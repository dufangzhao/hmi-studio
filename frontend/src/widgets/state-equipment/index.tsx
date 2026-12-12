import { useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { getAssetUrl } from '../../services/apiClient'
import { booleanValue, numberValue, text } from '../_shared/props'
import '../_shared/widgets.css'

const MAX_DURATION = 30
const MIN_DURATION = 0.2

function assetUrl(src: string): string | undefined {
  try {
    return getAssetUrl(src)
  } catch {
    return undefined
  }
}

/**
 * 多状态设备图：按 `state` 切换 `src0..src3`，越界或空值回退 `src0`。
 *
 * `spin=true` 时用 `spinSpeed / speed` 计算旋转周期，转速为 0、缺失或质量异常时停转；
 * 图片加载失败退化为 `fallbackText` 占位，保留设备位号与副标题。
 */
export default function StateEquipment({ props, values }: WidgetRenderProps) {
  const label = text(props, 'label', '变频器')
  const subtitle = text(props, 'subtitle')
  const fallbackText = text(props, 'fallbackText', '设备图缺失')
  const spin = booleanValue(props, 'spin', false)
  const spinSpeed = numberValue(props, 'spinSpeed', 1.2)

  const state = values.state
  const reliable = state !== undefined && isQualityReliable(state.quality)
  const requested = reliable && typeof state.value === 'number' && Number.isFinite(state.value)
    ? Math.trunc(state.value)
    : 0
  const sources = [0, 1, 2, 3].map((index) => text(props, `src${index}`))
  const bounded = requested >= 0 && requested < sources.length ? requested : 0
  const src = sources[bounded] || sources[0]

  const [failed, setFailed] = useState<string | null>(null)
  const url = src ? assetUrl(src) : undefined
  const showImage = url !== undefined && failed !== url

  const speed = values.speed
  const speedValue = speed !== undefined && isQualityReliable(speed.quality) &&
    typeof speed.value === 'number' && Number.isFinite(speed.value) && speed.value > 0
    ? speed.value
    : undefined
  const spinning = spin && spinSpeed > 0 && speedValue !== undefined
  const duration = spinning && speedValue !== undefined
    ? Math.min(MAX_DURATION, Math.max(MIN_DURATION, spinSpeed / speedValue))
    : undefined

  return (
    <div
      className="hmi-widget hmi-state-equipment" data-spin={spinning} data-state={bounded}
      title={subtitle || label}
    >
      {showImage
        ? <div
            className="hmi-state-equipment-frame"
            style={duration !== undefined ? { animationDuration: `${duration.toFixed(2)}s` } : undefined}
          >
            <img
              className="hmi-state-equipment-media" src={url} alt={label} draggable={false}
              onError={() => setFailed(url)}
            />
          </div>
        : <div className="hmi-equipment-placeholder hmi-state-equipment-placeholder">
            <svg width={28} height={28} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
              <rect x={4} y={7} width={20} height={16} rx={2} fill="none" stroke="currentColor" strokeWidth={1.5} />
              <line x1={4} y1={12} x2={24} y2={12} stroke="currentColor" strokeWidth={1.5} />
              <line x1={11} y1={12} x2={11} y2={23} stroke="currentColor" strokeWidth={1.5} />
              <line x1={18} y1={7} x2={18} y2={3} stroke="currentColor" strokeWidth={1.5} />
            </svg>
            <span>{fallbackText || '设备图缺失'}</span>
          </div>}

      {(label || subtitle) && <div className="hmi-equipment-caption">
        {label && <strong>{label}</strong>}
        {subtitle && <span>{subtitle}</span>}
      </div>}
    </div>
  )
}
