import { readFileSync } from 'node:fs'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TagDefinition } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import type { VariableBindingOption } from './variableBinding'
import {
  VariableBindingDialog, VariableDropHint, bindingDialogState, computeDropHintPosition, isRandomNodeId,
} from './VariableBindingUI'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const bindingCss = readFileSync(new URL('./variableBindingUI.css', import.meta.url), 'utf8')

function makeTag(over: Partial<TagDefinition> & { id: string }): TagDefinition {
  return {
    name: over.id,
    deviceId: 'ads-1',
    access: 'ro',
    dataType: 'float32',
    ...over,
  } as TagDefinition
}

function findAllElements<P>(
  tree: ReactNode, matches: (element: ReactElement) => boolean,
): ReactElement<P>[] {
  if (Array.isArray(tree)) return tree.flatMap((child) => findAllElements<P>(child, matches))
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return []
  const element = tree as ReactElement
  const rest = findAllElements<P>(element.props.children, matches)
  return matches(element) ? [element as ReactElement<P>, ...rest] : rest
}

function assignRef(ref: unknown, value: unknown) {
  if (typeof ref === 'function') ref(value)
  else if (ref && typeof ref === 'object' && 'current' in ref) (ref as { current: unknown }).current = value
}

interface FakeFocusable {
  id: string
  disabled: boolean
  focus: ReturnType<typeof vi.fn>
  hasAttribute: (name: string) => boolean
  getAttribute: (name: string) => string | null
  getClientRects: () => { length: number }
  closest: () => null
  isConnected: boolean
}

function makeFocusable(id: string, disabled = false): FakeFocusable {
  return {
    id,
    disabled,
    focus: vi.fn(),
    hasAttribute: (name: string) => name === 'disabled' && disabled,
    getAttribute: () => null,
    getClientRects: () => ({ length: 1 }),
    closest: () => null,
    isConnected: true,
  }
}

function makeFakeDialog(focusables: FakeFocusable[] = []) {
  const attrs = new Set<string>()
  const dialog = {
    open: false,
    showModal: vi.fn(() => {
      dialog.open = true
      attrs.add('open')
    }),
    close: vi.fn(() => {
      dialog.open = false
      attrs.delete('open')
    }),
    setAttribute: vi.fn((name: string) => {
      attrs.add(name)
      if (name === 'open') dialog.open = true
    }),
    removeAttribute: vi.fn((name: string) => {
      attrs.delete(name)
      if (name === 'open') dialog.open = false
    }),
    hasAttribute: (name: string) => attrs.has(name),
    focus: vi.fn(),
    contains: (node: unknown) => node === dialog || focusables.includes(node as FakeFocusable),
    querySelectorAll: () => focusables.filter((item) => !item.disabled),
  }
  return dialog
}

