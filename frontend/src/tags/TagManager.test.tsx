import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type {
  AdsPreviewRequest, AdsPreviewResponse, AdsSymbolsRequest, AdsSymbolsResponse, AdsTestRequest, AdsTestResponse,
  DeviceDefinition, ModbusCodegenRequest, ModbusCodegenResponse, ModbusPlanRequest, ModbusPlanResponse,
  TagRefsResponse, TagsJson, TagsVersion,
} from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { Tooltip } from '../components/Tooltip'
import * as selectInteraction from '../components/selectInteraction'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { applyModbusPlanToDraft, TagManager } from './TagManager'
import { TagDeviceView, type TagDeviceViewProps } from './TagDeviceView'
import { TagCreateForm, TagSignalDetail, type TagCreateFormProps, type TagSignalDetailProps } from './TagSignalDetail'
import { TagSignalTable, type TagSignalTableProps } from './TagSignalTable'
import { catalogFromVersion, diffCatalog, toTagsJson } from './tagDraft'
import { EMPTY_TAG_FILTERS } from './tagFilters'
import { managerProps } from './tagFixtures'
import { screenReferencesForTag } from './tagRefs'
import {
  AdsImportPanel, TagImportWizard, type AdsImportPanelProps, type TagImportWizardProps,
} from './import'
import { TwinCatSyncPanel, type TwinCatSyncPanelProps } from './import/TwinCatSyncPanel'
import { ModbusToolkitPanel, type ModbusPlanApplyPayload, type ModbusToolkitPanelProps } from './ModbusToolkitPanel'
import { TagTwinCatExport, type TagTwinCatExportProps } from './TagTwinCatExport'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function managerButton(tree: import('react').ReactElement, name: string) {
  return findElement<{ disabled?: boolean; onClick: () => void }>(tree, el =>
    el.type === 'button' && [el.props.children].flat().some(part => typeof part === 'string' && part.trim() === name),
  )!.props
}

describe('tag manager window', () => {
  it('下拉菜单展开时 Esc 交给浏览器，菜单收起后 Esc 才关闭点表窗口', () => {
    const renderer = createHookRenderer()
    const onClose = vi.fn()
    const open = vi.spyOn(selectInteraction, 'isOpenSelectTarget').mockReturnValueOnce(true).mockReturnValue(false)
    const escape = { key: 'Escape', target: new EventTarget(), preventDefault: vi.fn(), stopPropagation: vi.fn() }
    try {
      const tree = renderer.render(() => TagManager({ ...managerProps(), onClose }))
      const dialog = findElement<{ onKeyDown(event: typeof escape): void }>(tree, el => el.type === 'dialog')!
      dialog.props.onKeyDown(escape)
      expect(open).toHaveBeenCalledWith(escape.target)
      expect(escape.preventDefault).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
      dialog.props.onKeyDown(escape)
      expect(escape.preventDefault).toHaveBeenCalledTimes(1)
      expect(escape.stopPropagation).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      open.mockRestore()
      renderer.unmount()
    }
  })

  it.each([
    ['草稿与已保存画面的引用相同', 2, 2],
    ['草稿新增一处引用', 3, 3],
    ['草稿只保留一处引用', 1, 2],
    ['草稿已移除所有引用', 0, 2],
  ] as const)('%s时，删除提示按使用位置列表计数', async (_, draftCount, expected) => {
    const renderer = createHookRenderer()
    const initial = managerProps()
    const id = 'T02.Temp1'
    const draft = initial.draftScreen
    const nodeRefs = screenReferencesForTag(draft, id)
    draft.nodes = [...draft.nodes, { ...draft.nodes[0], id: 'new-reading' }].slice(0, draftCount)
    const getRefs = async () => ({ tagId: id, nodeRefs, alarmConfigured: false, alarmEnabled: false })
    const draw = () => renderer.render(() => TagManager({ ...initial, getRefs }))
    try {
      findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props.onSelect(id)
      draw()
      await Promise.resolve()
      const detail = findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
      expect(detail.refs).toHaveLength(expected)
      detail.onDelete()
      const html = renderToStaticMarkup(draw())
      expect(html).toContain(`仍被 ${expected} 处画面引用`)
      expect(html).not.toContain('确认删除')
      expect(html).toContain('已与磁盘版本一致')
    } finally {
      renderer.unmount()
    }
  })

  it('新增数据源遇到已有编号时保留原通信参数，允许更换编号后再创建', async () => {
    const renderer = createHookRenderer()
    const initial = managerProps()
    const onSave = vi.fn(async (catalog: TagsJson) =>
      ({ etag: '"next"', tags: { ...catalog, values: {} } }))
    const draw = () => renderer.render(() => TagManager({ ...initial, onSave }))
    const devices = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    try {
      managerButton(draw(), '数据源').onClick()
      devices().onAdd()
      const duplicate = { ...devices().devices[2], id: 'sim-1' }
      devices().onCreate(duplicate)
      expect(devices().mode).toBe('new')
      expect(devices().devices).toEqual(initial.initial.tags.devices)
      expect(renderToStaticMarkup(draw())).toContain('数据源编号 sim-1 已存在')
      expect(onSave).not.toHaveBeenCalled()
      await devices().onCreate({ ...duplicate, id: 'meter-mb-2' })
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(devices().devices.map(device => device.id)).toEqual(['sim-1', 'plc-s7-1', 'meter-mb-1', 'meter-mb-2'])
    } finally {
      renderer.unmount()
    }
  })

  it('快速切换信号后再选回原信号，重新读取已失效的画面引用', async () => {
    const renderer = createHookRenderer()
    const initial = managerProps()
    const response: TagRefsResponse = {
      ...await initial.getRefs('T02.Temp1'),
      nodeRefs: [{ screenId: 'main', screenTitle: '主画面', nodeId: 'mp-t02',
        widgetId: 'equipment-image', label: 'T02', slotKey: 'temp1' }],
    }
    let finishFirst!: (value: TagRefsResponse) => void
    const getRefs = vi.fn<(id: string) => Promise<TagRefsResponse>>()
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve }))
      .mockResolvedValueOnce(await initial.getRefs('T02.PressureOk'))
      .mockResolvedValueOnce(response)
    const draw = () => renderer.render(() => TagManager({ ...initial, draftScreen: undefined, getRefs }))
    const select = (id: string) => {
      findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props.onSelect(id)
      draw()
    }
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
    try {
      select('T02.Temp1')
      select('T02.PressureOk')
      finishFirst(response)
      await Promise.resolve()
      expect(detail().refs).toHaveLength(0)
      select('T02.Temp1')
      await Promise.resolve()
      expect(detail().refsLoading).toBe(false)
      expect(detail().refs.map(ref => ref.nodeId)).toEqual(['mp-t02'])
    } finally {
      renderer.unmount()
    }
  })

  it('等待保存响应时禁用变量导入和导出，防止旧保存覆盖第二份草稿', async () => {
    const renderer = createHookRenderer()
    const initial = managerProps()
    let finishSave!: (value: TagsVersion) => void
    const onSave = vi.fn(() => new Promise<TagsVersion>(resolve => { finishSave = resolve }))
    const draw = () => renderer.render(() => TagManager({ ...initial, onSave }))
    const button = (name: string) => managerButton(draw(), name)
    const wizard = () => findElement<TagImportWizardProps>(draw(), el => el.type === TagImportWizard)?.props
    try {
      const first = toTagsJson(catalogFromVersion(initial.initial))
      first.tags[0] = { ...first.tags[0], name: '第一次修改' }
      button('导入变量').onClick()
      wizard()!.onApply(first)
      button('保存…').onClick()
      await Promise.resolve()
      const confirm = button('确认保存完整点表')
      confirm.onClick()
      confirm.onClick()
      expect(onSave).toHaveBeenCalledTimes(1)
      for (const name of ['导入变量', '导出变量']) {
        const pending = button(name)
        expect(pending.disabled).toBe(true)
        pending.onClick()
      }
      expect(wizard()).toBeUndefined()
      expect(findElement(draw(), el => el.type === TagTwinCatExport)).toBeUndefined()
      finishSave({ etag: '"v2"', tags: { ...first, values: {} } })
      await Promise.resolve()
      expect(button('导入变量').disabled).toBe(false)
      expect(button('导出变量').disabled).toBe(false)
      button('导入变量').onClick()
      const second = wizard()!
      expect(second.catalog.tags[0].name).toBe('第一次修改')
      const updated = structuredClone(second.catalog)
      updated.tags[1].name = '第二次修改'
      second.onApply(updated)
      expect(renderToStaticMarkup(draw())).toContain('未保存 · 1 项')

      onSave.mockRejectedValueOnce(new HmiApiError(409, { code: 'REVISION_CONFLICT' }))
      button('保存…').onClick()
      await Promise.resolve()
      button('确认保存完整点表').onClick()
      expect(onSave).toHaveBeenLastCalledWith(updated, '"v2"', expect.any(AbortSignal))
      await Promise.resolve()
      const conflict = renderToStaticMarkup(draw())
      expect(conflict).toContain('本地草稿已保留')
      expect(conflict).toContain('未保存 · 1 项')
    } finally {
      renderer.unmount()
    }
  })

  it('renders a native modal with signals, devices and the full draft counts', () => {
    const html = renderToStaticMarkup(<TagManager {...managerProps()} />)
    expect(html).toContain('<dialog')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('点表管理')
    expect(html).toContain('变量、数据源与地址草稿')
    expect(html).toContain('全表 3 个变量 · 3 个数据源')
    expect(html).toContain('已与磁盘版本一致')
    expect(html).toContain('T02 上层油温')
    expect(html).toContain('float')
  })

  it('keeps the footer save action available and explains the complete-catalog save', () => {
    const html = renderToStaticMarkup(<TagManager {...managerProps()} />)
    expect(html).toContain('保存…')
    expect(html).toContain('重新加载')
    expect(html).toContain('保存始终写入完整草稿')
  })

  it('starts with an explanatory empty detail pane rather than editing the first row', () => {
    const html = renderToStaticMarkup(<TagManager {...managerProps()} />)
    expect(html).toContain('选择变量后可查看读数和配置。')
    expect(html).not.toContain('应用修改')
  })

  it('只在变量表的“只看已修改”之后显示一组导入、导出按钮', () => {
    const html = renderToStaticMarkup(<TagManager {...managerProps()} />)
    expect(html.slice(0, html.indexOf('</header>'))).not.toMatch(/导入|导出/)
    expect(html.match(/>导入变量<|>导出变量</g)).toEqual(['>导入变量<', '>导出变量<'])
    expect(html.match(/只看已修改/g)).toHaveLength(1)
    expect(html).toMatch(/只看已修改<\/label><button[^>]*>导入变量<\/button><button[^>]*>导出变量<\/button><div class="hmi-tagmanager__toolbar-actions">/)
    expect(html).not.toMatch(/导入文件|导出全部变量|导出本数据源/)
  })

  it('opens export over the current draft and returns without a save or change to the screen draft', () => {
    const renderer = createHookRenderer()
    const props = managerProps()
    const screen = structuredClone(props.draftScreen)
    const onSave = vi.fn(props.onSave)
    const draw = () => renderer.render(() => TagManager({ ...props, onSave }))
    const wizard = () => findElement<TagImportWizardProps>(draw(), el => el.type === TagImportWizard)!.props
    try {
      managerButton(draw(), '导入变量').onClick()
      const candidate = structuredClone(wizard().catalog)
      candidate.tags[0].name = '未保存的名称'
      wizard().onApply(candidate)
      managerButton(draw(), '导出变量').onClick()
      const exportView = findElement<TagTwinCatExportProps>(draw(), el => el.type === TagTwinCatExport)!.props
      expect(exportView.catalog).toEqual(candidate)
      expect(managerButton(draw(), '保存…').disabled).toBe(true)
      exportView.onCancel()
      expect(renderToStaticMarkup(draw())).toContain('未保存 · 1 项')
      managerButton(draw(), '导入变量').onClick()
      expect(wizard().catalog).toEqual(candidate)
      expect(props.draftScreen).toEqual(screen)
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      renderer.unmount()
    }
  })

  it('passes the current draft to the shared import wizard without a second full-screen modal', () => {
    const props = managerProps()
    const html = renderToStaticMarkup(
      <TagImportWizard
        catalog={toTagsJson(catalogFromVersion(props.initial))}
        parseFile={props.parseFile}
        validate={props.validate}
        onApply={() => {}}
        onCancel={() => {}}
      />,
    )
    expect(html).toContain('从表格导入点表')
    expect(html).not.toContain('hmi-modal-backdrop')
  })
})

