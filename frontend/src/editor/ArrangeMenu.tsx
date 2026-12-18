import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import { createPortal } from 'react-dom'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import type { CanvasCommand, LayoutCommand } from '../canvas/selectionEditing'
import { Tooltip } from '../components/Tooltip'
import {
  IconAlignBottom, IconAlignCenter, IconAlignLeft, IconAlignMiddle, IconAlignRight, IconAlignTop,
  IconBringForward, IconBringToFront, IconChevronDown, IconDistributeX, IconDistributeY,
  IconGroup, IconLayers, IconSendBackward, IconSendToBack, IconUngroup,
} from '../app/icons'
import type { IconProps } from '../app/icons'

export interface ArrangeAvailability {
  any: boolean
  align: boolean
  distribute: boolean
  group: boolean
  ungroup: boolean
  order: boolean
  reason: string | null
  commands: Record<LayoutCommand, boolean>
}

/** 统一计算“排列”菜单及各项命令的可用态；锁定、标签与 AI 拾取状态始终优先。 */
export function arrangeCommandState(state: CanvasEditorState, picking = false): ArrangeAvailability {
  const nodeCount = state.selectedNodeCount ?? Number(!!state.selectedNodeId)
  const unitCount = state.selectionUnitCount ?? nodeCount
  const editable = !picking && !state.selectedLabelKey && !state.selectionLocked

  const align = editable && unitCount >= 2
  const distribute = editable && unitCount >= 3
  const order = editable && nodeCount >= 1
  const group = editable && (state.canGroup ?? (nodeCount >= 2 && unitCount >= 2))
  const ungroup = editable && state.canUngroup === true
  const any = align || distribute || order || group || ungroup

  let reason: string | null = null
  if (picking) reason = '选择 AI 目标期间不可排列'
  else if (state.selectedLabelKey) reason = '标签选中时不可排列控件'
  else if (state.selectionLocked) reason = '选区中有锁定的控件，解锁后可排列'
  else if (nodeCount === 0) reason = '选中控件后可对齐、分布、组合与调整层级'

  const commands: Record<LayoutCommand, boolean> = {
    alignLeft: align,
    alignCenter: align,
    alignRight: align,
    alignTop: align,
    alignMiddle: align,
    alignBottom: align,
    distributeX: distribute,
    distributeY: distribute,
    group,
    ungroup,
    bringToFront: order,
    bringForward: order,
    sendBackward: order,
    sendToBack: order,
  }
  return { any, align, distribute, group, ungroup, order, reason, commands }
}

interface ArrangeItem {
  command: LayoutCommand
  label: string
  Icon: (props: IconProps) => ReactElement
}

const ALIGN_ITEMS: readonly ArrangeItem[] = [
  { command: 'alignLeft', label: '左对齐', Icon: IconAlignLeft },
  { command: 'alignCenter', label: '水平居中', Icon: IconAlignCenter },
  { command: 'alignRight', label: '右对齐', Icon: IconAlignRight },
  { command: 'alignTop', label: '顶对齐', Icon: IconAlignTop },
  { command: 'alignMiddle', label: '垂直居中', Icon: IconAlignMiddle },
  { command: 'alignBottom', label: '底对齐', Icon: IconAlignBottom },
]

const DISTRIBUTE_ITEMS: readonly ArrangeItem[] = [
  { command: 'distributeX', label: '水平等距', Icon: IconDistributeX },
  { command: 'distributeY', label: '垂直等距', Icon: IconDistributeY },
]

const ORDER_ITEMS: readonly ArrangeItem[] = [
  { command: 'bringToFront', label: '置顶', Icon: IconBringToFront },
  { command: 'bringForward', label: '上移一层', Icon: IconBringForward },
  { command: 'sendBackward', label: '下移一层', Icon: IconSendBackward },
  { command: 'sendToBack', label: '置底', Icon: IconSendToBack },
]

export interface ArrangeMenuProps {
  state: CanvasEditorState
  picking?: boolean
  modifier: string
  onCommand: (command: CanvasCommand) => void
}

function clampPosition(trigger: HTMLElement, menu: HTMLElement): { top: number; left: number } {
  const rect = trigger.getBoundingClientRect()
  const box = menu.getBoundingClientRect()
  const gap = 6
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = box.width || 280
  const height = box.height || 310

  let left = rect.left
  if (left + width > vw - gap) left = vw - width - gap
  left = Math.max(gap, left)

  let top = rect.bottom + gap
  if (top + height > vh - gap && rect.top - height - gap >= gap) {
    top = rect.top - height - gap
  }
  top = Math.max(gap, Math.min(top, vh - height - gap))
  return { top, left }
}

function enabledMenuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  if (!menu || typeof menu.querySelectorAll !== 'function') return []
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'))
}

let menuSeq = 0

