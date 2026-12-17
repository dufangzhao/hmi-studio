import type { ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { DEFAULT_TAG_SORT, EMPTY_TAG_FILTERS, paginate } from './tagFilters'
import { editableDevices, editableTags, runtimeValues } from './tagFixtures'
import { TagSignalTable, type TagSignalTableProps } from './TagSignalTable'
import { TagTableResize, TagTableSettings } from './TagTableControls'
import { columnSize, readTagTablePreferences, TAG_TABLE_COLUMNS } from './tagTableLayout'

vi.mock('react', async (load) => ({
  ...(await import('../test/renderHooks')).mockReactHooks(await load<typeof import('react')>()),
  useId: () => 'tag-columns',
}))

const key = 'hmi.tagTable.columns.v1'
const storage = new Map<string, string>()
let table: ReturnType<typeof createHookRenderer>
let control: ReturnType<typeof createHookRenderer>
let props: TagSignalTableProps

beforeEach(() => {
  table = createHookRenderer()
  control = createHookRenderer()
  storage.clear()
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    localStorage: { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage) },
  }))
  const tags = editableTags()
  props = {
    tags, page: paginate(tags, 1, 50), pageSize: 50, filters: EMPTY_TAG_FILTERS, sort: DEFAULT_TAG_SORT,
    devices: editableDevices(), values: runtimeValues(), selectedId: 'T02.Temp1', changedIds: new Set(['T02.Temp1']),
    draftCount: tags.length, busy: false, onSelect: vi.fn(), onSort: vi.fn(), onFilters: vi.fn(),
    onPage: vi.fn(), onPageSize: vi.fn(), onAdd: vi.fn(), onCopy: vi.fn(), onDelete: vi.fn(),
  }
})

afterEach(() => {
  control.unmount()
  table.unmount()
  vi.unstubAllGlobals()
})

const draw = () => table.render(() => TagSignalTable(props))
const settings = () => findElement<ComponentProps<typeof TagTableSettings>>(draw(), el => el.type === TagTableSettings)!.props
const resize = (label: string) => findElement<ComponentProps<typeof TagTableResize>>(
  draw(), el => el.type === TagTableResize && el.props.label === label,
)!.props

it('列设置只列出九个可选项，隐藏列后表头、数据、空表和完整草稿计数保持一致', () => {
  const panel = () => {
    const options = settings()
    return control.render(() => TagTableSettings(options))
  }
  const button = panel()
  findElement<{ onClick(): void }>(button, el => el.type === 'button')!.props.onClick()
  const menu = renderToStaticMarkup(panel())
  expect(menu.match(/type="checkbox"/g)).toHaveLength(9)
  expect(menu).toContain('固定显示编号和名称')
  const labelPress = {
    target: { closest: (selector: string) => selector.includes('label') ? {} : null },
    preventDefault: vi.fn(),
  }
  findElement<{ onMouseDown(e: typeof labelPress): void }>(panel(), el => el.props.role === 'group')!
    .props.onMouseDown(labelPress)
  expect(labelPress.preventDefault).toHaveBeenCalledOnce()
  for (const column of TAG_TABLE_COLUMNS) {
    if (column.group !== '固定') settings().onToggle(column.key)
  }
  const html = renderToStaticMarkup(draw())
  expect(html.match(/<th /g)).toHaveLength(2)
  expect(html.match(/<td /g)).toHaveLength(6)
  expect(html).toContain('T02 上层油温')
  expect(html).toContain('aria-selected="true"')
  expect(html).not.toContain('62.4 ℃')
  expect(html).toContain('aria-label="搜索变量"')
  expect(html).not.toContain('按类型筛选')
  expect(props.onSelect).not.toHaveBeenCalled()
  expect(props.onFilters).not.toHaveBeenCalled()
  expect(props.onPage).not.toHaveBeenCalled()
  props = { ...props, page: paginate([], 1, 50) }
  expect(renderToStaticMarkup(draw())).toMatch(/草稿共 3 条/)
  expect(renderToStaticMarkup(draw())).toMatch(/colSpan="2".*没有符合当前搜索/)
  const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() }
  panel().props.onKeyDown(escape)
  expect(escape.stopPropagation).toHaveBeenCalledOnce()
  expect(escape.preventDefault).toHaveBeenCalledOnce()
  expect(renderToStaticMarkup(panel())).not.toContain('type="checkbox"')
})

it('隐藏分组后仍可通过方向键选行和切页，搜索保留原分组筛选', () => {
  props = { ...props, filters: { ...EMPTY_TAG_FILTERS, group: 'HV/T02' }, page: paginate(props.tags, 1, 2) }
  settings().onToggle('group')
  const tree = draw()
  const event = { key: 'ArrowDown', preventDefault: vi.fn(), currentTarget: { closest: () => null } }
  findElement<{ onKeyDown(e: typeof event): void }>(tree, el => el.props['data-tag-row'])!.props.onKeyDown(event)
  expect(props.onSelect).toHaveBeenCalledWith('T02.PressureOk')
  findElement<{ onClick(): void }>(tree, el => el.props['aria-label'] === '下一页')!.props.onClick()
  expect(props.onPage).toHaveBeenCalledWith(2)
  const search = findElement<{ onChange(e: { target: { value: string } }): void }>(tree, el => el.props.type === 'search')!
  search.props.onChange({ target: { value: '油温' } })
  expect(props.onFilters).toHaveBeenCalledWith({ ...props.filters, query: '油温' })
})

