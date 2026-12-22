import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  AdsPreviewRequest, AdsPreviewResponse, AdsSymbolsRequest, AdsSymbolsResponse, AdsTestRequest, AdsTestResponse,
  DataSourceMode, DeviceStatusResponse, ModbusCodegenRequest, ModbusCodegenResponse, ModbusPlanRequest,
  ModbusPlanResponse, ScreenJson, TagRefsResponse, TagRuntimeValue, TagsJson, TagsVersion,
  TwinCatSnapshot,
} from '../contracts'
import { IconClose, IconRefresh, IconSave, IconWarning } from '../app/icons'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { HmiApiError } from '../services/apiClient'
import { cycleDialogTab, focusFirst } from './dialogFocus'
import type { CatalogDiff, CatalogDraft, EditableDevice, EditableTag, TagPatch } from './tagDraft'
import {
  accessLabel, applyTagPatch, canonicalJson, catalogFromVersion, cloneCatalog, deleteDeviceCandidate, diffCatalog,
  diffTotal, isCatalogDirty, planDeviceDelete, removeDevice, removeTag, removeTags, toTagsJson, upsertDevice, upsertTag,
} from './tagDraft'
import {
  BATCH_REF_CONCURRENCY, batchDeleteCandidate, describeBatchDeleteBlockers, findDraftScreenBlockers,
  findLocalBatchDeleteBlockers, findTagDependencyBlockers, mapWithConcurrency, pruneExactSelection, uniqueExactIds,
} from './tagBatchDelete'
import type { PageSize, TagFilterState, TagSort, TagSortKey } from './tagFilters'
import {
  DEFAULT_TAG_SORT, EMPTY_TAG_FILTERS, filterTags, groupOptions, paginate, sortTags, tagFilterCounts,
} from './tagFilters'
import type { CatalogIssue } from './tagValidation'
import {
  catalogIssueText, countIssues, hasBlockingIssue, issuesFromDiagnostics, issueKey, saveSummary,
  validateCatalog, validateDraftScreen,
} from './tagValidation'
import type { TagUsageReference } from './tagRefs'
import {
  isTagInUse, mergeTagReferences, screenReferencesForTag,
} from './tagRefs'
import { Tooltip } from '../components/Tooltip'
import { renderConfirmModal } from '../components/ConfirmModal'
import { useDeviceStatus } from './useDeviceStatus'
import { TagDeviceView } from './TagDeviceView'
import type { ModbusToolkitLaunchOptions, Tf6250DraftPref } from './TagDeviceView'
import { TagCreateForm, TagSignalDetail } from './TagSignalDetail'
import { TagSignalTable } from './TagSignalTable'
import { isInterlockCandidate } from './tagForm'
import { ADS_READ_LABEL, AdsImportPanel, TagImportWizard } from './import'
import type { TagImportWizardProps } from './import'
import { TWINCAT_SYNC_LABEL, TwinCatSyncPanel } from './import/TwinCatSyncPanel'
import { isModbusDevice } from './modbusMapping'
import { ModbusToolkitPanel } from './ModbusToolkitPanel'
import type { ModbusPlanApplyPayload, ModbusToolkitTab } from './ModbusToolkitPanel'
import { TagTwinCatExport } from './TagTwinCatExport'
import type { TagTwinCatExportProps } from './TagTwinCatExport'
import './tagManager.css'

/** 导入解析与校验函数直接沿用 B 的导入向导契约，不另行声明替身类型。 */
export type TagManagerParseFile = TagImportWizardProps['parseFile']
export type TagManagerValidate = TagImportWizardProps['validate']

