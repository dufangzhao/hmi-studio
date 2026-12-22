import { useMemo, useState } from 'react'
import type { TagDefinition, WidgetSlot } from '../contracts'
import {
  IconChevronDown, IconChevronUp, IconClose, IconLayers, IconPlus, IconSearch, IconTrash,
} from '../app/icons'
import { normalizeLedTone } from '../widgets/led-matrix'
import { DEFAULT_TELEMETRY_CARD_ROWS } from '../widgets/telemetry-card'
import { compatibleTags, isTagCompatible } from './tagFilter'
import { VariablePicker } from './VariablePicker'
import {
  buildTelemetryCardGroupFill,
  groupTelemetryCardTags,
  hasTelemetryCardCustomRows,
  hasTelemetryCardRowBindings,
  nextTelemetryCardRowNumber,
  replaceTelemetryCardRowBindings,
  telemetryCardRowKey,
} from './telemetryCardGroups'
import {
  normalizeTableColumns,
  normalizeTableRows,
  remapTableCellBindingsOnDelete,
  remapTableCellBindingsOnMove,
  tableCellSlotKey,
} from './telemetryTableBindings'
import { EXAMPLE_SUFFIX } from './newWidgetExamples'

type ReadingFormat = 'decimal' | 'integer' | 'hex'

function readingFormat(raw: unknown): ReadingFormat {
  return raw === 'integer' || raw === 'hex' ? raw : 'decimal'
}

function decimalsValue(raw: unknown, fallback: number): string {
  return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : String(fallback)
}

interface StructuredEditorBaseProps {
  disabled: boolean
  tags: readonly TagDefinition[]
  tagBindings: Readonly<Record<string, string>>
  onBind: (slotKey: string, tagId: string | null) => void
  /** 可选原子提交：同时更新属性数组与 `tagBindings`，保证编辑与撤销单步完成。 */
  onCommit?: (nextValue: unknown, nextBindings: Record<string, string>) => void
  /** 可选动态槽位约束：过滤仅显示读写方向与类型兼容的变量。 */
  slot?: WidgetSlot
}

const CARD_TONES = [
  { value: 'auto', label: '颜色:默认' },
  { value: 'good', label: '颜色:正常(绿)' },
  { value: 'accent', label: '颜色:强调(蓝)' },
  { value: 'warn', label: '颜色:预警(黄)' },
  { value: 'alarm', label: '颜色:报警(红)' },
] as const

const TREND_TONES = [
  { value: 'accent', label: '强调色(蓝)' },
  { value: 'good', label: '正常(绿)' },
  { value: 'warn', label: '预警(黄)' },
  { value: 'alarm', label: '报警(红)' },
  { value: 'energized', label: '带电(红)' },
] as const

const TREND_TONE_CYCLE = ['accent', 'good', 'warn', 'alarm', 'energized'] as const

/**
 * 排序/删除图标按钮：由 EditorShell 层的 ButtonTitleTooltips 自动转为统一样式 Tooltip（悬停 + 键盘聚焦）。
 */
function renderItemActions({
  canMoveUp,
  canMoveDown,
  disabled,
  upLabel,
  downLabel,
  deleteLabel,
  upTip = '上移',
  downTip = '下移',
  deleteTip = '删除',
  onMoveUp,
  onMoveDown,
  onDelete,
}: {
  canMoveUp?: boolean
  canMoveDown?: boolean
  disabled: boolean
  upLabel?: string
  downLabel?: string
  deleteLabel: string
  upTip?: string
  downTip?: string
  deleteTip?: string
  onMoveUp?: () => void
  onMoveDown?: () => void
  onDelete: () => void
}) {
  return (
    <div className="hmi-struct-item__ops">
      {onMoveUp && (
        <button
          type="button"
          className="hmi-icon-btn hmi-struct-icon-btn"
          disabled={disabled || !canMoveUp}
          aria-label={upLabel ?? upTip}
          title={upTip}
          onClick={onMoveUp}
        >
          <IconChevronUp size={13} />
        </button>
      )}
      {onMoveDown && (
        <button
          type="button"
          className="hmi-icon-btn hmi-struct-icon-btn"
          disabled={disabled || !canMoveDown}
          aria-label={downLabel ?? downTip}
          title={downTip}
          onClick={onMoveDown}
        >
          <IconChevronDown size={13} />
        </button>
      )}
      <button
        type="button"
        className="hmi-icon-btn hmi-struct-icon-btn hmi-struct-icon-btn--danger"
        disabled={disabled}
        aria-label={deleteLabel}
        title={deleteTip}
        onClick={onDelete}
      >
        <IconTrash size={13} />
      </button>
    </div>
  )
}

