import { useEffect, useMemo, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import type { TagDefinition } from '../contracts'
import { IconPlus, IconSearch } from '../app/icons'
import { Tooltip } from '../components/Tooltip'
import { paginate } from '../tags/tagFilters'
import { formatAdsTypeDisplay, tagTypeLabel } from '../tags/tagType'
import { VARIABLE_DRAG_MIME, variableWidget } from './variableWidget'
import './variableBindingUI.css'

export const VARIABLE_PAGE_SIZE = 30

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

export interface VariableSourceOption {
  id: string
  count: number
}

/** 从已保存变量表统计数据源列表，按编号排序。 */
export function variableSources(tags: readonly TagDefinition[]): VariableSourceOption[] {
  const counts = new Map<string, number>()
  for (const tag of tags) {
    if (!tag.deviceId) continue
    counts.set(tag.deviceId, (counts.get(tag.deviceId) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([id, count]) => ({ id, count }))
    .sort((left, right) => collator.compare(left.id, right.id))
}

/** 按关键词与数据源筛选变量，匹配编号、名称、分组、数据源、单位及类型。 */
export function filterVariables(
  tags: readonly TagDefinition[],
  query: string,
  deviceId: string,
): TagDefinition[] {
  const needle = query.trim().toLowerCase()
  return tags.filter((tag) => {
    if (deviceId && tag.deviceId !== deviceId) return false
    if (!needle) return true
    const haystack = [
      tag.id,
      tag.name,
      tag.group ?? '',
      tag.deviceId,
      tag.unit ?? '',
      tag.dataType,
      tagTypeLabel(tag.dataType),
      tag.address?.ads?.rawType ?? '',
      tag.sourceMeta?.rawType ?? '',
    ].join('\n').toLowerCase()
    return haystack.includes(needle)
  })
}

export function variableWidgetTargetLabel(
  widgetId: 'numeric-box' | 'status-badge' | 'text-label',
): string {
  if (widgetId === 'numeric-box') return '数值框'
  if (widgetId === 'text-label') return '文字标注'
  return '状态徽标'
}

/** 变量拖放仅写专用 MIME，禁止写入 text/plain 或控件 MIME，防止误解析。 */
export function setVariableDragData(
  dataTransfer: Pick<DataTransfer, 'setData' | 'effectAllowed'>,
  tagId: string,
): void {
  dataTransfer.setData(VARIABLE_DRAG_MIME, tagId)
  dataTransfer.effectAllowed = 'copy'
}

/** 仅接受专用 MIME 的变量编号，严禁将外部任意纯文本当作变量创建。 */
export function readDraggedVariable(dataTransfer: Pick<DataTransfer, 'getData'>): string | null {
  return dataTransfer.getData(VARIABLE_DRAG_MIME) || null
}

export interface VariableLibraryProps {
  tags: readonly TagDefinition[]
  disabled?: boolean
  onAddVariable?: (tagId: string) => void
  onVariableDrag?: (id: string | null) => void
}

export function VariableLibrary({
  tags, disabled = false, onAddVariable, onVariableDrag,
}: VariableLibraryProps) {
  const [query, setQuery] = useState('')
  const [sourceId, setSourceId] = useState('')
  const [page, setPage] = useState(1)
  const draggingRef = useRef(false)
  const onVariableDragRef = useRef(onVariableDrag)
  onVariableDragRef.current = onVariableDrag

  useEffect(() => {
    if (disabled && draggingRef.current) {
      draggingRef.current = false
      onVariableDragRef.current?.(null)
    }
  }, [disabled])

  useEffect(() => () => {
    if (draggingRef.current) {
      draggingRef.current = false
      onVariableDragRef.current?.(null)
    }
  }, [])

  const sources = useMemo(() => variableSources(tags), [tags])
  const effectiveSource = sourceId && sources.some((source) => source.id === sourceId) ? sourceId : ''

  const filtered = useMemo(
    () => filterVariables(tags, query, effectiveSource),
    [tags, query, effectiveSource],
  )

  const slice = useMemo(
    () => paginate(filtered, page, VARIABLE_PAGE_SIZE),
    [filtered, page],
  )

  function handleDragStart(event: DragEvent<HTMLLIElement>, tag: TagDefinition, eligible: boolean) {
    if (disabled || !eligible) {
      event.preventDefault()
      return
    }
    setVariableDragData(event.dataTransfer, tag.id)
    draggingRef.current = true
    onVariableDrag?.(tag.id)
  }

  function handleDragEnd() {
    draggingRef.current = false
    onVariableDrag?.(null)
  }

  return (
    <div className="hmi-varlib">
      <label className="hmi-search hmi-library__search">
        <IconSearch size={13} />
        <input
          type="search"
          value={query}
          placeholder="搜索变量编号、名称或分组"
          aria-label="搜索变量"
          onChange={(event) => {
            setQuery(event.target.value)
            setPage(1)
          }}
        />
      </label>

      {sources.length > 0 && (
        <div className="hmi-varlib__filters">
          <select
            className="hmi-input hmi-varlib__source"
            aria-label="按数据源筛选"
            value={effectiveSource}
            onChange={(event) => {
              setSourceId(event.target.value)
              setPage(1)
            }}
          >
            <option value="">全部数据源（{tags.length}）</option>
            {sources.map((source) => (
              <option key={source.id} value={source.id}>{`${source.id}（${source.count}）`}</option>
            ))}
          </select>
          <span className="hmi-varlib__count hmi-muted tabular-nums">
            {filtered.length === tags.length ? `${tags.length} 项` : `${filtered.length}/${tags.length}`}
          </span>
        </div>
      )}

      {tags.length > 0 && (
        <p className="hmi-varlib__guide">拖到控件绑定，拖到空白处新建</p>
      )}

      <div className="hmi-library__list hmi-varlib__list">
        {tags.length === 0 ? (
          <p className="hmi-muted hmi-library__empty">暂无已保存变量。</p>
        ) : filtered.length === 0 ? (
          <p className="hmi-muted hmi-library__empty">没有匹配的变量。</p>
        ) : (
          <ul className="hmi-varlib__items">
            {slice.items.map((tag) => {
              const plan = variableWidget(tag)
              const canPlace = plan.ok && !disabled
              const displayName = tag.name || tag.id
              const typeText = formatAdsTypeDisplay(
                tag.dataType,
                tag.address?.ads?.rawType ?? tag.sourceMeta?.rawType,
              )
              const addButton = (
                <button
                  type="button"
                  className="hmi-icon-btn hmi-varlib__add"
                  disabled={!canPlace}
                  aria-label={plan.ok
                    ? `添加变量 ${displayName}（${tag.id}）`
                    : `不可添加变量 ${displayName}（${tag.id}）：${plan.reason}`}
                  onClick={() => {
                    if (canPlace) onAddVariable?.(tag.id)
                  }}
                >
                  <IconPlus size={14} />
                </button>
              )
              return (
                <li
                  key={tag.id}
                  className="hmi-varlib__card"
                  data-eligible={plan.ok}
                  data-disabled={disabled ? 'true' : undefined}
                  draggable={canPlace}
                  onDragStart={(event) => handleDragStart(event, tag, plan.ok)}
                  onDragEnd={handleDragEnd}
                >
                  <div className="hmi-varlib__top">
                    <div className="hmi-varlib__titles">
                      <span className="hmi-varlib__name" title={displayName}>{displayName}</span>
                      <span className="hmi-varlib__id tabular-nums" title={tag.id}>{tag.id}</span>
                    </div>
                    {plan.ok ? (
                      <Tooltip content={disabled ? '选择 AI 目标期间不可新建' : `新建${variableWidgetTargetLabel(plan.widgetId)}`}>
                        {canPlace ? addButton : <span className="hmi-toolbar__action">{addButton}</span>}
                      </Tooltip>
                    ) : addButton}
                  </div>
                  <div className="hmi-varlib__meta">
                    <span className="hmi-badge hmi-badge--micro tabular-nums">{typeText}</span>
                    {tag.unit ? <span className="hmi-varlib__unit tabular-nums">{tag.unit}</span> : null}
                    {tag.deviceId ? <span className="hmi-varlib__source-tag tabular-nums">{tag.deviceId}</span> : null}
                  </div>
                  {!plan.ok && <p className="hmi-varlib__reason">{plan.reason}</p>}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {slice.pageCount > 1 && (
        <nav className="hmi-varlib__pager" aria-label="变量列表分页">
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
            disabled={slice.page <= 1}
            onClick={() => setPage(slice.page - 1)}
          >
            上一页
          </button>
          <span className="hmi-muted tabular-nums">{slice.page} / {slice.pageCount}</span>
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
            disabled={slice.page >= slice.pageCount}
            onClick={() => setPage(slice.page + 1)}
          >
            下一页
          </button>
        </nav>
      )}
    </div>
  )
}
