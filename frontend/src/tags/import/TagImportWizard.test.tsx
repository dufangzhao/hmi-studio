import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SectionHint } from '../../components/SectionHint'
import type { DiagnosticsReport } from '../../contracts'
import { HmiApiError } from '../../services/apiClient'
import { demoCatalog, sheet } from './fixtures'
import { TagImportWizard } from './TagImportWizard'
import type { ParsedTagSheet } from './types'
import { createHookRenderer, findElement } from '../../test/renderHooks'

vi.mock('react', async (importOriginal) => (await import('../../test/renderHooks')).mockReactHooks(await importOriginal()))

type ButtonProps = {
  children?: ReactNode
  disabled?: boolean
  onClick?: () => void
  'aria-label'?: string
  'aria-pressed'?: boolean
}
type InputProps = {
  'aria-label'?: string
  value?: string
  disabled?: boolean
  onChange?: (event: { target: { value?: string; files?: File[] } }) => void
}
type SelectProps = {
  'aria-label'?: string
  value?: string | number
  disabled?: boolean
  children?: ReactNode
  onChange?: (event: { target: { value: string } }) => void
}

const fileCsv = { name: 'beckhoff.csv', size: 120, type: 'text/csv' } as File

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => { renderer = createHookRenderer() })
afterEach(() => {
  renderer.unmount()
  vi.restoreAllMocks()
})

function flush(times = 20): Promise<void> {
  return (async () => {
    for (let index = 0; index < times; index += 1) await Promise.resolve()
  })()
}

const report = (over: Partial<DiagnosticsReport> = {}): DiagnosticsReport => ({
  diagnostics: [], errorCount: 0, warningCount: 0, valid: true, ...over,
})

const passingSheet = (): ParsedTagSheet => sheet(
  ['信号编号', '信号名称', '数据类型', '读写权限', '设备编号', 'Modbus 区域', 'Modbus 偏移', '字节序'],
  [
    ['T02.Temp1', 'T02 主变油温', '', '', '', '', '', ''],
    ['BCDEMO.Run', '模拟风机运行', 'bool', 'ro', 'sim-1', 'Digital inputs', '16#8000', ''],
    ['BCDEMO.Temp', '模拟温度', 'REAL', 'ro', 'sim-1', 'Input registers', '0x8000', 'ABCD'],
  ],
)

// Variable rows from the BCDEMO PLCopen XML and TcGVL research samples, after server parsing.
function nativeSheet(sourceKind: NonNullable<ParsedTagSheet['sourceKind']> = 'plcopen'): ParsedTagSheet {
  return { ...sheet(['信号编号', '信号名称', '分组', '数据类型', '初始值'], [
    ['BCDEMO.Run', '模拟风机运行', 'BCDEMO', 'BOOL', 'FALSE'],
    ['BCDEMO.Temp', '模拟温度 [℃]', 'BCDEMO', 'REAL', '25.0'],
    ['BCDEMO.Speed', '模拟转速 [rpm]', 'BCDEMO', 'UINT', '1500'],
    ['BCDEMO.Count', '模拟累计件数', 'BCDEMO', 'UDINT', '123456'],
  ]), sourceKind, sheets: ['BCDEMO'] }
}

function setup(options: {
  lockedDeviceId?: string
  sheet?: ParsedTagSheet
  catalog?: () => typeof demoCatalog
  parse?: (file: File, sheetIndex: number, encoding: string, signal: AbortSignal) => Promise<ParsedTagSheet>
  validate?: (catalog: unknown, signal: AbortSignal) => Promise<DiagnosticsReport>
} = {}) {
  const parseFile = vi.fn<(file: File, sheetIndex: number, encoding: string, signal: AbortSignal) =>
    Promise<ParsedTagSheet>>(options.parse ?? (async () => options.sheet ?? passingSheet()))
  const validate = vi.fn<(catalog: unknown, signal: AbortSignal) => Promise<DiagnosticsReport>>(
    options.validate ?? (async () => report()),
  )
  const onApply = vi.fn()
  const onCancel = vi.fn()
  const draw = (): ReactNode => renderer.render(() => TagImportWizard({
    lockedDeviceId: options.lockedDeviceId,
    catalog: options.catalog ? options.catalog() : demoCatalog,
    parseFile,
    validate,
    onApply,
    onCancel,
  }) as ReactElement) as ReactNode
  return { parseFile, validate, onApply, onCancel, draw }
}

