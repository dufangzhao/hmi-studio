import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import type { CanvasBatchPatch, CanvasCommand } from '../canvas/selectionEditing'
import type { ScreenJson, ScreenNode } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { IconGroup, IconLock, IconUngroup } from '../app/icons'

export interface BatchDraft {
  dx: string
  dy: string
  width: string
  height: string
}

export type BatchField = keyof BatchDraft

export const EMPTY_BATCH_DRAFT: BatchDraft = { dx: '', dy: '', width: '', height: '' }

export type BatchDraftValidation =
  | { ok: true; empty: true; patch: CanvasBatchPatch }
  | { ok: true; empty: false; patch: CanvasBatchPatch }
  | { ok: false; errors: Partial<Record<BatchField, string>> }

const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/

const FIELD_LABEL: Record<BatchField, string> = {
  dx: '水平移动',
  dy: '垂直移动',
  width: '宽度',
  height: '高度',
}

function parseFiniteDecimal(raw: string): number | null {
  const trimmed = raw.trim()
  if (!DECIMAL_RE.test(trimmed)) return null
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return null
  return value === 0 ? 0 : value
}

/**
 * 校验批量位置与尺寸草稿：
 * - 留空字段省略，不覆盖原值；
 * - 非法文本、NaN/Infinity 或非正尺寸整体阻断，不写入部分修改；
 * - 不可调整尺寸时忽略宽高字段。
 */
export function parseBatchDraft(
  draft: BatchDraft,
  options: { allowResize?: boolean } = {},
): BatchDraftValidation {
  const allowResize = options.allowResize !== false
  const patch: CanvasBatchPatch = {}
  const errors: Partial<Record<BatchField, string>> = {}

  for (const field of ['dx', 'dy'] as const) {
    if (draft[field].trim() === '') continue
    const value = parseFiniteDecimal(draft[field])
    if (value === null) errors[field] = '请输入有效数字'
    else patch[field] = value
  }

  if (allowResize) {
    for (const field of ['width', 'height'] as const) {
      if (draft[field].trim() === '') continue
      const value = parseFiniteDecimal(draft[field])
      if (value === null) errors[field] = '请输入有效数字'
      else if (value <= 0) errors[field] = field === 'width' ? '宽度必须大于 0' : '高度必须大于 0'
      else patch[field] = value
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors }
  if (Object.keys(patch).length === 0) return { ok: true, empty: true, patch }
  return { ok: true, empty: false, patch }
}

function resolveSelectedNodes(
  selectedNodes: readonly ScreenNode[] | undefined,
  screen: ScreenJson | undefined,
  selectedNodeIds: readonly string[] | undefined,
): readonly ScreenNode[] {
  if (selectedNodes) return selectedNodes
  if (!screen || !selectedNodeIds?.length) return []
  const byId = new Map(screen.nodes.map((node) => [node.id, node]))
  const resolved: ScreenNode[] = []
  for (const id of selectedNodeIds) {
    const found = byId.get(id)
    if (found) resolved.push(found)
  }
  return resolved
}

function memberCaption(node: ScreenNode): string {
  for (const key of ['label', 'text', 'title'] as const) {
    const raw = node.props[key]
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  }
  return node.id
}

function boundSlotCount(node: ScreenNode): number {
  return Object.values(node.tagBindings).filter((id) => typeof id === 'string' && id.trim().length > 0).length
}

const GROUP_CARD_STYLE: CSSProperties = {
  borderColor: 'color-mix(in srgb, var(--hmi-accent) 36%, var(--hmi-border))',
  background: 'color-mix(in srgb, var(--hmi-accent-soft) 55%, var(--hmi-surface))',
}

const GROUP_EXPLAIN_STYLE: CSSProperties = {
  margin: '0 0 10px',
  color: 'var(--hmi-text-muted)',
  fontSize: '11.5px',
  lineHeight: 1.5,
}

const MEMBER_LIST_HEAD_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  margin: '10px 0 6px',
}

const MEMBER_ROW_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
  padding: '7px 8px',
  border: '1px solid var(--hmi-border)',
  borderRadius: 'var(--hmi-radius-md)',
  background: 'var(--hmi-surface)',
}

const MEMBER_INFO_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  minWidth: 0,
  flex: '1 1 auto',
}

const MEMBER_TITLE_STYLE: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: '5px',
  minWidth: 0,
  fontSize: '12px',
  fontWeight: 600,
  color: 'var(--hmi-text-primary)',
}

const MEMBER_META_STYLE: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '5px',
  fontSize: '10.5px',
  color: 'var(--hmi-text-muted)',
}

const TRUNCATE_STYLE: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const LOCK_TAG_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '3px',
  color: 'var(--hmi-alarm-warn)',
  fontWeight: 600,
}