const adsDeviceDefinition: DeviceDefinition = {
  id: 'ads-plc-1', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
  ads: { amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000, excludeSystemVars: true },
}

function adsManagerProps() {
  const base = managerProps()
  const initial: TagsVersion = {
    ...base.initial,
    tags: {
      ...base.initial.tags,
      devices: [...base.initial.tags.devices, adsDeviceDefinition],
    },
  }
  const testAds = vi.fn<(body: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>>(async () => ({
    reachable: true, amsNetId: '127.0.0.1.1.1', adsPort: 851, adsState: 'Run', rawAdsState: 5,
    deviceState: 0, symbolVersion: 1, symbolCountEstimate: 0, latencyMs: 5, diagnostic: null,
  }))
  const fetchAdsSymbols = vi.fn<(body: AdsSymbolsRequest, signal: AbortSignal) => Promise<AdsSymbolsResponse>>(
    async (body) => ({
      amsNetId: body.amsNetId, adsPort: body.adsPort, adsState: 'Run', symbolVersion: 1, nodes: [],
      totalCount: 0, visibleCount: 0, systemHiddenCount: 0, bindableCount: 0, truncated: false, parentPath: null,
    }),
  )
  const previewAdsImport = vi.fn<(body: AdsPreviewRequest, signal: AbortSignal) => Promise<AdsPreviewResponse>>(
    async (body) => ({
      deviceId: body.deviceId,
      summary: { total: 0, createCount: 0, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
      items: [], candidateTags: [],
    }),
  )
  return { ...base, initial, testAds, fetchAdsSymbols, previewAdsImport }
}

describe('tag manager ADS wiring', () => {
  it('passes testAds through and opens the ADS variable tree locked to the browsed device', () => {
    const renderer = createHookRenderer()
    const props = adsManagerProps()
    const draw = () => renderer.render(() => TagManager(props))
    const deviceView = () => findElement<TagDeviceViewProps>(draw(), (element) => element.type === TagDeviceView)!.props
    const panel = () => findElement<AdsImportPanelProps>(draw(), (element) => element.type === AdsImportPanel)?.props
    try {
      managerButton(draw(), '数据源').onClick()
      expect(deviceView().onTestAds).toBe(props.testAds)
      expect(deviceView().onBrowseAds).toBeTypeOf('function')
      deviceView().onBrowseAds!('ads-plc-1')
      const opened = panel()
      expect(opened).toBeDefined()
      expect(opened!.initialDeviceId).toBe('ads-plc-1')
      expect(opened!.fetchAdsSymbols).toBe(props.fetchAdsSymbols)
      expect(opened!.previewAdsImport).toBe(props.previewAdsImport)
      expect(opened!.catalog.devices.some((device) => device.id === 'ads-plc-1')).toBe(true)
      expect(findElement(draw(), (element) => element.type === TagImportWizard)).toBeUndefined()
      const markup = renderToStaticMarkup(draw())
      expect(markup).toContain('文件导入（Excel / CSV / TwinCAT XML）')
      expect(markup).toContain('从PLC读取变量（ADS）')
    } finally {
      renderer.unmount()
    }
  })

  it('keeps file import as the default even when ADS callbacks are available and allows switching sources', () => {
    const renderer = createHookRenderer()
    const props = adsManagerProps()
    const draw = () => renderer.render(() => TagManager(props))
    const wizard = () => findElement<TagImportWizardProps>(draw(), (element) => element.type === TagImportWizard)?.props
    const panel = () => findElement<AdsImportPanelProps>(draw(), (element) => element.type === AdsImportPanel)?.props
    try {
      managerButton(draw(), '导入变量').onClick()
      expect(wizard()).toBeDefined()
      expect(panel()).toBeUndefined()
      expect(renderToStaticMarkup(draw())).toContain('从表格导入点表')

      managerButton(draw(), '从PLC读取变量（ADS）').onClick()
      const opened = panel()
      expect(opened).toBeDefined()
      expect(opened!.initialDeviceId).toBeNull()
      expect(wizard()).toBeUndefined()

      managerButton(draw(), '文件导入（Excel / CSV / TwinCAT XML）').onClick()
      expect(wizard()).toBeDefined()
      expect(panel()).toBeUndefined()
    } finally {
      renderer.unmount()
    }
  })

  it('applies ADS import results to the draft only, returns to signals and never saves automatically', () => {
    const renderer = createHookRenderer()
    const props = adsManagerProps()
    const onSave = vi.fn(props.onSave)
    const withSave = { ...props, onSave }
    const draw = () => renderer.render(() => TagManager(withSave))
    const panel = () => findElement<AdsImportPanelProps>(draw(), (element) => element.type === AdsImportPanel)!.props
    const table = () => findElement<TagSignalTableProps>(draw(), (element) => element.type === TagSignalTable)!.props
    try {
      managerButton(draw(), '导入变量').onClick()
      managerButton(draw(), '从PLC读取变量（ADS）').onClick()
      const opened = panel()
      const nextCatalog = structuredClone(opened.catalog)
      nextCatalog.tags.push({
        id: 'PLC.NewTemp',
        name: '新绕组温度',
        dataType: 'float32',
        access: 'ro',
        deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.NewTemp', rawType: 'REAL' } },
      })
      opened.onApply(nextCatalog, {
        total: 2, createCount: 1, preservedCount: 1, conflictCount: 0, unsupportedCount: 0,
      })
      expect(table().tags.map((tag) => tag.id)).toContain('PLC.NewTemp')
      expect(findElement(draw(), (element) => element.type === AdsImportPanel)).toBeUndefined()
      expect(onSave).not.toHaveBeenCalled()
      const markup = renderToStaticMarkup(draw())
      expect(markup).toContain('尚未保存')
      expect(markup).toContain('新增 1 条')
      expect(markup).toContain('保留属性更新 1 条')
      expect(markup).toContain('未保存 · 1 项')
    } finally {
      renderer.unmount()
    }
  })

  it('leaves ADS device callbacks undefined when callbacks are not provided', () => {
    const renderer = createHookRenderer()
    const props = managerProps()
    const draw = () => renderer.render(() => TagManager(props))
    try {
      managerButton(draw(), '数据源').onClick()
      const deviceView = findElement<TagDeviceViewProps>(draw(), (element) => element.type === TagDeviceView)!.props
      expect(deviceView.onTestAds).toBeUndefined()
      expect(deviceView.onBrowseAds).toBeUndefined()
    } finally {
      renderer.unmount()
    }
  })
})

describe('数据源独立保存和文件范围', () => {
  function mount() {
    const renderer = createHookRenderer()
    const props = adsManagerProps()
    const onSave = vi.fn(async (catalog: TagsJson, _etag: string, _signal: AbortSignal) =>
      ({ etag: '"saved"', tags: { ...catalog, values: {} } }))
    const validate = vi.fn(props.validate)
    const draw = () => renderer.render(() => TagManager({ ...props, onSave, validate }))
    const view = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const file = () => findElement<TagImportWizardProps>(draw(), el => el.type === TagImportWizard)!.props
    const button = (name: string) => managerButton(draw(), name)
    const filter = (name: string) => findElement<{
      'aria-pressed': boolean; onClick(): void; children: import('react').ReactElement[]
    }>(draw(), el => el.type === 'button' && el.props.className === 'hmi-tagmanager__filter-item' &&
      el.props.children[0].props.children === name)!.props
    return { renderer, props, draw, view, table, file, button, filter, onSave, validate }
  }

  it('左侧权限单选，历史和报警可独立切换。各项数量始终按完整草稿计算', () => {
    const { renderer, props, filter, table, onSave } = mount()
    props.initial.tags.tags.push(
      { id: 'Trip', name: '跳闸', deviceId: 'sim-1', dataType: 'bool', access: 'rw', alarm: { enabled: true } },
      { id: 'Off', name: '停用', deviceId: 'sim-1', dataType: 'bool', access: 'wo',
        history: { enabled: false }, alarm: { enabled: false } },
    )
    const ids = () => table().page.items.map(tag => tag.id)
    const click = (name: string) => filter(name).onClick()
    try {
      expect(filter('全部权限')['aria-pressed']).toBe(true)
      click('只写')
      expect(ids()).toEqual(['Off'])
      click('读写')
      expect(filter('只写')['aria-pressed']).toBe(false)
      expect(ids()).toEqual(['Trip'])
      click('只读')
      expect(ids()).toHaveLength(3)
      click('全部权限')
      click('已启用历史')
      expect(ids()).toEqual(['GEN.Speed', 'T02.Temp1'])
      click('已启用报警')
      expect(ids()).toEqual(['T02.Temp1'])
      for (const name of ['已启用历史', '已启用报警']) expect(filter(name)['aria-pressed']).toBe(true)
      click('已启用历史')
      expect(ids()).toEqual(['T02.Temp1', 'Trip'])
      click('已启用报警')
      expect(ids()).toHaveLength(5)
      click('sim-1')
      click('HV/T02')
      click('只读')
      click('已启用历史')
      table().onFilters({ ...table().filters, query: '压力' })
      expect(ids()).toEqual([])
      for (const [label, count] of Object.entries({
        全部数据源: 5, 'sim-1': 5, 全部分组: 5, 'HV/T02': 2, 全部权限: 5,
        只读: 3, 读写: 1, 只写: 1, 已启用历史: 2, 已启用报警: 2,
      })) expect(filter(label).children[1].props.children).toBe(count)
      expect(table().tags).toEqual(props.initial.tags.tags)
      expect(onSave).not.toHaveBeenCalled()
      expect(props.fetchAdsSymbols).not.toHaveBeenCalled()
    } finally { renderer.unmount() }
  })

  it('工具栏提示解释草稿修改，清除筛选恢复全部结果，保存仍提交完整草稿', async () => {
    const { renderer, props, table, file, filter, button, onSave } = mount()
    const toolbar = createHookRenderer()
    const controls = () => {
      const current = table()
      return toolbar.render(() => TagSignalTable(current))
    }
    try {
      button('导入变量').onClick()
      const draft = structuredClone(file().catalog)
      draft.tags[0].name = '改名油温'
      draft.tags.push({ id: 'New', name: '新增', dataType: 'bool', access: 'rw', deviceId: 'sim-1' })
      file().onApply(draft)
      props.values['T02.PressureOk'].value = false
      const tip = findElement<{ content: string }>(controls(), el =>
        el.type === Tooltip && el.props.children.type === 'label')!
      expect(tip.props.content).toMatch(/草稿.*尚未保存.*新增或修改.*实时值变化不计入/)
      findElement<{ onChange(e: { target: { checked: boolean } }): void }>(controls(),
        el => el.props.type === 'checkbox')!.props.onChange({ target: { checked: true } })
      expect(table().page.items.map(tag => tag.id)).toEqual(['New', 'T02.Temp1'])
      expect(filter('读写').children[1].props.children).toBe(1)
      for (const name of ['sim-1', 'HV/T02', '只读', '已启用历史', '已启用报警']) filter(name).onClick()
      findElement<{ onChange(e: { target: { value: string } }): void }>(controls(),
        el => el.props.type === 'search')!.props.onChange({ target: { value: '改名' } })
      expect(table().filters).toEqual({ query: '改名', deviceId: 'sim-1', group: 'HV/T02', access: 'ro',
        history: true, alarm: true, changedOnly: true })
      expect(table().page.items).toEqual([draft.tags[0]])
      button('保存…').onClick()
      await Promise.resolve()
      button('确认保存完整点表').onClick()
      expect(onSave).toHaveBeenCalledWith(draft, props.initial.etag, expect.any(AbortSignal))
      await Promise.resolve()
      expect(table().page.total).toBe(0)
      managerButton(controls(), '清除筛选').onClick()
      expect(table().filters).toEqual(EMPTY_TAG_FILTERS)
      expect(table().page.total).toBe(4)
      expect(table().changedIds.size).toBe(0)
    } finally {
      toolbar.unmount()
      renderer.unmount()
    }
  })

  it('筛掉所选变量时隐藏原表单，取消删除并禁止操作旧行，恢复后沿用表单', async () => {
    const { renderer, draw, filter, table } = mount()
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!
    const hidden = () => findElement<{ hidden: boolean }>(draw(), el =>
      el.props.className === 'hmi-tagmanager__split')!.props.hidden
    try {
      table().onSelect('GEN.Speed')
      const key = detail().key
      table().onDelete()
      filter('已启用报警').onClick()
      await Promise.resolve()
      expect(table().selectedId).toBeNull()
      expect(hidden()).toBe(true)
      expect(detail().props.busy).toBe(true)
      table().onCopy()
      table().onDelete()
      expect(findElement(draw(), el => el.type === TagCreateForm)).toBeUndefined()
      expect(renderToStaticMarkup(draw())).not.toContain('确认删除')
      filter('已启用报警').onClick()
      expect(table().selectedId).toBe('GEN.Speed')
      expect(hidden()).toBe(false)
      expect(detail().key).toBe(key)
      table().onDelete()
      expect(renderToStaticMarkup(draw())).toContain('确认删除')
      filter('HV/T02').onClick()
      expect(renderToStaticMarkup(draw())).not.toContain('确认删除')
      table().onAdd()
      filter('ads-plc-1').onClick()
      expect(findElement(draw(), el => el.type === TagCreateForm)).toBeDefined()
    } finally { renderer.unmount() }
  })

  it('复制期间筛掉原变量时不能用按钮或回车创建副本，恢复筛选后保留输入', () => {
    const { renderer, draw, filter, table, onSave } = mount()
    const form = createHookRenderer()
    const copy = () => {
      const props = findElement<TagCreateFormProps>(draw(), el => el.type === TagCreateForm)!.props
      return form.render(() => TagCreateForm(props))
    }
    const input = () => findElement<{
      value: string
      onChange(e: { target: { value: string } }): void
      onKeyDown(e: { key: string; preventDefault(): void }): void
    }>(copy(), el => el.type === 'input' && el.props.autoFocus)!.props
    try {
      table().onSelect('GEN.Speed')
      table().onCopy()
      input().onChange({ target: { value: 'GEN.Backup' } })
      filter('已启用报警').onClick()
      expect(table().selectedId).toBeNull()
      const create = managerButton(copy(), '创建副本')
      expect(create.disabled).toBe(true)
      create.onClick()
      input().onKeyDown({ key: 'Enter', preventDefault: vi.fn() })
      expect(table().draftCount).toBe(3)
      filter('已启用报警').onClick()
      expect(input().value).toBe('GEN.Backup')
      managerButton(copy(), '创建副本').onClick()
      expect(table().selectedId).toBe('GEN.Backup')
      expect(table().draftCount).toBe(4)
      expect(onSave).not.toHaveBeenCalled()
    } finally { form.unmount(); renderer.unmount() }
  })

  it('从筛选结果新增变量后，清空筛选并显示新行所在页及其详情', () => {
    const { renderer, props, draw, filter, table } = mount()
    const tag = { id: 'Z.New', name: '新变量', dataType: 'bool' as const, access: 'ro' as const, deviceId: 'sim-1' }
    for (let i = 0; i < 25; i++) props.initial.tags.tags.push({ ...tag, id: `A.${i}` })
    try {
      table().onPageSize(25)
      filter('已启用报警').onClick()
      table().onAdd()
      findElement<TagCreateFormProps>(draw(), el => el.type === TagCreateForm)!.props.onCreate(tag)
      expect(table().filters).toEqual(EMPTY_TAG_FILTERS)
      expect(table().selectedId).toBe(tag.id)
      expect(table().page.items).toContainEqual(tag)
      expect(findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props.tag).toEqual(tag)
    } finally { renderer.unmount() }
  })

  it('暂停、恢复只改变本数据源，保留其他未保存的草稿及所有绑定', async () => {
    const { renderer, view, file, button, props, onSave, validate } = mount()
    try {
      button('导入变量').onClick()
      const disk = file().catalog
      const draft = structuredClone(disk)
      draft.tags[0].name = '尚未保存的修改'
      file().onApply(draft)
      button('数据源').onClick()
      view().onSelect('sim-1')
      await view().onToggle!('sim-1')
      const paused = structuredClone(disk)
      paused.devices[0].enabled = false
      expect(onSave).toHaveBeenCalledWith(paused, props.initial.etag, expect.any(AbortSignal))
      expect(view().tags).toEqual(draft.tags)
      expect(view().devices).toEqual(paused.devices)
      await view().onToggle!('sim-1')
      expect(onSave).toHaveBeenLastCalledWith(disk, '"saved"', expect.any(AbortSignal))
      expect(validate).toHaveBeenCalledTimes(2)
      expect(view().tags).toEqual(draft.tags)
    } finally { renderer.unmount() }
  })

  it('新建时校验失败或版本冲突保留向导，取消后没有残留', async () => {
    const { renderer, view, draw, button, onSave, validate } = mount()
    try {
      button('数据源').onClick()
      view().onAdd()
      const source = { ...adsDeviceDefinition, id: 'trial-ads', enabled: false }
      const before = view().devices
      validate.mockResolvedValueOnce({ valid: false, errorCount: 1, warningCount: 0, diagnostics: [] })
      await view().onCreate(source)
      expect(onSave).not.toHaveBeenCalled()
      expect(renderToStaticMarkup(draw())).toContain('配置未保存')
      onSave.mockRejectedValueOnce(new HmiApiError(409, { code: 'REVISION_CONFLICT' }))
      await view().onCreate(source)
      expect(renderToStaticMarkup(draw())).toContain('本地草稿已保留')
      expect(view().mode).toBe('new')
      view().onCancelCreate()
      expect(view().devices).toEqual(before)
      expect(view().mode).toBeNull()
    } finally { renderer.unmount() }
  })

  it('按数据源筛选后锁定导入并限制导出，清除筛选后恢复全工程', () => {
    const { renderer, draw, table, file, view, button, filter } = mount()
    const exported = () => findElement<TagTwinCatExportProps>(draw(), el => el.type === TagTwinCatExport)!.props
    const hint = (name: string) => findElement<{ content: string }>(table().children, el =>
      el.type === Tooltip && el.props.children.props.children === name)!.props.content
    try {
      expect(hint('导入变量')).toContain('按文件中的数据源编号')
      expect(hint('导出变量')).toContain('所有数据源')
      button('导入变量').onClick()
      expect(file().lockedDeviceId).toBeUndefined()
      expect(renderToStaticMarkup(draw())).not.toMatch(/>导入变量<|>导出变量</)
      file().onCancel()
      filter('ads-plc-1').onClick()
      expect(hint('导入变量')).toContain('仅导入到数据源 ads-plc-1')
      expect(hint('导出变量')).toContain('数据源 ads-plc-1 的全部变量')
      const filtered = renderToStaticMarkup(draw())
      expect(filtered.slice(0, filtered.indexOf('</header>'))).toContain('从PLC读取变量（ADS）')
      expect(filtered).toMatch(/只看已修改<\/label><button[^>]*>导入变量<\/button><button[^>]*>导出变量<\/button><button[^>]*>清除筛选/)
      button('从PLC读取变量（ADS）').onClick()
      const ads = findElement<AdsImportPanelProps>(draw(), el => el.type === AdsImportPanel)!.props
      expect(ads.lockedDeviceId).toBe('ads-plc-1')
      ads.onCancel()
      button('导入变量').onClick()
      expect(file().lockedDeviceId).toBe('ads-plc-1')
      expect(file().catalog.tags).toHaveLength(3)
      file().onCancel()
      button('导出变量').onClick()
      expect(exported().lockedDeviceId).toBe('ads-plc-1')
      expect(exported().catalog.tags).toHaveLength(0)
      expect(renderToStaticMarkup(draw())).not.toMatch(/>导入变量<|>导出变量</)
      exported().onCancel()
      filter('全部数据源').onClick()
      button('导出变量').onClick()
      expect(exported().lockedDeviceId).toBeUndefined()
      expect(exported().catalog.tags).toHaveLength(3)
      exported().onCancel()
      button('数据源').onClick()
      view().onSelect('sim-1')
      const source = renderToStaticMarkup(draw())
      expect(source).not.toMatch(/>导入变量<|>导出变量</)
      expect(source).toContain('导入文件')
      expect(source).toContain('导出本数据源')
      view().onOpenFile!('sim-1')
      expect(file().lockedDeviceId).toBe('sim-1')
      file().onCancel()
      view().onExport!('sim-1')
      expect(exported().catalog.tags.map(tag => tag.deviceId)).toEqual(['sim-1', 'sim-1', 'sim-1'])
    } finally { renderer.unmount() }
  })

  it('分页、搜索和只看已修改不缩小导出范围，取消后保留当前页和筛选', () => {
    const { renderer, props, draw, table, button, filter } = mount()
    const exported = () => findElement<TagTwinCatExportProps>(draw(), el => el.type === TagTwinCatExport)!.props
    const extra = Array.from({ length: 26 }, (_, i) => ({
      id: `ADS.${i}`, name: `转速${i}`, dataType: 'float32' as const, access: 'ro' as const,
      deviceId: 'ads-plc-1', address: { ads: { symbolPath: `MAIN.Rpm${i}`, rawType: 'REAL' } },
    }))
    props.initial.tags.tags = [...props.initial.tags.tags, ...extra]
    try {
      table().onPageSize(25)
      table().onPage(2)
      expect(table().page.items).toHaveLength(4)
      button('导出变量').onClick()
      expect(exported().catalog.tags).toHaveLength(29)
      exported().onCancel()
      expect(table().page.page).toBe(2)
      table().onSelect('T02.Temp1')
      filter('只读').onClick()
      expect(table().page).toMatchObject({ page: 1, pageCount: 2, total: 29 })
      expect(table().selectedId).toBeNull()
      table().onPage(2)
      filter('ads-plc-1').onClick()
      expect(table().page).toMatchObject({ page: 1, pageCount: 2, total: 26 })
      table().onPage(2)
      table().onFilters({ ...table().filters, query: '转速' })
      expect(table().page).toMatchObject({ page: 1, pageCount: 2, total: 26 })
      filter('已启用报警').onClick()
      table().onFilters({ ...table().filters, query: '转速1', changedOnly: true })
      expect(table().page.items).toHaveLength(0)
      button('导出变量').onClick()
      expect(exported().catalog.tags).toEqual(extra)
      exported().onCancel()
      expect(table().filters).toMatchObject({ deviceId: 'ads-plc-1', query: '转速1', changedOnly: true })
    } finally { renderer.unmount() }
  })

  it.each([true, false])('新建 ADS、测试、选变量，到最后一步才一次保存，采集=%s', async enabled => {
    const { renderer, props, draw, view, button, onSave, validate } = mount()
    const page = createHookRenderer()
    const formRenderer = createHookRenderer()
    const treeRenderer = createHookRenderer()
    const form = () => {
      const pageProps = view()
      const element = findElement(page.render(() => TagDeviceView(pageProps)), el => el.props.isNew === true)!
      const render = element.type as (props: unknown) => import('react').ReactElement
      return formRenderer.render(() => render(element.props))
    }
    const panel = () => {
      const panelProps = findElement<AdsImportPanelProps>(form(), el => el.type === AdsImportPanel)!.props
      return treeRenderer.render(() => AdsImportPanel(panelProps))
    }
    const input = (label: string, value: string) =>
      findElement<{ onChange: (event: unknown) => void }>(form(), el => el.props['aria-label'] === label)!.props.onChange({ target: { value } })
    const tick = () => new Promise<void>(resolve => setImmediate(resolve))
    const tag = { id: 'HmiTrial.Temp', name: '温度', dataType: 'float32' as const, access: 'ro' as const,
      deviceId: 'trial-ads', address: { ads: { symbolPath: 'HmiTrial.Temp', rawType: 'REAL' } } }
    try {
      props.fetchAdsSymbols.mockResolvedValueOnce({
        amsNetId: 'local', adsPort: 851, adsState: 'Run', symbolVersion: 1, totalCount: 1,
        visibleCount: 1, systemHiddenCount: 0, bindableCount: 1, truncated: false, parentPath: null,
        nodes: [{ ...tag.address.ads, name: 'Temp', hmiType: 'float32', canBind: true,
          hasChildren: false, rejectReason: null, arrayBounds: null, isSystem: false }],
      })
      props.previewAdsImport.mockResolvedValueOnce({
        deviceId: 'trial-ads', candidateTags: [tag], items: [],
        summary: { total: 1, createCount: 1, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
      })
      button('数据源').onClick()
      view().onAdd()
      input('数据源编号', 'trial-ads')
      input('数据源协议', 'beckhoff-ads')
      input('AMS NetID', 'local')
      managerButton(form(), '测试连接').onClick()
      await tick()
      const tested = renderToStaticMarkup(form())
      expect(tested).toContain('测试通过（尚未保存，未开始持续采集）')
      expect(tested).not.toContain('data-tone="green"')
      expect(tested).toContain('从PLC读取变量（ADS）')
      if (!enabled) {
        managerButton(form(), '跳过选变量').onClick()
        expect(renderToStaticMarkup(form())).toContain('还没有变量')
        expect(props.fetchAdsSymbols).not.toHaveBeenCalled()
      }
      managerButton(form(), '从PLC读取变量（ADS）').onClick()
      panel()
      await tick()
      expect(renderToStaticMarkup(panel())).toContain('trial-ads · 倍福 ADS（local:851）')
      expect(props.fetchAdsSymbols).toHaveBeenCalledWith(expect.objectContaining({ amsNetId: 'local', adsPort: 851 }), expect.any(AbortSignal))
      findElement<{ onChange: (event: unknown) => void }>(panel(), el => el.props['aria-label'] === '选择 HmiTrial.Temp')!.props.onChange({ target: { checked: true } })
      managerButton(panel(), '生成导入预览').onClick()
      await tick()
      expect(props.previewAdsImport.mock.calls[0][0].catalog?.devices.at(-1)).toMatchObject({ id: 'trial-ads', enabled: false })
      managerButton(panel(), '确认选择').onClick()
      await tick()
      expect(renderToStaticMarkup(form())).toContain('已选 1 个变量')
      expect(renderToStaticMarkup(form())).toContain('保存后不会持续读取真实 PLC 数据')
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(item => item.id === 'trial-ads')).toBe(false)
      managerButton(form(), enabled ? '保存并开始采集' : '仅保存配置').onClick()
      await tick()
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(validate).toHaveBeenCalledTimes(1)
      const saved = onSave.mock.calls[0][0]
      expect(validate).toHaveBeenCalledWith(saved, expect.any(AbortSignal))
      expect(saved.devices.at(-1)).toMatchObject({ id: 'trial-ads', enabled })
      expect(saved.tags).toEqual([...props.initial.tags.tags, tag])
      expect(view().selectedId).toBe('trial-ads')
      expect(renderToStaticMarkup(draw())).toContain(enabled
        ? '已启用，但当前工程处于仿真模式，不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。'
        : '已保存配置，当前未采集。工程处于仿真模式，即使恢复采集也不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。')
      const savedPage = view()
      expect(renderToStaticMarkup(page.render(() => TagDeviceView(savedPage)))).toContain(enabled ? '暂停采集' : '恢复采集')
    } finally {
      treeRenderer.unmount()
      formRenderer.unmount()
      page.unmount()
      renderer.unmount()
    }
  })

  it.each([true, false])('仿真工程新建 Modbus TCP 保存后说明模式，采集=%s', async enabled => {
    const { renderer, draw, view, button, onSave } = mount()
    const page = createHookRenderer()
    const formRenderer = createHookRenderer()
    const form = () => {
      const pageProps = view()
      const element = findElement(page.render(() => TagDeviceView(pageProps)), el => el.props.isNew === true)!
      const render = element.type as (props: unknown) => import('react').ReactElement
      return formRenderer.render(() => render(element.props))
    }
    const input = (label: string, value: string) =>
      findElement<{ onChange: (event: unknown) => void }>(form(), el => el.props['aria-label'] === label)!.props.onChange({ target: { value } })
    const tick = () => new Promise<void>(resolve => setImmediate(resolve))
    try {
      button('数据源').onClick()
      view().onAdd()
      input('数据源编号', 'trial-modbus')
      input('数据源协议', 'modbus-tcp')
      input('主机地址', '127.0.0.1')
      managerButton(form(), '下一步：确认保存').onClick()
      expect(renderToStaticMarkup(form())).toContain('保存后不会持续读取真实 PLC 数据')
      managerButton(form(), enabled ? '保存并开始采集' : '仅保存配置').onClick()
      await tick()
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(onSave.mock.calls[0][0].devices.at(-1)).toMatchObject({ id: 'trial-modbus', protocol: 'modbus-tcp', enabled })
      expect(renderToStaticMarkup(draw())).toContain(enabled
        ? '已启用，但当前工程处于仿真模式，不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。'
        : '已保存配置，当前未采集。工程处于仿真模式，即使恢复采集也不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。')
    } finally {
      formRenderer.unmount()
      page.unmount()
      renderer.unmount()
    }
  })

  it('导入来源栏增加「TwinCAT 工程」，保留原表格和在线读取，尊重锁定源且仅应用到草稿', () => {
    const renderer = createHookRenderer()
    const base = managerProps()
    const onSave = vi.fn(base.onSave)
    const readTwinCatFiles = vi.fn(async () => ({ origin: 'tmc' as const, complete: true, warnings: [], nodes: [] }))
    const readAdsSnapshot = vi.fn(async () => ({ origin: 'ads-online' as const, complete: true, symbolVersion: 1, warnings: [], nodes: [] }))
    const props = {
      ...base,
      initial: {
        ...base.initial,
        tags: {
          ...base.initial.tags,
          devices: [...base.initial.tags.devices, adsDeviceDefinition],
        },
      },
      onSave,
      fetchAdsSymbols: vi.fn(),
      previewAdsImport: vi.fn(),
      readTwinCatFiles,
      readAdsSnapshot,
    }
    const draw = () => renderer.render(() => TagManager(props))
    const button = (name: string) => managerButton(draw(), name)
    const filter = (name: string) => findElement<{ onClick: () => void }>(draw(), el =>
      el.props.className === 'hmi-tagmanager__filter-item' && el.props.children[0].props.children === name)!.props
    try {
      // 全部变量 -> 导入变量：显示三个来源
      button('导入变量').onClick()
      const allSourcesHtml = renderToStaticMarkup(draw())
      expect(allSourcesHtml).toContain('文件导入（Excel / CSV / TwinCAT XML）')
      expect(allSourcesHtml).toContain('TwinCAT 工程')
      expect(allSourcesHtml).toContain('从PLC读取变量（ADS）')
      expect(findElement(draw(), el => el.type === TagImportWizard)).toBeDefined()

      // 切到 TwinCAT 工程，未锁定源，并应用到草稿（不自动保存）
      button('TwinCAT 工程').onClick()
      const panel = findElement<TwinCatSyncPanelProps>(draw(), el => el.type === TwinCatSyncPanel)!.props
      expect(panel.lockedDeviceId).toBeUndefined()
      expect(panel.readTwinCatFiles).toBe(readTwinCatFiles)
      expect(panel.readAdsSnapshot).toBe(readAdsSnapshot)
      const next = structuredClone(panel.catalog)
      next.tags.push({
        id: 'MAIN.New',
        name: 'New',
        dataType: 'float32',
        access: 'ro',
        deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.New', rawType: 'REAL' } },
      })
      panel.onApply(next, 'TwinCAT 工程同步已应用到草稿（新增 1 条）')
      expect(onSave).not.toHaveBeenCalled()
      expect(renderToStaticMarkup(draw())).toContain('未保存 · 1 项')
      expect(renderToStaticMarkup(draw())).toContain('TwinCAT 工程同步已应用到草稿（新增 1 条），尚未保存')

      // 锁定模拟器源：显示 TwinCAT 工程，隐藏 ADS 在线读取，尊重 lockedDeviceId
      filter('sim-1').onClick()
      button('导入变量').onClick()
      const simHtml = renderToStaticMarkup(draw())
      expect(simHtml).toContain('TwinCAT 工程')
      expect(simHtml).not.toContain('从PLC读取变量（ADS）')
      button('TwinCAT 工程').onClick()
      expect(findElement<TwinCatSyncPanelProps>(draw(), el => el.type === TwinCatSyncPanel)!.props.lockedDeviceId).toBe('sim-1')
      findElement<TwinCatSyncPanelProps>(draw(), el => el.type === TwinCatSyncPanel)!.props.onCancel()

      // 锁定 Modbus 源：不显示 TwinCAT 工程与 ADS 来源栏
      filter('meter-mb-1').onClick()
      button('导入变量').onClick()
      const mbHtml = renderToStaticMarkup(draw())
      expect(mbHtml).not.toContain('aria-label="导入来源"')
      expect(mbHtml).not.toContain('>TwinCAT 工程<')
      expect(mbHtml).not.toContain('从PLC读取变量（ADS）')
    } finally {
      renderer.unmount()
    }
  })

  it('launches Modbus toolkit exclusively from Modbus TCP device view (no top-bar tab) and merges planned tags into draft without auto-save', () => {
    const renderer = createHookRenderer()
    const base = managerProps()
    base.initial.tags.tags.push({
      id: 'MB.Temp', name: 'Modbus 温度', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1',
    })
    const onSave = vi.fn(base.onSave)
    const planModbus = vi.fn<(body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>>()
    const generateModbusCode = vi.fn<(body: ModbusCodegenRequest, signal: AbortSignal) => Promise<ModbusCodegenResponse>>()

    // 顶栏不再出现「Modbus 规划与代码」页签，避免常驻打扰非 Modbus 用户
    expect(renderToStaticMarkup(<TagManager {...base} />)).not.toContain('Modbus 规划与代码')

    const props = { ...base, onSave, planModbus, generateModbusCode }
    const draw = () => renderer.render(() => TagManager(props))
    const toolkit = () => findElement<ModbusToolkitPanelProps>(draw(), el => el.type === ModbusToolkitPanel)?.props
    const deviceView = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    try {
      expect(renderToStaticMarkup(draw())).not.toContain('Modbus 规划与代码')

      // 从数据源页带着 deviceId 与 TF6250 预设参数跳入工具面板
      managerButton(draw(), '数据源').onClick()
      expect(deviceView().onOpenModbusToolkit).toBeTypeOf('function')
      deviceView().onOpenModbusToolkit!('meter-mb-1', 'plan', {
        baseOffset: '0x8000',
        wordByteOrder16: 'ABCD',
        wordByteOrder32: 'CDAB',
      })
      const openedFromDevice = toolkit()
      expect(openedFromDevice).toBeDefined()
      expect(openedFromDevice!.initialDeviceId).toBe('meter-mb-1')
      expect(openedFromDevice!.initialTab).toBe('plan')
      expect(openedFromDevice!.initialBaseOffset).toBe('0x8000')
      expect(openedFromDevice!.initialWordByteOrder16).toBe('ABCD')
      expect(openedFromDevice!.initialWordByteOrder32).toBe('CDAB')
      expect(openedFromDevice!.planModbus).toBe(planModbus)
      expect(openedFromDevice!.generateModbusCode).toBe(generateModbusCode)

      // 应用规划结果只合并目标设备已分配项进草稿，绝不自动保存，且保留其他设备变量
      const beforeTags = openedFromDevice!.catalog.tags
      openedFromDevice!.onApplyPlan({
        deviceId: 'meter-mb-1',
        assignedCount: 1,
        assigned: [{
          tagId: 'MB.Temp',
          address: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
        }],
      }, '数据源 meter-mb-1 的 Modbus 地址规划已应用到草稿（新分配 1 条）')
      expect(onSave).not.toHaveBeenCalled()
      const afterApply = renderToStaticMarkup(draw())
      expect(afterApply).toContain('未保存 · 1 项')
      expect(afterApply).toContain('尚未保存')
      const updated = toolkit()!.catalog.tags.find((tag) => tag.id === 'MB.Temp')
      expect(updated?.address?.modbus?.offset).toBe(32768)
      expect(toolkit()!.catalog.tags).toHaveLength(4)
      for (const id of ['T02.Temp1', 'T02.PressureOk', 'GEN.Speed']) {
        expect(toolkit()!.catalog.tags.find((tag) => tag.id === id))
          .toEqual(beforeTags.find((tag) => tag.id === id))
      }

      // 关闭返回原来源视图（数据源）
      toolkit()!.onClose()
      expect(findElement(draw(), el => el.type === TagDeviceView)).toBeDefined()
    } finally {
      renderer.unmount()
    }
  })

  it('applies only assigned Modbus plan items and preserves other devices, preserved tags and sibling fields', () => {
    const initial = managerProps().initial
    initial.tags.tags = [
      {
        id: 'SIM.Keep', name: '仿真保留', dataType: 'uint16', access: 'ro', deviceId: 'sim-1',
        alarm: { enabled: false, hh: null, h: null, l: null, ll: null },
      },
      {
        id: 'MB.Reserved32', name: '保留32位', dataType: 'uint32', access: 'ro', deviceId: 'meter-mb-1',
        address: { modbus: { area: 'inputRegister', offset: 400, rawType: 'uint32' } },
      },
      {
        id: 'MB.Assigned', name: '已分配', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1',
        address: { s7: { spec: 'DB1.DBD0' } },
        alarm: { enabled: true, hh: 90, h: 80, l: null, ll: null },
      },
    ]
    const payload: ModbusPlanApplyPayload = {
      deviceId: 'meter-mb-1',
      assignedCount: 1,
      assigned: [{
        tagId: 'MB.Assigned',
        address: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
      }],
    }

    const before = catalogFromVersion(initial)
    const after = applyModbusPlanToDraft(before, payload)
    const diff = diffCatalog(before, after)
    expect(diff.modifiedTags).toEqual(['MB.Assigned'])
    expect(diff.addedTags).toEqual([])
    expect(diff.removedTags).toEqual([])
    expect(after.tags[0]).toBe(before.tags[0])
    expect(after.tags[1]).toBe(before.tags[1])
    expect(after.tags[0].alarm).toEqual({ enabled: false, hh: null, h: null, l: null, ll: null })
    expect(after.tags[1].address?.modbus).toEqual({ area: 'inputRegister', offset: 400, rawType: 'uint32' })
    expect(after.tags[1].address?.modbus).not.toHaveProperty('byteOrder')
    expect(after.tags[2].address).toEqual({
      s7: { spec: 'DB1.DBD0' },
      modbus: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
    })
    expect(after.tags[2].alarm).toEqual({ enabled: true, hh: 90, h: 80, l: null, ll: null })

    const renderer = createHookRenderer()
    const base = managerProps()
    const onSave = vi.fn(base.onSave)
    const planModbus = vi.fn<(body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>>()
    const props = { ...base, initial, onSave, planModbus }
    const draw = () => renderer.render(() => TagManager(props))
    const deviceView = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    const toolkit = () => findElement<ModbusToolkitPanelProps>(draw(), el => el.type === ModbusToolkitPanel)!.props
    try {
      managerButton(draw(), '数据源').onClick()
      deviceView().onOpenModbusToolkit!('meter-mb-1', 'plan')
      toolkit().onApplyPlan(payload, '数据源 meter-mb-1 的 Modbus 地址规划已应用到草稿（新分配 1 条）')
      expect(onSave).not.toHaveBeenCalled()
      const html = renderToStaticMarkup(draw())
      expect(html).toContain('未保存 · 1 项')
      const catalog = toolkit().catalog
      expect(catalog.tags).toHaveLength(3)
      const sim = catalog.tags.find((tag) => tag.id === 'SIM.Keep')
      expect(sim).toMatchObject({ alarm: { enabled: false, hh: null, h: null, l: null, ll: null } })
      const reserved = catalog.tags.find((tag) => tag.id === 'MB.Reserved32')
      expect(reserved?.address?.modbus).toEqual({ area: 'inputRegister', offset: 400, rawType: 'uint32' })
      expect(reserved?.address?.modbus).not.toHaveProperty('byteOrder')
      const assigned = catalog.tags.find((tag) => tag.id === 'MB.Assigned')
      expect(assigned).toMatchObject({
        address: {
          s7: { spec: 'DB1.DBD0' },
          modbus: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
        },
        alarm: { enabled: true, hh: 90, h: 80, l: null, ll: null },
      })
    } finally {
      renderer.unmount()
    }
  })

  it('从左侧变量列表勾选联锁点位时仅展示可读布尔候选，保持右侧草稿可见并在退出后恢复筛选', () => {
    const initial = managerProps().initial
    initial.tags.tags = [
      { id: 'Ctrl.MainSwitch', name: '主开关控制', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
      { id: 'Ctrl.Interlock', name: '安全联锁', dataType: 'bool', access: 'ro', deviceId: 'sim-1' },
      { id: 'Ctrl.OtherBool', name: '备用布尔', dataType: 'bool', access: 'rw', deviceId: 'meter-mb-1' },
      { id: 'Ctrl.WoBool', name: '只写布尔', dataType: 'bool', access: 'wo', deviceId: 'sim-1' },
      { id: 'Ctrl.Temp', name: '温度模拟量', dataType: 'float32', access: 'ro', deviceId: 'sim-1' },
    ]
    const renderer = createHookRenderer()
    const props = { ...managerProps(), initial }
    const draw = () => renderer.render(() => TagManager(props))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
    const detailSplit = () => findElement<{ hidden: boolean }>(draw(), el => el.props.className === 'hmi-tagmanager__split')!.props
    try {
      table().onFilters({ ...EMPTY_TAG_FILTERS, query: 'MainSwitch' })
      table().onSelect('Ctrl.MainSwitch')
      expect(detail().interlockPicker?.active).toBe(false)

      // 进入左侧联锁选择模式：自动清空搜索词并仅保留非自身可读布尔变量，同时右侧保持可见
      detail().interlockPicker!.onStart([])
      expect(detail().interlockPicker?.active).toBe(true)
      expect(detailSplit().hidden).toBe(false)
      expect(table().interlockPick?.targetTagId).toBe('Ctrl.MainSwitch')
      expect(table().page.items.map(t => t.id)).toEqual(['Ctrl.Interlock', 'Ctrl.OtherBool'])

      // 在左侧勾选跨数据源点位，右侧同步接收已选列表
      table().interlockPick!.onToggle('Ctrl.Interlock')
      table().interlockPick!.onToggle('Ctrl.OtherBool')
      expect(detail().interlockPicker?.selectedIds).toEqual(['Ctrl.Interlock', 'Ctrl.OtherBool'])

      // 左侧搜索过滤掉所有行时，右侧仍保持可见且不丢弃已勾选结果
      table().onFilters({ ...EMPTY_TAG_FILTERS, query: '不存在' })
      expect(table().page.items).toEqual([])
      expect(detailSplit().hidden).toBe(false)

      // 退出选择模式后恢复进入前的搜索条件
      table().interlockPick!.onDone()
      expect(detail().interlockPicker?.active).toBe(false)
      expect(table().filters.query).toBe('MainSwitch')
    } finally {
      renderer.unmount()
    }
  })

  it('多页点表第 2 页进入联锁选择后退出恢复页码，且 Esc 优先关闭确认弹窗、复制恢复筛选', () => {
    const initial = managerProps().initial
    initial.tags.tags = [
      { id: 'A.Interlock', name: '安全联锁', dataType: 'bool', access: 'ro', deviceId: 'sim-1' },
      ...Array.from({ length: 25 }, (_, i) => ({
        id: `B.${String(i).padStart(2, '0')}`,
        name: `普通数值 ${i}`,
        dataType: 'float32' as const,
        access: 'ro' as const,
        deviceId: 'sim-1',
      })),
      { id: 'Z.Target', name: '第2页控制点', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
    ]
    const renderer = createHookRenderer()
    const props = { ...managerProps(), initial }
    const draw = () => renderer.render(() => TagManager(props))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
    const split = () => findElement<{ hidden: boolean }>(draw(), el => el.props.className === 'hmi-tagmanager__split')!.props
    const dialog = () => findElement<{ onKeyDown(e: unknown): void }>(draw(), el => el.type === 'dialog')!.props
    try {
      table().onPageSize(25)
      table().onPage(2)
      table().onSelect('Z.Target')
      expect(table().page.page).toBe(2)
      expect(split().hidden).toBe(false)

      // 进入联锁选择跳到第 1 页，完成选择后恢复到第 2 页且右侧保持可见
      detail().interlockPicker!.onStart([])
      expect(table().page.page).toBe(1)
      table().interlockPick!.onToggle('A.Interlock')
      table().interlockPick!.onDone()
      expect(table().page.page).toBe(2)
      expect(table().selectedId).toBe('Z.Target')
      expect(split().hidden).toBe(false)

      // 选择模式下输入临时搜索词后点「复制变量」，恢复原筛选与第 2 页且复制表单保持可见
      detail().interlockPicker!.onStart(['A.Interlock'])
      table().onFilters({ ...EMPTY_TAG_FILTERS, query: '安全联锁' })
      detail().onCopy()
      expect(table().interlockPick).toBeNull()
      expect(table().page.page).toBe(2)
      expect(table().filters.query).toBe('')
      expect(findElement<{ hidden: boolean }>(draw(), el => el.props.className === 'hmi-tagmanager__split')!.props.hidden).toBe(false)

      // 验证 Esc 先收起顶层确认弹窗（重新加载确认）再收起联锁选择模式
      findElement<TagCreateFormProps>(draw(), el => el.type === TagCreateForm)!.props.onCancel()
      detail().interlockPicker!.onStart(['A.Interlock'])
      // 制造脏草稿以便点击重新加载弹出确认框
      detail().onApply({ name: '改名后' })
      detail().interlockPicker!.onStart(['A.Interlock'])
      managerButton(draw(), '重新加载').onClick()
      expect(renderToStaticMarkup(draw())).toContain('确认重新加载磁盘版本')
      dialog().onKeyDown({ key: 'Escape', target: null, preventDefault: vi.fn(), stopPropagation: vi.fn() })
      expect(renderToStaticMarkup(draw())).not.toContain('确认重新加载磁盘版本')
      expect(detail().interlockPicker?.active).toBe(true)
      // 第二次 Esc 才退出联锁选择模式并恢复第 2 页
      dialog().onKeyDown({ key: 'Escape', target: null, preventDefault: vi.fn(), stopPropagation: vi.fn() })
      expect(detail().interlockPicker?.active).toBe(false)
      expect(table().page.page).toBe(2)
    } finally {
      renderer.unmount()
    }
  })
})
