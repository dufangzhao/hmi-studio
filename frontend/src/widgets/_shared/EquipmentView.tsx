import { screenTarget } from '../../core/screenTarget'
import { useState } from 'react'
import type { CSSProperties } from 'react'
import type { NodeTopologyState, PortLeadStyle, TagRuntimeValue, WidgetPort } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { getAssetUrl } from '../../services/apiClient'
import { isUnreliable } from './electrical'
import {
  chooseEquipmentLayout, equipmentGutter, equipmentLeadStyle, equipmentLeads, ledToken,
} from './equipmentFigure'
import type { EquipmentOverlay } from './equipmentFigure'
import { labelStyle, overlayLabelKey } from './labelStyle'

export interface EquipmentViewProps {
  width: number
  height: number
  mode: 'run' | 'edit'
  rootClassName: string
  props: Record<string, unknown>
  label: string
  subtitle: string
  src: string
  emptyText: string
  failedText: string
  overlays: readonly EquipmentOverlay[]
  values: Record<string, TagRuntimeValue | undefined>
  topology: NodeTopologyState
  visiblePorts?: readonly WidgetPort[]
  portLeads?: Readonly<Record<string, PortLeadStyle>>
  fault: boolean
  state?: number
  spinning?: boolean
  spinDuration?: number
}

function assetUrl(src: string): string | undefined {
  if (!src) return undefined
  try {
    return getAssetUrl(src)
  } catch {
    return undefined
  }
}

/**
 * 实物图 / 多状态设备图共用的显示层。
 *
 * - 媒体区只负责等比 contain 设备图，读数、状态灯、故障与名称规格在独立说明区；
 * - 说明区默认在底部；竖长图片在宽控件内自动改到右侧，避免说明条把图压得过小；
 * - 外框与节点边界之间保留接线间距，`visiblePorts` 的短引线只画在这段间距内。
 */
export function EquipmentView({
  width, height, mode, rootClassName, props, label, subtitle, src, emptyText, failedText,
  overlays, values, topology, visiblePorts, portLeads, fault, state, spinning, spinDuration,
}: EquipmentViewProps) {
  const url = assetUrl(src)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const [measured, setMeasured] = useState<{ url: string; aspect: number } | null>(null)
  const showImage = url !== undefined && failedUrl !== url
  const aspect = measured && measured.url === url ? measured.aspect : undefined
  const layout = chooseEquipmentLayout(width, height, aspect)
  const gutter = equipmentGutter(width, height)
  // 160×120 是清单缺省尺寸：标签按 11px 排会占掉过多图片高度，
  // 这一档自动收紧到 10px，仍保留完整名称、规格、读数与状态。
  const compact = width < 170 || height < 110
  const leads = equipmentLeads(visiblePorts, width, height, gutter, topology)
  // 外框的直边至少要延伸到最近的接点，避免大圆角把线端截在框外。
  const radiusLimit = leads.reduce((limit, { side, x2, y2 }) => Math.min(limit,
    (side === 'top' || side === 'bottom' ? Math.min(x2, width - x2) : Math.min(y2, height - y2)) - gutter,
  ), Math.min(width, height) / 2)
  const placeholderText = src ? failedText : emptyText
  const clickAction = props.clickAction === 'open-popup' || props.clickAction === 'navigate' ? props.clickAction : 'none'
  const targetPopup = screenTarget(props.targetPopup)
  const targetScreen = screenTarget(props.targetScreen)
  const interactive = mode === 'run' && clickAction !== 'none' &&
    Boolean(clickAction === 'open-popup' ? (targetPopup || targetScreen) : targetScreen)

  function handleActivate() {
    if (!interactive) return
    if (clickAction === 'open-popup') {
      const id = targetPopup || targetScreen
      if (id) window.dispatchEvent(new CustomEvent('hmi:open-popup', { detail: { screenId: id } }))
    } else if (clickAction === 'navigate' && targetScreen) {
      window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: targetScreen } }))
    }
  }

  return (
    <div
      className={rootClassName}
      data-layout={layout}
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-compact={compact ? 'true' : undefined}
      data-fault={fault ? 'true' : undefined}
      data-state={state}
      data-spin={spinning === undefined ? undefined : spinning ? 'true' : 'false'}
      data-interactive={interactive ? 'true' : undefined}
      style={{ '--hmi-equipment-gutter': `${gutter}px`, ...(interactive ? { cursor: 'pointer' } : {}) } as CSSProperties}
      title={subtitle || label}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={interactive ? handleActivate : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleActivate() } } : undefined}
    >
      {leads.length > 0 && (
        <svg
          className="hmi-equipment-leads"
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height="100%"
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
          pointerEvents="none"
        >
          {leads.map((lead) => {
            const style = equipmentLeadStyle(lead.state, mode)
            const matched = portLeads?.[lead.id]
            const leadWidth = matched?.width ?? 2.2
            const leadStroke = matched?.mechanicalStroke ?? style.stroke
            const leadDash = matched?.mechanicalStroke ? undefined : style.dash
            return (
              <g key={lead.id} data-lead={lead.id} data-lead-side={lead.side}>
                <line
                  x1={lead.x1} y1={lead.y1} x2={lead.x2} y2={lead.y2}
                  stroke={leadStroke}
                  strokeWidth={leadWidth}
                  strokeLinecap="round"
                  strokeDasharray={leadDash}
                  strokeOpacity={style.opacity}
                />
                {lead.pad && (
                  <line
                    data-lead-pad={lead.id}
                    x1={lead.pad.x1} y1={lead.pad.y1} x2={lead.pad.x2} y2={lead.pad.y2}
                    stroke={leadStroke}
                    strokeWidth={leadWidth}
                    strokeLinecap="round"
                    strokeDasharray={leadDash}
                    strokeOpacity={style.opacity}
                  />
                )}
              </g>
            )
          })}
        </svg>
      )}

      <div className="hmi-equipment-shell" style={{
        borderRadius: `min(var(--hmi-style-radius, var(--hmi-radius-md)), ${Math.max(0, radiusLimit)}px)`,
      }}>
        <div className="hmi-equipment-media">
          {showImage && url
            ? (
              <img
                className="hmi-equipment-media-image"
                src={url}
                alt={label}
                draggable={false}
                style={spinning && spinDuration !== undefined
                  ? { animationDuration: `${spinDuration.toFixed(2)}s` }
                  : undefined}
                onError={() => setFailedUrl(url)}
                onLoad={(event) => {
                  const image = event.currentTarget
                  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                    setMeasured({ url, aspect: image.naturalWidth / image.naturalHeight })
                  }
                }}
              />
            )
            : (
              <div className="hmi-equipment-placeholder">
                <svg width={24} height={24} viewBox="0 0 28 28" aria-hidden="true" focusable="false">
                  <rect x={4} y={7} width={20} height={16} rx={2} fill="none" stroke="currentColor" strokeWidth={1.5} />
                  <line x1={4} y1={12} x2={24} y2={12} stroke="currentColor" strokeWidth={1.5} />
                  <line x1={11} y1={12} x2={11} y2={23} stroke="currentColor" strokeWidth={1.5} />
                  <line x1={18} y1={7} x2={18} y2={3} stroke="currentColor" strokeWidth={1.5} />
                </svg>
                <span>{placeholderText}</span>
              </div>
            )}
        </div>

        <div className="hmi-equipment-caption">
          {label && <strong
            className="hmi-equipment-name hmi-info-tag"
            data-label-key="label"
            style={labelStyle(props, 'label')}
          >{label}</strong>}
          {fault && <span className="hmi-equipment-fault hmi-info-tag">故障</span>}
          {overlays.map((overlay) => (
            <Readout key={overlay.index} overlay={overlay} values={values} props={props} />
          ))}
          {subtitle && <span
            className="hmi-equipment-subtitle hmi-info-tag"
            data-label-key="subtitle"
            style={labelStyle(props, 'subtitle')}
          >{subtitle}</span>}
        </div>
      </div>
    </div>
  )
}

