import { equipmentSlots } from '../core/equipment'
import { operationMode } from '../core/operationMode'
import { OperationSettings } from './EquipmentBinding'
import type { NodePatch } from '../canvas/HmiCanvas'
import { isEntryCondition } from '../core/entryConditions'
import './entryConditions.css'
import { useMemo, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { ScreenNode, TagDefinition, TagRefsResponse, TagRuntimeValue, WidgetManifest, WidgetSlot } from '../contracts'
import { apiClient } from '../services/apiClient'
import { useTagValues } from '../services/realtimeStore'
import { resolveWidgetSlot } from '../core/widgetRegistry'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { IconClose, IconRefs, IconSliders } from '../app/icons'
import { VariablePicker } from './VariablePicker'
import { acceptsDriveTag, driveSlotAccess, compatibleTags, dynamicBindingKeys, dynamicSlotPatterns, isTagCompatible, slotTypesLabel } from './tagFilter'

export interface TagBindingPanelProps {
  node: ScreenNode
  manifest: WidgetManifest
  tags: readonly TagDefinition[]
  disabled?: boolean
  onBind: (slotKey: string, tagId: string | null) => void
  onPolicy?: (tagId: string) => void
  onUpdate?: (patch: NodePatch) => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

interface RefsState {
  tagId: string
  data: TagRefsResponse
}

export function TagBindingPanel({ node, manifest, tags, disabled = false, onBind, onNotify, onPolicy, onUpdate }: TagBindingPanelProps) {
  const values = useTagValues(node.tagBindings)
  const tagsMap = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags])
  const dynamicKeys = dynamicBindingKeys(manifest, node.tagBindings).filter(key => !isEntryCondition(key))
  const patterns = dynamicSlotPatterns(manifest).filter(pattern => !pattern.startsWith('^entry'))
  const hasConditions = !!resolveWidgetSlot(manifest, 'entryPermit1')
  const writing = node.widgetId !== 'push-button' || (node.props.action ?? 'write') === 'write'
  const fixedEntries = Object.entries(manifest.tagSlots)
  const [refs, setRefs] = useState<RefsState | null>(null)

  async function showRefs(tagId: string) {
    try {
      setRefs({ tagId, data: await apiClient.getTagRefs(tagId) })
    } catch (cause) {
      onNotify(`读取引用失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    }
  }

  const rows = [
    ...fixedEntries
      .filter(([key, slot]) => {
        if (key === 'interlock') return !!node.tagBindings.interlock
        return writing || slot.direction !== 'write'
      })
      .filter(([slotKey]) => driveSlotAccess(node, slotKey) !== 'hidden')
      .map(([slotKey, slot]) => ({
        slotKey, slot, required: slot.required || (node.widgetId === 'vfd-converter' &&
          node.props.simulateDrive === true && !['simVoltage', 'simCurrent', 'simPower'].includes(slotKey)),
      })),
    ...dynamicKeys
      .filter((slotKey) => driveSlotAccess(node, slotKey) !== 'hidden')
      .flatMap((slotKey) => {
        const slot = resolveWidgetSlot(manifest, slotKey)
        return slot
          ? [{ slotKey, slot, required: false }]
          : []
      }),
  ]

  return (
    <div className="hmi-bindings">
      {rows.length === 0 && patterns.length === 0
        ? <p className="hmi-muted">这个控件无需绑定变量。</p>
        : null}
      {rows.map(({ slotKey, slot, required }) => (
        <SlotRow
          key={slotKey}
          slotKey={slotKey}
          slot={slot}
          required={required}
          node={node}
          options={compatibleTags(tags, slot, '').filter((tag) => acceptsDriveTag(node, slotKey, tag))}
          boundId={node.tagBindings[slotKey] ?? null}
          boundTag={tagsMap.get(node.tagBindings[slotKey])}
          managed={!!node.equipmentId && equipmentSlots(node.widgetId).includes(slotKey)}
          disabled={disabled}
          runtime={values[slotKey]}
          onBind={(tagId) => onBind(slotKey, tagId)}
          onShowRefs={showRefs}
          onPolicy={onPolicy}
        />
      ))}
      {hasConditions && writing && onUpdate &&
        <OperationSettings key={`mode-${node.id}`} node={node} disabled={disabled} onUpdate={onUpdate}/>}
      {hasConditions && writing && (!onUpdate || operationMode(node) === 'conditional') &&
        <EntryRules key={`rules-${node.id}`} node={node} disabled={disabled} tags={tags} onBind={onBind}/>}
      {patterns.length > 0 && dynamicKeys.length === 0 && <p className="hmi-form__hint">尚未绑定扩展变量。</p>}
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

function SlotRow({ managed, slotKey, slot, required, node, options, boundId, boundTag, disabled, runtime, onBind, onShowRefs, onPolicy }: {
  managed: boolean
  slotKey: string
  slot: WidgetSlot
  required: boolean
  node: ScreenNode
  options: readonly TagDefinition[]
  boundId: string | null
  boundTag: TagDefinition | undefined
  disabled: boolean
  runtime: TagRuntimeValue | undefined
  onBind: (tagId: string | null) => void
  onShowRefs: (tagId: string) => void
  onPolicy?: (tagId: string) => void
}) {
  const missingRequired = required && !boundId
  const access = driveSlotAccess(node, slotKey)
  const boundCompatible = boundTag !== undefined && isTagCompatible(boundTag, slot) &&
    acceptsDriveTag(node, slotKey, boundTag)
  const boundTagStatus = !boundTag ? '点表中不存在'
    : boundCompatible ? '当前绑定' : '类型/方向不兼容'
  return (
    <div className="hmi-binding" data-missing={missingRequired}>
      <div className="hmi-binding__head">
        <span className="hmi-binding__label">
          {slotKey === 'interlock' ? '全局联锁（原配置）' : slot.label}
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
      <div className="hmi-binding__types hmi-muted tabular-nums">允许 {slotTypesLabel(slot)}{access === 'rw' ? ' · 读写' : access === 'ro' ? ' · 只读' : ''}</div>
      <div className="hmi-binding__row">
        <VariablePicker options={options} onPick={onBind}>
          <select
            className="hmi-input"
            disabled={disabled || managed}
            title={managed ? '随设备自动关联。切换到手动绑定后可修改' : undefined}
            value={boundId ?? ''}
            onChange={(event) => onBind(event.target.value || null)}
            aria-label={`${slot.label} 绑定变量`}
          >
            <option value="">{missingRequired ? '必填，请选择变量' : '未绑定变量'}</option>
            {options.map((tag) => (
              <option key={tag.id} value={tag.id}>{`${tag.name} · ${tag.id}`}</option>
            ))}
            {boundId && !options.some((tag) => tag.id === boundId)
              ? <option value={boundId}>{`${boundId}（${boundTagStatus}）`}</option>
              : null}
          </select>
        </VariablePicker>
        {boundId
          ? (
            <Tooltip content="查看引用该变量的控件">
              <button
                type="button"
                className="hmi-icon-btn"
                aria-label={`查看${slot.label}的变量引用`}
                onClick={() => onShowRefs(boundId)}
              >
                <IconRefs size={14} />
              </button>
            </Tooltip>
          )
          : null}
      </div>
      {slotKey === 'interlock' && <small className="hmi-muted">沿用旧规则，所有使用相同指令的控件都受限制。</small>}
      {slot.direction === 'write' && boundTag && boundCompatible && onPolicy && (
        <div className="hmi-binding-policy">
          <span title={(boundTag.permissives ?? []).join('\n')}>许可 {boundTag.permissives?.length ?? 0}</span>
          <span title={(boundTag.interlocks ?? []).join('\n')}>联锁 {boundTag.interlocks?.length ?? 0}</span>
          <button type="button" className="hmi-btn hmi-btn--tiny" aria-label={`${slot.label}的许可与联锁`}
            title={`编辑 ${boundTag.id} 的点表规则，所有使用此指令的控件都会生效`}
            disabled={disabled} onClick={() => onPolicy(boundTag.id)}>
            <IconSliders size={13}/>全局条件
          </button>
        </div>
      )}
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
    <div className="hmi-popover" role="dialog" aria-label="变量引用">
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
          ? <p className="hmi-muted">暂无控件引用该变量。</p>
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

function EntryRules({ node, tags, disabled, onBind }: Pick<TagBindingPanelProps, 'node' | 'tags' | 'disabled' | 'onBind'>) {
  const entries = Object.entries(node.tagBindings).filter(([slot]) => isEntryCondition(slot))
  const used = new Set(entries.map(([, id]) => id))
  const candidates = tags.filter(t => t.access === 'ro' && t.dataType === 'bool' && !used.has(t.id))
  const byId = new Map(tags.map(t => [t.id, t]))
  return <details className="hmi-entry-rules" open>
    <summary>仅限本控件 <span>{entries.length || '添加条件'}</span></summary>
    {(['entryPermit', 'entryBlock'] as const).map(prefix => {
      const label = prefix === 'entryPermit' ? '许可' : '联锁'
      const next = Array.from({ length: 8 }, (_, i) => prefix + (i + 1)).find(k => !Object.hasOwn(node.tagBindings, k))
      return <div key={prefix}>
        <strong>{label}</strong> <small>{prefix === 'entryPermit' ? '全部为真才允许' : '任一为真即禁止'}</small>
        {entries.filter(([slot]) => slot.startsWith(prefix)).map(([slot, id]) => {
          const tag = byId.get(id)
          return <div className="hmi-entry-rule" key={slot}>
            <span title={id}>{tag?.name === id ? id : `${tag?.name || '变量缺失'} · ${id}`}</span>
            <button type="button" className="hmi-icon-btn" disabled={disabled}
              aria-label={`移除本控件${label} ${id}`} onClick={() => onBind(slot, null)}><IconClose size={13}/></button>
          </div>
        })}
        {next && <VariablePicker options={candidates} onPick={id => { if (id) onBind(next, id) }}>
          <select className="hmi-input" value="" disabled={disabled} aria-label={`添加本控件${label}`}
            onChange={e => { if (e.target.value) onBind(next, e.target.value) }}>
            <option value="">{candidates.length ? `＋ 添加${label}` : '暂无可选只读布尔变量'}</option>
            {candidates.map(t => <option key={t.id} value={t.id}>{t.name} · {t.id}</option>)}
          </select>
        </VariablePicker>}
      </div>
    })}
  </details>
}
