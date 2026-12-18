import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import type { CanvasContextMenuProps, CanvasContextMenuTarget } from './CanvasContextMenu'
import { createHookRenderer, findElement } from '../test/renderHooks'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) return textOf(node.props.children)
  return ''
}

function baseProps(target: CanvasContextMenuTarget, over: Partial<CanvasContextMenuProps> = {}): CanvasContextMenuProps {
  return {
    target,
    selectedNodes: [],
    canPaste: false,
    canGroup: false,
    canUngroup: false,
    showGrid: true,
    snapEnabled: true,
    onClose: vi.fn(),
    onCopy: vi.fn(),
    onCut: vi.fn(),
    onPasteAt: vi.fn(),
    onDuplicate: vi.fn(),
    onDelete: vi.fn(),
    onSelectAll: vi.fn(),
    onAlign: vi.fn(),
    onDistribute: vi.fn(),
    onGroup: vi.fn(),
    onUngroup: vi.fn(),
    onReorder: vi.fn(),
    onToggleLock: vi.fn(),
    onInspectMember: vi.fn(),
    onInsertText: vi.fn(),
    onFitView: vi.fn(),
    onToggleGrid: vi.fn(),
    onToggleSnap: vi.fn(),
    ...over,
  }
}

describe('CanvasContextMenu edge actions', () => {
  it('disables edge copy while keeping delete-edge enabled for the targeted edge', () => {
    const renderer = createHookRenderer()
    const onCopy = vi.fn()
    const onDelete = vi.fn()
    const onClose = vi.fn()
    const props = baseProps(
      { kind: 'edge', clientX: 100, clientY: 80, edgeId: 'edge:a' },
      { onCopy, onDelete, onClose },
    )
    const markup = renderToStaticMarkup(<CanvasContextMenu {...props} />)
    expect(markup).toContain('复制')
    expect(markup).toMatch(/disabled=""[^>]*>[\s\S]*?复制/)
    expect(markup).toContain('删除连线')

    const tree = renderer.render(() => CanvasContextMenu(props) as ReactNode)
    const copy = findElement<{ disabled?: boolean; onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('复制'),
    )!
    expect(copy.props.disabled).toBe(true)
    copy.props.onClick?.()
    expect(onCopy).not.toHaveBeenCalled()

    const remove = findElement<{ disabled?: boolean; onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('删除连线'),
    )!
    expect(remove.props.disabled).not.toBe(true)
    remove.props.onClick?.()
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onCopy).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    renderer.unmount()
  })

  it('can enable edge copy explicitly once single-edge copying is supported', () => {
    const onCopy = vi.fn()
    const renderer = createHookRenderer()
    const props = baseProps(
      { kind: 'edge', clientX: 100, clientY: 80, edgeId: 'edge:a' },
      { canCopyEdge: true, onCopy },
    )
    const tree = renderer.render(() => CanvasContextMenu(props) as ReactNode)
    const copy = findElement<{ disabled?: boolean; onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children).includes('复制'),
    )!
    expect(copy.props.disabled).toBe(false)
    copy.props.onClick?.()
    expect(onCopy).toHaveBeenCalledTimes(1)
    renderer.unmount()
  })
})
