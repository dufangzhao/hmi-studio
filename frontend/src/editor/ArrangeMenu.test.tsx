import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { ArrangeMenu, arrangeCommandState } from './ArrangeMenu'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function baseState(over: Partial<CanvasEditorState> = {}): CanvasEditorState {
  return {
    selectedNodeId: null,
    selectedEdgeId: null,
    dirty: false,
    canUndo: false,
    canRedo: false,
    ...over,
  }
}

describe('arrangeCommandState', () => {
  it('disables everything when no node is selected or only edges are selected', () => {
    const empty = arrangeCommandState(baseState())
    expect(empty.any).toBe(false)
    expect(Object.values(empty.commands).every((enabled) => !enabled)).toBe(true)

    const edgesOnly = arrangeCommandState(baseState({ selectionCount: 2, selectedNodeCount: 0 }))
    expect(edgesOnly.any).toBe(false)
  })

  it('enables only layer ordering for a single loose node', () => {
    const one = arrangeCommandState(baseState({
      selectedNodeId: 'n1', selectionCount: 1, selectedNodeCount: 1, selectionUnitCount: 1,
      canGroup: false, canUngroup: false,
    }))
    expect(one.any).toBe(true)
    expect(one.order).toBe(true)
    expect(one.align).toBe(false)
    expect(one.distribute).toBe(false)
    expect(one.group).toBe(false)
    expect(one.ungroup).toBe(false)
    expect(one.commands.bringToFront).toBe(true)
    expect(one.commands.alignLeft).toBe(false)
  })

  it('requires at least two units to align and three units to distribute, treating groups as single units', () => {
    const twoLoose = arrangeCommandState(baseState({
      selectionCount: 2, selectedNodeCount: 2, selectionUnitCount: 2, canGroup: true, canUngroup: false,
    }))
    expect(twoLoose.align).toBe(true)
    expect(twoLoose.distribute).toBe(false)
    expect(twoLoose.group).toBe(true)
    expect(twoLoose.ungroup).toBe(false)

    const threeLoose = arrangeCommandState(baseState({
      selectionCount: 3, selectedNodeCount: 3, selectionUnitCount: 3, canGroup: true, canUngroup: false,
    }))
    expect(threeLoose.align).toBe(true)
    expect(threeLoose.distribute).toBe(true)
    expect(threeLoose.group).toBe(true)

    // 单个组合内含 3 个节点：仅 1 个单元，只能取消组合与调层级，不能对齐/分布/再组合。
    const oneGroup = arrangeCommandState(baseState({
      selectionCount: 3, selectedNodeCount: 3, selectionUnitCount: 1, canGroup: false, canUngroup: true,
    }))
    expect(oneGroup.align).toBe(false)
    expect(oneGroup.distribute).toBe(false)
    expect(oneGroup.group).toBe(false)
    expect(oneGroup.ungroup).toBe(true)
    expect(oneGroup.order).toBe(true)

    // 一个组合 + 一个散节点：2 个单元，可对齐、取消组合与调层级，不可分布或再组合。
    const groupPlusLoose = arrangeCommandState(baseState({
      selectionCount: 3, selectedNodeCount: 3, selectionUnitCount: 2, canGroup: false, canUngroup: true,
    }))
    expect(groupPlusLoose.align).toBe(true)
    expect(groupPlusLoose.distribute).toBe(false)
    expect(groupPlusLoose.group).toBe(false)
    expect(groupPlusLoose.ungroup).toBe(true)
  })

  it('gives lock, label selection and AI picking priority over selection counts', () => {
    const three = baseState({
      selectionCount: 3, selectedNodeCount: 3, selectionUnitCount: 3, canGroup: true, canUngroup: true,
    })
    expect(arrangeCommandState({ ...three, selectionLocked: true }).any).toBe(false)
    expect(arrangeCommandState({ ...three, selectedLabelKey: 'overlay:0' }).any).toBe(false)
    expect(arrangeCommandState(three, true).any).toBe(false)
  })
})

