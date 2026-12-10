import { useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { getAssetUrl } from '../../services/apiClient'
import { isUnreliable } from '../_shared/electrical'
import { oneOf, records, text } from '../_shared/props'
import type { Props } from '../_shared/props'
import '../_shared/widgets.css'

const overlayKinds = ['led', 'value', 'badge'] as const
const ledColors = ['good', 'alarm', 'warn', 'accent'] as const

const ledToken = {
  good: 'var(--hmi-good)',
  alarm: 'var(--hmi-alarm-high)',
  warn: 'var(--hmi-alarm-warn)',
  accent: 'var(--hmi-accent)',
} as const

/**
 * 通用实物图容器：透明底设备图 + 相对坐标叠加层（LED / 数值胶囊 / 徽标）。
 * 未配置图片、路径非法或加载失败时退化为工业设备占位框，不影响画面其余部分。
 */
export default function EquipmentImage({ props, values }: WidgetRenderProps) {
  const src = text(props, 'src')
  const label = text(props, 'label', '设备')
  const subtitle = text(props, 'subtitle')
  // 质量异常时不把「故障」当成确定结论，避免操作员据坏质量误判停机。
  const fault = values.fault !== undefined && isQualityReliable(values.fault.quality) && values.fault.value === true
  const [failed, setFailed] = useState<string | null>(null)
  const url = src ? assetUrl(src) : undefined
  const showImage = url !== undefined && failed !== url

  return (
    <div className="hmi-equipment-image" data-fault={fault} title={subtitle || label}>
      {showImage
        ? <img
            className="hmi-equipment-image-media" src={url} alt={label} draggable={false}
            onError={() => setFailed(url)}
          />
        : <div className="hmi-equipment-placeholder">
            <svg width={28} height={28} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
              <rect x={4} y={7} width={20} height={16} rx={2} fill="none" stroke="currentColor" strokeWidth={1.5} />
              <line x1={4} y1={12} x2={24} y2={12} stroke="currentColor" strokeWidth={1.5} />
              <line x1={11} y1={12} x2={11} y2={23} stroke="currentColor" strokeWidth={1.5} />
              <line x1={18} y1={7} x2={18} y2={3} stroke="currentColor" strokeWidth={1.5} />
            </svg>
            <span>{src ? '设备图加载失败' : '未绑定设备图'}</span>
          </div>}

      {records(props, 'overlays').map((overlay, index) => (
        <Overlay key={index} overlay={overlay} values={values} />
      ))}

      {(label || subtitle) && <div className="hmi-equipment-caption">
        {label && <strong>{label}</strong>}
        {subtitle && <span>{subtitle}</span>}
      </div>}
      {fault && <span className="hmi-equipment-fault">故障</span>}
    </div>
  )
}

function assetUrl(src: string): string | undefined {
  try {
    return getAssetUrl(src)
  } catch {
    return undefined
  }
}

function Overlay({ overlay, values }: {
  overlay: Props
  values: WidgetRenderProps['values']
}) {
  const x = ratio(overlay.x)
  const y = ratio(overlay.y)
  const slot = typeof overlay.slot === 'string' ? overlay.slot : ''
  const runtime = slot ? values[slot] : undefined
  const kind = oneOf(overlay, 'kind', overlayKinds, 'badge')
  const caption = text(overlay, 'label')

  if (kind === 'led') {
    const lit = runtime !== undefined && isQualityReliable(runtime.quality) && runtime.value === true
    return <span className="hmi-overlay" style={{ left: `${x}%`, top: `${y}%` }}>
      <span
        className="hmi-overlay-led"
        style={runtime !== undefined && isUnreliable(runtime)
          ? { border: '1.5px dashed var(--hmi-unknown)' }
          : { background: lit ? ledToken[oneOf(overlay, 'color', ledColors, 'good')] : 'var(--hmi-deenergized)' }}
      />
      {caption && <span className="hmi-overlay-badge">{caption}</span>}
    </span>
  }

  if (kind === 'value') {
    const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
    return <span className="hmi-overlay" style={{ left: `${x}%`, top: `${y}%` }}>
      <span className="hmi-overlay-chip" data-quality={reliable ? runtime?.quality : 'bad'}>
        {formatTagValue(runtime, { decimals: typeof overlay.decimals === 'number' ? overlay.decimals : 1 })}
        {text(overlay, 'unit') && <em>{text(overlay, 'unit')}</em>}
      </span>
    </span>
  }

  return <span className="hmi-overlay" style={{ left: `${x}%`, top: `${y}%` }}>
    <span className="hmi-overlay-badge">{caption || slot}</span>
  </span>
}

function ratio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 50
  return Math.min(100, Math.max(0, value * 100))
}
