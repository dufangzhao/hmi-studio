import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { TagRuntimeValue } from '../contracts'
import { IconChevron, IconPlus, IconSearch, IconTrash, IconWarning } from '../app/icons'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { describeAddress, formatModbusOffset, MODBUS_AREA_LABELS } from './tagAddress'
import type { EditableDevice, EditableTag } from './tagDraft'
import { accessLabel, runtimeFor } from './tagDraft'
import { describeModbusOverlap, findModbusOverlaps, modbusOccupancy, rawTypeLabel } from './modbusMapping'
import type { PageSize, PageSlice, TagFilterState, TagSort, TagSortKey } from './tagFilters'
import { EMPTY_TAG_FILTERS, hasActiveFilters, PAGE_SIZES } from './tagFilters'
import { formatAdsTypeDisplay, tagTypeHint } from './tagType'
import { TagTableResize, TagTableSettings } from './TagTableControls'
import {
  columnSize, DEFAULT_TAG_TABLE, readTagTablePreferences, saveTagTablePreferences, TAG_TABLE_COLUMNS,
} from './tagTableLayout'
import type { TagTableColumn, TagTableKey, TagTablePreferences } from './tagTableLayout'
import './tagTable.css'

const CHANGED_ONLY_HINT = '只显示已加入草稿、尚未保存的新增或修改变量。实时值变化不计入。'

const QUALITY_LABEL: Record<string, string> = {
  good: '正常', simulated: '仿真', uncertain: '不确定', bad: '故障',
}

function historyLabel(tag: EditableTag): string {
  if (!tag.history) return '未配置'
  if (!tag.history.enabled) return '未启用'
  return tag.history.mode === 'interval' ? `周期 ${tag.history.intervalSec ?? '?'} s` : '按变化'
}

function alarmLabel(tag: EditableTag): string {
  if (!tag.alarm) return '未配置'
  return tag.alarm.enabled ? '已启用' : '已配置未启用'
}

export interface TagTableInterlockPick {
  targetTagId: string
  targetTagName: string
  selectedIds: readonly string[]
  onToggle: (id: string) => void
  onDone: () => void
}

export interface TagSignalTableProps {
  tags: readonly EditableTag[]
  page: PageSlice<EditableTag>
  pageSize: PageSize
  filters: TagFilterState
  sort: TagSort
  devices: readonly EditableDevice[]
  values: Readonly<Record<string, TagRuntimeValue>>
  selectedId: string | null
  changedIds: ReadonlySet<string>
  draftCount: number
  busy: boolean
  /** 联锁点位选择模式：激活时表格转为可选布尔点位勾选清单。 */
  interlockPick?: TagTableInterlockPick | null
  /** 批量删除勾选：提供回调时在变量表首列显示多选框与批量操作条。 */
  batchSelectedIds?: ReadonlySet<string>
  onBatchToggle?: (id: string) => void
  onBatchTogglePage?: (ids: readonly string[], select: boolean) => void
  onBatchClear?: () => void
  onBatchDelete?: () => void
  /** 管理窗口按数据源范围提供的导入、导出按钮。 */
  children?: ReactNode
  onSelect: (id: string) => void
  onSort: (key: TagSortKey) => void
  onFilters: (filters: TagFilterState) => void
  onPage: (page: number) => void
  onPageSize: (size: PageSize) => void
  onAdd: () => void
  onCopy: () => void
  onDelete: () => void
}

function formatModbusBitDisplay(offset: number, bitOffset: number): string {
  if (!Number.isInteger(offset) || offset < 0) return `${offset}.${bitOffset}`
  return offset >= 0x1000
    ? `${offset}.${bitOffset}（0x${offset.toString(16).toUpperCase()}）`
    : `${offset}.${bitOffset}`
}