function TagSelect({
  slotKey,
  tags,
  value,
  disabled,
  onBind,
  slot,
  query = '',
  ariaLabel,
  showClear = false,
}: {
  slotKey: string
  tags: readonly TagDefinition[]
  value: string
  disabled: boolean
  onBind: (slotKey: string, tagId: string | null) => void
  slot?: WidgetSlot
  query?: string
  ariaLabel?: string
  showClear?: boolean
}) {
  const options = useMemo(() => {
    if (slot) return compatibleTags(tags, slot, query)
    const needle = query.trim().toLowerCase()
    if (!needle) return tags
    return tags.filter((tag) =>
      [tag.id, tag.name, tag.group].some((part) => part?.toLowerCase().includes(needle)),
    )
  }, [tags, slot, query])

  const boundInOptions = value !== '' && options.some((t) => t.id === value)
  const boundTag = value !== '' && !boundInOptions ? tags.find((t) => t.id === value) : undefined
  const missingStatus = !boundTag
    ? '未在点表'
    : slot && !isTagCompatible(boundTag, slot)
      ? '类型/方向不兼容'
      : '当前绑定'

  return (
    <div className="hmi-struct-tag-row">
      <VariablePicker options={options} onPick={id => onBind(slotKey, id)}>
        <select
          className="hmi-input tabular-nums"
          disabled={disabled}
          value={value}
          aria-label={ariaLabel ?? `绑定变量 ${slotKey}`}
          onChange={(e) => onBind(slotKey, e.target.value || null)}
        >
          <option value="">（未绑定）</option>
          {value && !boundInOptions && (
            <option value={value}>{`${value}（${missingStatus}）`}</option>
          )}
          {options.map((t) => (
            <option key={t.id} value={t.id}>
              {t.id}{t.name ? ` · ${t.name}` : ''}
            </option>
          ))}
        </select>
      </VariablePicker>
      {showClear && value && (
        <button
          type="button"
          className="hmi-icon-btn hmi-struct-clear-btn"
          disabled={disabled}
          aria-label={`清除 ${ariaLabel ?? slotKey}`}
          title="清除变量绑定"
          onClick={() => onBind(slotKey, null)}
        >
          <IconClose size={12} />
        </button>
      )}
    </div>
  )
}