describe('computeDropHintPosition & VariableDropHint', () => {
  it('places the hint near the pointer and flips cleanly away from viewport edges at 1440x900 and 1100x800', () => {
    const size = { width: 260, height: 40 }
    // 默认放置在指针右下方。
    expect(computeDropHintPosition({ x: 400, y: 300 }, size, { width: 1440, height: 900 })).toEqual({ x: 414, y: 318 })

    // 1100x800 靠右和靠底边沿翻折到指针左上方，保持安全边距。
    const nearRight = computeDropHintPosition({ x: 1060, y: 300 }, size, { width: 1100, height: 800 })
    expect(nearRight.x + size.width).toBeLessThanOrEqual(1100 - 12)
    expect(nearRight.x).toBeLessThan(1060)

    const nearBottom = computeDropHintPosition({ x: 400, y: 780 }, size, { width: 1100, height: 800 })
    expect(nearBottom.y + size.height).toBeLessThanOrEqual(800 - 12)
    expect(nearBottom.y).toBeLessThan(780)

    const bottomRight = computeDropHintPosition({ x: 1090, y: 790 }, size, { width: 1100, height: 800 })
    expect(bottomRight.x).toBeGreaterThanOrEqual(12)
    expect(bottomRight.x + size.width).toBeLessThanOrEqual(1100 - 12)
    expect(bottomRight.y).toBeGreaterThanOrEqual(12)
    expect(bottomRight.y + size.height).toBeLessThanOrEqual(800 - 12)

    // 越界或极小视口不产生负值或 NaN。
    expect(computeDropHintPosition({ x: -30, y: -20 }, size, { width: 1100, height: 800 })).toEqual({ x: 12, y: 12 })
    expect(computeDropHintPosition({ x: 50, y: 50 }, size, { width: 200, height: 80 })).toEqual({ x: 12, y: 12 })
  })

  it('renders all four tones with long messages and skips blank messages', () => {
    for (const tone of ['bind', 'choose', 'reject', 'create'] as const) {
      const longMessage = `将 MAIN.Gearbox.LubricationOilOutletTemp_Channel01 绑定到 12MW主齿轮箱油温表（${tone}）`
      const markup = renderToStaticMarkup(
        <VariableDropHint client={{ x: 300, y: 200 }} tone={tone} message={longMessage} />,
      )
      expect(markup).toContain(`data-tone="${tone}"`)
      expect(markup).toContain('class="hmi-var-drop-hint"')
      expect(markup).toContain('role="status"')
      expect(markup).toContain(longMessage)
    }

    expect(renderToStaticMarkup(<VariableDropHint client={{ x: 100, y: 100 }} tone="bind" message="   " />)).toBe('')
  })

  it('recomputes DOM position from measured hint dimensions during layout effect', () => {
    const renderer = createHookRenderer()
    vi.stubGlobal('window', { innerWidth: 1100, innerHeight: 800 })
    try {
      const fakeEl = {
        style: { left: '', top: '' },
        getBoundingClientRect: () => ({ width: 310, height: 54 }),
      }
      renderer.render(
        () => VariableDropHint({ client: { x: 1080, y: 780 }, tone: 'choose', message: '选择绑定位置' }) as ReactNode,
        (tree) => {
          const box = findElement(tree, (el) => el.type === 'div' && el.props.className === 'hmi-var-drop-hint')
          assignRef((box as unknown as { ref?: unknown })?.ref, fakeEl)
        },
      )
      expect(Number.parseInt(fakeEl.style.left, 10) + 310).toBeLessThanOrEqual(1100 - 12)
      expect(Number.parseInt(fakeEl.style.top, 10) + 54).toBeLessThanOrEqual(800 - 12)
    } finally {
      renderer.unmount()
      vi.unstubAllGlobals()
    }
  })
})

describe('bindingDialogState', () => {
  it('computes submit enablement and button labels across single, occupied, duplicate and multi-option states', () => {
    const singleOccupied: VariableBindingOption[] = [{ key: 'value', label: '遥测值', currentId: 'T01.Old' }]
    expect(bindingDialogState(singleOccupied, 'T01.New', 'value')).toMatchObject({
      single: true, isReplace: true, isDuplicate: false, canSubmit: true, submitLabel: '替换绑定', title: '替换变量绑定',
    })

    const singleConfirmUnbound: VariableBindingOption[] = [
      { key: 'value', label: '遥测值', confirm: true, note: '旧单位“rpm”将替换为新单位“℃”，不做数值换算。' },
    ]
    expect(bindingDialogState(singleConfirmUnbound, 'T01.New', 'value')).toMatchObject({
      single: true, isReplace: false, isDuplicate: false, canSubmit: true, submitLabel: '绑定', title: '确认绑定变量',
    })

    const singleDup: VariableBindingOption[] = [{ key: 'value', label: '遥测值', currentId: 'T01.Same' }]
    expect(bindingDialogState(singleDup, 'T01.Same', 'value')).toMatchObject({
      single: true, isDuplicate: true, canSubmit: false, title: '变量已绑定',
    })

    const multi: VariableBindingOption[] = [
      { key: 'status', label: '运行状态' },
      { key: 'fault', label: '故障', currentId: 'T01.OldFault' },
      { key: 'led1', label: '状态灯（led1）', currentId: 'T01.NewBool' },
    ]
    expect(bindingDialogState(multi, 'T01.NewBool', null)).toMatchObject({
      single: false, canSubmit: false, submitLabel: '绑定', title: '选择绑定位置',
    })
    expect(bindingDialogState(multi, 'T01.NewBool', 'status')).toMatchObject({
      single: false, canSubmit: true, isReplace: false, submitLabel: '绑定',
    })
    expect(bindingDialogState(multi, 'T01.NewBool', 'fault')).toMatchObject({
      single: false, canSubmit: true, isReplace: true, submitLabel: '替换绑定',
    })
    expect(bindingDialogState(multi, 'T01.NewBool', 'led1')).toMatchObject({
      single: false, isDuplicate: true, canSubmit: false,
    })
    expect(bindingDialogState([], 'T01.NewBool', null).canSubmit).toBe(false)
  })
})

