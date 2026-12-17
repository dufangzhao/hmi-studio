import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AdsPreviewRequest, AdsPreviewResponse, AdsSymbolNode, AdsSymbolsRequest, AdsSymbolsResponse,
  DiagnosticsReport, TagDefinition, TagsJson,
} from '../../contracts'
import { HmiApiError } from '../../services/apiClient'
import { createHookRenderer, findElement } from '../../test/renderHooks'
import { SectionHint } from '../../components/SectionHint'
import { AdsImportPanel } from './AdsImportPanel'
import type { AdsImportPanelProps } from './AdsImportPanel'

vi.mock('react', async (importOriginal) => (await import('../../test/renderHooks')).mockReactHooks(await importOriginal()))

function node(symbolPath: string, overrides: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return {
    symbolPath,
    name: symbolPath.split('.').pop() ?? symbolPath,
    rawType: 'LREAL',
    hmiType: 'float64',
    canBind: true,
    rejectReason: null,
    hasChildren: false,
    arrayBounds: null,
    isSystem: false,
    ...overrides,
  }
}

function symbolsResponse(nodes: AdsSymbolNode[], overrides: Partial<AdsSymbolsResponse> = {}): AdsSymbolsResponse {
  return {
    amsNetId: '127.0.0.1.1.1',
    adsPort: 851,
    adsState: 'Run',
    symbolVersion: 42,
    nodes,
    totalCount: nodes.length,
    visibleCount: nodes.length,
    systemHiddenCount: 0,
    bindableCount: nodes.filter((item) => item.canBind).length,
    truncated: false,
    parentPath: null,
    ...overrides,
  }
}

function adsCatalog(tags: TagDefinition[] = []): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: [
      { id: 'sim-1', protocol: 'simulator', enabled: true },
      {
        id: 'ads-plc-1', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
        ads: {
          amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000,
          readBatchSize: 250, excludeSystemVars: true,
        },
      },
      {
        id: 'ads-plc-2', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
        ads: { amsNetId: 'local', adsPort: 852, excludeSystemVars: false },
      },
    ],
    tags,
  }
}

const validReport: DiagnosticsReport = { diagnostics: [], errorCount: 0, warningCount: 0, valid: true }

function makeProps(overrides: Partial<AdsImportPanelProps> = {}): AdsImportPanelProps {
  return {
    catalog: adsCatalog(),
    initialDeviceId: 'ads-plc-1',
    fetchAdsSymbols: vi.fn(async () => symbolsResponse([])),
    previewAdsImport: vi.fn(async () => ({
      deviceId: 'ads-plc-1',
      summary: { total: 0, createCount: 0, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
      items: [],
      candidateTags: [],
    })),
    validate: vi.fn(async () => validReport),
    onApply: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  }
}

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => { renderer = createHookRenderer() })
afterEach(() => {
  renderer.unmount()
  vi.restoreAllMocks()
})

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function textOf(tree: ReactNode): string {
  return renderToStaticMarkup(tree as ReactElement)
}

function buttonByText(tree: ReactNode, label: string) {
  return findElement<{ disabled?: boolean; onClick?: () => void }>(
    tree,
    (element) => element.type === 'button' && [element.props.children].flat().join('') === label,
  )!.props
}

function buttonByAria(tree: ReactNode, label: string) {
  return findElement<{ disabled?: boolean; onClick?: () => void; 'aria-expanded'?: boolean }>(
    tree,
    (element) => element.type === 'button' && element.props['aria-label'] === label,
  )!.props
}

function checkbox(tree: ReactNode, label: string) {
  return findElement<{
    checked?: boolean
    disabled?: boolean
    onChange?: (event: { target: { checked: boolean } }) => void
  }>(
    tree,
    (element) => element.type === 'input' && element.props.type === 'checkbox' && element.props['aria-label'] === label,
  )!.props
}

function searchInput(tree: ReactNode) {
  return findElement<{
    value?: string
    onChange?: (event: { target: { value: string } }) => void
    onKeyDown?: (event: { key: string; preventDefault: () => void }) => void
  }>(
    tree,
    (element) => element.type === 'input' && element.props['aria-label'] === '搜索 ADS 变量',
  )!.props
}

function groupInput(tree: ReactNode) {
  return findElement<{ value?: string; onChange?: (event: { target: { value: string } }) => void }>(
    tree,
    (element) => element.type === 'input' && element.props['aria-label'] === '默认分组',
  )!.props
}

function deviceSelect(tree: ReactNode) {
  return findElement<{ value?: string; onChange?: (event: { target: { value: string } }) => void }>(
    tree,
    (element) => element.type === 'select' && element.props['aria-label'] === 'ADS 数据源',
  )!.props
}

function scrollContainerElement(tree: ReactNode) {
  return findElement<{ onScroll?: (event: { currentTarget: { scrollTop: number } }) => void }>(
    tree,
    (element) => element.props['data-ads-tree-scroll'] === 'true',
  )!
}

function scrollContainer(tree: ReactNode) {
  return scrollContainerElement(tree).props
}

function rowCount(markup: string): number {
  return (markup.match(/data-ads-row="true"/g) ?? []).length
}