export function TelemetryCardRowsEditor({
  value,
  onChange,
  disabled,
  tags,
  tagBindings,
  onBind,
  onCommit,
  slot,
}: StructuredEditorBaseProps & {
  value: unknown
  onChange: (next: unknown) => void
}) {
  const rows: Record<string, unknown>[] = Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    : []
  const [selectedGroupKey, setSelectedGroupKey] = useState('')

  const groups = useMemo(() => groupTelemetryCardTags(tags), [tags])
  const selectedGroup = selectedGroupKey !== ''
    ? groups.find((group) => group.key === selectedGroupKey)
    : undefined
  const selectionInvalid = selectedGroupKey !== '' && selectedGroup === undefined
  const fillResult = selectedGroup ? buildTelemetryCardGroupFill(selectedGroup) : undefined
  const replaceExisting = hasTelemetryCardRowBindings(tagBindings) ||
    hasTelemetryCardCustomRows(rows, DEFAULT_TELEMETRY_CARD_ROWS)
  const fillCount = selectedGroup ? selectedGroup.tags.length : 0
  const fillActionLabel = !selectedGroup ? '填入' :
    replaceExisting ? `替换为 ${fillCount} 行` : `填入 ${fillCount} 行`
  const canApplyGroup = !disabled && Boolean(onCommit) && Boolean(selectedGroup) && Boolean(fillResult?.ok)

  const groupButtonTitle = (() => {
    if (disabled) return '当前控件已锁定'
    if (!selectedGroup) return selectionInvalid ? '所选分组已失效，请重新选择' : '请先选择监测变量分组'
    if (!fillResult?.ok) return fillResult?.message ?? '所选分组不可用'
    if (replaceExisting) {
      return `用「${selectedGroup.group}」替换现有监测行及绑定，可按 Ctrl+Z 撤销`
    }
    return `从「${selectedGroup.group}」填入 ${fillCount} 行`
  })()

  const groupIssue = selectionInvalid
    ? '所选分组已失效，请重新选择。'
    : selectedGroup && fillResult && !fillResult.ok
      ? fillResult.message
      : ''

  const previewText = selectedGroup && fillResult?.ok
    ? `预览：${selectedGroup.tags.map((tag) => {
        const name = tag.name || tag.id
        return typeof tag.unit === 'string' && tag.unit !== '' ? `${name}（${tag.unit}）` : name
      }).join('、')}`
    : ''

  const applyGroupFill = () => {
    if (disabled || !onCommit || !selectedGroup || !fillResult?.ok) return
    onCommit(fillResult.rows, replaceTelemetryCardRowBindings(tagBindings, fillResult.bindings))
    setSelectedGroupKey('')
  }

  const updateRow = (index: number, patch: Record<string, unknown>) => {
    const next = rows.map((row, i) => (i === index ? { ...row, ...patch } : row))
    onChange(next)
  }

  const nextRowNumber = nextTelemetryCardRowNumber(rows, tagBindings)

  const addRow = () => {
    if (disabled) return
    const n = nextTelemetryCardRowNumber(rows, tagBindings)
    if (n === undefined) return
    onChange([...rows, {
      key: `row${n}`,
      label: `参数 ${n}${EXAMPLE_SUFFIX}`,
      unit: '',
      decimals: 1,
      format: 'decimal',
      valueTone: 'auto',
    }])
  }

  const removeRow = (index: number) => {
    const removed = rows[index]
    const nextRows = rows.filter((_, i) => i !== index)
    const removedKey = removed ? telemetryCardRowKey(removed, index) : `row${index + 1}`
    if (onCommit) {
      const nextBindings = { ...tagBindings }
      delete nextBindings[removedKey]
      onCommit(nextRows, nextBindings)
      return
    }
    if (tagBindings[removedKey]) onBind(removedKey, null)
    onChange(nextRows)
  }

  const moveRow = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const next = [...rows]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  return (
    <div className="hmi-struct-editor">
      {groups.length > 0 && onCommit && (
        <>
          <div className="hmi-struct-tag-row">
            <select
              className="hmi-input"
              aria-label="监测变量分组"
              disabled={disabled}
              value={selectedGroupKey}
              onChange={(e) => setSelectedGroupKey(e.target.value)}
            >
              <option value="">按分组填充</option>
              {groups.map((group) => (
                <option key={group.key} value={group.key}>
                  {`${group.group} · 数据源 ${group.deviceId} · ${group.tags.length} 项`}
                </option>
              ))}
              {selectionInvalid && (
                <option value={selectedGroupKey}>所选分组已失效</option>
              )}
            </select>
            <button
              type="button"
              className="hmi-btn hmi-btn--outline hmi-btn--tiny"
              aria-label="按分组填充监测行"
              title={groupButtonTitle}
              disabled={!canApplyGroup}
              onClick={applyGroupFill}
            >
              <IconLayers size={12} />
              <span>{fillActionLabel}</span>
            </button>
          </div>
          {selectedGroup && previewText && <p className="hmi-form__hint">{previewText}</p>}
          {groupIssue && <p className="hmi-form__error" role="status">{groupIssue}</p>}
        </>
      )}
      {rows.map((row, idx) => {
        const key = telemetryCardRowKey(row, idx)
        const tone = row.valueTone === 'good' || row.valueTone === 'accent' || row.valueTone === 'warn' || row.valueTone === 'alarm'
          ? row.valueTone
          : 'auto'
        const format = readingFormat(row.format)
        const showDecimals = format === 'decimal'
        return (
          <div key={`${key}-${idx}`} className="hmi-struct-item" data-slot-key={key}>
            <div className="hmi-struct-item__head">
              <span className="hmi-struct-item__title" title={`槽位：${key}`}>
                <span className="hmi-struct-swatch" data-tone={tone} aria-hidden="true" />
                <span className="hmi-badge tabular-nums">#{idx + 1}</span>
              </span>
              {renderItemActions({
                canMoveUp: idx > 0,
                canMoveDown: idx < rows.length - 1,
                disabled,
                upLabel: `上移参数 ${key}`,
                downLabel: `下移参数 ${key}`,
                deleteLabel: `删除参数 ${key}`,
                upTip: '上移一行',
                downTip: '下移一行',
                deleteTip: '删除此参数行',
                onMoveUp: () => moveRow(idx, -1),
                onMoveDown: () => moveRow(idx, 1),
                onDelete: () => removeRow(idx),
              })}
            </div>
            <div className="hmi-struct-item__grid">
              <input
                className="hmi-input"
                placeholder="标签"
                aria-label={`${key} 标签`}
                disabled={disabled}
                value={typeof row.label === 'string' ? row.label : ''}
                onChange={(e) => updateRow(idx, { label: e.target.value })}
              />
              <input
                className="hmi-input"
                placeholder="单位"
                aria-label={`${key} 单位`}
                disabled={disabled}
                value={typeof row.unit === 'string' ? row.unit : ''}
                onChange={(e) => updateRow(idx, { unit: e.target.value })}
              />
              <select
                className={showDecimals ? 'hmi-input' : 'hmi-input hmi-struct-item__span2'}
                aria-label={`${key} 格式`}
                disabled={disabled}
                value={format}
                onChange={(e) => updateRow(idx, { format: e.target.value })}
              >
                <option value="decimal">小数</option>
                <option value="integer">整数</option>
                <option value="hex">十六进制</option>
              </select>
              {showDecimals && (
                <label
                  className="hmi-struct-field"
                  title="小数位：仅“小数”格式显示，保留 0–6 位小数"
                >
                  <span className="hmi-struct-field__label">小数位</span>
                  <input
                    className="hmi-input hmi-input--num tabular-nums"
                    type="number"
                    min={0}
                    max={6}
                    disabled={disabled}
                    aria-label={`${key} 小数位`}
                    title="小数格式保留的小数位数（0–6 位）"
                    placeholder="0–6"
                    value={decimalsValue(row.decimals, 1)}
                    onChange={(e) => updateRow(idx, { decimals: Math.max(0, Math.min(6, Number(e.target.value) || 0)) })}
                  />
                </label>
              )}
            </div>
            <div className="hmi-struct-tone-row">
              <span className="hmi-struct-swatch" data-tone={tone} aria-hidden="true" />
              <select
                className="hmi-input"
                aria-label={`${key} 颜色`}
                disabled={disabled}
                value={tone}
                onChange={(e) => updateRow(idx, { valueTone: e.target.value })}
              >
                {CARD_TONES.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <TagSelect
              slotKey={key}
              tags={tags}
              value={tagBindings[key] ?? ''}
              disabled={disabled}
              onBind={onBind}
              slot={slot}
              showClear
            />
          </div>
        )
      })}
      <button
        type="button"
        className="hmi-btn hmi-btn--outline hmi-btn--tiny hmi-struct-add-btn"
        title="新增一条监测参数（最多 32 行）"
        disabled={disabled || nextRowNumber === undefined}
        onClick={addRow}
      >
        <IconPlus size={12} />
        <span className="hmi-sr-only">+ 添加参数行</span>
        <span aria-hidden="true">添加参数行</span>
      </button>
    </div>
  )
}

function ledBitValue(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 && raw <= 31 ? raw : undefined
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const value = Number(raw)
    return Number.isInteger(value) && value >= 0 && value <= 31 ? value : undefined
  }
  return undefined
}

