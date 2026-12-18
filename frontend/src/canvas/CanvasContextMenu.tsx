import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { Point, ScreenNode } from '../contracts'
import type { LayoutCommand } from './selectionEditing'
import { getWidgetManifest } from '../core/widgetRegistry'
import {
  IconAlignBottom, IconAlignCenter, IconAlignLeft, IconAlignMiddle, IconAlignRight, IconAlignTop,
  IconBringForward, IconBringToFront, IconCheck, IconCopy, IconCut, IconDistributeX, IconDistributeY,
  IconDuplicate, IconFit, IconGrid, IconGroup, IconInfo, IconLock, IconPaste, IconSelectAll,
  IconSendBackward, IconSendToBack, IconSliders, IconText, IconTrash, IconUngroup,
} from '../app/icons'
import type { IconProps } from '../app/icons'
import './contextMenu.css'

export type CanvasContextMenuTarget =
  | { kind: 'blank'; clientX: number; clientY: number; canvasPoint: Point }
  | { kind: 'edge'; clientX: number; clientY: number; edgeId: string }
  | { kind: 'node'; clientX: number; clientY: number; nodeId: string; groupId: string | null }
  | { kind: 'selection'; clientX: number; clientY: number; nodeIds: string[]; groupId: string | null }

/** 与 `ArrangeMenu` / `selectionLayout.ts` / `selectionEditing.ts` 的 `LayoutCommand` 严格对齐。 */
export type AlignKind = Extract<
  LayoutCommand,
  'alignLeft' | 'alignCenter' | 'alignRight' | 'alignTop' | 'alignMiddle' | 'alignBottom'
>
export type DistributeAxis = Extract<LayoutCommand, 'distributeX' | 'distributeY'>
export type ZOrderCommand = Extract<
  LayoutCommand,
  'bringToFront' | 'bringForward' | 'sendBackward' | 'sendToBack'
>

export interface CanvasContextMenuProps {
  target: CanvasContextMenuTarget | null
  selectedNodes: readonly ScreenNode[]
  canPaste: boolean
  canGroup: boolean
  canUngroup: boolean
  canCopyEdge?: boolean
  showGrid: boolean
  snapEnabled: boolean
  onClose: () => void
  onCopy: () => void
  onCut: () => void
  onPasteAt: (point: Point) => void
  onDuplicate: () => void
  onDelete: () => void
  onSelectAll: () => void
  onAlign: (kind: AlignKind) => void
  onDistribute: (axis: DistributeAxis) => void
  onGroup: () => void
  onUngroup: () => void
  onReorder: (dir: ZOrderCommand) => void
  onToggleLock: (locked: boolean) => void
  onInspectMember: (nodeId: string) => void
  onInsertText: (point: Point) => void
  onFitView: () => void
  onToggleGrid: () => void
  onToggleSnap: () => void
}

const ALIGN_ITEMS: readonly { kind: AlignKind; label: string; Icon: (props: IconProps) => ReactElement }[] = [
  { kind: 'alignLeft', label: '左对齐', Icon: IconAlignLeft },
  { kind: 'alignCenter', label: '水平居中', Icon: IconAlignCenter },
  { kind: 'alignRight', label: '右对齐', Icon: IconAlignRight },
  { kind: 'alignTop', label: '顶对齐', Icon: IconAlignTop },
  { kind: 'alignMiddle', label: '垂直居中', Icon: IconAlignMiddle },
  { kind: 'alignBottom', label: '底对齐', Icon: IconAlignBottom },
]

const DISTRIBUTE_ITEMS: readonly { axis: DistributeAxis; label: string; Icon: (props: IconProps) => ReactElement }[] = [
  { axis: 'distributeX', label: '水平等距', Icon: IconDistributeX },
  { axis: 'distributeY', label: '垂直等距', Icon: IconDistributeY },
]

const ORDER_ITEMS: readonly { dir: ZOrderCommand; label: string; Icon: (props: IconProps) => ReactElement }[] = [
  { dir: 'bringToFront', label: '置顶', Icon: IconBringToFront },
  { dir: 'bringForward', label: '上移', Icon: IconBringForward },
  { dir: 'sendBackward', label: '下移', Icon: IconSendBackward },
  { dir: 'sendToBack', label: '置底', Icon: IconSendToBack },
]

function countUnits(nodes: readonly ScreenNode[]): number {
  const units = new Set<string>()
  for (const node of nodes) {
    // 节点 ID 与组合 ID 在导入画面中可能同名，加前缀区分。
    units.add(node.groupId ? `g:${node.groupId}` : `n:${node.id}`)
  }
  return units.size
}