describe('ArrangeMenu interaction', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  type ButtonProps = {
    children?: ReactNode
    disabled?: boolean
    role?: string
    'aria-label'?: string
    'aria-expanded'?: boolean
    onClick?: () => void
    onKeyDown?: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void
  }

  type MenuProps = {
    role?: string
    onKeyDown?: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void
  }

  const triggerOf = (tree: ReactNode) =>
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '排列')

  const menuOf = (tree: ReactNode) =>
    findElement<MenuProps>(tree, (el) => el.type === 'div' && el.props.role === 'menu')

  const itemByText = (tree: ReactNode, text: string) =>
    findElement<ButtonProps>(tree, (el) =>
      el.type === 'button' && el.props.role === 'menuitem' && JSON.stringify(el.props.children).includes(text))

  it('opens on click, exposes all 14 actions with accurate disabled states, and dispatches commands', () => {
    const onCommand = vi.fn()
    const state = baseState({
      selectionCount: 2, selectedNodeCount: 2, selectionUnitCount: 2, canGroup: true, canUngroup: false,
    })
    const draw = (nextState = state, picking = false) => renderer.render(() =>
      ArrangeMenu({ state: nextState, picking, modifier: 'Ctrl', onCommand }) as ReactNode,
    )

    let tree = draw()
    expect(triggerOf(tree)?.props.disabled).toBe(false)
    expect(menuOf(tree)).toBeUndefined()

    triggerOf(tree)!.props.onClick!()
    tree = draw()
    expect(menuOf(tree)).toBeDefined()
    expect(triggerOf(tree)?.props['aria-expanded']).toBe(true)

    for (const label of [
      '左对齐', '水平居中', '右对齐', '顶对齐', '垂直居中', '底对齐',
      '水平等距', '垂直等距', '组合', '取消组合', '置顶', '上移一层', '下移一层', '置底',
    ]) {
      expect(itemByText(tree, label)).toBeDefined()
    }

    expect(itemByText(tree, '左对齐')!.props.disabled).toBe(false)
    expect(itemByText(tree, '水平等距')!.props.disabled).toBe(true)
    expect(itemByText(tree, '组合')!.props.disabled).toBe(false)
    expect(itemByText(tree, '取消组合')!.props.disabled).toBe(true)
    expect(itemByText(tree, '置顶')!.props.disabled).toBe(false)

    // 禁用项不会派发命令。
    itemByText(tree, '水平等距')!.props.onClick!()
    expect(onCommand).not.toHaveBeenCalled()

    // 启用项派发命令并收起菜单。
    itemByText(tree, '左对齐')!.props.onClick!()
    expect(onCommand).toHaveBeenCalledExactlyOnceWith('alignLeft')
    tree = draw()
    expect(menuOf(tree)).toBeUndefined()
  })

  it('supports keyboard open and Escape dismissal without leaking to the canvas', () => {
    const onCommand = vi.fn()
    const state = baseState({
      selectionCount: 3, selectedNodeCount: 3, selectionUnitCount: 3, canGroup: true, canUngroup: false,
    })
    const draw = (nextState = state, picking = false) => renderer.render(() =>
      ArrangeMenu({ state: nextState, picking, modifier: 'Ctrl', onCommand }) as ReactNode,
    )

    let tree = draw()
    const prevent = vi.fn()
    const stop = vi.fn()
    triggerOf(tree)!.props.onKeyDown!({ key: 'ArrowDown', preventDefault: prevent, stopPropagation: stop })
    expect(prevent).toHaveBeenCalledTimes(1)
    tree = draw()
    expect(menuOf(tree)).toBeDefined()

    const escPrevent = vi.fn()
    const escStop = vi.fn()
    menuOf(tree)!.props.onKeyDown!({ key: 'Escape', preventDefault: escPrevent, stopPropagation: escStop })
    expect(escPrevent).toHaveBeenCalledTimes(1)
    expect(escStop).toHaveBeenCalledTimes(1)
    tree = draw()
    expect(menuOf(tree)).toBeUndefined()

    // 打开后选区变为锁定或进入 AI 拾取时自动收起。
    triggerOf(tree)!.props.onClick!()
    tree = draw()
    expect(menuOf(tree)).toBeDefined()
    tree = draw({ ...state, selectionLocked: true })
    tree = draw({ ...state, selectionLocked: true })
    expect(menuOf(tree)).toBeUndefined()
    expect(triggerOf(tree)?.props.disabled).toBe(true)
  })

  it('keeps native title attributes off toolbar buttons', () => {
    const markup = renderToStaticMarkup(
      <ArrangeMenu
        state={baseState({ selectionCount: 2, selectedNodeCount: 2 })}
        modifier="Ctrl"
        onCommand={() => {}}
      />,
    )
    expect(markup).toContain('aria-label="排列"')
    expect(markup).not.toMatch(/<button[^>]* title=/)
  })
})