function Readout({ overlay, values, props }: {
  overlay: EquipmentOverlay
  values: EquipmentViewProps['values']
  props: EquipmentViewProps['props']
}) {
  const runtime = overlay.slot ? values[overlay.slot] : undefined
  const key = overlayLabelKey(overlay.index)

  if (overlay.kind === 'led') {
    const lit = runtime !== undefined && isQualityReliable(runtime.quality) && runtime.value === true
    const unreliable = runtime !== undefined && isUnreliable(runtime)
    return (
      <span
        className="hmi-equipment-led hmi-info-tag"
        data-quality={unreliable ? 'bad' : undefined}
        data-label-key={key}
        style={labelStyle(props, key, { preserveSemantic: unreliable })}
        title={overlay.label || overlay.slot || undefined}
      >
        <i
          className="hmi-equipment-led-dot"
          data-lit={lit ? 'true' : 'false'}
          style={{ background: lit ? ledToken[overlay.color] : 'var(--hmi-deenergized)' }}
        />
        {overlay.label && <span className="hmi-equipment-led-label">{overlay.label}</span>}
      </span>
    )
  }

  if (overlay.kind === 'value') {
    const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
    return (
      <span
        className="hmi-equipment-chip hmi-info-tag"
        data-quality={reliable ? runtime?.quality : 'bad'}
        data-label-key={key}
        style={labelStyle(props, key, { preserveSemantic: !reliable })}
      >
        {overlay.label && <span className="hmi-equipment-chip-label">{overlay.label}</span>}
        {formatTagValue(runtime, { decimals: overlay.decimals ?? 1 })}
        {overlay.unit && <em>{overlay.unit}</em>}
      </span>
    )
  }

  return <span
    className="hmi-equipment-badge hmi-info-tag"
    data-label-key={key}
    style={labelStyle(props, key)}
  >{overlay.label || overlay.slot}</span>
}