export function ArrangeMenu({ state, picking = false, modifier, onCommand }: ArrangeMenuProps) {
  const [menuId] = useState(() => `hmi-arrange-menu-${++menuSeq}`)
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<'first' | 'last' | null>(null)

  const availability = arrangeCommandState(state, picking)

  const close = useCallback((restoreFocus = false) => {
    setOpen(false)
    pendingFocus.current = null
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  // 当选区变为锁定、标签、空选或进入 AI 拾取时自动收起菜单。
  useEffect(() => {
    if (!availability.any && open) setOpen(false)
  }, [availability.any, open])

  // 打开时按触发按钮定位，避免被工具栏 overflow-x 裁剪。
  useEffect(() => {
    if (!open || typeof window === 'undefined') {
      setCoords(null)
      return
    }
    const update = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      setCoords(clampPosition(trigger, menu))
    }
    update()
    if (pendingFocus.current) {
      const items = enabledMenuItems(menuRef.current)
      const target = pendingFocus.current === 'last' ? items[items.length - 1] : items[0]
      target?.focus({ preventScroll: true })
      pendingFocus.current = null
    }
    window.addEventListener('resize', update)
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return
      update()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const onPointerDown = (event: Event) => {
      const target = event.target as Node | null
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [close, open])

  function run(command: LayoutCommand) {
    if (!availability.commands[command]) return
    close(true)
    onCommand(command)
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!availability.any) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      pendingFocus.current = event.key === 'ArrowUp' ? 'last' : 'first'
      setOpen(true)
    } else if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      close(false)
      return
    }
    const items = enabledMenuItems(menuRef.current)
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    let nextIndex = -1
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = current < 0 ? 0 : (current + 1) % items.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = items.length - 1
    }
    if (nextIndex >= 0) {
      event.preventDefault()
      items[nextIndex]?.focus({ preventScroll: true })
    }
  }

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      className="hmi-btn hmi-btn--ghost hmi-arrange__trigger"
      data-active={open}
      disabled={!availability.any}
      aria-label="排列"
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      onClick={() => {
        if (!availability.any) return
        if (open) {
          close(false)
        } else {
          pendingFocus.current = 'first'
          setOpen(true)
        }
      }}
      onKeyDown={handleTriggerKeyDown}
    >
      <IconLayers size={14} />
      <span className="hmi-arrange__label">排列</span>
      <IconChevronDown size={12} className="hmi-arrange__caret" />
    </button>
  )

  const menuStyle: CSSProperties | undefined = coords
    ? { top: `${coords.top}px`, left: `${coords.left}px` }
    : undefined

  const menuNode = open && availability.any ? (
    <div
      id={menuId}
      ref={menuRef}
      className="hmi-arrange-menu"
      role="menu"
      aria-label="排列与层级"
      style={menuStyle}
      onKeyDown={handleMenuKeyDown}
    >
      <div className="hmi-arrange-menu__section">
        <div className="hmi-arrange-menu__head">
          <span>对齐</span>
          {!availability.align && <span className="hmi-muted">至少 2 项</span>}
        </div>
        <div className="hmi-arrange-menu__grid3">
          {ALIGN_ITEMS.map(({ command, label, Icon }) => (
            <button
              key={command}
              type="button"
              role="menuitem"
              className="hmi-arrange-menu__tile"
              disabled={!availability.commands[command]}
              onClick={() => run(command)}
            >
              <Icon size={15} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="hmi-arrange-menu__sep" role="separator" />

      <div className="hmi-arrange-menu__section">
        <div className="hmi-arrange-menu__head">
          <span>等距分布</span>
          {!availability.distribute && <span className="hmi-muted">至少 3 项</span>}
        </div>
        <div className="hmi-arrange-menu__grid2">
          {DISTRIBUTE_ITEMS.map(({ command, label, Icon }) => (
            <button
              key={command}
              type="button"
              role="menuitem"
              className="hmi-arrange-menu__cell"
              disabled={!availability.commands[command]}
              onClick={() => run(command)}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="hmi-arrange-menu__sep" role="separator" />

      <div className="hmi-arrange-menu__section">
        <div className="hmi-arrange-menu__head">
          <span>组合</span>
        </div>
        <div className="hmi-arrange-menu__rows">
          <button
            type="button"
            role="menuitem"
            className="hmi-arrange-menu__row"
            disabled={!availability.commands.group}
            aria-keyshortcuts="Control+G Meta+G"
            onClick={() => run('group')}
          >
            <IconGroup size={14} />
            <span>组合</span>
            <kbd className="hmi-arrange-menu__kbd tabular-nums">{modifier}+G</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="hmi-arrange-menu__row"
            disabled={!availability.commands.ungroup}
            aria-keyshortcuts="Control+Shift+G Meta+Shift+G"
            onClick={() => run('ungroup')}
          >
            <IconUngroup size={14} />
            <span>取消组合</span>
            <kbd className="hmi-arrange-menu__kbd tabular-nums">{modifier}+Shift+G</kbd>
          </button>
        </div>
      </div>

      <div className="hmi-arrange-menu__sep" role="separator" />

      <div className="hmi-arrange-menu__section">
        <div className="hmi-arrange-menu__head">
          <span>层级</span>
        </div>
        <div className="hmi-arrange-menu__grid2">
          {ORDER_ITEMS.map(({ command, label, Icon }) => (
            <button
              key={command}
              type="button"
              role="menuitem"
              className="hmi-arrange-menu__cell"
              disabled={!availability.commands[command]}
              onClick={() => run(command)}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  ) : null

  return (
    <>
      <Tooltip content={availability.reason ?? '对齐、分布、组合与层级'} disabled={open}>
        {availability.any ? trigger : <span className="hmi-toolbar__action">{trigger}</span>}
      </Tooltip>
      {menuNode && typeof document !== 'undefined' && document.body
        ? createPortal(menuNode, document.body)
        : menuNode}
    </>
  )
}
