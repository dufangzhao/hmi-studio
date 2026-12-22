import type { CanvasCommand } from './selectionEditing'

export type EditorShortcut = CanvasCommand | 'save' | 'undo' | 'redo' | 'batchClone' | 'zoomToFit' | 'shortcutHelp'

const shortcuts = new Map<string, CanvasCommand>([
  ['a', 'selectAll'], ['c', 'copy'], ['x', 'cut'], ['v', 'paste'], ['d', 'duplicate'],
])

export function editorShortcut(event: KeyboardEvent): EditorShortcut | undefined {
  if (event.defaultPrevented || event.altKey || event.isComposing || event.keyCode === 229) return
  const key = event.key?.toLowerCase()
  const modified = event.ctrlKey || event.metaKey
  if (modified && key === 's') return 'save'
  const target = event.target as HTMLElement | null
  if (target?.isContentEditable || target?.closest?.(
    'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="listbox"]',
  )) return
  if (modified && (key === 'z' || key === 'y')) return key === 'y' || event.shiftKey ? 'redo' : 'undo'
  if (target?.closest?.('aside, [role="dialog"], [role="alertdialog"], [role="menu"], .hmi-overlay-stack')) return
  // Text selected by dragging across the chat or a read-only field may leave focus on the body.
  if (window.getSelection?.()?.isCollapsed === false) return
  if (modified && key === 'g') return event.shiftKey ? 'ungroup' : 'group'
  if (!modified && key === '?') return 'shortcutHelp'
  if (!modified && event.shiftKey) {
    if (key === 'd') return 'batchClone'
    if (key === '!' || key === '1' || event.code === 'Digit1') return 'zoomToFit'
    return
  }
  if (event.shiftKey) return
  if (modified) return shortcuts.get(key)
  if (key === 'escape') return 'clear'
  if (key === 'delete' || key === 'backspace') return 'delete'
}
