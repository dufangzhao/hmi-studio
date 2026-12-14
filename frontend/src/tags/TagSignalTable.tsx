import type { KeyboardEvent } from 'react'
import type { TagRuntimeValue } from '../contracts'
import { IconChevron, IconDownload, IconPlus, IconSearch, IconTrash } from '../app/icons'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { describeAddress, formatModbusOffset, MODBUS_AREA_LABELS } from './tagAddress'
import type { EditableDevice, EditableTag } from './tagDraft'
import { accessLabel, runtimeFor } from './tagDraft'
import { modbusOccupancy, rawTypeLabel } from './modbusMapping'
import type { PageSize, PageSlice, TagFilterState, TagSort, TagSortKey } from './tagFilters'
import { groupOptions, hasActiveFilters, PAGE_SIZES } from './tagFilters'
import { tagTypeHint, tagTypeLabel, VISIBLE_TAG_TYPES } from './tagType'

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
  importAvailable: boolean
  busy: boolean
  onSelect: (id: string) => void
  onSort: (key: TagSortKey) => void
  onFilters: (filters: TagFilterState) => void
  onPage: (page: number) => void
  onPageSize: (size: PageSize) => void
  onAdd: () => void
  onCopy: () => void
  onDelete: () => void
  onOpenImport: () => void
}

