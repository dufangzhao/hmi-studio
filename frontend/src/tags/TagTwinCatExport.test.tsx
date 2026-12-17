import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PlcopenExportFile, TagDefinition, TagsJson } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { downloadBlob } from './download'
import { TagTwinCatExport, type TagTwinCatExportProps } from './TagTwinCatExport'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))
vi.mock('./download', () => ({ downloadBlob: vi.fn() }))

let renderer: ReturnType<typeof createHookRenderer>
beforeEach(() => { renderer = createHookRenderer() })
afterEach(() => { renderer.unmount(); vi.clearAllMocks() })

const fields = { deviceId: 'sim-1', access: 'rw', group: 'BCDEMO' } as const
const tags: TagDefinition[] = [
  { ...fields, id: 'BCDEMO.Temp', dataType: 'float32', initialValue: 25, name: '模拟温度 [℃]', unit: '℃',
    address: { modbus: { area: 'inputRegister', offset: 32768 } } },
  { ...fields, id: 'BCDEMO.Run', dataType: 'bool', initialValue: false, name: '模拟风机运行' },
  { ...fields, id: 'Other.temp', dataType: 'uint16', initialValue: 0, name: '另一变量' },
  { ...fields, id: 'BCDEMO.End_IF', dataType: 'int16', name: '保留字用例' },
  { ...fields, id: '速度 信号', dataType: 'int32', name: '需要起名' },
  { ...fields, id: 'BCDEMO.Text', dataType: 'string', initialValue: 'secret marker', name: '文本' },
  { ...fields, group: 'DONOTEXPORT', id: 'DO.Hide', dataType: 'float64', name: '别的分组' },
]

const file = { blob: new Blob(['<project />'], { type: 'application/xml' }), filename: 'TwinCAT-BCDEMO.xml' }

function setup(sample = tags) {
  const scope = new AbortController()
  const catalog: TagsJson = { schemaVersion: '1.0', devices: [], tags: structuredClone(sample) }
  const exportFile = vi.fn<TagTwinCatExportProps['exportFile']>().mockResolvedValue(file)
  const onCancel = vi.fn()
  const draw = () => renderer.render(() => TagTwinCatExport({ catalog, signal: scope.signal, exportFile, onCancel }))
  const button = (label: string) => findElement<{ disabled?: boolean; onClick(): void }>(
    draw(), el => el.type === 'button' && el.props.children === label,
  )!.props
  const chooseGroup = (value: string) => findElement<{ onChange(e: { target: { value: string } }): void }>(
    draw(), el => el.type === 'select',
  )!.props.onChange({ target: { value } })
  const changeInput = (label: string, change: { value?: string; checked?: boolean }) =>
    findElement<{ onChange(e: { target: typeof change }): void }>(
      draw(), el => el.type === 'input' && el.props['aria-label'] === label,
    )!.props.onChange({ target: change })
  return { draw, button, chooseGroup, changeInput, exportFile, catalog, onCancel, scope }
}

async function settle() {
  for (let index = 0; index < 8; index++) await Promise.resolve()
}