export function LedMatrixItemsEditor({
  value,
  onChange,
  disabled,
  tags,
  tagBindings,
  onBind,
  onCommit,
  slot,
}: StructuredEditorBaseProps & {
  value: unknown
  onChange: (next: unknown) => void
}) {
  const items: Record<string, unknown>[] = Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    : []

  const updateItem = (index: number, patch: Record<string, unknown>) => {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const updateBit = (index: number, raw: string) => {
    const current = items[index]
    if (!current) return
    if (raw.trim() === '') {
      if (!Object.hasOwn(current, 'bit')) return
      const next = { ...current }
      delete next.bit
      onChange(items.map((item, i) => (i === index ? next : item)))
      return
    }
    const bit = Number(raw)
    if (!Number.isInteger(bit) || bit < 0 || bit > 31) return
    if (current.bit === bit) return
    onChange(items.map((item, i) => (i === index ? { ...item, bit } : item)))
  }

  const addItem = () => {
    const used = new Set(items.map((r) => String(r.key ?? '')))
    let n = items.length + 1
    while (used.has(`led${n}`) && n <= 32) n += 1
    if (n > 32) return
    onChange([...items, {
      key: `led${n}`,
      label: `指示灯 ${n}${EXAMPLE_SUFFIX}`,
      onTone: 'good',
      offTone: 'off',
      invert: false,
    }])
  }

  const removeItem = (index: number) => {
    const removed = items[index]
    const nextItems = items.filter((_, i) => i !== index)
    const removedKey = removed && typeof removed.key === 'string' && removed.key.trim() ? removed.key.trim() : `led${index + 1}`
    if (onCommit) {
      const nextBindings = { ...tagBindings }
      delete nextBindings[removedKey]
      onCommit(nextItems, nextBindings)
      return
    }
    if (tagBindings[removedKey]) onBind(removedKey, null)
    onChange(nextItems)
  }

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= items.length) return
    const next = [...items]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  return (
    <div className="hmi-struct-editor">
      {items.map((item, idx) => {
        const key = typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `led${idx + 1}`
        const onTone = normalizeLedTone(item.onTone, 'alarm')
        const offTone = normalizeLedTone(item.offTone, 'good')
        const bit = ledBitValue(item.bit)
        const sourceType = tags.find(tag => tag.id === tagBindings[key])?.dataType
        const bitCount = sourceType === 'bool' ? 0 : sourceType?.endsWith('16') ? 16 : 32
        return (
          <div key={`${key}-${idx}`} className="hmi-struct-item" data-slot-key={key}>
            <div className="hmi-struct-item__head">
              <span className="hmi-struct-item__title" title={`槽位：${key}`}>
                <span className="hmi-struct-swatch" data-tone={onTone} aria-hidden="true" />
                <span className="hmi-badge tabular-nums">#{idx + 1}</span>
              </span>
              {renderItemActions({
                canMoveUp: idx > 0,
                canMoveDown: idx < items.length - 1,
                disabled,
                upLabel: `上移指示灯 ${key}`,
                downLabel: `下移指示灯 ${key}`,
                deleteLabel: `删除指示灯 ${key}`,
                upTip: '上移一项',
                downTip: '下移一项',
                deleteTip: '删除此指示灯',
                onMoveUp: () => moveItem(idx, -1),
                onMoveDown: () => moveItem(idx, 1),
                onDelete: () => removeItem(idx),
              })}
            </div>
            <input
              className="hmi-input"
              placeholder="灯位名称"
              aria-label={`${key} 名称`}
              disabled={disabled}
              value={typeof item.label === 'string' ? item.label : ''}
              onChange={(e) => updateItem(idx, { label: e.target.value })}
            />
            <div className="hmi-struct-item__grid">
              <select
                className="hmi-input"
                aria-label={`${key} 点亮色`}
                disabled={disabled}
                value={onTone}
                onChange={(e) => updateItem(idx, { onTone: e.target.value })}
              >
                <option value="good">亮:正常(绿)</option>
                <option value="alarm">亮:报警(红)</option>
                <option value="warn">亮:预警(黄)</option>
                <option value="accent">亮:强调(蓝)</option>
                <option value="off">亮:灰(灭)</option>
              </select>
              <select
                className="hmi-input"
                aria-label={`${key} 熄灭色`}
                disabled={disabled}
                value={offTone}
                onChange={(e) => updateItem(idx, { offTone: e.target.value })}
              >
                <option value="off">灭:灰</option>
                <option value="good">灭:正常(绿)</option>
                <option value="warn">灭:预警(黄)</option>
                <option value="alarm">灭:报警(红)</option>
                <option value="accent">灭:强调(蓝)</option>
              </select>
            </div>
            <label className="hmi-struct-checkbox">
              <input
                type="checkbox"
                disabled={disabled}
                checked={Boolean(item.invert)}
                onChange={(e) => updateItem(idx, { invert: e.target.checked })}
              />
              <span>信号反转（false 为亮）</span>
            </label>
            <div className="hmi-struct-tone-row">
              <span className="hmi-muted">位号</span>
              <select
                className="hmi-input"
                aria-label={`${key} 位号`}
                title="位号：整值或按位（0–31）"
                disabled={disabled}
                value={bit === undefined ? '' : String(bit)}
                onChange={(e) => updateBit(idx, e.target.value)}
              >
                <option value="">整值</option>
                {bit !== undefined && bit >= bitCount && <option value={String(bit)}>位 {bit}（超出范围）</option>}
                {Array.from({ length: bitCount }, (_, bitIndex) => (
                  <option key={bitIndex} value={String(bitIndex)}>{`位 ${bitIndex}`}</option>
                ))}
              </select>
            </div>
            <TagSelect
              slotKey={key}
              tags={tags}
              value={tagBindings[key] ?? ''}
              disabled={disabled}
              onBind={onBind}
              slot={slot}
              showClear
            />
          </div>
        )
      })}
      <button
        type="button"
        className="hmi-btn hmi-btn--outline hmi-btn--tiny hmi-struct-add-btn"
        title="新增一个状态指示灯（最多 32 个）"
        disabled={disabled || items.length >= 32}
        onClick={addItem}
      >
        <IconPlus size={12} />
        <span className="hmi-sr-only">+ 添加指示灯</span>
        <span aria-hidden="true">添加指示灯</span>
      </button>
    </div>
  )
}

