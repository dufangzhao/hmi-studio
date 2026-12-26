import { equipmentScreenName } from '../core/equipment'
import { useEffect, useMemo, useState } from 'react'
import type { EquipmentDefinition, EquipmentUse, ScreenIndexEntry, TagDefinition } from '../contracts'
import { Tooltip } from '../components/Tooltip'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { equipmentErrors, equipmentKinds, equipmentSlots } from '../core/equipment'
import { getWidgetManifest } from '../core/widgetRegistry'
import { VariablePicker } from '../editor/VariablePicker'
import { compatibleTags } from '../editor/tagFilter'
import {
  IconClose, IconLayers, IconLock, IconPlus, IconPulse, IconSave, IconSearch,
  IconSliders, IconSwap, IconTrash, IconWarning,
} from './icons'
import './equipmentManager.css'

export interface EquipmentManagerModalProps {
  equipment: readonly EquipmentDefinition[]
  uses: readonly EquipmentUse[]
  screens: readonly ScreenIndexEntry[]
  tags: readonly TagDefinition[]
  initial?: EquipmentDefinition
  onSave: (next: EquipmentDefinition[], selected?: EquipmentDefinition) => Promise<void>
  onClose: () => void
  onPolicy?: (tagId: string) => void
  disabled?: boolean
}

interface FormState {
  creating: boolean
  draft: EquipmentDefinition
}

function cloneEquipment(item: EquipmentDefinition): EquipmentDefinition {
  return { id: item.id, name: item.name, kind: item.kind, bindings: { ...item.bindings } }
}

function newEquipmentId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return 'e-' + Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

function normalizeKind(kind: string): string {
  if (equipmentKinds.includes(kind)) return kind
  return equipmentKinds[0] ?? kind
}

function blankDraft(equipment: readonly EquipmentDefinition[]): EquipmentDefinition {
  const kind = normalizeKind(equipmentKinds[0] ?? 'breaker-qf')
  return { id: newEquipmentId(), name: '', kind, bindings: {} }
}

function initialForm(equipment: readonly EquipmentDefinition[], initial?: EquipmentDefinition): FormState {
  if (initial) {
    const found = equipment.find(item => item.id === initial.id)
    if (found) return { creating: false, draft: cloneEquipment(found) }
    const kind = normalizeKind(initial.kind)
    const allowed = new Set(equipmentSlots(kind))
    const bindings = Object.fromEntries(
      Object.entries(initial.bindings ?? {}).filter(([key]) => allowed.has(key)),
    )
    return {
      creating: true,
      draft: { id: newEquipmentId(), name: initial.name ?? '', kind, bindings },
    }
  }
  if (equipment.length === 0) return { creating: true, draft: blankDraft(equipment) }
  return { creating: false, draft: cloneEquipment(equipment[0]) }
}

function describeFailure(cause: unknown): string {
  if (cause instanceof Error && cause.message) return cause.message
  return String(cause)
}

function kindIcon(kind: string) {
  if (kind === 'vfd-converter') return <IconPulse size={12} />
  if (['breaker-qf', 'disconnector-qs', 'contactor-km', 'load-switch-ql', 'earth-switch', 'switch-pair'].includes(kind)) {
    return <IconSwap size={12} />
  }
  return <IconSliders size={12} />
}