describe('TwinCAT variable export', () => {
  it('previews the selected scope and errors, then sends the corrected definitions alone', async () => {
    const { draw, button, chooseGroup, changeInput, exportFile, catalog } = setup()
    expect(button('下载 PLCopen XML').disabled).toBe(true)
    button('下载 PLCopen XML').onClick()
    expect(exportFile).not.toHaveBeenCalled()

    chooseGroup('gBCDEMO')
    const html = renderToStaticMarkup(draw() as ReactElement)
    expect(html).toContain('导出上位机点表')
    expect(html).toContain('全部变量 · 共 7 个变量，保留数据源编号')
    expect(html).toContain('aria-label="生成 TwinCAT 变量声明说明"')
    expect(html).toContain('不向 PLC 写入')
    expect(html).not.toContain('改名仅影响本次下载')
    expect(html).toContain('变量分组')
    expect(html).toContain('变量编号')
    for (const label of ['已选 6 / 6 个变量', '名称重复', '保留字', '英文字母或下划线开头',
      '暂不支持导出 string', 'float</code> · REAL', '模拟温度 [℃]']) expect(html).toContain(label)
    expect(html).not.toContain('模拟温度 [℃] [℃]')
    expect(html).not.toContain('别的分组')
    expect(button('下载 PLCopen XML').disabled).toBe(true)
    button('下载 PLCopen XML').onClick()
    expect(exportFile).not.toHaveBeenCalled()

    changeInput('Other.temp 的导出变量名', { value: 'OtherTemp' })
    changeInput('导出 BCDEMO.End_IF', { checked: false })
    changeInput('导出 速度 信号', { checked: false })
    changeInput('导出 BCDEMO.Text', { checked: false })
    expect(renderToStaticMarkup(draw() as ReactElement)).toContain('已选 3 / 6 个变量')
    expect(button('下载 PLCopen XML').disabled).toBe(false)
    button('下载 PLCopen XML').onClick()
    await settle()
    expect(exportFile).toHaveBeenCalledExactlyOnceWith({
      groupName: 'BCDEMO',
      variables: [
        { name: 'Temp', description: '模拟温度 [℃]', dataType: 'float32', initialValue: 25 },
        { name: 'Run', description: '模拟风机运行', dataType: 'bool', initialValue: false },
        { name: 'OtherTemp', description: '另一变量', dataType: 'uint16', initialValue: 0 },
      ],
    }, expect.any(AbortSignal))
    expect(downloadBlob).toHaveBeenCalledExactlyOnceWith(file.filename, file.blob)
    expect(catalog.tags).toEqual(tags)
  })

  it('lets the user correct a group name, and reports server and disconnected errors without losing edits', async () => {
    const sample = [{ ...tags[0], group: '中文分组' }]
    const { draw, button, chooseGroup, exportFile } = setup(sample)
    chooseGroup('g中文分组')
    expect(button('下载 PLCopen XML').disabled).toBe(true)
    const groupName = findElement<{ onChange(e: { target: { value: string } }): void }>(
      draw(), el => el.type === 'input' && el.props['aria-describedby'] === 'hmi-twincat-group-error',
    )!
    groupName.props.onChange({ target: { value: 'NewGroup' } })
    exportFile.mockRejectedValueOnce(new HmiApiError(400, {
      code: 'INVALID_TWINCAT_EXPORT', message: '第 1 个变量的说明含 XML 不允许的字符。',
    })).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    button('下载 PLCopen XML').onClick()
    await settle()
    expect(renderToStaticMarkup(draw() as ReactElement)).toContain('第 1 个变量的说明含 XML 不允许的字符。')
    button('下载 PLCopen XML').onClick()
    await settle()
    expect(renderToStaticMarkup(draw() as ReactElement)).toContain('无法连接 HMI 服务')
    expect(downloadBlob).not.toHaveBeenCalled()
    button('下载 PLCopen XML').onClick()
    await settle()
    expect(exportFile.mock.lastCall?.[0].groupName).toBe('NewGroup')
    expect(downloadBlob).toHaveBeenCalledTimes(1)
  })

  it.each(['cancel', 'unmount', 'session abort'] as const)('discards a late download on %s', async (reason) => {
    const { button, chooseGroup, exportFile, onCancel, scope } = setup([tags[0]])
    let complete!: (file: PlcopenExportFile) => void
    exportFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    chooseGroup('gBCDEMO')
    button('下载 PLCopen XML').onClick()
    const signal = exportFile.mock.calls[0][1]
    expect(signal.aborted).toBe(false)
    if (reason === 'cancel') {
      button('取消导出').onClick()
      expect(onCancel).toHaveBeenCalledTimes(1)
    } else if (reason === 'unmount') renderer.unmount()
    else scope.abort()
    expect(signal.aborted).toBe(true)
    complete(file)
    await settle()
    expect(downloadBlob).not.toHaveBeenCalled()
  })
})
