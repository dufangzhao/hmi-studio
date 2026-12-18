import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Point, TagDefinition } from '../contracts'
import { IconClose, IconError, IconInfo, IconPlus, IconRefs, IconSwap, IconWarning } from '../app/icons'
import { formatAdsTypeDisplay } from '../tags/tagType'
import type { VariableBindingOption } from './variableBinding'
import './variableBindingUI.css'

export type VariableDropTone = 'bind' | 'choose' | 'reject' | 'create'

export interface VariableDropHintProps {
  client: Point
  tone: VariableDropTone
  message: string
}

export interface VariableBindingDialogProps {
  widgetName: string
  nodeId: string
  tag: TagDefinition
  options: readonly VariableBindingOption[]
  tags: ReadonlyMap<string, TagDefinition>
  onConfirm: (key: string) => void
  onCancel: () => void
}

export interface BindingDialogDecision {
  single: boolean
  activeOption: VariableBindingOption | null
  isDuplicate: boolean
  isReplace: boolean
  canSubmit: boolean
  submitLabel: '绑定' | '替换绑定'
  title: string
}

const HINT_OFFSET_X = 14
const HINT_OFFSET_Y = 18
const HINT_MARGIN = 12
const DEFAULT_HINT_SIZE = { width: 260, height: 36 }
const FALLBACK_VIEWPORT = { width: 1440, height: 900 }
const RANDOM_NODE_ID_RE = /^n-[0-9a-f]{32}$/i
const HAS_CJK_RE = /[\u4e00-\u9fff]/
const useClientLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

let dialogSeq = 0

/** 识别画布自动生成的 32 位十六进制随机节点 ID，避免在标题栏挤占空间。 */
export function isRandomNodeId(nodeId: string): boolean {
  return RANDOM_NODE_ID_RE.test(nodeId)
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function readViewport(): { width: number; height: number } {
  if (typeof window === 'undefined') return FALLBACK_VIEWPORT
  return {
    width: window.innerWidth || FALLBACK_VIEWPORT.width,
    height: window.innerHeight || FALLBACK_VIEWPORT.height,
  }
}

/** 计算悬停提示在视口内的固定坐标：默认贴近指针右下方，靠边时翻折并夹在安全边距内。 */
export function computeDropHintPosition(
  client: Point,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): Point {
  const width = Math.max(0, size.width)
  const height = Math.max(0, size.height)
  const maxX = Math.max(HINT_MARGIN, viewport.width - width - HINT_MARGIN)
  const maxY = Math.max(HINT_MARGIN, viewport.height - height - HINT_MARGIN)

  let x = client.x + HINT_OFFSET_X
  if (x + width + HINT_MARGIN > viewport.width) {
    x = client.x - width - HINT_OFFSET_X
  }
  x = Math.min(maxX, Math.max(HINT_MARGIN, x))

  let y = client.y + HINT_OFFSET_Y
  if (y + height + HINT_MARGIN > viewport.height) {
    y = client.y - height - HINT_OFFSET_Y
  }
  y = Math.min(maxY, Math.max(HINT_MARGIN, y))

  return { x: Math.round(x), y: Math.round(y) }
}

/** 统一计算绑定确认/选择窗口的提交条件、标题与主按钮文案。 */
export function bindingDialogState(
  options: readonly VariableBindingOption[],
  tagId: string,
  selectedKey: string | null,
): BindingDialogDecision {
  const single = options.length === 1
  const activeOption = single
    ? options[0]
    : (selectedKey ? options.find((option) => option.key === selectedKey) ?? null : null)
  const isDuplicate = activeOption !== null && activeOption.currentId === tagId
  const isReplace = activeOption !== null && Boolean(activeOption.currentId) && activeOption.currentId !== tagId
  const canSubmit = activeOption !== null && !isDuplicate
  const submitLabel: '绑定' | '替换绑定' = isReplace ? '替换绑定' : '绑定'

  let title = '选择绑定位置'
  if (single) {
    if (isReplace) title = '替换变量绑定'
    else if (isDuplicate) title = '变量已绑定'
    else title = '确认绑定变量'
  }

  return { single, activeOption, isDuplicate, isReplace, canSubmit, submitLabel, title }
}

function defaultSelectedKey(options: readonly VariableBindingOption[], tagId: string): string | null {
  if (options.length === 1 && options[0].currentId !== tagId) return options[0].key
  return null
}

function focusableElements(root: HTMLElement): HTMLElement[] {
  if (typeof root.querySelectorAll !== 'function') return []
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) =>
    !element.hasAttribute('disabled') &&
    element.getAttribute('aria-hidden') !== 'true' &&
    (typeof element.getClientRects !== 'function' || element.getClientRects().length > 0) &&
    (typeof element.closest !== 'function' || !element.closest('[inert]')))
}