export function EquipmentManagerModal({
  equipment,
  uses,
  screens,
  tags,
  initial,
  onSave,
  onClose,
  onPolicy,
  disabled = false,
}: EquipmentManagerModalProps) {
  const [form, setForm] = useState<FormState>(() => initialForm(equipment, initial))
  const [query, setQuery] = useState('')
  const [fromControl, setFromControl] = useState(!!initial && form.creating)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const { creating, draft } = form
  const inboundLocked = busy || disabled
  const usages = useMemo(
    () => creating ? [] : uses.filter(use => use.equipmentId === draft.id),
    [creating, draft.id, uses],
  )
  const inUse = usages.length > 0
  const formLocked = inboundLocked || inUse || confirmDelete
  const errors = useMemo(() => equipmentErrors(draft, equipment, tags), [draft, equipment, tags])
  const saveDisabled = inboundLocked || confirmDelete || errors.length > 0

  const slotKeys = equipmentSlots(draft.kind)
  const manifest = getWidgetManifest(draft.kind)
  const tagsById = useMemo(() => new Map(tags.map(tag => [tag.id, tag])), [tags])
  const usageCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const use of uses) {
      if (!use.equipmentId) continue
      counts.set(use.equipmentId, (counts.get(use.equipmentId) ?? 0) + 1)
    }
    return counts
  }, [uses])
  const referencedScreens = useMemo(() => {
    const names: string[] = []
    const seen = new Set<string>()
    for (const use of usages) {
      if (seen.has(use.screenId)) continue
      seen.add(use.screenId)
      names.push(equipmentScreenName(screens, use.screenId))
    }
    return names
  }, [screens, usages])
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const kinds = Array.from(new Set([...equipmentKinds, ...equipment.map(item => item.kind)]))
    return kinds
      .map(kind => ({
        kind,
        title: getWidgetManifest(kind)?.name ?? kind,
        items: equipment.filter(item => item.kind === kind && (
          !needle || [item.name, item.id, getWidgetManifest(item.kind)?.name ?? item.kind]
            .some(text => text.toLowerCase().includes(needle))
        )),
      }))
      .filter(group => group.items.length > 0)
  }, [equipment, query])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (busy || disabled) return
      if (isOpenSelectTarget(event.target)) return
      if (confirmDelete) {
        event.preventDefault()
        setConfirmDelete(false)
        return
      }
      if (typeof document !== 'undefined' &&
        document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, confirmDelete, disabled, onClose])

  function selectExisting(item: EquipmentDefinition) {
    if (inboundLocked || confirmDelete) return
    setFromControl(false)
    setForm({ creating: false, draft: cloneEquipment(item) })
    setSaveError(null)
    setConfirmDelete(false)
  }

  function startCreate() {
    if (inboundLocked || confirmDelete) return
    setFromControl(false)
    setForm({ creating: true, draft: blankDraft(equipment) })
    setSaveError(null)
    setConfirmDelete(false)
  }

  function changeKind(nextKind: string) {
    if (inboundLocked || inUse || !equipmentKinds.includes(nextKind)) return
    if (nextKind !== draft.kind) setFromControl(false)
    const allowed = new Set(equipmentSlots(nextKind))
    setForm(prev => ({
      creating: prev.creating,
      draft: {
        ...prev.draft,
        kind: nextKind,
        bindings: Object.fromEntries(
          Object.entries(prev.draft.bindings).filter(([key]) => allowed.has(key)),
        ),
      },
    }))
    setSaveError(null)
  }

  function setBinding(slotKey: string, tagId: string | null) {
    if (formLocked) return
    setForm(prev => {
      const bindings = { ...prev.draft.bindings }
      if (tagId) bindings[slotKey] = tagId
      else delete bindings[slotKey]
      return { ...prev, draft: { ...prev.draft, bindings } }
    })
    setSaveError(null)
  }

  async function handleSave() {
    if (saveDisabled) return
    setBusy(true)
    setSaveError(null)
    try {
      const saved = { ...cloneEquipment(draft), name: draft.name.trim() }
      const next = form.creating
        ? [...equipment, saved]
        : equipment.map(item => item.id === saved.id ? saved : item)
      await onSave(next, fromControl || !initial || !creating ? saved : undefined)
    } catch (cause) {
      setSaveError(`保存失败：${describeFailure(cause)}`)
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    if (inboundLocked || creating || inUse) return
    setBusy(true)
    setSaveError(null)
    try {
      const next = equipment.filter(item => item.id !== draft.id)
      await onSave(next)
      setConfirmDelete(false)
    } catch (cause) {
      setConfirmDelete(false)
      setSaveError(`删除失败：${describeFailure(cause)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (!inboundLocked && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="hmi-dialog hmi-eqm-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设备管理"
        data-creating={creating || undefined}
        data-equipment-id={draft.id}
      >
        <header className="hmi-dialog__head hmi-eqm-head">
          <span className="hmi-eqm-head__icon" aria-hidden="true">
            <IconLayers size={16} />
          </span>
          <span className="hmi-dialog__title">设备管理</span>
          <span className="hmi-eqm-head__sub">在多个画面共用一套变量</span>
          <Tooltip content="关闭（Esc）">
            <button
              type="button"
              className="hmi-icon-btn hmi-eqm-close"
              aria-label="关闭"
              disabled={busy}
              onClick={onClose}
            >
              <IconClose size={14} />
            </button>
          </Tooltip>
        </header>

        <div className="hmi-eqm-body">
          <aside className="hmi-eqm-side" aria-label="设备列表与搜索">
            <div className="hmi-eqm-side__head">
              <label className="hmi-search hmi-eqm-search">
                <IconSearch size={13} />
                <input
                  type="search"
                  aria-label="搜索设备"
                  placeholder="搜索设备名称或类型"
                  value={query}
                  disabled={inboundLocked}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="hmi-btn hmi-btn--primary hmi-eqm-new"
                data-active={creating || undefined}
                disabled={inboundLocked}
                onClick={startCreate}
              >
                <IconPlus size={13} />
                <span>新建</span>
              </button>
            </div>

            <div className="hmi-eqm-list" role="list" aria-label="设备">
              {groups.length === 0 ? (
                <p className="hmi-muted hmi-eqm-empty">
                  {equipment.length === 0 ? '暂无设备，点击「新建」添加。' : '没有匹配的设备。'}
                </p>
              ) : groups.map(group => (
                <section key={group.kind} className="hmi-eqm-group" data-kind={group.kind} aria-label={group.title}>
                  <div className="hmi-eqm-group__head">
                    <span className="hmi-eqm-group__icon" aria-hidden="true">{kindIcon(group.kind)}</span>
                    <span>{group.title}</span>
                    <span className="hmi-eqm-group__count tabular-nums">{group.items.length}</span>
                  </div>
                  {group.items.map(item => {
                    const active = !creating && item.id === draft.id
                    const count = usageCounts.get(item.id) ?? 0
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="hmi-eqm-item"
                        data-equipment-id={item.id}
                        data-active={active || undefined}
                        aria-current={active || undefined}
                        disabled={inboundLocked}
                        onClick={() => selectExisting(item)}
                      >
                        <span className="hmi-eqm-item__text">
                          <span className="hmi-eqm-item__name">{item.name || '未命名设备'}</span>
                        </span>
                        <span className="hmi-eqm-item__uses tabular-nums">{count} 个控件</span>
                      </button>
                    )
                  })}
                </section>
              ))}
            </div>
          </aside>

          <section className="hmi-eqm-editor" aria-label="设备配置">
            <div className="hmi-eqm-editor__head">
              <div className="hmi-eqm-editor__title">
                <span className="hmi-section-title">{creating ? '新建设备' : '编辑设备'}</span>
              </div>
              {creating && <span className="hmi-badge hmi-eqm-draft-badge">未保存</span>}
            </div>

            <div className="hmi-eqm-fields">
              <label className="hmi-eqm-field">
                <span className="hmi-eqm-field__label">设备类型</span>
                <select
                  className="hmi-input"
                  aria-label="设备类型"
                  value={draft.kind}
                  disabled={formLocked}
                  onChange={(event) => changeKind(event.target.value)}
                >
                  {equipmentKinds.map(kind => (
                    <option key={kind} value={kind}>{getWidgetManifest(kind)?.name ?? kind}</option>
                  ))}
                </select>
              </label>
              <label className="hmi-eqm-field">
                <span className="hmi-eqm-field__label">设备名称<span className="hmi-eqm-req" aria-hidden="true">*</span></span>
                <input
                  className="hmi-input"
                  aria-label="设备名称"
                  placeholder="请输入设备名称"
                  autoComplete="off"
                  value={draft.name}
                  disabled={inboundLocked || confirmDelete}
                  onChange={(event) => {
                    const name = event.target.value
                    setForm(prev => ({ ...prev, draft: { ...prev.draft, name } }))
                    setSaveError(null)
                  }}
                />
              </label>
            </div>

            {!creating && (
              <div className="hmi-eqm-usage" data-inuse={inUse} role="note">
                <div className="hmi-eqm-usage__line">
                  <span>已关联控件 <strong className="tabular-nums">{usages.length}</strong> 个</span>
                  {referencedScreens.length > 0 && (
                    <span title={referencedScreens.join('、')}>引用画面：{referencedScreens.join('、')}</span>
                  )}
                </div>
                {inUse ? (
                  <p className="hmi-eqm-usage__lock">
                    <IconLock size={12} />
                    <span>可以改名。要更换变量或删除设备，请先在画面中解除关联并保存。</span>
                  </p>
                ) : (
                  <p className="hmi-muted">尚未关联控件</p>
                )}
              </div>
            )}

            <div className="hmi-eqm-slots">
              <div className="hmi-eqm-slots__head">
                <span className="hmi-section-title">关联变量</span>
                <span className="hmi-muted"><span aria-hidden="true">* </span>必填</span>
              </div>
              {slotKeys.length === 0 ? (
                <p className="hmi-muted">当前类型没有可管理的标准变量。</p>
              ) : (
                <>
                  {!slotKeys.some(key => manifest?.tagSlots[key]?.required || key === 'cmd') && (
                    <p className="hmi-eqm-hint">至少绑定一项变量。</p>
                  )}
                  {slotKeys.map(slotKey => {
                    const slot = manifest?.tagSlots[slotKey]
                    const label = slot?.label ?? slotKey
                    const required = !!slot?.required || slotKey === 'cmd'
                    const options = slot ? compatibleTags(tags, slot, '') : []
                    const boundId = draft.bindings[slotKey] ?? ''
                    const boundTag = boundId ? tagsById.get(boundId) : undefined
                    const fallback = !!boundId && !options.some(tag => tag.id === boundId)
                    const selectLocked = formLocked
                    return (
                      <div
                        key={slotKey}
                        className="hmi-eqm-slot"
                        data-slot={slotKey}
                        data-required={required || undefined}
                      >
                        <div className="hmi-eqm-slot__label">
                          <span className="hmi-eqm-slot__name">
                            {label}
                            {required && <span className="hmi-eqm-req" aria-hidden="true">*</span>}
                          </span>
                          {slot && (
                            <span
                              className="hmi-badge hmi-badge--dir"
                              data-dir={slot.direction}
                              title={slot.direction === 'read' ? '只读' : '可写'}
                            >
                              {slot.direction === 'read' ? '只读' : '写入'}
                            </span>
                          )}
                        </div>
                        <div className="hmi-eqm-slot__control">
                          <VariablePicker options={options} onPick={tagId => setBinding(slotKey, tagId)}>
                            <select
                              className="hmi-input"
                              aria-label={`${label}变量`}
                              value={boundId}
                              disabled={selectLocked}
                              onChange={(event) => setBinding(slotKey, event.target.value || null)}
                            >
                              <option value="">{required ? '请选择变量' : '未绑定'}</option>
                              {options.map(tag => (
                                <option key={tag.id} value={tag.id}>{`${tag.name} · ${tag.id}`}</option>
                              ))}
                              {fallback && (
                                <option value={boundId}>
                                  {boundTag ? `${boundTag.name} · ${boundId}` : `${boundId}（点表中不存在）`}
                                </option>
                              )}
                            </select>
                          </VariablePicker>
                          {boundTag && slot?.direction === 'write' && (
                            <div className="hmi-eqm-slot__policy">
                              <span className="hmi-muted tabular-nums">
                                许可 {boundTag.permissives?.length ?? 0} · 联锁 {boundTag.interlocks?.length ?? 0}
                              </span>
                              {onPolicy && (
                                <button
                                  type="button"
                                  className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                                  disabled={inboundLocked}
                                  title={`编辑 ${boundTag.id} 的点表全局条件（许可与联锁）`}
                                  aria-label={`编辑 ${boundTag.id} 的全局条件`}
                                  onClick={() => onPolicy(boundTag.id)}
                                >
                                  <IconSliders size={12} />
                                  <span>全局条件</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </>
              )}
            </div>

            {errors.length > 0 && (!creating || !!draft.name || Object.keys(draft.bindings).length > 0) && (
              <ul className="hmi-eqm-errors" role="alert" aria-label="设备校验">
                {errors.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}
              </ul>
            )}
            {saveError && (
              <div className="hmi-eqm-save-error" role="alert">
                <IconWarning size={14} />
                <span>{saveError}</span>
              </div>
            )}
          </section>
        </div>

        {confirmDelete && !creating && (
          <div className="hmi-eqm-confirm" role="alertdialog" aria-label="确认删除设备">
            <span className="hmi-eqm-confirm__icon" aria-hidden="true"><IconWarning size={15} /></span>
            <div className="hmi-eqm-confirm__text">
              <strong>确认删除设备「{draft.name || '未命名设备'}」？</strong>
              <span>删除设备后，点表中的变量仍会保留。</span>
            </div>
            <div className="hmi-eqm-confirm__ops">
              <button
                type="button"
                className="hmi-btn hmi-btn--tiny"
                disabled={inboundLocked}
                onClick={() => setConfirmDelete(false)}
              >
                取消删除
              </button>
              <button
                type="button"
                className="hmi-btn hmi-btn--danger hmi-btn--tiny"
                disabled={inboundLocked}
                onClick={() => { void handleDelete() }}
              >
                确认删除
              </button>
            </div>
          </div>
        )}

        <footer className="hmi-dialog__foot hmi-eqm-foot">
          {!creating && !confirmDelete && (
            <button
              type="button"
              className="hmi-btn hmi-btn--danger-outline hmi-eqm-delete"
              disabled={inboundLocked || inUse}
              title={inUse ? '设备正在使用，请先在画面中解除关联并保存' : '删除此设备'}
              onClick={() => setConfirmDelete(true)}
            >
              <IconTrash size={13} />
              <span>删除</span>
            </button>
          )}
          <span className="hmi-eqm-foot__spacer" />
          <button type="button" className="hmi-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="hmi-btn hmi-btn--primary"
            disabled={saveDisabled}
            onClick={() => { void handleSave() }}
          >
            <IconSave size={13} />
            <span>保存</span>
          </button>
        </footer>
      </div>
    </div>
  )
}