export function MultiStateMappingsEditor({
  value,
  onChange,
  disabled,
}: {
  value: unknown
  onChange: (next: unknown) => void
  disabled: boolean
}) {
  const mappings: Record<string, unknown>[] = Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    : []

  const updateMapping = (index: number, patch: Record<string, unknown>) => {
    onChange(mappings.map((m, i) => (i === index ? { ...m, ...patch } : m)))
  }

  const moveMapping = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= mappings.length) return
    const next = [...mappings]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  return (
    <div className="hmi-struct-editor">
      {mappings.map((m, idx) => (
        <div key={idx} className="hmi-struct-item">
          <div className="hmi-struct-item__head">
            <span className="hmi-badge tabular-nums">规则 {idx + 1}</span>
            {renderItemActions({
              canMoveUp: idx > 0,
              canMoveDown: idx < mappings.length - 1,
              disabled,
              upLabel: `上移规则 ${idx + 1}`,
              downLabel: `下移规则 ${idx + 1}`,
              deleteLabel: `删除规则 ${idx + 1}`,
              upTip: '上移规则',
              downTip: '下移规则',
              deleteTip: '删除此规则',
              onMoveUp: () => moveMapping(idx, -1),
              onMoveDown: () => moveMapping(idx, 1),
              onDelete: () => onChange(mappings.filter((_, i) => i !== idx)),
            })}
          </div>
          <div className="hmi-struct-item__grid">
            <input
              className="hmi-input tabular-nums"
              placeholder="匹配值，如 1"
              aria-label={`规则 ${idx + 1} 匹配值`}
              disabled={disabled}
              value={m.match !== undefined ? String(m.match) : ''}
              onChange={(e) => updateMapping(idx, { match: e.target.value })}
            />
            <input
              className="hmi-input"
              placeholder="显示文案"
              aria-label={`规则 ${idx + 1} 显示文案`}
              disabled={disabled}
              value={typeof m.text === 'string' ? m.text : ''}
              onChange={(e) => updateMapping(idx, { text: e.target.value })}
            />
          </div>
          <select
            className="hmi-input"
            aria-label={`规则 ${idx + 1} 色调`}
            disabled={disabled}
            value={typeof m.tone === 'string' ? m.tone : 'neutral'}
            onChange={(e) => updateMapping(idx, { tone: e.target.value })}
          >
            <option value="neutral">中性</option>
            <option value="good">正常</option>
            <option value="accent">强调</option>
            <option value="warn">预警</option>
            <option value="alarm">报警</option>
          </select>
        </div>
      ))}
      <button
        type="button"
        className="hmi-btn hmi-btn--outline hmi-btn--tiny hmi-struct-add-btn"
        title="新增一条状态值与文本映射"
        disabled={disabled}
        onClick={() => onChange([...mappings, {
          match: String(mappings.length),
          text: `状态 ${mappings.length + 1}${EXAMPLE_SUFFIX}`,
          tone: 'neutral',
        }])}
      >
        <IconPlus size={12} />
        <span className="hmi-sr-only">+ 添加状态映射</span>
        <span aria-hidden="true">添加状态映射</span>
      </button>
    </div>
  )
}