const byLabel = <T,>(tree: ReactNode, label: string) => findElement<T>(tree, (element) =>
  element.props['aria-label'] === label)
const byText = (tree: ReactNode, text: string) => findElement<ButtonProps>(tree, (element) =>
  element.type === 'button' && element.props.children === text)

function selectFile(tree: ReactNode, file: File | null) {
  const input = findElement<InputProps>(tree, (element) =>
    element.type === 'input' && element.props['aria-label'] === '选择点表文件')
  const target = { value: file?.name ?? '', files: file ? [file] : [] }
  input!.props.onChange!({ target })
  return target
}

async function drawParsed(draw: () => ReactNode): Promise<ReactNode> {
  let tree = draw()
  selectFile(tree, fileCsv)
  tree = draw()
  await flush()
  return draw()
}

describe('TwinCAT variable import', () => {
  it.each([['TwinCAT-BCDEMO.XML', 'plcopen'], ['BCDEMO.TcGVL', 'tcgvl']] as const)(
    'requires a device and adds four read-only, unmapped variables from %s', async (name, kind) => {
      const { draw, parseFile, onApply, validate } = setup({ sheet: nativeSheet(kind) })
      const input = new File(['fixture'], name)
      selectFile(draw(), input)
      draw()
      await flush()
      let tree = draw()
      expect(parseFile).toHaveBeenCalledExactlyOnceWith(input, 0, 'auto', expect.any(AbortSignal))
      expect(renderToStaticMarkup(tree as ReactElement)).toContain('文件来源 · TwinCAT')
      expect(byLabel(tree, '变量表')).toBeDefined()
      expect(byLabel(tree, 'CSV 编码')).toBeUndefined()
      byText(tree, '下一步：核对导入设置')!.props.onClick!()
      tree = draw()
      expect(byText(tree, '下一步：预览差异')!.props.disabled).toBe(true)
      const device = findElement<SelectProps>(tree, (element) => element.type === 'select')!
      device.props.onChange!({ target: { value: 'sim-1' } })
      byText(draw(), '下一步：预览差异')!.props.onClick!()
      tree = draw()
      const markup = renderToStaticMarkup(tree as ReactElement)
      expect(markup).toContain('变量编号')
      expect(markup).not.toContain('信号编号')
      for (const item of ['BCDEMO.Temp', 'REAL · 25.0', '模拟温度 [℃]', '待补地址', '新增 4']) expect(markup).toContain(item)
      expect(validate).not.toHaveBeenCalled()
      byText(tree, '应用 4 条到草稿')!.props.onClick!()
      await flush()
      const candidate = onApply.mock.calls[0][0] as typeof demoCatalog
      expect(validate).toHaveBeenCalledTimes(1)
      expect(candidate.tags.slice(0, demoCatalog.tags.length)).toEqual(demoCatalog.tags)
      const additions = candidate.tags.slice(demoCatalog.tags.length)
      expect(additions.map(tag => [tag.id, tag.dataType, tag.initialValue])).toEqual([
        ['BCDEMO.Run', 'bool', false], ['BCDEMO.Temp', 'float32', 25],
        ['BCDEMO.Speed', 'uint16', 1500], ['BCDEMO.Count', 'uint32', 123456],
      ])
      expect(additions.every(tag => tag.access === 'ro' && tag.deviceId === 'sim-1' && tag.address === undefined)).toBe(true)
      expect(additions[1]).toMatchObject({ group: 'BCDEMO', name: '模拟温度 [℃]' })
      expect(additions[1].unit).toBeUndefined()
    },
  )

  it('shows changed fields and retains selected old values, even when a new row uses the same defaults', async () => {
    const old = { ...demoCatalog.tags[0], id: 'BCDEMO.Temp', name: '原来的名称', group: '原分组', access: 'rw' as const }
    const oldWithoutDescription = { ...old, id: 'BCDEMO.Run', name: '原运行说明' }
    const similar = { ...old, id: 'OTHER.Speed', name: '其他变量表的转速信号' }
    const catalog = { ...demoCatalog, tags: [old, oldWithoutDescription, similar] }
    const result = nativeSheet()
    result.rows[1].cells[1] = null
    result.rows[1].cells[3] = 'REAL'
    result.rows[1].cells[4] = null
    result.rows[3].cells[1] = null
    result.rows[3].cells[4] = null
    const { draw, onApply } = setup({ catalog: () => catalog, sheet: result })
    selectFile(draw(), new File(['fixture'], 'sample.xml'))
    draw()
    await flush()
    byText(draw(), '下一步：核对导入设置')!.props.onClick!()
    findElement<SelectProps>(draw(), el => el.type === 'select')!.props.onChange!({ target: { value: 'sim-1' } })
    byText(draw(), '下一步：预览差异')!.props.onClick!()
    let tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('原来的名称</code> → <code>模拟温度 [℃]')
    const field = (label: string) => findElement<{ onChange: () => void }>(tree, el =>
      el.type === 'label' && Array.isArray(el.props.children) && el.props.children.includes(label),
    )!
    for (const label of ['名称', '分组', '初始值']) {
      const input = findElement<{ onChange: () => void }>(field(label), el => el.type === 'input')!
      input.props.onChange()
      tree = draw()
    }
    byText(tree, '应用 2 条到草稿')!.props.onClick!()
    await flush()
    const candidate = onApply.mock.calls[0][0] as typeof demoCatalog
    expect(candidate.tags.slice(0, 3)).toEqual(catalog.tags)
    expect(candidate.tags[3]).toMatchObject({ id: 'BCDEMO.Speed', name: 'Speed', dataType: 'uint16', access: 'ro' })
    expect(candidate.tags[3].initialValue).toBeUndefined()
  })

  it('locates a failing table, allows a valid selection and ignores a canceled parse', async () => {
    const names = ['坏表', 'BCDEMO']
    const failure = { code: 'INVALID_TWINCAT_VARIABLE', message: '变量表「坏表」XML 第 20 行：不支持数组。', sheets: names, sheetIndex: 0 }
    const next = deferred<ParsedTagSheet>()
    const { draw, parseFile, onApply, onCancel } = setup({
      parse: async (_file, index) => {
        if (index === 0) throw new HmiApiError(400, failure)
        return next.promise
      },
    })
    selectFile(draw(), new File(['fixture'], 'twin.xml'))
    draw()
    await flush()
    let tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain(failure.message)
    expect(byText(tree, '下一步：核对导入设置')!.props.disabled).toBe(true)
    byLabel<SelectProps>(tree, '变量表')!.props.onChange!({ target: { value: '1' } })
    draw()
    next.resolve({ ...nativeSheet(), sheets: names, sheetIndex: 1 })
    await flush()
    tree = draw()
    expect(byText(tree, '下一步：核对导入设置')!.props.disabled).toBe(false)

    const late = deferred<ParsedTagSheet>()
    parseFile.mockReturnValueOnce(late.promise)
    selectFile(tree, new File(['replacement'], 'replacement.xml'))
    byText(draw(), '取消导入')!.props.onClick!()
    expect(parseFile.mock.lastCall?.[3].aborted).toBe(true)
    late.resolve(nativeSheet())
    await flush()
    expect(byText(draw(), '下一步：核对导入设置')!.props.disabled).toBe(true)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()
  })

  it('discards a response with the wrong source format or header', async () => {
    const { draw, parseFile } = setup({ sheet: passingSheet() })
    selectFile(draw(), new File(['fixture'], 'wrong.xml'))
    draw()
    await flush()
    expect(byText(draw(), '下一步：核对导入设置')!.props.disabled).toBe(true)
    const invalid = nativeSheet()
    invalid.rows[0].cells[1] = '设备编号'
    parseFile.mockResolvedValueOnce(invalid)
    byText(draw(), '重试解析')!.props.onClick!()
    draw()
    await flush()
    const tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('变量表格式不符')
    expect(byText(tree, '下一步：核对导入设置')!.props.disabled).toBe(true)
  })
})

