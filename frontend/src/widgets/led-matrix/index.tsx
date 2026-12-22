import type { CSSProperties } from 'react'
import type { TagDataType, WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { useTagsMapUnitsVerified } from '../../core/tagCatalogFreshness'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import './led-matrix.css'

export interface LedMatrixItem {
  key: string
  label: string
  onTone?: 'alarm' | 'good' | 'warn' | 'accent' | 'off' | 'muted'
  offTone?: 'alarm' | 'good' | 'warn' | 'accent' | 'off' | 'muted'
  invert?: boolean
  bit?: number
}

const tones = ['alarm', 'good', 'warn', 'accent', 'off'] as const
export type LedTone = (typeof tones)[number]

/** 兼容旧版 UI 写入的 `muted` 与运行态标准的 `off`，统一归一化为 `off`。 */
export function normalizeLedTone(value: unknown, fallback: LedTone): LedTone {
  if (value === 'muted') return 'off'
  return typeof value === 'string' && (tones as readonly string[]).includes(value) ? (value as LedTone) : fallback
}

function parseItems(raw: unknown): LedMatrixItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      key: typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `led${idx + 1}`,
      label: typeof item.label === 'string' ? item.label : `信号 ${idx + 1}`,
      onTone: normalizeLedTone(item.onTone, 'alarm'),
      offTone: normalizeLedTone(item.offTone, 'good'),
      invert: Boolean(item.invert),
      bit: item.bit == null || (typeof item.bit === 'string' && !item.bit.trim())
        ? undefined : typeof item.bit === 'number' ? item.bit : NaN,
    }))
}

/** Read the configured bit in the tag's declared width, including signed two's complement words. */
export function readLampBit(value: unknown, bit: number, type?: TagDataType): boolean | undefined {
  if (type !== 'uint16' && type !== 'int16' && type !== 'uint32' && type !== 'int32') return undefined
  const width = type.endsWith('16') ? 16 : 32
  if (!Number.isInteger(bit) || bit < 0 || bit >= width || typeof value !== 'number' || !Number.isInteger(value))
    return undefined
  const min = type.startsWith('u') ? 0 : -(2 ** (width - 1))
  if (value < min || value >= min + 2 ** width) return undefined
  return ((value >>> bit) & 1) === 1
}

export default function LedMatrix({ props, values, tagsMap, tagBindings }: WidgetRenderProps) {
  const verified = useTagsMapUnitsVerified(tagsMap)
  const title = text(props, 'title')
  const cols = Math.max(1, Math.min(6, Math.round(numberValue(props, 'columns', 2))))
  const labelPosition = oneOf(props, 'labelPosition', ['right', 'left'] as const, 'right')
  const compact = booleanValue(props, 'compact', true)
  const items = parseItems(props.items)
  const words = new Map<string, { bits: number; value: number }>()
  const lamps = items.map(item => {
    const runtime = values[item.key]
    const id = tagBindings ? tagBindings[item.key] : runtime?.id
    const tag = id ? tagsMap?.get(id) : undefined
    const value = runtime && isQualityReliable(runtime.quality) ? runtime.value : undefined
    let rawOn: boolean | undefined
    if (item.bit === undefined) {
      rawOn = typeof value === 'boolean' ? value :
        typeof value === 'number' && Number.isFinite(value) ? value !== 0 : undefined
    } else if (verified && id && runtime?.id === id && tag?.id === id && tag.access !== 'wo') {
      rawOn = readLampBit(value, item.bit, tag.dataType)
      if (rawOn !== undefined && typeof value === 'number') {
        const bits = (words.get(id)?.bits ?? 0) | (1 << item.bit)
        words.set(id, { bits, value: tag.dataType.endsWith('16') ? value & 0xffff : value })
      }
    }
    const active = rawOn === undefined ? undefined : item.invert ? !rawOn : rawOn
    return { item, active }
  })
  const unmapped = [...words.values()].some(({ value, bits }) => (value & ~bits) !== 0)

  return (
    <div className="hmi-widget hmi-led-matrix" data-compact={compact} data-label-pos={labelPosition}>
      {(title || unmapped) && <div className="hmi-led-matrix-title">{title}
        {unmapped && <strong className="hmi-led-matrix-unmapped">有未映射的置位信号</strong>}
      </div>}
      <div className="hmi-led-matrix-grid" style={{ '--led-cols': cols } as CSSProperties}>
        {lamps.map(({ item, active }) => {
          const reliable = active !== undefined
          const tone = reliable ? (active ? (item.onTone ?? 'alarm') : (item.offTone ?? 'good')) : 'unknown'
          return (
            <div
              key={item.key}
              className="hmi-led-matrix-item"
              data-unknown={!reliable || undefined}
              data-bit={Number.isInteger(item.bit) ? item.bit : undefined}
              data-alarm={active && tone === 'alarm' || undefined}
              title={`${item.label}${item.bit === undefined ? '' : ' · 位 ' + item.bit} · ${reliable ? (active ? '动作' : '正常') : '信号或位号无效'}`}
            >
              <span
                className="hmi-led-matrix-lamp"
                data-tone={tone}
                data-unknown={!reliable}
                aria-label={reliable ? `${item.label} ${active ? '亮' : '灭'}` : `${item.label} 未知`}
              >
                {!reliable ? '?' : null}
              </span>
              <span className="hmi-led-matrix-label">{item.label}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