export function TelemetryTableAxisEditor({
  axis,
  value,
  onChange,
  disabled,
  tagBindings,
  onCommit,
}: {
  axis: 'rows' | 'columns'
  value: unknown
  onChange: (next: unknown) => void
  disabled: boolean
  tagBindings?: Readonly<Record<string, string>>
  onCommit?: (nextItems: unknown, nextBindings: Record<string, string>) => void
}) {
  const items = axis === 'rows' ? normalizeTableRows(value) : normalizeTableColumns(value)

  const updateItem = (index: number, patch: Record<string, unknown>) => {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const removeItem = (index: number) => {
    const nextItems = items.filter((_, i) => i !== index)
    if (onCommit && tagBindings) {
      onCommit(nextItems, remapTableCellBindingsOnDelete(tagBindings, axis, index))
      return
    }
    onChange(nextItems)
  }

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= items.length) return
    const nextItems = [...items]
    const [moved] = nextItems.splice(index, 1)
    nextItems.splice(target, 0, moved)
    if (onCommit && tagBindings) {
      onCommit(nextItems, remapTableCellBindingsOnMove(tagBindings, axis, index, target))
      return
    }
    onChange(nextItems)
  }

  return (
    <div className="hmi-struct-editor">
      {items.map((item, idx) => {
        const format = readingFormat(item.format)
        const showDecimals = format === 'decimal'
        return (
          <div key={idx} className="hmi-struct-item">
            <div className="hmi-struct-item__head">
              <span className="hmi-badge tabular-nums">{axis === 'rows' ? `R${idx + 1}` : `C${idx + 1}`}</span>
              {renderItemActions({
                canMoveUp: idx > 0,
                canMoveDown: idx < items.length - 1,
                disabled,
                upLabel: axis === 'rows' ? `上移行 R${idx + 1}` : `前移列 C${idx + 1}`,
                downLabel: axis === 'rows' ? `下移行 R${idx + 1}` : `后移列 C${idx + 1}`,
                deleteLabel: axis === 'rows' ? `删除行 R${idx + 1}` : `删除列 C${idx + 1}`,
                upTip: axis === 'rows' ? '上移此行（同步换位绑定）' : '前移此列（同步换位绑定）',
                downTip: axis === 'rows' ? '下移此行（同步换位绑定）' : '后移此列（同步换位绑定）',
                deleteTip: axis === 'rows' ? '删除此行' : '删除此列',
                onMoveUp: () => moveItem(idx, -1),
                onMoveDown: () => moveItem(idx, 1),
                onDelete: () => removeItem(idx),
              })}
            </div>
            {axis === 'rows' ? (
              <input
                className="hmi-input"
                placeholder="行标题"
                aria-label={`R${idx + 1} 行标题`}
                disabled={disabled}
                value={typeof item.label === 'string' ? item.label : ''}
                onChange={(e) => updateItem(idx, { label: e.target.value })}
              />
            ) : (
              <div className="hmi-struct-item__grid">
                <input
                  className="hmi-input"
                  placeholder="列标题"
                  aria-label={`C${idx + 1} 列标题`}
                  disabled={disabled}
                  value={typeof item.title === 'string' ? item.title : ''}
                  onChange={(e) => updateItem(idx, { title: e.target.value })}
                />
                <input
                  className="hmi-input"
                  placeholder="单位"
                  aria-label={`C${idx + 1} 单位`}
                  disabled={disabled}
                  value={typeof item.unit === 'string' ? item.unit : ''}
                  onChange={(e) => updateItem(idx, { unit: e.target.value })}
                />
                <select
                  className={showDecimals ? 'hmi-input' : 'hmi-input hmi-struct-item__span2'}
                  aria-label={`C${idx + 1} 格式`}
                  disabled={disabled}
                  value={format}
                  onChange={(e) => updateItem(idx, { format: e.target.value })}
                >
                  <option value="decimal">小数</option>
                  <option value="integer">整数</option>
                  <option value="hex">十六进制</option>
                </select>
                {showDecimals && (
                  <label
                    className="hmi-struct-field"
                    title="小数位：仅“小数”格式显示，保留 0–6 位小数"
                  >
                    <span className="hmi-struct-field__label">小数位</span>
                    <input
                      className="hmi-input hmi-input--num tabular-nums"
                      type="number"
                      min={0}
                      max={6}
                      aria-label={`C${idx + 1} 小数位`}
                      title="小数格式保留的小数位数（0–6 位）"
                      placeholder="0–6"
                      disabled={disabled}
                      value={decimalsValue(item.decimals, 2)}
                      onChange={(e) => updateItem(idx, { decimals: Math.max(0, Math.min(6, Number(e.target.value) || 0)) })}
                    />
                  </label>
                )}
                <select
                  className="hmi-input hmi-struct-item__span2"
                  aria-label={`C${idx + 1} 对齐`}
                  disabled={disabled}
                  value={item.align === 'left' || item.align === 'center' ? item.align : 'right'}
                  onChange={(e) => updateItem(idx, { align: e.target.value })}
                >
                  <option value="right">右对齐</option>
                  <option value="center">居中</option>
                  <option value="left">左对齐</option>
                </select>
              </div>
            )}
          </div>
        )
      })}
      <button
        type="button"
        className="hmi-btn hmi-btn--outline hmi-btn--tiny hmi-struct-add-btn"
        title={axis === 'rows' ? '新增一行（最多 20 行）' : '新增一列（最多 12 列）'}
        disabled={disabled || items.length >= (axis === 'rows' ? 20 : 12)}
        onClick={() => onChange([
          ...items,
          axis === 'rows'
            ? { label: `行 ${items.length + 1}${EXAMPLE_SUFFIX}` }
            : { title: `列 ${items.length + 1}${EXAMPLE_SUFFIX}`, unit: '', decimals: 2, align: 'right', format: 'decimal' },
        ])}
      >
        <IconPlus size={12} />
        <span className="hmi-sr-only">+ 添加{axis === 'rows' ? '行' : '列'}</span>
        <span aria-hidden="true">添加{axis === 'rows' ? '行' : '列'}</span>
      </button>
    </div>
  )
}

