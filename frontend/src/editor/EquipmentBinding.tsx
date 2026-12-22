import { getWidgetManifest } from '../core/widgetRegistry'
import { useState } from 'react'
import type { EquipmentDefinition, EquipmentUse, OperationMode, ScreenIndexEntry, ScreenNode } from '../contracts'
import type { NodePatch } from '../canvas/HmiCanvas'
import { acceptsEquipment, equipmentEntryLabel, equipmentScreenName, equipmentErrors, equipmentFromNode, equipmentPatch, equipmentSlots,
  matchesEquipment, sharedEntries } from '../core/equipment'
import { isEntryCondition } from '../core/entryConditions'
import { operationMode, removeEntryConditions } from '../core/operationMode'
import { IconLock, IconPlus, IconSliders } from '../app/icons'
import type { TagDefinition } from '../contracts'

export interface EquipmentControls {
  items: readonly EquipmentDefinition[]
  uses: readonly EquipmentUse[]
  screens: readonly ScreenIndexEntry[]
  open: (initial?: EquipmentDefinition, source?: ScreenNode) => void
}

interface Props {
  node: ScreenNode
  screenId: string
  controls: EquipmentControls
  tags: readonly TagDefinition[]
  onUpdate: (patch: NodePatch) => void
}

export function EquipmentBinding({node, screenId, controls, tags, onUpdate}: Props) {
  const [pending, setPending] = useState<EquipmentDefinition>()
  const items = controls.items.filter(item => acceptsEquipment(node.widgetId, item))
  const current = items.find(item => item.id === node.equipmentId)
  const linked = current && matchesEquipment(node, current)
  const shared = sharedEntries(screenId, node, controls.uses)
  const summary = (count: number, label: string) => count ? `${label} ${count} 处` : ''
  const sharedSummary = shared.every(e => e.command && e.feedback)
    ? `另有 ${shared.length} 处共用指令和反馈`
    : [summary(shared.filter(e => e.feedback).length, '共用反馈'),
        summary(shared.filter(e => e.command).length, '共用指令')].filter(Boolean).join(' · ')
  const display = (item: EquipmentDefinition) => {
    const kind = getWidgetManifest(item.kind)?.name ?? item.kind
    return item.name + ' · ' + kind + (items.filter(e => e.name === item.name).length > 1 ? ' · ' + item.id : '')
  }
  const disabled = !!node.locked
  const choose = (id: string) => {
    setPending(undefined)
    if (!id) {
      onUpdate({equipmentId: undefined})
      return
    }
    const item = items.find(e => e.id === id)
    if (!item) return
    const changesTarget = equipmentSlots(node.widgetId).some(k =>
      node.tagBindings[k] && node.tagBindings[k] !== item.bindings[k])
    if (changesTarget) setPending(item)
    else onUpdate(equipmentPatch(node, item))
  }
  const offered = pending && items.find(item => item.id === pending.id &&
    JSON.stringify(item.bindings) === JSON.stringify(pending.bindings))
  return <div className="hmi-equipment-bind">
    <div className="hmi-binding__head">
      <label className="hmi-section-title" htmlFor="equipment-binding">绑定设备</label>
      <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" onClick={() => controls.open(current)}>
        <IconSliders size={13}/>管理
      </button>
    </div>
    <div className="hmi-binding__row">
      <select id="equipment-binding" className="hmi-input" disabled={disabled} value={offered?.id ?? node.equipmentId ?? ''}
        onChange={e => choose(e.target.value)}>
        <option value="">手动绑定变量</option>
        {node.equipmentId && !current && <option disabled value={node.equipmentId}>设备不可用</option>}
        {items.map(item => {
          const invalid = equipmentErrors(item, controls.items, tags).length > 0
          return <option key={item.id} value={item.id} disabled={invalid}>
            {display(item)}{invalid ? '（配置待检查）' : ''}
          </option>
        })}
      </select>
      <button type="button" className="hmi-icon-btn" aria-label="新建设备" title="用当前变量新建设备" disabled={disabled}
        onClick={() => controls.open(equipmentFromNode(node), node)}><IconPlus size={15}/></button>
    </div>
    {offered && <div className="hmi-binding-confirm" role="alert">
      <strong>将用「{display(offered)}」替换当前绑定</strong>
      {equipmentSlots(node.widgetId).filter(k => node.tagBindings[k] !== offered.bindings[k]).map(k =>
        <div key={k}>{node.tagBindings[k] || '未绑定'} → {offered.bindings[k] || '未绑定'}</div>)}
      <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setPending(undefined)}>取消</button>
      <button type="button" className="hmi-btn hmi-btn--primary hmi-btn--tiny"
        disabled={disabled || !!equipmentErrors(offered,controls.items,tags).length}
        onClick={() => { onUpdate(equipmentPatch(node, offered)); setPending(undefined) }}>确认关联</button>
    </div>}
    {node.equipmentId && !linked && <div role="alert">关联与当前变量不符，请重新选择设备。</div>}
    {linked && <small className="hmi-muted">自动关联 {Object.keys(current.bindings).length} 项 · 选手动可解除关联</small>}
    {shared.length > 0 && <details className="hmi-equipment-shared">
      <summary>{sharedSummary || '同一设备'}</summary>
      {shared.map(e => {
        const label = equipmentEntryLabel(e)
        const repeated = shared.some(other => other !== e && other.screenId === e.screenId &&
          equipmentEntryLabel(other) === label)
        return <div key={JSON.stringify([e.screenId,e.nodeId])}>
          {equipmentScreenName(controls.screens, e.screenId)} · {label}
          {repeated && <small>{e.nodeId}</small>}
          <small>{[e.feedback && '反馈', e.command && '指令'].filter(Boolean).join('、')}</small>
        </div>
      })}
    </details>}
  </div>
}

export function OperationSettings({ node, disabled, onUpdate }: {
  node: ScreenNode; disabled: boolean; onUpdate: (patch: NodePatch) => void
}) {
  const [confirming, setConfirming] = useState<string>()
  const mode = operationMode(node)
  const entryKeys = Object.keys(node.tagBindings).filter(isEntryCondition)
  const fingerprint = JSON.stringify([node.id, node.operationMode, node.tagBindings])
  const needsConfirm = confirming === fingerprint
  return <div className="hmi-operation-mode">
    <label className="hmi-binding__head" htmlFor="entry-mode">
      操作方式 {mode !== 'operate' && <IconLock size={12}/>}
    </label>
    <select className="hmi-input" id="entry-mode" disabled={disabled} value={mode}
      onChange={e => {
        const next = e.target.value as OperationMode
        if (next === 'operate' && entryKeys.length) { setConfirming(fingerprint); return }
        setConfirming(undefined)
        onUpdate({operationMode: next})
      }}>
      <option value="operate">允许操作</option>
      <option value="monitor">仅显示状态</option>
      <option value="conditional">满足条件时允许操作</option>
    </select>
    {needsConfirm && <div className="hmi-binding-confirm" role="alert">
      <div>切换将移除本控件的 {entryKeys.length} 项条件。全局条件仍生效。</div>
      <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setConfirming(undefined)}>取消</button>
      <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--danger" disabled={disabled}
        onClick={() => { setConfirming(undefined); onUpdate(removeEntryConditions(node)) }}>移除并切换</button>
    </div>}
    {mode === 'conditional' && !entryKeys.length && <small role="alert">请在下方添加至少一项许可或联锁</small>}
    {mode === 'monitor' && <small className="hmi-muted">反馈继续同步，此处不能发出指令。</small>}
  </div>
}