function focusFirst(dialog: HTMLDialogElement): void {
  const first = focusableElements(dialog)[0]
  if (first) first.focus({ preventScroll: true })
  else dialog.focus?.({ preventScroll: true })
}

function cycleDialogTab(event: ReactKeyboardEvent<HTMLDialogElement>): void {
  if (event.key !== 'Tab') return
  const dialog = event.currentTarget
  const items = focusableElements(dialog)
  if (items.length === 0) {
    event.preventDefault()
    dialog.focus?.({ preventScroll: true })
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = typeof document === 'undefined' ? null : document.activeElement
  const outside = !active || active === dialog || !dialog.contains(active)
  if (event.shiftKey) {
    if (outside || active === first) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    }
    return
  }
  if (outside || active === last) {
    event.preventDefault()
    first.focus({ preventScroll: true })
  }
}

function renderHintIcon(tone: VariableDropTone) {
  if (tone === 'bind') return <IconRefs size={14} />
  if (tone === 'choose') return <IconSwap size={14} />
  if (tone === 'reject') return <IconError size={14} />
  return <IconPlus size={14} />
}

/** 拖动变量悬停画布时的跟随提示：贴近指针、避开视口边缘、绝不截获指针事件。 */
export function VariableDropHint({ client, tone, message }: VariableDropHintProps) {
  const hintRef = useRef<HTMLDivElement>(null)
  const measuredSize = useRef(DEFAULT_HINT_SIZE)

  useClientLayoutEffect(() => {
    const element = hintRef.current
    if (!element || typeof element.getBoundingClientRect !== 'function') return
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      measuredSize.current = { width: rect.width, height: rect.height }
    }
    const next = computeDropHintPosition(client, measuredSize.current, readViewport())
    element.style.left = `${next.x}px`
    element.style.top = `${next.y}px`
  }, [client.x, client.y, message, tone])

  if (!message.trim()) return null

  const initial = computeDropHintPosition(client, measuredSize.current, readViewport())
  const node = (
    <div
      ref={hintRef}
      className="hmi-var-drop-hint"
      data-tone={tone}
      role="status"
      aria-live="polite"
      style={{ left: `${initial.x}px`, top: `${initial.y}px` }}
    >
      <span className="hmi-var-drop-hint__icon" aria-hidden="true">
        {renderHintIcon(tone)}
      </span>
      <span className="hmi-var-drop-hint__text">{message}</span>
    </div>
  )

  return typeof document !== 'undefined' && document.body
    ? createPortal(node, document.body)
    : node
}

function formatTagType(tag: TagDefinition): string {
  return formatAdsTypeDisplay(tag.dataType, tag.address?.ads?.rawType ?? tag.sourceMeta?.rawType)
}