function nodeCaption(node: ScreenNode): string {
  for (const key of ['label', 'text', 'title'] as const) {
    const raw = node.props[key]
    if (typeof raw === 'string' && raw.trim().length > 0) return raw.trim()
  }
  return node.id
}

function enabledMenuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  if (!menu || typeof menu.querySelectorAll !== 'function') return []
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'))
}

function clampMenuCoords(clientX: number, clientY: number, menu: HTMLElement): { left: number; top: number } {
  const gap = 8
  const vw = window.innerWidth
  const vh = window.innerHeight
  const rect = menu.getBoundingClientRect()
  const width = rect.width || 248
  const height = rect.height || 320

  let left = clientX
  if (left + width > vw - gap) left = clientX - width
  left = Math.max(gap, Math.min(left, vw - width - gap))

  let top = clientY
  if (top + height > vh - gap) top = clientY - height
  top = Math.max(gap, Math.min(top, vh - height - gap))
  return { left, top }
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

export function CanvasContextMenu(props: CanvasContextMenuProps) {
  const {
    target, selectedNodes, canPaste, canGroup, canUngroup, canCopyEdge = false, showGrid, snapEnabled,
    onClose, onCopy, onCut, onPasteAt, onDuplicate, onDelete, onSelectAll,
    onAlign, onDistribute, onGroup, onUngroup, onReorder, onToggleLock,
    onInspectMember, onInsertText, onFitView, onToggleGrid, onToggleSnap,
  } = props

  const menuRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null)
  const modifier = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

  const runAndClose = useCallback((action: () => void) => {
    action()
    onClose()
  }, [onClose])

  useIsomorphicLayoutEffect(() => {
    if (!target || typeof window === 'undefined') {
      setCoords(null)
      return
    }
    const update = () => {
      if (!menuRef.current) return
      setCoords(clampMenuCoords(target.clientX, target.clientY, menuRef.current))
    }
    update()
    // 菜单打开后同步聚焦容器以支持键盘上下导航与 Escape 关闭。
    menuRef.current?.focus({ preventScroll: true })
  }, [target, selectedNodes.length])

  useEffect(() => {
    if (!target || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node | null)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    const onDismiss = () => onClose()
    const onWheel = (event: WheelEvent) => {
      if (menuRef.current?.contains(event.target as Node | null)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('wheel', onWheel, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('wheel', onWheel, true)
    }
  }, [target, onClose])

  if (!target) return null

  const anyLocked = selectedNodes.some((node) => node.locked === true)
  const unitCount = countUnits(selectedNodes)
  const canEdit = !anyLocked
  const canAlign = canEdit && unitCount >= 2
  const canDistribute = canEdit && unitCount >= 3

  const isGroupScene =
    (target.kind === 'node' || target.kind === 'selection') &&
    (target.groupId !== null || canUngroup)
  const isMultiScene = target.kind === 'selection' && !isGroupScene
  const isSingleNodeScene = target.kind === 'node' && !isGroupScene

  const groupMembers = isGroupScene
    ? (target.groupId !== null
      ? selectedNodes.filter((node) => node.groupId === target.groupId)
      : selectedNodes.filter((node) => Boolean(node.groupId)))
    : []
  const displayMembers = groupMembers.length > 0 ? groupMembers : selectedNodes

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    const items = enabledMenuItems(menuRef.current)
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    let next = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      next = current < 0 ? 0 : (current + 1) % items.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = items.length - 1
    }
    if (next >= 0) {
      event.preventDefault()
      items[next]?.focus({ preventScroll: true })
    }
  }

  const menuStyle: CSSProperties = coords
    ? { left: `${coords.left}px`, top: `${coords.top}px` }
    : { left: `${target.clientX}px`, top: `${target.clientY}px` }

  const lockLabel = anyLocked ? '解锁控件' : '锁定控件'

  function renderClipboardSection() {
    return (
      <div className="hmi-ctx-menu__group">
        <button
          type="button"
          role="menuitem"
          className="hmi-ctx-menu__item"
          disabled={!canEdit}
          onClick={() => runAndClose(onCopy)}
        >
          <IconCopy size={14} />
          <span className="hmi-ctx-menu__label">复制</span>
          <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+C</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          className="hmi-ctx-menu__item"
          disabled={!canEdit}
          onClick={() => runAndClose(onCut)}
        >
          <IconCut size={14} />
          <span className="hmi-ctx-menu__label">剪切</span>
          <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+X</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          className="hmi-ctx-menu__item"
          disabled={!canEdit}
          onClick={() => runAndClose(onDuplicate)}
        >
          <IconDuplicate size={14} />
          <span className="hmi-ctx-menu__label">创建副本</span>
          <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+D</kbd>
        </button>
      </div>
    )
  }

  function renderAlignDistributeSection() {
    return (
      <div className="hmi-ctx-menu__block">
        <div className="hmi-ctx-menu__head">
          <span>对齐与分布</span>
          {!canDistribute && <span className="hmi-ctx-menu__sub">等距需 3 单元</span>}
        </div>
        <div className="hmi-ctx-menu__grid3">
          {ALIGN_ITEMS.map(({ kind, label, Icon }) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__tile"
              disabled={!canAlign}
              onClick={() => runAndClose(() => onAlign(kind))}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
        <div className="hmi-ctx-menu__grid2">
          {DISTRIBUTE_ITEMS.map(({ axis, label, Icon }) => (
            <button
              key={axis}
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__cell"
              disabled={!canDistribute}
              onClick={() => runAndClose(() => onDistribute(axis))}
            >
              <Icon size={13} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  function renderLayerAndLockSection() {
    return (
      <>
        <div className="hmi-ctx-menu__block">
          <div className="hmi-ctx-menu__head">
            <span>图层顺序</span>
          </div>
          <div className="hmi-ctx-menu__grid4">
            {ORDER_ITEMS.map(({ dir, label, Icon }) => (
              <button
                key={dir}
                type="button"
                role="menuitem"
                className="hmi-ctx-menu__tile hmi-ctx-menu__tile--compact"
                disabled={!canEdit}
                onClick={() => runAndClose(() => onReorder(dir))}
              >
                <Icon size={13} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="hmi-ctx-menu__sep" role="separator" />
        <div className="hmi-ctx-menu__group">
          <button
            type="button"
            role="menuitem"
            className="hmi-ctx-menu__item"
            onClick={() => runAndClose(() => onToggleLock(!anyLocked))}
          >
            <IconLock size={14} />
            <span className="hmi-ctx-menu__label">{lockLabel}</span>
            <span className="hmi-ctx-menu__state">{anyLocked ? '已锁定' : '可编辑'}</span>
          </button>
        </div>
      </>
    )
  }

  function renderDeleteItem(disabled = !canEdit) {
    return (
      <div className="hmi-ctx-menu__group">
        <button
          type="button"
          role="menuitem"
          className="hmi-ctx-menu__item hmi-ctx-menu__item--danger"
          disabled={disabled}
          onClick={() => runAndClose(onDelete)}
        >
          <IconTrash size={14} />
          <span className="hmi-ctx-menu__label">删除</span>
          <kbd className="hmi-ctx-menu__kbd">Del</kbd>
        </button>
      </div>
    )
  }

  const menuContent = (
    <div
      ref={menuRef}
      className="hmi-ctx-menu"
      role="menu"
      aria-label="画布快捷菜单"
      tabIndex={-1}
      style={menuStyle}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {target.kind === 'blank' && (
        <>
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              disabled={!canPaste}
              onClick={() => runAndClose(() => onPasteAt(target.canvasPoint))}
            >
              <IconPaste size={14} />
              <span className="hmi-ctx-menu__label">在此处粘贴</span>
              <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+V</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              onClick={() => runAndClose(() => onInsertText(target.canvasPoint))}
            >
              <IconText size={14} />
              <span className="hmi-ctx-menu__label">插入文字标注</span>
            </button>
          </div>
          <div className="hmi-ctx-menu__sep" role="separator" />
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              onClick={() => runAndClose(onSelectAll)}
            >
              <IconSelectAll size={14} />
              <span className="hmi-ctx-menu__label">全选</span>
              <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+A</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              onClick={() => runAndClose(onFitView)}
            >
              <IconFit size={14} />
              <span className="hmi-ctx-menu__label">适应画布</span>
            </button>
          </div>
          <div className="hmi-ctx-menu__sep" role="separator" />
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              data-checked={showGrid}
              onClick={() => runAndClose(onToggleGrid)}
            >
              <IconGrid size={14} />
              <span className="hmi-ctx-menu__label">显示网格</span>
              <span className="hmi-ctx-menu__check" aria-hidden="true">
                {showGrid ? <IconCheck size={13} /> : null}
              </span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              data-checked={snapEnabled}
              onClick={() => runAndClose(onToggleSnap)}
            >
              <IconAlignCenter size={14} />
              <span className="hmi-ctx-menu__label">网格吸附</span>
              <span className="hmi-ctx-menu__check" aria-hidden="true">
                {snapEnabled ? <IconCheck size={13} /> : null}
              </span>
            </button>
          </div>
        </>
      )}

      {target.kind === 'edge' && (
        <>
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item"
              disabled={!canCopyEdge}
              onClick={() => { if (canCopyEdge) runAndClose(onCopy) }}
            >
              <IconCopy size={14} />
              <span className="hmi-ctx-menu__label">复制</span>
              <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+C</kbd>
            </button>
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item hmi-ctx-menu__item--danger"
              onClick={() => runAndClose(onDelete)}
            >
              <IconTrash size={14} />
              <span className="hmi-ctx-menu__label">删除连线</span>
              <kbd className="hmi-ctx-menu__kbd">Del</kbd>
            </button>
          </div>
          <div className="hmi-ctx-menu__sep" role="separator" />
          <div className="hmi-ctx-menu__tip">
            <IconInfo size={13} />
            <span>双击连线可直接添加或编辑文字标签</span>
          </div>
        </>
      )}

      {isSingleNodeScene && (
        <>
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item hmi-ctx-menu__item--featured"
              onClick={() => runAndClose(() => onInspectMember(target.nodeId))}
            >
              <IconSliders size={14} />
              <span className="hmi-ctx-menu__label">编辑属性与绑定</span>
            </button>
          </div>
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderClipboardSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderLayerAndLockSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderDeleteItem()}
        </>
      )}

      {isGroupScene && (
        <>
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item hmi-ctx-menu__item--featured"
              disabled={!canUngroup || anyLocked}
              onClick={() => runAndClose(onUngroup)}
            >
              <IconUngroup size={14} />
              <span className="hmi-ctx-menu__label">取消组合</span>
              <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+Shift+G</kbd>
            </button>
          </div>
          {displayMembers.length > 0 && (
            <>
              <div className="hmi-ctx-menu__sep" role="separator" />
              <div className="hmi-ctx-menu__block">
                <div className="hmi-ctx-menu__head">
                  <span>单独编辑成员</span>
                  <span className="hmi-ctx-menu__sub tabular-nums">{displayMembers.length} 项</span>
                </div>
                <div className="hmi-ctx-menu__members">
                  {displayMembers.map((node) => {
                    const kindName = getWidgetManifest(node.widgetId)?.name ?? node.widgetId
                    const caption = nodeCaption(node)
                    return (
                      <button
                        key={node.id}
                        type="button"
                        role="menuitem"
                        className="hmi-ctx-menu__member"
                        onClick={() => runAndClose(() => onInspectMember(node.id))}
                      >
                        <span className="hmi-ctx-menu__member-main">
                          <span className="hmi-ctx-menu__member-caption">{caption}</span>
                          <span className="hmi-ctx-menu__member-kind">{kindName}</span>
                        </span>
                        {node.locked ? <IconLock size={12} className="hmi-ctx-menu__member-lock" /> : null}
                      </button>
                    )
                  })}
                </div>
              </div>
            </>
          )}
          {unitCount >= 2 && (
            <>
              <div className="hmi-ctx-menu__sep" role="separator" />
              {renderAlignDistributeSection()}
            </>
          )}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderClipboardSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderLayerAndLockSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderDeleteItem()}
        </>
      )}

      {isMultiScene && (
        <>
          <div className="hmi-ctx-menu__group">
            <button
              type="button"
              role="menuitem"
              className="hmi-ctx-menu__item hmi-ctx-menu__item--featured"
              disabled={!canGroup || anyLocked}
              onClick={() => runAndClose(onGroup)}
            >
              <IconGroup size={14} />
              <span className="hmi-ctx-menu__label">组合控件</span>
              <kbd className="hmi-ctx-menu__kbd tabular-nums">{modifier}+G</kbd>
            </button>
          </div>
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderAlignDistributeSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderClipboardSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderLayerAndLockSection()}
          <div className="hmi-ctx-menu__sep" role="separator" />
          {renderDeleteItem()}
        </>
      )}
    </div>
  )

  return typeof document !== 'undefined' && document.body
    ? createPortal(menuContent, document.body)
    : menuContent
}