export interface TagManagerProps {
  controlCatalog?: import('../contracts').ControlCatalog
  initial: TagsVersion
  signal: AbortSignal
  dataSourceMode: DataSourceMode
  observedTagsEtag: string | null
  readDeviceStatus: (signal: AbortSignal) => Promise<DeviceStatusResponse>
  values: Readonly<Record<string, TagRuntimeValue>>
  draftScreen?: ScreenJson
  parseFile: TagManagerParseFile
  exportFile: TagTwinCatExportProps['exportFile']
  validate: TagManagerValidate
  getRefs: (id: string, signal?: AbortSignal) => Promise<TagRefsResponse>
  onSave: (catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>
  onClose: () => void
  onReload: (signal: AbortSignal) => Promise<TagsVersion>
  /** 可选 ADS 连接测试回调；由 TagManagementDialog 注入并共享会话中止与权限守卫。 */
  testAds?: (body: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>
  /** 可选 ADS 在线变量树读取回调；与 `previewAdsImport` 同时提供时启用 ADS 导入来源。 */
  fetchAdsSymbols?: (body: AdsSymbolsRequest, signal: AbortSignal) => Promise<AdsSymbolsResponse>
  /** 可选 ADS 导入非破坏性预览回调。 */
  previewAdsImport?: (body: AdsPreviewRequest, signal: AbortSignal) => Promise<AdsPreviewResponse>
  /** 可选 TwinCAT 离线工程（.tmc/.tpy/XML/源码）解析回调；提供时在导入来源栏启用「TwinCAT 工程」。 */
  readTwinCatFiles?: (files: readonly File[], signal: AbortSignal) => Promise<TwinCatSnapshot>
  /** 可选 ADS 在线完整快照读取回调，供「TwinCAT 工程」主动与 PLC 核对使用。 */
  readAdsSnapshot?: (body: AdsTestRequest, signal: AbortSignal) => Promise<TwinCatSnapshot>
  /** 可选 Modbus 自动地址规划回调；仅返回预览，不自动保存。 */
  planModbus?: (body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>
  /** 可选倍福 TwinCAT GVL / ST 映射代码生成回调；无磁盘写入。 */
  generateModbusCode?: (body: ModbusCodegenRequest, signal: AbortSignal) => Promise<ModbusCodegenResponse>
  /** 从控件直达命令策略时定位的变量编号（按原始编号精确匹配，打开后跳到所在页并选中变量属性）。 */
  initialTagId?: string
  initialDeviceId?: string
}

type View = 'signals' | 'devices' | 'import' | 'export' | 'modbus'
type EditorState = { kind: 'new-tag' } | { kind: 'copy-tag'; sourceId: string } | { kind: 'new-device' } | null
type Tone = 'info' | 'success' | 'warn' | 'error'
interface Notice { tone: Tone; message: string }
interface RefsState { loading: boolean; error: string | null }
interface PendingSave { summary: string; issues: CatalogIssue[]; diagnostics: number; catalog: CatalogDraft; diff: CatalogDiff }
interface DeleteConfirm { kind: 'tag' | 'device'; id: string; removedTagIds: string[] }
interface BatchDeleteConfirm {
  ids: string[]
  snapshot: CatalogDraft
  draftScreenSignature: string
  warnings: CatalogIssue[]
}
type BatchRefResult =
  | { id: string; ok: true; data: TagRefsResponse }
  | { id: string; ok: false; cause: unknown }

const DEFAULT_TAG_PAGE_SIZE: PageSize = 50

function errorMessage(cause: unknown): string {
  if (cause instanceof HmiApiError && cause.code === 'INVALID_TAGS') {
    return '服务端校验未通过。请重新检查点表和画面引用。'
  }
  if (cause instanceof HmiApiError) return '请求未完成。请检查上位机服务和账号权限后重试。'
  if (cause instanceof TypeError) return '无法连接上位机服务。请检查网络后重试。'
  if (cause instanceof Error && cause.message) return cause.message
  return String(cause)
}

function isConflict(cause: unknown): boolean {
  if (cause instanceof HmiApiError) return cause.status === 409
  if (!cause || typeof cause !== 'object') return false
  const value = cause as { status?: unknown; code?: unknown; message?: unknown }
  if (value.status === 409 || value.code === 'TAGS_CONFLICT' || value.code === 'ETAG_MISMATCH') return true
  return typeof value.message === 'string' && /版本冲突|已被其他|已被更新|etag/i.test(value.message)
}

function isAbort(cause: unknown): boolean {
  return cause instanceof DOMException
    ? cause.name === 'AbortError'
    : Boolean(cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError')
}

function deviceDeleteConfirmMessage(id: string, removedTagIds: readonly string[]): string {
  if (removedTagIds.length === 0) {
    return `确认删除数据源 ${id}？将立即保存并即时生效，不影响其他未保存的草稿。`
  }
  const shown = removedTagIds.slice(0, 8).join('、')
  const more = removedTagIds.length > 8 ? '…' : ''
  return `确认删除数据源 ${id}？将立即保存并即时生效，同时删除草稿中已删除的 ${removedTagIds.length} 个变量（${shown}${more}）。其他未保存草稿不会被提交。`
}

function emptyDetail(): ReactElement {
  return (
    <aside className="hmi-tagmanager__detail hmi-tagmanager__detail--empty" aria-label="变量属性">
      <p className="hmi-muted">选择变量后可查看读数和配置。</p>
    </aside>
  )
}

function IssueList({ issues, tone }: { issues: readonly CatalogIssue[]; tone: 'error' | 'warn' }) {
  const filtered = issues.filter((issue) => issue.severity === tone)
  if (filtered.length === 0) return null
  return (
    <ul className={tone === 'error' ? 'hmi-tagmanager__error-list' : 'hmi-tagmanager__warn-list'} role={tone === 'error' ? 'alert' : 'status'}>
      {filtered.map((issue, index) => (
        <li key={issueKey(issue, index)}>
          {catalogIssueText(issue)}
          {issue.technical && <details><summary>技术详情</summary>{issue.technical}</details>}
        </li>
      ))}
    </ul>
  )
}

export function applyModbusPlanToDraft(current: CatalogDraft, payload: ModbusPlanApplyPayload): CatalogDraft {
  const assignedById = new Map(payload.assigned.map((item) => [item.tagId, item.address]))
  if (assignedById.size === 0) return current
  let changed = false
  const tags = current.tags.map((tag) => {
    if (tag.deviceId !== payload.deviceId) return tag
    const assignedAddress = assignedById.get(tag.id)
    if (!assignedAddress) return tag
    changed = true
    return {
      ...tag,
      address: { ...tag.address, modbus: structuredClone(assignedAddress) },
    }
  })
  return changed ? { ...current, tags } : current
}

export function TagManager(props: TagManagerProps) {
  const initial = useMemo(() => catalogFromVersion(props.initial), [props.initial])
  const initialTagSelection = useMemo(() => {
    const id = props.initialTagId
    if (!id || !initial.tags.some((tag) => tag.id === id)) return null
    const ordered = sortTags(filterTags(initial.tags, EMPTY_TAG_FILTERS, new Set()), DEFAULT_TAG_SORT, initial.devices)
    const index = ordered.findIndex((tag) => tag.id === id)
    return index < 0 ? null : { id, page: Math.floor(index / DEFAULT_TAG_PAGE_SIZE) + 1 }
  }, [initial, props.initialTagId])
  const [base, setBase] = useState<CatalogDraft>(() => cloneCatalog(initial))
  const [catalog, setCatalog] = useState<CatalogDraft>(() => cloneCatalog(initial))
  const [etag, setEtag] = useState(props.initial.etag)
  const [view, setView] = useState<View>(props.initialDeviceId ? 'devices' : 'signals')
  const [filters, setFilters] = useState<TagFilterState>(EMPTY_TAG_FILTERS)
  const [sort, setSort] = useState<TagSort>(DEFAULT_TAG_SORT)
  const [page, setPage] = useState(() => initialTagSelection?.page ?? 1)
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_TAG_PAGE_SIZE)
  const [selectedTagId, setSelectedTagId] = useState<string | null>(() => initialTagSelection?.id ?? null)
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(props.initialDeviceId ?? null)
  const [editor, setEditor] = useState<EditorState>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirm | null>(null)
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<string>>(() => new Set())
  const [batchDeleteConfirm, setBatchDeleteConfirm] = useState<BatchDeleteConfirm | null>(null)
  const [batchChecking, setBatchChecking] = useState(false)
  const [conflict, setConflict] = useState<string | null>(null)
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [reloadConfirm, setReloadConfirm] = useState(false)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [refsState, setRefsState] = useState<Record<string, RefsState>>({})
  const [refsGeneration, setRefsGeneration] = useState(0)
  const [deleteChecking, setDeleteChecking] = useState(false)
  const [importSource, setImportSource] = useState<'file' | 'ads' | 'twincat'>('file')
  const [fileDeviceId, setFileDeviceId] = useState<string | null>(null)
  const [fileOrigin, setFileOrigin] = useState<'signals' | 'devices'>('signals')
  const [modbusDeviceId, setModbusDeviceId] = useState<string | null>(null)
  const [modbusTab, setModbusTab] = useState<ModbusToolkitTab>('plan')
  const [modbusLaunchOptions, setModbusLaunchOptions] = useState<ModbusToolkitLaunchOptions | undefined>(undefined)
  const [tf6250Prefs, setTf6250Prefs] = useState<Record<string, Tf6250DraftPref>>({})
  const [modbusOrigin, setModbusOrigin] = useState<'signals' | 'devices'>('devices')
  const [modbusSession, setModbusSession] = useState(0)
  const [interlockPicker, setInterlockPicker] = useState<{
    targetTagId: string
    selectedIds: string[]
    savedFilters: TagFilterState
    savedPage: number
  } | null>(null)
  const interlockPickerRef = useRef(interlockPicker)
  interlockPickerRef.current = interlockPicker

  const exitInterlockPicker = useCallback((restoreFilters = true) => {
    const current = interlockPickerRef.current
    if (!current) return
    setInterlockPicker(null)
    if (restoreFilters) {
      setFilters(current.savedFilters)
      setPage(current.savedPage)
    }
  }, [])

  const dialogRef = useRef<HTMLDialogElement>(null)
  const signalsTabRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const catalogRef = useRef(catalog)
  const draftScreenRef = useRef(props.draftScreen)
  const etagRef = useRef(etag)
  const refsCache = useRef(new Map<string, TagRefsResponse>())
  const refsEpoch = useRef(0)
  const deleteEpoch = useRef(0)
  const batchEpoch = useRef(0)
  const batchAbort = useRef<AbortController | null>(null)
  const saveAbort = useRef<AbortController | null>(null)
  const reloadAbort = useRef<AbortController | null>(null)
  const closing = useRef(false)
  const getRefsRef = useRef(props.getRefs)
  getRefsRef.current = props.getRefs
  catalogRef.current = catalog
  draftScreenRef.current = props.draftScreen
  etagRef.current = etag

  const dirty = useMemo(() => isCatalogDirty(catalog, base), [catalog, base])
  const diff = useMemo(() => diffCatalog(base, catalog), [base, catalog])
  const unsavedSources = new Set([...diff.addedDevices, ...diff.modifiedDevices])
  const changedIds = useMemo(
    () => new Set([...diff.addedTags, ...diff.modifiedTags]),
    [diff],
  )
  const liveIssues = useMemo(
    () => [...validateCatalog(catalog), ...validateDraftScreen(catalog, props.draftScreen)],
    [catalog, props.draftScreen],
  )
  const liveCounts = useMemo(() => countIssues(liveIssues), [liveIssues])

  const activeInterlockPicker = view === 'signals' && !editor && interlockPicker && interlockPicker.targetTagId === selectedTagId
    ? interlockPicker
    : null
  const tablePool = useMemo(
    () => activeInterlockPicker
      ? catalog.tags.filter((tag) => isInterlockCandidate(tag, activeInterlockPicker.targetTagId))
      : catalog.tags,
    [catalog.tags, activeInterlockPicker],
  )
  const effectiveFilters = useMemo(
    () => activeInterlockPicker
      ? { ...filters, changedOnly: false, access: filters.access === 'wo' ? '' : filters.access }
      : filters,
    [filters, activeInterlockPicker],
  )
  const filtered = useMemo(() => filterTags(tablePool, effectiveFilters, changedIds), [tablePool, effectiveFilters, changedIds])
  const sorted = useMemo(() => sortTags(filtered, sort, catalog.devices), [filtered, sort, catalog.devices])
  const pageSlice = useMemo(() => paginate(sorted, page, pageSize), [sorted, page, pageSize])
  const groups = useMemo(() => groupOptions(tablePool), [tablePool])
  const counts = useMemo(() => tagFilterCounts(tablePool), [tablePool])
  const visibleTagId = pageSlice.items.some(tag => tag.id === selectedTagId) ? selectedTagId : null
  const detailVisible = Boolean(visibleTagId || activeInterlockPicker)
  const filteredIdSet = useMemo(() => new Set(filtered.map((tag) => tag.id)), [filtered])
  const visibleBatchSelectedIds = useMemo(
    () => pruneExactSelection(batchSelectedIds, filteredIdSet) as Set<string>,
    [batchSelectedIds, filteredIdSet],
  )
  // 导入向导只在草稿真正变化时换 catalog 引用；实时值刷新不会重置向导步骤。
  const importCatalog = useMemo(() => toTagsJson(catalog), [catalog])

  const selectedTag = useMemo(
    () => catalog.tags.find((tag) => tag.id === selectedTagId) ?? null,
    [catalog.tags, selectedTagId],
  )
  const copySource = editor?.kind === 'copy-tag'
    ? catalog.tags.find((tag) => tag.id === editor.sourceId) ?? null
    : null
  const selectedDevice = useMemo(
    () => catalog.devices.find((device) => device.id === selectedDeviceId) ?? null,
    [catalog.devices, selectedDeviceId],
  )

  const draftRefs: TagUsageReference[] = useMemo(
    () => selectedTag ? screenReferencesForTag(props.draftScreen, selectedTag.id) : [],
    [selectedTag, props.draftScreen],
  )
  const serverRefs = selectedTag ? refsCache.current.get(selectedTag.id) ?? null : null
  const mergedRefs = useMemo(() => mergeTagReferences(serverRefs, draftRefs), [serverRefs, draftRefs])
  const refsLoading = selectedTag ? refsState[selectedTag.id]?.loading ?? false : false
  const refsError = selectedTag ? refsState[selectedTag.id]?.error ?? null : null

  const busy = saving || checking || reloading || deleteChecking || batchChecking
  const fileView = view === 'import' || view === 'export'
  const adsImportAvailable = Boolean(props.fetchAdsSymbols && props.previewAdsImport)
  const twinCatSyncAvailable = Boolean(props.readTwinCatFiles)
  const modbusDevices = useMemo(
    () => catalog.devices.filter((device) => isModbusDevice(device)),
    [catalog.devices],
  )
  const modbusToolkitAvailable = Boolean(props.planModbus || props.generateModbusCode) && modbusDevices.length > 0

  const creating = editor?.kind === 'new-device'
  const filteredSource = catalog.devices.find(device => device.id === filters.deviceId)
  const fileDevice = importCatalog.devices.find(device => device.id === fileDeviceId)
  const showAdsImportSource = adsImportAvailable && (!fileDeviceId || fileDevice?.protocol === 'beckhoff-ads')
  const showTwinCatImportSource = twinCatSyncAvailable && (
    !fileDeviceId || fileDevice?.protocol === 'beckhoff-ads' || fileDevice?.protocol === 'simulator'
  )
  const exportCatalog = useMemo(() => {
    // A portable table has no screens. Preserve their effective inhibits on the exported command.
    const tags = importCatalog.tags.filter(tag => fileDeviceId === null || tag.deviceId === fileDeviceId).map(tag => {
      const blocks = props.controlCatalog?.screenBlocks.get(tag.id)
      return blocks?.length ? { ...tag, interlocks: [...new Set([...(tag.interlocks ?? []), ...blocks])] } : tag
    })
    return { ...importCatalog, tags, devices: importCatalog.devices.filter(item => fileDeviceId === null || item.id === fileDeviceId) }
  }, [fileDeviceId, importCatalog, props.controlCatalog])
  const statusSource = {
    signal: props.signal, mode: props.dataSourceMode, etag, observedEtag: props.observedTagsEtag,
    paused: busy || Boolean(pendingSave || deleteConfirm || batchDeleteConfirm || conflict || closeConfirm || reloadConfirm),
    read: props.readDeviceStatus,
  }
  const fileStatus = useDeviceStatus({ ...statusSource, paused: statusSource.paused || view !== 'import' })

  const notify = useCallback((message: string, tone: Tone = 'info') => setNotice({ tone, message }), [])

  const updateCatalog = useCallback((updater: (current: CatalogDraft) => CatalogDraft) => {
    setCatalog((current) => updater(current))
    setPendingSave(null)
    setDeleteConfirm(null)
    setBatchDeleteConfirm(null)
  }, [])

  const loadRefs = useCallback((tagId: string, force = false) => {
    if (!force && refsCache.current.has(tagId)) {
      setRefsState((current) => ({ ...current, [tagId]: { loading: false, error: null } }))
      return
    }
    const epoch = refsEpoch.current + 1
    refsEpoch.current = epoch
    setRefsState((current) => ({ ...current, [tagId]: { loading: true, error: null } }))
    void getRefsRef.current(tagId).then((data) => {
      if (!mounted.current || refsEpoch.current !== epoch) return
      refsCache.current.set(tagId, data)
      setRefsState((current) => ({ ...current, [tagId]: { loading: false, error: null } }))
    }, (cause: unknown) => {
      if (!mounted.current || refsEpoch.current !== epoch) return
      setRefsState((current) => ({
        ...current,
        [tagId]: { loading: false, error: `读取画面引用失败：${errorMessage(cause)}` },
      }))
    })
  }, [])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      refsEpoch.current += 1
      deleteEpoch.current += 1
      batchEpoch.current += 1
      batchAbort.current?.abort()
      saveAbort.current?.abort()
      reloadAbort.current?.abort()
    }
  }, [])

