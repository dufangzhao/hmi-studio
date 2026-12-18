import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AdsSymbolNode,
  AdsTestRequest,
  DiagnosticsReport,
  ScreenJson,
  TagDefinition,
  TagRefsResponse,
  TagsJson,
  TwinCatSnapshot,
} from '../../contracts'
import { HmiApiError } from '../../services/apiClient'
import { SectionHint } from '../../components/SectionHint'
import { createHookRenderer, findElement } from '../../test/renderHooks'
import { draftScreen as makeDraftScreen } from '../tagFixtures'
import { TwinCatSyncPanel, type TwinCatSyncPanelProps } from './TwinCatSyncPanel'
import {
  DIFF_PAGE_SIZE,
  TwinCatSyncPanelDiff,
  type TwinCatSyncPanelDiffProps,
} from './TwinCatSyncPanelDiff'

vi.mock('react', async (importOriginal) => (await import('../../test/renderHooks')).mockReactHooks(await importOriginal()))

function findAllElements(
  tree: ReactNode,
  matches: (element: ReactElement) => boolean,
  out: ReactElement[] = [],
): ReactElement[] {
  if (Array.isArray(tree)) {
    for (const child of tree) findAllElements(child, matches, out)
  } else if (tree && typeof tree === 'object' && 'props' in tree) {
    const element = tree as ReactElement<{ children?: ReactNode }>
    if (matches(element)) out.push(element)
    findAllElements(element.props.children, matches, out)
  }
  return out
}

function makeFile(path: string, content = 'content'): File {
  const name = path.split('/').at(-1)!
  const file = new File([content], name)
  if (path.includes('/')) {
    Object.defineProperty(file, 'webkitRelativePath', { value: path })
  }
  return file
}

function leaf(symbolPath: string, overrides: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return {
    symbolPath,
    name: symbolPath.split('.').at(-1) ?? symbolPath,
    rawType: 'REAL',
    hmiType: 'float32',
    canBind: true,
    rejectReason: null,
    hasChildren: false,
    arrayBounds: null,
    isSystem: false,
    ...overrides,
  }
}

function group(symbolPath: string, overrides: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return {
    symbolPath,
    name: symbolPath.split('.').at(-1) ?? symbolPath,
    rawType: '',
    hmiType: undefined,
    canBind: false,
    rejectReason: null,
    hasChildren: true,
    arrayBounds: null,
    isSystem: false,
    ...overrides,
  }
}

function makeCatalog(tags: TagDefinition[] = []): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: [
      { id: 'sim-1', protocol: 'simulator', enabled: true },
      {
        id: 'ads-plc-1',
        protocol: 'beckhoff-ads',
        enabled: true,
        pollIntervalMs: 1000,
        ads: { amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000 },
      },
      {
        id: 'meter-mb-1',
        protocol: 'modbus-tcp',
        enabled: false,
        modbus: { host: '192.168.1.20', port: 502, unitId: 1 },
      },
    ],
    tags,
  }
}

const validReport: DiagnosticsReport = { diagnostics: [], errorCount: 0, warningCount: 0, valid: true }

function makeProps(overrides: Partial<TwinCatSyncPanelProps> = {}): TwinCatSyncPanelProps {
  return {
    catalog: makeCatalog(),
    initialDeviceId: 'ads-plc-1',
    readTwinCatFiles: vi.fn(async (_files: readonly File[], _signal: AbortSignal): Promise<TwinCatSnapshot> => ({
      origin: 'tmc', complete: true, warnings: [], nodes: [],
    })),
    readAdsSnapshot: vi.fn(async (_body: AdsTestRequest, _signal: AbortSignal): Promise<TwinCatSnapshot> => ({
      origin: 'ads-online', complete: true, symbolVersion: 0, warnings: [], nodes: [],
    })),
    validate: vi.fn(async () => validReport),
    getRefs: vi.fn(async (tagId: string): Promise<TagRefsResponse> => ({
      tagId, nodeRefs: [], alarmConfigured: false, alarmEnabled: false,
    })),
    onApply: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  }
}

let renderer: ReturnType<typeof createHookRenderer>
let diffRenderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  renderer = createHookRenderer()
  diffRenderer = createHookRenderer()
})
afterEach(() => {
  diffRenderer.unmount()
  renderer.unmount()
  vi.restoreAllMocks()
})

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

function renderPanel(props: TwinCatSyncPanelProps): { tree: ReactElement; combined: ReactNode[] } {
  const tree = renderer.render(() => TwinCatSyncPanel(props))
  const diffEl = findElement<TwinCatSyncPanelDiffProps>(tree, el => el.type === TwinCatSyncPanelDiff)
  const diffTree = diffEl ? diffRenderer.render(() => TwinCatSyncPanelDiff(diffEl.props)) : null
  return { tree, combined: diffTree ? [tree, diffTree] : [tree] }
}

const htmlOf = (rendered: { tree: ReactElement }) => renderToStaticMarkup(rendered.tree)

function inputByAria(rendered: { combined: ReactNode[] }, label: string) {
  return findElement<{
    value?: string
    checked?: boolean
    disabled?: boolean
    onChange: (event: unknown) => void
  }>(rendered.combined, el => el.type === 'input' && el.props['aria-label'] === label)!.props
}