describe('TagImportWizard', () => {
  it('保留一个可用键盘操作的原生文件输入，取消选择不清空结果，同一文件可重选', async () => {
    const { draw, parseFile, onCancel } = setup()
    const tree = draw()
    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup.match(/type="file"/g)).toHaveLength(1)
    expect(markup).toContain('尚未选择文件')
    expect(markup).toContain('aria-label="点表文件说明"')
    const picker = byLabel<React.ComponentProps<'input'>>(tree, '选择点表文件')!
    const input = picker.props
    expect(input.type).toBe('file')
    expect(input.accept).toBe('.xls,.xlsx,.csv,.xml,.tcgvl')
    expect(input.tabIndex ?? 0).toBe(0)
    expect(input.disabled || input.hidden).toBeFalsy()
    expect(input.onKeyDown).toBeUndefined()
    expect(input.onClick).toBeUndefined()
    const name = '试验台温度与转速'.repeat(12) + '.xlsx'
    const file = new File(['fixture'], name)
    expect(selectFile(tree, file).value).toBe('')
    draw()
    await flush()
    selectFile(draw(), null)
    const kept = draw()
    const filename = findElement<{ title: string; children: string }>(kept, el =>
      el.props.id === input['aria-describedby'])!.props
    expect(filename.title).toBe(name)
    expect(filename.children).toBe(name)
    expect(byText(kept, '下一步：核对列匹配')!.props.disabled).toBe(false)
    expect(onCancel).not.toHaveBeenCalled()
    expect(parseFile).toHaveBeenCalledTimes(1)
    selectFile(kept, file)
    expect(byText(draw(), '下一步：核对列匹配')!.props.disabled).toBe(true)
    await flush()
    const next = byText(draw(), '下一步：核对列匹配')!.props
    expect(next.disabled).toBe(false)
    const focus = vi.fn()
    const { ref } = picker as unknown as { ref: { current: { focus(): void } } }
    ref.current = { focus }
    next.onClick!()
    byText(draw(), '返回选择文件')!.props.onClick!()
    const back = draw()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(renderToStaticMarkup(back as ReactElement)).toContain(name)
    expect(parseFile).toHaveBeenCalledTimes(2)
    expect(parseFile).toHaveBeenLastCalledWith(file, 0, 'auto', expect.any(AbortSignal))
  })

  it('列匹配说明集中到小节，来源、权限警告、地址缺项和重复列错误直接可见', async () => {
    const { draw } = setup({
      lockedDeviceId: 'mb-1',
      sheet: sheet(['变量编号', '变量名称', '可写', 'Modbus 地址'], [['TEMP', '温度', true, '40001']]),
    })
    const tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    byLabel<SelectProps>(draw(), '第 2 列（变量名称）的导入字段')!.props.onChange!({ target: { value: 'id' } })
    const mapping = draw()
    const markup = renderToStaticMarkup(mapping as ReactElement)
    expect(markup).toContain('mb-1 · Modbus TCP')
    expect(markup).toContain('aria-label="列匹配说明"')
    expect(markup).toContain('aria-label="新增变量的默认值说明"')
    expect(findElement(mapping, el => ['label', 'button', 'td'].includes(String(el.type)) &&
      !!findElement(el.props.children, child => child.type === SectionHint))).toBeUndefined()
    expect(markup).toContain('重复映射')
    expect(markup).toContain('HMI 读写权限不会据此授予')
    expect(markup).toContain('请先选择编号方式')
  })

  it('取消映射标准策略列时在列匹配和预览中阻断应用', async () => {
    const { draw } = setup({
      sheet: sheet(
        ['信号编号', '信号名称', '数据类型', '读写权限', '设备编号', '联锁点位'],
        [['NEW.CMD', '新命令', 'bool', 'rw', 'sim-1', '["BLOCK.1"]']],
      ),
    })
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    const select = byLabel<SelectProps>(tree, '第 6 列（联锁点位）的导入字段')!
    expect(select.props.value).toBe('interlocks')
    select.props.onChange!({ target: { value: '' } })
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('标准「联锁点位」列，但当前被忽略')
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()
    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('存在阻断项，整批不会应用')
    expect(markup).toContain('标准「联锁点位」列，但当前被忽略')
    expect(byText(tree, '应用 1 条到草稿')!.props.disabled).toBe(true)
  })

  it('首个工作表有错误时仍可换页，整批候选只含手动选中的有效工作表', async () => {
    const workbook = { ...fileCsv, name: 'workbook.xlsx' } as File
    const names = ['说明', '正式点表']
    const message = '工作表「说明」第 2 行第 2 列有 Excel 错误值 #N/A。'
    const failedSheet = new HmiApiError(400, {
      code: 'INVALID_TAG_CELL', message,
      sheets: names, sheetIndex: 0,
    })
    const catalog = { ...demoCatalog, tags: ['001', "'001"].map((id) => ({
      ...demoCatalog.tags[2], id, name: id, address: undefined,
    })) }
    const { draw, parseFile, validate, onApply } = setup({
      catalog: () => catalog,
      parse: async (file, index) => {
        if (file !== workbook) throw new Error('新文件无法读取')
        if (index === 0) throw failedSheet
        return { ...sheet(['信号编号', '信号名称'], [["'001", '只改单引号点']]), sheets: names, sheetIndex: 1 }
      },
    })
    let tree = draw()
    selectFile(tree, workbook)
    draw()
    await flush()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain(message)
    expect(byText(tree, '下一步：核对列匹配')!.props.disabled).toBe(true)
    expect(validate).not.toHaveBeenCalled()
    const picker = byLabel<SelectProps>(tree, '工作表')!
    expect(picker.props.disabled).toBe(false)
    expect(picker.props.value).toBe(0)
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('正式点表')

    picker.props.onChange!({ target: { value: '1' } })
    tree = draw()
    expect(byText(tree, '下一步：核对列匹配')!.props.disabled).toBe(true)
    await flush()
    tree = draw()
    expect(parseFile.mock.calls.map(([file, index]) => [file.name, index])).toEqual([['workbook.xlsx', 0], ['workbook.xlsx', 1]])
    expect(byLabel<SelectProps>(tree, '工作表')!.props.value).toBe(1)
    expect(renderToStaticMarkup(tree as ReactElement)).not.toContain('#N/A')
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    byText(draw(), '下一步：预览差异')!.props.onClick!()
    byText(draw(), '应用 1 条到草稿')!.props.onClick!()
    await flush()
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][0].tags.map(({ id, name }: { id: string; name: string }) => [id, name])).toEqual([
      ['001', '001'], ["'001", '只改单引号点'],
    ])

    tree = draw()
    byText(tree, '返回修改')!.props.onClick!()
    byText(draw(), '返回选择文件')!.props.onClick!()
    selectFile(draw(), { ...fileCsv, name: 'replacement.xlsx' } as File)
    draw()
    await flush()
    tree = draw()
    expect(byLabel<SelectProps>(tree, '工作表')!.props.disabled).toBe(true)
    expect(byLabel<SelectProps>(tree, '工作表')!.props.value).toBe(0)
    expect(byText(tree, '下一步：核对列匹配')!.props.disabled).toBe(true)
    const nextMarkup = renderToStaticMarkup(tree as ReactElement)
    expect(nextMarkup).toContain('新文件无法读取')
    expect(nextMarkup).not.toMatch(/正式点表|只改单引号点|#N\/A/)
  })

  it('解析文件、自动匹配中文/倍福表头并显示十六进制偏移结果', async () => {
    const { draw, parseFile } = setup()
    let tree = await drawParsed(draw)
    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(parseFile).toHaveBeenCalledTimes(1)
    expect(parseFile.mock.calls[0][0].name).toBe('beckhoff.csv')
    expect(parseFile.mock.calls[0][1]).toBe(0)
    expect(parseFile.mock.calls[0][2]).toBe('auto')
    expect(markup).toContain('已读取 4 行 · 表头下方 3 行数据')

    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('列匹配')
    const columnSelect = byLabel<SelectProps>(tree, '第 1 列（信号编号）的导入字段')
    expect(columnSelect!.props.value).toBe('id')
    const mapped = renderToStaticMarkup(tree as ReactElement)
    expect(mapped).toContain('变量编号（新增必填）')
    expect(mapped).toContain('变量名称（新增必填）')
    expect(mapped).not.toContain('信号编号（新增必填）')
    expect(byLabel<SelectProps>(tree, '第 6 列（Modbus 区域）的导入字段')!.props.value).toBe('modbusArea')
    expect(byLabel<SelectProps>(tree, '第 7 列（Modbus 偏移）的导入字段')!.props.value).toBe('modbusOffset')

    const mode = byLabel<SelectProps>(tree, 'Modbus 地址编号方式')
    mode!.props.onChange!({ target: { value: 'offset' } })
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('零基偏移 32768，区域 离散输入')
  })

  it('生成预览并仅在服务端完整校验通过后把候选草稿交给调用方', async () => {
    const { draw, validate, onApply, onCancel } = setup()
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()

    let markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('新增 2')
    expect(markup).toContain('修改 1')
    expect(markup).toContain('<th scope="col">变量编号</th>')
    expect(markup).toContain('<strong>变量名称</strong>')
    expect(markup).toContain('16#8000')
    expect(markup).toContain('T02 主变油温')
    const apply = byText(tree, '应用 3 条到草稿')!
    expect(apply.props.disabled).toBe(false)
    apply.props.onClick!()
    await flush()
    tree = draw()

    expect(validate).toHaveBeenCalledTimes(1)
    expect(onApply).toHaveBeenCalledTimes(1)
    const candidate = onApply.mock.calls[0][0] as typeof demoCatalog
    expect(candidate.tags).toHaveLength(5)
    expect(candidate.tags.find((tag) => tag.id === 'BCDEMO.Temp')?.dataType).toBe('float32')
    expect(candidate.tags.find((tag) => tag.id === 'BCDEMO.Temp')?.address?.modbus)
      .toMatchObject({ area: 'inputRegister', offset: 32768, byteOrder: 'ABCD' })
    expect(candidate.tags.find((tag) => tag.id === 'T02.Temp1')?.name).toBe('T02 主变油温')
    expect(onCancel).not.toHaveBeenCalled()
    markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('已应用到草稿')
  })

  it('服务端完整校验报错时阻止应用且不调用 onApply', async () => {
    const { draw, onApply } = setup({
      validate: async () => report({
        valid: false, errorCount: 1, warningCount: 0,
        diagnostics: [{
          code: 'HMI007', severity: 'error', message: '画面绑定类型不兼容',
          file: 'screens/main.json', path: 'nodes[0].tagBindings.value', line: 12,
        }],
      }),
    })
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()
    byText(tree, '应用 3 条到草稿')!.props.onClick!()
    await flush()
    tree = draw()

    expect(onApply).not.toHaveBeenCalled()
    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('完整校验发现阻断错误')
    expect(markup).toContain('画面绑定类型不兼容')
  })

  it('校验期间草稿被其他编辑更新时放弃应用', async () => {
    const gate = deferred<DiagnosticsReport>()
    let catalog = demoCatalog
    const { draw, onApply, validate } = setup({
      catalog: () => catalog,
      validate: () => gate.promise,
    })
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()
    byText(tree, '应用 3 条到草稿')!.props.onClick!()
    await flush()
    expect(validate).toHaveBeenCalledTimes(1)

    catalog = structuredClone(demoCatalog)
    catalog.tags.push({
      id: 'LOCAL.EDIT', name: '其他编辑', dataType: 'bool', access: 'ro', deviceId: 'sim-1',
    })
    tree = draw()
    gate.resolve(report())
    await flush()
    tree = draw()

    expect(onApply).not.toHaveBeenCalled()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('草稿在校验期间已更新')
  })

  it('本地错误阻止整批应用，应用按钮不可用', async () => {
    const bad = sheet(['信号编号', '信号名称', '数据类型'], [
      ['BCDEMO.Bad', '缺设备权限', 'BYTE'],
    ])
    const { draw, onApply, validate } = setup({ sheet: bad })
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()

    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('错误 1')
    expect(markup).toContain('不会按位宽静默强转')
    const apply = findElement<ButtonProps>(tree, (element) =>
      element.type === 'button' && String(element.props.children).startsWith('应用'))
    expect(apply?.props.disabled).toBe(true)
    expect(onApply).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
  })

  it('补充地址表显示匹配成功、待补、未匹配和冲突口径，未匹配不建点', async () => {
    const catalog = {
      ...demoCatalog,
      tags: demoCatalog.tags.map((tag) => ({ ...tag, address: undefined })),
    }
    const { draw, onApply, validate } = setup({
      catalog: () => catalog,
      sheet: sheet(['信号编号', 'Modbus区域', 'Modbus偏移'], [
        ['T02.Temp1', 'Input registers', '100'],
        ['MISSING.1', 'Input registers', '200'],
      ]),
    })
    let tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()

    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('匹配成功 1')
    expect(markup).toContain('待补地址 0')
    expect(markup).toContain('未匹配 1')
    expect(markup).toContain('冲突 0')
    expect(markup).toContain('不会自动新建变量')
    expect(markup).toContain('补充地址表')
    const apply = findElement<ButtonProps>(tree, (element) =>
      element.type === 'button' && String(element.props.children).startsWith('应用'))
    expect(apply?.props.disabled).toBe(true)
    expect(onApply).not.toHaveBeenCalled()
    expect(validate).not.toHaveBeenCalled()
  })

  it('重新选择文件后丢弃旧文件的未完成解析结果', async () => {
    const first = deferred<ParsedTagSheet>()
    const second = deferred<ParsedTagSheet>()
    const { draw, parseFile } = setup({
      parse: (_file, _sheet, _encoding, _signal) => {
        const call = parseFile.mock.calls.length - 1
        return call === 0 ? first.promise : second.promise
      },
    })
    let tree = draw()
    selectFile(tree, fileCsv)
    tree = draw()
    const firstSignal = parseFile.mock.calls[0][3]
    expect(firstSignal.aborted).toBe(false)

    selectFile(tree, { ...fileCsv, name: 'new.csv' } as File)
    tree = draw()
    expect(parseFile).toHaveBeenCalledTimes(2)
    expect(firstSignal.aborted).toBe(true)

    second.resolve(sheet(['信号编号', '信号名称'], [['NEW.2', '新文件行']]))
    await flush()
    tree = draw()
    expect(JSON.stringify(tree)).toContain('新文件行')

    first.resolve(sheet(['信号编号', '信号名称'], [['OLD.1', '旧文件行']]))
    await flush()
    tree = draw()
    expect(JSON.stringify(tree)).not.toContain('旧文件行')
    expect(JSON.stringify(tree)).toContain('新文件行')
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('title="new.csv"')
  })

  it('解析失败显示错误并可重试', async () => {
    const { draw, parseFile } = setup()
    parseFile
      .mockRejectedValueOnce(new Error('无法读取工作簿'))
      .mockResolvedValueOnce(passingSheet())
    let tree = draw()
    selectFile(tree, fileCsv)
    tree = draw()
    await flush()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('无法读取工作簿')
    byText(tree, '重试解析')!.props.onClick!()
    tree = draw()
    await flush()
    tree = draw()
    expect(parseFile).toHaveBeenCalledTimes(2)
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('已读取 4 行')
  })

  it('空表给出明确提示且不能继续', async () => {
    const { draw } = setup({
      sheet: { sheets: ['空表'], sheetIndex: 0, rows: [], warnings: [] },
    })
    const tree = await drawParsed(draw)
    const markup = renderToStaticMarkup(tree as ReactElement)
    expect(markup).toContain('该工作表为空或没有数据行')
    expect(byText(tree, '下一步：核对列匹配')?.props.disabled).toBe(true)
  })

  it('取消、返回修改和非法扩展名不触发应用', async () => {
    const { draw, onCancel, onApply } = setup()
    let tree = draw()
    selectFile(tree, { ...fileCsv, name: '点表.txt' } as File)
    tree = draw()
    await flush()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('请选择 .xls、.xlsx、.csv、.xml 或 .TcGVL 文件')
    byText(tree, '取消导入')!.props.onClick!()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()

    tree = await drawParsed(draw)
    byText(tree, '下一步：核对列匹配')!.props.onClick!()
    tree = draw()
    byText(tree, '下一步：预览差异')!.props.onClick!()
    tree = draw()
    byText(tree, '返回修改')!.props.onClick!()
    tree = draw()
    expect(renderToStaticMarkup(tree as ReactElement)).toContain('列匹配')
    expect(onApply).not.toHaveBeenCalled()
  })
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

it('单源导入 TwinCAT 文件自动归属，提示补地址和恢复采集', async () => {
  const catalog = structuredClone(demoCatalog)
  catalog.devices[1].enabled = false
  const { draw, onApply } = setup({ sheet: nativeSheet(), lockedDeviceId: 'mb-1', catalog: () => catalog })
  selectFile(draw(), new File(['fixture'], 'trial.xml'))
  draw()
  await flush()
  byText(draw(), '下一步：核对导入设置')!.props.onClick!()
  expect(findElement(draw(), el => el.type === 'select')).toBeUndefined()
  byText(draw(), '下一步：预览差异')!.props.onClick!()
  const html = renderToStaticMarkup(draw() as ReactElement)
  expect(html).toContain('mb-1 · Modbus TCP')
  expect(html).toContain('补充 PLC 地址')
  expect(html).toContain('恢复采集')
  byText(draw(), '应用 4 条到草稿')!.props.onClick!()
  await flush()
  const saved = onApply.mock.calls[0][0] as typeof catalog
  expect(saved.tags.slice(-4).every(tag => tag.deviceId === 'mb-1')).toBe(true)
})