  // 原生模态：showModal 把窗口放入 top layer，焦点与指针都无法落到背后画布。
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const target = document.activeElement as HTMLElement | null
    closing.current = false
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal()
    } else {
      dialog.setAttribute('open', '')
    }
    searchRef.current?.focus({ preventScroll: true })
    return () => {
      closing.current = true
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      }
      if (target?.isConnected && !dialog.contains(target)) target.focus({ preventScroll: true })
    }
  }, [])

  // 防止脚本或旧事件把焦点移出窗口；关闭过程中不再拉回。
  useEffect(() => {
    if (typeof document === 'undefined') return
    const onFocusIn = (event: FocusEvent) => {
      if (closing.current) return
      const dialog = dialogRef.current
      if (!dialog?.open) return
      const target = event.target as Node | null
      if (target && (target === dialog || dialog.contains(target))) return
      focusFirst(dialog)
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => document.removeEventListener('focusin', onFocusIn, true)
  }, [])

  useEffect(() => {
    // 切换信号后旧请求可能已失效。再次选中时只复用已取得的引用。
    if (selectedTagId && view === 'signals') loadRefs(selectedTagId)
  }, [selectedTagId, view, refsGeneration, loadRefs])

  useEffect(() => {
    if (pageSlice.page !== page) setPage(pageSlice.page)
  }, [page, pageSlice.page])

  // 筛选、搜索或草稿变化隐藏已勾选变量时，立即从批量选择中剔除，避免误删不可见变量。
  useEffect(() => {
    if (visibleBatchSelectedIds !== batchSelectedIds) setBatchSelectedIds(visibleBatchSelectedIds)
  }, [visibleBatchSelectedIds, batchSelectedIds])

  const previousInitialTagId = useRef(props.initialTagId)
  useEffect(() => {
    if (previousInitialTagId.current === props.initialTagId) return
    previousInitialTagId.current = props.initialTagId
    const id = props.initialTagId
    if (!id) return
    const snapshot = catalogRef.current
    const tag = snapshot.tags.find((item) => item.id === id)
    if (!tag) return
    exitInterlockPicker(true)
    setBatchSelectedIds(new Set())
    cancelBatchDelete()
    setView('signals')
    setEditor(null)
    setFilters(EMPTY_TAG_FILTERS)
    setSelectedTagId(tag.id)
    const index = sortTags(snapshot.tags, sort, snapshot.devices).findIndex((item) => item.id === tag.id)
    setPage(index >= 0 ? Math.floor(index / pageSize) + 1 : 1)
  }, [props.initialTagId, exitInterlockPicker, sort, pageSize])

  // 从控件直达时，除选中变量外尽量滚动到「受控写入策略」并做轻量高亮。
  const initialLocateDone = useRef<string | null>(null)
  useEffect(() => {
    const initialId = props.initialTagId
    if (!initialId || view !== 'signals' || editor) return
    if (initialLocateDone.current === initialId) return
    if (selectedTagId !== initialId) {
      if (selectedTagId !== null) initialLocateDone.current = initialId
      return
    }
    const dialog = dialogRef.current
    if (!dialog) return
    initialLocateDone.current = initialId
    const detail = dialog.querySelector('.hmi-tagmanager__detail-scroll')
    const sections = detail ? Array.from(detail.querySelectorAll<HTMLElement>('.hmi-tagmanager__section')) : []
    const target = sections.find((section) =>
      section.querySelector('.hmi-section-title')?.textContent?.trim() === '受控写入策略')
    if (!target) return
    target.setAttribute('data-locate', 'write-policy')
    target.scrollIntoView?.({ block: 'start' })
  }, [props.initialTagId, selectedTagId, view, editor])

  const finishClose = useCallback(() => {
    closing.current = true
    batchEpoch.current += 1
    batchAbort.current?.abort()
    saveAbort.current?.abort()
    reloadAbort.current?.abort()
    props.onClose()
  }, [props.onClose])

  const requestClose = useCallback(() => {
    // Esc/关闭先收起最上层的窗口内确认条，再退出联锁选择模式，绝不直接丢弃草稿。
    if (batchDeleteConfirm) {
      if (!batchChecking) setBatchDeleteConfirm(null)
      return
    }
    if (batchChecking) {
      cancelBatchDelete()
      return
    }
    if (deleteConfirm) {
      setDeleteConfirm(null)
      return
    }
    if (reloadConfirm) {
      setReloadConfirm(false)
      return
    }
    if (closeConfirm) {
      setCloseConfirm(false)
      return
    }
    if (pendingSave) {
      setPendingSave(null)
      return
    }
    if (interlockPicker) {
      exitInterlockPicker(true)
      return
    }
    if (saving || checking || reloading) {
      notify('正在保存或校验，请等待完成后再关闭。', 'warn')
      return
    }
    if (dirty || creating) {
      setCloseConfirm(true)
      return
    }
    finishClose()
  }, [batchChecking, batchDeleteConfirm, checking, closeConfirm, deleteConfirm, dirty, creating, exitInterlockPicker, finishClose, interlockPicker, notify, pendingSave, reloadConfirm, reloading, saving])

  const createTagAndSelect = (tag: EditableTag) => {
    updateCatalog((current) => ({ ...current, tags: upsertTag(current.tags, tag) }))
    setEditor(null)
    setView('signals')
    setSelectedTagId(tag.id)
    setFilters(EMPTY_TAG_FILTERS)
    // 清除筛选后新行可能在后续页，详情与选中的行要同时可见。
    const index = sortTags([...catalog.tags, tag], sort, catalog.devices).indexOf(tag)
    setPage(Math.floor(index / pageSize) + 1)
    notify(`已新增 ${tag.id} 到草稿；保存后才会写入工程。`, 'success')
  }

  const applyPatch = (tag: EditableTag, patch: TagPatch) => {
    exitInterlockPicker(true)
    const next = applyTagPatch(tag, patch)
    updateCatalog((current) => ({ ...current, tags: upsertTag(current.tags, next) }))
    notify(`${tag.id} 的修改已进入草稿。`, 'success')
  }

  const removeTagFromDraft = (id: string) => {
    exitInterlockPicker(true)
    updateCatalog((current) => ({ ...current, tags: removeTag(current.tags, id) }))
    setDeleteConfirm(null)
    setSelectedTagId(null)
    setBatchSelectedIds((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
    refsCache.current.delete(id)
    notify(`已从草稿删除 ${id}；保存后才会影响工程。`, 'info')
  }

  const startDeleteTag = async (id: string) => {
    if (busy) return
    const dependencies = findTagDependencyBlockers(catalogRef.current, [id])
    if (dependencies.length > 0) {
      setSelectedTagId(id)
      setPendingSave(null)
      setNotice({
        tone: 'error',
        message: `${id} 不能删除：${describeBatchDeleteBlockers(dependencies)}。请先解除许可、联锁或心跳引用。`,
      })
      return
    }
    const epoch = deleteEpoch.current + 1
    deleteEpoch.current = epoch
    setDeleteChecking(true)
    setNotice(null)
    try {
      const server = refsCache.current.get(id) ?? await getRefsRef.current(id)
      if (!mounted.current || deleteEpoch.current !== epoch) return
      refsCache.current.set(id, server)
      const draft = screenReferencesForTag(props.draftScreen, id)
      if (isTagInUse(server, draft)) {
        setRefsState((current) => ({ ...current, [id]: { loading: false, error: null } }))
        setSelectedTagId(id)
        setPendingSave(null)
        setNotice({
          tone: 'error',
          message: `${id} 仍被 ${mergeTagReferences(server, draft).length} 处画面引用，不能删除。请先在画面中解除绑定。`,
        })
        return
      }
      setDeleteConfirm({ kind: 'tag', id, removedTagIds: [] })
    } catch (cause) {
      if (!mounted.current || deleteEpoch.current !== epoch) return
      notify(`无法读取画面引用，已阻止删除：${errorMessage(cause)}`, 'error')
    } finally {
      if (mounted.current && deleteEpoch.current === epoch) setDeleteChecking(false)
    }
  }

  function cancelBatchDelete() {
    batchEpoch.current += 1
    batchAbort.current?.abort()
    batchAbort.current = null
    setBatchChecking(false)
    setBatchDeleteConfirm(null)
  }

  async function fetchBatchRefs(ids: readonly string[], signal: AbortSignal): Promise<BatchRefResult[]> {
    return mapWithConcurrency(uniqueExactIds(ids), BATCH_REF_CONCURRENCY, async (id): Promise<BatchRefResult> => {
      try {
        const data = await getRefsRef.current(id, signal)
        return { id, ok: true, data }
      } catch (cause) {
        return { id, ok: false, cause }
      }
    })
  }

  function batchRefBlockers(results: readonly BatchRefResult[], draftScreen: ScreenJson | undefined): string[] {
    const blocked: string[] = []
    for (const item of results) {
      if (!item.ok) continue
      refsCache.current.set(item.id, item.data)
      const draft = screenReferencesForTag(draftScreen, item.id)
      if (!isTagInUse(item.data, draft)) continue
      blocked.push(`${item.id}（${mergeTagReferences(item.data, draft).length} 处画面引用）`)
    }
    return blocked
  }

  const startBatchDelete = async () => {
    if (busy || props.signal.aborted || activeInterlockPicker) return
    const snapshot = catalogRef.current
    const draftSnapshot = draftScreenRef.current
    const draftSignature = canonicalJson(draftSnapshot ?? null)
    const ids = uniqueExactIds([...visibleBatchSelectedIds])
    if (ids.length === 0) return
    const missing = ids.filter((id) => !snapshot.tags.some((tag) => tag.id === id))
    if (missing.length > 0) {
      setBatchSelectedIds((current) => pruneExactSelection(current, filteredIdSet) as Set<string>)
      notify(`已选变量已变化，请重新勾选后再删除：${missing.join('、')}`, 'warn')
      return
    }
    const localBlockers = findLocalBatchDeleteBlockers(snapshot, draftSnapshot, ids)
    if (localBlockers.length > 0) {
      notify(`不能批量删除：${describeBatchDeleteBlockers(localBlockers)}。请先解除引用或取消勾选。`, 'error')
      return
    }
    cancelBatchDelete()
    const epoch = batchEpoch.current + 1
    batchEpoch.current = epoch
    const controller = new AbortController()
    batchAbort.current = controller
    setBatchChecking(true)
    setNotice(null)
    try {
      const refsResults = await fetchBatchRefs(ids, controller.signal)
      if (!mounted.current || controller.signal.aborted || batchEpoch.current !== epoch) return
      const failure = refsResults.find((item) => !item.ok)
      if (failure && !failure.ok) {
        notify(`无法读取画面引用，已阻止批量删除：${errorMessage(failure.cause)}`, 'error')
        return
      }
      const blocked = batchRefBlockers(refsResults, draftSnapshot)
      if (blocked.length > 0) {
        notify(`${blocked.length} 个变量仍被画面引用。请先解除绑定或取消勾选。\n${blocked.slice(0, 4).join('、')}${blocked.length > 4 ? '…' : ''}`, 'error')
        return
      }
      if (catalogRef.current !== snapshot || canonicalJson(draftScreenRef.current ?? null) !== draftSignature) {
        notify('检查期间点表或画面草稿有变化，请重新检查后再删除。', 'warn')
        return
      }
      const candidate = batchDeleteCandidate(snapshot, ids)
      const report = await props.validate(toTagsJson(candidate), controller.signal)
      if (!mounted.current || controller.signal.aborted || batchEpoch.current !== epoch) return
      if (catalogRef.current !== snapshot || canonicalJson(draftScreenRef.current ?? null) !== draftSignature) {
        notify('检查期间点表或画面草稿有变化，请重新检查后再删除。', 'warn')
        return
      }
      const issues = issuesFromDiagnostics(report.diagnostics)
      const errors = issues.filter((issue) => issue.severity === 'error')
      if (!report.valid || report.errorCount > 0 || errors.length > 0) {
        const detail = errors[0] ? catalogIssueText(errors[0]) : '服务端判定删除后的点表无效。'
        notify(`批量删除未通过校验，未删除任何变量：${detail}`, 'error')
        return
      }
      setBatchDeleteConfirm({
        ids,
        snapshot,
        draftScreenSignature: draftSignature,
        warnings: issues.filter((issue) => issue.severity === 'warn'),
      })
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause) || batchEpoch.current !== epoch) return
      notify(`批量删除前检查失败，未删除任何变量：${errorMessage(cause)}`, 'error')
    } finally {
      if (batchAbort.current === controller) batchAbort.current = null
      if (mounted.current && batchEpoch.current === epoch) setBatchChecking(false)
    }
  }

  const confirmBatchDelete = async () => {
    const pending = batchDeleteConfirm
    if (!pending || busy || batchAbort.current) return
    const currentDraftSignature = canonicalJson(draftScreenRef.current ?? null)
    if (catalogRef.current !== pending.snapshot || currentDraftSignature !== pending.draftScreenSignature) {
      setBatchDeleteConfirm(null)
      notify('确认期间点表或画面草稿有变化，请重新检查后再删除。', 'warn')
      return
    }
    const localBlockers = findLocalBatchDeleteBlockers(pending.snapshot, draftScreenRef.current, pending.ids)
    if (localBlockers.length > 0) {
      setBatchDeleteConfirm(null)
      notify(`不能批量删除：${describeBatchDeleteBlockers(localBlockers)}。请先解除引用或取消勾选。`, 'error')
      return
    }
    const epoch = batchEpoch.current + 1
    batchEpoch.current = epoch
    const controller = new AbortController()
    batchAbort.current = controller
    setBatchChecking(true)
    try {
      const refsResults = await fetchBatchRefs(pending.ids, controller.signal)
      if (!mounted.current || controller.signal.aborted || batchEpoch.current !== epoch) return
      const failure = refsResults.find((item) => !item.ok)
      if (failure && !failure.ok) {
        setBatchDeleteConfirm(null)
        notify(`无法读取画面引用，已阻止批量删除：${errorMessage(failure.cause)}`, 'error')
        return
      }
      const blocked = batchRefBlockers(refsResults, draftScreenRef.current)
      if (blocked.length > 0) {
        setBatchDeleteConfirm(null)
        notify(`${blocked.length} 个变量仍被画面引用。请先解除绑定或取消勾选。\n${blocked.slice(0, 4).join('、')}${blocked.length > 4 ? '…' : ''}`, 'error')
        return
      }
      if (catalogRef.current !== pending.snapshot || canonicalJson(draftScreenRef.current ?? null) !== pending.draftScreenSignature) {
        setBatchDeleteConfirm(null)
        notify('确认期间点表或画面草稿有变化，请重新检查后再删除。', 'warn')
        return
      }
      applyBatchDelete(pending.ids)
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause) || batchEpoch.current !== epoch) return
      setBatchDeleteConfirm(null)
      notify(`批量删除复核失败，未删除任何变量：${errorMessage(cause)}`, 'error')
    } finally {
      if (batchAbort.current === controller) batchAbort.current = null
      if (mounted.current && batchEpoch.current === epoch) setBatchChecking(false)
    }
  }

  function applyBatchDelete(ids: readonly string[]) {
    const removed = new Set(uniqueExactIds(ids))
    updateCatalog((current) => ({ ...current, tags: removeTags(current.tags, removed) }))
    setBatchDeleteConfirm(null)
    setBatchSelectedIds((current) => {
      if (![...current].some((id) => removed.has(id))) return current
      const next = new Set(current)
      for (const id of removed) next.delete(id)
      return next
    })
    setSelectedTagId((current) => (current && removed.has(current) ? null : current))
    setEditor((current) => (current?.kind === 'copy-tag' && removed.has(current.sourceId) ? null : current))
    for (const id of removed) refsCache.current.delete(id)
    setRefsState((current) => {
      if (!Object.keys(current).some((id) => removed.has(id))) return current
      const next = { ...current }
      for (const id of removed) delete next[id]
      return next
    })
    notify(`已从草稿删除 ${removed.size} 个变量；保存后才会影响工程。`, 'info')
  }

  const uniqueSource = (id: string) => {
    if ([base, catalogRef.current].every(c => c.devices.filter(d => d.id === id).length === 1)) return true
    setDeleteConfirm(null)
    notify(`无法唯一确定数据源「${id}」，请检查编号是否重复或已删除。`, 'error')
    return false
  }

  const startDeleteDevice = (id: string) => {
    if (busy) return
    if (!uniqueSource(id)) return
    const plan = planDeviceDelete(base, catalogRef.current, id)
    if (plan.draftTagIds.length > 0) {
      const used = plan.draftTagIds
      notify(`${id} 被 ${used.length} 个变量引用，不能删除：${used.slice(0, 6).join('、')}${used.length > 6 ? '…' : ''}`, 'error')
      return
    }
    if (plan.reboundTagIds.length > 0) {
      const rebound = plan.reboundTagIds
      notify(
        `变量 ${rebound.slice(0, 6).join('、')}${rebound.length > 6 ? '…' : ''} 已改绑到其他数据源但尚未保存，请先保存后再删除数据源 ${id}。`,
        'warn',
      )
      return
    }
    setPendingSave(null)
    setNotice(null)
    setDeleteConfirm({ kind: 'device', id, removedTagIds: plan.removedTagIds })
  }

  const confirmDeleteDevice = async (id: string, confirmedRemovedIds: readonly string[]) => {
    if (busy || saveAbort.current || props.signal.aborted) return
    const baseSnapshot = base
    const draftSnapshot = catalogRef.current
    const draftScreen = draftScreenRef.current
    const draftScreenSignature = canonicalJson(draftScreen ?? null)
    if (!uniqueSource(id)) return
    const plan = planDeviceDelete(baseSnapshot, draftSnapshot, id)
    if (plan.draftTagIds.length > 0) {
      setDeleteConfirm(null)
      const used = plan.draftTagIds
      notify(`${id} 被 ${used.length} 个变量引用，不能删除：${used.slice(0, 6).join('、')}${used.length > 6 ? '…' : ''}`, 'error')
      return
    }
    if (plan.reboundTagIds.length > 0) {
      setDeleteConfirm(null)
      const rebound = plan.reboundTagIds
      notify(
        `变量 ${rebound.slice(0, 6).join('、')}${rebound.length > 6 ? '…' : ''} 已改绑到其他数据源但尚未保存，请先保存后再删除数据源 ${id}。`,
        'warn',
      )
      return
    }
    if (plan.removedTagIds.length !== confirmedRemovedIds.length ||
      plan.removedTagIds.some((tagId, index) => tagId !== confirmedRemovedIds[index])) {
      setDeleteConfirm(null)
      notify('草稿中的变量已变化，请重新确认后再删除数据源。', 'warn')
      return
    }
    const removedIds = plan.removedTagIds
    const candidate = deleteDeviceCandidate(baseSnapshot, id, removedIds)
    const draftScreenBlockers = removedIds.length > 0 ? findDraftScreenBlockers(draftScreen, removedIds) : []
    if (draftScreenBlockers.length > 0) {
      setDeleteConfirm(null)
      notify(`不能删除数据源 ${id}：${describeBatchDeleteBlockers(draftScreenBlockers)}。请先在画面中解除绑定。`, 'error')
      return
    }
    const draftWithoutTarget: CatalogDraft = { ...draftSnapshot, devices: removeDevice(draftSnapshot.devices, id) }
    const blockers = removedIds.length > 0
      ? [...findTagDependencyBlockers(candidate, removedIds), ...findTagDependencyBlockers(draftWithoutTarget, removedIds)]
        .filter((item, index, list) => list.findIndex(other =>
          other.kind === item.kind && other.tagId === item.tagId && other.message === item.message) === index)
      : []
    if (blockers.length > 0) {
      setDeleteConfirm(null)
      notify(`不能删除数据源 ${id}：${describeBatchDeleteBlockers(blockers)}。请先解除许可、联锁或心跳引用。`, 'error')
      return
    }
    const localError = validateCatalog(candidate).find(issue => issue.severity === 'error')
    if (localError) {
      setDeleteConfirm(null)
      notify(`数据源 ${id} 未删除。请检查：${catalogIssueText(localError)}`, 'error')
      return
    }
    const controller = new AbortController()
    saveAbort.current = controller
    setDeleteConfirm(null)
    setPendingSave(null)
    setSaving(true)
    setNotice(null)
    try {
      if (removedIds.length > 0) {
        const refsResults = await fetchBatchRefs(removedIds, controller.signal)
        if (!mounted.current || controller.signal.aborted || props.signal.aborted) return
        const failure = refsResults.find((item) => !item.ok)
        if (failure && !failure.ok) {
          notify(`无法读取画面引用，已阻止删除数据源 ${id}：${errorMessage(failure.cause)}`, 'error')
          return
        }
        const blocked = batchRefBlockers(refsResults, draftScreen)
        if (blocked.length > 0) {
          notify(`数据源 ${id} 未删除：其变量仍被画面引用（${blocked.join('、')}）。请先在画面中解除绑定。`, 'error')
          return
        }
      }
      if (!mounted.current || controller.signal.aborted || props.signal.aborted) return
      if (catalogRef.current !== draftSnapshot ||
        canonicalJson(draftScreenRef.current ?? null) !== draftScreenSignature) {
        notify('删除期间点表或画面草稿有变化，请重新确认后再删除。', 'warn')
        return
      }
      const payload = toTagsJson(candidate)
      const report = await props.validate(payload, controller.signal)
      if (!mounted.current || controller.signal.aborted || props.signal.aborted) return
      if (catalogRef.current !== draftSnapshot ||
        canonicalJson(draftScreenRef.current ?? null) !== draftScreenSignature) {
        notify('删除期间点表或画面草稿有变化，请重新确认后再删除。', 'warn')
        return
      }
      const issues = issuesFromDiagnostics(report.diagnostics)
      const errors = issues.filter((issue) => issue.severity === 'error')
      if (!report.valid || report.errorCount > 0 || errors.length > 0) {
        const detail = errors[0] ? catalogIssueText(errors[0]) : '服务端判定删除后的点表无效。'
        notify(`数据源 ${id} 未删除，校验未通过：${detail}`, 'error')
        return
      }
      const saved = await props.onSave(payload, etagRef.current, controller.signal)
      if (!mounted.current || controller.signal.aborted || props.signal.aborted) return
      const next = catalogFromVersion(saved)
      setBase(cloneCatalog(next))
      setEtag(saved.etag)
      setCatalog(current => ({
        ...current,
        devices: removeDevice(current.devices, id),
        tags: removedIds.length > 0 ? removeTags(current.tags, removedIds) : current.tags,
      }))
      setSelectedDeviceId(current => current === id ? null : current)
      setSelectedTagId(current => current !== null && removedIds.includes(current) ? null : current)
      setEditor(current => current?.kind === 'copy-tag' && removedIds.includes(current.sourceId) ? null : current)
      setFilters(current => current.deviceId === id ? { ...current, deviceId: '' } : current)
      setConflict(null)
      setPendingSave(null)
      refsCache.current.clear()
      setRefsState({})
      setRefsGeneration(current => current + 1)
      notify(removedIds.length > 0
        ? `数据源 ${id} 已删除并即时生效，同时删除 ${removedIds.length} 个变量。`
        : `数据源 ${id} 已删除并即时生效。`, 'success')
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause)) return
      if (isConflict(cause)) {
        setConflict('点表已被其他会话或 AI 保存为新版本。本地草稿已保留，不会被覆盖。')
      } else {
        notify(`删除数据源 ${id} 失败，草稿和工程保持原样：${errorMessage(cause)}`, 'error')
      }
    } finally {
      if (saveAbort.current === controller) saveAbort.current = null
      if (mounted.current) setSaving(false)
    }
  }

  const prepareSave = async () => {
    if (busy) return
    setDeleteConfirm(null)
    setPendingSave(null)
    const snapshot = catalogRef.current
    const local = [...validateCatalog(snapshot), ...validateDraftScreen(snapshot, props.draftScreen)]
    const pendingDiff = diffCatalog(base, snapshot)
    const summary = saveSummary(snapshot, pendingDiff)
    if (hasBlockingIssue(local)) {
      setPendingSave({ summary, issues: local, diagnostics: 0, catalog: snapshot, diff: pendingDiff })
      setNotice({ tone: 'error', message: '草稿还有必须修正的校验错误，尚未提交到服务端。' })
      return
    }
    const controller = new AbortController()
    saveAbort.current?.abort()
    saveAbort.current = controller
    setChecking(true)
    setNotice(null)
    try {
      const report = await props.validate(toTagsJson(snapshot), controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      if (catalogRef.current !== snapshot) {
        notify('校验期间点表有变化，请重新检查后保存。', 'warn')
        return
      }
      const server = issuesFromDiagnostics(report.diagnostics)
      if ((!report.valid || report.errorCount > 0) && !hasBlockingIssue(server)) {
        server.push({
          severity: 'error',
          code: 'SERVER_INVALID',
          message: '服务端判定当前候选点表无效，但没有返回具体诊断；请返回修改后重试。',
          field: 'catalog',
        })
      }
      setPendingSave({
        summary,
        issues: [...local, ...server],
        diagnostics: report.diagnostics.length,
        catalog: snapshot,
        diff: pendingDiff,
      })
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause)) return
      notify(`保存前校验失败，草稿仍保留：${errorMessage(cause)}`, 'error')
    } finally {
      if (saveAbort.current === controller) saveAbort.current = null
      if (mounted.current) setChecking(false)
    }
  }

  // 独立保存只使用磁盘基线。其余草稿不会随暂停或新建操作一起写入。
  const saveSource = async (source: EditableDevice, variables: EditableTag[] = [], create = false) => {
    if (busy || saveAbort.current || props.signal.aborted) return
    const existing = base.devices.find(item => item.id === source.id)
    if (create && (existing || catalog.devices.some(item => item.id === source.id))) {
      notify(`数据源编号 ${source.id} 已存在。请换一个编号。`, 'error')
      return
    }
    if (!create && !existing) {
      notify('请先保存数据源配置。', 'warn')
      return
    }
    const occupied = new Set([...base.tags, ...catalog.tags].map(tag => tag.id))
    if (variables.some(tag => tag.deviceId !== source.id || occupied.has(tag.id))) {
      notify('变量归属或编号冲突，请返回连接参数并重新选择。', 'error')
      return
    }
    const apply = (current: CatalogDraft): CatalogDraft => ({
      ...current,
      devices: create ? [...current.devices, source] : current.devices.map(item =>
        item.id === source.id ? { ...item, enabled: source.enabled } : item),
      tags: create ? [...current.tags, ...variables] : current.tags,
    })
    await persist(apply(base), { device: source, apply, create })
  }

  const confirmSave = async () => {
    const pending = pendingSave
    if (!pending || busy || saveAbort.current || hasBlockingIssue(pending.issues)) return
    if (pending.catalog !== catalogRef.current) {
      setPendingSave(null)
      notify('点表有新修改，请重新检查后保存。', 'warn')
      return
    }
    await persist(pending.catalog)
  }

  async function persist(snapshot: CatalogDraft, source?: {
    device: EditableDevice; apply: (draft: CatalogDraft) => CatalogDraft; create: boolean
  }) {
    const controller = new AbortController()
    saveAbort.current = controller
    setSaving(true)
    setNotice(null)
    try {
      const payload = toTagsJson(snapshot)
      if (source) {
        setPendingSave(null)
        setDeleteConfirm(null)
        const local = [...validateCatalog(snapshot), ...validateDraftScreen(snapshot, props.draftScreen)]
        const issue = local.find(item => item.severity === 'error')
        if (issue) {
          notify(`配置未保存。请检查：${catalogIssueText(issue)}`, 'error')
          return
        }
        const report = await props.validate(payload, controller.signal)
        if (!mounted.current || controller.signal.aborted || props.signal.aborted) return
        const error = report.diagnostics.find(item => item.severity === 'error')
        if (!report.valid || report.errorCount || error) {
          notify(`配置未保存。请检查数据源和变量地址。${error?.message.replaceAll('设备', '数据源') ?? ''}`, 'error')
          return
        }
      }
      const saved = await props.onSave(payload, etagRef.current, controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      const next = catalogFromVersion(saved)
      setBase(cloneCatalog(next))
      // 只替换本次已确认的草稿。迟到的保存结果不能覆盖之后的本地修改。
      setCatalog(current => source
        ? current === catalog && !dirty ? cloneCatalog(next) : source.apply(current)
        : current === snapshot ? cloneCatalog(next) : current)
      setEtag(saved.etag)
      setPendingSave(null)
      setConflict(null)
      refsCache.current.clear()
      setRefsState({})
      setRefsGeneration((current) => current + 1)
      if (source) {
        const { device } = source
        if (source.create) {
          setEditor(null)
          setSelectedDeviceId(device.id)
        }
        const simPlc = props.dataSourceMode === 'simulator' && device.protocol !== 'simulator'
        const message = simPlc
          ? (device.enabled
            ? '已启用，但当前工程处于仿真模式，不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。'
            : '已保存配置，当前未采集。工程处于仿真模式，即使恢复采集也不会持续读取现场 PLC；需现场读数时请先切换为现场数据模式。')
          : !device.enabled
            ? '未采集，可在数据源页恢复采集。'
            : '已请求采集，请查看状态灯。'
        notify(`${device.id} 已保存。${message}`, 'success')
      } else notify('本次确认的点表已保存。', 'success')
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause)) return
      setPendingSave(null)
      if (isConflict(cause)) {
        setConflict('点表已被其他会话或 AI 保存为新版本。本地草稿已保留，不会被覆盖。')
      } else {
        notify(`保存失败，草稿仍保留：${errorMessage(cause)}`, 'error')
      }
    } finally {
      if (saveAbort.current === controller) saveAbort.current = null
      if (mounted.current) setSaving(false)
    }
  }

  const doReload = async () => {
    if (busy || saveAbort.current) return
    const controller = new AbortController()
    reloadAbort.current = controller
    setReloading(true)
    setReloadConfirm(false)
    setCloseConfirm(false)
    setNotice(null)
    try {
      const version = await props.onReload(controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      const next = catalogFromVersion(version)
      setBase(cloneCatalog(next))
      setCatalog(cloneCatalog(next))
      setEtag(version.etag)
      setConflict(null)
      setPendingSave(null)
      setDeleteConfirm(null)
      cancelBatchDelete()
      setBatchSelectedIds(new Set())
      setEditor(null)
      setInterlockPicker(null)
      refsCache.current.clear()
      setRefsState({})
      setRefsGeneration((current) => current + 1)
      setSelectedTagId((current) => current && next.tags.some((tag) => tag.id === current) ? current : null)
      setFilters(EMPTY_TAG_FILTERS)
      setSelectedDeviceId((current) => current && next.devices.some((device) => device.id === current) ? current : null)
      setPage(1)
      notify(`已重新加载磁盘版本 ${version.etag}；本地草稿已丢弃。`, 'info')
    } catch (cause) {
      if (controller.signal.aborted || isAbort(cause)) return
      notify(`重新加载失败，本地草稿仍保留：${errorMessage(cause)}`, 'error')
    } finally {
      if (reloadAbort.current === controller) reloadAbort.current = null
      if (mounted.current) setReloading(false)
    }
  }

  const changeView = (next: View) => {
    if (busy || saveAbort.current || reloadAbort.current) return
    exitInterlockPicker(true)
    cancelBatchDelete()
    setPendingSave(null)
    setView(next)
    setEditor(null)
    setDeleteConfirm(null)
  }

  const closeFileView = () => {
    changeView(fileOrigin)
    if (fileOrigin === 'signals') signalsTabRef.current?.focus({ preventScroll: true })
  }

  function openFiles(next: 'import' | 'export', id: string | null, source: 'file' | 'ads' | 'twincat' = 'file') {
    if (busy || saveAbort.current || reloadAbort.current || creating) return
    setFileOrigin(view === 'devices' ? 'devices' : 'signals')
    setImportSource(source)
    setFileDeviceId(id)
    changeView(next)
  }

  const openAdsImport = (id: string) => openFiles('import', id, 'ads')

  function openModbusToolkit(
    deviceId: string | null = null,
    tab: ModbusToolkitTab = 'plan',
    options?: ModbusToolkitLaunchOptions,
  ) {
    if (busy || saveAbort.current || reloadAbort.current || creating || !modbusToolkitAvailable) return
    if (view !== 'modbus') setModbusOrigin(view === 'devices' ? 'devices' : 'signals')
    const resolvedId = deviceId ?? (filteredSource && isModbusDevice(filteredSource) ? filteredSource.id : null)
    setModbusDeviceId(resolvedId)
    setModbusTab(tab)
    setModbusLaunchOptions(options)
    setModbusSession((current) => current + 1)
    changeView('modbus')
  }

  const closeModbusToolkit = () => {
    changeView(modbusOrigin)
    if (modbusOrigin === 'signals') signalsTabRef.current?.focus({ preventScroll: true })
  }

  function applyModbusPlan(payload: ModbusPlanApplyPayload, summary: string) {
    if (props.signal.aborted || saveAbort.current || reloadAbort.current) return
    updateCatalog((current) => applyModbusPlanToDraft(current, payload))
    setSelectedTagId(null)
    setModbusDeviceId(payload.deviceId)
    notify(`${summary}，尚未保存。可继续生成倍福 GVL/ST 代码，或点击底部「保存…」写入工程。`, 'success')
  }

  function applyImport(next: TagsJson, summary: string) {
    if (props.signal.aborted || saveAbort.current || reloadAbort.current) return
    cancelBatchDelete()
    setBatchSelectedIds(new Set())
    setCatalog(current => cloneCatalog({ ...current, tags: next.tags as EditableTag[] }))
    setPendingSave(null)
    setDeleteConfirm(null)
    setEditor(null)
    setSelectedTagId(null)
    setFilters({ ...EMPTY_TAG_FILTERS, deviceId: fileDeviceId ?? '' })
    setPage(1)
    setView('signals')
    signalsTabRef.current?.focus({ preventScroll: true })
    notify(`${summary}，尚未保存。请点击底部保存写入工程。`, 'success')
  }

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (isOpenSelectTarget(event.target)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    cycleDialogTab(event)
    // 对话框内的按键不再传给画布的全局快捷键。
    event.stopPropagation()
  }

  const selectedIssueCount = liveIssues.length

  function cancelTagDelete() {
    if (deleteChecking) {
      deleteEpoch.current++
      setDeleteChecking(false)
    }
    if (deleteConfirm?.kind === 'tag') setDeleteConfirm(null)
  }

  function changePage(next: number) {
    cancelTagDelete()
    cancelBatchDelete()
    setPage(next)
  }

  function changeFilters(next: TagFilterState) {
    cancelBatchDelete()
    setFilters(next)
    changePage(1)
  }

  function filterItem(label: string, count: number, active: boolean, patch: Partial<TagFilterState>) {
    return (
      <button key={label} type="button" className="hmi-tagmanager__filter-item"
        aria-pressed={active} data-active={active ? 'true' : undefined}
        onClick={() => changeFilters({ ...filters, ...patch })}>
        <span>{label}</span>
        <span className="tabular-nums">{count}</span>
      </button>
    )
  }

  return (
    <dialog
      ref={dialogRef}
      className="hmi-dialog hmi-tagmanager"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hmi-tagmanager-title"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        requestClose()
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        requestClose()
      }}
      onKeyDown={onDialogKeyDown}
    >
      <header className="hmi-dialog__head hmi-tagmanager__head">
        <div className="hmi-tagmanager__brand">
          <span className="hmi-dialog__title" id="hmi-tagmanager-title">点表管理</span>
          <span className="hmi-dialog__sub">{view === 'devices' ? '新建、删除和启停数据源立即保存' : '变量修改在保存后生效'}</span>
        </div>
        <div className="hmi-tabs hmi-tagmanager__tabs" role="tablist" aria-label="点表视图">
          <button
            type="button"
            role="tab"
            ref={signalsTabRef}
            className="hmi-tab"
            aria-selected={view === 'signals'}
            data-active={view === 'signals' ? 'true' : undefined}
            disabled={busy || creating}
            onClick={() => {
              setInterlockPicker(null)
              changeFilters(EMPTY_TAG_FILTERS)
              if (view !== 'signals') changeView('signals')
            }}
          >
            全部变量 <span className="tabular-nums">{catalog.tags.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="hmi-tab"
            aria-selected={view === 'devices' || view === 'modbus'}
            data-active={view === 'devices' || view === 'modbus' ? 'true' : undefined}
            disabled={busy || creating}
            onClick={() => changeView('devices')}
          >
            数据源 <span className="tabular-nums">{catalog.devices.length}</span>
          </button>
          {view === 'signals' && filteredSource?.protocol === 'beckhoff-ads' && adsImportAvailable &&
            <button type="button" className="hmi-btn" disabled={busy}
              onClick={() => openAdsImport(filteredSource.id)}>{ADS_READ_LABEL}</button>}
        </div>
        <span className="hmi-badge hmi-tagmanager__dirty" data-dirty={dirty || creating ? 'true' : 'false'}>
          {creating ? '数据源尚未保存' : dirty ? `未保存 · ${diffTotal(diff)} 项` : '已与磁盘版本一致'}
        </span>
        <Tooltip content="关闭点表管理"><button type="button" className="hmi-icon-btn" aria-label="关闭点表管理" onClick={requestClose}>
          <IconClose size={15} />
        </button></Tooltip>
      </header>

      {notice
        ? <div className="hmi-tagmanager__notice" data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.message}</div>
        : null}
      {conflict
        ? (
          <div className="hmi-tagmanager__banner" data-tone="error" role="alert">
            <IconWarning size={14} />
            <span>{conflict}</span>
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setReloadConfirm(true)}>重新加载磁盘版本</button>
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setConflict(null)}>继续保留草稿</button>
          </div>
        )
        : null}

      <div className="hmi-tagmanager__body" data-view={view}>
        {view === 'signals'
          ? (
            <aside className="hmi-tagmanager__filters" aria-label="变量筛选">
              <div className="hmi-tagmanager__filter-section" role="group" aria-label="数据源">
                <div className="hmi-tagmanager__filter-title">数据源</div>
                {filterItem('全部数据源', tablePool.length, !filters.deviceId, { deviceId: '' })}
                {catalog.devices.map(({ id }) =>
                  filterItem(id, counts.devices.get(id) ?? 0, filters.deviceId === id, { deviceId: id }))}
              </div>
              <div className="hmi-tagmanager__filter-section" role="group" aria-label="分组">
                <div className="hmi-tagmanager__filter-title">分组</div>
                {filterItem('全部分组', tablePool.length, !filters.group, { group: '' })}
                {groups.map(({ group, count }) =>
                  filterItem(group, count, filters.group === group, { group }))}
              </div>
              <div className="hmi-tagmanager__filter-section" role="group" aria-label="权限">
                <div className="hmi-tagmanager__filter-title">权限</div>
                {filterItem('全部权限', tablePool.length, !effectiveFilters.access, { access: '' })}
                {(activeInterlockPicker ? (['ro', 'rw'] as const) : (['ro', 'rw', 'wo'] as const)).map(access =>
                  filterItem(accessLabel(access), counts.access[access], effectiveFilters.access === access, { access }))}
              </div>
              <div className="hmi-tagmanager__filter-section" role="group" aria-label="启用状态">
                <div className="hmi-tagmanager__filter-title">启用状态</div>
                {filterItem('已启用历史', counts.history, filters.history, { history: !filters.history })}
                {filterItem('已启用报警', counts.alarm, filters.alarm, { alarm: !filters.alarm })}
              </div>
            </aside>
          )
          : null}

        {view === 'signals'
          ? (
            <TagSignalTable
              tags={catalog.tags}
              page={pageSlice}
              pageSize={pageSize}
              filters={effectiveFilters}
              sort={sort}
              devices={catalog.devices}
              values={props.values}
              selectedId={visibleTagId}
              changedIds={changedIds}
              draftCount={catalog.tags.length}
              busy={busy}
              batchSelectedIds={activeInterlockPicker ? undefined : visibleBatchSelectedIds}
              onBatchToggle={activeInterlockPicker ? undefined : (id) => {
                cancelBatchDelete()
                setBatchSelectedIds((current) => {
                  const next = new Set(current)
                  if (next.has(id)) next.delete(id)
                  else next.add(id)
                  return next
                })
              }}
              onBatchTogglePage={activeInterlockPicker ? undefined : (ids, select) => {
                cancelBatchDelete()
                setBatchSelectedIds((current) => {
                  const next = new Set(current)
                  for (const id of ids) {
                    if (select) next.add(id)
                    else next.delete(id)
                  }
                  return next
                })
              }}
              onBatchClear={activeInterlockPicker ? undefined : () => {
                cancelBatchDelete()
                setBatchSelectedIds(new Set())
              }}
              onBatchDelete={activeInterlockPicker ? undefined : startBatchDelete}
              interlockPick={activeInterlockPicker && selectedTag ? {
                targetTagId: selectedTag.id,
                targetTagName: selectedTag.name,
                selectedIds: activeInterlockPicker.selectedIds,
                onToggle: (id) => {
                  setInterlockPicker((current) => {
                    if (!current || current.targetTagId !== selectedTag.id) return current
                    const exists = current.selectedIds.includes(id)
                    return {
                      ...current,
                      selectedIds: exists
                        ? current.selectedIds.filter((item) => item !== id)
                        : [...current.selectedIds, id],
                    }
                  })
                },
                onDone: () => exitInterlockPicker(true),
              } : null}
              onSelect={(id) => {
                cancelTagDelete()
                setInterlockPicker(null)
                setSelectedTagId(id)
                setEditor(null)
              }}
              onSort={(key: TagSortKey) => {
                cancelTagDelete()
                setSort((current) => current.key === key
                  ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
                  : { key, direction: 'asc' })
              }}
              onFilters={changeFilters}
              onPage={changePage}
              onPageSize={(size) => {
                setPageSize(size)
                changePage(1)
              }}
              onAdd={() => {
                setInterlockPicker(null)
                setEditor({ kind: 'new-tag' })
                setSelectedTagId(null)
                setDeleteConfirm(null)
              }}
              onCopy={() => {
                if (visibleTagId) {
                  setInterlockPicker(null)
                  setEditor({ kind: 'copy-tag', sourceId: visibleTagId })
                  setDeleteConfirm(null)
                }
              }}
              onDelete={() => {
                if (visibleTagId) void startDeleteTag(visibleTagId)
              }}
            >
              <Tooltip content={filteredSource ? `仅导入到数据源 ${filteredSource.id}` : '按文件中的数据源编号批量导入变量'}>
                <button type="button" className="hmi-btn" disabled={busy}
                  onClick={() => openFiles('import', filteredSource?.id ?? null)}>导入变量</button>
              </Tooltip>
              <Tooltip content={filteredSource ? `导出数据源 ${filteredSource.id} 的全部变量` : '导出工程中所有数据源的全部变量'}>
                <button type="button" className="hmi-btn" disabled={busy}
                  onClick={() => openFiles('export', filteredSource?.id ?? null)}>导出变量</button>
              </Tooltip>
            </TagSignalTable>
          )
          : null}

        {view === 'devices'
          ? (
            <TagDeviceView
              devices={catalog.devices}
              tags={catalog.tags}
              unsavedDeviceIds={[...unsavedSources]}
              statusSource={statusSource}
              selectedId={selectedDeviceId}
              mode={editor?.kind === 'new-device' ? 'new' : selectedDevice ? 'existing' : null}
              busy={busy}
              onSelect={(id) => {
                setSelectedDeviceId(id)
                setEditor(null)
              }}
              onAdd={() => {
                setPendingSave(null)
                setDeleteConfirm(null)
                setNotice(null)
                setEditor({ kind: 'new-device' })
                setSelectedDeviceId(null)
              }}
              onCreate={(device, variables) => saveSource(device, variables, true)}
              onToggle={id => {
                if (unsavedSources.has(id)) {
                  notify('请先保存该数据源的变更，再切换采集状态。', 'warn')
                  return
                }
                const device = base.devices.find(item => item.id === id)
                if (device) return saveSource({ ...device, enabled: !device.enabled })
              }}
              onOpenFile={id => openFiles('import', id)}
              onExport={id => openFiles('export', id)}
              online={props.fetchAdsSymbols && props.previewAdsImport ? {
                fetchAdsSymbols: props.fetchAdsSymbols, previewAdsImport: props.previewAdsImport, validate: props.validate,
              } : undefined}
              onApply={(device) => {
                updateCatalog((current) => ({ ...current, devices: upsertDevice(current.devices, device) }))
                notify(`数据源 ${device.id} 的修改已进入草稿。`, 'success')
              }}
              onDelete={() => {
                if (selectedDeviceId) startDeleteDevice(selectedDeviceId)
              }}
              onBack={() => setSelectedDeviceId(null)}
              onCancelCreate={() => { setEditor(null); setNotice(null) }}
              onTestAds={props.testAds}
              onBrowseAds={adsImportAvailable ? openAdsImport : undefined}
              onOpenModbusToolkit={modbusToolkitAvailable ? (id, tab, options) => openModbusToolkit(id, tab, options) : undefined}
              tf6250Prefs={tf6250Prefs}
              onTf6250PrefChange={(id, next) => setTf6250Prefs((current) => ({ ...current, [id]: next }))}
            />
          )
          : null}

        {view === 'import'
          ? (
            <div className="hmi-tagmanager__import">
              {showAdsImportSource || showTwinCatImportSource ? (
                <div className="hmi-ads-import__source-bar" role="group" aria-label="导入来源">
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--tiny"
                    aria-pressed={importSource === 'file'}
                    data-active={importSource === 'file' ? 'true' : undefined}
                    onClick={() => setImportSource('file')}
                  >
                    文件导入（Excel / CSV / TwinCAT XML）
                  </button>
                  {showTwinCatImportSource ? (
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny"
                      aria-pressed={importSource === 'twincat'}
                      data-active={importSource === 'twincat' ? 'true' : undefined}
                      onClick={() => setImportSource('twincat')}
                    >
                      {TWINCAT_SYNC_LABEL}
                    </button>
                  ) : null}
                  {showAdsImportSource ? (
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny"
                      aria-pressed={importSource === 'ads'}
                      data-active={importSource === 'ads' ? 'true' : undefined}
                      onClick={() => setImportSource('ads')}
                    >
                      {ADS_READ_LABEL}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {importSource === 'twincat' && showTwinCatImportSource ? (
                <TwinCatSyncPanel
                  key={fileDeviceId ?? 'twincat-default'}
                  catalog={importCatalog}
                  initialDeviceId={fileDeviceId}
                  lockedDeviceId={fileDeviceId ?? undefined}
                  readings={fileStatus.data?.devices}
                  unsavedDeviceIds={[...diff.addedDevices, ...diff.modifiedDevices]}
                  draftScreen={props.draftScreen}
                  readTwinCatFiles={props.readTwinCatFiles!}
                  readAdsSnapshot={props.readAdsSnapshot}
                  validate={props.validate}
                  getRefs={props.getRefs}
                  onApply={(next, summary) => applyImport(next, summary)}
                  onCancel={closeFileView}
                />
              ) : importSource === 'ads' && showAdsImportSource ? (
                <AdsImportPanel
                  key={fileDeviceId ?? 'ads-default'}
                  catalog={importCatalog}
                  initialDeviceId={fileDeviceId}
                  lockedDeviceId={fileDeviceId ?? undefined}
                  readings={fileStatus.data?.devices}
                  unsavedDeviceIds={[...diff.addedDevices, ...diff.modifiedDevices]}
                  fetchAdsSymbols={props.fetchAdsSymbols!}
                  previewAdsImport={props.previewAdsImport!}
                  validate={props.validate}
                  onApply={(next, summary) => {
                    const details = [
                      `新增 ${summary.createCount} 条`,
                      `保留属性更新 ${summary.preservedCount} 条`,
                    ]
                    if (summary.conflictCount > 0) details.push(`阻断类型冲突 ${summary.conflictCount} 条`)
                    if (summary.unsupportedCount > 0) details.push(`跳过不支持 ${summary.unsupportedCount} 条`)
                    applyImport(next, `ADS 导入已应用到草稿（${details.join('、')}）`)
                  }}
                  onCancel={closeFileView}
                />
              ) : (
                <TagImportWizard
                  lockedDeviceId={fileDeviceId ?? undefined}
                  mode={props.dataSourceMode}
                  readings={fileStatus.data?.devices}
                  catalog={importCatalog}
                  parseFile={props.parseFile}
                  validate={props.validate}
                  onApply={next => applyImport(next, `导入结果已应用到草稿（共 ${next.tags.length} 个变量）`)}
                  onCancel={closeFileView}
                />
              )}
            </div>
          )
          : null}

        {view === 'export' && (
          <div className="hmi-tagmanager__import">
            <TagTwinCatExport
              rulesPending={props.controlCatalog?.verified === false}
              catalog={exportCatalog}
              lockedDeviceId={fileDeviceId ?? undefined}
              signal={props.signal}
              exportFile={props.exportFile}
              onCancel={closeFileView}
            />
          </div>
        )}

        {view === 'modbus' && (
          <div className="hmi-tagmanager__import">
            <ModbusToolkitPanel
              key={modbusSession}
              catalog={importCatalog}
              initialDeviceId={modbusDeviceId}
              initialTab={modbusTab}
              initialBaseOffset={modbusLaunchOptions?.baseOffset}
              initialWordByteOrder16={modbusLaunchOptions?.wordByteOrder16}
              initialWordByteOrder32={modbusLaunchOptions?.wordByteOrder32}
              busy={busy}
              signal={props.signal}
              planModbus={props.planModbus}
              generateModbusCode={props.generateModbusCode}
              onApplyPlan={applyModbusPlan}
              onClose={closeModbusToolkit}
            />
          </div>
        )}

        {view === 'signals' && editor?.kind === 'new-tag'
          ? (
            <TagCreateForm
              mode="new"
              devices={catalog.devices}
              existingIds={catalog.tags.map((tag) => tag.id)}
              defaultDeviceId={filteredSource?.id ?? catalog.devices[0]?.id ?? ''}
              busy={busy}
              onCancel={() => setEditor(null)}
              onBack={() => setEditor(null)}
              onCreate={createTagAndSelect}
            />
          )
          : null}

        {/* 暂时筛掉原变量时，复制和编辑表单都保留输入，但不允许提交。 */}
        {view === 'signals' && editor?.kind === 'copy-tag' && copySource && (
          <div className="hmi-tagmanager__split" hidden={visibleTagId !== copySource.id}>
            <TagCreateForm
              mode="copy"
              source={copySource}
              devices={catalog.devices}
              existingIds={catalog.tags.map((tag) => tag.id)}
              defaultDeviceId={copySource.deviceId}
              busy={busy || visibleTagId !== copySource.id}
              onCancel={() => setEditor(null)}
              onBack={() => setEditor(null)}
              onCreate={createTagAndSelect}
            />
          </div>
        )}

        {view === 'signals' && !editor && selectedTag && (
          <div className="hmi-tagmanager__split" hidden={!detailVisible}>
            <TagSignalDetail
              key={`${selectedTag.id}:${JSON.stringify(selectedTag)}`}
              tag={selectedTag}
              tags={catalog.tags}
              devices={catalog.devices}
              values={props.values}
              refs={mergedRefs}
              refsLoading={refsLoading}
              refsError={refsError}
              busy={busy || !detailVisible}
              interlockPicker={{
                active: Boolean(activeInterlockPicker),
                selectedIds: activeInterlockPicker?.selectedIds ?? [],
                onStart: (currentIds) => {
                  const candidates = catalog.tags.filter((item) => isInterlockCandidate(item, selectedTag.id))
                  const keepDevice = filters.deviceId && candidates.some((item) => item.deviceId === filters.deviceId)
                  cancelBatchDelete()
                  setBatchSelectedIds(new Set())
                  setInterlockPicker({
                    targetTagId: selectedTag.id,
                    selectedIds: [...currentIds],
                    savedFilters: filters,
                    savedPage: page,
                  })
                  setFilters({
                    ...EMPTY_TAG_FILTERS,
                    deviceId: keepDevice ? filters.deviceId : '',
                  })
                  setPage(1)
                },
                onRemove: (id) => {
                  setInterlockPicker((current) => {
                    if (!current || current.targetTagId !== selectedTag.id) return current
                    if (!current.selectedIds.includes(id)) return current
                    return {
                      ...current,
                      selectedIds: current.selectedIds.filter((item) => item !== id),
                    }
                  })
                },
                onStop: () => exitInterlockPicker(true),
              }}
              onRetryRefs={() => loadRefs(selectedTag.id, true)}
              onApply={(patch) => applyPatch(selectedTag, patch)}
              onCopy={() => {
                exitInterlockPicker(true)
                setEditor({ kind: 'copy-tag', sourceId: selectedTag.id })
              }}
              onDelete={() => void startDeleteTag(selectedTag.id)}
              onBack={() => {
                exitInterlockPicker(true)
                setSelectedTagId(null)
              }}
            />
          </div>
        )}

        {view === 'signals' && editor?.kind !== 'new-tag' && !detailVisible ? emptyDetail() : null}
      </div>

      <footer className="hmi-dialog__foot hmi-tagmanager__foot">
        <span className="hmi-muted tabular-nums">
          全表 {catalog.tags.length} 个变量 · {catalog.devices.length} 个数据源
          {filtered.length !== catalog.tags.length ? ` · 当前筛选 ${filtered.length} 条` : ''}
        </span>
        <span className="hmi-muted" data-tone={liveCounts.errors ? 'error' : undefined}>
          {liveCounts.errors > 0
            ? `${liveCounts.errors} 个校验错误`
            : liveCounts.warnings > 0 ? `${liveCounts.warnings} 条提醒` : '本地校验通过'}
          {selectedIssueCount > 0 && liveCounts.errors > 0
            ? ` · ${selectedIssueCount} 项待处理`
            : ''}
        </span>
        <button
          type="button"
          className="hmi-btn"
          disabled={busy || fileView || creating}
          onClick={() => {
            if (dirty) setReloadConfirm(true)
            else void doReload()
          }}
        >
          <IconRefresh size={13} /> 重新加载
        </button>
        <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy || fileView || creating} onClick={() => void prepareSave()}>
          <IconSave size={13} /> {checking ? '校验中…' : '保存…'}
        </button>
        <button type="button" className="hmi-btn" disabled={saving || reloading} onClick={requestClose}>关闭</button>
      </footer>

      {pendingSave
        ? renderConfirmModal({
            title: '保存确认',
            subtitle: `原始版本 ${etag}`,
            ariaLabel: '保存确认',
            role: 'alertdialog',
            size: 'medium',
            tone: hasBlockingIssue(pendingSave.issues) ? 'danger' : 'primary',
            icon: hasBlockingIssue(pendingSave.issues) ? 'warning' : 'save',
            busy: saving,
            splitFooter: true,
            message: pendingSave.summary,
            onCancel: () => { if (!saving) setPendingSave(null) },
            children: (
              <>
                <div className="hmi-confirm-modal__detail hmi-tagmanager__save-changes">
                  {pendingSave.diff.addedTags.length > 0 ? <span><b>新增</b> {pendingSave.diff.addedTags.slice(0, 12).join('、')}{pendingSave.diff.addedTags.length > 12 ? '…' : ''}</span> : null}
                  {pendingSave.diff.modifiedTags.length > 0 ? <span><b>修改</b> {pendingSave.diff.modifiedTags.slice(0, 12).join('、')}{pendingSave.diff.modifiedTags.length > 12 ? '…' : ''}</span> : null}
                  {pendingSave.diff.removedTags.length > 0 ? <span><b>删除</b> {pendingSave.diff.removedTags.slice(0, 12).join('、')}{pendingSave.diff.removedTags.length > 12 ? '…' : ''}</span> : null}
                  {pendingSave.diff.addedDevices.length + pendingSave.diff.modifiedDevices.length + pendingSave.diff.removedDevices.length > 0
                    ? <span><b>数据源变更</b> {[...pendingSave.diff.addedDevices, ...pendingSave.diff.modifiedDevices, ...pendingSave.diff.removedDevices].join('、')}</span>
                    : null}
                  {pendingSave.diff.addedTags.length + pendingSave.diff.modifiedTags.length + pendingSave.diff.removedTags.length === 0
                    ? <span className="hmi-muted">变量没有字段变化。</span>
                    : null}
                </div>
                <IssueList issues={pendingSave.issues} tone="error" />
                <IssueList issues={pendingSave.issues} tone="warn" />
                {pendingSave.issues.length === 0
                  ? <p className="hmi-muted">本地结构与服务端校验均未发现问题。保存仍会重新核对磁盘版本与画面绑定。</p>
                  : null}
              </>
            ),
            footer: (
              <>
                <button type="button" className="hmi-btn" disabled={saving} autoFocus onClick={() => setPendingSave(null)}>返回修改</button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--primary"
                  disabled={hasBlockingIssue(pendingSave.issues) || saving}
                  onClick={() => void confirmSave()}
                >
                  {saving ? '正在保存…' : '确认保存完整点表'}
                </button>
              </>
            ),
          })
        : null}

      {reloadConfirm
        ? renderConfirmModal({
            title: '确认重新加载磁盘版本',
            ariaLabel: '确认重新加载',
            role: 'alertdialog',
            tone: 'warn',
            icon: 'warning',
            busy: reloading,
            splitFooter: true,
            message: `重新加载会丢弃当前草稿中的 ${diffTotal(diff)} 项修改，且无法恢复。`,
            onCancel: () => { if (!reloading) setReloadConfirm(false) },
            footer: (
              <>
                <button type="button" className="hmi-btn" disabled={reloading} autoFocus onClick={() => setReloadConfirm(false)}>取消</button>
                <button type="button" className="hmi-btn hmi-btn--danger" disabled={reloading} onClick={() => void doReload()}>确认重新加载</button>
              </>
            ),
          })
        : null}

      {closeConfirm
        ? renderConfirmModal({
            title: '确认关闭点表管理',
            ariaLabel: '确认关闭',
            role: 'alertdialog',
            tone: 'warn',
            icon: 'warning',
            splitFooter: true,
            message: '还有未保存的点表修改。关闭会丢弃草稿，但不会影响已保存的画面和点表。',
            onCancel: () => setCloseConfirm(false),
            footer: (
              <>
                <button type="button" className="hmi-btn" autoFocus onClick={() => setCloseConfirm(false)}>继续编辑</button>
                <button type="button" className="hmi-btn hmi-btn--danger" onClick={finishClose}>丢弃并关闭</button>
              </>
            ),
          })
        : null}

      {batchDeleteConfirm
        ? renderConfirmModal({
            title: '确认批量删除变量',
            ariaLabel: '确认批量删除',
            role: 'alertdialog',
            tone: 'danger',
            icon: 'trash',
            busy: batchChecking,
            splitFooter: true,
            message: `确认从草稿删除以下 ${batchDeleteConfirm.ids.length} 个变量？仅修改草稿，不会自动保存；保存时仍走原校验与确认。`,
            onCancel: () => { if (!batchChecking) setBatchDeleteConfirm(null) },
            children: (
              <>
                <ul className="hmi-tagmanager__batch-list" aria-label="待删除变量">
                  {batchDeleteConfirm.ids.map((id) => <li key={id}><code>{id}</code></li>)}
                </ul>
                <IssueList issues={batchDeleteConfirm.warnings} tone="warn" />
              </>
            ),
            footer: (
              <>
                <button
                  type="button"
                  className="hmi-btn"
                  disabled={batchChecking}
                  autoFocus
                  onClick={() => { if (!batchChecking) setBatchDeleteConfirm(null) }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--danger"
                  disabled={batchChecking}
                  onClick={() => void confirmBatchDelete()}
                >
                  {batchChecking ? '正在复核…' : `确认删除 ${batchDeleteConfirm.ids.length} 个变量`}
                </button>
              </>
            ),
          })
        : null}

      {deleteConfirm
        ? renderConfirmModal({
            title: deleteConfirm.kind === 'tag' ? '确认删除变量' : '确认删除数据源',
            ariaLabel: '确认删除',
            role: 'alertdialog',
            tone: 'danger',
            icon: 'trash',
            busy,
            splitFooter: true,
            message: deleteConfirm.kind === 'tag'
              ? `确认从草稿删除变量 ${deleteConfirm.id}？保存后才会影响工程。`
              : deviceDeleteConfirmMessage(deleteConfirm.id, deleteConfirm.removedTagIds),
            onCancel: () => { if (!busy) setDeleteConfirm(null) },
            footer: (
              <>
                <button type="button" className="hmi-btn" disabled={busy} autoFocus onClick={() => setDeleteConfirm(null)}>取消</button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--danger"
                  disabled={busy}
                  onClick={() => {
                    if (deleteConfirm.kind === 'tag') removeTagFromDraft(deleteConfirm.id)
                    else void confirmDeleteDevice(deleteConfirm.id, deleteConfirm.removedTagIds)
                  }}
                >
                  确认删除
                </button>
              </>
            ),
          })
        : null}
    </dialog>
  )
}
