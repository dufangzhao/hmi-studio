import { cloneElement, useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FocusEvent, MouseEvent, PointerEvent, ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { isOpenSelectTarget } from './selectInteraction'
import './tooltip.css'

export interface TooltipProps {
  content: ReactNode
  /** 小节说明支持点按切换，并优先响应 Esc。 */
  mode?: 'default' | 'hint'
  side?: 'top' | 'bottom' | 'left' | 'right'
  disabled?: boolean
  className?: string
  children: ReactElement
}

function position(tip: HTMLElement, anchor: Element, side: TooltipProps['side']) {
  const rect = anchor.getBoundingClientRect()
  const { width, height } = tip.getBoundingClientRect()
  const gap = 8
  const space = {
    top: rect.top, bottom: window.innerHeight - rect.bottom,
    left: rect.left, right: window.innerWidth - rect.right,
  }
  const clamp = (value: number, end: number) => Math.max(gap, Math.min(value, end - gap))
  let x = rect.left + (rect.width - width) / 2
  let y = rect.top + (rect.height - height) / 2
  if (side === 'left' || side === 'right') {
    const opposite = side === 'left' ? 'right' : 'left'
    if (space[side] < width + 2 * gap && space[opposite] > space[side]) side = opposite
    x = side === 'left' ? rect.left - width - gap : rect.right + gap
  } else {
    side ??= 'top'
    const opposite = side === 'top' ? 'bottom' : 'top'
    if (space[side] < height + 2 * gap && space[opposite] > space[side]) side = opposite
    y = side === 'top' ? rect.top - height - gap : rect.bottom + gap
  }
  tip.style.left = `${clamp(x, window.innerWidth - width)}px`
  tip.style.top = `${clamp(y, window.innerHeight - height)}px`
}

function useTooltip(inactive: boolean, hint = false) {
  const id = useId()
  const [anchor, setAnchor] = useState<Element | null>(null)
  const pending = useRef<AbortController>()
  const target = useRef<Element | null>(null)

  const hide = useCallback(() => {
    pending.current?.abort()
    pending.current = undefined
    target.current = null
    setAnchor(null)
  }, [])
  useEffect(() => {
    if (inactive) hide()
    return () => pending.current?.abort()
  }, [inactive, hide])

  function show(element: Element, immediate = false) {
    pending.current?.abort()
    target.current = element
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    if (hint) {
      // A focused button can keep its focus while the pointer enters a different section.
      window.dispatchEvent(new Event('hmi:section-hint'))
      window.addEventListener('hmi:section-hint', hide, { signal })
    }
    function reveal() {
      if (element.isConnected && !element.matches(':disabled')) setAnchor(element)
      else hide()
    }
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      if (hint && !isOpenSelectTarget(event.target)) {
        event.preventDefault()
        event.stopPropagation()
      }
      hide()
    }, { signal, capture: true })
    window.addEventListener('pointerdown', (event) => {
      if (hint && event.composedPath().includes(element)) return
      hide()
    }, { signal, capture: true })
    // Tab may scroll the button into view before focus, then deliver that scroll event afterwards.
    const focusRect = hint && immediate && element.matches(':focus-visible') ? element.getBoundingClientRect() : null
    window.addEventListener('scroll', () => {
      if (focusRect) {
        const rect = element.getBoundingClientRect()
        if (rect.top === focusRect.top && rect.left === focusRect.left) return
      }
      hide()
    }, { signal, capture: true })
    window.addEventListener('resize', hide, { signal })
    window.addEventListener('blur', hide, { signal })
    if (immediate) reveal()
    else {
      const timer = setTimeout(reveal, 350)
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }
  }

  function portal(content: ReactNode, side: TooltipProps['side'] = 'top', className?: string) {
    if (!anchor || inactive) return null
    const dialog = anchor.closest?.('dialog[open]')
    return createPortal(
      <div id={id} role="tooltip" className={className ? `hmi-tooltip ${className}` : 'hmi-tooltip'}
        ref={(tip) => {
          if (!tip) return
          // Native modal dialogs sit above normal body portals, regardless of z-index.
          if (dialog && tip.showPopover && !tip.matches(':popover-open')) {
            tip.popover = 'manual'
            tip.showPopover()
          }
          position(tip, anchor, side)
        }}>
        {content}
      </div>,
      hint && dialog ? dialog : document.body,
    )
  }
  return { id, anchor, target, hide, show, portal }
}

