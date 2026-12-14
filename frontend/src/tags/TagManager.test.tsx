import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { TagRefsResponse, TagsVersion } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { TagManager } from './TagManager'
import { TagDeviceView, type TagDeviceViewProps } from './TagDeviceView'
import { TagSignalDetail, type TagSignalDetailProps } from './TagSignalDetail'
import { TagSignalTable, type TagSignalTableProps } from './TagSignalTable'
import { catalogFromVersion, toTagsJson } from './tagDraft'
import { managerProps } from './tagFixtures'
import { screenReferencesForTag } from './tagRefs'
import { TagImportWizard, type TagImportWizardProps } from './import'
import { TagTwinCatExport, type TagTwinCatExportProps } from './TagTwinCatExport'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

function managerButton(tree: ReturnType<typeof TagManager>, name: string) {
  return findElement<{ disabled?: boolean; onClick: () => void }>(tree, el =>
    el.type === 'button' && [el.props.children].flat().some(part => typeof part === 'string' && part.trim() === name),
  )!.props
}

describe('tag manager window', () => {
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

  it('新增设备遇到已有编号时保留原通信参数，允许更换编号后再创建', () => {
    const renderer = createHookRenderer()
    const initial = managerProps()
    const draw = () => renderer.render(() => TagManager(initial))
    const devices = () => findElement<TagDeviceViewProps>(draw(), el => el.type === TagDeviceView)!.props
    try {
      managerButton(draw(), '设备').onClick()
      devices().onAdd()
      const duplicate = { ...devices().devices[2], id: 'sim-1' }
      devices().onCreate(duplicate)
      expect(devices().mode).toBe('new')
      expect(devices().devices).toEqual(initial.initial.tags.devices)
      expect(renderToStaticMarkup(draw())).toContain('设备编号 sim-1 已存在')
      devices().onCreate({ ...duplicate, id: 'meter-mb-2' })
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

  it('等待保存响应时锁定导入，防止旧保存覆盖第二份草稿', async () => {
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
      button('导入').onClick()
      wizard()!.onApply(first)
      button('保存…').onClick()
      await Promise.resolve()
      const confirm = button('确认保存完整点表')
      confirm.onClick()
      confirm.onClick()
      expect(onSave).toHaveBeenCalledTimes(1)
      const pending = button('导入')
      expect(pending.disabled).toBe(true)
      pending.onClick()
      expect(wizard()).toBeUndefined()
      finishSave({ etag: '"v2"', tags: { ...first, values: {} } })
      await Promise.resolve()
      expect(button('导入').disabled).toBe(false)
      button('导入').onClick()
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
    expect(html).toContain('信号、设备与地址草稿')
    expect(html).toContain('全表 3 条信号 · 3 个设备')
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
    expect(html).toContain('从中间信号表选择一个信号')
    expect(html).not.toContain('应用修改')
  })

  it('exposes the shared import wizard as an in-window view', () => {
    const html = renderToStaticMarkup(<TagManager {...managerProps()} />)
    expect(html).toContain('>导入</button>')
    expect(html).not.toContain('尚未接入')
  })

  it('opens export over the current draft and returns without a save or change to the screen draft', () => {
    const renderer = createHookRenderer()
    const props = managerProps()
    const screen = structuredClone(props.draftScreen)
    const onSave = vi.fn(props.onSave)
    const draw = () => renderer.render(() => TagManager({ ...props, onSave }))
    const wizard = () => findElement<TagImportWizardProps>(draw(), el => el.type === TagImportWizard)!.props
    try {
      managerButton(draw(), '导入').onClick()
      const candidate = structuredClone(wizard().catalog)
      candidate.tags[0].name = '未保存的名称'
      wizard().onApply(candidate)
      managerButton(draw(), '导出 TwinCAT 变量表').onClick()
      const exportView = findElement<TagTwinCatExportProps>(draw(), el => el.type === TagTwinCatExport)!.props
      expect(exportView.catalog).toEqual(candidate)
      expect(managerButton(draw(), '保存…').disabled).toBe(true)
      exportView.onCancel()
      expect(renderToStaticMarkup(draw())).toContain('未保存 · 1 项')
      managerButton(draw(), '导入').onClick()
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
