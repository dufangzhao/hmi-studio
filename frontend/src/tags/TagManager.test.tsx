import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type {
  AdsPreviewRequest, AdsPreviewResponse, AdsSymbolsRequest, AdsSymbolsResponse, AdsTestRequest, AdsTestResponse,
  DeviceDefinition, DiagnosticsReport, ModbusCodegenRequest, ModbusCodegenResponse, ModbusPlanRequest, ModbusPlanResponse,
  TagRefsResponse, TagsJson, TagsVersion,
} from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { Tooltip } from '../components/Tooltip'
import * as selectInteraction from '../components/selectInteraction'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { applyModbusPlanToDraft, TagManager, type TagManagerProps } from './TagManager'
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
    expect(html).toContain('变量修改在保存后生效')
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

  it('复制受限写入信号时保留角色限制、许可条件与精确编号', () => {
    const renderer = createHookRenderer()
    const props = managerProps()
    const restricted = {
      ...props.initial.tags.tags[2],
      id: 'GEN.Restricted',
      name: '受限转速',
      access: 'rw' as const,
      allowWrite: true,
      writeLimits: { min: 0, max: 100 },
      minWriteRole: 'admin' as const,
      permissives: [' T02.PressureOk '],
      interlocks: ['T02.PressureOk'],
    }
    props.initial.tags.tags.push(
      restricted,
      { ...props.initial.tags.tags[1], id: ' T02.PressureOk ', name: '带空格允许' },
    )
    const draw = () => renderer.render(() => TagManager(props))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const form = createHookRenderer()
    try {
      table().onSelect('GEN.Restricted')
      table().onCopy()
      const formProps = () => findElement<TagCreateFormProps>(draw(), el => el.type === TagCreateForm)!.props
      const initialFormProps = formProps()
      const input = findElement<{ value: string; onChange: (event: { target: { value: string } }) => void }>(
        form.render(() => TagCreateForm(initialFormProps)),
        el => el.type === 'input' && Boolean(el.props.autoFocus),
      )!.props
      input.onChange({ target: { value: 'GEN.Restricted2' } })
      const updatedFormProps = formProps()
      managerButton(form.render(() => TagCreateForm(updatedFormProps)), '创建副本').onClick()
      const detail = findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
      expect(detail.tag).toMatchObject({
        id: 'GEN.Restricted2',
        access: 'rw',
        minWriteRole: 'admin',
        permissives: [' T02.PressureOk '],
        interlocks: ['T02.PressureOk'],
        writeLimits: { min: 0, max: 100 },
      })
      expect(detail.tag).not.toHaveProperty('allowWrite')
      expect(table().draftCount).toBe(6)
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

async function flushAsync() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function propsWithoutScreen(): TagManagerProps {
  return { ...managerProps(), draftScreen: undefined }
}

describe('变量表批量删除', () => {
  function mountBatch(initial: TagManagerProps = managerProps()) {
    const renderer = createHookRenderer()
    const props = initial
    const validate = vi.fn<(catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>>(
      (catalog, signal) => props.validate(catalog, signal),
    )
    const getRefs = vi.fn<(id: string, signal?: AbortSignal) => Promise<TagRefsResponse>>(
      (id, signal) => props.getRefs(id, signal),
    )
    const onSave = vi.fn(props.onSave)
    const draw = () => renderer.render(() => TagManager({ ...props, validate, getRefs, onSave }))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
    const button = (name: string) => managerButton(draw(), name)
    return { renderer, props, draw, table, detail, button, validate, getRefs, onSave }
  }

  it('支持跨页勾选，切换筛选会剔除隐藏项，并与联锁挑选模式互斥', () => {
    const initial = propsWithoutScreen()
    initial.initial.tags.tags = [
      ...Array.from({ length: 27 }, (_, i) => ({
        id: `B.${String(i).padStart(2, '0')}`, name: `普通数值 ${i}`, dataType: 'float32' as const,
        access: 'ro' as const, deviceId: 'sim-1',
      })),
      { id: 'Ctrl.Target', name: '控制目标', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
      { id: 'Ctrl.Gate', name: '联锁门', dataType: 'bool', access: 'ro', deviceId: 'sim-1' },
    ]
    const { renderer, draw, table, detail } = mountBatch(initial)
    try {
      table().onPageSize(25)
      table().onPage(1)
      draw()
      table().onBatchToggle!('B.00')
      table().onPage(2)
      draw()
      expect(table().page.page).toBe(2)
      expect([...table().batchSelectedIds!]).toEqual(['B.00'])
      table().onBatchToggle!('Ctrl.Gate')
      draw()
      expect(renderToStaticMarkup(draw())).toContain('已选 2')

      // 搜索隐藏 B.00 后只保留仍可见的 Ctrl.Gate
      table().onFilters({ ...EMPTY_TAG_FILTERS, query: 'Ctrl.Gate' })
      draw()
      expect(table().page.items.map((tag) => tag.id)).toEqual(['Ctrl.Gate'])
      expect([...table().batchSelectedIds!]).toEqual(['Ctrl.Gate'])
      expect(renderToStaticMarkup(draw())).toContain('已选 1')

      // 清空选择
      table().onBatchClear!()
      draw()
      expect(table().batchSelectedIds!.size).toBe(0)

      // 进入联锁挑选模式会清空并隐藏批量勾选，退出后保持空
      table().onFilters(EMPTY_TAG_FILTERS)
      draw()
      table().onBatchToggle!('Ctrl.Gate')
      table().onSelect('Ctrl.Target')
      draw()
      detail().interlockPicker!.onStart([])
      draw()
      expect(table().interlockPick?.targetTagId).toBe('Ctrl.Target')
      expect(table().batchSelectedIds).toBeUndefined()
      expect(renderToStaticMarkup(draw())).not.toContain('批量删除')
      expect(renderToStaticMarkup(draw())).toContain('选择联锁 Ctrl.Gate')
      table().interlockPick!.onDone()
      draw()
      expect(table().batchSelectedIds!.size).toBe(0)
    } finally {
      renderer.unmount()
    }
  })

  it('二次确认后只从草稿删除，不自动保存；保存仍走原确认流程', async () => {
    const { renderer, props, draw, table, button, validate, onSave } = mountBatch()
    try {
      table().onBatchToggle!('GEN.Speed')
      table().onBatchToggle!('T02.PressureOk')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      const html = renderToStaticMarkup(draw())
      expect(html).toContain('确认批量删除变量')
      expect(html).toContain('GEN.Speed')
      expect(html).toContain('T02.PressureOk')
      expect(html).toContain('不会自动保存')
      expect(table().tags).toHaveLength(3)
      expect(onSave).not.toHaveBeenCalled()

      button('取消').onClick()
      expect(renderToStaticMarkup(draw())).not.toContain('确认批量删除变量')
      expect(table().tags).toHaveLength(3)

      table().onBatchDelete!()
      await flushAsync()
      expect(validate).toHaveBeenCalledTimes(2)
      expect(validate.mock.calls[1][0].tags.map((tag) => tag.id)).toEqual(['T02.Temp1'])
      button('确认删除 2 个变量').onClick()
      await flushAsync()
      expect(table().tags.map((tag) => tag.id)).toEqual(['T02.Temp1'])
      expect(table().batchSelectedIds!.size).toBe(0)
      expect(onSave).not.toHaveBeenCalled()
      expect(renderToStaticMarkup(draw())).toContain('已从草稿删除 2 个变量')
      expect(renderToStaticMarkup(draw())).toContain('未保存 · 2 项')

      button('保存…').onClick()
      await flushAsync()
      expect(renderToStaticMarkup(draw())).toContain('保存确认')
      button('确认保存完整点表').onClick()
      await flushAsync()
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(onSave.mock.calls[0][0].tags.map((tag: { id: string }) => tag.id)).toEqual(['T02.Temp1'])
      expect(props.initial.tags.tags).toHaveLength(3)
    } finally {
      renderer.unmount()
    }
  })

  it('保护当前画面草稿、磁盘画面引用以及其余变量的许可/联锁与心跳依赖', async () => {
    const initial = managerProps()
    const heartbeatDevice: DeviceDefinition = {
      id: 'meter-mb-1', protocol: 'modbus-tcp', enabled: true,
      modbus: { host: '127.0.0.1', port: 502, unitId: 1, heartbeat: { tagId: 'GEN.Speed', timeoutMs: 3000 } },
    }
    initial.initial.tags.devices = initial.initial.tags.devices.map((device) =>
      device.id === 'meter-mb-1' ? heartbeatDevice : device)
    initial.initial.tags.tags = [
      ...initial.initial.tags.tags,
      {
        id: 'Ctrl.Use', name: '控制', dataType: 'bool', access: 'rw', deviceId: 'sim-1',
        permissives: ['T02.PressureOk'], interlocks: ['GEN.Speed'],
      },
      { id: ' T02.PressureOk ', name: '带空格编号', dataType: 'bool', access: 'ro', deviceId: 'sim-1' },
      { id: 'Z.Free', name: '无引用变量', dataType: 'float32', access: 'ro', deviceId: 'sim-1' },
    ]
    const { renderer, draw, table, button, getRefs, validate, onSave } = mountBatch(initial)
    const text = () => renderToStaticMarkup(draw())
    try {
      // 当前画面草稿引用 T02.Temp1：不读取磁盘引用也不进入确认
      table().onBatchToggle!('T02.Temp1')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('当前画面引用')
      expect(text()).not.toContain('确认批量删除变量')
      expect(getRefs).not.toHaveBeenCalled()
      expect(validate).not.toHaveBeenCalled()

      // 磁盘画面引用
      getRefs.mockImplementation(async (id: string) => id === 'Z.Free'
        ? {
            tagId: id, alarmConfigured: false, alarmEnabled: false,
            nodeRefs: [{ screenId: 'main', screenTitle: '主画面', nodeId: 'n1', widgetId: 'numeric-box', label: '转速', slotKey: 'value' }],
          }
        : { tagId: id, alarmConfigured: false, alarmEnabled: false, nodeRefs: [] })
      table().onBatchClear!()
      table().onBatchToggle!('Z.Free')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('仍被画面引用')
      expect(text()).not.toContain('确认批量删除变量')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()

      // 许可条件引用（按精确原始编号）
      table().onBatchClear!()
      table().onBatchToggle!('T02.PressureOk')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('许可条件仍引用 T02.PressureOk')
      expect(text()).not.toContain('确认批量删除变量')

      // 带空格的同形编号是另一个变量，不应被误拦截
      getRefs.mockImplementation(async (id: string) => ({ tagId: id, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }))
      table().onBatchClear!()
      table().onBatchToggle!(' T02.PressureOk ')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('确认批量删除变量')
      button('取消').onClick()

      // 联锁与心跳依赖同时保护 GEN.Speed
      table().onBatchClear!()
      table().onBatchToggle!('GEN.Speed')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('联锁仍引用 GEN.Speed')
      expect(text()).toContain('心跳变量仍引用 GEN.Speed')
      expect(text()).not.toContain('确认批量删除变量')
    } finally {
      renderer.unmount()
    }
  })

  it('读取引用失败、服务端校验失败或确认期间变化都不会删除', async () => {
    const initial = propsWithoutScreen()
    const { renderer, draw, table, button, getRefs, validate, onSave } = mountBatch(initial)
    const text = () => renderToStaticMarkup(draw())
    try {
      // 读取失败不能删
      getRefs.mockRejectedValueOnce(new Error('network down'))
      table().onBatchToggle!('GEN.Speed')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('无法读取画面引用，已阻止批量删除')
      expect(text()).not.toContain('确认批量删除变量')
      expect(validate).not.toHaveBeenCalled()

      // 服务端批量校验失败不能删
      getRefs.mockResolvedValue({ tagId: 'GEN.Speed', nodeRefs: [], alarmConfigured: false, alarmEnabled: false })
      validate.mockResolvedValueOnce({
        valid: false, errorCount: 1, warningCount: 0,
        diagnostics: [{ code: 'HMI006', severity: 'error', message: '删除后引用缺失', file: 'tags.json', path: '/tags/0' }],
      })
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('批量删除未通过校验，未删除任何变量')
      expect(text()).toContain('删除后引用缺失')
      expect(text()).not.toContain('确认批量删除变量')

      // 确认期间点表变化：取消确认，不删除
      table().onBatchDelete!()
      await flushAsync()
      expect(text()).toContain('确认批量删除变量')
      table().onSelect('T02.Temp1')
      draw()
      findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props.onApply({ name: '确认期间改名' })
      draw()
      expect(text()).not.toContain('确认批量删除变量')
      expect(table().tags.map((tag) => tag.id)).toEqual(['T02.Temp1', 'T02.PressureOk', 'GEN.Speed'])
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      renderer.unmount()
    }
  })

  it('确认复核期间引用变化或画面草稿变化时会中止删除', async () => {
    let releaseConfirmRefs!: (value: TagRefsResponse) => void
    let calls = 0
    const getRefs = vi.fn(async (id: string): Promise<TagRefsResponse> => {
      calls += 1
      if (id === 'GEN.Speed' && calls > 1) {
        return new Promise<TagRefsResponse>((resolve) => { releaseConfirmRefs = resolve })
      }
      return { tagId: id, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }
    })
    const renderer = createHookRenderer()
    const props = propsWithoutScreen()
    const validate = vi.fn<(catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>>(
      (catalog, signal) => props.validate(catalog, signal),
    )
    const onSave = vi.fn(props.onSave)
    const draw = () => renderer.render(() => TagManager({ ...props, getRefs, validate, onSave }))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    try {
      table().onBatchToggle!('GEN.Speed')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      expect(renderToStaticMarkup(draw())).toContain('确认批量删除变量')
      managerButton(draw(), '确认删除 1 个变量').onClick()
      await flushAsync()
      // 确认复核读取引用期间草稿变化
      table().onSelect('T02.Temp1')
      draw()
      findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props.onApply({ name: '复核期间改名' })
      draw()
      releaseConfirmRefs({ tagId: 'GEN.Speed', nodeRefs: [], alarmConfigured: false, alarmEnabled: false })
      await flushAsync()
      expect(renderToStaticMarkup(draw())).not.toContain('确认批量删除变量')
      expect(renderToStaticMarkup(draw())).toContain('确认期间点表或画面草稿有变化')
      expect(table().tags.some((tag) => tag.id === 'GEN.Speed')).toBe(true)
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      renderer.unmount()
    }
  })

  it('批量引用查询保持有界并发', async () => {
    const props = propsWithoutScreen()
    props.initial.tags.tags = Array.from({ length: 12 }, (_, i) => ({
      id: `B.${String(i).padStart(2, '0')}`, name: `批量 ${i}`, dataType: 'float32' as const,
      access: 'ro' as const, deviceId: 'sim-1',
    }))
    let active = 0
    let peak = 0
    const getRefs = vi.fn(async (id: string) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active -= 1
      return { tagId: id, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }
    })
    const renderer = createHookRenderer()
    const draw = () => renderer.render(() => TagManager({ ...props, getRefs }))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    try {
      table().onBatchTogglePage!(table().page.items.map((tag) => tag.id), true)
      draw()
      await table().onBatchDelete!()
      expect(peak).toBeLessThanOrEqual(4)
      expect(peak).toBeGreaterThan(1)
      expect(renderToStaticMarkup(draw())).toContain('确认批量删除变量')
      expect(renderToStaticMarkup(draw())).toContain('确认删除 12 个变量')
    } finally {
      renderer.unmount()
    }
  })
})

describe('删除数据源立即保存', () => {
  function mountDelete(initial: TagManagerProps = managerProps()) {
    const renderer = createHookRenderer()
    const props = initial
    const validate = vi.fn<(catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>>(
      (catalog, signal) => props.validate(catalog, signal),
    )
    const getRefs = vi.fn<(id: string, signal?: AbortSignal) => Promise<TagRefsResponse>>(
      (id, signal) => props.getRefs(id, signal),
    )
    const onSave = vi.fn<(catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>>(
      async (catalog) => ({ etag: '"saved"', tags: { ...catalog, values: {} } }),
    )
    const draw = () => renderer.render(() => TagManager({ ...props, validate, getRefs, onSave }))
    const view = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)!.props
    const text = () => renderToStaticMarkup(draw())
    const button = (name: string) => managerButton(draw(), name)
    const openDevices = () => {
      button('数据源').onClick()
      draw()
    }
    const selectDevice = (id: string) => {
      view().onSelect(id)
      draw()
    }
    const deleteDevice = (id: string) => {
      selectDevice(id)
      view().onDelete()
      draw()
    }
    const confirmDelete = async () => {
      button('确认删除').onClick()
      await flushAsync()
      draw()
    }
    return {
      renderer, props, draw, view, table, detail, text, button, openDevices, selectDevice, deleteDevice, confirmDelete,
      validate, getRefs, onSave,
    }
  }

  it('拒绝同时删除旧工程里两个同编号数据源', () => {
    const props = managerProps()
    const list = props.initial.tags.devices
    list.push({ ...list.find(d => d.id === 'meter-mb-1')! })
    const { renderer, openDevices, deleteDevice, text, validate, onSave } = mountDelete(props)
    try {
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('无法唯一确定数据源')
      expect(text()).not.toContain('确认删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
    } finally {
      renderer.unmount()
    }
  })

  it('确认后立即校验并保存，成功立即消失并可按正常新建流程复用同号', async () => {
    const { renderer, props, draw, view, text, openDevices, deleteDevice, confirmDelete, validate, getRefs, onSave } = mountDelete()
    try {
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('确认删除数据源')
      expect(text()).toContain('将立即保存并即时生效')
      expect(text()).not.toContain('保存后才会影响工程')
      await confirmDelete()

      expect(getRefs).not.toHaveBeenCalled()
      expect(validate).toHaveBeenCalledTimes(1)
      const payload = validate.mock.calls[0][0]
      expect(payload.devices.map(device => device.id)).toEqual(['sim-1', 'plc-s7-1'])
      expect(payload.tags).toEqual(props.initial.tags.tags)
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(onSave.mock.calls[0][0]).toEqual(payload)
      expect(onSave.mock.calls[0][1]).toBe(props.initial.etag)
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
      expect(view().selectedId).toBeNull()
      expect(text()).toContain('已删除并即时生效')
      expect(text()).toContain('2 个数据源')

      // 同号按正常新建流程校验并保存，沿用删除成功后的新版本。
      view().onAdd()
      const created = { id: 'meter-mb-1', protocol: 'simulator' as const, enabled: false, pollIntervalMs: 500 }
      await view().onCreate(created)
      draw()
      expect(validate).toHaveBeenCalledTimes(2)
      expect(onSave).toHaveBeenCalledTimes(2)
      expect(onSave.mock.calls[1][1]).toBe('"saved"')
      expect(onSave.mock.calls[1][0].devices.filter(device => device.id === 'meter-mb-1')).toEqual([created])
      expect(view().devices.filter(device => device.id === 'meter-mb-1')).toEqual([created])
      expect(view().selectedId).toBe('meter-mb-1')
    } finally {
      renderer.unmount()
    }
  })

  it('草稿已删除所属变量时说明同时删除数量并即时生效，仅提交目标源和这些变量', async () => {
    const props = managerProps()
    props.initial.tags.tags.push(
      { id: 'MB.Old1', name: '旧变量1', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1' },
      { id: 'MB.Old2', name: '旧变量2', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1' },
    )
    const { renderer, draw, view, table, detail, text, button, openDevices, deleteDevice, confirmDelete, validate, getRefs, onSave } = mountDelete(props)
    try {
      table().onBatchToggle!('MB.Old1')
      table().onBatchToggle!('MB.Old2')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      button('确认删除 2 个变量').onClick()
      await flushAsync()
      draw()
      expect(table().tags.some(tag => tag.id === 'MB.Old1')).toBe(false)

      // 其他未保存草稿修改不能随删除数据源一起提交，但成功后必须保留。
      table().onSelect('T02.Temp1')
      draw()
      detail().onApply({ name: '改名油温' })
      draw()
      validate.mockClear()
      getRefs.mockClear()
      onSave.mockClear()

      openDevices()
      deleteDevice('meter-mb-1')
      const confirmText = text()
      expect(confirmText).toContain('确认删除数据源')
      expect(confirmText).toContain('同时删除草稿中已删除的 2 个变量')
      expect(confirmText).toContain('MB.Old1')
      expect(confirmText).toContain('MB.Old2')
      expect(confirmText).toContain('立即保存并即时生效')
      await confirmDelete()

      expect(getRefs.mock.calls.map(call => call[0]).sort()).toEqual(['MB.Old1', 'MB.Old2'])
      expect(validate).toHaveBeenCalledTimes(1)
      const payload = validate.mock.calls[0][0]
      expect(payload.devices.map(device => device.id)).toEqual(['sim-1', 'plc-s7-1'])
      expect(payload.tags.map(tag => tag.id)).toEqual(['T02.Temp1', 'T02.PressureOk', 'GEN.Speed'])
      expect(payload.tags.find(tag => tag.id === 'T02.Temp1')?.name).toBe('T02 上层油温')
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(onSave.mock.calls[0][0]).toEqual(payload)
      expect(onSave.mock.calls[0][1]).toBe(props.initial.etag)

      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
      expect(view().tags.find(tag => tag.id === 'T02.Temp1')?.name).toBe('改名油温')
      expect(view().tags.some(tag => tag.id === 'MB.Old1' || tag.id === 'MB.Old2')).toBe(false)
      expect(text()).toContain('已删除并即时生效')
      expect(text()).toContain('同时删除 2 个变量')
      expect(text()).toContain('未保存 · 1 项')

      // 后续完整保存仍使用删除响应后的版本，并带上保留的无关草稿修改。
      button('保存…').onClick()
      await flushAsync()
      button('确认保存完整点表').onClick()
      await flushAsync()
      draw()
      expect(onSave).toHaveBeenCalledTimes(2)
      expect(onSave.mock.calls[1][1]).toBe('"saved"')
      expect(onSave.mock.calls[1][0].tags.find(tag => tag.id === 'T02.Temp1')?.name).toBe('改名油温')
      expect(onSave.mock.calls[1][0].devices.some(device => device.id === 'meter-mb-1')).toBe(false)
      expect(onSave.mock.calls[1][0].tags.some(tag => tag.id === 'MB.Old1' || tag.id === 'MB.Old2')).toBe(false)
    } finally {
      renderer.unmount()
    }
  })

  it('草稿仍有变量属于该数据源时继续禁止删除', async () => {
    const props = managerProps()
    props.initial.tags.tags.push(
      { id: 'MB.Old', name: '旧变量', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1' },
    )
    const { renderer, draw, view, text, openDevices, deleteDevice, validate, getRefs, onSave } = mountDelete(props)
    try {
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('被 1 个变量引用，不能删除')
      expect(text()).not.toContain('确认删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(getRefs).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
    } finally {
      renderer.unmount()
    }
  })

  it('草稿新增的变量仍属于该数据源时同样禁止删除', async () => {
    const { renderer, draw, view, table, text, openDevices, deleteDevice, validate, onSave } = mountDelete()
    try {
      table().onAdd()
      draw()
      const created = {
        id: 'MB.Draft', name: '草稿变量', dataType: 'float32' as const, access: 'ro' as const, deviceId: 'meter-mb-1',
      }
      findElement<TagCreateFormProps>(draw(), el => el.type === TagCreateForm)!.props.onCreate(created)
      draw()
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('被 1 个变量引用，不能删除')
      expect(text()).not.toContain('确认删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
    } finally {
      renderer.unmount()
    }
  })

  it('已保存变量改绑但未保存时要求先保存，保存后可按正常流程删除数据源', async () => {
    const props = managerProps()
    props.initial.tags.tags.push(
      { id: 'MB.Old', name: '旧变量', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1' },
    )
    const {
      renderer, draw, view, table, detail, text, button, openDevices, deleteDevice, confirmDelete, validate, onSave,
    } = mountDelete(props)
    try {
      table().onSelect('MB.Old')
      draw()
      detail().onApply({ deviceId: 'sim-1' })
      draw()
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('已改绑到其他数据源但尚未保存')
      expect(text()).toContain('请先保存')
      expect(text()).not.toContain('确认删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()

      button('保存…').onClick()
      await flushAsync()
      button('确认保存完整点表').onClick()
      await flushAsync()
      draw()
      expect(onSave).toHaveBeenCalledTimes(1)
      expect(onSave.mock.calls[0][0].tags.find(tag => tag.id === 'MB.Old')?.deviceId).toBe('sim-1')

      deleteDevice('meter-mb-1')
      expect(text()).toContain('确认删除数据源')
      expect(text()).toContain('将立即保存并即时生效')
      await confirmDelete()
      expect(onSave).toHaveBeenCalledTimes(2)
      expect(onSave.mock.calls[1][1]).toBe('"saved"')
      expect(onSave.mock.calls[1][0].devices.some(device => device.id === 'meter-mb-1')).toBe(false)
      expect(onSave.mock.calls[1][0].tags.find(tag => tag.id === 'MB.Old')?.deviceId).toBe('sim-1')
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
    } finally {
      renderer.unmount()
    }
  })

  it('画面引用、草稿画面引用或读取失败时阻止删除并原样保留', async () => {
    const props = managerProps()
    props.initial.tags.tags.push(
      { id: 'MB.Old', name: '旧变量', dataType: 'float32', access: 'ro', deviceId: 'meter-mb-1' },
    )
    const {
      renderer, draw, view, table, text, button, openDevices, deleteDevice, confirmDelete, validate, getRefs, onSave,
    } = mountDelete(props)
    try {
      table().onBatchToggle!('MB.Old')
      draw()
      table().onBatchDelete!()
      await flushAsync()
      button('确认删除 1 个变量').onClick()
      await flushAsync()
      draw()
      expect(table().tags.some(tag => tag.id === 'MB.Old')).toBe(false)
      validate.mockClear()
      getRefs.mockClear()
      onSave.mockClear()

      getRefs.mockImplementation(async (id) => id === 'MB.Old'
        ? {
            tagId: id, alarmConfigured: false, alarmEnabled: false,
            nodeRefs: [{ screenId: 'main', screenTitle: '主画面', nodeId: 'n1', widgetId: 'numeric-box', label: '旧变量', slotKey: 'value' }],
          }
        : { tagId: id, alarmConfigured: false, alarmEnabled: false, nodeRefs: [] })
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('同时删除草稿中已删除的 1 个变量')
      await confirmDelete()
      expect(text()).toContain('仍被画面引用')
      expect(text()).toContain('未删除')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)

      getRefs.mockRejectedValueOnce(new Error('network down'))
      deleteDevice('meter-mb-1')
      await confirmDelete()
      expect(text()).toContain('无法读取画面引用，已阻止删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)

      getRefs.mockResolvedValue({ tagId: 'MB.Old', alarmConfigured: false, alarmEnabled: false, nodeRefs: [] })
      props.draftScreen = {
        ...props.draftScreen!,
        nodes: [
          ...props.draftScreen!.nodes,
          { ...props.draftScreen!.nodes[0], id: 'n-old', tagBindings: { value: 'MB.Old' } },
        ],
      }
      deleteDevice('meter-mb-1')
      await confirmDelete()
      expect(text()).toContain('当前画面引用')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
    } finally {
      renderer.unmount()
    }
  })

  it('剩余变量联锁引用已删变量时阻止删除，目标数据源自身心跳随源删除不误拦', async () => {
    const props = managerProps()
    props.initial.tags.devices = [
      { id: 'sim-1', protocol: 'simulator', enabled: true, pollIntervalMs: 500 },
      {
        id: 'meter-mb-1', protocol: 'modbus-tcp', enabled: false, pollIntervalMs: 1000,
        modbus: { host: '192.168.1.20', port: 502, unitId: 1 },
      },
    ]
    props.initial.tags.tags = [
      { id: 'MB.Old', name: '旧联锁', dataType: 'bool', access: 'ro', deviceId: 'meter-mb-1' },
      { id: 'Cmd', name: '命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1', interlocks: ['MB.Old'] },
    ]
    const first = mountDelete(props)
    try {
      first.button('导入变量').onClick()
      const wizard = findElement<TagImportWizardProps>(first.draw(), el => el.type === TagImportWizard)!.props
      const candidate = structuredClone(wizard.catalog)
      candidate.tags = candidate.tags.filter(tag => tag.id !== 'MB.Old')
      wizard.onApply(candidate)
      first.draw()
      first.openDevices()
      first.deleteDevice('meter-mb-1')
      expect(first.text()).toContain('确认删除数据源')
      await first.confirmDelete()
      expect(first.text()).toContain('联锁仍引用 MB.Old')
      expect(first.validate).not.toHaveBeenCalled()
      expect(first.onSave).not.toHaveBeenCalled()
      expect(first.view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
    } finally {
      first.renderer.unmount()
    }

    const heartbeatProps = managerProps()
    heartbeatProps.initial.tags.devices = [
      { id: 'sim-1', protocol: 'simulator', enabled: true, pollIntervalMs: 500 },
      {
        id: 'meter-mb-1', protocol: 'modbus-tcp', enabled: true, pollIntervalMs: 1000,
        modbus: { host: '192.168.1.20', port: 502, unitId: 1, heartbeat: { tagId: 'MB.HB', timeoutMs: 3000 } },
      },
    ]
    heartbeatProps.initial.tags.tags = [
      { id: 'MB.HB', name: '心跳', dataType: 'bool', access: 'ro', deviceId: 'meter-mb-1' },
    ]
    const second = mountDelete(heartbeatProps)
    try {
      second.button('导入变量').onClick()
      const wizard = findElement<TagImportWizardProps>(second.draw(), el => el.type === TagImportWizard)!.props
      const candidate = structuredClone(wizard.catalog)
      candidate.tags = []
      wizard.onApply(candidate)
      second.draw()
      second.openDevices()
      second.deleteDevice('meter-mb-1')
      expect(second.text()).toContain('同时删除草稿中已删除的 1 个变量')
      await second.confirmDelete()
      expect(second.validate).toHaveBeenCalledTimes(1)
      expect(second.onSave).toHaveBeenCalledTimes(1)
      expect(second.onSave.mock.calls[0][0].devices.map(device => device.id)).toEqual(['sim-1'])
      expect(second.onSave.mock.calls[0][0].tags).toEqual([])
      expect(second.view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
    } finally {
      second.renderer.unmount()
    }
  })

  it('服务端校验失败、版本冲突或保存失败时数据源和草稿原样保留', async () => {
    const { renderer, props, view, text, openDevices, deleteDevice, confirmDelete, validate, onSave } = mountDelete()
    try {
      openDevices()
      deleteDevice('meter-mb-1')
      validate.mockResolvedValueOnce({
        valid: false, errorCount: 1, warningCount: 0,
        diagnostics: [{ code: 'HMI006', severity: 'error', message: '设备仍被画面引用。', file: 'tags.json', path: '/tags' }],
      })
      await confirmDelete()
      expect(text()).toContain('未删除，校验未通过')
      expect(text()).toContain('仍被画面引用')
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
      expect(text()).toContain('3 个数据源')

      onSave.mockRejectedValueOnce(new HmiApiError(409, { code: 'REVISION_CONFLICT' }))
      deleteDevice('meter-mb-1')
      await confirmDelete()
      expect(text()).toContain('本地草稿已保留')
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
      expect(text()).toContain('3 个数据源')

      onSave.mockRejectedValueOnce(new Error('disk full'))
      deleteDevice('meter-mb-1')
      await confirmDelete()
      expect(text()).toContain('失败，草稿和工程保持原样')
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)

      deleteDevice('meter-mb-1')
      await confirmDelete()
      expect(onSave).toHaveBeenLastCalledWith(expect.any(Object), props.initial.etag, expect.any(AbortSignal))
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
    } finally {
      renderer.unmount()
    }
  })

  it('异步保存期间的新草稿修改不被迟到响应覆盖，并沿用新版本', async () => {
    const { renderer, draw, view, text, button, openDevices, deleteDevice, validate, onSave } = mountDelete()
    try {
      let finish!: (value: TagsVersion) => void
      onSave.mockImplementationOnce(() => new Promise<TagsVersion>(resolve => { finish = resolve }))
      openDevices()
      deleteDevice('meter-mb-1')
      button('确认删除').onClick()
      await flushAsync()
      expect(validate).toHaveBeenCalledTimes(1)
      expect(onSave).toHaveBeenCalledTimes(1)
      const savedPayload = onSave.mock.calls[0][0]

      view().onApply({ ...view().devices[0], pollIntervalMs: 777 })
      draw()
      finish({ etag: '"after-delete"', tags: { ...savedPayload, values: {} } })
      await flushAsync()
      draw()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(false)
      expect(view().devices.find(device => device.id === 'sim-1')?.pollIntervalMs).toBe(777)
      expect(text()).toContain('未保存 · 1 项')

      button('保存…').onClick()
      await flushAsync()
      button('确认保存完整点表').onClick()
      await flushAsync()
      draw()
      expect(onSave).toHaveBeenCalledTimes(2)
      expect(onSave.mock.calls[1][1]).toBe('"after-delete"')
      expect(onSave.mock.calls[1][0].devices.find(device => device.id === 'sim-1')?.pollIntervalMs).toBe(777)
      expect(onSave.mock.calls[1][0].devices.some(device => device.id === 'meter-mb-1')).toBe(false)
    } finally {
      renderer.unmount()
    }
  })

  it('最后一个数据源可删除，清空时仍调用现有后端校验；校验拒绝时原样保留', async () => {
    const props = propsWithoutScreen()
    props.initial = managerProps().initial
    props.initial.tags.devices = [{ id: 'only-1', protocol: 'simulator', enabled: true, pollIntervalMs: 500 }]
    props.initial.tags.tags = []
    const first = mountDelete(props)
    try {
      first.openDevices()
      first.deleteDevice('only-1')
      expect(first.text()).toContain('确认删除数据源')
      await first.confirmDelete()
      expect(first.validate).toHaveBeenCalledTimes(1)
      expect(first.validate.mock.calls[0][0]).toEqual({ schemaVersion: '1.0', devices: [], tags: [] })
      expect(first.onSave).toHaveBeenCalledTimes(1)
      expect(first.onSave.mock.calls[0][0]).toEqual({ schemaVersion: '1.0', devices: [], tags: [] })
      expect(first.view().devices).toEqual([])
      expect(first.text()).toContain('0 个数据源')

      first.view().onAdd()
      const created = { id: 'only-1', protocol: 'simulator' as const, enabled: false, pollIntervalMs: 500 }
      await first.view().onCreate(created)
      expect(first.onSave).toHaveBeenCalledTimes(2)
      expect(first.onSave.mock.calls[1][1]).toBe('"saved"')
    } finally {
      first.renderer.unmount()
    }

    const rejectedProps = propsWithoutScreen()
    rejectedProps.initial = managerProps().initial
    rejectedProps.initial.tags.devices = [{ id: 'only-1', protocol: 'simulator', enabled: true, pollIntervalMs: 500 }]
    rejectedProps.initial.tags.tags = []
    const second = mountDelete(rejectedProps)
    try {
      second.validate.mockResolvedValueOnce({
        valid: false, errorCount: 1, warningCount: 0,
        diagnostics: [{ code: 'HMI001', severity: 'error', message: '工程至少需要保留一个数据源。', file: 'tags.json', path: '/devices' }],
      })
      second.openDevices()
      second.deleteDevice('only-1')
      await second.confirmDelete()
      expect(second.onSave).not.toHaveBeenCalled()
      expect(second.view().devices).toEqual(rejectedProps.initial.tags.devices)
      expect(second.text()).toContain('未删除，校验未通过')
      expect(second.text()).toContain('工程至少需要保留一个数据源')
    } finally {
      second.renderer.unmount()
    }
  })

  it('取消删除确认不会调用校验或保存', () => {
    const { renderer, view, text, button, openDevices, deleteDevice, validate, onSave } = mountDelete()
    try {
      openDevices()
      deleteDevice('meter-mb-1')
      expect(text()).toContain('确认删除数据源')
      button('取消').onClick()
      expect(text()).not.toContain('确认删除数据源')
      expect(validate).not.toHaveBeenCalled()
      expect(onSave).not.toHaveBeenCalled()
      expect(view().devices.some(device => device.id === 'meter-mb-1')).toBe(true)
    } finally {
      renderer.unmount()
    }
  })
})

describe('从控件直达命令策略 initialTagId', () => {
  it('按原始编号精确匹配，跳到对应页并选中右侧变量属性', () => {
    const base = propsWithoutScreen()
    base.initial.tags.tags = [
      ...Array.from({ length: 55 }, (_, i) => ({
        id: `B.${String(i).padStart(2, '0')}`, name: `普通 ${i}`, dataType: 'float32' as const,
        access: 'ro' as const, deviceId: 'sim-1',
      })),
      { id: 'Ctrl.Write', name: '控制命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
      { id: 'Ctrl.Padded ', name: '带空格命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
    ]
    const renderer = createHookRenderer()
    const props = { ...base, initialTagId: 'Ctrl.Write' }
    const draw = () => renderer.render(() => TagManager(props))
    const table = () => findElement<TagSignalTableProps>(draw(), el => el.type === TagSignalTable)!.props
    const detail = () => findElement<TagSignalDetailProps>(draw(), el => el.type === TagSignalDetail)?.props
    const split = () => findElement<{ hidden: boolean }>(draw(), el => el.props.className === 'hmi-tagmanager__split')!.props
    try {
      draw()
      expect(table().selectedId).toBe('Ctrl.Write')
      expect(table().page.page).toBe(2)
      expect(table().page.items.some((tag) => tag.id === 'Ctrl.Write')).toBe(true)
      expect(detail()?.tag.id).toBe('Ctrl.Write')
      expect(split().hidden).toBe(false)
      expect(renderToStaticMarkup(draw())).toContain('受控写入策略')
    } finally {
      renderer.unmount()
    }

    // 非精确匹配（大小写不同）不选中任何变量
    const renderer2 = createHookRenderer()
    const props2 = { ...base, initialTagId: 'ctrl.write' }
    try {
      const tree = renderer2.render(() => TagManager(props2))
      const tableProps = findElement<TagSignalTableProps>(tree, el => el.type === TagSignalTable)!.props
      expect(tableProps.selectedId).toBeNull()
      expect(tableProps.page.page).toBe(1)
      expect(renderToStaticMarkup(tree)).toContain('选择变量后可查看读数和配置。')
    } finally {
      renderer2.unmount()
    }

    // 精确匹配带空格的原始编号
    const renderer3 = createHookRenderer()
    const props3 = { ...base, initialTagId: 'Ctrl.Padded ' }
    try {
      const tree = renderer3.render(() => TagManager(props3))
      const tableProps = findElement<TagSignalTableProps>(tree, el => el.type === TagSignalTable)!.props
      expect(tableProps.selectedId).toBe('Ctrl.Padded ')
      expect(tableProps.page.page).toBe(2)
      expect(findElement<TagSignalDetailProps>(tree, el => el.type === TagSignalDetail)?.props.tag.id).toBe('Ctrl.Padded ')
    } finally {
      renderer3.unmount()
    }
  })

  it('尽量定位并高亮右侧受控写入策略区域', () => {
    const props = propsWithoutScreen()
    props.initial.tags.tags = [
      { id: 'Ctrl.Write', name: '控制命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1' },
    ]
    const renderer = createHookRenderer()
    const baseProps = { ...props, initialTagId: 'Ctrl.Write' }
    const section = {
      attributes: new Map<string, string>(),
      setAttribute(name: string, value: string) { this.attributes.set(name, value) },
      querySelector(selector: string) {
        return selector === '.hmi-section-title' ? { textContent: '受控写入策略' } : null
      },
      scrollIntoView: vi.fn(),
    }
    const detail = {
      querySelectorAll(selector: string) {
        return selector === '.hmi-tagmanager__section' ? [section] : []
      },
    }
    const dialog = {
      open: false,
      setAttribute() {},
      querySelector: () => detail,
    }
    vi.stubGlobal('document', {
      activeElement: null,
      addEventListener() {},
      removeEventListener() {},
    })
    try {
      const tree = renderer.render(() => TagManager(baseProps), (rendered) => {
        const dialogEl = findElement<{ ref: { current: unknown } }>(rendered, el => el.type === 'dialog')!
        ;(dialogEl as unknown as { ref: { current: unknown } }).ref.current = dialog
      })
      expect(tree).toBeDefined()
      expect(section.attributes.get('data-locate')).toBe('write-policy')
      expect(section.scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
    } finally {
      renderer.unmount()
      vi.unstubAllGlobals()
    }
  })
})
