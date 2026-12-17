import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { IconSliders } from '../app/icons'
import { Tooltip } from '../components/Tooltip'
import { TAG_TABLE_COLUMNS } from './tagTableLayout'
import type { TagTableKey } from './tagTableLayout'

interface SettingsProps {
  hidden: readonly TagTableKey[]
  onToggle: (key: TagTableKey) => void
  onReset: () => void
}

export function TagTableSettings({ hidden, onToggle, onReset }: SettingsProps) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    const button = trigger.current
    const menu = panel.current
    if (!open || !button || !menu) return
    const dialog = button.closest('dialog')

    // 留在原生 dialog 的焦点范围内。用视口坐标避开工具栏和表格的滚动裁切。
    const position = () => {
      const anchor = button.getBoundingClientRect()
      const bounds = dialog?.getBoundingClientRect()
      const left = (bounds?.left ?? 0) + 8
      const right = (bounds?.right ?? window.innerWidth) - 8
      const above = anchor.top - (bounds?.top ?? 0) - 14
      const below = (bounds?.bottom ?? window.innerHeight) - anchor.bottom - 14
      const down = below >= menu.scrollHeight + 2 || below >= above
      menu.style.maxHeight = `${Math.max(0, down ? below : above)}px`
      menu.style.left = `${Math.max(left, Math.min(anchor.left, right - menu.offsetWidth))}px`
      menu.style.top = `${down ? anchor.bottom + 6 : anchor.top - menu.offsetHeight - 6}px`
      menu.style.visibility = 'visible'
    }
    const outside = (event: Event) => {
      const target = event.target as Node
      if (menu.contains(target) || button.contains(target)) return
      if (event.type === 'pointerdown' && target === dialog) {
        // 遮罩点击只收起列设置，不再产生关闭父窗口的 mousedown。
        event.preventDefault()
        close()
      } else setOpen(false)
    }
    position()
    menu.querySelector('input')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open])

  return (
    <div className="hmi-tag-table__settings" onKeyDown={(event) => {
      if (open && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
      <button ref={trigger} type="button" className="hmi-btn" aria-expanded={open}
        aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
        <IconSliders size={13} /> 列设置
      </button>
      {open && (
        <div ref={panel} id={id} role="group" aria-label="变量表列设置" className="hmi-tag-table__panel"
          onMouseDown={(event) => {
            // 点击选项文字时，先让 label 转发 click，避免焦点先回到 dialog 导致面板关闭。
            if (!(event.target as HTMLElement).closest('input, button')) event.preventDefault()
          }}>
          <div className="hmi-muted">固定显示编号和名称</div>
          {(['变量信息', '运行信息'] as const).map((group) => (
            <fieldset key={group}>
              <legend>{group}</legend>
              {TAG_TABLE_COLUMNS.filter(column => column.group === group).map(({ key, label }) => (
                <label key={key}>
                  <input type="checkbox" checked={!hidden.includes(key)} onChange={() => onToggle(key)} />
                  {label}
                </label>
              ))}
            </fieldset>
          ))}
          <div className="hmi-tag-table__panel-actions">
            <Tooltip content="显示全部列并恢复默认列宽">
              <button type="button" className="hmi-btn hmi-btn--link" onClick={onReset}>恢复默认</button>
            </Tooltip>
            <button type="button" className="hmi-btn" onClick={close}>完成</button>
          </div>
        </div>
      )}
    </div>
  )
}

interface ResizeProps {
  label: string
  min: number
  max: number
  width: number
  onPreview: (width: number | null) => void
  onCommit: (width?: number) => void
}

export function TagTableResize({ label, min, max, width, onPreview, onCommit }: ResizeProps) {
  const drag = useRef<{ pointerId: number; start: number; width: number; cancel: () => void }>()
  const clamp = (value: number) => Math.max(min, Math.min(max, Math.round(value)))
  useEffect(() => () => drag.current?.cancel(), [])

  function start(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || !event.isPrimary || drag.current) return
    event.preventDefault()
    event.stopPropagation()
    const { pointerId, currentTarget: handle } = event
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(pointerId)
    function cancel() {
      drag.current = undefined
      window.removeEventListener('blur', cancel)
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
      onPreview(null)
    }
    drag.current = { pointerId, start: event.clientX, width, cancel }
    window.addEventListener('blur', cancel)
  }

  function resize(event: PointerEvent<HTMLSpanElement>) {
    const active = drag.current
    if (active?.pointerId !== event.pointerId) return
    const next = clamp(active.width + event.clientX - active.start)
    if (event.type === 'pointerup') {
      active.cancel()
      if (next !== active.width) onCommit(next)
    } else onPreview(next)
  }

  function cancel(event: PointerEvent<HTMLSpanElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current.cancel()
  }

  function keyDown(event: KeyboardEvent<HTMLSpanElement>) {
    if (drag.current) {
      if (event.key !== 'Escape') return
      drag.current.cancel()
    } else {
      const adjust = (next: number) => {
        if (next !== width) onCommit(next)
      }
      switch (event.key) {
        case 'ArrowLeft': adjust(clamp(width - 8)); break
        case 'ArrowRight': adjust(clamp(width + 8)); break
        case 'Home': adjust(min); break
        case 'End': adjust(max); break
        case 'Enter': onCommit(); break
        default: return
      }
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <Tooltip content="拖动或按左右方向键调整列宽，双击或按 Enter 恢复默认">
      <span role="separator" tabIndex={0} className="hmi-tag-table__resize" aria-orientation="vertical"
        aria-label={`调整${label}列宽`} aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
        aria-valuetext={`${width} 像素`}
        onPointerDown={start} onPointerMove={resize} onPointerUp={resize}
        onPointerCancel={cancel} onLostPointerCapture={cancel} onBlur={() => drag.current?.cancel()}
        onDoubleClick={() => onCommit()} onKeyDown={keyDown} />
    </Tooltip>
  )
}
