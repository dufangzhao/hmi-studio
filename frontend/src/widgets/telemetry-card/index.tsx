import type { CSSProperties } from 'react'
import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { evaluateChannelGate, type ChannelGateSpec } from '../../core/channelGate'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { booleanValue, text } from '../_shared/props'
import './telemetry-card.css'

export interface TelemetryCardRowConfig {
  key: string
  label: string
  unit?: string
  decimals?: number
  format?: 'decimal' | 'integer' | 'hex'
  valueTone?: 'auto' | 'good' | 'accent' | 'warn' | 'alarm'
  warnHigh?: number
  alarmHigh?: number
  warnLow?: number
  alarmLow?: number
}

/**
 * 监测卡默认行配置：消除 manifest 默认第 2 行（电压）沿用 `alarm` 导致的误红；
 * 仅在新建节点或节点未显式保存 `props.rows` 时使用，用户显式选择的色调完全保留。
 */
export const DEFAULT_TELEMETRY_CARD_ROWS: readonly TelemetryCardRowConfig[] = [
  { key: 'row1', label: '电流', unit: 'A', decimals: 1, format: 'decimal', valueTone: 'good' },
  { key: 'row2', label: '电压', unit: 'V', decimals: 1, format: 'decimal', valueTone: 'auto' },
  { key: 'row3', label: '有功功率', unit: 'kW', decimals: 1, format: 'decimal', valueTone: 'accent' },
]

export function telemetryCardDefaultRows(): TelemetryCardRowConfig[] {
  return DEFAULT_TELEMETRY_CARD_ROWS.map((row) => ({ ...row }))
}

function parseRows(raw: unknown): TelemetryCardRowConfig[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      key: typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `row${idx + 1}`,
      label: typeof item.label === 'string' ? item.label : `参数 ${idx + 1}`,
      unit: typeof item.unit === 'string' ? item.unit : '',
      decimals: typeof item.decimals === 'number' && Number.isInteger(item.decimals) && item.decimals >= 0 && item.decimals <= 100
        ? item.decimals : 1,
      format: item.format === 'integer' || item.format === 'hex' ? item.format : 'decimal',
      valueTone: item.valueTone === 'good' || item.valueTone === 'accent' || item.valueTone === 'warn' || item.valueTone === 'alarm'
        ? item.valueTone
        : 'auto',
      warnHigh: typeof item.warnHigh === 'number' && Number.isFinite(item.warnHigh) ? item.warnHigh : undefined,
      alarmHigh: typeof item.alarmHigh === 'number' && Number.isFinite(item.alarmHigh) ? item.alarmHigh : undefined,
      warnLow: typeof item.warnLow === 'number' && Number.isFinite(item.warnLow) ? item.warnLow : undefined,
      alarmLow: typeof item.alarmLow === 'number' && Number.isFinite(item.alarmLow) ? item.alarmLow : undefined,
    }))
}

export function formatCellReading(
  runtime: TagRuntimeValue | undefined,
  options: { decimals?: number; format?: 'decimal' | 'integer' | 'hex' },
): string {
  if (!runtime || !isQualityReliable(runtime.quality)) return '----'
  const val = runtime.value
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (options.format === 'hex') {
      const hex = Math.trunc(val >>> 0).toString(16).toUpperCase()
      return hex.length < 2 ? hex.padStart(2, '0') : hex
    }
    if (options.format === 'integer') return String(Math.round(val))
    return formatTagValue(runtime, { decimals: options.decimals ?? 1 })
  }
  return formatTagValue(runtime, { decimals: options.decimals ?? 1 })
}

export function resolveReadingTone(
  runtime: TagRuntimeValue | undefined,
  row: Pick<TelemetryCardRowConfig, 'valueTone' | 'warnHigh' | 'alarmHigh' | 'warnLow' | 'alarmLow'>,
): string {
  if (!runtime || !isQualityReliable(runtime.quality)) return 'auto'
  const val = runtime.value
  if (typeof val === 'number' && Number.isFinite(val)) {
    if ((row.alarmHigh !== undefined && val >= row.alarmHigh) || (row.alarmLow !== undefined && val <= row.alarmLow)) {
      return 'alarm'
    }
    if ((row.warnHigh !== undefined && val >= row.warnHigh) || (row.warnLow !== undefined && val <= row.warnLow)) {
      return 'warn'
    }
  }
  return row.valueTone ?? 'auto'
}