describe('VariableBindingDialog component', () => {
  let renderer: ReturnType<typeof createHookRenderer>

  type DialogProps = {
    role?: string
    'aria-modal'?: string
    onCancel?: (event: { preventDefault: () => void; stopPropagation: () => void }) => void
    onMouseDown?: (event: { target: unknown; currentTarget: unknown; preventDefault: () => void }) => void
    onKeyDown?: (event: {
      key: string
      shiftKey?: boolean
      nativeEvent?: { isComposing?: boolean }
      preventDefault: () => void
      stopPropagation: () => void
      currentTarget: unknown
    }) => void
  }
  type FormProps = { onSubmit?: (event: { preventDefault: () => void }) => void }
  type ButtonProps = { type?: string; disabled?: boolean; 'aria-label'?: string; children?: ReactNode; onClick?: () => void }
  type RadioProps = { type?: string; value?: string; checked?: boolean; disabled?: boolean; onChange?: () => void }

  beforeEach(() => {
    renderer = createHookRenderer()
  })

  afterEach(() => {
    renderer.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('closes native modal dialog before calling onConfirm on single occupied replacement and renders old/new tags and note', () => {
    const oldTag = makeTag({
      id: 'MAIN.Gearbox.OldOilTemp_Ch01', name: '齿轮箱旧油温传感器长名称', unit: 'rpm',
      address: { ads: { symbolPath: 'MAIN.Old', rawType: 'REAL' } },
    })
    const newTag = makeTag({
      id: 'MAIN.Gearbox.NewOilTemp_Ch02', name: '齿轮箱新油温传感器长名称', unit: '℃',
      address: { ads: { symbolPath: 'MAIN.New', rawType: 'LREAL' } },
      dataType: 'float64',
    })
    const tags = new Map<string, TagDefinition>([[oldTag.id, oldTag], [newTag.id, newTag]])
    const options: VariableBindingOption[] = [{
      key: 'value',
      label: '遥测值',
      currentId: oldTag.id,
      confirm: true,
      note: '旧单位“rpm”将替换为新单位“℃”，不做数值换算。 已保留自定义标题“齿轮箱温度”，请核对标题是否适合新变量。',
    }]

    const markup = renderToStaticMarkup(
      <VariableBindingDialog
        widgetName="指针仪表 · 12MW主轴承监测"
        nodeId="gauge-main-bearing-01"
        tag={newTag}
        options={options}
        tags={tags}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(markup).toContain('<dialog')
    expect(markup).not.toContain('role="dialog"')
    expect(markup).not.toContain('aria-modal="true"')
    expect(markup).not.toMatch(/<button[^>]* title=/)
    expect(markup).toContain('替换变量绑定')
    expect(markup).toContain('原变量')
    expect(markup).toContain('齿轮箱旧油温传感器长名称')
    expect(markup).toContain('MAIN.Gearbox.OldOilTemp_Ch01')
    expect(markup).toContain('新变量')
    expect(markup).toContain('齿轮箱新油温传感器长名称')
    expect(markup).toContain('MAIN.Gearbox.NewOilTemp_Ch02')
    expect(markup).toContain('旧单位“rpm”将替换为新单位“℃”，不做数值换算。')
    expect(markup).toContain('替换绑定')
    expect(markup).toContain('取消')
    // 中文用途已有明确说明时，不直接展示内部英文 key（仅放悬停 title）。
    expect(markup).not.toContain('>value<')
    expect(markup).toContain('title="遥测值（value）"')

    const prevFocus = makeFocusable('trigger')
    const closeFocus = makeFocusable('close')
    const cancelFocus = makeFocusable('cancel')
    const submitFocus = makeFocusable('submit')
    const fakeDialog = makeFakeDialog([closeFocus, cancelFocus, submitFocus])
    const events: string[] = []

    const origClose = fakeDialog.close
    fakeDialog.close = vi.fn(() => {
      events.push('dialog.close')
      origClose()
    })

    const fakeDoc = {
      activeElement: prevFocus as unknown,
      body: { id: 'body' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('document', fakeDoc)

    const onConfirm = vi.fn((key: string) => {
      events.push(`onConfirm:${key}:open=${fakeDialog.open}:attr=${fakeDialog.hasAttribute('open')}`)
    })
    const onCancel = vi.fn()

    const tree = renderer.render(
      () => VariableBindingDialog({
        widgetName: '指针仪表', nodeId: 'n1', tag: newTag, options, tags, onConfirm, onCancel,
      }) as ReactNode,
      (rendered) => {
        const dialogEl = findElement<DialogProps>(rendered, (el) => el.type === 'dialog')
        assignRef((dialogEl as unknown as { ref?: unknown })?.ref, fakeDialog)
        const cancelBtn = findElement<ButtonProps>(rendered, (el) => el.type === 'button' && el.props.children === '取消')
        assignRef((cancelBtn as unknown as { ref?: unknown })?.ref, cancelFocus)
      },
    )

    expect(fakeDialog.showModal).toHaveBeenCalledTimes(1)
    expect(fakeDialog.open).toBe(true)
    expect(cancelFocus.focus).toHaveBeenCalledTimes(1)
    // 原生 modal dialog 不额外注册全局文档监听。
    expect(fakeDoc.addEventListener).not.toHaveBeenCalled()

    // 确认前必须先关闭原生 dialog，确保 App 弹窗守卫放行；重复点击不重复触发。
    const submitBtn = findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!
    expect(submitBtn.props.disabled).toBe(false)
    expect(submitBtn.props.children).toBe('替换绑定')
    submitBtn.props.onClick!()
    const form = findElement<FormProps>(tree, (el) => el.type === 'form')!
    form.props.onSubmit!({ preventDefault: vi.fn() })

    expect(events).toEqual(['dialog.close', 'onConfirm:value:open=false:attr=false'])
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith('value')
    expect(onCancel).not.toHaveBeenCalled()

    // 卸载时恢复先前焦点。
    fakeDoc.activeElement = fakeDoc.body
    renderer.unmount()
    expect(prevFocus.focus).toHaveBeenCalledTimes(1)
  })

  it('requires explicit slot selection for multiple options, disables duplicates, preserves selection across rerender, and supports replace vs bind', () => {
    const newBool = makeTag({ id: 'PLC.Turbine.AlarmFlag', name: '风机故障信号', dataType: 'bool' })
    const oldFault = makeTag({ id: 'PLC.Turbine.OldFault', name: '原故障信号', dataType: 'bool' })
    const tags = new Map<string, TagDefinition>([[newBool.id, newBool], [oldFault.id, oldFault]])
    const makeOptions = (): VariableBindingOption[] => [
      { key: 'led1', label: '状态灯（led1）', currentId: newBool.id },
      { key: 'status', label: '运行状态' },
      { key: 'fault', label: '故障', currentId: oldFault.id, note: '替换后将改用新故障信号。' },
      { key: 'led2', label: '状态灯（led2）', currentId: 'MISSING.LegacyTag' },
    ]

    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const firstEnabledRadioFocus = makeFocusable('radio-status')
    const fakeDialog = makeFakeDialog([firstEnabledRadioFocus])

    const draw = (opts = makeOptions()) => renderer.render(
      () => VariableBindingDialog({
        widgetName: '实物图容器', nodeId: 'eq-1', tag: newBool, options: opts, tags, onConfirm, onCancel,
      }) as ReactNode,
      (rendered) => {
        const dialogEl = findElement<DialogProps>(rendered, (el) => el.type === 'dialog')
        assignRef((dialogEl as unknown as { ref?: unknown })?.ref, fakeDialog)
        const statusRadio = findElement<RadioProps>(rendered, (el) => el.type === 'input' && el.props.value === 'status')
        assignRef((statusRadio as unknown as { ref?: unknown })?.ref, firstEnabledRadioFocus)
      },
    )

    let tree = draw()
    // 跳过首项重复禁用的 led1，焦点落在首个可选单选框 status。
    expect(firstEnabledRadioFocus.focus).toHaveBeenCalledTimes(1)

    const radios = findAllElements<RadioProps>(tree, (el) => el.type === 'input' && el.props.type === 'radio')
    expect(radios.map((r) => [r.props.value, r.props.checked, r.props.disabled])).toEqual([
      ['led1', false, true],
      ['status', false, false],
      ['fault', false, false],
      ['led2', false, false],
    ])
    // 未选位置时提交禁用。
    let submitBtn = findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!
    expect(submitBtn.props.disabled).toBe(true)
    expect(submitBtn.props.children).toBe('绑定')
    submitBtn.props.onClick!()
    expect(onConfirm).not.toHaveBeenCalled()

    // 缺失旧变量在点表外也应清晰显示编号与“点表中未找到”。
    expect(JSON.stringify(tree)).toContain('MISSING.LegacyTag')
    expect(JSON.stringify(tree)).toContain('点表中未找到')
    expect(JSON.stringify(tree)).toContain('原故障信号')
    expect(JSON.stringify(tree)).toContain('替换后将改用新故障信号。')

    // 尝试触发重复项 onChange 无效。
    radios[0].props.onChange!()
    tree = draw()
    expect(findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!.props.disabled).toBe(true)

    // 选择空位置 status → 按钮变为可用“绑定”，父组件用新数组引用重渲染也不丢失选择。
    radios[1].props.onChange!()
    tree = draw(makeOptions())
    submitBtn = findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!
    expect(submitBtn.props.disabled).toBe(false)
    expect(submitBtn.props.children).toBe('绑定')

    // 改选已占用的 fault → 按钮文案切为“替换绑定”。
    const faultRadio = findElement<RadioProps>(tree, (el) => el.type === 'input' && el.props.value === 'fault')!
    faultRadio.props.onChange!()
    tree = draw(makeOptions())
    submitBtn = findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!
    expect(submitBtn.props.disabled).toBe(false)
    expect(submitBtn.props.children).toBe('替换绑定')

    submitBtn.props.onClick!()
    expect(fakeDialog.close).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith('fault')
  })

  it('blocks duplicate submission in single-option mode and handles Esc, Cancel, Close, Backdrop and Tab focus cycling', () => {
    const sameTag = makeTag({ id: 'T01.Temp', name: '油温', unit: '℃' })
    const tags = new Map<string, TagDefinition>([[sameTag.id, sameTag]])
    const dupOptions: VariableBindingOption[] = [{ key: 'value', label: '遥测值', currentId: 'T01.Temp' }]

    const closeFocus = makeFocusable('close')
    const cancelFocus = makeFocusable('cancel')
    const fakeDialog = makeFakeDialog([closeFocus, cancelFocus])
    const fakeDoc = {
      activeElement: cancelFocus as unknown,
      body: { id: 'body' },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('document', fakeDoc)

    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const tree = renderer.render(
      () => VariableBindingDialog({
        widgetName: '数值框', nodeId: 'n-dup', tag: sameTag, options: dupOptions, tags, onConfirm, onCancel,
      }) as ReactNode,
      (rendered) => {
        const dialogEl = findElement<DialogProps>(rendered, (el) => el.type === 'dialog')
        assignRef((dialogEl as unknown as { ref?: unknown })?.ref, fakeDialog)
        const cancelBtn = findElement<ButtonProps>(rendered, (el) => el.type === 'button' && el.props.children === '取消')
        assignRef((cancelBtn as unknown as { ref?: unknown })?.ref, cancelFocus)
      },
    )

    expect(cancelFocus.focus).toHaveBeenCalledTimes(1)
    cancelFocus.focus.mockClear()

    const submitBtn = findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.type === 'submit')!
    expect(submitBtn.props.disabled).toBe(true)
    submitBtn.props.onClick!()
    expect(onConfirm).not.toHaveBeenCalled()

    // Tab 从末项循环回首项，Shift+Tab 从首项循环回末项。
    const dialogEl = findElement<DialogProps>(tree, (el) => el.type === 'dialog')!
    const tabPrevent = vi.fn()
    dialogEl.props.onKeyDown!({
      key: 'Tab', shiftKey: false, preventDefault: tabPrevent, stopPropagation: vi.fn(), currentTarget: fakeDialog,
    })
    expect(tabPrevent).toHaveBeenCalledTimes(1)
    expect(closeFocus.focus).toHaveBeenCalledTimes(1)

    fakeDoc.activeElement = closeFocus
    const shiftTabPrevent = vi.fn()
    dialogEl.props.onKeyDown!({
      key: 'Tab', shiftKey: true, preventDefault: shiftTabPrevent, stopPropagation: vi.fn(), currentTarget: fakeDialog,
    })
    expect(shiftTabPrevent).toHaveBeenCalledTimes(1)
    expect(cancelFocus.focus).toHaveBeenCalledTimes(1)

    // 点击内容区域不关闭。
    dialogEl.props.onMouseDown!({ target: { child: true }, currentTarget: fakeDialog, preventDefault: vi.fn() })
    expect(onCancel).not.toHaveBeenCalled()

    // 输入法合成中按 Esc 不关闭。
    dialogEl.props.onKeyDown!({
      key: 'Escape', nativeEvent: { isComposing: true }, preventDefault: vi.fn(), stopPropagation: vi.fn(), currentTarget: fakeDialog,
    })
    expect(onCancel).not.toHaveBeenCalled()

    // 正常按 Esc 拦截传播并仅触发一次 onCancel，后续原生 cancel/点击按钮不再重复触发。
    const escPrevent = vi.fn()
    const escStop = vi.fn()
    dialogEl.props.onKeyDown!({
      key: 'Escape', preventDefault: escPrevent, stopPropagation: escStop, currentTarget: fakeDialog,
    })
    dialogEl.props.onCancel!({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props.children === '取消')!.props.onClick!()
    findElement<ButtonProps>(tree, (el) => el.type === 'button' && el.props['aria-label'] === '关闭')!.props.onClick!()

    expect(escPrevent).toHaveBeenCalledTimes(1)
    expect(escStop).toHaveBeenCalledTimes(1)
    expect(fakeDialog.open).toBe(false)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('closes cleanly via backdrop click and top-right close button', () => {
    const tag = makeTag({ id: 'T01.Temp', name: '油温', unit: '℃' })
    const tags = new Map<string, TagDefinition>([[tag.id, tag]])
    const options: VariableBindingOption[] = [{ key: 'value', label: '遥测值', confirm: true, note: '确认清空旧单位' }]

    const onCancelBackdrop = vi.fn()
    const dialogA = makeFakeDialog()
    const treeA = renderer.render(
      () => VariableBindingDialog({
        widgetName: '数值框', nodeId: 'n-a', tag, options, tags, onConfirm: vi.fn(), onCancel: onCancelBackdrop,
      }) as ReactNode,
      (rendered) => {
        assignRef((findElement(rendered, (el) => el.type === 'dialog') as unknown as { ref?: unknown })?.ref, dialogA)
      },
    )
    const prevent = vi.fn()
    findElement<DialogProps>(treeA, (el) => el.type === 'dialog')!.props.onMouseDown!({
      target: dialogA, currentTarget: dialogA, preventDefault: prevent,
    })
    expect(prevent).toHaveBeenCalledTimes(1)
    expect(onCancelBackdrop).toHaveBeenCalledTimes(1)
    renderer.unmount()

    const rendererB = createHookRenderer()
    const onCancelClose = vi.fn()
    const dialogB = makeFakeDialog()
    const treeB = rendererB.render(
      () => VariableBindingDialog({
        widgetName: '数值框', nodeId: 'n-b', tag, options, tags, onConfirm: vi.fn(), onCancel: onCancelClose,
      }) as ReactNode,
      (rendered) => {
        assignRef((findElement(rendered, (el) => el.type === 'dialog') as unknown as { ref?: unknown })?.ref, dialogB)
      },
    )
    findElement<ButtonProps>(treeB, (el) => el.type === 'button' && el.props['aria-label'] === '关闭')!.props.onClick!()
    expect(dialogB.open).toBe(false)
    expect(onCancelClose).toHaveBeenCalledTimes(1)
    rendererB.unmount()
  })

  it('keeps multi-option copy concise, hides random n-hex node IDs and redundant English keys in hover title, and preserves distinguishing keys and custom IDs', () => {
    const randomId = 'n-0123456789abcdef0123456789abcdef'
    expect(isRandomNodeId(randomId)).toBe(true)
    expect(isRandomNodeId('1QS')).toBe(false)
    expect(isRandomNodeId('n-1234')).toBe(false)

    const tag = makeTag({ id: 'T01.Run', name: '主泵运行', dataType: 'bool' })
    const tags = new Map<string, TagDefinition>([[tag.id, tag]])

    // 随机 32 位十六进制 ID + 有明确中文用途的 running/fault：正文简洁，内部信息放悬停 title。
    const motorMarkup = renderToStaticMarkup(
      <VariableBindingDialog
        widgetName="电动机 (M)"
        nodeId={randomId}
        tag={tag}
        options={[
          { key: 'running', label: '运行反馈' },
          { key: 'fault', label: '故障反馈' },
        ]}
        tags={tags}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(motorMarkup).toContain('选择绑定位置')
    expect(motorMarkup).toContain('<legend class="hmi-vbind__legend">绑定用途</legend>')
    expect(motorMarkup).not.toContain('请先选择绑定位置')
    expect(motorMarkup).not.toContain('hmi-vbind-dialog__node-id')
    expect(motorMarkup).not.toContain(`>${randomId}<`)
    expect(motorMarkup).toContain(`title="电动机 (M)（${randomId}）"`)
    expect(motorMarkup).not.toContain('>running<')
    expect(motorMarkup).not.toContain('>fault<')
    expect(motorMarkup).toContain('title="运行反馈（running）"')
    expect(motorMarkup).toContain('title="故障反馈（fault）"')

    // 自定义编号如 1QS 与用于区分用途的 temp1/temp2 保留可见。
    const tempTag = makeTag({ id: 'T01.OilTemp', name: '齿轮箱油温', unit: '℃' })
    const tempTags = new Map<string, TagDefinition>([[tempTag.id, tempTag]])
    const equipMarkup = renderToStaticMarkup(
      <VariableBindingDialog
        widgetName="隔离开关"
        nodeId="1QS"
        tag={tempTag}
        options={[
          { key: 'temp1', label: '温度测点（temp1）' },
          { key: 'temp2', label: '温度测点（temp2）' },
        ]}
        tags={tempTags}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(equipMarkup).toContain('class="hmi-vbind-dialog__node-id tabular-nums" title="1QS">1QS<')
    expect(equipMarkup).toContain('温度测点（temp1）')
    expect(equipMarkup).toContain('温度测点（temp2）')

    // 若调用方传入同名中文标签未带后缀，保留 temp1/temp2 key 徽标区分用途。
    const dupLabelMarkup = renderToStaticMarkup(
      <VariableBindingDialog
        widgetName="实物图容器"
        nodeId="T01"
        tag={tempTag}
        options={[
          { key: 'temp1', label: '温度测点' },
          { key: 'temp2', label: '温度测点' },
        ]}
        tags={tempTags}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(dupLabelMarkup).toContain('>temp1<')
    expect(dupLabelMarkup).toContain('>temp2<')
  })
})

describe('variableBindingUI.css theme & drop-highlight contract', () => {
  it('uses only --hmi-* tokens, keeps hint non-interactive, and styles .x6-node[data-hmi-drop] without altering layout size', () => {
    expect(bindingCss).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(bindingCss).not.toMatch(/\brgba?\(/i)
    expect(bindingCss).not.toMatch(/\bhsla?\(/i)
    expect(bindingCss).toContain('var(--hmi-accent)')
    expect(bindingCss).toContain('var(--hmi-alarm-warn)')
    expect(bindingCss).toContain('var(--hmi-alarm-high)')
    expect(bindingCss).toContain('var(--hmi-surface)')
    expect(bindingCss).toContain('var(--hmi-backdrop)')

    expect(bindingCss).toContain(".x6-node[data-hmi-drop='bind']")
    expect(bindingCss).toContain(".x6-node[data-hmi-drop='choose']")
    expect(bindingCss).toContain(".x6-node[data-hmi-drop='reject']")
    expect(bindingCss).toMatch(/\.hmi-var-drop-hint\s*\{[^}]*pointer-events:\s*none;/s)
    expect(bindingCss).toMatch(/dialog\.hmi-vbind-dialog:not\(\[open\]\)\s*\{\s*display:\s*none;/s)
  })
})