export function TelemetryTableCellsEditor({
  rows: rawRows,
  columns: rawColumns,
  disabled,
  tags,
  tagBindings,
  onBind,
  slot,
}: {
  rows: unknown
  columns: unknown
  disabled: boolean
  tags: readonly TagDefinition[]
  tagBindings: Readonly<Record<string, string>>
  onBind: (slotKey: string, tagId: string | null) => void
  slot?: WidgetSlot
}) {
  const [query, setQuery] = useState('')
  const rows = normalizeTableRows(rawRows).slice(0, 20)
  const columns = normalizeTableColumns(rawColumns).slice(0, 12)
  const totalCells = rows.length * columns.length
  let boundCells = 0
  for (let r = 0; r < rows.length; r += 1) {
    for (let c = 0; c < columns.length; c += 1) {
      if (tagBindings[tableCellSlotKey(r, c)]) boundCells += 1
    }
  }

  if (totalCells === 0) {
    return <p className="hmi-form__hint">请先在上方添加至少 1 行和 1 列，再逐单元格绑定变量。</p>
  }

  return (
    <div className="hmi-table-cells" role="group" aria-label="遥测表单元格绑定">
      <div className="hmi-table-cells__summary">
        <span className="hmi-muted">逐单元格绑定</span>
        <span className="hmi-badge tabular-nums">{boundCells} / {totalCells}</span>
      </div>
      <label className="hmi-search hmi-table-cells__search">
        <IconSearch size={13} />
        <input
          type="search"
          value={query}
          aria-label="搜索单元格可选变量"
          placeholder="筛选变量…"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {rows.map((row, ri) => {
        const rowLabel = typeof row.label === 'string' && row.label.trim() ? row.label.trim() : `行 ${ri + 1}`
        return (
          <div key={ri} className="hmi-table-cells__group">
            <div className="hmi-table-cells__row-head">
              <span className="hmi-badge hmi-badge--micro tabular-nums">R{ri + 1}</span>
              <span>{rowLabel}</span>
            </div>
            {columns.map((col, ci) => {
              const colTitle = typeof col.title === 'string' && col.title.trim() ? col.title.trim() : `列 ${ci + 1}`
              const slotKey = tableCellSlotKey(ri, ci)
              const bound = tagBindings[slotKey] ?? ''
              return (
                <div key={slotKey} className="hmi-table-cells__item" data-bound={Boolean(bound) || undefined} data-slot-key={slotKey}>
                  <span className="hmi-table-cells__col" title={`${colTitle}（${slotKey}）`}>{colTitle}</span>
                  <TagSelect
                    slotKey={slotKey}
                    tags={tags}
                    value={bound}
                    disabled={disabled}
                    onBind={onBind}
                    slot={slot}
                    query={query}
                    ariaLabel={`单元格 ${rowLabel} / ${colTitle} (${slotKey})`}
                    showClear
                  />
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

export function TrendPanelSeriesEditor({
  value,
  onChange,
  disabled,
  tags,
  tagBindings,
  onBind,
  onCommit,
  slot,
}: StructuredEditorBaseProps & {
  value: unknown
  onChange: (next: unknown) => void
}) {
  const items: Record<string, unknown>[] = Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    : []

  const updateSeries = (index: number, patch: Record<string, unknown>) => {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }

  const addSeries = () => {
    const used = new Set(items.map((item) => String(item.key ?? '')))
    let n = 1
    while (used.has(`series${n}`) && n <= 8) n += 1
    if (n > 8) return
    const tone = TREND_TONE_CYCLE[(n - 1) % TREND_TONE_CYCLE.length]
    onChange([...items, { key: `series${n}`, label: `曲线 ${n}${EXAMPLE_SUFFIX}`, unit: '', tone }])
  }

  const removeSeries = (index: number) => {
    const removed = items[index]
    const nextItems = items.filter((_, i) => i !== index)
    const removedKey = removed && typeof removed.key === 'string' && removed.key.trim() ? removed.key.trim() : `series${index + 1}`
    if (onCommit) {
      const nextBindings = { ...tagBindings }
      delete nextBindings[removedKey]
      onCommit(nextItems, nextBindings)
      return
    }
    if (tagBindings[removedKey]) onBind(removedKey, null)
    onChange(nextItems)
  }

  const moveSeries = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= items.length) return
    const next = [...items]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    onChange(next)
  }

  const bindSeriesTag = (index: number, slotKey: string, tagId: string | null) => {
    if (!onCommit) {
      onBind(slotKey, tagId)
      return
    }
    const nextBindings = { ...tagBindings }
    if (tagId) nextBindings[slotKey] = tagId
    else delete nextBindings[slotKey]

    const current = items[index]
    if (tagId && current) {
      const tag = tags.find((t) => t.id === tagId)
      const labelStr = typeof current.label === 'string' ? current.label.trim() : ''
      const unitStr = typeof current.unit === 'string' ? current.unit.trim() : ''
      const shouldFillLabel = labelStr === '' || /^曲线\s*\d+(?:（示例）)?$/.test(labelStr)
      const shouldFillUnit = unitStr === '' && typeof tag?.unit === 'string' && tag.unit.trim().length > 0
      if (tag && (shouldFillLabel || shouldFillUnit)) {
        const nextItems = items.map((item, i) => (i === index ? {
          ...item,
          ...(shouldFillLabel ? { label: tag.name || tag.id } : {}),
          ...(shouldFillUnit ? { unit: tag.unit!.trim() } : {}),
        } : item))
        onCommit(nextItems, nextBindings)
        return
      }
    }
    onBind(slotKey, tagId)
  }

  return (
    <div className="hmi-struct-editor" role="group" aria-label="趋势曲线配置">
      {items.map((item, idx) => {
        const key = typeof item.key === 'string' && item.key.trim() ? item.key.trim() : `series${idx + 1}`
        const tone = item.tone === 'good' || item.tone === 'warn' || item.tone === 'alarm' || item.tone === 'energized'
          ? item.tone
          : 'accent'
        return (
          <div key={`${key}-${idx}`} className="hmi-struct-item" data-slot-key={key}>
            <div className="hmi-struct-item__head">
              <span className="hmi-struct-item__title" title={`曲线槽位：${key}`}>
                <span className="hmi-struct-swatch" data-tone={tone} aria-hidden="true" />
                <span className="hmi-badge tabular-nums">#{idx + 1}</span>
              </span>
              {renderItemActions({
                canMoveUp: idx > 0,
                canMoveDown: idx < items.length - 1,
                disabled,
                upLabel: `上移曲线 ${key}`,
                downLabel: `下移曲线 ${key}`,
                deleteLabel: `删除曲线 ${key}`,
                upTip: '上移曲线',
                downTip: '下移曲线',
                deleteTip: '删除此曲线',
                onMoveUp: () => moveSeries(idx, -1),
                onMoveDown: () => moveSeries(idx, 1),
                onDelete: () => removeSeries(idx),
              })}
            </div>
            <div className="hmi-struct-item__grid">
              <input
                className="hmi-input"
                placeholder="曲线标题"
                aria-label={`${key} 标题`}
                disabled={disabled}
                value={typeof item.label === 'string' ? item.label : ''}
                onChange={(e) => updateSeries(idx, { label: e.target.value })}
              />
              <input
                className="hmi-input"
                placeholder="单位"
                aria-label={`${key} 单位`}
                disabled={disabled}
                value={typeof item.unit === 'string' ? item.unit : ''}
                onChange={(e) => updateSeries(idx, { unit: e.target.value })}
              />
            </div>
            <div className="hmi-struct-tone-row">
              <span className="hmi-struct-swatch" data-tone={tone} aria-hidden="true" />
              <select
                className="hmi-input"
                aria-label={`${key} 颜色`}
                disabled={disabled}
                value={tone}
                onChange={(e) => updateSeries(idx, { tone: e.target.value })}
              >
                {TREND_TONES.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>
            <TagSelect
              slotKey={key}
              tags={tags}
              value={tagBindings[key] ?? ''}
              disabled={disabled}
              onBind={(slotKey, tagId) => bindSeriesTag(idx, slotKey, tagId)}
              slot={slot}
              ariaLabel={`${key} 测点`}
              showClear
            />
          </div>
        )
      })}
      <button
        type="button"
        className="hmi-btn hmi-btn--outline hmi-btn--tiny hmi-struct-add-btn"
        title="新增一条趋势曲线（最多 8 条）"
        disabled={disabled || items.length >= 8}
        onClick={addSeries}
      >
        <IconPlus size={12} />
        <span className="hmi-sr-only">+ 添加曲线</span>
        <span aria-hidden="true">添加曲线</span>
      </button>
    </div>
  )
}
