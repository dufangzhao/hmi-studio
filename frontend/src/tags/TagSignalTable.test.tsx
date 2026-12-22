import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { EditableDevice, EditableTag } from './tagDraft'
import { paginate } from './tagFilters'
import { editableDevices, editableTags, runtimeValues } from './tagFixtures'
import { DEFAULT_TAG_SORT, EMPTY_TAG_FILTERS } from './tagFilters'
import { TagSignalTable } from './TagSignalTable'

function markup(offset?: number): string {
  const tags = editableTags()
  if (offset !== undefined) tags[0].address!.modbus!.offset = offset
  return renderToStaticMarkup(
    <TagSignalTable
      tags={tags}
      page={paginate(tags, 1, 50)}
      pageSize={50}
      filters={EMPTY_TAG_FILTERS}
      sort={DEFAULT_TAG_SORT}
      devices={editableDevices()}
      values={runtimeValues()}
      selectedId="T02.Temp1"
      changedIds={new Set(['T02.Temp1'])}
      draftCount={3}
      busy={false}
      onSelect={() => {}}
      onSort={() => {}}
      onFilters={() => {}}
      onPage={() => {}}
      onPageSize={() => {}}
      onAdd={() => {}}
      onCopy={() => {}}
      onDelete={() => {}}
    />,
  )
}

