import { readFileSync } from 'node:fs'
import type { ComponentProps, ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EquipmentDefinition, EquipmentUse, ScreenIndexEntry, TagDefinition } from '../contracts'
import { VariablePicker } from '../editor/VariablePicker'
import { createHookRenderer } from '../test/renderHooks'
import { EquipmentManagerModal } from './EquipmentManagerModal'

vi.mock('react', async (importOriginal) => ({
  ...(await import('../test/renderHooks')).mockReactHooks(await importOriginal()),
}))

type Props = ComponentProps<typeof EquipmentManagerModal>
type AnyElement = ReactElement<{
  [key: string]: any
  children?: ReactNode
}>

const tags: TagDefinition[] = [
  { id: 'QF1.Status', name: 'QF1 合位', access: 'ro', dataType: 'bool', deviceId: 'dev1' },
  {
    id: 'QF1.Close', name: 'QF1 合闸', access: 'rw', dataType: 'bool', deviceId: 'dev1',
    permissives: ['P1', 'P2'], interlocks: ['L1'],
  },
  { id: 'QF1.Open', name: 'QF1 分闸', access: 'rw', dataType: 'bool', deviceId: 'dev1' },
  { id: 'VFD1.Run', name: 'VFD1 运行', access: 'ro', dataType: 'bool', deviceId: 'dev1' },
  { id: 'VFD1.Freq', name: 'VFD1 频率', access: 'ro', dataType: 'float32', deviceId: 'dev1' },
  { id: 'SP1.Cmd', name: 'SP1 档位指令', access: 'rw', dataType: 'int32', deviceId: 'dev1' },
  { id: 'SP1.Pos', name: 'SP1 档位', access: 'ro', dataType: 'int16', deviceId: 'dev1' },
  { id: 'SP1.Text', name: 'SP1 文本', access: 'rw', dataType: 'string', deviceId: 'dev1' },
]

const screens: ScreenIndexEntry[] = [
  { id: 'main', title: '主接线图', file: 'screens/main.json', kind: 'screen' },
  { id: 'vfd', title: '变频器控制', file: 'screens/vfd.json', kind: 'popup' },
]

function createFakeWindow() {
  const listeners = new Map<string, Set<(event: any) => void>>()
  return {
    addEventListener(type: string, listener: (event: any) => void) {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type: string, listener: (event: any) => void) {
      listeners.get(type)?.delete(listener)
    },
    dispatchEscape(target: unknown = null) {
      const event = {
        key: 'Escape',
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true },
        stopPropagation() { this.stopped = true },
      }
      for (const listener of [...(listeners.get('keydown') ?? [])]) listener(event)
      return event
    },
  }
}

let renderer: ReturnType<typeof createHookRenderer> | undefined
let browser: ReturnType<typeof createFakeWindow>

beforeEach(() => {
  browser = createFakeWindow()
  vi.stubGlobal('window', browser)
  vi.stubGlobal('document', { querySelector: vi.fn(() => null) })
  vi.stubGlobal('crypto', {
    getRandomValues: (array: Uint8Array) => {
      for (let index = 0; index < array.length; index += 1) array[index] = index
      return array
    },
  })
})

afterEach(() => {
  renderer?.unmount()
  renderer = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as AnyElement).props.children)
  }
  return ''
}

function allElements(tree: ReactNode, found: AnyElement[] = []): AnyElement[] {
  if (Array.isArray(tree)) {
    for (const child of tree) allElements(child, found)
  } else if (tree && typeof tree === 'object' && 'props' in tree) {
    const element = tree as AnyElement
    found.push(element)
    allElements(element.props.children, found)
  }
  return found
}

function buttonByText(tree: ReactNode, text: string) {
  return allElements(tree).find(element =>
    element.type === 'button' && textOf(element.props.children).trim() === text)
}

function controlByLabel(tree: ReactNode, type: 'input' | 'select' | 'button' | 'ul', label: string) {
  return allElements(tree).find(element =>
    element.type === type && element.props['aria-label'] === label)
}

function slotRows(tree: ReactNode) {
  return allElements(tree).filter(element => element.props.className === 'hmi-eqm-slot')
}

function mount(props: Props) {
  renderer = createHookRenderer()
  return () => renderer!.render(() => EquipmentManagerModal(props))
}

