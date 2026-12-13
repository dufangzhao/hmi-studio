import { useMemo, useState } from 'react'
import type { ScreenNode, TagDefinition, TagRefsResponse, TagRuntimeValue, WidgetManifest, WidgetSlot } from '../contracts'
import { apiClient } from '../services/apiClient'
import { useTagValues } from '../services/realtimeStore'
import { resolveWidgetSlot } from '../core/widgetRegistry'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { IconClose, IconRefs, IconSearch } from '../app/icons'
import { compatibleTags, dynamicBindingKeys, dynamicSlotPatterns, isTagCompatible, slotTypesLabel } from './tagFilter'

export interface TagBindingPanelProps {
  node: ScreenNode
  manifest: WidgetManifest
  tags: readonly TagDefinition[]
  onBind: (slotKey: string, tagId: string | null) => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

interface RefsState {
  tagId: string
  data: TagRefsResponse
}

export function TagBindingPanel({ node, manifest, tags, onBind, onNotify }: TagBindingPanelProps) {
  const values = useTagValues(node.tagBindings)
  const tagsMap = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags])
  const dynamicKeys = dynamicBindingKeys(manifest, node.tagBindings)
  const patterns = dynamicSlotPatterns(manifest)
  const fixedEntries = Object.entries(manifest.tagSlots)
  const [refs, setRefs] = useState<RefsState | null>(null)
  const [query, setQuery] = useState('')

  async function showRefs(tagId: string) {
    try {
      setRefs({ tagId, data: await apiClient.getTagRefs(tagId) })
    } catch (cause) {
      onNotify(`读取引用失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    }
  }

  const rows = [
    ...fixedEntries.map(([slotKey, slot]) => ({ slotKey, slot, required: slot.required })),
    ...dynamicKeys.flatMap((slotKey) => {
      const slot = resolveWidgetSlot(manifest, slotKey)
      return slot ? [{ slotKey, slot, required: false }] : []
    }),
  ]

  return (
    <div className="hmi-bindings">
      {rows.length > 0 ? (
        <label className="hmi-search">
          <IconSearch size={13} />
          <input
            type="search"
            value={query}
            aria-label="搜索 Tag 点位"
            placeholder="按点位 ID、名称或分组搜索"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      ) : null}
      {rows.length === 0 && patterns.length === 0
        ? <p className="hmi-muted">这个控件无需绑定信号。</p>
        : null}
      {rows.map(({ slotKey, slot, required }) => (
        <SlotRow
          key={slotKey}
          slotKey={slotKey}
          slot={slot}
          required={required}
          options={compatibleTags(tags, slot, query)}
          boundId={node.tagBindings[slotKey] ?? null}
          boundTag={tagsMap.get(node.tagBindings[slotKey])}
          searching={query.trim().length > 0}
          runtime={values[slotKey]}
          onBind={(tagId) => onBind(slotKey, tagId)}
          onShowRefs={showRefs}
        />
      ))}
      {patterns.length > 0
        ? (
          <p className="hmi-form__hint">
            可扩展的信号名称格式为 {patterns.join(' / ')}
            {dynamicKeys.length === 0 ? '（当前未绑定）' : ''}
          </p>
        )
        : null}
      {refs
        ? (
          <RefsPopover
            data={refs.data}
            tagsMap={tagsMap}
            onClose={() => setRefs(null)}
          />
        )
        : null}
    </div>
  )
}

function SlotRow({ slotKey, slot, required, options, boundId, boundTag, searching, runtime, onBind, onShowRefs }: {
  slotKey: string
  slot: WidgetSlot
  required: boolean
  options: readonly TagDefinition[]
  boundId: string | null
  boundTag: TagDefinition | undefined
  searching: boolean
  runtime: TagRuntimeValue | undefined
  onBind: (tagId: string | null) => void
  onShowRefs: (tagId: string) => void
}) {
  const missingRequired = required && !boundId
  const boundTagStatus = !boundTag ? '点表中不存在'
    : isTagCompatible(boundTag, slot) ? '当前绑定' : '类型/方向不兼容'
  return (
    <div className="hmi-binding" data-missing={missingRequired}>
      <div className="hmi-binding__head">
        <span className="hmi-binding__label">
          {slot.label}
          {required ? <span className="hmi-binding__required" aria-label="必填">*</span> : null}
        </span>
        <span
          className="hmi-badge hmi-badge--dir"
          data-dir={slot.direction}
          title={`${slot.direction === 'read' ? '只读订阅' : '可写下发'}，允许 ${slotTypesLabel(slot)}`}
        >
          {slot.direction === 'read' ? 'R' : 'W'}
        </span>
        <span className="hmi-binding__key tabular-nums">{slotKey}</span>
      </div>
      <div className="hmi-binding__types hmi-muted tabular-nums">允许 {slotTypesLabel(slot)}</div>
      <div className="hmi-binding__row">
        <select
          className="hmi-input"
          value={boundId ?? ''}
          onChange={(event) => onBind(event.target.value || null)}
          aria-label={`${slot.label} 绑定点位`}
        >
          <option value="">{missingRequired ? '必填，请选择点位' : '未绑定'}</option>
          {options.map((tag) => (
            <option key={tag.id} value={tag.id}>{`${tag.name} · ${tag.id}`}</option>
          ))}
          {boundId && !options.some((tag) => tag.id === boundId)
            ? <option value={boundId}>{`${boundId}（${boundTagStatus}）`}</option>
            : null}
        </select>
        {boundId
          ? (
            <button
              type="button"
              className="hmi-icon-btn"
              title="查看引用该点位的节点"
              aria-label="查看引用"
              onClick={() => onShowRefs(boundId)}
            >
              <IconRefs size={14} />
            </button>
          )
          : null}
      </div>
      {searching && options.length === 0 ? <p className="hmi-form__hint" role="status">没有匹配且兼容的点位。</p> : null}
      {boundId
        ? (
          <div className="hmi-binding__value" data-quality={runtime?.quality ?? 'bad'}>
            <span className="hmi-muted">实时值</span>
            <span className="tabular-nums">
              {formatTagValue(runtime)}
              {runtime ? ` · ${isQualityReliable(runtime.quality) ? runtime.quality : `${runtime.quality}（不可信）`}` : ' · 未收到推送'}
            </span>
          </div>
        )
        : null}
    </div>
  )
}

function RefsPopover({ data, tagsMap, onClose }: {
  data: TagRefsResponse
  tagsMap: ReadonlyMap<string, TagDefinition>
  onClose: () => void
}) {
  const tag = tagsMap.get(data.tagId)
  return (
    <div className="hmi-popover" role="dialog" aria-label="点位引用">
      <header className="hmi-popover__head">
        <span className="hmi-section-title">{tag?.name ?? data.tagId}</span>
        <span className="hmi-muted tabular-nums">{data.nodeRefs.length} 处引用</span>
        <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="关闭引用列表">
          <IconClose size={13} />
        </button>
      </header>
      <div className="hmi-popover__body">
        <div className="hmi-muted tabular-nums">{data.tagId}</div>
        {data.alarmConfigured
          ? <div className="hmi-muted">报警：{data.alarmEnabled ? '已启用' : '已配置但未启用'}</div>
          : null}
        {data.nodeRefs.length === 0
          ? <p className="hmi-muted">暂无节点引用该点位。</p>
          : (
            <ul className="hmi-refs">
              {data.nodeRefs.map((ref) => (
                <li key={`${ref.screenId}-${ref.nodeId}-${ref.slotKey}`} className="hmi-refs__row">
                  <span className="hmi-refs__screen">{ref.screenTitle}</span>
                  <span className="hmi-refs__node tabular-nums">{ref.nodeId}</span>
                  <span className="hmi-muted">{ref.label} · {ref.slotKey}</span>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  )
}