function tableRows(
  props: TagSignalTableProps,
  columns: readonly TagTableColumn[],
  conflictByTagId: ReadonlyMap<string, string>,
) {
  const { page, devices, values, selectedId, changedIds, draftCount, interlockPick } = props
  const picking = Boolean(interlockPick)
  const batchEnabled = !picking && Boolean(
    props.onBatchToggle && props.onBatchTogglePage && props.onBatchClear && props.onBatchDelete,
  )
  const hasCheckColumn = picking || batchEnabled
  const pickedSet = picking ? new Set(interlockPick!.selectedIds) : null
  const batchSelected = props.batchSelectedIds ?? EMPTY_SELECTION
  const deviceMap = new Map(devices.map((device) => [device.id, device]))

  function activateRow(id: string): void {
    if (interlockPick) interlockPick.onToggle(id)
    else props.onSelect(id)
  }

  function handleRowKey(event: KeyboardEvent<HTMLTableRowElement>, index: number): void {
    const target = event.target as { tagName?: string } | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON')) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      activateRow(page.items[index].id)
      return
    }
    const delta = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!delta && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? page.items.length - 1 : index + delta
    if (next < 0 || next >= page.items.length) return
    if (!picking) props.onSelect(page.items[next].id)
    const rows = event.currentTarget.closest('tbody')?.querySelectorAll<HTMLTableRowElement>('tr[data-tag-row]')
    rows?.[next]?.focus()
  }

  if (!page.items.length) {
    return (
      <tr>
        <td colSpan={columns.length + (hasCheckColumn ? 1 : 0)}>
          <p className="hmi-muted hmi-tagmanager__empty">
            {picking
              ? '没有符合当前搜索或筛选条件的可选布尔变量。'
              : draftCount === 0
                ? '草稿里还没有变量。'
                : '没有符合当前搜索和筛选条件的变量。'}
          </p>
        </td>
      </tr>
    )
  }

  function cell(key: TagTableKey, tag: EditableTag, changed: boolean) {
    switch (key) {
      case 'id':
        return (
          <td key={key} className="tabular-nums hmi-tagmanager__id" title={tag.id || undefined}>
            {changed ? <span className="hmi-tagmanager__dot" title="已修改" aria-label="已修改" /> : null}
            {tag.id}
          </td>
        )
      case 'name':
        return <td key={key} className="hmi-tagmanager__name" title={tag.name || undefined}>{tag.name}</td>
      case 'group':
        return <td key={key} className="hmi-muted" title={tag.group || undefined}>{tag.group || '—'}</td>
      case 'device':
        return <td key={key} className="tabular-nums" title={tag.deviceId || undefined}>{tag.deviceId}</td>
      case 'dataType': {
        const raw = tag.address?.ads?.rawType?.trim()
        const display = formatAdsTypeDisplay(tag.dataType, raw)
        return (
          <td key={key} className={raw ? 'hmi-tagmanager__dual-type' : undefined}
            title={raw ? display : `${display}：${tagTypeHint(tag.dataType)}`}>{display}</td>
        )
      }
      case 'access':
        return <td key={key}>{accessLabel(tag.access)}</td>
      case 'address': {
        const address = describeAddress(tag.address)
        const modbus = tag.address?.modbus
        const occupancy = modbus && modbusOccupancy(modbus, tag.dataType, deviceMap.get(tag.deviceId))
        const conflict = conflictByTagId.get(tag.id)
        return (
          <td key={key} className="hmi-tagmanager__address" title={conflict ? `${conflict}\n${address}` : (address || undefined)}>
            {modbus ? (
              <>
                {MODBUS_AREA_LABELS[modbus.area]}<br />{occupancy?.isRegisterBit
                  ? `偏移 ${formatModbusBitDisplay(modbus.offset, modbus.bitOffset!)}`
                  : `偏移 ${formatModbusOffset(modbus.offset)}`}
                {occupancy && (
                  <span className="hmi-tagmanager__range">
                    {occupancy.isRegisterBit
                      ? `寄存器按位 · bit ${modbus.bitOffset}`
                      : occupancy.unit === '位'
                        ? '按位 · 占 1 位'
                        : occupancy.reservation
                          ? `原始未确认 · 起点 ${occupancy.start}`
                          : modbus.rawType
                            ? `原始 ${rawTypeLabel(modbus.rawType)} · 占 ${occupancy.compactText}`
                            : `原始随类型 · 占 ${occupancy.compactText}`}
                  </span>
                )}
                {conflict ? (
                  <span className="hmi-tagmanager__conflict-badge" role="status">
                    <IconWarning size={11} /> 地址冲突
                  </span>
                ) : null}
              </>
            ) : address}
          </td>
        )
      }
      case 'unit':
        return <td key={key} className="hmi-muted" title={tag.unit || undefined}>{tag.unit || '—'}</td>
      case 'reading': {
        const runtime = runtimeFor(values, tag.id)
        const reading = runtime ? formatTagValue(runtime, { unit: tag.unit, format: tag.format }) : '—'
        return (
          <td key={key} className="tabular-nums">
            <span className="hmi-tagmanager__reading" data-quality={runtime?.quality ?? 'none'} title={reading || undefined}>
              {reading}
            </span>
            <span className="hmi-tagmanager__quality" data-quality={runtime?.quality ?? 'none'}>
              {runtime ? QUALITY_LABEL[runtime.quality] ?? runtime.quality : '无实时值'}
              {runtime && !isQualityReliable(runtime.quality) ? '（不可信）' : ''}
            </span>
          </td>
        )
      }
      case 'history':
      case 'alarm': {
        const label = key === 'history' ? historyLabel(tag) : alarmLabel(tag)
        return <td key={key} className="hmi-muted" title={label}>{label}</td>
      }
    }
  }

  return page.items.map((tag, index) => {
    const selected = !picking && tag.id === selectedId
    const picked = pickedSet?.has(tag.id) ?? false
    const batchChecked = batchEnabled && batchSelected.has(tag.id)
    const changed = changedIds.has(tag.id)
    const hasConflict = conflictByTagId.has(tag.id)
    return (
      <tr
        key={tag.id}
        data-tag-row="true"
        data-changed={changed ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        data-picked={picked ? 'true' : undefined}
        data-batch-selected={batchChecked ? 'true' : undefined}
        data-conflict={hasConflict ? 'true' : undefined}
        aria-selected={picking ? picked : selected}
        tabIndex={selected || index === 0 ? 0 : -1}
        onClick={() => activateRow(tag.id)}
        onKeyDown={(event) => handleRowKey(event, index)}
      >
        {picking ? (
          <td className="hmi-tag-table__pick-cell" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              aria-label={`选择联锁 ${tag.id}`}
              checked={picked}
              onChange={() => interlockPick!.onToggle(tag.id)}
            />
          </td>
        ) : batchEnabled ? (
          <td className="hmi-tag-table__pick-cell" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              aria-label={`选择 ${tag.id}`}
              checked={batchChecked}
              disabled={props.busy}
              onChange={() => props.onBatchToggle!(tag.id)}
            />
          </td>
        ) : null}
        {columns.map(column => cell(column.key, tag, changed))}
      </tr>
    )
  })
}

