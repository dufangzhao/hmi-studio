import { useMemo } from 'react'
import type { ReactNode } from 'react'
import type {
  DeviceDefinition,
  DiagnosticsReport,
  ScreenJson,
  TagDefinition,
  TagRefsResponse,
  TwinCatSnapshot,
} from '../../contracts'
import { SectionHint } from '../../components/SectionHint'
import { describeReferenceSource, mergeTagReferences, screenReferencesForTag } from '../tagRefs'
import { formatAdsTypeDisplay, mapAdsRawTypeToHmi } from '../tagType'
import { normalizeAdsSymbolKey } from './adsTree'
import type { SyncResult, SyncRow } from './twinCatSync'
import { compatibleRenameCandidates } from './twinCatSnapshotTree'
import type { SnapshotTreeIndex } from './twinCatSnapshotTree'

export type DiffFilter =
  | 'all'
  | 'changed'
  | 'new'
  | 'updated'
  | 'unchanged'
  | 'conflict'
  | 'missing'

export interface TagRefsLookup {
  loading: boolean
  data: TagRefsResponse | null
  error: string | null
}

export const DIFF_PAGE_SIZE = 80
export const MAX_BATCH_REFS = 15

const ROW_STATUS_META: Record<SyncRow['status'], { label: string; badge: string }> = {
  new: { label: '新增', badge: 'added' },
  updated: { label: '保留属性更新', badge: 'modified' },
  renamed: { label: '改名关联', badge: 'modified' },
  unchanged: { label: '保留（无变化）', badge: 'unchanged' },
  conflict: { label: '类型冲突', badge: 'error' },
  missing: { label: '缺失', badge: 'warn' },
  unknown: { label: '无法确认', badge: 'warn' },
  unsupported: { label: '不支持', badge: 'error' },
  blocked: { label: '已阻断', badge: 'error' },
}

function formatRowType(rawType?: string): string {
  if (!rawType) return '—'
  const mapped = mapAdsRawTypeToHmi(rawType)
  return mapped.ok ? formatAdsTypeDisplay(mapped.dataType, rawType) : rawType
}

function matchesDiffFilter(row: SyncRow, filter: DiffFilter): boolean {
  switch (filter) {
    case 'all': return true
    case 'changed': return row.changed
    case 'new': return row.status === 'new'
    case 'updated': return row.status === 'updated' || row.status === 'renamed'
    case 'unchanged': return row.status === 'unchanged'
    case 'conflict': return row.status === 'conflict' || row.status === 'blocked' || row.status === 'unsupported'
    case 'missing': return row.status === 'missing' || row.status === 'unknown'
  }
}

export interface TwinCatSyncPanelDiffProps {
  device: DeviceDefinition
  simulatorDevices: readonly { device: DeviceDefinition; twinCatTagCount: number }[]
  previousDeviceId: string
  onPreviousDeviceChange: (deviceId: string) => void
  defaultGroup: string
  onDefaultGroupChange: (group: string) => void
  snapshot: TwinCatSnapshot | null
  treeIndex: SnapshotTreeIndex | null
  hideSystem: boolean
  existingTagsById: ReadonlyMap<string, TagDefinition>
  existingOriginKeys: ReadonlySet<string>
  occupiedTargetKeys: ReadonlySet<string>
  syncResult: SyncResult | null
  renames: ReadonlyMap<string, string>
  markMissingIds: ReadonlySet<string>
  onAssignRename: (tagId: string, symbolPath: string) => void
  onClearRename: (tagId: string) => void
  onToggleMarkMissing: (tagId: string, checked: boolean) => void
  diffFilter: DiffFilter
  onDiffFilterChange: (filter: DiffFilter) => void
  diffPage: number
  onDiffPageChange: (page: number) => void
  draftScreen?: ScreenJson
  refsEnabled: boolean
  refsByTagId: Readonly<Record<string, TagRefsLookup>>
  onCheckTagRefs: (tagId: string) => void
  onCheckBatchRefs: (tagIds: readonly string[]) => void
  validateLoading: boolean
  validateReport: DiagnosticsReport | null
  applyError: string | null
  onApply: () => void
}