function selectByAria(rendered: { combined: ReactNode[] }, label: string) {
  return findElement<{
    value?: string
    disabled?: boolean
    onChange: (event: unknown) => void
  }>(rendered.combined, el => el.type === 'select' && el.props['aria-label'] === label)!.props
}

function buttonByText(rendered: { combined: ReactNode[] }, label: string) {
  return findElement<{ disabled?: boolean; onClick: () => void }>(
    rendered.combined,
    el => el.type === 'button' && [el.props.children].flat().filter(x => typeof x === 'string').join('').trim() === label,
  )!.props
}

function buttonByAria(rendered: { combined: ReactNode[] }, label: string) {
  return findElement<{ disabled?: boolean; onClick: () => void; 'aria-expanded'?: boolean }>(
    rendered.combined,
    el => el.type === 'button' && el.props['aria-label'] === label,
  )!.props
}

describe('TwinCatSyncPanel 文件/文件夹读取与主动 PLC 核对', () => {
  it('选择工程文件仅调用 readTwinCatFiles，不触发在线 PLC 读取，支持重选同名文件且取消不覆盖旧结果', async () => {
    const snap: TwinCatSnapshot = {
      origin: 'tmc',
      plcProject: 'DemoPlc',
      complete: true,
      warnings: [],
      nodes: [
        { node: group('MAIN') },
        { parentPath: 'MAIN', node: leaf('MAIN.Temp', { comment: '上层油温' }) },
      ],
    }
    const readTwinCatFiles = vi.fn(async (_files: readonly File[], _signal: AbortSignal) => snap)
    const readAdsSnapshot = vi.fn(async (_body: AdsTestRequest, _signal: AbortSignal) => snap)
    const props = makeProps({ readTwinCatFiles, readAdsSnapshot })
    const draw = () => renderPanel(props)

    const initial = draw()
    expect(readTwinCatFiles).not.toHaveBeenCalled()
    expect(readAdsSnapshot).not.toHaveBeenCalled()
    expect(findAllElements(initial.combined, el => el.type === SectionHint).length).toBeGreaterThanOrEqual(3)

    const file = makeFile('Application.tmc')
    const event = { target: { files: [file], value: 'C:\\fakepath\\Application.tmc' } }
    inputByAria(initial, '选择 TwinCAT 文件').onChange(event)
    expect(event.target.value).toBe('')
    await settle()

    expect(readTwinCatFiles).toHaveBeenCalledTimes(1)
    expect(readTwinCatFiles.mock.calls[0][0]).toEqual([file])
    expect(readAdsSnapshot).not.toHaveBeenCalled()
    const loadedHtml = htmlOf(draw())
    expect(loadedHtml).toContain('TMC 编译文件')
    expect(loadedHtml).toContain('Application.tmc')
    expect(loadedHtml).toContain('DemoPlc')

    // 取消文件选择器（空文件列表）保留当前快照
    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [], value: '' } })
    await settle()
    expect(readTwinCatFiles).toHaveBeenCalledTimes(1)
    expect(htmlOf(draw())).toContain('Application.tmc')

    // 重选同一个文件再次解析
    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [file], value: 'Application.tmc' } })
    await settle()
    expect(readTwinCatFiles).toHaveBeenCalledTimes(2)
    expect(readAdsSnapshot).not.toHaveBeenCalled()
  })

  it('文件夹读取只上传允许的源码文件（含 .plcproj 和逻辑相对路径），绝不上传 .tmc 或无关文件', async () => {
    const readTwinCatFiles = vi.fn(async (_files: readonly File[], _signal: AbortSignal): Promise<TwinCatSnapshot> => ({
      origin: 'source',
      plcProject: 'MainPlc',
      complete: false,
      warnings: ['源码模式仅解析静态声明'],
      nodes: [{ node: leaf('GVL.Speed', { rawType: 'LREAL', hmiType: 'float64' }) }],
    }))
    const readAdsSnapshot = vi.fn()
    const props = makeProps({ readTwinCatFiles, readAdsSnapshot })
    const draw = () => renderPanel(props)

    const folderFiles = [
      makeFile('Unit3/MainPlc.plcproj'),
      makeFile('Unit3/GVLs/GVL.TcGVL'),
      makeFile('Unit3/POUs/MAIN.TcPOU'),
      makeFile('Unit3/DUTs/Axis.TcDUT'),
      makeFile('Unit3/_Boot/Application.tmc'),
      makeFile('Unit3/Other.xml'),
      makeFile('Unit3/Notes.txt'),
    ]
    inputByAria(draw(), '选择 TwinCAT 源码文件夹').onChange({ target: { files: folderFiles, value: 'dir' } })
    await settle()

    expect(readAdsSnapshot).not.toHaveBeenCalled()
    expect(readTwinCatFiles).toHaveBeenCalledTimes(1)
    const uploaded = readTwinCatFiles.mock.calls[0][0]
    expect(uploaded.map(item => item.webkitRelativePath)).toEqual([
      'Unit3/MainPlc.plcproj',
      'Unit3/GVLs/GVL.TcGVL',
      'Unit3/POUs/MAIN.TcPOU',
      'Unit3/DUTs/Axis.TcDUT',
    ])
    const html = htmlOf(draw())
    expect(html).toContain('来源未完整确认')
    expect(html).toContain('源码模式仅解析静态声明')
    expect(html).toContain('已忽略 3 个编译产物或无关文件')
  })

  it('文件夹存在多个 .plcproj 时要求用户先选定工程范围，再只上传该工程源码', async () => {
    const readTwinCatFiles = vi.fn(async (_files: readonly File[], _signal: AbortSignal): Promise<TwinCatSnapshot> => ({
      origin: 'source',
      complete: false,
      warnings: [],
      nodes: [{ node: leaf('MAIN.B') }],
    }))
    const props = makeProps({ readTwinCatFiles })
    const draw = () => renderPanel(props)

    const folderFiles = [
      makeFile('Repo/ProjA/ProjA.plcproj'),
      makeFile('Repo/ProjA/A.TcGVL'),
      makeFile('Repo/ProjB/ProjB.plcproj'),
      makeFile('Repo/ProjB/B.TcPOU'),
      makeFile('Repo/ProjB/Build.tmc'),
    ]
    inputByAria(draw(), '选择 TwinCAT 源码文件夹').onChange({ target: { files: folderFiles, value: 'dir' } })
    expect(readTwinCatFiles).not.toHaveBeenCalled()
    expect(htmlOf(draw())).toContain('包含 2 个 PLC 工程')

    selectByAria(draw(), '选择 PLC 工程范围').onChange({ target: { value: 'Repo/ProjB/ProjB.plcproj' } })
    buttonByText(draw(), '解析所选工程').onClick()
    await settle()

    expect(readTwinCatFiles).toHaveBeenCalledTimes(1)
    expect(readTwinCatFiles.mock.calls[0][0].map(f => f.webkitRelativePath)).toEqual([
      'Repo/ProjB/ProjB.plcproj',
      'Repo/ProjB/B.TcPOU',
    ])
  })

  it('只有主动点击「与 PLC 核对」才调用 readAdsSnapshot；模拟器目标禁用在线核对', async () => {
    const readAdsSnapshot = vi.fn(async (_body: AdsTestRequest, _signal: AbortSignal): Promise<TwinCatSnapshot> => ({
      origin: 'ads-online',
      complete: true,
      symbolVersion: 0,
      warnings: [],
      nodes: [{ node: leaf('MAIN.Run', { rawType: 'BOOL', hmiType: 'bool' }) }],
    }))
    const props = makeProps({ initialDeviceId: 'sim-1', readAdsSnapshot })
    const draw = () => renderPanel(props)

    // 模拟器目标禁用在线核对
    expect(buttonByText(draw(), '与 PLC 核对').disabled).toBe(true)
    expect(readAdsSnapshot).not.toHaveBeenCalled()

    // 切换到 ADS 目标并主动点击
    selectByAria(draw(), '目标数据源').onChange({ target: { value: 'ads-plc-1' } })
    const checkBtn = buttonByText(draw(), '与 PLC 核对')
    expect(checkBtn.disabled).toBe(false)
    checkBtn.onClick()
    await settle()

    expect(readAdsSnapshot).toHaveBeenCalledTimes(1)
    expect(readAdsSnapshot.mock.calls[0][0]).toEqual({ amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000 })
    const html = htmlOf(draw())
    expect(html).toContain('在线 ADS 快照')
    expect(html).toContain('符号版本：0')
  })
})