/** Keep the original trigger, its ref, and its place in the flex/grid layout. */
export function Tooltip({ content, side, disabled, className, children, mode }: TooltipProps) {
  const trigger = children.props
  const inactive = !!disabled || !!trigger.disabled || content == null || typeof content === 'boolean' ||
    (typeof content === 'string' && !content.trim())
  const hint = mode === 'hint'
  const { id, anchor, hide, show, portal } = useTooltip(inactive, hint)
  if (inactive) return children

  const describedBy = trigger['aria-describedby']
  const child = cloneElement(children, {
    'aria-describedby': anchor ? [describedBy, id].filter(Boolean).join(' ') : describedBy,
    onPointerEnter(event: PointerEvent) {
      if (event.pointerType !== 'touch') show(event.currentTarget)
      trigger.onPointerEnter?.(event)
    },
    onPointerLeave(event: PointerEvent) {
      // Touch releases the pointer before the tap's click is delivered.
      if (!hint || event.pointerType !== 'touch') hide()
      trigger.onPointerLeave?.(event)
    },
    onPointerDown(event: PointerEvent) {
      if (!hint) hide()
      trigger.onPointerDown?.(event)
    },
    onClick(event: MouseEvent) {
      if (hint && !anchor) show(event.currentTarget, true)
      else hide()
      trigger.onClick?.(event)
    },
    onFocus(event: FocusEvent) {
      if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget, hint)
      trigger.onFocus?.(event)
    },
    onBlur(event: FocusEvent) { hide(); trigger.onBlur?.(event) },
  })
  return <>{child}{portal(content, side, className)}</>
}

/** Adapt button titles in embedded controls that do not yet render Tooltip directly. */
export function ButtonTitleTooltips({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const { anchor, target, show, hide, portal } = useTooltip(false)
  useEffect(() => {
    const container = root.current!
    function migrate(button: HTMLButtonElement) {
      if (!button.hasAttribute('title')) return
      const content = button.title.trim()
      if (content && (!button.hasAttribute('aria-description') ||
        button.getAttribute('aria-description') === button.dataset.hmiTip)) {
        button.setAttribute('aria-description', content)
      }
      button.dataset.hmiTip = content
      button.removeAttribute('title')
    }
    container.querySelectorAll<HTMLButtonElement>('button[title]').forEach(migrate)
    const observer = new MutationObserver((changes) => {
      for (const change of changes) {
        if (change.target instanceof HTMLButtonElement) {
          if (change.target === target.current && (change.target.disabled || change.target.hasAttribute('title'))) hide()
          migrate(change.target)
        }
        change.addedNodes.forEach((node) => {
          if (node instanceof HTMLButtonElement) migrate(node)
          else if (node instanceof Element) node.querySelectorAll<HTMLButtonElement>('button[title]').forEach(migrate)
        })
      }
      if (target.current && !container.contains(target.current)) hide()
    })
    observer.observe(container, { subtree: true, childList: true, attributeFilter: ['title', 'disabled'] })
    return () => observer.disconnect()
  }, [target, hide])

  function enter(source: EventTarget) {
    const button = source instanceof Element ? source.closest<HTMLButtonElement>('button[data-hmi-tip]') : null
    if (!button?.dataset.hmiTip || button.disabled || button === target.current) return
    show(button)
  }
  const content = anchor?.getAttribute('data-hmi-tip')
  return (
    <div ref={root} className="hmi-tooltip-scope"
      onPointerOver={(event) => { if (event.pointerType !== 'touch') enter(event.target) }}
      onPointerOut={(event) => {
        if (!(event.relatedTarget instanceof Node) || !target.current?.contains(event.relatedTarget)) hide()
      }}
      onPointerDown={hide} onClick={hide}
      onFocus={(event) => { if (event.target.matches(':focus-visible')) enter(event.target) }} onBlur={hide}>
      {children}
      {content && portal(content)}
    </div>
  )
}