export function TwinCatSyncPanelDiff(props: TwinCatSyncPanelDiffProps) {
  const {
    device,
    simulatorDevices,
    previousDeviceId,
    defaultGroup,
    snapshot,
    treeIndex,
    hideSystem,
    existingTagsById,
    existingOriginKeys,
    occupiedTargetKeys,
    syncResult,
    renames,
    markMissingIds,
    diffFilter,
    diffPage,
    draftScreen,
    refsEnabled,
    refsByTagId,
    validateLoading,
    validateReport,
    applyError,
  } = props

  const rows = syncResult?.rows ?? []
  const errors = syncResult?.errors ?? []
  const isAdsTarget = device.protocol === 'beckhoff-ads'

  const counts = useMemo(() => {
    let changed = 0
    let added = 0
    let updated = 0
    let unchanged = 0
    let conflict = 0
    let missing = 0
    for (const row of rows) {
      if (row.changed) changed += 1
      if (row.status === 'new') added += 1
      else if (row.status === 'updated' || row.status === 'renamed') updated += 1
      else if (row.status === 'unchanged') unchanged += 1
      else if (row.status === 'conflict' || row.status === 'blocked' || row.status === 'unsupported') conflict += 1
      else if (row.status === 'missing' || row.status === 'unknown') missing += 1
    }
    return { total: rows.length, changed, added, updated, unchanged, conflict, missing }
  }, [rows])

  const filteredRows = useMemo(
    () => rows.filter(row => matchesDiffFilter(row, diffFilter)),
    [rows, diffFilter],
  )
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / DIFF_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, diffPage), pageCount)
  const pageStart = (safePage - 1) * DIFF_PAGE_SIZE
  const visibleRows = filteredRows.slice(pageStart, pageStart + DIFF_PAGE_SIZE)

  const usedRenameKeys = useMemo(
    () => new Set(Array.from(renames.values(), normalizeAdsSymbolKey)),
    [renames],
  )

  const affectedUncachedIds = useMemo(() => {
    if (!refsEnabled) return []
    const ids: string[] = []
    for (const row of visibleRows) {
      if (!row.tagId || !existingTagsById.has(row.tagId)) continue
      if (row.status === 'new' || row.status === 'unchanged') continue
      const state = refsByTagId[row.tagId]
      if (state?.loading || state?.data) continue
      ids.push(row.tagId)
      if (ids.length >= MAX_BATCH_REFS) break
    }
    return ids
  }, [visibleRows, existingTagsById, refsByTagId, refsEnabled])

  const canApply = Boolean(snapshot && syncResult && errors.length === 0 && counts.changed > 0 && !validateLoading)

  function renderValidationReport(report: DiagnosticsReport): ReactNode {
    const passed = report.errorCount === 0 && report.valid
    return (
      <div
        className={`hmi-alert hmi-alert--inline ${passed ? '' : 'hmi-alert--error'}`}
        role={passed ? 'status' : 'alert'}
      >
        <p className="hmi-tc-sync__alert-line">
          全表校验：{report.errorCount} 个错误 · {report.warningCount} 个警告
          {passed ? ' · 通过' : ' · 未通过，未应用到草稿'}
        </p>
        {report.diagnostics.length > 0 ? (
          <ul className="hmi-tag-import__list">
            {report.diagnostics.slice(0, 80).map((diagnostic, index) => (
              <li key={`${index}:${diagnostic.code}`}>
                [{diagnostic.severity === 'error' ? '错误' : '警告'}] {diagnostic.message.replaceAll('设备', '数据源')}
                <details><summary>技术详情</summary>{diagnostic.code} {diagnostic.path}</details>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    )
  }

  function renderRefsArea(tagId: string): ReactNode {
    const draftRefs = screenReferencesForTag(draftScreen, tagId)
    const lookup = refsByTagId[tagId]
    const merged = lookup?.data ? mergeTagReferences(lookup.data, draftRefs) : draftRefs
    const checkedServer = Boolean(lookup?.data)

    return (
      <div className="hmi-tc-sync__refs">
        <div className="hmi-tc-sync__refs-bar">
          {checkedServer ? (
            <span className="hmi-tc-sync__refs-count tabular-nums" data-in-use={merged.length > 0 ? 'true' : 'false'}>
              {merged.length > 0 ? `画面引用 ${merged.length} 处` : '未发现画面引用'}
              {lookup.data?.alarmEnabled ? ' · 已启用报警' : ''}
            </span>
          ) : draftRefs.length > 0 ? (
            <span className="hmi-tc-sync__refs-count tabular-nums" data-in-use="true">
              当前画面草稿引用 {draftRefs.length} 处
            </span>
          ) : (
            <span className="hmi-muted">画面引用未核对</span>
          )}
          {refsEnabled && !checkedServer ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              disabled={lookup?.loading}
              aria-label={`核对画面引用 ${tagId}`}
              onClick={() => props.onCheckTagRefs(tagId)}
            >
              {lookup?.loading ? '核对中…' : '核对画面引用'}
            </button>
          ) : null}
          {refsEnabled && lookup?.error ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              onClick={() => props.onCheckTagRefs(tagId)}
            >
              重试核对
            </button>
          ) : null}
        </div>
        {lookup?.error ? (
          <p className="hmi-tc-sync__inline-error" role="alert">{lookup.error}</p>
        ) : null}
        {merged.length > 0 ? (
          <ul className="hmi-tc-sync__refs-list">
            {merged.slice(0, 6).map((ref) => (
              <li key={`${ref.screenId}:${ref.nodeId}:${ref.slotKey}`}>
                {ref.screenTitle} · {ref.label}（{ref.slotKey}）· {describeReferenceSource(ref.source)}
              </li>
            ))}
            {merged.length > 6 ? <li className="hmi-muted">其余 {merged.length - 6} 处已省略</li> : null}
          </ul>
        ) : null}
      </div>
    )
  }

  function renderDiffRow(row: SyncRow, index: number): ReactNode {
    const meta = ROW_STATUS_META[row.status]
    const existingTag = row.tagId ? existingTagsById.get(row.tagId) : undefined
    const isExisting = Boolean(existingTag)
    const renameCandidates = row.status === 'missing' && existingTag && treeIndex
      ? compatibleRenameCandidates(
        treeIndex,
        existingTag,
        isAdsTarget,
        previousDeviceId || undefined,
        existingOriginKeys,
        occupiedTargetKeys,
        usedRenameKeys,
        row.suggestedPaths,
        hideSystem,
      )
      : null
    const alreadyMarkedMissing = existingTag?.sourceMeta?.status === 'missing'
    const isMarkedMissing = row.tagId ? markMissingIds.has(row.tagId) : false

    return (
      <li
        key={`${row.status}:${row.tagId ?? ''}:${row.symbolPath}:${index}`}
        className="hmi-tc-sync__diff-item"
        data-status={row.status}
        data-changed={row.changed ? 'true' : 'false'}
      >
        <div className="hmi-tc-sync__diff-head">
          <span className="hmi-tag-import__status" data-status={meta.badge}>{meta.label}</span>
          <span className="hmi-tc-sync__change-pill" data-changed={row.changed ? 'true' : 'false'}>
            {row.changed ? '将变更' : '无变更'}
          </span>
          <code className="hmi-tc-sync__diff-path">
            {row.status === 'renamed' && row.oldPath
              ? `${row.oldPath} → ${row.symbolPath}`
              : row.symbolPath}
          </code>
          <span className="hmi-ads-import__type" data-bindable={row.status === 'conflict' || row.status === 'unsupported' || row.status === 'blocked' ? 'false' : 'true'}>
            {row.status === 'conflict' && row.oldRawType
              ? `${formatRowType(row.oldRawType)} → ${formatRowType(row.rawType)}`
              : formatRowType(row.rawType ?? row.oldRawType)}
          </span>
        </div>

        {isExisting && existingTag ? (
          <div className="hmi-tc-sync__existing-line">
            <span>原有变量：<code>{existingTag.id}</code> · {existingTag.name}</span>
            {existingTag.deviceId !== device.id
              ? <span className="hmi-ads-import__badge" data-kind="array">来自 {existingTag.deviceId}</span>
              : null}
          </div>
        ) : row.tagId ? (
          <div className="hmi-tc-sync__existing-line">
            <span>新建编号：<code>{row.tagId}</code>（默认只读）</span>
          </div>
        ) : null}

        {row.reason ? (
          <p
            className="hmi-tc-sync__diff-reason"
            data-tone={row.status === 'conflict' || row.status === 'blocked' || row.status === 'unsupported'
              ? 'error'
              : row.status === 'unknown' || row.status === 'missing'
                ? 'warn'
                : 'muted'}
          >
            {row.reason}
          </p>
        ) : null}

        {row.status === 'missing' && row.tagId ? (
          <div className="hmi-tc-sync__missing-controls">
            <label className="hmi-tc-sync__rename-field">
              <span>改名关联</span>
              <select
                className="hmi-input"
                aria-label={`改名关联 ${row.tagId}`}
                value=""
                onChange={(event) => {
                  const targetPath = event.target.value
                  if (targetPath) props.onAssignRename(row.tagId!, targetPath)
                }}
              >
                <option value="">不关联改名</option>
                {renameCandidates && renameCandidates.suggested.length > 0 ? (
                  <optgroup label="推荐同型路径">
                    {renameCandidates.suggested.map(path => (
                      <option key={path} value={path}>{path}</option>
                    ))}
                  </optgroup>
                ) : null}
                {renameCandidates && renameCandidates.others.length > 0 ? (
                  <optgroup label="其他同型候选">
                    {renameCandidates.others.map(path => (
                      <option key={path} value={path}>{path}</option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            <label className="hmi-tagmanager__check">
              <input
                type="checkbox"
                aria-label={`标记缺失 ${row.tagId}`}
                checked={isMarkedMissing || alreadyMarkedMissing}
                disabled={alreadyMarkedMissing}
                onChange={(event) => props.onToggleMarkMissing(row.tagId!, event.target.checked)}
              />
              {alreadyMarkedMissing ? '已标记缺失' : '标记缺失（不删除变量）'}
            </label>
          </div>
        ) : null}

        {row.status === 'renamed' && row.tagId ? (
          <div className="hmi-tc-sync__missing-controls">
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              onClick={() => props.onClearRename(row.tagId!)}
            >
              取消改名关联
            </button>
          </div>
        ) : null}

        {isExisting && row.tagId ? renderRefsArea(row.tagId) : null}
      </li>
    )
  }

  return (
    <section className="hmi-ads-import__panel hmi-tc-sync__diff-panel" aria-label="变更核对与差异预览">
      <div className="hmi-tc-sync__panel-head">
        <span className="hmi-section-title">
          变更核对
          <SectionHint
            label="变更核对"
            content="保留既有变量的中文名、单位、报警、历史和画面绑定。冲突默认保留原配置，改名和缺失标记均需人工确认，绝不自动删除。"
          />
        </span>
        {snapshot ? (
          <span
            className="hmi-tc-sync__change-summary tabular-nums"
            data-has-changes={counts.changed > 0 ? 'true' : 'false'}
            role="status"
          >
            {counts.changed > 0 ? `将变更 ${counts.changed} 项` : '当前无变更'}
          </span>
        ) : null}
      </div>

      <div className="hmi-tc-sync__options">
        <label className="hmi-form__row">
          <span className="hmi-form__label">新增默认分组</span>
          <input
            className="hmi-input"
            aria-label="新增默认分组"
            placeholder="可选，例如 PLC"
            value={defaultGroup}
            onChange={event => props.onDefaultGroupChange(event.target.value)}
          />
        </label>
        {isAdsTarget && simulatorDevices.length > 0 ? (
          <label className="hmi-form__row">
            <span className="hmi-form__label">从模拟器转 ADS（可选）</span>
            <select
              className="hmi-input"
              aria-label="从模拟器迁移到 ADS"
              value={previousDeviceId}
              onChange={event => props.onPreviousDeviceChange(event.target.value)}
            >
              <option value="">不迁移（仅核对当前目标数据源）</option>
              {simulatorDevices.map(({ device: sim, twinCatTagCount }) => (
                <option key={sim.id} value={sim.id}>
                  {sim.id}（{twinCatTagCount} 个 TwinCAT 来源变量）
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {!snapshot ? (
        <p className="hmi-muted hmi-tc-sync__empty" role="status">
          读取编译文件、源码或点击「与 PLC 核对」后，在此查看新增、保留、冲突、改名与缺失差异。
        </p>
      ) : (
        <>
          <div className="hmi-tag-import__filters" role="group" aria-label="差异筛选">
            {([
              ['all', `全部 ${counts.total}`],
              ['changed', `有变更 ${counts.changed}`],
              ['new', `新增 ${counts.added}`],
              ['updated', `更新/改名 ${counts.updated}`],
              ['unchanged', `保留 ${counts.unchanged}`],
              ['conflict', `冲突/阻断 ${counts.conflict}`],
              ['missing', `缺失/待确认 ${counts.missing}`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="hmi-btn hmi-btn--tiny tabular-nums"
                aria-pressed={diffFilter === key}
                data-active={diffFilter === key ? 'true' : undefined}
                onClick={() => props.onDiffFilterChange(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {affectedUncachedIds.length > 0 ? (
            <div className="hmi-tc-sync__refs-toolbar">
              <button
                type="button"
                className="hmi-btn hmi-btn--tiny"
                onClick={() => props.onCheckBatchRefs(affectedUncachedIds)}
              >
                核对当前页受影响引用（{affectedUncachedIds.length}）
              </button>
            </div>
          ) : null}

          {errors.length > 0 ? (
            <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
              <ul className="hmi-tag-import__list">
                {errors.map((message, index) => <li key={index}>{message}</li>)}
              </ul>
            </div>
          ) : null}

          <div className="hmi-tc-sync__diff-scroll">
            {visibleRows.length === 0 ? (
              <p className="hmi-muted hmi-tc-sync__empty" role="status">
                {rows.length === 0
                  ? '尚未勾选变量，且当前目标数据源暂无待核对的缺失项。'
                  : '当前筛选条件下没有差异条目。'}
              </p>
            ) : (
              <ul className="hmi-tc-sync__diff-list">
                {visibleRows.map((row, idx) => renderDiffRow(row, pageStart + idx))}
              </ul>
            )}
          </div>

          {pageCount > 1 ? (
            <div className="hmi-tc-sync__pager">
              <span className="hmi-muted tabular-nums">
                第 {safePage} / {pageCount} 页 · 共 {filteredRows.length} 条
              </span>
              <div className="hmi-tag-import__actions">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  disabled={safePage <= 1}
                  onClick={() => props.onDiffPageChange(safePage - 1)}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  disabled={safePage >= pageCount}
                  onClick={() => props.onDiffPageChange(safePage + 1)}
                >
                  下一页
                </button>
              </div>
            </div>
          ) : null}

          <div className="hmi-tc-sync__apply-bar">
            <button
              type="button"
              className="hmi-btn hmi-btn--primary"
              disabled={!canApply}
              onClick={props.onApply}
            >
              {validateLoading ? '正在全表校验…' : '校验并应用到草稿'}
            </button>
            {counts.changed === 0 && errors.length === 0 ? (
              <span className="hmi-muted">无实际变更，无需写入草稿。</span>
            ) : null}
          </div>

          {validateReport ? renderValidationReport(validateReport) : null}
          {applyError ? (
            <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{applyError}</p>
          ) : null}
        </>
      )}
    </section>
  )
}
