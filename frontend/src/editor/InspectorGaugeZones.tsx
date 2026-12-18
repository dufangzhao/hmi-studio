import { useEffect, useMemo, useState } from 'react'
import type { WidgetProp } from '../contracts'
import {
  defaultZonesForRange,
  matchesDefaultGaugeZones,
} from '../widgets/analog-gauge/zones'
import type { GaugeZoneEntry, GaugeZoneTone } from '../widgets/analog-gauge/zones'
import { JsonField } from './PropsForm'

const ZONE_TONES: readonly GaugeZoneTone[] = ['good', 'warn', 'alarm']
const ZONE_LABELS: Record<GaugeZoneTone, string> = {
  good: '正常',
  warn: '预警',
  alarm: '告警',
}
const ZONES_SCHEMA: WidgetProp = { type: 'array', title: '彩色分区' }

export interface InspectorGaugeZonesProps {
  value: unknown
  min: number
  max: number
  disabled?: boolean
  onChange: (zones: unknown) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseZoneEntry(value: unknown): GaugeZoneEntry | null {
  if (!isRecord(value)) return null
  const { from, to, color } = value
  if (typeof from !== 'number' || !Number.isFinite(from)) return null
  if (typeof to !== 'number' || !Number.isFinite(to)) return null
  if (typeof color !== 'string' || !(ZONE_TONES as readonly string[]).includes(color)) return null
  // 保留原始对象上的附加字段；允许暂存 to <= from 的编辑中间态，
  // 由行内 data-invalid 提示用户修正，避免编辑一步就退回原始 JSON 并丢失上下文。
  return { ...value, from, to, color: color as GaugeZoneTone } as GaugeZoneEntry
}

function parseZoneList(value: unknown): GaugeZoneEntry[] | null {
  if (!Array.isArray(value)) return null
  const entries: GaugeZoneEntry[] = []
  for (const item of value) {
    const entry = parseZoneEntry(item)
    if (!entry) return null
    entries.push(entry)
  }
  return entries
}

function hasExtraKeys(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  return value.some((item) =>
    isRecord(item) && Object.keys(item).some((key) => key !== 'from' && key !== 'to' && key !== 'color'))
}

/**
 * 指针仪表「量程分区」结构化编辑器。
 *
 * - 缺省或仍是工厂默认三段时，按当前量程展示默认色段（与渲染层判定一致）；
 * - 自定义分区（段数非 3、扩展字段或自定义区间）逐段编辑 from/to/color，并保留原始扩展键；
 * - 数据格式异常时自动切到原始 JSON 兜底，仍可一键按量程重置为默认三段。
 */
export function InspectorGaugeZones({
  value, min, max, disabled = false, onChange,
}: InspectorGaugeZonesProps) {
  const [rawMode, setRawMode] = useState(false)

  const usesDefault = value === undefined || matchesDefaultGaugeZones(value)
  const parsed = useMemo(() => {
    if (usesDefault) return defaultZonesForRange(min, max)
    return parseZoneList(value)
  }, [usesDefault, value, min, max])
  const malformed = value !== undefined && !usesDefault && parsed === null
  const entries = parsed ?? []
  const resetZones = useMemo(() => defaultZonesForRange(min, max), [min, max])
  const custom = value !== undefined && !usesDefault && (entries.length !== 3 || hasExtraKeys(value))
  const showRaw = rawMode || malformed

  function commitEntries(next: readonly GaugeZoneEntry[]) {
    if (!Array.isArray(value) || malformed) {
      onChange(next)
      return
    }
    onChange(next.map((entry, index) => {
      const original = value[index]
      return isRecord(original) ? { ...original, ...entry } : entry
    }))
  }

  function updateEntry(index: number, patch: Partial<GaugeZoneEntry>) {
    if (disabled) return
    commitEntries(entries.map((entry, current) => current === index ? { ...entry, ...patch } : entry))
  }

  function reset() {
    if (disabled || resetZones.length === 0) return
    onChange(resetZones)
    setRawMode(false)
  }

  return (
    <div className="hmi-gauge-zones" role="group" aria-label="量程分区" data-custom={custom || undefined}>
      {malformed && (
        <p className="hmi-gauge-zones__notice" role="alert">
          当前彩色分区数据格式无效，已切换到原始 JSON 编辑；也可点击“按量程重置色段”恢复默认三段式。
        </p>
      )}
      {!showRaw && custom && (
        <p className="hmi-gauge-zones__hint">
          当前为自定义分区（{entries.length} 段），可逐段编辑起始值、结束值与色调，或重置为默认三段式。
        </p>
      )}
      {!showRaw && entries.length === 0 && !malformed && (
        <p className="hmi-gauge-zones__hint">
          当前量程无效或没有有效分区色段，请先修正量程后再重置。
        </p>
      )}
      {!showRaw && entries.length > 0 && (
        <div className="hmi-gauge-zones__rows">
          {entries.map((entry, index) => {
            const invalidRange = !(entry.to > entry.from)
            return (
              <div key={index} className="hmi-gauge-zones__row" data-tone={entry.color} data-invalid={invalidRange || undefined}>
                <span className="hmi-gauge-zones__dot" data-tone={entry.color} aria-hidden="true" />
                <label className="hmi-gauge-zones__tone">
                  <select
                    className="hmi-input hmi-gauge-zones__color"
                    aria-label={`分区 ${index + 1} 色调`}
                    value={entry.color}
                    disabled={disabled}
                    onChange={(event) => updateEntry(index, { color: event.target.value as GaugeZoneTone })}
                  >
                    {ZONE_TONES.map((tone) => (
                      <option key={tone} value={tone}>{`${tone}(${ZONE_LABELS[tone]})`}</option>
                    ))}
                  </select>
                </label>
                <div className="hmi-gauge-zones__fields">
                  <ZoneValueField
                    label="起始值"
                    ariaLabel={`分区 ${index + 1} 起始值`}
                    value={entry.from}
                    disabled={disabled}
                    invalid={invalidRange}
                    onCommit={(from) => updateEntry(index, { from })}
                  />
                  <ZoneValueField
                    label="结束值"
                    ariaLabel={`分区 ${index + 1} 结束值`}
                    value={entry.to}
                    disabled={disabled}
                    invalid={invalidRange}
                    onCommit={(to) => updateEntry(index, { to })}
                  />
                </div>
              </div>
            )
          })}
        </div>
      )}
      {showRaw && (
        <div className="hmi-gauge-zones__raw">
          <JsonField
            id="prop-zones-raw"
            prop={ZONES_SCHEMA}
            value={value === undefined ? entries : value}
            onChange={(next) => { if (!disabled) onChange(next) }}
          />
        </div>
      )}
      <div className="hmi-gauge-zones__actions">
        <button
          type="button"
          className="hmi-btn hmi-btn--outline"
          disabled={disabled || resetZones.length === 0}
          onClick={reset}
        >
          按量程重置色段
        </button>
        {!malformed && (
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost"
            disabled={disabled}
            onClick={() => setRawMode((current) => !current)}
          >
            {showRaw ? '返回分区编辑' : '原始 JSON'}
          </button>
        )}
      </div>
    </div>
  )
}

function ZoneValueField({
  label, ariaLabel, value, disabled, invalid, onCommit,
}: {
  label: string
  ariaLabel: string
  value: number
  disabled: boolean
  invalid: boolean
  onCommit: (value: number) => void
}) {
  const [text, setText] = useState(() => String(value))
  useEffect(() => {
    setText(String(value))
  }, [value])

  return (
    <label className="hmi-gauge-zones__field">
      <span>{label}</span>
      <input
        className="hmi-input hmi-input--num tabular-nums"
        type="number"
        aria-label={ariaLabel}
        aria-invalid={invalid ? true : undefined}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value
          setText(next)
          if (next.trim() === '') return
          const parsed = Number(next)
          if (Number.isFinite(parsed)) onCommit(parsed)
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  )
}
