import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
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
      importAvailable={false}
      busy={false}
      onSelect={() => {}}
      onSort={() => {}}
      onFilters={() => {}}
      onPage={() => {}}
      onPageSize={() => {}}
      onAdd={() => {}}
      onCopy={() => {}}
      onDelete={() => {}}
      onOpenImport={() => {}}
    />,
  )
}

describe('signal table', () => {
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
        importAvailable={false}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
        onOpenImport={() => {}}
      />,
    )
    expect(html).toContain('原始 uint16 · 占 410')
  })

  it('states that filtering and paging never narrow the saved catalog', () => {
    const html = markup()
    expect(html).toContain('筛选和分页只改变视图；保存始终写入完整草稿。')
    expect(html).toContain('草稿共 3 条')
    expect(html).toContain('aria-selected="true"')
  })

  it('hides the import entry when the import package is not available', () => {
    expect(markup()).not.toContain('导入')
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
        importAvailable={false}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
        onOpenImport={() => {}}
      />,
    )
    expect(html).toContain('草稿里还没有信号。')
  })
})