const QUICK_GROUP_BOX_STYLE: CSSProperties = {
  marginTop: '8px',
  paddingTop: '8px',
  borderTop: '1px solid var(--hmi-border)',
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
}

export interface BatchInspectorProps {
  state: CanvasEditorState
  picking?: boolean
  /** 当前选中的节点明细，用于展示组合卡片与组内成员清单。 */
  selectedNodes?: readonly ScreenNode[]
  /** 可选回退：未直接传入 `selectedNodes` 时按 `state.selectedNodeIds` 从画面节点解析。 */
  screen?: ScreenJson
  onBatchEdit?: (patch: CanvasBatchPatch) => void
  onCommand: (command: CanvasCommand) => void
  onInspectMember?: (nodeId: string) => void
  onUngroup?: () => void
  onGroup?: () => void
}

export function BatchInspector({
  state, picking = false, selectedNodes, screen, onBatchEdit, onCommand,
  onInspectMember, onUngroup, onGroup,
}: BatchInspectorProps) {
  const selectionCount = state.selectionCount ?? 0
  const selectedNodeCount = state.selectedNodeCount ?? 0
  const edgeCount = Math.max(0, selectionCount - selectedNodeCount)
  const unitCount = state.selectionUnitCount ?? selectedNodeCount
  const selectionLocked = state.selectionLocked === true
  const canMove = !picking && !selectionLocked && !state.selectedLabelKey && selectedNodeCount > 0
  const canResize = canMove && state.canResizeSelection !== false
  const modifier = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

  const resolvedNodes = resolveSelectedNodes(selectedNodes, screen, state.selectedNodeIds)
  const groupIds = new Set(
    resolvedNodes
      .map((node) => node.groupId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  )
  const allNodesInSameGroup =
    resolvedNodes.length > 0 &&
    resolvedNodes.every((node) => typeof node.groupId === 'string' && node.groupId.length > 0) &&
    groupIds.size === 1
  const groupId = allNodesInSameGroup ? [...groupIds][0] : null
  // 当外部尚未传 `selectedNodes` 但状态明确指示单一组合（canUngroup && unitCount === 1）时也展示组合卡片。
  const showGroupCard =
    (allNodesInSameGroup && groupId !== null) ||
    (resolvedNodes.length === 0 && state.canUngroup === true && unitCount === 1 && selectedNodeCount >= 2)

  const canTriggerUngroup = !picking && !selectionLocked && state.canUngroup !== false
  const canTriggerGroup =
    !picking &&
    !selectionLocked &&
    !showGroupCard &&
    selectedNodeCount >= 2 &&
    (state.canGroup === true ||
      (state.canGroup === undefined && resolvedNodes.length >= 2 && resolvedNodes.every((node) => !node.groupId)))
  const showMixedUngroup =
    !showGroupCard && !canTriggerGroup && state.canUngroup === true && selectedNodeCount >= 2

  const [draft, setDraft] = useState<BatchDraft>(EMPTY_BATCH_DRAFT)
  const [errors, setErrors] = useState<Partial<Record<BatchField, string>>>({})
  const composingRef = useRef(false)

  const selectionKey = `${state.selectedNodeIds?.join(',') ?? ''}:${selectionCount}:${selectedNodeCount}:${Number(selectionLocked)}:${Number(canResize)}`
  useEffect(() => {
    setDraft(EMPTY_BATCH_DRAFT)
    setErrors({})
  }, [selectionKey])

  const activeFields: readonly BatchField[] = canResize ? ['dx', 'dy', 'width', 'height'] : ['dx', 'dy']
  const hasInput = activeFields.some((field) => draft[field].trim() !== '')
  const errorEntries = (Object.entries(errors) as [BatchField, string][]).filter(([, text]) => Boolean(text))
  const hasErrors = errorEntries.length > 0

  const summary = [
    selectedNodeCount > 0 && `${selectedNodeCount} 个控件`,
    edgeCount > 0 && `${edgeCount} 条连线`,
  ].filter(Boolean).join('，')

  function clearDraft() {
    setDraft(EMPTY_BATCH_DRAFT)
    setErrors({})
  }

  function updateField(field: BatchField, value: string) {
    setDraft((current) => ({ ...current, [field]: value }))
    setErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  function submitDraft() {
    if (!canMove) return
    const result = parseBatchDraft(draft, { allowResize: canResize })
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    if (result.empty) {
      setErrors({})
      return
    }
    setErrors({})
    onBatchEdit?.(result.patch)
    setDraft(EMPTY_BATCH_DRAFT)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submitDraft()
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (composingRef.current || event.nativeEvent?.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter') event.preventDefault()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (hasInput || hasErrors) {
        clearDraft()
      } else {
        event.currentTarget?.blur?.()
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      submitDraft()
    }
  }

  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || composingRef.current || event.nativeEvent?.isComposing || event.keyCode === 229) return
    if (event.key !== 'Escape' || picking) return
    event.preventDefault()
    event.stopPropagation()
    onCommand('clear')
  }

  function handleUngroup() {
    if (!canTriggerUngroup) return
    if (onUngroup) onUngroup()
    else onCommand('ungroup')
  }

  function handleGroup() {
    if (!canTriggerGroup) return
    if (onGroup) onGroup()
    else onCommand('group')
  }

  return (
    <div className="hmi-editor__right-body hmi-multiselect" onKeyDown={handlePanelKeyDown}>
      {showGroupCard && (
        <section className="hmi-batch__section hmi-batch__group-card" style={GROUP_CARD_STYLE} aria-label="已组合单元">
          <header className="hmi-batch__head">
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: 'var(--hmi-accent)' }}>
              <IconGroup size={14} />
              <span>已组合单元</span>
            </strong>
            <span className="hmi-badge tabular-nums">
              {resolvedNodes.length || selectedNodeCount} 成员
            </span>
          </header>
          <p style={GROUP_EXPLAIN_STYLE}>
            组合内的控件可作为一个整体拖动、对齐和复制；无需拆散，点击下方任一成员即可单独编辑属性或绑定变量。
          </p>
          <button
            type="button"
            className="hmi-btn hmi-btn--outline"
            style={{ width: '100%', justifyContent: 'center' }}
            disabled={!canTriggerUngroup}
            onClick={handleUngroup}
          >
            <IconUngroup size={14} />
            <span>取消组合</span>
          </button>

          {resolvedNodes.length > 0 && (
            <div>
              <div style={MEMBER_LIST_HEAD_STYLE}>
                <span className="hmi-section-title" style={{ fontSize: '12px' }}>组成员清单</span>
                <span className="hmi-muted" style={{ fontSize: '10.5px' }}>点按单独编辑</span>
              </div>
              <ul className="hmi-varlib__items" aria-label="组成员清单">
                {resolvedNodes.map((node) => {
                  const manifestName = getWidgetManifest(node.widgetId)?.name ?? node.widgetId
                  const caption = memberCaption(node)
                  const slots = boundSlotCount(node)
                  return (
                    <li key={node.id} style={MEMBER_ROW_STYLE}>
                      <div style={MEMBER_INFO_STYLE}>
                        <div style={MEMBER_TITLE_STYLE}>
                          <span style={TRUNCATE_STYLE}>{caption}</span>
                        </div>
                        <div style={MEMBER_META_STYLE}>
                          <span style={TRUNCATE_STYLE}>{manifestName}</span>
                          <span className="hmi-badge hmi-badge--micro tabular-nums">
                            {slots > 0 ? `已绑 ${slots} 槽位` : '未绑定'}
                          </span>
                          {node.locked && (
                            <span style={LOCK_TAG_STYLE} aria-label="已锁定">
                              <IconLock size={11} />
                              <span>已锁定</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                        style={{ flex: 'none', color: 'var(--hmi-accent)' }}
                        disabled={picking || !onInspectMember}
                        onClick={() => onInspectMember?.(node.id)}
                      >
                        编辑成员 →
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          )}
        </section>
      )}

      <section className="hmi-batch__section">
        <header className="hmi-batch__head">
          <strong className="tabular-nums">已选 {summary}</strong>
          {selectedNodeCount > 0 && unitCount < selectedNodeCount && (
            <span className="hmi-badge tabular-nums">{unitCount} 单元</span>
          )}
        </header>
        {picking ? (
          <p className="hmi-batch__notice">正在为 AI 选择目标，已暂停批量编辑。</p>
        ) : selectionLocked ? (
          <p className="hmi-batch__notice">
            <IconLock size={12} />
            <span>选区中有锁定的控件。按住 {modifier} 点击可取消选中。</span>
          </p>
        ) : selectedNodeCount === 0 ? (
          <p className="hmi-batch__hint">当前仅选中连线，可直接删除或按 Esc 取消选择。</p>
        ) : null}

        {canTriggerGroup && (
          <div style={QUICK_GROUP_BOX_STYLE}>
            <p className="hmi-batch__hint" style={{ margin: 0 }}>
              将所选控件编为一个整体，方便同步移动、对齐和复用。
            </p>
            <button
              type="button"
              className="hmi-btn hmi-btn--outline"
              style={{ width: '100%', justifyContent: 'center' }}
              disabled={!canTriggerGroup}
              onClick={handleGroup}
            >
              <IconGroup size={14} />
              <span>组合为整体</span>
            </button>
          </div>
        )}

        {showMixedUngroup && (
          <div style={QUICK_GROUP_BOX_STYLE}>
            <p className="hmi-batch__hint" style={{ margin: 0 }}>
              当前选区包含已有组合；如需重新编组，请先取消已有组合。
            </p>
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost"
              style={{ width: '100%', justifyContent: 'center', border: '1px solid var(--hmi-border)' }}
              disabled={!canTriggerUngroup}
              onClick={handleUngroup}
            >
              <IconUngroup size={14} />
              <span>取消已有组合</span>
            </button>
          </div>
        )}
      </section>

      {selectedNodeCount > 0 && (
        <section className="hmi-batch__section">
          <form className="hmi-batch__form" noValidate onSubmit={handleSubmit}>
            <div className="hmi-batch__group">
              <header className="hmi-batch__head">
                <span className="hmi-section-title">批量移动</span>
                <span className="hmi-muted">相对偏移 · px</span>
              </header>
              <div className="hmi-grid2">
                <label className="hmi-batch__field" htmlFor="batch-dx">
                  <span className="hmi-numfield__label">水平（右为正）</span>
                  <input
                    id="batch-dx"
                    className="hmi-input hmi-input--num tabular-nums"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="留空不改"
                    aria-label="横向偏移 ΔX（px）"
                    aria-invalid={errors.dx ? true : undefined}
                    disabled={!canMove}
                    value={draft.dx}
                    onChange={(event) => updateField('dx', event.target.value)}
                    onKeyDown={handleInputKeyDown}
                    onCompositionStart={() => { composingRef.current = true }}
                    onCompositionEnd={() => { composingRef.current = false }}
                  />
                </label>
                <label className="hmi-batch__field" htmlFor="batch-dy">
                  <span className="hmi-numfield__label">垂直（下为正）</span>
                  <input
                    id="batch-dy"
                    className="hmi-input hmi-input--num tabular-nums"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="留空不改"
                    aria-label="纵向偏移 ΔY（px）"
                    aria-invalid={errors.dy ? true : undefined}
                    disabled={!canMove}
                    value={draft.dy}
                    onChange={(event) => updateField('dy', event.target.value)}
                    onKeyDown={handleInputKeyDown}
                    onCompositionStart={() => { composingRef.current = true }}
                    onCompositionEnd={() => { composingRef.current = false }}
                  />
                </label>
              </div>
            </div>

            <div className="hmi-batch__group">
              <header className="hmi-batch__head">
                <span className="hmi-section-title">批量尺寸</span>
                <span className="hmi-muted">各控件 · px</span>
              </header>
              <div className="hmi-grid2">
                <label className="hmi-batch__field" htmlFor="batch-width">
                  <span className="hmi-numfield__label">宽度</span>
                  <input
                    id="batch-width"
                    className="hmi-input hmi-input--num tabular-nums"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={canResize ? '留空不改' : '不可调'}
                    aria-label="统一宽度 W（px）"
                    aria-invalid={errors.width ? true : undefined}
                    disabled={!canResize}
                    value={draft.width}
                    onChange={(event) => updateField('width', event.target.value)}
                    onKeyDown={handleInputKeyDown}
                    onCompositionStart={() => { composingRef.current = true }}
                    onCompositionEnd={() => { composingRef.current = false }}
                  />
                </label>
                <label className="hmi-batch__field" htmlFor="batch-height">
                  <span className="hmi-numfield__label">高度</span>
                  <input
                    id="batch-height"
                    className="hmi-input hmi-input--num tabular-nums"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={canResize ? '留空不改' : '不可调'}
                    aria-label="统一高度 H（px）"
                    aria-invalid={errors.height ? true : undefined}
                    disabled={!canResize}
                    value={draft.height}
                    onChange={(event) => updateField('height', event.target.value)}
                    onKeyDown={handleInputKeyDown}
                    onCompositionStart={() => { composingRef.current = true }}
                    onCompositionEnd={() => { composingRef.current = false }}
                  />
                </label>
              </div>
              {canMove && !canResize && (
                <p className="hmi-form__hint">所选控件中包含固定尺寸项，仅支持移动。</p>
              )}
            </div>

            {hasErrors && (
              <div className="hmi-batch__errors" role="alert">
                {errorEntries.map(([field, message]) => (
                  <p key={field} className="hmi-form__error">{FIELD_LABEL[field]}：{message}</p>
                ))}
              </div>
            )}

            <div className="hmi-batch__actions">
              <button
                type="submit"
                className="hmi-btn hmi-btn--primary"
                disabled={!canMove || !hasInput}
              >
                应用修改
              </button>
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost"
                disabled={!canMove || (!hasInput && !hasErrors)}
                onClick={clearDraft}
              >
                清空
              </button>
            </div>
          </form>
        </section>
      )}

      <button
        type="button"
        className="hmi-btn hmi-btn--block"
        disabled={picking}
        onClick={() => onCommand('clear')}
      >
        取消选择（Esc）
      </button>
    </div>
  )
}
