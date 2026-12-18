import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TagDefinition } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { VARIABLE_DRAG_MIME } from './variableWidget'
import {
  VARIABLE_PAGE_SIZE, VariableLibrary, filterVariables, readDraggedVariable, setVariableDragData, variableSources,
} from './VariableLibrary'
import { WIDGET_DRAG_MIME, WidgetLibrary, readDraggedWidget } from './WidgetLibrary'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function makeTag(over: Partial<TagDefinition> & { id: string }): TagDefinition {
  const base = {
    name: over.id,
    deviceId: 'plc-1',
    access: 'ro' as const,
    dataType: 'float32' as const,
  }
  return { ...base, ...over } as TagDefinition
}

function fakeTransfer(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial))
  return {
    effectAllowed: 'none' as DataTransfer['effectAllowed'],
    setData(type: string, value: string) { store.set(type, value) },
    getData(type: string) { return store.get(type) ?? '' },
    types: [...store.keys()],
    store,
  }
}

describe('variable library helpers & drag MIME isolation', () => {
  it('counts and sorts data sources and filters by search query and source', () => {
    const tags: TagDefinition[] = [
      makeTag({ id: 'T02.Temp', name: '二号油温', deviceId: 'plc-2', unit: '℃', address: { ads: { symbolPath: 'GVL.T2', rawType: 'REAL' } } }),
      makeTag({ id: 'T01.Run', name: '风机运行', deviceId: 'plc-1', dataType: 'bool', group: '主机' }),
      makeTag({ id: 'T01.Volt', name: '母线电压', deviceId: 'plc-1', dataType: 'uint16', unit: 'V' }),
    ]

    expect(variableSources(tags)).toEqual([
      { id: 'plc-1', count: 2 },
      { id: 'plc-2', count: 1 },
    ])
    expect(filterVariables(tags, '', 'plc-1').map((t) => t.id)).toEqual(['T01.Run', 'T01.Volt'])
    expect(filterVariables(tags, 'REAL', '').map((t) => t.id)).toEqual(['T02.Temp'])
    expect(filterVariables(tags, 'float', '').map((t) => t.id)).toEqual(['T02.Temp'])
    expect(filterVariables(tags, '主机', '').map((t) => t.id)).toEqual(['T01.Run'])
  })

  it('keeps variable drag MIME separate from plain text and widget MIME', () => {
    const dt = fakeTransfer()
    setVariableDragData(dt, 'T01.Temp')
    expect(dt.getData(VARIABLE_DRAG_MIME)).toBe('T01.Temp')
    expect(dt.getData('text/plain')).toBe('')
    expect(dt.getData(WIDGET_DRAG_MIME)).toBe('')
    expect(readDraggedVariable(dt)).toBe('T01.Temp')
    expect(readDraggedWidget(dt as unknown as DataTransfer)).toBeNull()

    // 外部纯文本不能被当作变量编号。
    const plain = fakeTransfer({ 'text/plain': 'T01.Temp' })
    expect(readDraggedVariable(plain)).toBeNull()
    // 现有控件拖放仍然有效。
    expect(readDraggedWidget(plain as unknown as DataTransfer)).toBe('T01.Temp')
    const widgetDt = fakeTransfer({ [WIDGET_DRAG_MIME]: 'breaker-qf', 'text/plain': 'breaker-qf' })
    expect(readDraggedVariable(widgetDt)).toBeNull()
    expect(readDraggedWidget(widgetDt as unknown as DataTransfer)).toBe('breaker-qf')
  })
})