it('只保存列设置，重开保留隐藏列的宽度，恢复默认同时清除两种偏好', () => {
  resize('类型').onCommit(223)
  settings().onToggle('dataType')
  expect([...storage.keys()]).toEqual([key])
  expect(JSON.parse(storage.get(key)!)).toEqual({ hidden: ['dataType'], widths: { dataType: 223 } })
  table.unmount()
  expect(settings().hidden).toEqual(['dataType'])
  settings().onToggle('dataType')
  expect(resize('类型').width).toBe(223)
  settings().onToggle('unit')
  settings().onReset()
  table.unmount()
  expect(settings().hidden).toEqual([])
  expect(resize('类型').width).toBe(128)
})

it('忽略旧版、损坏内容、未知列和隐藏固定列的请求，并限制异常宽度', () => {
  storage.set('hmi.tagTable.columns.v0', '{"hidden":["reading"]}')
  expect(readTagTablePreferences().hidden).toEqual([])
  storage.set(key, '{')
  expect(readTagTablePreferences()).toEqual({ hidden: [], widths: {} })
  storage.set(key, JSON.stringify({
    hidden: ['id', 'name', 'alarm', 'other', 'alarm'],
    widths: { id: -50, device: '240', unit: 2e8, history: 120.7, other: 300 },
  }))
  expect(readTagTablePreferences()).toEqual({ hidden: ['alarm'], widths: { id: 52, unit: 200, history: 121 } })
})

it('禁用存储仍能调整布局，故障值不会因隐藏和重新显示而变成可信读数', () => {
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked') } })
  const values = runtimeValues()
  values['T02.Temp1'].quality = 'bad'
  props = { ...props, values }
  settings().onToggle('reading')
  resize('编号').onCommit(225)
  expect(resize('编号').width).toBe(225)
  settings().onToggle('reading')
  const html = renderToStaticMarkup(draw())
  expect(html).toContain('故障（不可信）')
  expect(html).toContain('----')
  expect(html).not.toContain('62.4 ℃')
})

it('窄表临时收窄固定列，放宽后恢复已存宽度', () => {
  const [id, name] = TAG_TABLE_COLUMNS
  for (const available of [156, 210, 480, 866]) {
    const fixed = columnSize(id, available, 360).width + columnSize(name, available, 360).width
    expect(available - fixed).toBeGreaterThanOrEqual(Math.min(available - 104, 96))
  }
  expect(columnSize(id, 960, 360).width).toBe(360)
})

function handle() {
  const options = resize('编号')
  const tree = control.render(() => TagTableResize(options))
  const event = {
    pointerId: 3, button: 0, isPrimary: true, clientX: 50, type: 'pointerdown', key: '',
    currentTarget: {
      focus: vi.fn(), setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
    },
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  }
  const node = findElement<Record<string, (e: typeof event) => void>>(tree, el => el.props.role === 'separator')!
  return { event, grip: node.props }
}

it('拖动只在松开时保存，忽略其他指针，键盘调宽与双击恢复不会触发排序或选行', () => {
  const { event, grip } = handle()
  grip.onPointerDown(event)
  grip.onPointerMove({ ...event, type: 'pointermove', clientX: 100 })
  expect(resize('编号').width).toBe(218)
  grip.onPointerUp({ ...event, type: 'pointerup', pointerId: 4 })
  expect(storage.size).toBe(0)
  grip.onPointerUp({ ...event, type: 'pointerup', clientX: 120 })
  expect(readTagTablePreferences().widths.id).toBe(238)
  handle().grip.onKeyDown({ ...event, key: 'ArrowLeft' })
  expect(resize('编号').width).toBe(230)
  handle().grip.onDoubleClick(event)
  expect(resize('编号').width).toBe(168)
  expect(props.onSort).not.toHaveBeenCalled()
  expect(props.onSelect).not.toHaveBeenCalled()
  findElement<{ onClick(): void }>(draw(), el => el.props.className === 'hmi-tagmanager__sort')!.props.onClick()
  expect(props.onSort).toHaveBeenCalledWith('id')
})

it.each(['onPointerCancel', 'onLostPointerCapture', 'onBlur', 'window', 'Escape', 'unmount'])(
  '%s 中断拖动后撤销预览，不响应迟到的移动和松开', (stop) => {
    const { event, grip } = handle()
    grip.onPointerDown(event)
    grip.onPointerMove({ ...event, type: 'pointermove', clientX: 300 })
    expect(resize('编号').width).toBeGreaterThan(168)
    if (stop === 'window') window.dispatchEvent(new Event('blur'))
    else if (stop === 'unmount') control.unmount()
    else if (stop === 'Escape') grip.onKeyDown({ ...event, key: 'Escape' })
    else grip[stop](event)
    grip.onPointerMove({ ...event, type: 'pointermove', clientX: 75 })
    grip.onPointerUp({ ...event, type: 'pointerup', clientX: 75 })
    expect(event.currentTarget.releasePointerCapture).toHaveBeenCalledOnce()
    expect(resize('编号').width).toBe(168)
    expect(storage.size).toBe(0)
  },
)