describe('AdsImportPanel device and query controls', () => {
  it('shows a friendly empty state when the catalog has no beckhoff-ads device', () => {
    const props = makeProps({
      catalog: {
        schemaVersion: '1.0',
        devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
        tags: [],
      },
    })
    const tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(markup).toContain('aria-label="从PLC读取变量（ADS）"')
    expect(markup).toContain('添加倍福 ADS 数据源')
    expect(markup).toContain('「数据源」页')
    expect(markup).not.toContain('连接帮助')
    expect(markup).not.toContain('data-ads-tree-scroll')
    expect(props.fetchAdsSymbols).not.toHaveBeenCalled()
    buttonByText(tree, '取消').onClick?.()
    expect(props.onCancel).toHaveBeenCalledTimes(1)
  })

  it('区分读取为空、搜索无匹配和不可选项，直接给出原因或下一步', async () => {
    const fetchAdsSymbols = vi.fn<AdsImportPanelProps['fetchAdsSymbols']>()
      .mockResolvedValueOnce(symbolsResponse([]))
      .mockResolvedValueOnce(symbolsResponse([]))
      .mockResolvedValueOnce(symbolsResponse([node('MAIN.Clock', {
        rawType: 'TIME', hmiType: null, canBind: false, rejectReason: '暂不支持 TIME',
      })]))
    const props = makeProps({ fetchAdsSymbols, embedded: true, lockedDeviceId: 'ads-plc-1' })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    const empty = draw()
    expect(textOf(empty)).toContain('没有可显示的变量。请检查筛选条件和 PLC 变量是否已发布。')
    expect(textOf(empty)).not.toMatch(/尚未加载|连接帮助/)
    searchInput(empty).onChange?.({ target: { value: 'temp' } })
    buttonByText(draw(), '搜索').onClick?.()
    await settle()
    const search = draw()
    expect(textOf(search)).toContain('没有匹配「temp」')
    expect(textOf(search)).toContain('请更换关键词或清空搜索')
    expect(textOf(search)).not.toContain('连接帮助')
    buttonByText(search, '清空搜索').onClick?.()
    await settle()
    const disabled = draw()
    expect(checkbox(disabled, '选择 MAIN.Clock').disabled).toBe(true)
    expect(buttonByText(disabled, '全选可见变量').disabled).toBe(true)
    expect(textOf(disabled)).toContain('暂不支持 TIME')
    expect(textOf(disabled)).not.toContain('连接帮助')
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(3)
    expect(props.previewAdsImport).not.toHaveBeenCalled()
  })

  it('空搜索结果保留已选变量、分组和一处选择说明，不额外读取或提交', async () => {
    const fetchAdsSymbols = vi.fn<AdsImportPanelProps['fetchAdsSymbols']>()
      .mockResolvedValueOnce(symbolsResponse([
        node('MAIN.Flags', { rawType: 'WORD', hmiType: 'uint16' }),
        node('MAIN.Count', { rawType: 'UINT', hmiType: 'uint16' }),
      ]))
      .mockResolvedValueOnce(symbolsResponse([]))
    const props = makeProps({ fetchAdsSymbols, embedded: true, lockedDeviceId: 'ads-plc-1' })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    buttonByText(draw(), '全选可见变量').onClick?.()
    groupInput(draw()).onChange?.({ target: { value: '试验台' } })
    searchInput(draw()).onChange?.({ target: { value: 'NoResult' } })
    buttonByText(draw(), '搜索').onClick?.()
    await settle()
    const tree = draw()
    const html = textOf(tree)
    const hint = findElement<{ content: string }>(tree, el => el.type === SectionHint)!
    expect(hint.props.content).toContain('勾选分组')
    expect(html.match(/aria-label="PLC 变量说明"/g)).toHaveLength(1)
    expect(html).not.toMatch(/连接帮助|勾选分组/)
    expect(html).toContain('确认选择后，还需保存数据源')
    expect(searchInput(tree).value).toBe('NoResult')
    expect(groupInput(tree).value).toBe('试验台')
    expect(html).toContain('已选 2 个变量')
    expect(html).toContain('uint16 · WORD')
    expect(html).toContain('uint16 · UINT')
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
    for (const action of [props.previewAdsImport, props.validate, props.onApply, props.onCancel]) {
      expect(action).not.toHaveBeenCalled()
    }
  })

  it('selects initialDeviceId, shows a single selector beside the status light and reloads on device switch', async () => {
    const fetchAdsSymbols = vi.fn<(body: AdsSymbolsRequest, signal: AbortSignal) => Promise<AdsSymbolsResponse>>()
      .mockResolvedValueOnce(symbolsResponse([node('MAIN.Temp')], {
        amsNetId: 'local', adsPort: 852, adsState: 'Stop', symbolVersion: 99,
      }))
      .mockResolvedValueOnce(symbolsResponse([node('MAIN.Temp')], { adsState: 'Run', symbolVersion: 100 }))
    const props = makeProps({ initialDeviceId: 'ads-plc-2', fetchAdsSymbols })
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(1)
    const firstBody = fetchAdsSymbols.mock.calls[0][0]
    expect(firstBody).toEqual({
      amsNetId: 'local',
      adsPort: 852,
      excludeSystemVars: false,
      expandArrays: false,
    })
    expect(fetchAdsSymbols.mock.calls[0][1]).toBeInstanceOf(AbortSignal)
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).toContain('local:852')
    expect(markup).not.toContain('只读采集 · 不写入 PLC')
    expect(markup).not.toContain('ADS 状态')
    expect(markup).not.toContain('符号版本')
    expect(markup).toContain('PLC 程序未运行')
    expect(markup.match(/<select/g)).toHaveLength(1)
    expect(markup).toContain('aria-label="从PLC读取变量（ADS）"')
    expect(markup).toContain('>重新读取变量</button>')
    expect(markup).not.toContain('变量树')
    expect(deviceSelect(tree).value).toBe('ads-plc-2')
    expect(checkbox(tree, '隐藏系统变量').checked).toBe(false)

    deviceSelect(tree).onChange?.({ target: { value: 'ads-plc-1' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
    expect(fetchAdsSymbols.mock.calls[1][0]).toEqual({
      amsNetId: '127.0.0.1.1.1',
      adsPort: 851,
      timeoutMs: 2000,
      excludeSystemVars: true,
      expandArrays: false,
    })
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('127.0.0.1.1.1:851')
    expect(markup).not.toContain('符号版本')
    expect(markup).not.toContain('PLC 程序未运行')
    expect(checkbox(tree, '隐藏系统变量').checked).toBe(true)
  })

  it('falls back to the first ADS device when initialDeviceId is not an ADS device', () => {
    const fetchAdsSymbols = vi.fn(async (_body: AdsSymbolsRequest) => symbolsResponse([node('MAIN.A')]))
    const props = makeProps({ initialDeviceId: 'sim-1', fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(1)
    expect(fetchAdsSymbols.mock.calls[0][0]).toMatchObject({
      amsNetId: '127.0.0.1.1.1', adsPort: 851, excludeSystemVars: true, expandArrays: false,
    })
  })

  it.each([
    ['0.0.0.0.0.0', '空 NetID'],
    ['255.255.255.255.255.255', '广播 NetID'],
  ])('blocks ADS symbol requests when the stored AMS NetID is %s', async (netId, messageFragment) => {
    const base = adsCatalog()
    const invalidCatalog: TagsJson = {
      ...base,
      devices: base.devices.map((item) =>
        item.protocol === 'beckhoff-ads' && item.id === 'ads-plc-1'
          ? { ...item, ads: { ...item.ads, amsNetId: netId } }
          : item),
    }
    const fetchAdsSymbols = vi.fn(async () => symbolsResponse([node('MAIN.Temp')]))
    const props = makeProps({ catalog: invalidCatalog, fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(fetchAdsSymbols).not.toHaveBeenCalled()
    expect(markup).toContain(netId)
    expect(markup).toContain(messageFragment)
    expect(markup).toContain('数据源「ads-plc-1」的 ADS 目标无效')
    expect(markup).not.toContain('正在从PLC读取变量')
  })

  it('blocks preview generation when the stored AMS NetID becomes invalid after rows loaded', async () => {
    const validCatalog = adsCatalog()
    const fetchAdsSymbols = vi.fn(async () => symbolsResponse([node('MAIN.Temp')]))
    const previewAdsImport = vi.fn(async (): Promise<AdsPreviewResponse> => ({
      deviceId: 'ads-plc-1',
      summary: { total: 0, createCount: 0, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
      items: [],
      candidateTags: [],
    }))
    const props = makeProps({ catalog: validCatalog, fetchAdsSymbols, previewAdsImport })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    props.catalog = {
      ...validCatalog,
      devices: validCatalog.devices.map((item) =>
        item.protocol === 'beckhoff-ads' && item.id === 'ads-plc-1'
          ? { ...item, ads: { ...item.ads, amsNetId: '255.255.255.255.255.255' } }
          : item),
    }
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '生成导入预览').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(previewAdsImport).not.toHaveBeenCalled()
    expect(markup).toContain('255.255.255.255.255.255')
    expect(markup).toContain('广播 NetID')
    expect(markup).toContain('数据源「ads-plc-1」的 ADS 目标无效')
    expect(markup).not.toContain('已应用到草稿')
  })
})

describe('AdsImportPanel virtualized tree and lazy queries', () => {
  it('renders only about 20–28 rows of a 5,000-node tree and updates the slice on scroll', async () => {
    const nodes = Array.from({ length: 5000 }, (_, index) => node(`MAIN.Sig_${index}`))
    const fetchAdsSymbols = vi.fn(async () => symbolsResponse(nodes, {
      totalCount: 5000, visibleCount: 5000, bindableCount: 5000, symbolVersion: 7,
    }))
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).not.toContain('总计')
    expect(markup).toContain('height:160000px')
    expect(rowCount(markup)).toBe(20)
    expect(markup).toContain('MAIN.Sig_0')
    expect(markup).toContain('MAIN.Sig_19')
    expect(markup).not.toContain('MAIN.Sig_20')

    scrollContainer(tree).onScroll?.({ currentTarget: { scrollTop: 8000 } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(rowCount(markup)).toBe(28)
    expect(markup).toContain('MAIN.Sig_242')
    expect(markup).toContain('MAIN.Sig_269')
    expect(markup).not.toContain('MAIN.Sig_241')
    expect(markup).not.toContain('MAIN.Sig_270')

    scrollContainer(tree).onScroll?.({ currentTarget: { scrollTop: 160000 - 360 } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(rowCount(markup)).toBe(20)
    expect(markup).toContain('MAIN.Sig_4980')
    expect(markup).toContain('MAIN.Sig_4999')
    expect(markup).toContain('height:160000px')
    expect(rowCount(markup)).toBeLessThan(40)
  })

  it('resets both the virtual state and DOM scroll container on search and device switch', async () => {
    const nodes = Array.from({ length: 5000 }, (_, index) => node(`MAIN.Sig_${index}`))
    const fetchAdsSymbols = vi.fn(async (_body: AdsSymbolsRequest) => symbolsResponse(nodes))
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const ref = (scrollContainerElement(tree) as unknown as {
      ref?: { current: HTMLDivElement | null }
    }).ref
    if (!ref) throw new Error('tree scroll ref missing')
    const dom = { scrollTop: 8000 } as HTMLDivElement
    ref.current = dom
    scrollContainer(tree).onScroll?.({ currentTarget: { scrollTop: 8000 } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).toContain('MAIN.Sig_242')

    searchInput(tree).onChange?.({ target: { value: 'Sig' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    searchInput(tree).onKeyDown?.({ key: 'Enter', preventDefault: vi.fn() })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(dom.scrollTop).toBe(0)
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).toContain('MAIN.Sig_0')
    expect(markup).toContain('MAIN.Sig_19')
    expect(markup).not.toContain('MAIN.Sig_20')
    expect(fetchAdsSymbols.mock.calls.at(-1)![0]).toMatchObject({ search: 'Sig' })

    dom.scrollTop = 8000
    scrollContainer(tree).onScroll?.({ currentTarget: { scrollTop: 8000 } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).toContain('MAIN.Sig_242')
    deviceSelect(tree).onChange?.({ target: { value: 'ads-plc-2' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(dom.scrollTop).toBe(0)
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('MAIN.Sig_0')
    expect(markup).toContain('MAIN.Sig_19')
    expect(fetchAdsSymbols.mock.calls.at(-1)![0]).toMatchObject({ amsNetId: 'local', adsPort: 852 })
  })

  it('never duplicates search rows or keys when the server returns a parent container and matched descendant', async () => {
    const parent = node('MAIN.PoseObserver_1', {
      rawType: 'STRUCT', hmiType: null, canBind: false, rejectReason: '未展开结构体', hasChildren: true,
    })
    const child = node('MAIN.PoseObserver_1.Stage1')
    const fetchAdsSymbols = vi.fn(async (body: AdsSymbolsRequest) => {
      if (body.search) return symbolsResponse([parent, child])
      if (body.parentPath === 'MAIN.PoseObserver_1') {
        return symbolsResponse([child], { parentPath: body.parentPath })
      }
      return symbolsResponse([parent])
    })
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    searchInput(tree).onChange?.({ target: { value: 'Stage1' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    searchInput(tree).onKeyDown?.({ key: 'Enter', preventDefault: vi.fn() })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(rowCount(markup)).toBe(2)
    expect((markup.match(/data-symbol-path="MAIN\.PoseObserver_1\.Stage1"/g) ?? []).length).toBe(1)
    expect(markup).not.toContain('data-depth="1"')

    const toggle = buttonByAria(tree, '展开 MAIN.PoseObserver_1')
    expect(toggle.disabled).toBe(true)
    toggle.onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(fetchAdsSymbols.mock.calls.some(([body]) => body.parentPath === 'MAIN.PoseObserver_1')).toBe(false)
    markup = textOf(tree)
    expect(rowCount(markup)).toBe(2)
    expect((markup.match(/data-symbol-path="MAIN\.PoseObserver_1\.Stage1"/g) ?? []).length).toBe(1)

    const viewport = findElement<{ children?: ReactNode }>(
      tree,
      (element) => element.props.className === 'hmi-ads-import__tree-viewport',
    )!
    const renderedRows = (Array.isArray(viewport.props.children)
      ? viewport.props.children
      : [viewport.props.children]) as ReactElement[]
    const keys = renderedRows.map((row) => row.key)
    expect(keys).toEqual(['main.poseobserver_1', 'main.poseobserver_1.stage1'])
    expect(new Set(keys).size).toBe(keys.length)
    expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/same key|duplicate key/i)
  })

  it('lazy loads children by parentPath, caches expansion and retries failed child requests', async () => {
    const root = [
      node('MAIN.PlcStruct', {
        rawType: 'STRUCT', hmiType: null, canBind: false,
        rejectReason: '不支持未展开的结构体或功能块类型「STRUCT」，请展开至标量叶子成员后再绑定。',
        hasChildren: true,
      }),
      node('MAIN.Temp', { comment: '主变油温', arrayBounds: '[1..3, 1..6]' }),
      node('MAIN.BadStruct', {
        rawType: 'STRUCT', hmiType: null, canBind: false,
        rejectReason: '未展开结构体', hasChildren: true,
      }),
    ]
    const fetchAdsSymbols = vi.fn(async (body: AdsSymbolsRequest) => {
      if (body.parentPath === 'MAIN.PlcStruct') {
        return symbolsResponse([node('MAIN.PlcStruct.Val', { rawType: 'REAL', hmiType: 'float32' })],
          { parentPath: body.parentPath })
      }
      if (body.parentPath === 'MAIN.BadStruct') {
        return symbolsResponse([node('MAIN.BadStruct.Val', { rawType: 'WORD', hmiType: 'uint16' })],
          { parentPath: body.parentPath })
      }
      return symbolsResponse(root)
    })
    const existingTag: TagDefinition = {
      id: 'T.Temp', name: '主变油温', dataType: 'float64', access: 'ro', deviceId: 'ads-plc-1',
      address: { ads: { symbolPath: 'main.temp', rawType: 'LREAL' } },
    }
    const props = makeProps({ catalog: adsCatalog([existingTag]), fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).toContain('double · LREAL')
    expect(markup).toContain('主变油温')
    expect(markup).toContain('[1..3, 1..6]')
    expect(markup).toContain('已绑')
    expect(markup).not.toContain('不可直绑')
    expect(checkbox(tree, '选择 MAIN.PlcStruct').disabled).toBe(false)

    // 点击展开嵌套结构体：按 parentPath 懒加载，不携带 search。
    buttonByAria(tree, '展开 MAIN.PlcStruct').onClick?.()
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
    const childBody = fetchAdsSymbols.mock.calls[1][0]
    expect(childBody).toMatchObject({
      amsNetId: '127.0.0.1.1.1',
      adsPort: 851,
      timeoutMs: 2000,
      parentPath: 'MAIN.PlcStruct',
      excludeSystemVars: true,
      expandArrays: false,
    })
    expect(childBody).not.toHaveProperty('search')
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('MAIN.PlcStruct.Val')
    expect(markup).toContain('float · REAL')
    expect(markup).toContain('data-depth="1"')
    expect(markup).toContain('padding-left:24px')
    expect(buttonByAria(tree, '收起 MAIN.PlcStruct')['aria-expanded']).toBe(true)

    // 收起后再次展开命中缓存，不重复请求。
    buttonByAria(tree, '收起 MAIN.PlcStruct').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).not.toContain('MAIN.PlcStruct.Val')
    buttonByAria(tree, '展开 MAIN.PlcStruct').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
    expect(textOf(tree)).toContain('MAIN.PlcStruct.Val')

    // 子节点加载失败：行内展示错误与重试按钮，点击重试成功后显示子节点。
    const failOnce = fetchAdsSymbols.mock.calls.length
    fetchAdsSymbols.mockImplementationOnce(async () => { throw new Error('ADS 请求超时') })
    const currentTree = tree
    buttonByAria(currentTree, '展开 MAIN.BadStruct').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(failOnce + 1)
    expect(markup).toContain('读取失败，请检查连接后重试')
    expect(markup).toContain('重试')
    const retry = buttonByText(tree, '重试')
    retry.onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(failOnce + 2)
    expect(markup).toContain('MAIN.BadStruct.Val')
    expect(markup).not.toContain('读取失败，请检查连接后重试')
  })

  it('keeps row error text titled with a clickable retry and hides rejectReason/comment while erroring', async () => {
    const rejected = node('MAIN.Rejected', {
      rawType: 'LINT', hmiType: null, canBind: false, rejectReason: '不支持类型 X', comment: '说明文字',
    })
    const container = node('MAIN.Container', {
      rawType: 'STRUCT', hmiType: null, canBind: false, rejectReason: '未展开结构体',
      comment: '容器注释', hasChildren: true,
    })
    let fail = true
    const fetchAdsSymbols = vi.fn(async (body: AdsSymbolsRequest) => {
      if (body.parentPath === 'MAIN.Container') {
        if (fail) {
          fail = false
          throw new Error('ADS 请求超时')
        }
        return symbolsResponse([node('MAIN.Container.Child')], { parentPath: body.parentPath })
      }
      return symbolsResponse([rejected, container])
    })
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).toContain('title="不支持类型 X"')
    expect(markup).toContain('说明文字')
    expect(markup).not.toContain('未展开结构体')

    buttonByAria(tree, '展开 MAIN.Container').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('hmi-ads-import__row-error-text')
    expect(markup).toContain('读取失败，请检查连接后重试')
    expect(markup).not.toContain('未展开结构体')
    expect(markup).not.toContain('容器注释')
    expect(markup).toContain('说明文字')

    const retry = buttonByText(tree, '重试')
    expect(retry.disabled).toBe(false)
    retry.onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('MAIN.Container.Child')
    expect(markup).not.toContain('读取失败，请检查连接后重试')
    expect(markup).not.toContain('未展开结构体')
    expect(markup).toContain('容器注释')
  })

  it('passes excludeSystemVars, search and expandArrays to fetchAdsSymbols', async () => {
    const fetchAdsSymbols = vi.fn(async (_body: AdsSymbolsRequest) => symbolsResponse([node('MAIN.Temp')]))
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    checkbox(tree, '隐藏系统变量').onChange?.({ target: { checked: false } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(fetchAdsSymbols.mock.calls.at(-1)![0]).toMatchObject({ excludeSystemVars: false, expandArrays: false })
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    searchInput(tree).onChange?.({ target: { value: 'Temp' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const preventDefault = vi.fn()
    searchInput(tree).onKeyDown?.({ key: 'Enter', preventDefault })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(fetchAdsSymbols.mock.calls.at(-1)![0]).toMatchObject({
      excludeSystemVars: false, expandArrays: false, search: 'Temp',
    })
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    expect(textOf(tree)).not.toContain('切换会清空已选')
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props))
    expect(textOf(tree)).toContain('切换会清空已选')
    checkbox(tree, '展开数组元素').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).toContain('已选 0 个变量')
    expect(fetchAdsSymbols.mock.calls.at(-1)![0]).toMatchObject({
      excludeSystemVars: false, expandArrays: true, search: 'Temp',
    })
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    buttonByText(tree, '清空搜索').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(searchInput(tree).value).toBe('')
    const clearedBody = fetchAdsSymbols.mock.calls.at(-1)![0]
    expect(clearedBody).not.toHaveProperty('search')
    expect(clearedBody.expandArrays).toBe(true)
    expect(clearedBody.excludeSystemVars).toBe(false)

    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '重新读取变量').onClick?.()
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(6)
  })

  it('disables non-bindable LINT/ULINT/LWORD/WSTRING/TIME rows with reject reasons and selects only bindable rows', async () => {
    const nodes = [
      node('MAIN.Lint', { rawType: 'LINT', hmiType: null, canBind: false, rejectReason: '不支持 64 位整数类型 LINT。' }),
      node('MAIN.Ulint', { rawType: 'ULINT', hmiType: null, canBind: false, rejectReason: '不支持 64 位整数类型 ULINT。' }),
      node('MAIN.Lword', { rawType: 'LWORD', hmiType: null, canBind: false, rejectReason: '不支持 64 位位串类型 LWORD。' }),
      node('MAIN.Wstr', { rawType: 'WSTRING(16)', hmiType: null, canBind: false, rejectReason: '暂不支持宽字符串类型 WSTRING(16)。' }),
      node('MAIN.Delay', { rawType: 'TIME', hmiType: null, canBind: false, rejectReason: '不支持 TIME 类型。' }),
      node('MAIN.Real', { rawType: 'LREAL', hmiType: 'float64', canBind: true }),
      node('MAIN.Word', { rawType: 'WORD', hmiType: 'uint16', canBind: true }),
    ]
    const fetchAdsSymbols = vi.fn(async () => symbolsResponse(nodes))
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    for (const type of ['LINT', 'ULINT', 'LWORD', 'WSTRING(16)', 'TIME']) {
      expect(markup).toContain(type)
    }
    expect(markup).toContain('不可直绑')
    for (const path of ['MAIN.Lint', 'MAIN.Ulint', 'MAIN.Lword', 'MAIN.Wstr', 'MAIN.Delay']) {
      expect(checkbox(tree, `选择 ${path}`).disabled).toBe(true)
    }
    expect(checkbox(tree, '选择 MAIN.Real').disabled).toBe(false)
    expect(checkbox(tree, '选择 MAIN.Word').disabled).toBe(false)
    expect(markup).toContain('double · LREAL')
    expect(markup).toContain('uint16 · WORD')

    buttonByText(tree, '全选可见变量').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(markup).toContain('已选 2 个变量')
    expect(markup).toContain('MAIN.Real')
    expect(markup).toContain('MAIN.Word')
    expect(checkbox(tree, '选择 MAIN.Lint').checked).toBe(false)

    buttonByText(tree, '清空已选').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).toContain('已选 0 个变量')
  })

  it('全选搜索结果只添加已返回的可读变量，保留之前的选择并提示结果不完整', async () => {
    const fetchAdsSymbols = vi.fn(async (query: AdsSymbolsRequest) => query.search
      ? symbolsResponse([
          node('MAIN.Temp'), node('MAIN.TempSystem', { isSystem: true }),
          node('MAIN.TempGroup', { hasChildren: true, canBind: false }),
          node('MAIN.TempUnsupported', { canBind: false, hmiType: null, rawType: 'LINT' }),
        ], { truncated: true })
      : symbolsResponse([node('MAIN.Run'), node('MAIN.Speed')]))
    const props = makeProps({ fetchAdsSymbols })
    const draw = () => renderer.render(() => AdsImportPanel(props) as ReactElement)
    draw()
    await settle()
    checkbox(draw(), '选择 MAIN.Run').onChange!({ target: { checked: true } })
    searchInput(draw()).onChange!({ target: { value: 'Temp' } })
    buttonByText(draw(), '搜索').onClick!()
    await settle()
    buttonByText(draw(), '全选搜索结果').onClick!()
    const tree = draw()
    const markup = textOf(tree)
    expect(markup).toContain('仅读取了部分变量')
    expect(markup).toContain('已选 2 个变量')
    expect(markup).toContain('MAIN.Run')
    expect(markup).not.toContain('MAIN.TempSystem')
    expect(checkbox(tree, '选择 MAIN.Temp').checked).toBe(true)
    expect(checkbox(tree, '选择 MAIN.TempUnsupported').checked).toBe(false)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
  })

  it('搜索只匹配分组类型时，手动整组选取后清空，全选搜索结果不会重新选入组内变量', async () => {
    const bay = node('MAIN.Bay', { rawType: 'ST_Bay', hasChildren: true, canBind: false, hmiType: null })
    const fetchAdsSymbols = vi.fn(async (query: AdsSymbolsRequest) => {
      if (query.search === 'ST_Bay') return symbolsResponse([bay])
      if (query.parentPath === bay.symbolPath) return symbolsResponse([node('MAIN.Bay.Temp')])
      return symbolsResponse([])
    })
    const props = makeProps({ fetchAdsSymbols })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    searchInput(draw()).onChange!({ target: { value: 'ST_Bay' } })
    buttonByText(draw(), '搜索').onClick!()
    await settle()
    const results = draw()
    checkbox(results, '选择 MAIN.Bay').onChange!({ target: { checked: true } })
    await settle()
    const picked = draw()
    expect(checkbox(picked, '选择 MAIN.Bay').checked).toBe(true)
    expect(buttonByAria(picked, '移除 MAIN.Bay.Temp').disabled).toBe(false)

    buttonByText(picked, '清空已选').onClick!()
    const selectAll = buttonByText(draw(), '全选搜索结果')
    // 直接调用处理函数，确保即使绕过按钮禁用状态也不会误选。
    selectAll.onClick!()
    expect(buttonByText(draw(), '生成导入预览').disabled).toBe(true)
    expect(textOf(draw())).toContain('已选 0 个变量')
    expect(selectAll.disabled).toBe(true)
    expect(textOf(results)).toContain('包括未匹配的变量')
    expect(rowCount(textOf(picked))).toBe(1)
    expect(textOf(picked)).not.toContain('data-symbol-path="MAIN.Bay.Temp"')
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(3)
  })

  it('搜索同时匹配分组和不同组的同名变量时，全选保留手动选择，但不补回移除的未匹配项', async () => {
    const bay = node('MAIN.Bay', { rawType: 'ST_Temp', hasChildren: true, canBind: false, hmiType: null })
    const temp = node('MAIN.Bay.Temp')
    const fetchAdsSymbols = vi.fn(async (query: AdsSymbolsRequest) => {
      if (query.search === 'Temp') return symbolsResponse([bay, temp, node('AUX.Bay.Temp')], { truncated: true })
      if (query.parentPath === bay.symbolPath) return symbolsResponse([temp, node('MAIN.Bay.Speed')])
      return symbolsResponse([])
    })
    const props = makeProps({ fetchAdsSymbols })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    searchInput(draw()).onChange!({ target: { value: 'Temp' } })
    buttonByText(draw(), '搜索').onClick!()
    await settle()
    checkbox(draw(), '选择 MAIN.Bay').onChange!({ target: { checked: true } })
    await settle()
    buttonByText(draw(), '全选搜索结果').onClick!()
    const picked = draw()
    expect(textOf(picked)).toContain('已选 3 个变量')
    buttonByAria(picked, '移除 MAIN.Bay.Speed').onClick!()
    buttonByText(draw(), '全选搜索结果').onClick!()
    const tree = draw()
    buttonByText(tree, '生成导入预览').onClick!()
    await settle()
    expect(vi.mocked(props.previewAdsImport).mock.calls[0][0].selectedSymbols.map(item => item.symbolPath))
      .toEqual(['MAIN.Bay.Temp', 'AUX.Bay.Temp'])
    expect(rowCount(textOf(tree))).toBe(3)
    expect(textOf(tree)).not.toContain('data-depth="1"')
    expect(textOf(tree)).toContain('仅读取了部分变量')
    expect(checkbox(tree, '选择 MAIN.Bay')).toMatchObject({ 'aria-checked': 'mixed' })
    checkbox(tree, '选择 MAIN.Bay').onChange!({ target: { checked: true } })
    expect(checkbox(draw(), '选择 MAIN.Bay.Temp').checked).toBe(false)
    expect(checkbox(draw(), '选择 AUX.Bay.Temp').checked).toBe(true)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(3)
  })

  it('warns when the symbol tree is truncated and when PLC ADS state is not Run', async () => {
    const fetchAdsSymbols = vi.fn(async () => symbolsResponse([node('MAIN.Temp')], {
      truncated: true, adsState: 'Config', symbolVersion: 12,
    }))
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    const tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(markup).toContain('仅读取了部分变量')
    expect(markup).toContain('PLC 程序未运行')
    expect(markup).not.toContain('ADS 状态')
  })
})

describe('AdsImportPanel non-destructive preview, validation and apply', () => {
  const existingTag: TagDefinition = {
    id: 'PLC.Temp',
    name: '上层油温',
    group: 'HV/T02',
    dataType: 'float64',
    access: 'ro',
    deviceId: 'ads-plc-1',
    unit: '℃',
    format: '0.0',
    initialValue: 62.4,
    alarm: { enabled: true, h: 85, l: 5, priority: 'medium' },
    history: { enabled: true, mode: 'cov', deadband: 0.5, retentionDays: 180 },
    address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'LREAL' } },
  }
  const newTag: TagDefinition = {
    id: 'PLC.NewTemp',
    name: '新绕组温度',
    dataType: 'float32',
    access: 'ro',
    deviceId: 'ads-plc-1',
    group: 'HV',
    address: { ads: { symbolPath: 'MAIN.NewTemp', rawType: 'REAL' } },
  }
  const updatedExisting: TagDefinition = {
    ...existingTag,
    address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 1, sourceIndexOffset: 8 } },
  }
  const rootNodes = [
    node('MAIN.Temp', { name: '主变油温', rawType: 'LREAL', hmiType: 'float64' }),
    node('MAIN.NewTemp', { name: '新绕组温度', rawType: 'REAL', hmiType: 'float32', comment: '新温度' }),
    node('MAIN.OldType', { name: '老测点', rawType: 'REAL', hmiType: 'float32' }),
  ]
  const previewResponse: AdsPreviewResponse = {
    deviceId: 'ads-plc-1',
    summary: { total: 4, createCount: 1, preservedCount: 1, conflictCount: 1, unsupportedCount: 1 },
    items: [
      {
        symbolPath: 'MAIN.Temp', rawType: 'LREAL', status: 'existing_preserved', hmiType: 'float64',
        tagId: 'PLC.Temp', tag: updatedExisting,
        preservedFields: ['id', 'name', 'group', 'access', 'unit', 'format', 'initialValue', 'initialQuality', 'alarm', 'history'],
        screenRefsCount: 2,
      },
      {
        symbolPath: 'MAIN.NewTemp', rawType: 'REAL', status: 'create', hmiType: 'float32',
        tagId: 'PLC.NewTemp', tag: newTag, preservedFields: [], screenRefsCount: 0,
      },
      {
        symbolPath: 'MAIN.OldType', rawType: 'REAL', status: 'type_conflict', hmiType: 'float32',
        reason: '已有测点「PLC.OldType」类型为 int16，与 ADS 原始类型「REAL」映射的 float32 不一致；已保留原测点且不会静默强转。',
        existingDataType: 'int16', incomingHmiType: 'float32', tagId: 'PLC.OldType',
        preservedFields: [], screenRefsCount: 0,
      },
      {
        symbolPath: 'MAIN.BigLint', rawType: 'LINT', status: 'unsupported',
        reason: '不支持 64 位整数类型 LINT。', preservedFields: [], screenRefsCount: 0,
      },
    ],
    candidateTags: [updatedExisting, newTag],
  }

  function setupPreview() {
    const fetchAdsSymbols = vi.fn(async (_body: AdsSymbolsRequest) => symbolsResponse(rootNodes))
    const previewAdsImport = vi.fn<(body: AdsPreviewRequest, signal: AbortSignal) => Promise<AdsPreviewResponse>>(
      async () => previewResponse,
    )
    const validate = vi.fn(async (_catalog: TagsJson, _signal: AbortSignal) => validReport)
    const onApply = vi.fn()
    const props = makeProps({
      catalog: adsCatalog([existingTag]),
      fetchAdsSymbols,
      previewAdsImport,
      validate,
      onApply,
    })
    return { props, fetchAdsSymbols, previewAdsImport, validate, onApply }
  }

  it('selects symbols, projects exactly 7 fields, renders non-destructive preview and applies after validation', async () => {
    const { props, previewAdsImport, validate, onApply } = setupPreview()
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.NewTemp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    groupInput(tree).onChange?.({ target: { value: 'HV' } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markupBefore = textOf(tree)
    expect(markupBefore).toContain('已选 2 个变量')
    expect(markupBefore).toContain('移除 MAIN.Temp')
    expect(markupBefore).toContain('class="hmi-ads-import__selected-type">double · LREAL')
    expect(markupBefore).toContain('class="hmi-ads-import__selected-type">float · REAL')

    buttonByText(tree, '生成导入预览').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(previewAdsImport).toHaveBeenCalledTimes(1)
    const body = previewAdsImport.mock.calls[0][0]
    expect(body.deviceId).toBe('ads-plc-1')
    expect(body.defaultGroup).toBe('HV')
    expect(body.catalog).toBe(props.catalog)
    expect(body.selectedSymbols).toHaveLength(2)
    const [first, second] = body.selectedSymbols
    expect(first).toEqual({
      symbolPath: 'MAIN.Temp', rawType: 'LREAL', name: '主变油温',
    })
    expect(Object.keys(first).sort()).toEqual(['name', 'rawType', 'symbolPath'])
    expect(Object.keys(second).sort()).toEqual(['comment', 'name', 'rawType', 'symbolPath'])
    expect(second).toEqual({
      symbolPath: 'MAIN.NewTemp', rawType: 'REAL', name: '新绕组温度', comment: '新温度',
    })
    for (const forbidden of ['hmiType', 'canBind', 'hasChildren', 'arrayBounds', 'isSystem', 'rejectReason']) {
      expect(first).not.toHaveProperty(forbidden)
      expect(second).not.toHaveProperty(forbidden)
    }
    expect(previewAdsImport.mock.calls[0][1]).toBeInstanceOf(AbortSignal)
    expect(validate).not.toHaveBeenCalled()
    expect(onApply).not.toHaveBeenCalled()

    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(markup).toContain('新增')
    expect(markup).toContain('保留属性更新')
    expect(markup).toContain('变量编号')
    expect(markup).toContain('变量 PLC.Temp')
    expect(markup).toContain('该变量仍被 2 处画面引用')
    expect(markup).toContain('类型冲突（已阻断）')
    expect(markup).toContain('不支持')
    expect(markup).toContain('中文名称')
    expect(markup).toContain('单位')
    expect(markup).toContain('报警配置')
    expect(markup).toContain('历史记录')
    expect(markup).toContain('2 处画面引用')
    expect(markup).toContain('已有类型 int16 与候选类型 float 不一致。已保留原变量，不会自动转换。')
    expect(markup).toContain(`<details><summary>技术详情</summary>${previewResponse.items[2].reason}</details>`)
    expect(markup).toContain('不支持 64 位整数类型 LINT')
    expect(markup).toContain('data-status="existing_preserved"')
    expect(markup).toContain('data-status="type_conflict"')
    expect(markup).toContain('data-status="unsupported"')
    const previewItems = textOf(findElement(tree, element => element.props.className === 'hmi-ads-import__preview-items'))
    expect(previewItems).toContain('double · LREAL')
    expect(previewItems).toContain('float · REAL')
    expect(previewItems.replace(/<details>.*?<\/details>/g, '')).not.toMatch(/float32|float64/)
    expect(markup).toContain('点击底部的保存按钮后，草稿才会写入工程')

    buttonByText(tree, '校验并应用到草稿').onClick?.()
    expect(validate).toHaveBeenCalledTimes(1)
    const [candidate, signal] = validate.mock.calls[0]
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(candidate).not.toBe(props.catalog)
    expect(candidate.tags.map((tag) => tag.id)).toEqual(['PLC.Temp', 'PLC.NewTemp'])
    expect(candidate.tags[0]).toMatchObject({
      id: 'PLC.Temp',
      dataType: 'float64',
      name: '上层油温',
      group: 'HV/T02',
      access: 'ro',
      unit: '℃',
      format: '0.0',
      initialValue: 62.4,
      alarm: existingTag.alarm,
      history: existingTag.history,
    })
    expect(candidate.tags[0].address?.ads).toEqual({
      symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 1, sourceIndexOffset: 8,
    })
    expect(candidate.tags[1]).toEqual(newTag)
    expect(props.catalog.tags).toEqual([existingTag])
    expect(onApply).not.toHaveBeenCalled()

    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(onApply).toHaveBeenCalledTimes(1)
    expect(onApply.mock.calls[0][0]).toBe(candidate)
    expect(onApply.mock.calls[0][1]).toEqual(previewResponse.summary)
    const appliedMarkup = textOf(tree)
    expect(appliedMarkup).toContain('完整校验：0 个错误 · 0 个警告 · 通过')
    expect(appliedMarkup).toContain('已应用到草稿，尚未保存')
    expect(appliedMarkup).toContain('点击底部的保存按钮后，草稿才会写入工程')
  })

  const inapplicablePreviews: Array<[string, AdsPreviewResponse]> = [
    ['type_conflict', {
      deviceId: 'ads-plc-1',
      summary: { total: 1, createCount: 0, preservedCount: 0, conflictCount: 1, unsupportedCount: 0 },
      items: [{
        symbolPath: 'MAIN.Temp', rawType: 'LREAL', status: 'type_conflict', hmiType: 'float64',
        reason: '已有测点「PLC.float32.Temp」类型为 float32，与 ADS 原始类型「LREAL」映射的 float64 不一致；已保留原测点且不会静默强转。',
        existingDataType: 'float32', incomingHmiType: 'float64', tagId: 'PLC.float32.Temp',
        preservedFields: [], screenRefsCount: 0,
      }],
      candidateTags: [],
    }],
    ['unsupported', {
      deviceId: 'ads-plc-1',
      summary: { total: 1, createCount: 0, preservedCount: 0, conflictCount: 0, unsupportedCount: 1 },
      items: [{
        symbolPath: 'MAIN.Temp', rawType: 'LINT', status: 'unsupported',
        reason: '不支持 64 位整数类型 LINT。', preservedFields: [], screenRefsCount: 0,
      }],
      candidateTags: [],
    }],
  ]

  it.each(inapplicablePreviews)(
    'blocks applying a preview with only %s outcomes without calling validate or onApply',
    async (_status, response) => {
      const fetchAdsSymbols = vi.fn(async (_body: AdsSymbolsRequest) => symbolsResponse(rootNodes))
      const previewAdsImport = vi.fn(async (): Promise<AdsPreviewResponse> => response)
      const validate = vi.fn(async (_catalog: TagsJson, _signal: AbortSignal) => validReport)
      const onApply = vi.fn()
      const props = makeProps({
        catalog: adsCatalog([existingTag]), fetchAdsSymbols, previewAdsImport, validate, onApply,
      })
      renderer.render(() => AdsImportPanel(props) as ReactElement)
      await settle()
      let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
      checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
      tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
      buttonByText(tree, '生成导入预览').onClick?.()
      await settle()
      tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
      let markup = textOf(tree)
      const applyButton = buttonByText(tree, '校验并应用到草稿')
      expect(applyButton.disabled).toBe(true)
      const hint = '所选变量的类型有冲突或不受支持。请重新选择。'
      expect(markup).toContain(hint)
      expect(markup).not.toContain('已应用到草稿')
      if (_status === 'type_conflict') {
        expect(markup).toContain('变量 PLC.float32.Temp')
        expect(markup).toContain('已有类型 float 与候选类型 double 不一致')
        expect(markup).toContain(`<details><summary>技术详情</summary>${response.items[0].reason}</details>`)
      }

      applyButton.onClick?.()
      tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
      markup = textOf(tree)
      expect(validate).not.toHaveBeenCalled()
      expect(onApply).not.toHaveBeenCalled()
      expect(props.onCancel).not.toHaveBeenCalled()
      expect(markup).toContain(hint)
      expect(markup).not.toContain('已应用到草稿')
    },
  )

  it('blocks apply and shows diagnostics when server validation fails', async () => {
    const { props, validate, onApply } = setupPreview()
    const failed: DiagnosticsReport = {
      valid: false,
      errorCount: 1,
      warningCount: 0,
      diagnostics: [{
        code: 'TAG_ADS_DUPLICATE', severity: 'error', file: 'tags.json', path: 'tags[0]',
        message: '同一数据源下存在重复的 ADS 符号路径 MAIN.Temp。',
      }],
    }
    validate.mockResolvedValueOnce(failed)
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '生成导入预览').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '校验并应用到草稿').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    const markup = textOf(tree)
    expect(onApply).not.toHaveBeenCalled()
    expect(markup).toContain('未通过，已阻止应用')
    expect(markup).toContain('同一数据源下存在重复的 ADS 符号路径 MAIN.Temp')
    expect(markup).toContain('未应用到草稿')
    expect(markup).not.toContain('已应用到草稿')
  })

  it('refuses to overwrite when the draft catalog changes while validation is in flight', async () => {
    const { props, validate, onApply } = setupPreview()
    let finish!: (report: DiagnosticsReport) => void
    validate.mockImplementationOnce(() => new Promise<DiagnosticsReport>((resolve) => { finish = resolve }))
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '生成导入预览').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '校验并应用到草稿').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(textOf(tree)).toContain('正在校验…')

    // 校验返回前草稿被其他编辑更新。
    props.catalog = adsCatalog([
      existingTag,
      {
        id: 'PLC.Manual', name: '手工新增', dataType: 'bool', access: 'ro', deviceId: 'ads-plc-1',
      },
    ])
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    finish(validReport)
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(onApply).not.toHaveBeenCalled()
    expect(textOf(tree)).toContain('点表草稿在校验期间已更新，请重新生成预览后再应用')
  })

  it('rejects applying a preview generated against an older catalog reference', async () => {
    const { props, validate, onApply } = setupPreview()
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    buttonByText(tree, '生成导入预览').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode

    props.catalog = adsCatalog([existingTag, {
      id: 'PLC.Other', name: '其他编辑', dataType: 'bool', access: 'ro', deviceId: 'ads-plc-1',
    }])
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    // 点表变化后预览已不再对应当前草稿。
    buttonByText(tree, '校验并应用到草稿').onClick?.()
    tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    expect(validate).not.toHaveBeenCalled()
    expect(onApply).not.toHaveBeenCalled()
    expect(textOf(tree)).toContain('点表草稿在生成预览后已变化，请重新生成导入预览后再应用')
  })

  it('shows a 403 ADS_TARGET_NOT_ALLOWED inline with HMI_ADS_TARGETS guidance for root and preview', async () => {
    const forbidden = new HmiApiError(403, {
      code: 'ADS_TARGET_NOT_ALLOWED',
      message: '尚未授权任何 ADS 目标（请配置环境变量 HMI_ADS_TARGETS）。',
    })
    const fetchAdsSymbols = vi.fn(async () => { throw forbidden })
    const props = makeProps({ fetchAdsSymbols })
    renderer.render(() => AdsImportPanel(props) as ReactElement)
    await settle()
    let tree = renderer.render(() => AdsImportPanel(props) as ReactElement) as ReactNode
    let markup = textOf(tree)
    expect(markup).toContain('ADS_TARGET_NOT_ALLOWED')
    expect(markup).toContain('HMI_ADS_TARGETS')
    expect(markup).toContain('尚未授权任何 ADS 目标')
    expect(markup).toContain('此连接尚未获准访问，请联系管理员核对 PLC 地址与端口')
    expect(markup).toContain('重试')
    expect(markup).not.toContain('连接帮助')
    expect(markup).not.toContain('尚未加载在线变量')
    expect(props.onCancel).not.toHaveBeenCalled()

    const previewAdsImport = vi.fn(async () => { throw forbidden })
    const second = makeProps({
      fetchAdsSymbols: vi.fn(async () => symbolsResponse([node('MAIN.Temp')])),
      previewAdsImport,
    })
    renderer.unmount()
    renderer = createHookRenderer()
    renderer.render(() => AdsImportPanel(second) as ReactElement)
    await settle()
    tree = renderer.render(() => AdsImportPanel(second) as ReactElement) as ReactNode
    checkbox(tree, '选择 MAIN.Temp').onChange?.({ target: { checked: true } })
    tree = renderer.render(() => AdsImportPanel(second) as ReactElement) as ReactNode
    buttonByText(tree, '生成导入预览').onClick?.()
    await settle()
    tree = renderer.render(() => AdsImportPanel(second) as ReactElement) as ReactNode
    markup = textOf(tree)
    expect(previewAdsImport).toHaveBeenCalledTimes(1)
    expect(markup).toContain('ADS_TARGET_NOT_ALLOWED')
    expect(markup).toContain('HMI_ADS_TARGETS')
  })
})

describe('分组三态与切换隔离', () => {
  const parent = node('HmiTrial', {
    hasChildren: true, canBind: false, rawType: '', hmiType: null, rejectReason: 'ADS 原始类型不能为空。',
  })
  const leaves = Array.from({ length: 9 }, (_, i) => node('HmiTrial.T' + i))
  it('勾选未展开的 HmiTrial 只选择 9 个标量，取消一项变为部分选中，再点击清空该组', async () => {
    const fetchAdsSymbols = vi.fn(async (body: AdsSymbolsRequest) => symbolsResponse(body.parentPath
      ? [...leaves, node('HmiTrial.system', { isSystem: true }), node('HmiTrial.X', { canBind: false })]
      : [parent, node('HmiTrial2.A')]))
    const props = makeProps({ fetchAdsSymbols })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    expect(textOf(draw())).not.toMatch(/不可直绑|ADS 原始类型不能为空/)
    checkbox(draw(), '选择 HmiTrial').onChange!({ target: { checked: true } })
    await settle()
    expect(fetchAdsSymbols.mock.calls[1][0]).toMatchObject({
      parentPath: 'HmiTrial', expandArrays: false, excludeSystemVars: true, timeoutMs: 2000,
    })
    expect(checkbox(draw(), '选择 HmiTrial').checked).toBe(true)
    expect(textOf(draw())).toContain('已选 9 个变量')
    buttonByText(draw(), '生成导入预览').onClick!()
    await settle()
    expect(vi.mocked(props.previewAdsImport).mock.calls[0][0].selectedSymbols.map(item => item.symbolPath))
      .toEqual(leaves.map(item => item.symbolPath))
    checkbox(draw(), '选择 HmiTrial2.A').onChange!({ target: { checked: true } })
    checkbox(draw(), '选择 HmiTrial.T0').onChange!({ target: { checked: false } })
    const group = findElement<{ "aria-checked": string }>(draw(), el => el.props['aria-label'] === '选择 HmiTrial')!
    expect(group.props['aria-checked']).toBe('mixed')
    const input = { indeterminate: false }
    ;(group as unknown as { ref: (el: typeof input) => void }).ref(input)
    expect(input.indeterminate).toBe(true)
    checkbox(draw(), '选择 HmiTrial').onChange!({ target: { checked: true } })
    expect(textOf(draw())).toContain('已选 1 个变量')
    expect(checkbox(draw(), '选择 HmiTrial2.A').checked).toBe(true)
    expect(checkbox(draw(), '选择 HmiTrial').checked).toBe(false)
    expect(fetchAdsSymbols).toHaveBeenCalledTimes(2)
  })

  it('停止整组读取后忽略迟到的成员，重新读取时只全选最新的搜索结果', async () => {
    let finish!: (result: AdsSymbolsResponse) => void
    const fetchAdsSymbols = vi.fn((body: AdsSymbolsRequest, _signal: AbortSignal) => body.parentPath
      ? new Promise<AdsSymbolsResponse>(resolve => { finish = resolve })
      : Promise.resolve(symbolsResponse(body.search ? [parent, leaves[0]] : [parent])))
    const props = makeProps({ fetchAdsSymbols })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    searchInput(draw()).onChange!({ target: { value: 'HmiTrial' } })
    buttonByText(draw(), '搜索').onClick!()
    await settle()
    checkbox(draw(), '选择 HmiTrial').onChange!({ target: { checked: true } })
    expect(buttonByText(draw(), '全选搜索结果').disabled).toBe(true)
    buttonByText(draw(), '停止读取').onClick!()
    expect(fetchAdsSymbols.mock.calls[2][1].aborted).toBe(true)
    finish(symbolsResponse(leaves))
    await settle()
    expect(textOf(draw())).toContain('已选 0 个变量')
    expect(rowCount(textOf(draw()))).toBe(2)

    fetchAdsSymbols.mockResolvedValueOnce(symbolsResponse([leaves[1]]))
    buttonByText(draw(), '重新读取变量').onClick!()
    expect(fetchAdsSymbols.mock.calls[3][0].search).toBe('HmiTrial')
    await settle()
    buttonByText(draw(), '全选搜索结果').onClick!()
    const tree = draw()
    expect(textOf(tree)).toContain('已选 1 个变量')
    expect(checkbox(tree, '选择 HmiTrial.T1').checked).toBe(true)
  })

  it('切换时丢弃迟到的分组、预览响应和旧勾选，同步更换状态灯', async () => {
    let finish!: (result: AdsSymbolsResponse) => void
    const fetchAdsSymbols = vi.fn((body: AdsSymbolsRequest, _signal: AbortSignal) => body.parentPath
      ? new Promise<AdsSymbolsResponse>(resolve => { finish = resolve })
      : Promise.resolve(symbolsResponse(body.adsPort === 851 ? [parent, node('Other.A')] : [node('New.B')])))
    const props = makeProps({ fetchAdsSymbols, readings: [
      { deviceId: 'ads-plc-1', state: 'connected', message: '', issues: [], failureCount: 0 },
      { deviceId: 'ads-plc-2', state: 'stale', message: '', issues: [], failureCount: 0 },
    ] })
    const draw = () => renderer.render(() => AdsImportPanel(props))
    draw()
    await settle()
    expect(textOf(draw())).toContain('data-tone="green"')
    checkbox(draw(), '选择 Other.A').onChange!({ target: { checked: true } })
    buttonByText(draw(), '生成导入预览').onClick!()
    await settle()
    expect(textOf(draw())).toContain('ADS 导入预览结果')
    checkbox(draw(), '选择 HmiTrial').onChange!({ target: { checked: true } })
    deviceSelect(draw()).onChange!({ target: { value: 'ads-plc-2' } })
    expect(fetchAdsSymbols.mock.calls[1][1].aborted).toBe(true)
    draw()
    finish(symbolsResponse(leaves))
    await settle()
    const html = textOf(draw())
    expect(html).toContain('data-tone="orange"')
    expect(html).toContain('New.B')
    expect(html).toContain('已选 0 个变量')
    expect(html).not.toMatch(/Other.A|HmiTrial|ADS 导入预览结果/)
  })
})
