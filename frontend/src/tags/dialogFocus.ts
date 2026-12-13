import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) =>
    !element.hasAttribute('disabled') &&
    element.getAttribute('aria-hidden') !== 'true' &&
    !element.closest('[inert]') &&
    element.getClientRects().length > 0)
}

export function focusFirst(root: HTMLElement): void {
  const first = focusableElements(root)[0]
  if (first) first.focus({ preventScroll: true })
  else root.focus({ preventScroll: true })
}

/**
 * 原生 `dialog` 的焦点循环兜底。原生模态已经会把 Tab 限制在窗口内，
 * 这里再处理“焦点落在 dialog 自身/外部”和控件被禁用后焦点丢失的情况。
 */
export function cycleDialogTab(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return
  const dialog = event.currentTarget
  const items = focusableElements(dialog)
  if (items.length === 0) {
    event.preventDefault()
    dialog.focus({ preventScroll: true })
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