const PICK_COL_WIDTH = 36
const EMPTY_SELECTION: ReadonlySet<string> = new Set()

export function TagSignalTable(props: TagSignalTableProps) {
  const { page, pageSize, filters, sort, selectedId, draftCount, busy, interlockPick } = props
  const picking = Boolean(interlockPick)
  const batchEnabled = !picking && Boolean(
    props.onBatchToggle && props.onBatchTogglePage && props.onBatchClear && props.onBatchDelete,
  )
  const hasCheckColumn = picking || batchEnabled
  const batchSelected = props.batchSelectedIds ?? EMPTY_SELECTION
  const pageIds = page.items.map(tag => tag.id)
  const selectedOnPage = pageIds.filter(id => batchSelected.has(id)).length
  const allPageSelected = pageIds.length > 0 && selectedOnPage === pageIds.length
  const somePageSelected = selectedOnPage > 0 && !allPageSelected
  const selectedCount = batchSelected.size
  const viewport = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  const [moreRight, setMoreRight] = useState(false)
  const [preferences, setPreferences] = useState(readTagTablePreferences)
  const [preview, setPreview] = useState<{ key: TagTableKey; width: number } | null>(null)
  const { hidden, widths } = preferences
  const columns = useMemo(() => TAG_TABLE_COLUMNS.filter(column => !hidden.includes(column.key)), [hidden])
  const conflictByTagId = useMemo(() => {
    const map = new Map<string, string>()
    for (const overlap of findModbusOverlaps(props.tags, props.devices)) {
      const detail = describeModbusOverlap(overlap)
      if (!map.has(overlap.firstId)) map.set(overlap.firstId, detail)
      if (!map.has(overlap.secondId)) map.set(overlap.secondId, detail)
    }
    return map
  }, [props.tags, props.devices])
  // 拖动时只改变表头和 colgroup 的尺寸，不反复生成整页实时值与地址。
  const rows = useMemo(() => tableRows(props, columns, conflictByTagId), [props, columns, conflictByTagId])
  const sizes = columns.map(column => columnSize(column, available,
    preview?.key === column.key ? preview.width : widths[column.key]))
  const tableWidth = sizes.reduce((sum, size) => sum + size.width, 0) + (hasCheckColumn ? PICK_COL_WIDTH : 0)
  // 连两列最小宽度和一列短标签都放不下时，允许整表横向滚动。
  const pinned = available === 0 || available >= (hasCheckColumn ? 188 : 152)

  useEffect(() => {
    const wrap = viewport.current
    if (!wrap) return
    const measure = () => setAvailable(wrap.clientWidth)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(wrap)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [])

  function updateHint() {
    const wrap = viewport.current
    if (wrap) setMoreRight(wrap.clientWidth > 0 && wrap.scrollWidth - wrap.clientWidth - wrap.scrollLeft > 1)
  }

  useEffect(() => {
    if (!preview) {
      viewport.current?.querySelector('thead :focus-visible')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    updateHint()
  }, [tableWidth, available, preview])

  function save(next: TagTablePreferences) {
    setPreferences(next)
    saveTagTablePreferences(next)
  }

  function resize(key: TagTableKey, width?: number) {
    const next = { ...widths }
    if (width === undefined) delete next[key]
    else next[key] = width
    save({ hidden, widths: next })
  }

  return (
    <section
      className="hmi-tagmanager__main hmi-tag-table"
      aria-label={picking ? '选择联锁点位' : '变量表'}
      data-picking={picking ? 'true' : undefined}
      data-check-column={hasCheckColumn ? 'true' : undefined}
    >
      {interlockPick ? (
        <div className="hmi-tag-table__pick-banner" role="status">
          <span>
            正在为「<b>{interlockPick.targetTagName}</b>」选择联锁点位 · 仅显示可选的可读布尔变量（已选{' '}
            <b className="tabular-nums">{interlockPick.selectedIds.length}</b> 项）
          </span>
          <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--primary" onClick={interlockPick.onDone}>
            完成选择
          </button>
        </div>
      ) : null}
      <div className="hmi-tagmanager__toolbar">
        <label className="hmi-search hmi-tagmanager__search">
          <IconSearch size={13} />
          <input
            type="search"
            value={filters.query}
            aria-label="搜索变量"
            placeholder={picking ? '搜索可选布尔变量的编号、名称或地址' : '搜索编号、名称、类型或地址'}
            onChange={(event) => props.onFilters({ ...filters, query: event.target.value })}
          />
        </label>
        {!picking ? (
          <>
            <Tooltip content={CHANGED_ONLY_HINT}>
              <label className="hmi-tagmanager__check">
                <input
                  type="checkbox"
                  aria-description={CHANGED_ONLY_HINT}
                  checked={filters.changedOnly}
                  onChange={(event) => props.onFilters({ ...filters, changedOnly: event.target.checked })}
                />
                只看已修改
              </label>
            </Tooltip>
            {props.children}
          </>
        ) : null}
        {hasActiveFilters(filters) && (
          <button type="button" className="hmi-btn hmi-btn--link" onClick={() => props.onFilters(EMPTY_TAG_FILTERS)}>
            清除筛选
          </button>
        )}
        <div className="hmi-tagmanager__toolbar-actions">
          <TagTableSettings hidden={hidden}
            onToggle={(key) => save({ widths, hidden: hidden.includes(key)
              ? hidden.filter(item => item !== key) : [...hidden, key] })}
            onReset={() => {
              save(DEFAULT_TAG_TABLE)
              if (viewport.current) viewport.current.scrollLeft = 0
            }} />
          {!picking ? (
            <>
              <button type="button" className="hmi-btn hmi-btn--primary" onClick={props.onAdd} disabled={busy}>
                <IconPlus size={13} /> 新增变量
              </button>
              <button type="button" className="hmi-btn" onClick={props.onCopy} disabled={!selectedId || busy}>
                复制
              </button>
              <button type="button" className="hmi-btn hmi-btn--danger-outline" onClick={props.onDelete} disabled={!selectedId || busy}>
                <IconTrash size={13} /> 删除
              </button>
            </>
          ) : null}
          {batchEnabled ? (
            <div className="hmi-tagmanager__batch" role="group" aria-label="批量选择">
              <span className="hmi-tagmanager__batch-count tabular-nums">已选 {selectedCount}</span>
              <button type="button" className="hmi-btn hmi-btn--tiny" disabled={busy || selectedCount === 0}
                onClick={props.onBatchClear}>
                清空选择
              </button>
              <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline" disabled={busy || selectedCount === 0}
                onClick={props.onBatchDelete}>
                批量删除
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div ref={viewport} className="hmi-tagmanager__table-wrap" data-pinned={pinned || undefined} onScroll={updateHint}
        style={{
          '--tag-pick-width': `${PICK_COL_WIDTH}px`,
          '--tag-id-width': `${sizes[0].width}px`,
          '--tag-visible-width': available ? `${available}px` : '100%',
          scrollPaddingLeft: pinned ? (hasCheckColumn ? PICK_COL_WIDTH : 0) + sizes[0].width + sizes[1].width : 0,
        } as CSSProperties}>
        <table className="hmi-tagmanager__table" style={{ width: tableWidth }}>
          <colgroup>
            {hasCheckColumn ? <col key="__pick" style={{ width: PICK_COL_WIDTH }} /> : null}
            {columns.map(({ key }, index) => <col key={key} style={{ width: sizes[index].width }} />)}
          </colgroup>
          <thead onFocus={(event) => {
            if (event.target.matches(':focus-visible')) {
              event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
          }}>
            <tr>
              {picking ? (
                <th scope="col" className="hmi-tag-table__pick-col" aria-label="联锁勾选" />
              ) : batchEnabled ? (
                <th scope="col" className="hmi-tag-table__pick-col" aria-label="批量勾选">
                  <input
                    type="checkbox"
                    aria-label="全选本页"
                    checked={allPageSelected}
                    disabled={busy || pageIds.length === 0}
                    ref={(element) => {
                      if (element) element.indeterminate = somePageSelected
                    }}
                    onChange={() => props.onBatchTogglePage!(pageIds, !allPageSelected)}
                  />
                </th>
              ) : null}
              {columns.map((column, index) => {
                const { key, label } = column
                const sorted = sort.key === key
                return (
                  <th key={key} scope="col" aria-label={label}
                    aria-sort={sorted ? (sort.direction === 'asc' ? 'ascending' : 'descending') : column.sortable ? 'none' : undefined}>
                    {column.sortable ? (
                      <Tooltip content={`按${label}排序`}>
                        <button type="button" className="hmi-tagmanager__sort" onClick={() => props.onSort(column.key)}>
                          {label}
                          <span className="hmi-tagmanager__sort-mark" aria-hidden="true">
                            {sorted ? (sort.direction === 'asc' ? '▲' : '▼') : ''}
                          </span>
                        </button>
                      </Tooltip>
                    ) : label}
                    <TagTableResize label={label} {...sizes[index]}
                      onPreview={(width) => setPreview(width === null ? null : { key, width })}
                      onCommit={(width) => resize(key, width)} />
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
      </div>

      <div className="hmi-tagmanager__pager">
        <span className="hmi-muted tabular-nums">
          显示 {page.start}–{page.end} / 共 {page.total} 条 · 草稿共 {draftCount} 条
        </span>
        <span className="hmi-muted">保存始终写入完整草稿。</span>
        {moreRight && <span className="hmi-tag-table__more">右侧还有列 <IconChevron size={12} /></span>}
        <label className="hmi-muted">
          每页
          <select
            className="hmi-input hmi-tagmanager__page-size"
            value={pageSize}
            aria-label="每页条数"
            onChange={(event) => props.onPageSize(Number(event.target.value) as PageSize)}
          >
            {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <button type="button" className="hmi-icon-btn" aria-label="上一页" disabled={page.page <= 1} onClick={() => props.onPage(page.page - 1)}>
          <IconChevron size={13} className="hmi-tagmanager__flip" />
        </button>
        <span className="tabular-nums">{page.page} / {page.pageCount}</span>
        <button type="button" className="hmi-icon-btn" aria-label="下一页" disabled={page.page >= page.pageCount} onClick={() => props.onPage(page.page + 1)}>
          <IconChevron size={13} />
        </button>
      </div>
    </section>
  )
}