describe('TwinCatSyncPanel 切换来源与目标时隔离旧结果', () => {
  const fileSnapshot: TwinCatSnapshot = {
    origin: 'tmc', complete: true, warnings: [], nodes: [{ node: leaf('MAIN.Speed') }],
  }
  const onlineSnapshot: TwinCatSnapshot = { ...fileSnapshot, origin: 'ads-online', symbolVersion: 1 }

  function deferred<T>() {
    let resolve!: (value: T) => void
    let reject!: (error: Error) => void
    const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
    return { promise, resolve, reject }
  }

  function choose(props: TwinCatSyncPanelProps, files: File[], folder = false) {
    inputByAria(renderPanel(props), folder ? '选择 TwinCAT 源码文件夹' : '选择 TwinCAT 文件')
      .onChange({ target: { files, value: '' } })
  }

  function expectEmpty(props: TwinCatSyncPanelProps) {
    const html = htmlOf(renderPanel(props))
    expect(html).not.toContain('MAIN.Speed')
    expect(html).toContain('已选 0 个变量')
    expect(html).not.toContain('校验并应用到草稿')
    expect(html).not.toContain('正在全表校验')
  }

  async function selectSpeed(props: TwinCatSyncPanelProps) {
    await settle()
    inputByAria(renderPanel(props), '选择 MAIN.Speed').onChange({ target: { checked: true } })
    const apply = buttonByText(renderPanel(props), '校验并应用到草稿')
    expect(apply.disabled).toBe(false)
    return apply
  }

  it('设备 A 在线结果不能带到设备 B，切回 A 也不能恢复已丢弃的结果或迟到的请求', async () => {
    const catalog = makeCatalog()
    catalog.devices.push({
      id: 'ads-plc-2', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
      ads: { amsNetId: '127.0.0.1.1.1', adsPort: 852 },
    })
    const pending = deferred<TwinCatSnapshot>()
    const props = makeProps({ catalog })
    const read = vi.mocked(props.readAdsSnapshot!).mockResolvedValueOnce(onlineSnapshot).mockReturnValueOnce(pending.promise)
    const target = (value: string) => selectByAria(renderPanel(props), '目标数据源').onChange({ target: { value } })
    buttonByText(renderPanel(props), '与 PLC 核对').onClick()
    await selectSpeed(props)
    target('ads-plc-2')
    expectEmpty(props)
    buttonByText(renderPanel(props), '与 PLC 核对').onClick()
    expect(read.mock.calls[1][0].adsPort).toBe(852)
    target('ads-plc-1')
    expect(read.mock.calls[1][1].aborted).toBe(true)
    pending.resolve(onlineSnapshot)
    await settle()
    expectEmpty(props)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('设备编号不变但草稿修改了 ADS 端口，旧的在线快照和迟到校验均失效', async () => {
    const validation = deferred<DiagnosticsReport>()
    const props = makeProps({ readAdsSnapshot: vi.fn(async () => onlineSnapshot) })
    const validate = vi.mocked(props.validate).mockReturnValueOnce(validation.promise)
    buttonByText(renderPanel(props), '与 PLC 核对').onClick()
    const apply = await selectSpeed(props)
    apply.onClick()
    const catalog = makeCatalog()
    for (const device of catalog.devices) {
      if (device.protocol === 'beckhoff-ads') device.ads.adsPort = 852
    }
    const changed = { ...props, catalog }
    renderPanel(changed)
    expectEmpty(changed)
    expect(validate.mock.calls[0][1].aborted).toBe(true)
    validation.resolve(validReport)
    await settle()
    expect(props.onApply).not.toHaveBeenCalled()
    expectEmpty(props)
  })

  it('再次核对 PLC 立即清空旧结果，服务器拒绝后也不能应用', async () => {
    const pending = deferred<TwinCatSnapshot>()
    const props = makeProps()
    vi.mocked(props.readAdsSnapshot!).mockResolvedValueOnce(onlineSnapshot).mockReturnValueOnce(pending.promise)
    buttonByText(renderPanel(props), '与 PLC 核对').onClick()
    await selectSpeed(props)
    buttonByText(renderPanel(props), '与 PLC 核对').onClick()
    expectEmpty(props)
    pending.reject(new HmiApiError(403, { code: 'ADS_TARGET_NOT_ALLOWED', message: '目标不在白名单中。' }))
    await settle()
    expectEmpty(props)
    expect(htmlOf(renderPanel(props))).toContain('ADS_TARGET_NOT_ALLOWED')
  })

  it('取消选择保留勾选，换文件则立即撤销旧结果，读取失败后不能恢复', async () => {
    const pending = deferred<TwinCatSnapshot>()
    const props = makeProps()
    vi.mocked(props.readTwinCatFiles).mockResolvedValueOnce(fileSnapshot).mockReturnValueOnce(pending.promise)
    choose(props, [makeFile('A.tmc')])
    const oldApply = await selectSpeed(props)
    choose(props, [])
    expect(inputByAria(renderPanel(props), '选择 MAIN.Speed').checked).toBe(true)
    choose(props, [makeFile('B.tmc')])
    expectEmpty(props)
    oldApply.onClick()
    expect(props.validate).not.toHaveBeenCalled()
    pending.reject(new HmiApiError(400, { code: 'BAD_TMC', message: '编译文件损坏' }))
    await settle()
    expect(htmlOf(renderPanel(props))).toContain('编译文件损坏')
    expectEmpty(props)
  })

  it.each([
    { kind: '不支持的文件', files: ['bad.txt'], folder: false, message: '仅支持' },
    { kind: '多工程文件夹', files: ['R/A/A.plcproj', 'R/A/A.TcGVL', 'R/B/B.plcproj', 'R/B/B.TcGVL'], folder: true, message: '包含 2 个 PLC 工程' },
  ])('选择$kind 时终止旧校验和引用查询，迟到结果不能用于下一次读取', async ({ files, folder, message }) => {
    const validation = deferred<DiagnosticsReport>()
    const refs = deferred<TagRefsResponse>()
    const props = makeProps({
      catalog: makeCatalog([{
        id: 'OLD', name: '旧变量', dataType: 'float32', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.Old', rawType: 'REAL' } },
      }]),
      readTwinCatFiles: vi.fn(async () => fileSnapshot),
    })
    const validate = vi.mocked(props.validate).mockReturnValueOnce(validation.promise)
    const lookup = vi.mocked(props.getRefs!).mockReturnValueOnce(refs.promise)
    choose(props, [makeFile('A.tmc')])
    const apply = await selectSpeed(props)
    buttonByAria(renderPanel(props), '核对画面引用 OLD').onClick()
    apply.onClick()
    choose(props, files.map(path => makeFile(path)), folder)
    expect(htmlOf(renderPanel(props))).toContain(message)
    expectEmpty(props)
    expect(htmlOf(renderPanel(props))).not.toContain('重新解析文件')
    expect(validate.mock.calls[0][1].aborted).toBe(true)
    expect(lookup.mock.calls[0][1]?.aborted).toBe(true)
    validation.resolve(validReport)
    await settle()
    expect(props.onApply).not.toHaveBeenCalled()
    choose(props, [makeFile('C.tmc')])
    await settle()
    refs.reject(new Error('旧引用错误'))
    await settle()
    expect(htmlOf(renderPanel(props))).not.toContain('旧引用错误')
    expect(buttonByAria(renderPanel(props), '核对画面引用 OLD').disabled).toBeFalsy()
  })

  it('读取中取消迁移不会自动勾选模拟器变量，离线结果按最新来源和目标重新勾选', async () => {
    const pending = deferred<TwinCatSnapshot>()
    const props = makeProps({
      catalog: makeCatalog([{
        id: 'SIM.Speed', name: '转速', dataType: 'float32', access: 'ro', deviceId: 'sim-1',
        sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Speed', rawType: 'REAL', status: 'active' },
      }]),
      readTwinCatFiles: vi.fn(() => pending.promise),
    })
    const change = (label: string, value: string) => selectByAria(renderPanel(props), label).onChange({ target: { value } })
    const checked = () => inputByAria(renderPanel(props), '选择 MAIN.Speed').checked
    change('从模拟器迁移到 ADS', 'sim-1')
    choose(props, [makeFile('A.tmc')])
    change('从模拟器迁移到 ADS', '')
    pending.resolve(fileSnapshot)
    await settle()
    expect(checked()).toBe(false)
    expect(buttonByText(renderPanel(props), '校验并应用到草稿').disabled).toBe(true)
    change('从模拟器迁移到 ADS', 'sim-1')
    expect(checked()).toBe(true)
    change('从模拟器迁移到 ADS', '')
    expect(checked()).toBe(false)
    change('目标数据源', 'sim-1')
    expect(checked()).toBe(true)
    change('目标数据源', 'ads-plc-1')
    expect(checked()).toBe(false)
    expect(props.readTwinCatFiles).toHaveBeenCalledTimes(1)
    expect(props.readAdsSnapshot).not.toHaveBeenCalled()
  })
})

describe('TwinCatSyncPanel 变量树交互、搜索、系统项过滤与大数据量渲染限制', () => {
  it('默认隐藏系统项，支持按完整路径/类型/注释搜索、展开数组与结构体、分组批量勾选及全选搜索结果', async () => {
    const snap: TwinCatSnapshot = {
      origin: 'tmc',
      complete: true,
      warnings: [],
      nodes: [
        { node: group('PLC_PRG') },
        { parentPath: 'PLC_PRG', node: group('PLC_PRG.AL', { arrayBounds: '[1..2]' }) },
        { parentPath: 'PLC_PRG.AL', node: leaf('PLC_PRG.AL[1]', { rawType: 'LREAL', hmiType: 'float64', comment: '一号油温' }) },
        { parentPath: 'PLC_PRG.AL', node: leaf('PLC_PRG.AL[2]', { rawType: 'REAL', hmiType: 'float32', comment: '二号转速' }) },
        { parentPath: 'PLC_PRG', node: leaf('PLC_PRG.BigInt', { rawType: 'ULINT', hmiType: null, canBind: false, rejectReason: '不支持 64 位整数' }) },
        { node: group('TwinCAT_SystemInfoVarList', { isSystem: true }) },
        { parentPath: 'TwinCAT_SystemInfoVarList', node: leaf('TwinCAT_SystemInfoVarList._AppInfo', { rawType: 'UINT', hmiType: 'uint16', isSystem: true }) },
      ],
    }
    const props = makeProps({ readTwinCatFiles: vi.fn(async () => snap) })
    const draw = () => renderPanel(props)

    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [makeFile('App.tmc')], value: 'App.tmc' } })
    await settle()

    // 默认隐藏系统变量
    expect(htmlOf(draw())).not.toContain('TwinCAT_SystemInfoVarList')
    expect(htmlOf(draw())).toContain('工程变量 3 · 系统项 1')

    // 展开数组节点查看下标与不可直绑原因
    buttonByAria(draw(), '展开 PLC_PRG').onClick()
    buttonByAria(draw(), '展开 PLC_PRG.AL').onClick()
    const expandedHtml = htmlOf(draw())
    expect(expandedHtml).toContain('PLC_PRG.AL[1]')
    expect(expandedHtml).toContain('[1..2]')
    expect(expandedHtml).toContain('double · LREAL')
    expect(expandedHtml).toContain('不可直绑')
    expect(inputByAria(draw(), '选择 PLC_PRG.BigInt').disabled).toBe(true)

    // 先手动勾选 AL[2]
    inputByAria(draw(), '选择 PLC_PRG.AL[2]').onChange({ target: { checked: true } })
    expect(htmlOf(draw())).toContain('已选 1 个变量')

    // 按注释搜索“油温”，左侧树仅展示匹配分支，点击「全选搜索结果」仅追加直接匹配叶子并保留已有手动勾选
    inputByAria(draw(), '搜索 TwinCAT 变量').onChange({ target: { value: '油温' } })
    const searchedPaths = findAllElements(draw().combined, el => el.props['data-twincat-row'] === 'true')
      .map(el => el.props['data-symbol-path'])
    expect(searchedPaths).toContain('PLC_PRG.AL[1]')
    expect(searchedPaths).not.toContain('PLC_PRG.AL[2]')
    buttonByText(draw(), '全选搜索结果').onClick()
    expect(htmlOf(draw())).toContain('已选 2 个变量')

    // 按类型关键字搜索 LREAL
    inputByAria(draw(), '搜索 TwinCAT 变量').onChange({ target: { value: 'LREAL' } })
    expect(findAllElements(draw().combined, el => el.props['data-twincat-row'] === 'true')
      .map(el => el.props['data-symbol-path'])).toContain('PLC_PRG.AL[1]')
    buttonByText(draw(), '清空搜索').onClick()

    // 分组批量取消勾选再批量勾选
    inputByAria(draw(), '选择 PLC_PRG.AL').onChange({ target: { checked: false } })
    expect(htmlOf(draw())).toContain('已选 0 个变量')
    inputByAria(draw(), '选择 PLC_PRG.AL').onChange({ target: { checked: true } })
    expect(htmlOf(draw())).toContain('已选 2 个变量')

    // 取消隐藏系统变量并勾选系统变量，再重新隐藏时应自动清除已选系统变量
    inputByAria(draw(), '隐藏系统变量').onChange({ target: { checked: false } })
    expect(htmlOf(draw())).toContain('TwinCAT_SystemInfoVarList')
    buttonByAria(draw(), '展开 TwinCAT_SystemInfoVarList').onClick()
    inputByAria(draw(), '选择 TwinCAT_SystemInfoVarList._AppInfo').onChange({ target: { checked: true } })
    expect(htmlOf(draw())).toContain('已选 3 个变量')
    inputByAria(draw(), '隐藏系统变量').onChange({ target: { checked: true } })
    expect(htmlOf(draw())).toContain('已选 2 个变量')
    expect(htmlOf(draw())).not.toContain('TwinCAT_SystemInfoVarList')
  })

  it('3,000 个变量树和差异列表限制同时渲染的行数（虚拟窗口 + 分页）', async () => {
    const nodes: TwinCatSnapshot['nodes'] = Array.from({ length: 3000 }, (_, i) => ({
      node: leaf(`MAIN.V${i}`),
    }))
    const props = makeProps({
      readTwinCatFiles: vi.fn(async (): Promise<TwinCatSnapshot> => ({ origin: 'tmc', complete: true, warnings: [], nodes })),
    })
    const draw = () => renderPanel(props)

    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [makeFile('Big.tmc')], value: 'Big.tmc' } })
    await settle()

    const treeRows = findAllElements(draw().combined, el => el.props['data-twincat-row'] === 'true')
    expect(treeRows.length).toBeGreaterThan(0)
    expect(treeRows.length).toBeLessThan(40)

    buttonByText(draw(), '全选可见变量').onClick()
    const diffItems = findAllElements(draw().combined, el => el.props.className === 'hmi-tc-sync__diff-item')
    expect(diffItems.length).toBe(DIFF_PAGE_SIZE)
    expect(htmlOf(draw())).toContain('第 1 / 38 页')
  })
})

