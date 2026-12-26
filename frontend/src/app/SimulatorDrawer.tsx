import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { ControlCatalog, TagDefinition, TagQuality, TagRuntimeValue } from '../contracts'
import { formatTagValue, isQualityReliable } from '../core/quality'
import { apiClient } from '../services/apiClient'
import { formatAdsTypeDisplay } from '../tags/tagType'
import {
  IconCheck, IconChevronDown, IconClose, IconFilter, IconSearch, IconWarning,
} from './icons'
import {
  ALL_GROUPS_LABEL,
  UNGROUPED_LABEL,
  buildGroupPickerItems,
  buildTagGroupsSummary,
  describePausedSourcesSummary,
  isProtectedSimulationTag,
  isSameGroupSelection,
  isUngroupedTag,
  matchesGroupSelection,
  matchesTagQuery,
  normalizeQuery,
  protocolShortLabel,
  resolveEffectiveGroup,
  splitGroupPath,
  summarizePausedSources,
} from './simulatorGroups'
import type { GroupSelection } from './simulatorGroups'
import '../panels/panels.css'
import './simulatorDrawer.css'

const QUALITY_OPTIONS: { quality: TagQuality; label: string; hint: string }[] = [
  { quality: 'good', label: '正常', hint: '模拟正常读数，参与线路着色' },
  { quality: 'simulated', label: '仿真', hint: '使用仿真读数，参与线路着色' },
  { quality: 'bad', label: '断线', hint: '模拟通信中断，读数显示为 ----' },
  { quality: 'uncertain', label: '可疑', hint: '模拟不可靠读数，线路状态按未知处理' },
]

const ALL_SELECTION: GroupSelection = { kind: 'all' }

function isCalculatedOnly(tag: TagDefinition) {
  return Boolean(tag.derived && !(tag.derived.combineWithSource && tag.address))
}

export interface SimulatorDrawerProps {
  simulationValues?: Record<string, number | boolean | string>
  controlCatalog?: ControlCatalog
  tags: readonly TagDefinition[]
  values: Readonly<Record<string, TagRuntimeValue | undefined>>
  drift: boolean
  driftCount?: number
  onOpenDevice?: (id: string) => void
  driftPending: boolean
  onDriftChange: (enabled: boolean) => void
  onClose: () => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
  offline?: boolean
  onOfflineChange?: (checked: boolean) => void
  sourceBusy?: boolean
  fieldPaused?: boolean
}

function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false
  return Boolean(
    document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'),
  )
}

function isImeComposing(event: { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean } }): boolean {
  return Boolean(event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229)
}

function renderGroupPath(rawName: string) {
  const { prefix, leaf } = splitGroupPath(rawName)
  return (
    <>
      {prefix ? <span className="hmi-sim-group__prefix">{prefix}</span> : null}
      <span className="hmi-sim-group__leaf">{leaf}</span>
    </>
  )
}