function TagSummaryCard({ roleLabel, cardRole, tagId, tag }: {
  roleLabel: string
  cardRole: 'old' | 'new'
  tagId: string
  tag: TagDefinition | undefined
}) {
  const displayName = tag?.name?.trim() || tagId
  const showSeparateId = Boolean(tag && displayName !== tagId)
  return (
    <div className="hmi-vbind__tag-card" data-role={cardRole}>
      <span className="hmi-vbind__tag-role">{roleLabel}</span>
      <span className="hmi-vbind__tag-name" title={displayName}>{displayName}</span>
      {showSeparateId && (
        <span className="hmi-vbind__tag-id tabular-nums" title={tagId}>{tagId}</span>
      )}
      <div className="hmi-vbind__tag-meta">
        {tag ? (
          <>
            <span className="hmi-badge hmi-badge--micro tabular-nums">{formatTagType(tag)}</span>
            {tag.unit ? <span className="tabular-nums">单位：{tag.unit}</span> : null}
          </>
        ) : (
          <span className="hmi-badge hmi-badge--micro">点表中未找到</span>
        )}
      </div>
    </div>
  )
}

function shouldShowSlotKey(
  option: VariableBindingOption,
  labelCounts: ReadonlyMap<string, number>,
): boolean {
  const label = option.label.trim()
  if (!label || label === option.key || label.includes(option.key)) return false
  if ((labelCounts.get(label) ?? 0) > 1) return true
  return !HAS_CJK_RE.test(label)
}

function slotHoverTitle(option: VariableBindingOption): string {
  return option.label.includes(option.key) ? option.label : `${option.label}（${option.key}）`
}

/**
 * 拖放变量到已有控件后的选择/替换确认弹窗。
 *
 * 使用原生 `dialog.showModal()` 且不写冗余 `role="dialog" aria-modal="true"`，
 * 在调用 `onConfirm` 前先关闭自身 `dialog`，确保 App 的 `dialog[open]` 弹窗守卫同步放行本次绑定。
 */