describe('TwinCatSyncPanel 差异预览、改名关联、模拟器转 ADS、按需引用核对与校验保护', () => {
  it('展示新增/保留/冲突/缺失/改名关联，支持按需核对画面引用并合并草稿，应用前执行全表校验且只应用到草稿', async () => {
    const existingTemp: TagDefinition = {
      id: 'T02.Temp1',
      name: 'T02 上层油温',
      dataType: 'float32',
      access: 'rw',
      deviceId: 'ads-plc-1',
      unit: '℃',
      address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'REAL' } },
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Temp', rawType: 'REAL', status: 'active' },
    }
    const existingAbsent: TagDefinition = {
      id: 'OLD.Flag',
      name: '旧标志',
      dataType: 'bool',
      access: 'ro',
      deviceId: 'ads-plc-1',
      address: { ads: { symbolPath: 'MAIN.OldFlag', rawType: 'BOOL' } },
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.OldFlag', rawType: 'BOOL', status: 'active' },
    }
    const existingConflict: TagDefinition = {
      id: 'FLOW.Val',
      name: '流量',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'ads-plc-1',
      address: { ads: { symbolPath: 'MAIN.Flow', rawType: 'REAL' } },
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Flow', rawType: 'REAL', status: 'active' },
    }
    const existingKeep: TagDefinition = {
      id: 'KEEP.Val',
      name: '保持不变',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'ads-plc-1',
      address: { ads: { symbolPath: 'MAIN.Keep', rawType: 'REAL' } },
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Keep', rawType: 'REAL', status: 'active' },
    }

    const snap: TwinCatSnapshot = {
      origin: 'tmc',
      complete: true,
      warnings: [],
      nodes: [
        { node: leaf('MAIN.TempNew', { rawType: 'REAL', hmiType: 'float32', comment: '新油温' }) },
        { node: leaf('MAIN.Valve', { rawType: 'BIT', hmiType: 'bool' }) },
        { node: leaf('MAIN.Flow', { rawType: 'LREAL', hmiType: 'float64' }) },
        { node: leaf('MAIN.Keep', { rawType: 'REAL', hmiType: 'float32' }) },
      ],
    }

    const screen: ScreenJson = makeDraftScreen()
    const getRefs = vi.fn(async (tagId: string): Promise<TagRefsResponse> => ({
      tagId,
      nodeRefs: tagId === 'T02.Temp1'
        ? [
            { screenId: 'main-power', screenTitle: '主接线图', nodeId: 'n-t02', widgetId: 'numeric-box', label: 'T02 油温', slotKey: 'value' },
            { screenId: 'aux-screen', screenTitle: '辅助画面', nodeId: 'n-aux', widgetId: 'numeric-box', label: '辅助油温', slotKey: 'value' },
          ]
        : [],
      alarmConfigured: true,
      alarmEnabled: true,
    }))
    const validate = vi.fn(async () => validReport)
    const onApply = vi.fn()
    const props = makeProps({
      catalog: makeCatalog([existingTemp, existingAbsent, existingConflict, existingKeep]),
      draftScreen: screen,
      readTwinCatFiles: vi.fn(async () => snap),
      validate,
      getRefs,
      onApply,
    })
    const draw = () => renderPanel(props)

    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [makeFile('v2.tmc')], value: 'v2.tmc' } })
    await settle()

    // 载入快照时不能自动批量发 getRefs 请求；本地草稿引用立即可见
    expect(getRefs).not.toHaveBeenCalled()
    const initialHtml = htmlOf(draw())
    expect(initialHtml).toContain('当前画面草稿引用 2 处')
    expect(initialHtml).toContain('类型冲突')
    expect(initialHtml).toContain('保留（无变化）')
    expect(initialHtml).toContain('缺失')

    // 未确认改名/缺失、未勾选新增前，无变更且禁用应用
    expect(initialHtml).toContain('当前无变更')
    expect(buttonByText(draw(), '校验并应用到草稿').disabled).toBe(true)

    // 按需核对 T02.Temp1 画面引用，合并去重草稿 2 处 + 磁盘辅助画面 1 处 = 共 3 处
    buttonByAria(draw(), '核对画面引用 T02.Temp1').onClick()
    await settle()
    expect(getRefs).toHaveBeenCalledTimes(1)
    expect(getRefs.mock.calls[0][0]).toBe('T02.Temp1')
    const afterRefHtml = htmlOf(draw())
    expect(afterRefHtml).toContain('画面引用 3 处')
    expect(afterRefHtml).toContain('已启用报警')
    expect(afterRefHtml).toContain('辅助画面')

    // 显式关联改名 T02.Temp1 -> MAIN.TempNew，验证取消改名可恢复，再重新关联，显式标记 OLD.Flag 缺失，并勾选新增 MAIN.Valve
    selectByAria(draw(), '改名关联 T02.Temp1').onChange({ target: { value: 'MAIN.TempNew' } })
    expect(htmlOf(draw())).toContain('MAIN.Temp → MAIN.TempNew')
    buttonByText(draw(), '取消改名关联').onClick()
    expect(htmlOf(draw())).not.toContain('MAIN.Temp → MAIN.TempNew')
    selectByAria(draw(), '改名关联 T02.Temp1').onChange({ target: { value: 'MAIN.TempNew' } })
    inputByAria(draw(), '标记缺失 OLD.Flag').onChange({ target: { checked: true } })
    inputByAria(draw(), '选择 MAIN.Valve').onChange({ target: { checked: true } })

    const readyHtml = htmlOf(draw())
    expect(readyHtml).toContain('改名关联')
    expect(readyHtml).toContain('MAIN.Temp → MAIN.TempNew')
    expect(readyHtml).toContain('将变更 3 项')

    // 应用前先全表校验失败 -> 阻断且不调用 onApply
    validate.mockResolvedValueOnce({
      valid: false,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [{ severity: 'error', code: 'HMI007', file: 'tags.json', message: '画面绑定类型不匹配', path: 'tags[0]' }],
    })
    buttonByText(draw(), '校验并应用到草稿').onClick()
    await settle()
    expect(validate).toHaveBeenCalledTimes(1)
    expect(onApply).not.toHaveBeenCalled()
    expect(htmlOf(draw())).toContain('全表校验发现阻断错误')

    // 校验通过后应用到草稿，验证保留原有属性、不删点
    validate.mockResolvedValueOnce(validReport)
    buttonByText(draw(), '校验并应用到草稿').onClick()
    await settle()
    expect(onApply).toHaveBeenCalledTimes(1)
    const appliedCatalog = onApply.mock.calls[0][0] as TagsJson
    expect(appliedCatalog.tags).toHaveLength(5)
    expect(appliedCatalog.tags.find(t => t.id === 'T02.Temp1')).toMatchObject({
      name: 'T02 上层油温',
      unit: '℃',
      access: 'rw',
      address: { ads: { symbolPath: 'MAIN.TempNew', rawType: 'REAL' } },
    })
    expect(appliedCatalog.tags.find(t => t.id === 'OLD.Flag')?.sourceMeta?.status).toBe('missing')
    expect(appliedCatalog.tags.find(t => t.id === 'FLOW.Val')?.address?.ads?.rawType).toBe('REAL')
    expect(appliedCatalog.tags.find(t => t.id === 'MAIN.Valve')?.access).toBe('ro')
  })

  it('显式选择「从模拟器迁移到 ADS」才迁移兼容变量，默认不迁移', async () => {
    const simTag: TagDefinition = {
      id: 'SIM.Speed',
      name: '仿真转速',
      dataType: 'float64',
      access: 'ro',
      deviceId: 'sim-1',
      sourceMeta: { origin: 'tmc', symbolPath: 'GVL.Speed', rawType: 'LREAL', status: 'active' },
    }
    const snap: TwinCatSnapshot = {
      origin: 'ads-online',
      complete: true,
      symbolVersion: 2,
      warnings: [],
      nodes: [{ node: leaf('GVL.Speed', { rawType: 'LREAL', hmiType: 'float64' }) }],
    }
    const onApply = vi.fn()
    const props = makeProps({
      catalog: makeCatalog([simTag]),
      initialDeviceId: 'ads-plc-1',
      readAdsSnapshot: vi.fn(async () => snap),
      onApply,
    })
    const draw = () => renderPanel(props)

    buttonByText(draw(), '与 PLC 核对').onClick()
    await settle()

    // 默认不迁移：SIM.Speed 不会被自动选中或改动
    expect(selectByAria(draw(), '从模拟器迁移到 ADS').value).toBe('')
    expect(htmlOf(draw())).toContain('当前无变更')

    // 显式选择从 sim-1 迁移
    selectByAria(draw(), '从模拟器迁移到 ADS').onChange({ target: { value: 'sim-1' } })
    expect(htmlOf(draw())).toContain('从模拟器转到 ads-plc-1')

    buttonByText(draw(), '校验并应用到草稿').onClick()
    await settle()
    expect(onApply).toHaveBeenCalledTimes(1)
    const applied = onApply.mock.calls[0][0] as TagsJson
    expect(applied.tags).toHaveLength(1)
    expect(applied.tags[0]).toMatchObject({
      id: 'SIM.Speed',
      name: '仿真转速',
      deviceId: 'ads-plc-1',
      address: { ads: { symbolPath: 'GVL.Speed', rawType: 'LREAL' } },
    })
  })

  it('切换目标数据源、迟到响应或校验期间草稿更新时取消旧请求并阻止误应用', async () => {
    let resolveFirst!: (value: TwinCatSnapshot) => void
    let firstSignal: AbortSignal | undefined
    const readTwinCatFiles = vi.fn((_files: readonly File[], signal: AbortSignal) => {
      if (!firstSignal) {
        firstSignal = signal
        return new Promise<TwinCatSnapshot>(resolve => { resolveFirst = resolve })
      }
      return Promise.resolve<TwinCatSnapshot>({
        origin: 'tmc', complete: true, warnings: [],
        nodes: [{ node: leaf('MAIN.Second') }],
      })
    })
    let resolveValidate!: (value: DiagnosticsReport) => void
    const validate = vi.fn(() => new Promise<DiagnosticsReport>(resolve => { resolveValidate = resolve }))
    const onApply = vi.fn()
    let currentProps = makeProps({ readTwinCatFiles, validate, onApply })
    const draw = () => renderPanel(currentProps)

    // 发起第一次文件读取，再切换文件 -> 旧请求被中止，迟到响应丢弃
    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [makeFile('first.tmc')], value: 'first.tmc' } })
    inputByAria(draw(), '选择 TwinCAT 文件').onChange({ target: { files: [makeFile('second.tmc')], value: 'second.tmc' } })
    expect(firstSignal?.aborted).toBe(true)
    resolveFirst({ origin: 'tmc', complete: true, warnings: [], nodes: [{ node: leaf('MAIN.First') }] })
    await settle()
    const html = htmlOf(draw())
    expect(html).toContain('MAIN.Second')
    expect(html).not.toContain('MAIN.First')

    // 勾选变量并触发校验，校验进行中外部草稿变化 -> 迟到校验不得调用 onApply
    inputByAria(draw(), '选择 MAIN.Second').onChange({ target: { checked: true } })
    buttonByText(draw(), '校验并应用到草稿').onClick()
    expect(validate).toHaveBeenCalledTimes(1)

    currentProps = { ...currentProps, catalog: makeCatalog() }
    draw()
    resolveValidate(validReport)
    await settle()
    expect(onApply).not.toHaveBeenCalled()
  })

  it('403 ADS_TARGET_NOT_ALLOWED 在线核对错误内联显示，不抛出未捕获异常', async () => {
    const readAdsSnapshot = vi.fn(async () => {
      throw new HmiApiError(403, { code: 'ADS_TARGET_NOT_ALLOWED', message: '目标不在白名单中。' })
    })
    const props = makeProps({ readAdsSnapshot })
    const draw = () => renderPanel(props)

    buttonByText(draw(), '与 PLC 核对').onClick()
    await settle()
    expect(htmlOf(draw())).toContain('ADS_TARGET_NOT_ALLOWED')
  })

  it('twinCatSyncPanel.css 只使用 --hmi-* 主题变量，无硬编码颜色字面量', () => {
    const cssPath = resolve(__dirname, 'twinCatSyncPanel.css')
    const css = readFileSync(cssPath, 'utf8')
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/)
    expect(css).toContain('var(--hmi-')
  })
})