describe('VariableLibrary component', () => {
  let renderer: ReturnType<typeof createHookRenderer>
  beforeEach(() => { renderer = createHookRenderer() })
  afterEach(() => { renderer.unmount() })

  type InputProps = { value?: string; 'aria-label'?: string; onChange?: (e: { target: { value: string } }) => void }
  type SelectProps = { value?: string; 'aria-label'?: string; onChange?: (e: { target: { value: string } }) => void }
  type ButtonProps = {
    children?: ReactNode
    disabled?: boolean
    'aria-label'?: string
    onClick?: () => void
  }
  type CardProps = {
    className?: string
    draggable?: boolean
    'data-eligible'?: boolean
    onDragStart?: (e: { dataTransfer: ReturnType<typeof fakeTransfer>; preventDefault: () => void }) => void
    onDragEnd?: () => void
  }

  const searchOf = (tree: ReactNode) =>
    findElement<InputProps>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '搜索变量')

  const sourceSelectOf = (tree: ReactNode) =>
    findElement<SelectProps>(tree, (el) => el.type === 'select' && el.props['aria-label'] === '按数据源筛选')

  const buttonByLabel = (tree: ReactNode, label: string) =>
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props['aria-label'] === label)

  const buttonByText = (tree: ReactNode, text: string) =>
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.children === text)

  const cardContaining = (tree: ReactNode, text: string) =>
    findElement<CardProps>(tree, (el) => el.type === 'li' && String(el.props.className).includes('hmi-varlib__card')
      && JSON.stringify(el.props).includes(text))

  it('shows types, enforces variableWidget eligibility, supports button add and drag, and respects picking', () => {
    const tags: TagDefinition[] = [
      makeTag({
        id: 'T01.Temp', name: '油温', unit: '℃', deviceId: 'ads-1',
        address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'REAL' } },
      }),
      makeTag({ id: 'T01.Run', name: '运行状态', dataType: 'bool', deviceId: 'ads-1' }),
      makeTag({ id: 'T01.Cmd', name: '复位命令', dataType: 'bool', access: 'wo', deviceId: 'ads-1' }),
      makeTag({ id: 'T01.Note', name: '备注文本', dataType: 'string', deviceId: 'sim' }),
    ]
    const onAddVariable = vi.fn()
    const onVariableDrag = vi.fn()
    const draw = (disabled = false) => renderer.render(() =>
      VariableLibrary({ tags, disabled, onAddVariable, onVariableDrag }) as ReactNode,
    )

    const markup = renderToStaticMarkup(<VariableLibrary tags={tags} onAddVariable={onAddVariable} />)
    expect(markup).toContain('拖到控件绑定，拖到空白处新建')
    expect(markup).toContain('float · REAL')
    expect(markup).not.toContain('hmi-varlib__target')
    expect(markup).toContain('只写变量不能创建只读显示控件')
    expect(markup).not.toContain('文本类型没有合适的显示控件')
    expect(markup).toContain('添加变量 备注文本（T01.Note）')
    expect(markup).not.toMatch(/<button[^>]* title=/)

    const tree = draw()
    expect(JSON.stringify(tree)).toContain('新建数值框')
    expect(JSON.stringify(tree)).toContain('新建状态徽标')
    expect(JSON.stringify(tree)).toContain('新建文字标注')

    const numCard = cardContaining(tree, 'T01.Temp')!
    expect(numCard.props.draggable).toBe(true)
    const dt = fakeTransfer()
    numCard.props.onDragStart!({ dataTransfer: dt, preventDefault: vi.fn() })
    expect(dt.getData(VARIABLE_DRAG_MIME)).toBe('T01.Temp')
    expect(dt.getData('text/plain')).toBe('')
    expect(onVariableDrag).toHaveBeenLastCalledWith('T01.Temp')

    numCard.props.onDragEnd!()
    expect(onVariableDrag).toHaveBeenLastCalledWith(null)

    const woCard = cardContaining(tree, 'T01.Cmd')!
    expect(woCard.props.draggable).toBe(false)
    const woPrevent = vi.fn()
    const woDt = fakeTransfer()
    onVariableDrag.mockClear()
    woCard.props.onDragStart!({ dataTransfer: woDt, preventDefault: woPrevent })
    expect(woPrevent).toHaveBeenCalledTimes(1)
    expect(woDt.getData(VARIABLE_DRAG_MIME)).toBe('')
    expect(onVariableDrag).not.toHaveBeenCalled()

    const addTemp = buttonByLabel(tree, '添加变量 油温（T01.Temp）')!
    expect(addTemp.props.disabled).toBe(false)
    addTemp.props.onClick!()
    expect(onAddVariable).toHaveBeenCalledExactlyOnceWith('T01.Temp')

    // 拖动中途被禁用时自动清理拖动状态，且禁用态拒绝重新开始拖动。
    numCard.props.onDragStart!({ dataTransfer: fakeTransfer(), preventDefault: vi.fn() })
    expect(onVariableDrag).toHaveBeenLastCalledWith('T01.Temp')
    const disabledTree = draw(true)
    expect(onVariableDrag).toHaveBeenLastCalledWith(null)
    expect(JSON.stringify(disabledTree)).toContain('选择 AI 目标期间不可新建')
    const disabledCard = cardContaining(disabledTree, 'T01.Temp')!
    expect(disabledCard.props.draggable).toBe(false)
    onVariableDrag.mockClear()
    const disabledPrevent = vi.fn()
    disabledCard.props.onDragStart!({ dataTransfer: fakeTransfer(), preventDefault: disabledPrevent })
    expect(disabledPrevent).toHaveBeenCalledTimes(1)
    expect(onVariableDrag).not.toHaveBeenCalled()
    expect(buttonByLabel(disabledTree, '添加变量 油温（T01.Temp）')!.props.disabled).toBe(true)

    // 卸载时若处于拖动中，应补发 null 防止残留悬停反馈。
    const activeTree = draw(false)
    cardContaining(activeTree, 'T01.Run')!.props.onDragStart!({ dataTransfer: fakeTransfer(), preventDefault: vi.fn() })
    expect(onVariableDrag).toHaveBeenLastCalledWith('T01.Run')
    renderer.unmount()
    expect(onVariableDrag).toHaveBeenLastCalledWith(null)
  })

  it('paginates long variable lists and resets to page 1 when search or source changes', () => {
    const total = VARIABLE_PAGE_SIZE * 2 + 5
    const tags: TagDefinition[] = Array.from({ length: total }, (_, index) => makeTag({
      id: `PLC.Tag${String(index + 1).padStart(3, '0')}`,
      name: `测点 ${index + 1}`,
      deviceId: index < 10 ? 'plc-a' : 'plc-b',
    }))
    const draw = () => renderer.render(() => VariableLibrary({ tags }) as ReactNode)

    let tree = draw()
    expect(JSON.stringify(tree)).toContain('PLC.Tag001')
    expect(JSON.stringify(tree)).not.toContain(`PLC.Tag${String(VARIABLE_PAGE_SIZE + 1).padStart(3, '0')}`)
    expect(buttonByText(tree, '上一页')!.props.disabled).toBe(true)
    expect(buttonByText(tree, '下一页')!.props.disabled).toBe(false)

    buttonByText(tree, '下一页')!.props.onClick!()
    tree = draw()
    expect(JSON.stringify(tree)).toContain(`PLC.Tag${String(VARIABLE_PAGE_SIZE + 1).padStart(3, '0')}`)
    expect(buttonByText(tree, '上一页')!.props.disabled).toBe(false)

    // 切换数据源重置回第 1 页并收起分页条（10 <= 30）。
    sourceSelectOf(tree)!.props.onChange!({ target: { value: 'plc-a' } })
    tree = draw()
    expect(JSON.stringify(tree)).toContain('PLC.Tag001')
    expect(JSON.stringify(tree)).not.toContain('PLC.Tag011')
    expect(buttonByText(tree, '下一页')).toBeUndefined()

    // 切回全部再搜索特定测点。
    sourceSelectOf(tree)!.props.onChange!({ target: { value: '' } })
    searchOf(tree)!.props.onChange!({ target: { value: 'Tag065' } })
    tree = draw()
    expect(JSON.stringify(tree)).toContain('PLC.Tag065')
    expect(JSON.stringify(tree)).not.toContain('PLC.Tag001')
  })

  it('switches WidgetLibrary between widgets and variables tabs cleanly', () => {
    const tags: TagDefinition[] = [makeTag({ id: 'T01.Temp', name: '油温', unit: '℃' })]
    const onAddVariable = vi.fn()
    const onVariableDrag = vi.fn()
    const draw = () => renderer.render(() =>
      WidgetLibrary({ onAdd: () => {}, onAddVariable, onVariableDrag, tags }) as ReactNode,
    )

    let tree = draw()
    expect(findElement<InputProps>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '搜索控件')).toBeDefined()
    expect(findElement(tree, (el) => el.type === VariableLibrary)).toBeUndefined()

    const varTab = findElement<ButtonProps>(tree, (el) =>
      el.type === 'button' && JSON.stringify(el.props.children).includes('"变量"'))!
    varTab.props.onClick!()
    tree = draw()
    const varPanel = findElement<{
      tags: readonly TagDefinition[]
      disabled?: boolean
      onAddVariable?: (id: string) => void
      onVariableDrag?: (id: string | null) => void
    }>(
      tree,
      (el) => el.type === VariableLibrary,
    )
    expect(varPanel).toBeDefined()
    expect(varPanel!.props.tags).toBe(tags)
    expect(varPanel!.props.onAddVariable).toBe(onAddVariable)
    expect(varPanel!.props.onVariableDrag).toBe(onVariableDrag)
    expect(findElement<InputProps>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '搜索控件')).toBeUndefined()
  })
})