export default function TelemetryCard({ props, values, tagBindings, mode }: WidgetRenderProps) {
  const title = text(props, 'title', '多参量监测')
  const subtitle = text(props, 'subtitle')
  const compact = booleanValue(props, 'compact', true)
  const inactiveText = text(props, 'inactiveText', '未切入')
  const conflictText = text(props, 'conflictText', '通道冲突')
  const columns = String(props.columns) === '2' ? 2 : 1
  const rows = parseRows(props.rows)

  const gateBound = Boolean(tagBindings?.activeGate) || Object.hasOwn(values, 'activeGate')
  const conflictBound = Boolean(tagBindings?.conflict) || Object.hasOwn(values, 'conflict')
  const peerBound = Boolean(tagBindings?.exclusivePeer) || Object.hasOwn(values, 'exclusivePeer')
  const anyGateControl = gateBound || conflictBound || peerBound

  const { state: gateState, masked, badge: gateBadge } = evaluateChannelGate({
    gateBound,
    conflictBound,
    peerBound,
    activeGateValue: values.activeGate,
    conflictValue: values.conflict,
    peerValue: values.exclusivePeer,
    activeGateTag: tagBindings?.activeGate,
    conflictTag: tagBindings?.conflict,
    exclusivePeerTag: tagBindings?.exclusivePeer,
    inactiveText,
    conflictText,
  })

  const readings = rows.map(row => {
    const sample = values[row.key]
    const boundTagId = tagBindings?.[row.key] ?? sample?.id
    const reliable = !masked && sample !== undefined && sample.id === boundTagId && isQualityReliable(sample.quality) &&
      sample.value != null && (typeof sample.value !== 'number' || Number.isFinite(sample.value))
    return { row, boundTagId, runtime: reliable ? sample : undefined }
  })
  const missing = !masked && mode === 'run' ? readings.filter(r => r.boundTagId && !r.runtime) : []

  function openTrend(tagId: string | undefined) {
    if (mode !== 'run' || masked || !tagId) return
    const gate: ChannelGateSpec | undefined = anyGateControl
      ? {
          ...(tagBindings?.activeGate ? { activeGateTag: tagBindings.activeGate } : {}),
          ...(tagBindings?.conflict ? { conflictTag: tagBindings.conflict } : {}),
          ...(tagBindings?.exclusivePeer ? { exclusivePeerTag: tagBindings.exclusivePeer } : {}),
          inactiveText,
          conflictText,
        }
      : undefined
    window.dispatchEvent(new CustomEvent('hmi:open-trend', { detail: gate ? { tagId, gate } : { tagId } }))
  }

  return (
    <div
      className="hmi-widget hmi-telemetry-card"
      data-compact={compact}
      data-incomplete={missing.length > 0 || undefined}
      data-gate={gateState !== 'none' ? gateState : undefined}
    >
      {(title || subtitle || gateBadge) && (
        <div className="hmi-telemetry-card-header">
          <span className="hmi-telemetry-card-title">{title}</span>
          {subtitle && <span className="hmi-telemetry-card-subtitle">{subtitle}</span>}
          {gateBadge && (
            <span className="hmi-telemetry-card-gate" data-tone={gateBadge.tone}>
              {gateBadge.text}
            </span>
          )}
          {missing.length > 0 && (
            <span className="hmi-telemetry-card-missing" title={missing.map(r => r.row.label).join('、')}>
              {missing.length} 项未知
            </span>
          )}
        </div>
      )}
      <div
        className="hmi-telemetry-card-body"
        style={{ '--card-cols': columns, '--card-lines': Math.max(1, Math.ceil(rows.length / columns)) } as CSSProperties}
      >
        {rows.length === 0 ? (
          <div className="hmi-telemetry-card-empty">未配置监测行</div>
        ) : readings.map(({ row, boundTagId, runtime }, index) => {
          const display = masked ? '—' : formatCellReading(runtime, row)
          const tone = masked ? 'auto' : resolveReadingTone(runtime, row)
          const clickable = mode === 'run' && !masked && Boolean(boundTagId)
          return (
            <div
              key={row.key}
              className="hmi-telemetry-card-row"
              data-divider={index + columns < readings.length || undefined}
              data-clickable={clickable}
              data-masked={masked || undefined}
              role={clickable ? 'button' : undefined}
              tabIndex={clickable ? 0 : undefined}
              title={
                masked
                  ? `${row.label}（${gateBadge?.text ?? '已屏蔽'}）`
                  : runtime ? `${row.label} · ${boundTagId}` : boundTagId ? `${row.label} · ${boundTagId}（数据未知）` : '未绑定测点'
              }
              data-missing={!masked && mode === 'run' && !!boundTagId && !runtime || undefined}
              onClick={clickable ? () => openTrend(boundTagId) : undefined}
            >
              <span className="hmi-telemetry-card-label">{row.label}</span>
              <span
                className="hmi-telemetry-card-reading"
                data-unit={row.unit}
                data-tone={tone}
                data-quality={masked ? 'masked' : (runtime?.quality ?? (values[row.key]?.quality === 'uncertain' ? 'uncertain' : 'bad'))}
              >
                <span>{display}</span>
                {row.unit && <span className="hmi-telemetry-card-unit">{row.unit}</span>}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