describe('EquipmentManagerModal', () => {
  it('starts empty lists in create mode, generates a lowercase e- id, validates before save and passes next/selected', async () => {
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const onClose = vi.fn()
    const render = mount({ equipment: [], uses: [], screens, tags, onSave, onClose })

    let tree = render()
    const dialog = allElements(tree).find(element => element.props.role === 'dialog')!
    expect(dialog.props['aria-label']).toBe('设备管理')
    expect(dialog.props['data-creating']).toBe(true)
    expect(dialog.props['data-equipment-id']).toBe('e-0001020304050607')
    expect(controlByLabel(tree, 'input', '设备名称')!.props.value).toBe('')
    expect(controlByLabel(tree, 'select', '设备类型')!.props.value).toBe('breaker-qf')
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'ul', '设备校验')).toBeUndefined()
    expect(slotRows(tree).map(row => row.props['data-slot'])).toEqual(['status', 'cmdClose', 'cmdOpen'])
    expect(buttonByText(tree, '新建')).toBeDefined()
    expect(buttonByText(tree, '取消')).toBeDefined()

    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '1# 进线断路器' } })
    tree = render()
    controlByLabel(tree, 'select', '合闸反馈变量')!.props.onChange({ target: { value: 'QF1.Status' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)

    buttonByText(tree, '保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    const expected: EquipmentDefinition = {
      id: 'e-0001020304050607',
      name: '1# 进线断路器',
      kind: 'breaker-qf',
      bindings: { status: 'QF1.Status' },
    }
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toEqual([expected])
    expect(onSave.mock.calls[0][1]).toEqual(expected)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps the draft and shows the failure when onSave rejects', async () => {
    const existing: EquipmentDefinition = {
      id: 'e-1111', name: '旧名称', kind: 'push-button', bindings: { cmd: 'QF1.Close' },
    }
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    onSave.mockRejectedValueOnce(new Error('磁盘已满'))
    const onClose = vi.fn()
    const render = mount({
      equipment: [existing], uses: [], screens, tags, initial: existing, onSave, onClose,
    })

    let tree = render()
    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '新名称' } })
    tree = render()
    buttonByText(tree, '保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = render()

    expect(controlByLabel(tree, 'input', '设备名称')!.props.value).toBe('新名称')
    const alert = allElements(tree).find(element =>
      element.props.role === 'alert' && textOf(element.props.children).includes('保存失败'))
    expect(alert).toBeDefined()
    expect(textOf(alert)).toContain('磁盘已满')
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0][0].name).toBe('新名称')
    expect(existing.name).toBe('旧名称')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('opens an existing in-use device by id, shows screen titles and lock reason, and allows renaming only', async () => {
    const devA: EquipmentDefinition = {
      id: 'e-aaaa', name: '1# 变频器', kind: 'vfd-converter',
      bindings: { running: 'VFD1.Run', frequency: 'VFD1.Freq' },
    }
    const devB: EquipmentDefinition = {
      id: 'e-bbbb', name: '备用按钮', kind: 'push-button', bindings: { cmd: 'QF1.Close' },
    }
    const uses: EquipmentUse[] = [
      { screenId: 'main', nodeId: 'n1', widgetId: 'vfd-converter', equipmentId: 'e-aaaa', tagBindings: { running: 'VFD1.Run' } },
      { screenId: 'vfd', nodeId: 'n2', widgetId: 'vfd-converter', equipmentId: 'e-aaaa', tagBindings: { frequency: 'VFD1.Freq' } },
      { screenId: 'main', nodeId: 'n3', widgetId: 'push-button', tagBindings: { cmd: 'QF1.Close' } },
    ]
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const render = mount({
      equipment: [devA, devB], uses, screens, tags, initial: devA, onSave, onClose: vi.fn(),
    })

    let tree = render()
    expect(controlByLabel(tree, 'input', '设备名称')!.props.value).toBe('1# 变频器')
    expect(controlByLabel(tree, 'select', '设备类型')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'select', '运行状态变量')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'select', '故障信号变量')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'select', '输出频率变量')!.props.disabled).toBe(true)

    const deleteButton = buttonByText(tree, '删除')!
    expect(deleteButton.props.disabled).toBe(true)
    expect(deleteButton.props.title).toContain('设备正在使用')
    const usage = allElements(tree).find(element => element.props.className === 'hmi-eqm-usage')!
    expect(usage.props['data-inuse']).toBe(true)
    expect(textOf(usage.props.children)).toContain('已关联控件 2 个')
    expect(textOf(usage.props.children)).toContain('引用画面：主接线图、[弹窗] 变频器控制')
    expect(textOf(usage.props.children)).toContain('可以改名。要更换变量或删除设备')

    const itemButtons = allElements(tree).filter(element =>
      element.type === 'button' && element.props['data-equipment-id'])
    expect(textOf(itemButtons.find(element => element.props['data-equipment-id'] === 'e-aaaa')!.props.children))
      .toContain('2 个控件')
    expect(textOf(itemButtons.find(element => element.props['data-equipment-id'] === 'e-bbbb')!.props.children))
      .toContain('0 个控件')

    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '1# 变频器（运行）' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)
    buttonByText(tree, '保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onSave).toHaveBeenCalledTimes(1)
    const [next, selected] = onSave.mock.calls[0]
    expect(next).toHaveLength(2)
    expect(next[0]).toEqual({ ...devA, name: '1# 变频器（运行）' })
    expect(next[1]).toEqual(devB)
    expect(selected).toEqual(next[0])
  })

  it('filters variables with compatibleTags, keeps raw ids, shows policy counts/button and passes raw bindings on save', async () => {
    const spaced: TagDefinition = {
      id: ' QF1.Close ', name: 'QF1 合闸（原始编号）', access: 'rw', dataType: 'bool', deviceId: 'dev1',
      permissives: ['P1', 'P2'], interlocks: ['L1'],
    }
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const onPolicy = vi.fn()
    const render = mount({
      equipment: [], uses: [], screens, tags: [...tags, spaced], onSave, onClose: vi.fn(), onPolicy,
    })

    let tree = render()
    controlByLabel(tree, 'select', '设备类型')!.props.onChange({ target: { value: 'push-button' } })
    tree = render()
    expect(slotRows(tree).map(row => row.props['data-slot'])).toEqual(['cmd', 'feedback'])
    const pickers = allElements(tree).filter(element => element.type === VariablePicker)
    expect(pickers).toHaveLength(2)
    expect(pickers[0].props.options.map((tag: TagDefinition) => tag.id)).not.toContain('QF1.Status')

    const cmdSelect = controlByLabel(tree, 'select', '操作指令变量')!
    const values = allElements(cmdSelect.props.children)
      .filter(element => element.type === 'option')
      .map(element => element.props.value)
    expect(values).toContain(' QF1.Close ')
    expect(values).toContain('QF1.Close')
    expect(values).toContain('QF1.Open')
    expect(values).not.toContain('QF1.Status')
    expect(values).not.toContain('SP1.Cmd')
    expect(values).not.toContain('SP1.Text')
    const spacedOption = allElements(cmdSelect.props.children).find(element =>
      element.type === 'option' && element.props.value === ' QF1.Close ')
    expect(textOf(spacedOption!.props.children)).toBe('QF1 合闸（原始编号） ·  QF1.Close ')

    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '3# 按钮' } })
    tree = render()
    controlByLabel(tree, 'select', '操作指令变量')!.props.onChange({ target: { value: ' QF1.Close ' } })
    tree = render()
    const policy = allElements(tree).find(element => element.props.className === 'hmi-eqm-slot__policy')!
    expect(textOf(policy.props.children)).toContain('许可 2')
    expect(textOf(policy.props.children)).toContain('联锁 1')
    buttonByText(tree, '全局条件')!.props.onClick()
    expect(onPolicy).toHaveBeenCalledWith(' QF1.Close ')

    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)
    buttonByText(tree, '保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    const saved = onSave.mock.calls[0][1]!
    expect(saved.kind).toBe('push-button')
    expect(saved.bindings).toEqual({ cmd: ' QF1.Close ' })
  })

  it('cancels the originating control association after choosing another draft', async () => {
    const other: EquipmentDefinition = {id:'other',name:'另一设备',kind:'vfd-converter',bindings:{running:'VFD1.Run'}}
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const render = mount({ equipment:[other], uses:[], screens, tags,
      initial:{id:'seed',name:'原控件',kind:'breaker-qf',bindings:{}}, onSave,onClose:vi.fn() })
    const existing = allElements(render()).find(el => el.type === 'button' && el.props['data-equipment-id'] === 'other')
    existing!.props.onClick()
    buttonByText(render(),'新建')!.props.onClick()
    controlByLabel(render(),'input','设备名称')!.props.onChange({target:{value:'新设备'}})
    controlByLabel(render(),'select','合闸反馈变量')!.props.onChange({target:{value:'QF1.Status'}})
    buttonByText(render(),'保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve,0))
    expect(onSave.mock.calls[0][0][1].name).toBe('新设备')
    expect(onSave.mock.calls[0][1]).toBeUndefined()
  })

  it('prefills a missing initial device as a new draft with only managed slots and a fresh generated id', async () => {
    const existing: EquipmentDefinition = {
      id: 'e-bbbb', name: '备用按钮', kind: 'push-button', bindings: { cmd: 'QF1.Open' },
    }
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const render = mount({
      equipment: [existing],
      uses: [],
      screens,
      tags,
      initial: {
        id: 'legacy-1',
        name: '预填设备',
        kind: 'push-button',
        bindings: { cmd: 'QF1.Close', interlock: 'QF1.Status' },
      },
      onSave,
      onClose: vi.fn(),
    })

    let tree = render()
    const dialog = allElements(tree).find(element => element.props.role === 'dialog')!
    expect(dialog.props['data-creating']).toBe(true)
    expect(dialog.props['data-equipment-id']).toMatch(/^e-[0-9a-f]{16}$/)
    expect(dialog.props['data-equipment-id']).not.toBe('legacy-1')
    expect(controlByLabel(tree, 'input', '设备名称')!.props.value).toBe('预填设备')
    expect(controlByLabel(tree, 'select', '设备类型')!.props.value).toBe('push-button')
    expect(controlByLabel(tree, 'select', '操作指令变量')!.props.value).toBe('QF1.Close')
    expect(slotRows(tree).map(row => row.props['data-slot'])).toEqual(['cmd', 'feedback'])
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)

    buttonByText(tree, '保存')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    const [next, selected] = onSave.mock.calls[0]
    expect(next).toHaveLength(2)
    expect(selected).toEqual({
      id: dialog.props['data-equipment-id'],
      name: '预填设备',
      kind: 'push-button',
      bindings: { cmd: 'QF1.Close' },
    })
    expect(next).toEqual([existing, selected])
  })

  it('requires confirmation for deletion, lets Esc cancel the confirmation or yield to an open select, and saves deletion without a selected device', async () => {
    const devA: EquipmentDefinition = {
      id: 'e-aaaa', name: '待删断路器', kind: 'breaker-qf', bindings: { status: 'QF1.Status' },
    }
    const devB: EquipmentDefinition = {
      id: 'e-bbbb', name: '急停按钮', kind: 'push-button', bindings: { cmd: 'QF1.Close' },
    }
    const onSave = vi.fn(async (_next: EquipmentDefinition[], _selected?: EquipmentDefinition) => {})
    const onClose = vi.fn()
    const render = mount({
      equipment: [devA, devB], uses: [], screens, tags, initial: devA, onSave, onClose,
    })

    let tree = render()
    buttonByText(tree, '删除')!.props.onClick()
    tree = render()
    const confirm = allElements(tree).find(element => element.props.role === 'alertdialog')!
    expect(textOf(confirm.props.children)).toContain('确认删除设备「待删断路器」？')
    expect(onSave).not.toHaveBeenCalled()

    browser.dispatchEscape(null)
    tree = render()
    expect(allElements(tree).some(element => element.props.role === 'alertdialog')).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    class FakeOpenSelect {
      closest(selector: string) {
        if (selector === 'select') return { multiple: false, size: 1 }
        if (selector === 'option') return this
        return null
      }
    }
    vi.stubGlobal('Element', FakeOpenSelect)
    const selectEscape = browser.dispatchEscape(new FakeOpenSelect())
    expect(selectEscape.defaultPrevented).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    const closeEscape = browser.dispatchEscape(null)
    expect(closeEscape.defaultPrevented).toBe(true)
    expect(onClose).toHaveBeenCalledTimes(1)

    buttonByText(tree, '删除')!.props.onClick()
    tree = render()
    buttonByText(tree, '确认删除')!.props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0]).toEqual([devB])
    expect(onSave.mock.calls[0][1]).toBeUndefined()
  })

  it('blocks save for duplicate names and shared switch commands, and omits the optional policy button', () => {
    const devA: EquipmentDefinition = {
      id: 'e-aaaa', name: '1# 断路器', kind: 'breaker-qf',
      bindings: { status: 'QF1.Status', cmdClose: 'QF1.Close' },
    }
    const devB: EquipmentDefinition = {
      id: 'e-bbbb', name: '2# 断路器', kind: 'breaker-qf', bindings: { status: 'VFD1.Run' },
    }
    const render = mount({
      equipment: [devA, devB], uses: [], screens, tags, initial: devB, onSave: vi.fn(async () => {}), onClose: vi.fn(),
    })

    let tree = render()
    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '1# 断路器' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(true)
    expect(textOf(controlByLabel(tree, 'ul', '设备校验')!.props.children)).toContain('此类型已有同名设备')

    controlByLabel(tree, 'input', '设备名称')!.props.onChange({ target: { value: '2# 断路器' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)

    controlByLabel(tree, 'select', '合闸指令变量')!.props.onChange({ target: { value: 'QF1.Close' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(true)
    expect(textOf(controlByLabel(tree, 'ul', '设备校验')!.props.children)).toContain('已用于「1# 断路器」')
    const policy = allElements(tree).find(element => element.props.className === 'hmi-eqm-slot__policy')!
    expect(textOf(policy.props.children)).toContain('许可 2')
    expect(textOf(policy.props.children)).toContain('联锁 1')
    expect(buttonByText(tree, '全局条件')).toBeUndefined()

    controlByLabel(tree, 'select', '合闸指令变量')!.props.onChange({ target: { value: '' } })
    tree = render()
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(false)
  })

  it('groups the left column by kind with small icons and filters by name or raw id', () => {
    const devA: EquipmentDefinition = {
      id: 'e-aaaa', name: '进线断路器', kind: 'breaker-qf', bindings: { status: 'QF1.Status' },
    }
    const devB: EquipmentDefinition = {
      id: 'e-bbbb', name: '急停按钮', kind: 'push-button', bindings: { cmd: 'QF1.Close' },
    }
    const devC: EquipmentDefinition = {
      id: 'e-cccc', name: '备用断路器', kind: 'breaker-qf', bindings: { status: 'VFD1.Run' },
    }
    const render = mount({
      equipment: [devA, devB, devC], uses: [], screens, tags, onSave: vi.fn(async () => {}), onClose: vi.fn(),
    })

    let tree = render()
    let groups = allElements(tree).filter(element => element.props.className === 'hmi-eqm-group')
    expect(groups.map(group => group.props['data-kind'])).toEqual(['breaker-qf', 'push-button'])
    const headers = allElements(tree).filter(element => element.props.className === 'hmi-eqm-group__head')
    const headerIcon = allElements(headers[0]!.props.children)
      .find(element => element.props.className === 'hmi-eqm-group__icon')
    expect(headerIcon).toBeDefined()
    expect(textOf(headers[0])).toContain('断路器')
    expect(textOf(headers[0])).toContain('2')
    expect(textOf(headers[1])).toContain('命令按钮')
    expect(textOf(headers[1])).toContain('1')

    controlByLabel(tree, 'input', '搜索设备')!.props.onChange({ target: { value: '急停' } })
    tree = render()
    groups = allElements(tree).filter(element => element.props.className === 'hmi-eqm-group')
    expect(groups.map(group => group.props['data-kind'])).toEqual(['push-button'])

    controlByLabel(tree, 'input', '搜索设备')!.props.onChange({ target: { value: 'e-aaaa' } })
    tree = render()
    const itemButtons = allElements(tree).filter(element =>
      element.type === 'button' && element.props['data-equipment-id'])
    expect(itemButtons.map(element => element.props['data-equipment-id'])).toEqual(['e-aaaa'])

    controlByLabel(tree, 'input', '搜索设备')!.props.onChange({ target: { value: '找不到' } })
    tree = render()
    expect(textOf(tree)).toContain('没有匹配的设备。')
  })

  it('disables edits and Escape beneath another modal but keeps explicit close available when offline', () => {
    const existing: EquipmentDefinition = {
      id: 'e-1111', name: '备用按钮', kind: 'push-button', bindings: { cmd: 'QF1.Close' },
    }
    const onClose = vi.fn()
    let props: Props = {
      equipment: [existing], uses: [], screens, tags, initial: existing,
      onSave: vi.fn(async () => {}), onClose, disabled: true,
    }
    renderer = createHookRenderer()
    const render = () => renderer!.render(() => EquipmentManagerModal(props))

    let tree = render()
    expect(buttonByText(tree, '新建')!.props.disabled).toBe(true)
    expect(buttonByText(tree, '删除')!.props.disabled).toBe(true)
    expect(buttonByText(tree, '取消')!.props.disabled).toBe(false)
    expect(buttonByText(tree, '保存')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'button', '关闭')!.props.disabled).toBe(false)
    expect(controlByLabel(tree, 'input', '设备名称')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'select', '设备类型')!.props.disabled).toBe(true)
    expect(controlByLabel(tree, 'select', '操作指令变量')!.props.disabled).toBe(true)
    browser.dispatchEscape(null)
    expect(onClose).not.toHaveBeenCalled()

    props = { ...props, disabled: false }
    tree = render()
    buttonByText(tree, '取消')!.props.onClick()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('uses theme tokens, an about-840px dialog and container-based responsive layout', () => {
    const css = readFileSync(new URL('./equipmentManager.css', import.meta.url), 'utf8')
    expect(css).toContain('.hmi-dialog.hmi-eqm-modal')
    expect(css).toMatch(/width:\s*min\(840px, calc\(100vw - 32px\)\)/)
    expect(css).toContain('@container')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\(/)
  })
})
