import { isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ConflictBar } from '../app/banners'
import { ConfirmDialog } from '../app/confirm'
import { createHookRenderer } from '../test/renderHooks'
import { ConfirmModal, renderConfirmModal } from './ConfirmModal'

vi.mock('react', async () => {
  const { mockReactHooks } = await import('../test/renderHooks')
  return mockReactHooks(await vi.importActual<typeof import('react')>('react'))
})

function findEl<P = Record<string, unknown>>(
  node: ReactNode,
  predicate: (el: ReactElement<P>) => boolean,
): ReactElement<P> | undefined {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return undefined
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findEl(item, predicate)
      if (hit) return hit
    }
    return undefined
  }
  if (isValidElement(node)) {
    const el = node as ReactElement<P & { children?: ReactNode }>
    if (predicate(el)) return el
    return findEl(el.props.children, predicate)
  }
  return undefined
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as ReactElement<{ children?: ReactNode }>).props.children)
  return ''
}

describe('ConfirmModal & unified secondary confirmation popups', () => {
  it('renders alertdialog with semantic tone, backdrop click cancel and busy lock', () => {
    const onCancel = vi.fn()
    const tree = renderConfirmModal({
      title: '确认删除变量',
      ariaLabel: '确认删除',
      tone: 'danger',
      icon: 'trash',
      message: '确认从草稿删除变量 T01？',
      onCancel,
      footer: (
        <>
          <button type="button" onClick={onCancel}>取消</button>
          <button type="button">确认删除</button>
        </>
      ),
    })
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('role="alertdialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('data-tone="danger"')
    expect(html).toContain('hmi-confirm-backdrop')
    expect(html).toContain('hmi-confirm-modal')
    expect(html).toContain('确认删除变量')

    // 点击遮罩本身触发取消，点卡片内部阻止冒泡
    const backdrop = tree as ReactElement<{ onMouseDown: (ev: unknown) => void }>
    const fakeBackdrop = {}
    backdrop.props.onMouseDown({ target: fakeBackdrop, currentTarget: fakeBackdrop, stopPropagation: vi.fn() })
    expect(onCancel).toHaveBeenCalledTimes(1)

    // busy 时点击遮罩不取消
    const onCancelBusy = vi.fn()
    const busyTree = renderConfirmModal({
      title: '保存中',
      busy: true,
      onCancel: onCancelBusy,
      footer: <button type="button">保存</button>,
    }) as ReactElement<{ onMouseDown: (ev: unknown) => void }>
    busyTree.props.onMouseDown({ target: fakeBackdrop, currentTarget: fakeBackdrop, stopPropagation: vi.fn() })
    expect(onCancelBusy).not.toHaveBeenCalled()
  })

  it('ConfirmDialog renders unified modal chrome while preserving primaryAction & cancel behavior', () => {
    const onCancel = vi.fn()
    const onConfirm = vi.fn()
    const renderer = createHookRenderer()
    try {
      const tree = renderer.render(() => ConfirmDialog({
        request: {
          title: '离开编辑模式',
          message: '当前画面有未保存改动。',
          confirmLabel: '放弃修改',
          cancelLabel: '继续编辑',
          tone: 'danger',
          onConfirm,
        },
        onCancel,
      }))
      const html = renderToStaticMarkup(tree)
      expect(html).toContain('hmi-confirm-modal')
      expect(html).toContain('role="alertdialog"')
      expect(html).toContain('data-tone="danger"')
      const confirmBtn = findEl<{ onClick: () => void }>(
        tree,
        (el) => el.type === 'button' && textOf(el) === '放弃修改',
      )!
      confirmBtn.props.onClick()
      expect(onCancel).toHaveBeenCalledTimes(1)
      expect(onConfirm).toHaveBeenCalledTimes(1)
    } finally {
      renderer.unmount()
    }
  })

  it('ConflictBar opens a modal confirmation popup instead of inline button swap for force overwrite', () => {
    const onForce = vi.fn()
    const onReload = vi.fn()
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => ConflictBar({
      conflict: {
        localRevision: 3,
        diskRevision: 4,
        localNodes: 10,
        localEdges: 5,
        diskNodes: 12,
        diskEdges: 6,
        message: '文件已被其他会话更新',
      },
      saving: false,
      onReload,
      onForce,
    }))
    try {
      const initial = draw()
      expect(findEl(initial, (el) => el.type === ConfirmModal)).toBeUndefined()
      const forceBtn = findEl<{ onClick: () => void }>(
        initial,
        (el) => el.type === 'button' && textOf(el).includes('强制覆盖保存'),
      )!
      forceBtn.props.onClick()
      expect(onForce).not.toHaveBeenCalled()

      const withModal = draw()
      const modal = findEl<{ title: string; tone: string; footer: ReactNode }>(
        withModal,
        (el) => el.type === ConfirmModal,
      )
      expect(modal).toBeDefined()
      expect(modal!.props.title).toBe('确认强制覆盖保存')
      expect(modal!.props.tone).toBe('danger')

      const confirmForce = findEl<{ onClick: () => void }>(
        modal!.props.footer,
        (el) => el.type === 'button' && textOf(el).includes('确认强制覆盖'),
      )!
      confirmForce.props.onClick()
      expect(onForce).toHaveBeenCalledTimes(1)
      expect(findEl(draw(), (el) => el.type === ConfirmModal)).toBeUndefined()
    } finally {
      renderer.unmount()
    }
  })
})