export function SimulatorDrawer({
  tags,
  values,
  drift,
  driftCount,
  driftPending,
  onDriftChange,
  onClose,
  onNotify,
  controlCatalog,
  onOpenDevice,
  simulationValues,
  offline = true,
  onOfflineChange,
  sourceBusy = false,
  fieldPaused = false,
}: SimulatorDrawerProps) {
  const [query, setQuery] = useState('')
  const [selectedGroup, setSelectedGroup] = useState<GroupSelection>(ALL_SELECTION)
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupQuery, setGroupQuery] = useState('')
  const [activeOptionIndex, setActiveOptionIndex] = useState(0)
  const [pausedExpanded, setPausedExpanded] = useState(false)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [receipt, setReceipt] = useState<{ label: string } | null>(null)

  const groupRootRef = useRef<HTMLDivElement>(null)
  const groupTriggerRef = useRef<HTMLButtonElement>(null)
  const groupSearchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const groupListboxId = useId()

  const normalizedQuery = normalizeQuery(query)
  const hasSearchQuery = normalizedQuery.length > 0

  const groupsSummary = useMemo(
    () => buildTagGroupsSummary(tags, query),
    [tags, query],
  )

  const effectiveGroup = useMemo(
    () => resolveEffectiveGroup(selectedGroup, groupsSummary),
    [selectedGroup, groupsSummary],
  )

  // 当点表变更导致之前选中的分组被删除或已无未分组变量时，同步回退内部选态，避免同名分组重新出现时误恢复。
  useEffect(() => {
    if (!isSameGroupSelection(selectedGroup, effectiveGroup)) {
      setSelectedGroup(ALL_SELECTION)
    }
  }, [effectiveGroup, selectedGroup])

  const pickerItems = useMemo(
    () => buildGroupPickerItems(groupsSummary, groupQuery),
    [groupsSummary, groupQuery],
  )

  const safeActiveIndex = pickerItems.length === 0
    ? -1
    : Math.min(Math.max(activeOptionIndex, 0), pickerItems.length - 1)

  const rows = useMemo(() => {
    if (!offline) return []
    return tags.filter((tag) => (
      matchesGroupSelection(tag, effectiveGroup) && matchesTagQuery(tag, normalizedQuery)
    ))
  }, [offline, tags, effectiveGroup, normalizedQuery])

  const paused = useMemo(
    () => (offline ? summarizePausedSources(controlCatalog, tags, simulationValues) : []),
    [offline, controlCatalog, tags, simulationValues],
  )

  const showGroupSelector = offline && groupsSummary.groups.length > 0

  useEffect(() => {
    if (!receipt) return
    if (!offline) {
      setReceipt(null)
      return
    }
    const timer = setTimeout(() => setReceipt(null), 2000)
    return () => clearTimeout(timer)
  }, [receipt, offline])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [effectiveGroup, normalizedQuery])

  const closeGroupPicker = useCallback((restoreFocus = false) => {
    setGroupOpen(false)
    setGroupQuery('')
    if (restoreFocus) {
      groupTriggerRef.current?.focus?.({ preventScroll: true })
    }
  }, [])

  const openGroupPicker = useCallback((preferredIndex?: number) => {
    const initialItems = buildGroupPickerItems(groupsSummary, '')
    let nextIndex = 0
    if (typeof preferredIndex === 'number') {
      nextIndex = initialItems.length === 0 ? 0 : Math.min(Math.max(preferredIndex, 0), initialItems.length - 1)
    } else {
      const selectedIdx = initialItems.findIndex((item) => isSameGroupSelection(item.selection, effectiveGroup))
      nextIndex = selectedIdx >= 0 ? selectedIdx : 0
    }
    setGroupQuery('')
    setActiveOptionIndex(nextIndex)
    setGroupOpen(true)
  }, [effectiveGroup, groupsSummary])

  const selectGroupItem = useCallback((next: GroupSelection) => {
    setSelectedGroup(next)
    closeGroupPicker(true)
  }, [closeGroupPicker])

  const clearGroupFilter = useCallback(() => {
    setSelectedGroup(ALL_SELECTION)
    setGroupQuery('')
    setGroupOpen(false)
    groupTriggerRef.current?.focus?.({ preventScroll: true })
  }, [])

  // 切回现场模式或失去可用分组时立刻收起分组下拉与暂停明细。
  useEffect(() => {
    if (!offline || !showGroupSelector) {
      setGroupOpen(false)
      setGroupQuery('')
    }
    if (!offline) {
      setPausedExpanded(false)
    }
  }, [offline, showGroupSelector])

  useEffect(() => {
    if (paused.length <= 1 && pausedExpanded) {
      setPausedExpanded(false)
    }
  }, [paused.length, pausedExpanded])

  // 打开分组选择器时聚焦内部搜索框。
  useEffect(() => {
    if (!groupOpen) return
    groupSearchRef.current?.focus?.({ preventScroll: true })
  }, [groupOpen])

  // 捕获阶段优先拦截 Esc，确保分组下拉展开时先收起下拉，绝不误关外层抽屉或其它浮层。
  useEffect(() => {
    if (!groupOpen) return
    const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
    const hasDocument = typeof document !== 'undefined' && typeof document.addEventListener === 'function'

    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return
      if (hasOpenModalDialog()) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      closeGroupPicker(true)
    }

    const onPointerDown = (event: MouseEvent) => {
      if (!groupRootRef.current?.contains(event.target as Node)) {
        closeGroupPicker(false)
      }
    }

    const captureOptions = { capture: true }
    if (hasWindow) window.addEventListener('keydown', onWindowKeyDown, captureOptions)
    if (hasDocument) document.addEventListener('mousedown', onPointerDown)
    return () => {
      if (hasWindow) window.removeEventListener('keydown', onWindowKeyDown, captureOptions)
      if (hasDocument) document.removeEventListener('mousedown', onPointerDown)
    }
  }, [groupOpen, closeGroupPicker])

  // 键盘移动高亮项时滚入可视区域。
  useEffect(() => {
    if (!groupOpen || safeActiveIndex < 0) return
    const activeId = `${groupListboxId}-opt-${safeActiveIndex}`
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return
    document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' })
  }, [groupOpen, safeActiveIndex, groupListboxId])

  const moveHighlight = useCallback((delta: number) => {
    if (pickerItems.length === 0) return
    setActiveOptionIndex((current) => {
      const base = Math.min(Math.max(current, 0), pickerItems.length - 1)
      return (base + delta + pickerItems.length) % pickerItems.length
    })
  }, [pickerItems.length])

  const onGroupPickerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (isImeComposing(event)) return
    if (event.key === 'Escape' && groupOpen) {
      event.preventDefault()
      event.stopPropagation()
      closeGroupPicker(true)
      return
    }
    if (!groupOpen) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveHighlight(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveHighlight(-1)
    } else if (event.key === 'Home' && pickerItems.length > 0) {
      event.preventDefault()
      setActiveOptionIndex(0)
    } else if (event.key === 'End' && pickerItems.length > 0) {
      event.preventDefault()
      setActiveOptionIndex(pickerItems.length - 1)
    }
  }, [closeGroupPicker, groupOpen, moveHighlight, pickerItems.length])

  async function push(
    tag: TagDefinition,
    patch: { value?: TagDefinition['initialValue']; quality?: TagQuality },
  ): Promise<boolean> {
    if (!offline || sourceBusy || busy.has(tag.id)) return false
    if (isCalculatedOnly(tag) || isProtectedSimulationTag(tag, controlCatalog)) return false
    setBusy((current) => new Set(current).add(tag.id))
    try {
      const value = await apiClient.setSimulatorTag({ tagId: tag.id, ...patch })
      const display = formatTagValue(value, { unit: tag.unit, format: tag.format })
      setReceipt({ label: `${tag.name} · ${display}` })
      return true
    } catch (cause) {
      onNotify(`仿真写入失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
      return false
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(tag.id)
        return next
      })
    }
  }

  const fieldDevices = useMemo(
    () => (controlCatalog?.devices ?? []).filter((device) => device.protocol !== 'simulator'),
    [controlCatalog?.devices],
  )
  const selectedGroupLabel = effectiveGroup.kind === 'all'
    ? ALL_GROUPS_LABEL
    : effectiveGroup.kind === 'ungrouped'
      ? UNGROUPED_LABEL
      : effectiveGroup.name

  const selectedGroupBadge = useMemo(() => {
    if (effectiveGroup.kind === 'all') return `${groupsSummary.groups.length} 组`
    if (effectiveGroup.kind === 'ungrouped') return String(groupsSummary.ungroupedTotal)
    const found = groupsSummary.groups.find((item) => item.name === effectiveGroup.name)
    return found ? String(found.total) : '0'
  }, [effectiveGroup, groupsSummary])

  const activeOptionId = groupOpen && safeActiveIndex >= 0
    ? `${groupListboxId}-opt-${safeActiveIndex}`
    : undefined

  return (
    <aside className="hmi-drawer hmi-sim-drawer" aria-label="仿真变量面板" data-offline={offline}>
      <header className="hmi-sim-drawer__head">
        <div className="hmi-sim-drawer__title-wrap">
          <span className="hmi-drawer__title">仿真面板</span>
          <span role="status" className="hmi-sim-drawer__receipt">
            {offline && receipt && (
              <span title={receipt.label} aria-label={`已更新 ${receipt.label}`}>
                <IconCheck size={12} />已更新
              </span>
            )}
          </span>
        </div>
        {offline
          ? <span className="hmi-sim-drawer__count tabular-nums">{rows.length}/{tags.length}</span>
          : null}
        <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="收起仿真面板">
          <IconClose size={14} />
        </button>
      </header>

      {onOfflineChange
        ? (
          <div className="hmi-sim-mode-bar" data-offline={offline}>
            <Tooltip content="切换整个工程的数据来源。勾选后使用离线仿真数据，取消后切回现场模式。">
              <label
                className="hmi-sim-mode-bar__check"
                data-checked={offline}
                data-disabled={sourceBusy || busy.size > 0 || undefined}
              >
                <input
                  type="checkbox"
                  aria-label="离线模拟"
                  checked={offline}
                  disabled={sourceBusy || busy.size > 0}
                  onChange={(event) => {
                    if (!sourceBusy && busy.size === 0) onOfflineChange(event.currentTarget.checked)
                  }}
                />
                <span>离线模拟</span>
              </label>
            </Tooltip>
            <span className="hmi-sim-mode-bar__hint">
              {sourceBusy ? '正在同步…' : offline ? '仅使用仿真数据' : '现场模式'}
            </span>
          </div>
        )
        : null}

      {!offline
        ? (
          <div className="hmi-sim-live">
            <section className="hmi-sim-live__card" aria-label="现场模式状态">
              <h3 className="hmi-sim-live__title">
                {fieldPaused ? '采集已暂停' : '已启用现场数据源'}
              </h3>
              <p className="hmi-sim-live__desc">
                {fieldPaused
                  ? '当前没有启用的现场设备。'
                  : '请在点表管理中核对 PLC 连接状态和实际读数。'}
                {onOfflineChange && '勾选上方「离线模拟」后，可在这里调试变量。'}
              </p>
            </section>

            {fieldDevices.length > 0
              ? (
                <section className="hmi-sim-live__devices" aria-label="现场数据源概况">
                  <div className="hmi-sim-live__devices-head">
                    <span>现场数据源</span>
                    <span className="hmi-muted tabular-nums">
                      {fieldDevices.filter((item) => item.enabled).length}/{fieldDevices.length} 已启用
                    </span>
                  </div>
                  <ul className="hmi-sim-live__device-list">
                    {fieldDevices.map((device) => (
                      <li key={device.id} className="hmi-sim-live__device-item">
                        <span className="hmi-sim-live__device-info">
                          <span className="hmi-sim-live__device-id" title={device.id}>{device.id}</span>
                          <span className="hmi-sim-live__device-meta">{protocolShortLabel(device.protocol)}</span>
                        </span>
                        <span
                          className="hmi-sim-live__device-state"
                          data-enabled={device.enabled}
                        >
                          {device.enabled ? '已启用' : '已暂停'}
                        </span>
                        {onOpenDevice
                          ? (
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--tiny hmi-sim-notice__action-btn"
                              aria-label={`管理数据源 ${device.id}`}
                              onClick={() => onOpenDevice(device.id)}
                            >
                              {fieldDevices.length === 1 ? '管理数据源' : '管理'}
                            </button>
                          )
                          : null}
                      </li>
                    ))}
                  </ul>
                </section>
              )
              : null}
          </div>
        )
        : (
          <>
            <div className="hmi-sim-drift">
              <span className="hmi-sim-drift__label">
                <strong className="hmi-sim-drift__title">模拟遥测微波动</strong>
                <span className="hmi-sim-drift__sub">
                  {drift && driftCount !== undefined ? `${driftCount} 个变量参与 · ` : ''}
                  只读数值按初值 ±1.5% 波动
                </span>
              </span>
              <Tooltip content={drift ? '关闭演示微波动' : '开启演示微波动以生成动态曲线'}>
                <button
                  type="button"
                  className="hmi-switch hmi-switch--compact hmi-sim-drift__toggle"
                  data-on={drift}
                  disabled={driftPending || sourceBusy}
                  aria-label="模拟遥测微波动"
                  aria-pressed={drift}
                  onClick={() => onDriftChange(!drift)}
                >
                  <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
                  <span className="hmi-sim-row__state tabular-nums">
                    {driftPending ? '切换中…' : drift ? '开' : '关'}
                  </span>
                </button>
              </Tooltip>
            </div>

            {paused.length > 0 && (
              <div className="hmi-sim-notice" role="status">
                <div className="hmi-sim-notice__top">
                  <span className="hmi-sim-notice__icon"><IconWarning size={13} /></span>
                  <span className="hmi-sim-notice__summary" title={describePausedSourcesSummary(paused)}>
                    {paused.length === 1 ? `${paused[0].id} 已暂停采集` : `${paused.length} 个数据源已暂停采集`}
                  </span>
                  {paused.length === 1 ? (
                    onOpenDevice && (
                      <button type="button" className="hmi-btn hmi-btn--tiny hmi-sim-notice__action-btn"
                        onClick={() => onOpenDevice(paused[0].id)}>管理数据源</button>
                    )
                  ) : (
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny hmi-sim-notice__action-btn"
                      aria-expanded={pausedExpanded}
                      aria-label={pausedExpanded ? '收起已暂停数据源明细' : '展开已暂停数据源明细'}
                      onClick={() => setPausedExpanded(open => !open)}
                    >
                      {pausedExpanded ? '收起' : '查看明细'}
                    </button>
                  )}
                </div>
                {pausedExpanded && paused.length > 1 && (
                  <ul className="hmi-sim-notice__details">
                    {paused.map(item => (
                      <li key={item.id} className="hmi-sim-notice__detail-item">
                        <span className="hmi-sim-notice__detail-main">
                          <span className="hmi-sim-notice__detail-id" title={item.id}>{item.id}</span>
                          <span className="hmi-sim-notice__detail-reason">
                            {item.usesIndependentSim ? '使用独立仿真数据' : '读数不会波动'}
                          </span>
                        </span>
                        {onOpenDevice && (
                          <button type="button" className="hmi-btn hmi-btn--tiny hmi-sim-notice__action-btn"
                            aria-label={`管理数据源 ${item.id}`} onClick={() => onOpenDevice(item.id)}>管理</button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {drift && driftCount === 0 && paused.length === 0
              ? (
                <div className="hmi-sim-notice" role="status">
                  <div className="hmi-sim-notice__top">
                    <span className="hmi-sim-notice__icon"><IconWarning size={13} /></span>
                    <span className="hmi-sim-notice__summary">暂无可波动的测点</span>
                  </div>
                  <div className="hmi-sim-notice__meta">
                    请检查数值初值、读写权限和信号质量。
                  </div>
                </div>
              )
              : null}

            <div className="hmi-sim-filters">
              <label className="hmi-sim-search">
                <IconSearch size={13} />
                <input
                  className="hmi-sim-search__input"
                  type="search"
                  value={query}
                  aria-label="搜索仿真变量"
                  placeholder="搜索变量名称或编号、分组"
                  onChange={(event) => setQuery(event.target.value)}
                />
                {query
                  ? (
                    <button
                      type="button"
                      className="hmi-sim-clear-btn"
                      aria-label="清空搜索"
                      onClick={() => setQuery('')}
                    >
                      <IconClose size={11} />
                    </button>
                  )
                  : null}
              </label>

              {showGroupSelector
                ? (
                  <div
                    className="hmi-sim-group"
                    ref={groupRootRef}
                    onKeyDown={onGroupPickerKeyDown}
                    onBlur={event => {
                      if (groupOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeGroupPicker()
                    }}
                  >
                    <div className="hmi-sim-group__bar">
                      <Tooltip content={effectiveGroup.kind === 'group' ? effectiveGroup.name : undefined}>
                        <button
                          ref={groupTriggerRef}
                          type="button"
                          className="hmi-sim-group__trigger"
                          data-open={groupOpen}
                          data-filtered={effectiveGroup.kind !== 'all'}
                          aria-label={`按分组筛选，当前 ${selectedGroupLabel}`}
                          aria-haspopup="listbox"
                          aria-expanded={groupOpen}
                          aria-controls={groupOpen ? groupListboxId : undefined}
                          onClick={() => {
                            if (groupOpen) closeGroupPicker(false)
                            else openGroupPicker()
                          }}
                          onKeyDown={(event) => {
                            if (isImeComposing(event)) return
                            if (!groupOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                              event.preventDefault()
                              const totalOptions = 1 + groupsSummary.groups.length + (groupsSummary.ungroupedTotal > 0 ? 1 : 0)
                              openGroupPicker(event.key === 'ArrowUp' ? totalOptions - 1 : 0)
                            }
                          }}
                        >
                          <IconFilter size={12} className="hmi-sim-group__icon" />
                          <span className="hmi-sim-group__value">
                            {effectiveGroup.kind === 'group'
                              ? renderGroupPath(effectiveGroup.name)
                              : (
                                <span className={effectiveGroup.kind === 'all' ? 'hmi-sim-group__placeholder' : 'hmi-sim-group__leaf'}>
                                  {selectedGroupLabel}
                                </span>
                              )}
                          </span>
                          <span className="hmi-sim-group__badge tabular-nums">{selectedGroupBadge}</span>
                          <IconChevronDown size={12} className="hmi-sim-group__chevron" />
                        </button>
                      </Tooltip>

                      {effectiveGroup.kind !== 'all'
                        ? (
                          <Tooltip content="清除分组筛选">
                            <button
                              type="button"
                              className="hmi-sim-group__clear"
                              aria-label="清除分组筛选"
                              onClick={clearGroupFilter}
                            >
                              <IconClose size={12} />
                            </button>
                          </Tooltip>
                        )
                        : null}
                    </div>

                    {groupOpen
                      ? (
                        <div className="hmi-sim-group__popover" role="region" aria-label="选择变量分组">
                          <label className="hmi-sim-group__search">
                            <IconSearch size={12} />
                            <input
                              ref={groupSearchRef}
                              className="hmi-sim-search__input"
                              type="search"
                              role="combobox"
                              aria-autocomplete="list"
                              aria-expanded={groupOpen}
                              aria-controls={groupListboxId}
                              aria-activedescendant={activeOptionId}
                              aria-label="搜索分组"
                              placeholder="搜索分组名称…"
                              autoComplete="off"
                              spellCheck={false}
                              value={groupQuery}
                              onChange={(event) => {
                                setGroupQuery(event.target.value)
                                setActiveOptionIndex(0)
                              }}
                              onKeyDown={(event) => {
                                if (isImeComposing(event)) return
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  if (safeActiveIndex >= 0 && pickerItems[safeActiveIndex]) {
                                    selectGroupItem(pickerItems[safeActiveIndex].selection)
                                  }
                                }
                              }}
                            />
                            {groupQuery
                              ? (
                                <button
                                  type="button"
                                  className="hmi-sim-clear-btn"
                                  aria-label="清空分组搜索"
                                  onClick={() => {
                                    setGroupQuery('')
                                    setActiveOptionIndex(0)
                                    groupSearchRef.current?.focus?.({ preventScroll: true })
                                  }}
                                >
                                  <IconClose size={11} />
                                </button>
                              )
                              : null}
                          </label>

                          {pickerItems.length > 0
                            ? (
                              <ul
                                id={groupListboxId}
                                className="hmi-sim-group__list"
                                role="listbox"
                                aria-label="按分组过滤"
                              >
                                {pickerItems.map((item, index) => {
                                  const selected = isSameGroupSelection(effectiveGroup, item.selection)
                                  const highlighted = index === safeActiveIndex
                                  const optionId = `${groupListboxId}-opt-${index}`
                                  return (
                                    <li key={item.key} role="none">
                                      <button
                                        id={optionId}
                                        type="button"
                                        role="option"
                                        tabIndex={-1}
                                        aria-selected={selected}
                                        data-highlighted={highlighted}
                                        data-dim={(hasSearchQuery && item.matched === 0) || undefined}
                                        data-group-kind={item.selection.kind}
                                        className="hmi-sim-group__option"
                                        onMouseEnter={() => setActiveOptionIndex(index)}
                                        onClick={() => selectGroupItem(item.selection)}
                                        onKeyDown={(event) => {
                                          if (isImeComposing(event)) return
                                          if (event.key === 'Enter' || event.key === ' ') {
                                            event.preventDefault()
                                            selectGroupItem(item.selection)
                                          }
                                        }}
                                      >
                                        <span className="hmi-sim-group__option-check" aria-hidden="true">
                                          {selected ? <IconCheck size={12} /> : null}
                                        </span>
                                        <span
                                          className={
                                            item.rawName
                                              ? 'hmi-sim-group__option-text'
                                              : 'hmi-sim-group__option-text hmi-sim-group__option-text--plain'
                                          }
                                          title={item.rawName ?? item.label}
                                        >
                                          {item.rawName ? renderGroupPath(item.rawName) : item.label}
                                          {item.hint
                                            ? <span className="hmi-sim-group__option-hint">({item.hint})</span>
                                            : null}
                                        </span>
                                        <span className="hmi-sim-group__option-count tabular-nums">
                                          {hasSearchQuery ? `${item.matched}/${item.total}` : item.total}
                                        </span>
                                      </button>
                                    </li>
                                  )
                                })}
                              </ul>
                            )
                            : (
                              <div className="hmi-sim-group__empty">
                                <span>没有匹配的分组</span>
                                <button
                                  type="button"
                                  className="hmi-btn hmi-btn--tiny"
                                  onClick={() => {
                                    setGroupQuery('')
                                    setActiveOptionIndex(0)
                                    groupSearchRef.current?.focus?.({ preventScroll: true })
                                  }}
                                >
                                  清空
                                </button>
                              </div>
                            )}

                          {effectiveGroup.kind !== 'all'
                            ? (
                              <div className="hmi-sim-group__foot">
                                <span>Esc 收起</span>
                                <button
                                  type="button"
                                  className="hmi-btn hmi-btn--link"
                                  onClick={() => {
                                    setSelectedGroup(ALL_SELECTION)
                                    closeGroupPicker(true)
                                  }}
                                >
                                  清除分组筛选
                                </button>
                              </div>
                            )
                            : null}
                        </div>
                      )
                      : null}
                  </div>
                )
                : null}
            </div>

            <div ref={listRef} className="hmi-drawer__list hmi-sim-list">
              {rows.length === 0
                ? (
                  <div className="hmi-sim-empty">
                    <p>没有匹配的变量。</p>
                    {(hasSearchQuery || effectiveGroup.kind !== 'all')
                      ? (
                        <div className="hmi-sim-empty__actions">
                          {hasSearchQuery
                            ? (
                              <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setQuery('')}>
                                清空搜索
                              </button>
                            )
                            : null}
                          {effectiveGroup.kind !== 'all'
                            ? (
                              <button type="button" className="hmi-btn hmi-btn--tiny" onClick={clearGroupFilter}>
                                显示全部分组
                              </button>
                            )
                            : null}
                        </div>
                      )
                      : null}
                  </div>
                )
                : null}

              {rows.map((tag) => {
                const runtime = values[tag.id]
                const calculated = isCalculatedOnly(tag)
                const protectedCommand = isProtectedSimulationTag(tag, controlCatalog)
                const disabled = sourceBusy || busy.has(tag.id) || protectedCommand || calculated
                const formatted = formatTagValue(runtime, { unit: tag.unit, format: tag.format })
                const reliable = isQualityReliable(runtime?.quality)
                const knownBoolean = reliable && typeof runtime?.value === 'boolean'
                const showGroupTag = effectiveGroup.kind === 'all' && !isUngroupedTag(tag)
                return (
                  <div key={tag.id} className="hmi-sim-row" data-boolean={tag.dataType === 'bool'} data-quality={runtime?.quality ?? 'bad'}>
                    <div className="hmi-sim-row__head">
                      <span className="hmi-sim-row__name" title={tag.name}>{tag.name}</span>
                      {calculated ? <span className="hmi-badge">自动计算</span>
                        : protectedCommand ? <span className="hmi-badge">请从画面操作</span> : null}
                      <span className="hmi-badge hmi-badge--micro">
                        {formatAdsTypeDisplay(tag.dataType, tag.address?.ads?.rawType)}
                      </span>
                    </div>
                    <div className="hmi-sim-row__meta">
                      <span className="hmi-sim-row__id tabular-nums" title={tag.id}>{tag.id}</span>
                      {showGroupTag
                        ? <span className="hmi-sim-row__group-tag" title={tag.group}>{tag.group}</span>
                        : null}
                    </div>
                    <div className="hmi-sim-row__controls">
                      {tag.dataType === 'bool'
                        ? (
                          <Tooltip content={runtime?.value === true ? '将仿真值设为 FALSE' : '将仿真值设为 TRUE'}>
                            <button
                              type="button"
                              className="hmi-switch"
                              data-on={knownBoolean && runtime?.value === true}
                              disabled={disabled}
                              aria-label={`切换 ${tag.id} 的仿真值`}
                              aria-pressed={knownBoolean ? runtime?.value === true : 'mixed'}
                              onClick={() => void push(tag, { value: runtime?.value !== true })}
                            >
                              <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
                              <span className="hmi-sim-row__state tabular-nums">
                                {knownBoolean ? (runtime?.value ? 'TRUE' : 'FALSE') : '----'}
                              </span>
                            </button>
                          </Tooltip>
                        )
                        : tag.dataType === 'string'
                          ? (
                            <ValueEntry
                              kind="string"
                              initial={reliable && typeof runtime?.value === 'string' ? runtime.value : ''}
                              unit={tag.unit}
                              disabled={disabled}
                              onSubmit={(text) => push(tag, { value: text })}
                            />
                          )
                          : (
                            <ValueEntry
                              kind="number"
                              initial={reliable && typeof runtime?.value === 'number' ? String(runtime.value) : ''}
                              preview={reliable && typeof runtime?.value === 'number'
                                ? formatTagValue(runtime, { format: tag.format }) : ''}
                              unit={tag.unit}
                              disabled={disabled}
                              onSubmit={(text) => {
                                const trimmed = text.trim()
                                const parsed = Number(trimmed)
                                if (trimmed === '' || !Number.isFinite(parsed)) {
                                  onNotify('请输入合法数值', 'warn')
                                  return Promise.resolve(false)
                                }
                                return push(tag, { value: parsed })
                              }}
                            />
                          )}
                      {tag.dataType !== 'bool' && <span
                        className="hmi-sim-row__value tabular-nums"
                        data-quality={runtime?.quality ?? 'bad'}
                        title={formatted}
                      >
                        {formatted}
                      </span>}
                    </div>
                    <div className="hmi-sim-row__quality" role="group" aria-label={`${tag.name} 信号质量`}>
                      {QUALITY_OPTIONS.map((option) => (
                        <Tooltip key={option.quality} content={option.hint}>
                          <button
                            type="button"
                            className="hmi-quality-btn"
                            aria-pressed={runtime?.quality === option.quality}
                            data-active={runtime?.quality === option.quality}
                            data-quality={option.quality}
                            disabled={disabled}
                            onClick={() => void push(tag, { quality: option.quality })}
                          >
                            {option.label}
                          </button>
                        </Tooltip>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
    </aside>
  )
}

export function ValueEntry({ kind, initial, preview, unit, disabled, onSubmit }: {
  kind: 'number' | 'string'
  initial: string
  preview?: string
  unit?: string
  disabled: boolean
  onSubmit: (text: string) => Promise<boolean> | boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const text = draft ?? initial

  const submit = () => {
    if (disabled) return
    void Promise.resolve(onSubmit(text)).then((ok) => {
      if (ok && mountedRef.current) setDraft(null)
    })
  }

  return (
    <span className="hmi-num-entry">
      <input
        className="hmi-input hmi-input--num tabular-nums"
        value={draft ?? preview ?? initial}
        title={draft === null && preview && preview !== initial ? initial : undefined}
        onFocus={event => event.currentTarget.select()}
        inputMode={kind === 'number' ? 'decimal' : 'text'}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return
          if (event.key === 'Enter') {
            event.preventDefault()
            submit()
          } else if (event.key === 'Escape' && draft !== null) {
            event.preventDefault()
            event.stopPropagation()
            setDraft(null)
          }
        }}
        aria-label={kind === 'number' ? '写入数值' : '写入文本'}
      />
      {unit ? <span className="hmi-num-entry__unit" title={unit}>{unit}</span> : null}
      <button type="button" className="hmi-btn hmi-btn--tiny" disabled={disabled} onClick={submit}>
        应用
      </button>
    </span>
  )
}