export function TagSignalTable(props: TagSignalTableProps) {
  const {
    tags, page, pageSize, filters, sort, devices, values, selectedId, changedIds,
    draftCount, importAvailable, busy,
  } = props
  const deviceMap = new Map(devices.map((device) => [device.id, device]))
  const groups = groupOptions(tags)

  function handleRowKey(event: KeyboardEvent<HTMLTableRowElement>, index: number): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      props.onSelect(page.items[index].id)
      return
    }
    const delta = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (!delta && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? page.items.length - 1 : index + delta
    if (next < 0 || next >= page.items.length) return
    props.onSelect(page.items[next].id)
    const rows = event.currentTarget.closest('tbody')?.querySelectorAll<HTMLTableRowElement>('tr[data-tag-row]')
    rows?.[next]?.focus()
  }

  const sortable = (key: TagSortKey, label: string) => (
    <th key={key} scope="col" aria-sort={sort.key === key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button
        type="button"
        className="hmi-tagmanager__sort"
        onClick={() => props.onSort(key)}
        title={`按${label}排序`}
      >
        {label}
        <span className="hmi-tagmanager__sort-mark" aria-hidden="true">
          {sort.key === key ? (sort.direction === 'asc' ? '▲' : '▼') : ''}
        </span>
      </button>
    </th>
  )

  return (
    <section className="hmi-tagmanager__main" aria-label="信号表">
      <div className="hmi-tagmanager__toolbar">
        <label className="hmi-search hmi-tagmanager__search">
          <IconSearch size={13} />
          <input
            type="search"
            value={filters.query}
            aria-label="搜索信号"
            placeholder="搜索编号、名称、分组、设备或地址"
            onChange={(event) => props.onFilters({ ...filters, query: event.target.value })}
          />
        </label>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按设备筛选"
          value={filters.deviceId}
          onChange={(event) => props.onFilters({ ...filters, deviceId: event.target.value })}
        >
          <option value="">全部设备</option>
          {devices.map((device) => <option key={device.id} value={device.id}>{device.id}</option>)}
        </select>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按分组筛选"
          value={filters.group}
          onChange={(event) => props.onFilters({ ...filters, group: event.target.value })}
        >
          <option value="">全部分组</option>
          {groups.map((item) => <option key={item.group} value={item.group}>{item.group}（{item.count}）</option>)}
        </select>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按类型筛选"
          title="float = TwinCAT REAL，double = LREAL，int16 = INT，int32 = DINT"
          value={filters.dataType}
          onChange={(event) => props.onFilters({ ...filters, dataType: event.target.value as TagFilterState['dataType'] })}
        >
          <option value="">全部类型</option>
          {VISIBLE_TAG_TYPES.map((type) => <option key={type} value={type}>{tagTypeLabel(type)}</option>)}
        </select>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按读写权限筛选"
          value={filters.access}
          onChange={(event) => props.onFilters({ ...filters, access: event.target.value as TagFilterState['access'] })}
        >
          <option value="">全部权限</option>
          <option value="ro">只读</option>
          <option value="rw">读写</option>
          <option value="wo">只写</option>
        </select>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按历史状态筛选"
          value={filters.history}
          onChange={(event) => props.onFilters({ ...filters, history: event.target.value as TagFilterState['history'] })}
        >
          <option value="">历史：全部</option>
          <option value="on">历史：已启用</option>
          <option value="off">历史：未启用</option>
        </select>
        <select
          className="hmi-input hmi-tagmanager__filter"
          aria-label="按报警状态筛选"
          value={filters.alarm}
          onChange={(event) => props.onFilters({ ...filters, alarm: event.target.value as TagFilterState['alarm'] })}
        >
          <option value="">报警：全部</option>
          <option value="on">报警：已启用</option>
          <option value="off">报警：未启用</option>
        </select>
        <label className="hmi-tagmanager__check">
          <input
            type="checkbox"
            checked={filters.changedOnly}
            onChange={(event) => props.onFilters({ ...filters, changedOnly: event.target.checked })}
          />
          只看已修改
        </label>
        {hasActiveFilters(filters)
          ? (
            <button type="button" className="hmi-btn hmi-btn--link" onClick={() => props.onFilters({
              query: '', deviceId: '', group: '', dataType: '', access: '', history: '', alarm: '', changedOnly: false,
            })}>
              清除筛选
            </button>
          )
          : null}
        <div className="hmi-tagmanager__toolbar-actions">
          <button type="button" className="hmi-btn hmi-btn--primary" onClick={props.onAdd} disabled={busy}>
            <IconPlus size={13} /> 新增信号
          </button>
          <button type="button" className="hmi-btn" onClick={props.onCopy} disabled={!selectedId || busy}>
            复制
          </button>
          <button type="button" className="hmi-btn hmi-btn--danger-outline" onClick={props.onDelete} disabled={!selectedId || busy}>
            <IconTrash size={13} /> 删除
          </button>
          {importAvailable
            ? (
              <button type="button" className="hmi-btn" onClick={props.onOpenImport} disabled={busy}>
                <IconDownload size={13} /> 导入
              </button>
            )
            : null}
        </div>
      </div>

      <div className="hmi-tagmanager__table-wrap">
        <table className="hmi-tagmanager__table">
          <thead>
            <tr>
              {sortable('id', '编号')}
              {sortable('name', '名称')}
              {sortable('group', '分组')}
              {sortable('device', '设备')}
              {sortable('dataType', '类型')}
              {sortable('access', '权限')}
              <th scope="col">地址</th>
              <th scope="col">单位</th>
              <th scope="col">实时值（只读）</th>
              <th scope="col">历史</th>
              <th scope="col">报警</th>
            </tr>
          </thead>
          <tbody>
            {page.items.length === 0
              ? (
                <tr>
                  <td colSpan={11}>
                    <p className="hmi-muted hmi-tagmanager__empty">
                      {draftCount === 0 ? '草稿里还没有信号。' : '没有符合当前搜索和筛选条件的信号。'}
                    </p>
                  </td>
                </tr>
              )
              : page.items.map((tag, index) => {
                const runtime = runtimeFor(values, tag.id)
                const selected = tag.id === selectedId
                const changed = changedIds.has(tag.id)
                const reliable = runtime ? isQualityReliable(runtime.quality) : false
                const modbus = tag.address?.modbus
                const occupancy = modbus
                  ? modbusOccupancy(modbus, tag.dataType, deviceMap.get(tag.deviceId))
                  : null
                const fullAddress = describeAddress(tag.address)
                return (
                  <tr
                    key={tag.id}
                    data-tag-row="true"
                    data-changed={changed ? 'true' : undefined}
                    data-selected={selected ? 'true' : undefined}
                    aria-selected={selected}
                    tabIndex={selected || index === 0 ? 0 : -1}
                    onClick={() => props.onSelect(tag.id)}
                    onKeyDown={(event) => handleRowKey(event, index)}
                  >
                    <td className="tabular-nums hmi-tagmanager__id">
                      {changed ? <span className="hmi-tagmanager__dot" title="已修改" aria-label="已修改" /> : null}
                      {tag.id}
                    </td>
                    <td className="hmi-tagmanager__name" title={tag.name}>{tag.name}</td>
                    <td className="hmi-muted">{tag.group || '—'}</td>
                    <td className="tabular-nums">{deviceMap.get(tag.deviceId)?.id ?? tag.deviceId}</td>
                    <td title={`${tagTypeLabel(tag.dataType)}：${tagTypeHint(tag.dataType)}`}>{tagTypeLabel(tag.dataType)}</td>
                    <td>{accessLabel(tag.access)}</td>
                    <td className="hmi-tagmanager__address" title={fullAddress}>
                      {modbus
                        ? (
                          <>
                            {MODBUS_AREA_LABELS[modbus.area]}<br />偏移 {formatModbusOffset(modbus.offset)}
                            {occupancy
                              ? (
                                <span className="hmi-tagmanager__range">
                                  {occupancy.unit === '位'
                                    ? '按位 · 占 1 位'
                                    : occupancy.reservation
                                      ? `原始未确认 · 起点 ${occupancy.start}`
                                      : modbus.rawType
                                        ? `原始 ${rawTypeLabel(modbus.rawType)} · 占 ${occupancy.compactText}`
                                        : `原始随类型 · 占 ${occupancy.compactText}`}
                                </span>
                              )
                              : null}
                          </>
                        )
                        : fullAddress}
                    </td>
                    <td className="hmi-muted">{tag.unit || '—'}</td>
                    <td className="tabular-nums">
                      <span className="hmi-tagmanager__reading" data-quality={runtime?.quality ?? 'none'}>
                        {runtime ? formatTagValue(runtime, { unit: tag.unit, format: tag.format }) : '—'}
                      </span>
                      <span className="hmi-tagmanager__quality" data-quality={runtime?.quality ?? 'none'}>
                        {runtime ? QUALITY_LABEL[runtime.quality] ?? runtime.quality : '无实时值'}
                        {runtime && !reliable ? '（不可信）' : ''}
                      </span>
                    </td>
                    <td className="hmi-muted">{historyLabel(tag)}</td>
                    <td className="hmi-muted">{alarmLabel(tag)}</td>
                  </tr>
                )
              })}
          </tbody>
        </table>
      </div>

      <div className="hmi-tagmanager__pager">
        <span className="hmi-muted tabular-nums">
          显示 {page.start}–{page.end} / 共 {page.total} 条 · 草稿共 {draftCount} 条
        </span>
        <span className="hmi-muted">筛选和分页只改变视图；保存始终写入完整草稿。</span>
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