describe('signal table', () => {
  it('变量列表和搜索框使用与新增按钮一致的名称', () => {
    const html = markup()
    expect(html).toContain('aria-label="变量表"')
    expect(html).toContain('aria-label="搜索变量"')
    expect(html).toContain('新增变量')
  })

  it('单行工具栏保留搜索和修改筛选，仅分页使用下拉框，类型列仍可排序', () => {
    const html = markup()
    expect(html.match(/class="hmi-tagmanager__toolbar"/g)).toHaveLength(1)
    expect(html.match(/<select\b/g)).toHaveLength(1)
    expect(html).toContain('aria-label="每页条数"')
    expect(html).not.toContain('清除筛选')
    expect(html).toMatch(/aria-label="搜索变量".*只看已修改.*列设置.*新增变量.*复制.*删除/)
    expect(html).toMatch(/<th [^>]*aria-label="类型" aria-sort="none"><button/)
  })

  it('uses the unified English type names and keeps TwinCAT hints on hover', () => {
    const html = markup()
    expect(html).toContain('>bool</td>')
    expect(html).toContain('>float</td>')
    expect(html).toContain('>double</td>')
    expect(html).toContain('float：32 位浮点数，对应 TwinCAT REAL')
    expect(html).not.toContain('REAL32')
  })

  it('shows the current reading, quality, address and alarm/history state', () => {
    const html = markup()
    expect(html).toContain('62.4 ℃')
    expect(html).toContain('仿真')
    expect(html).toContain('输入寄存器（只读字） · 偏移 410')
    expect(html).toContain('按变化')
    expect(html).toContain('已启用')
  })

  it('把区域与完整偏移分行显示，悬停仍能核对另一套地址和字节序', () => {
    const html = markup(32768)
    expect(html).toContain('>输入寄存器（只读字）<br/>偏移 32768（0x8000）')
    expect(html).toContain('原始未确认 · 起点 32768')
    expect(html).toMatch(/title="输入寄存器[^"]*字节序 ABCD[^"]*S7 DB1\.DBW6"/)
  })

  it('shows the confirmed register raw type and occupied range', () => {
    const tags = editableTags()
    tags[0].address!.modbus!.rawType = 'uint16'
    const html = renderToStaticMarkup(
      <TagSignalTable
        tags={tags}
        page={paginate(tags, 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={editableDevices()}
        values={runtimeValues()}
        selectedId="T02.Temp1"
        changedIds={new Set()}
        draftCount={3}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(html).toContain('原始 uint16 · 占 410')
  })

  it('states that filtering and paging never narrow the saved catalog', () => {
    const html = markup()
    expect(html).toContain('保存始终写入完整草稿。')
    expect(html).toContain('草稿共 3 条')
    expect(html).toContain('aria-selected="true"')
  })

  it('独立变量表不会自行添加导入导出入口', () => {
    expect(markup()).not.toMatch(/导入变量|导出变量/)
  })

  it('renders an empty state without inventing rows', () => {
    const html = renderToStaticMarkup(
      <TagSignalTable
        tags={[]}
        page={paginate([], 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={[]}
        values={{}}
        selectedId={null}
        changedIds={new Set()}
        draftCount={0}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(html).toContain('草稿里还没有变量。')
  })
})

describe('signal table batch selection', () => {
  function batchMarkup(selected: ReadonlySet<string>, interlockPick?: Parameters<typeof TagSignalTable>[0]['interlockPick']): string {
    const tags = editableTags()
    return renderToStaticMarkup(
      <TagSignalTable
        tags={tags}
        page={paginate(tags, 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={editableDevices()}
        values={runtimeValues()}
        selectedId="T02.Temp1"
        changedIds={new Set()}
        draftCount={3}
        busy={false}
        batchSelectedIds={selected}
        onBatchToggle={() => {}}
        onBatchTogglePage={() => {}}
        onBatchClear={() => {}}
        onBatchDelete={() => {}}
        interlockPick={interlockPick}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
  }

  it('renders row checkboxes, select-all for the current page, count and compact batch actions', () => {
    const html = batchMarkup(new Set(['T02.Temp1', 'GEN.Speed']))
    expect(html).toContain('aria-label="全选本页"')
    expect(html).toContain('aria-label="选择 T02.Temp1"')
    expect(html).toContain('aria-label="选择 T02.PressureOk"')
    expect(html).toContain('已选 2')
    expect(html).toContain('清空选择')
    expect(html).toContain('批量删除')
    expect(html).toContain('data-check-column="true"')
    expect(html).toContain('data-batch-selected="true"')
    expect(html.match(/type="checkbox"/g)).toHaveLength(5)
  })

  it('replaces batch checkboxes with interlock pick checkboxes and hides batch actions while picking', () => {
    const html = batchMarkup(new Set(['T02.Temp1']), {
      targetTagId: 'GEN.Speed', targetTagName: '机组转速', selectedIds: [], onToggle: () => {}, onDone: () => {},
    })
    expect(html).toContain('aria-label="选择联锁 T02.Temp1"')
    expect(html).not.toContain('aria-label="全选本页"')
    expect(html).not.toContain('aria-label="选择 T02.Temp1"')
    expect(html).not.toContain('批量删除')
    expect(html).not.toContain('hmi-tagmanager__batch')
    expect(html).not.toContain('清空选择')
  })
})

describe('Beckhoff ADS double display in the signal table', () => {
  const adsDevice: EditableDevice = {
    id: 'ads-plc-1',
    protocol: 'beckhoff-ads',
    enabled: true,
    pollIntervalMs: 1000,
    ads: { amsNetId: 'local', adsPort: 851 },
  }

  function adsMarkup(tags: EditableTag[]): string {
    return renderToStaticMarkup(
      <TagSignalTable
        tags={tags}
        page={paginate(tags, 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={[adsDevice]}
        values={{}}
        selectedId={null}
        changedIds={new Set()}
        draftCount={tags.length}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
  }

  it('shows HMI type · PLC rawType and the complete ADS symbol address', () => {
    const html = adsMarkup([
      {
        id: 'ADS.Speed', name: '转速', dataType: 'float32', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.Speed', rawType: 'REAL' } },
      },
      {
        id: 'ADS.Temperature', name: '炉温', dataType: 'float64', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'GVL.Temperature', rawType: 'LREAL' } },
      },
      {
        id: 'ADS.Status', name: '状态字', dataType: 'uint16', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.Status', rawType: 'WORD' } },
      },
      {
        id: 'ADS.Count', name: '计数', dataType: 'uint16', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'MAIN.Count', rawType: 'UINT' } },
      },
      {
        id: 'ADS.Name', name: '名称', dataType: 'string', access: 'ro', deviceId: 'ads-plc-1',
        address: { ads: { symbolPath: 'GVL.Name', rawType: 'STRING', stringLength: 64 } },
      },
    ])
    expect(html).toContain('>float · REAL</td>')
    expect(html).toContain('>double · LREAL</td>')
    expect(html).toContain('title="uint16 · WORD">uint16 · WORD</td>')
    expect(html).toContain('title="uint16 · UINT">uint16 · UINT</td>')
    expect(html).toContain('>string · STRING</td>')
    expect(html).toContain('ADS GVL.Temperature · LREAL')
    expect(html).toContain('ADS MAIN.Status · WORD')
    expect(html).toContain('ADS GVL.Name · STRING(64)')
    expect(html).toContain('hmi-tagmanager__dual-type')
    expect(html).not.toContain('LINT')
  })

  it('keeps the original type label for signals without an ADS rawType', () => {
    const html = adsMarkup([
      { id: 'SIM.Double', name: '转速', dataType: 'float64', access: 'ro', deviceId: 'ads-plc-1' },
    ])
    expect(html).toContain('>double</td>')
    expect(html).not.toContain('double ·')
    expect(html).toContain('未配置')
  })
})