export function VariableBindingDialog({
  widgetName, nodeId, tag, options, tags, onConfirm, onCancel,
}: VariableBindingDialogProps) {
  const [seq] = useState(() => ++dialogSeq)
  const titleId = `hmi-vbind-title-${seq}`
  const descId = `hmi-vbind-desc-${seq}`
  const groupName = `hmi-vbind-slot-${seq}`
  const optionsSignature = `${nodeId}\0${tag.id}\0${options.map((option) => `${option.key}:${option.currentId ?? ''}`).join('\0')}`
  const [selectedKey, setSelectedKey] = useState<string | null>(() => defaultSelectedKey(options, tag.id))
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const firstRadioRef = useRef<HTMLInputElement>(null)
  const focusBeforeOpen = useRef<HTMLElement | null>(null)
  const settledRef = useRef(false)
  const capturedFocusRef = useRef(false)
  const prevSignatureRef = useRef(optionsSignature)

  if (!capturedFocusRef.current && typeof document !== 'undefined') {
    capturedFocusRef.current = true
    const active = document.activeElement
    focusBeforeOpen.current = active && active !== document.body &&
      typeof (active as HTMLElement).focus === 'function' ? active as HTMLElement : null
  }

  useEffect(() => {
    if (prevSignatureRef.current === optionsSignature) return
    prevSignatureRef.current = optionsSignature
    settledRef.current = false
    setSelectedKey(defaultSelectedKey(options, tag.id))
  }, [options, optionsSignature, tag.id])

  const decision = bindingDialogState(options, tag.id, selectedKey)

  const closeNativeDialog = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (dialog.open && typeof dialog.close === 'function') {
      dialog.close()
    }
    if (typeof dialog.removeAttribute === 'function') {
      dialog.removeAttribute('open')
    }
  }, [])

  const dismiss = useCallback(() => {
    if (settledRef.current) return
    settledRef.current = true
    closeNativeDialog()
    onCancel()
  }, [closeNativeDialog, onCancel])

  const submit = useCallback(() => {
    if (settledRef.current || !decision.canSubmit || !decision.activeOption) return
    settledRef.current = true
    // 先同步关闭原生 dialog，移除 dialog[open]，避免 App.runCanvasEdit 弹窗守卫拦截本次提交。
    closeNativeDialog()
    onConfirm(decision.activeOption.key)
  }, [closeNativeDialog, decision.activeOption, decision.canSubmit, onConfirm])

  useClientLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal()
    } else if (typeof dialog.setAttribute === 'function') {
      dialog.setAttribute('open', '')
    }
    if (!decision.single && firstRadioRef.current && !firstRadioRef.current.disabled) {
      firstRadioRef.current.focus({ preventScroll: true })
    } else if (cancelBtnRef.current && !cancelBtnRef.current.disabled) {
      cancelBtnRef.current.focus({ preventScroll: true })
    } else {
      focusFirst(dialog)
    }
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close()
      if (typeof dialog.removeAttribute === 'function') dialog.removeAttribute('open')
      if (typeof document === 'undefined') return
      const target = focusBeforeOpen.current
      focusBeforeOpen.current = null
      const active = document.activeElement
      const shouldRestore = !active || active === document.body || dialog.contains(active)
      if (shouldRestore && target?.isConnected && !dialog.contains(target) &&
        !target.hasAttribute('disabled') && !target.closest('[inert]')) {
        target.focus({ preventScroll: true })
      }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- 弹窗挂载/卸载时打开并恢复焦点

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape') {
      if (event.nativeEvent?.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
      return
    }
    cycleDialogTab(event)
  }

  const singleOption = decision.single ? options[0] : null
  const firstEnabledIndex = options.findIndex((option) => option.currentId !== tag.id)
  const labelCounts = new Map<string, number>()
  for (const option of options) {
    const label = option.label.trim()
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  }
  const showNodeId = !isRandomNodeId(nodeId) && widgetName.trim() !== nodeId.trim()
  const widgetTitle = showNodeId ? widgetName : `${widgetName}（${nodeId}）`

  return (
    <dialog
      ref={dialogRef}
      className="hmi-dialog hmi-vbind-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        dismiss()
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        dismiss()
      }}
      onKeyDown={handleDialogKeyDown}
    >
      <form className="hmi-vbind-dialog__form" onSubmit={handleFormSubmit}>
        <header className="hmi-dialog__head hmi-vbind-dialog__head">
          <div className="hmi-vbind-dialog__head-titles">
            <span className="hmi-dialog__title" id={titleId}>{decision.title}</span>
            <span className="hmi-vbind-dialog__target" id={descId}>
              <span className="hmi-vbind-dialog__widget" title={widgetTitle}>{widgetName}</span>
              {showNodeId && (
                <span className="hmi-vbind-dialog__node-id tabular-nums" title={nodeId}>{nodeId}</span>
              )}
            </span>
          </div>
          <button type="button" className="hmi-icon-btn" aria-label="关闭" onClick={dismiss}>
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body hmi-vbind-dialog__body">
          {options.length === 0 ? (
            <p className="hmi-muted">当前控件没有可用的兼容绑定位置。</p>
          ) : singleOption ? (
            <>
              <div className="hmi-vbind__slot-bar">
                <span className="hmi-vbind__slot-caption">绑定用途</span>
                <span className="hmi-vbind__slot-name" title={slotHoverTitle(singleOption)}>
                  {singleOption.label}
                </span>
                {shouldShowSlotKey(singleOption, labelCounts) && (
                  <span className="hmi-vbind__slot-key tabular-nums">{singleOption.key}</span>
                )}
                {!singleOption.currentId && (
                  <span className="hmi-vbind__status" data-state="empty">未绑定</span>
                )}
                {decision.isDuplicate && (
                  <span className="hmi-vbind__status" data-state="duplicate">已绑定此变量</span>
                )}
              </div>

              {decision.isReplace && singleOption.currentId ? (
                <div className="hmi-vbind__compare">
                  <TagSummaryCard
                    roleLabel="原变量"
                    cardRole="old"
                    tagId={singleOption.currentId}
                    tag={tags.get(singleOption.currentId)}
                  />
                  <span className="hmi-vbind__arrow" aria-hidden="true">→</span>
                  <TagSummaryCard
                    roleLabel="新变量"
                    cardRole="new"
                    tagId={tag.id}
                    tag={tag}
                  />
                </div>
              ) : (
                <TagSummaryCard
                  roleLabel={decision.isDuplicate ? '当前变量' : '新变量'}
                  cardRole="new"
                  tagId={tag.id}
                  tag={tag}
                />
              )}

              {decision.isDuplicate && (
                <p className="hmi-vbind__duplicate-alert" role="status">
                  <IconInfo size={14} />
                  <span>该位置已绑定此变量，不可重复提交。</span>
                </p>
              )}

              {singleOption.note && (
                <p className="hmi-vbind__note" role="note">
                  <IconWarning size={14} />
                  <span>{singleOption.note}</span>
                </p>
              )}
            </>
          ) : (
            <>
              <TagSummaryCard
                roleLabel="新变量"
                cardRole="new"
                tagId={tag.id}
                tag={tag}
              />

              <fieldset className="hmi-vbind__fieldset">
                <legend className="hmi-vbind__legend">绑定用途</legend>
                <div className="hmi-vbind__options">
                  {options.map((option, index) => {
                    const duplicate = option.currentId === tag.id
                    const occupied = Boolean(option.currentId) && !duplicate
                    const selected = selectedKey === option.key && !duplicate
                    const currentTag = option.currentId ? tags.get(option.currentId) : undefined
                    const currentName = currentTag?.name?.trim() || option.currentId
                    return (
                      <label
                        key={option.key}
                        className="hmi-vbind__option"
                        data-selected={selected ? 'true' : undefined}
                        data-disabled={duplicate ? 'true' : undefined}
                      >
                        <input
                          ref={index === firstEnabledIndex ? firstRadioRef : undefined}
                          className="hmi-vbind__radio"
                          type="radio"
                          name={groupName}
                          value={option.key}
                          checked={selected}
                          disabled={duplicate}
                          onChange={() => {
                            if (!duplicate) setSelectedKey(option.key)
                          }}
                        />
                        <div className="hmi-vbind__option-body">
                          <div className="hmi-vbind__option-head">
                            <span className="hmi-vbind__option-label" title={slotHoverTitle(option)}>
                              {option.label}
                            </span>
                            {shouldShowSlotKey(option, labelCounts) && (
                              <span className="hmi-vbind__slot-key tabular-nums">{option.key}</span>
                            )}
                            <span
                              className="hmi-vbind__status"
                              data-state={duplicate ? 'duplicate' : occupied ? 'occupied' : 'empty'}
                            >
                              {duplicate ? '已绑定此变量' : occupied ? '已占用' : '未绑定'}
                            </span>
                          </div>
                          {option.currentId && (
                            <div className="hmi-vbind__current">
                              <span>{duplicate ? '当前变量：' : '原变量：'}</span>
                              <span className="hmi-vbind__current-name" title={currentName}>{currentName}</span>
                              {currentTag && currentName !== option.currentId && (
                                <span className="hmi-vbind__current-id tabular-nums" title={option.currentId}>
                                  {option.currentId}
                                </span>
                              )}
                              {currentTag?.unit ? <span className="tabular-nums">（{currentTag.unit}）</span> : null}
                              {!currentTag && <span className="hmi-badge hmi-badge--micro">点表中未找到</span>}
                            </div>
                          )}
                          {option.note && (
                            <div className="hmi-vbind__note hmi-vbind__option-note" role="note">
                              <IconWarning size={13} />
                              <span>{option.note}</span>
                            </div>
                          )}
                        </div>
                      </label>
                    )
                  })}
                </div>
              </fieldset>
            </>
          )}
        </div>

        <footer className="hmi-dialog__foot hmi-vbind-dialog__foot">
          <button ref={cancelBtnRef} type="button" className="hmi-btn" onClick={dismiss}>
            取消
          </button>
          <button
            type="submit"
            className="hmi-btn hmi-btn--primary"
            disabled={!decision.canSubmit}
            onClick={submit}
          >
            {decision.submitLabel}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
