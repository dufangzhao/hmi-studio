import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from 'react'
import type {
  DataSourceMode, DeviceStatusResponse, ScreenJson, TagRefsResponse, TagRuntimeValue, TagsJson, TagsVersion,
} from '../contracts'
import { IconClose, IconRefresh, IconSave, IconWarning } from '../app/icons'
import { HmiApiError } from '../services/apiClient'
import { cycleDialogTab, focusFirst } from './dialogFocus'
import type { CatalogDiff, CatalogDraft, EditableTag, TagPatch } from './tagDraft'
import {
  applyTagPatch, catalogFromVersion, cloneCatalog, diffCatalog, diffTotal, isCatalogDirty, removeDevice, removeTag,
  tagsUsingDevice, toTagsJson, upsertDevice, upsertTag,
} from './tagDraft'
import type { PageSize, TagFilterState, TagSort, TagSortKey } from './tagFilters'
import {
  DEFAULT_TAG_SORT, EMPTY_TAG_FILTERS, filterTags, groupOptions, paginate, sortTags,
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
import { TagDeviceView } from './TagDeviceView'
import { TagCreateForm, TagSignalDetail } from './TagSignalDetail'
import { TagSignalTable } from './TagSignalTable'
import { TagImportWizard } from './import'
import type { TagImportWizardProps } from './import'
import { TagTwinCatExport } from './TagTwinCatExport'
import type { TagTwinCatExportProps } from './TagTwinCatExport'
import './tagManager.css'

/** 导入解析与校验函数直接沿用 B 的导入向导契约，不另行声明替身类型。 */
export type TagManagerParseFile = TagImportWizardProps['parseFile']
export type TagManagerValidate = TagImportWizardProps['validate']

export interface TagManagerProps {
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
  getRefs: (id: string) => Promise<TagRefsResponse>
  onSave: (catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>
  onClose: () => void
  onReload: (signal: AbortSignal) => Promise<TagsVersion>
}

type View = 'signals' | 'devices' | 'import' | 'export'
type EditorState = { kind: 'new-tag' } | { kind: 'copy-tag'; sourceId: string } | { kind: 'new-device' } | null
type Tone = 'info' | 'success' | 'warn' | 'error'
interface Notice { tone: Tone; message: string }
interface RefsState { loading: boolean; error: string | null }
interface PendingSave { summary: string; issues: CatalogIssue[]; diagnostics: number; catalog: CatalogDraft; diff: CatalogDiff }
interface DeleteConfirm { kind: 'tag' | 'device'; id: string }

function errorMessage(cause: unknown): string {
  if (cause instanceof HmiApiError && cause.code === 'INVALID_TAGS') {
    return '服务端校验未通过。请重新检查点表和画面引用。'
  }
  if (cause instanceof TypeError) return '无法连接 HMI 服务。'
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

function emptyDetail(): ReactElement {
  return (
    <aside className="hmi-tagmanager__detail hmi-tagmanager__detail--empty" aria-label="信号属性">
      <p className="hmi-muted">从中间信号表选择一个信号，查看实时读数、地址、报警、历史和画面引用。</p>
      <p className="hmi-muted">编号保存后不可修改；新增或复制时才会要求填写唯一编号。</p>
    </aside>
  )
}

function IssueList({ issues, tone }: { issues: readonly CatalogIssue[]; tone: 'error' | 'warn' }) {
  const filtered = issues.filter((issue) => issue.severity === tone)
  if (filtered.length === 0) return null
  return (
    <ul className={tone === 'error' ? 'hmi-tagmanager__error-list' : 'hmi-tagmanager__warn-list'} role={tone === 'error' ? 'alert' : 'status'}>
      {filtered.map((issue, index) => <li key={issueKey(issue, index)}>{catalogIssueText(issue)}</li>)}
    </ul>
  )
}

export function TagManager(props: TagManagerProps) {
  const initial = useMemo(() => catalogFromVersion(props.initial), [props.initial])
  const [base, setBase] = useState<CatalogDraft>(() => cloneCatalog(initial))
  const [catalog, setCatalog] = useState<CatalogDraft>(() => cloneCatalog(initial))
  const [etag, setEtag] = useState(props.initial.etag)
  const [view, setView] = useState<View>('signals')
  const [filters, setFilters] = useState<TagFilterState>(EMPTY_TAG_FILTERS)
  const [sort, setSort] = useState<TagSort>(DEFAULT_TAG_SORT)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<PageSize>(50)
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null)
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirm | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [reloadConfirm, setReloadConfirm] = useState(false)
  const [checking, setChecking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [refsState, setRefsState] = useState<Record<string, RefsState>>({})
  const [refsGeneration, setRefsGeneration] = useState(0)
  const [deleteChecking, setDeleteChecking] = useState(false)

  const dialogRef = useRef<HTMLDialogElement>(null)
  const signalsTabRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  const catalogRef = useRef(catalog)
  const etagRef = useRef(etag)
  const refsCache = useRef(new Map<string, TagRefsResponse>())
  const refsEpoch = useRef(0)
  const deleteEpoch = useRef(0)
  const saveAbort = useRef<AbortController | null>(null)
  const reloadAbort = useRef<AbortController | null>(null)
  const closing = useRef(false)
  const getRefsRef = useRef(props.getRefs)
  getRefsRef.current = props.getRefs
  catalogRef.current = catalog
  etagRef.current = etag

  const dirty = useMemo(() => isCatalogDirty(catalog, base), [catalog, base])
  const diff = useMemo(() => diffCatalog(base, catalog), [base, catalog])
  const changedIds = useMemo(
    () => new Set([...diff.addedTags, ...diff.modifiedTags]),
    [diff],
  )
  const liveIssues = useMemo(
    () => [...validateCatalog(catalog), ...validateDraftScreen(catalog, props.draftScreen)],
    [catalog, props.draftScreen],
  )
  const liveCounts = useMemo(() => countIssues(liveIssues), [liveIssues])

  const filtered = useMemo(() => filterTags(catalog.tags, filters, changedIds), [catalog.tags, filters, changedIds])
  const sorted = useMemo(() => sortTags(filtered, sort, catalog.devices), [filtered, sort, catalog.devices])
  const pageSlice = useMemo(() => paginate(sorted, page, pageSize), [sorted, page, pageSize])
  const groups = useMemo(() => groupOptions(catalog.tags), [catalog.tags])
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

  const busy = saving || checking || reloading || deleteChecking
  const fileView = view === 'import' || view === 'export'

  const notify = useCallback((message: string, tone: Tone = 'info') => setNotice({ tone, message }), [])

  const updateCatalog = useCallback((updater: (current: CatalogDraft) => CatalogDraft) => {
    setCatalog((current) => updater(current))
    setPendingSave(null)
    setDeleteConfirm(null)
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

  const finishClose = useCallback(() => {
    closing.current = true
    saveAbort.current?.abort()
    reloadAbort.current?.abort()
    props.onClose()
  }, [props.onClose])

  const requestClose = useCallback(() => {
    // Esc/关闭先收起最上层的窗口内确认条，不直接丢弃草稿。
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
    if (saving || checking || reloading) {
      notify('正在保存或校验，请等待完成后再关闭。', 'warn')
      return
    }
    if (dirty) {
      setCloseConfirm(true)
      return
    }
    finishClose()
  }, [checking, closeConfirm, deleteConfirm, dirty, finishClose, notify, pendingSave, reloadConfirm, reloading, saving])

  const createTagAndSelect = (tag: EditableTag) => {
    updateCatalog((current) => ({ ...current, tags: upsertTag(current.tags, tag) }))
    setEditor(null)
    setView('signals')
    setSelectedTagId(tag.id)
    setFilters({ ...EMPTY_TAG_FILTERS })
    setPage(1)
    notify(`已新增 ${tag.id} 到草稿；保存后才会写入工程。`, 'success')
  }

  const applyPatch = (tag: EditableTag, patch: TagPatch) => {
    const next = applyTagPatch(tag, patch)
    updateCatalog((current) => ({ ...current, tags: upsertTag(current.tags, next) }))
    notify(`${tag.id} 的修改已进入草稿。`, 'success')
  }

  const removeTagFromDraft = (id: string) => {
    updateCatalog((current) => ({ ...current, tags: removeTag(current.tags, id) }))
    setDeleteConfirm(null)
    setSelectedTagId(null)
    notify(`已从草稿删除 ${id}；保存后才会影响工程。`, 'info')
  }

  const startDeleteTag = async (id: string) => {
    if (busy) return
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
      setDeleteConfirm({ kind: 'tag', id })
    } catch (cause) {
      if (!mounted.current || deleteEpoch.current !== epoch) return
      notify(`无法读取画面引用，已阻止删除：${errorMessage(cause)}`, 'error')
    } finally {
      if (mounted.current && deleteEpoch.current === epoch) setDeleteChecking(false)
    }
  }

  const startDeleteDevice = (id: string) => {
    if (busy) return
    const used = tagsUsingDevice(catalog.tags, id)
    if (used.length > 0) {
      notify(`${id} 被 ${used.length} 个信号引用，不能删除：${used.slice(0, 6).map((tag) => tag.id).join('、')}${used.length > 6 ? '…' : ''}`, 'error')
      return
    }
    setDeleteConfirm({ kind: 'device', id })
  }

  const removeDeviceFromDraft = (id: string) => {
    updateCatalog((current) => ({ ...current, devices: removeDevice(current.devices, id) }))
    setDeleteConfirm(null)
    setSelectedDeviceId(null)
    notify(`已从草稿删除设备 ${id}；保存后才会影响工程。`, 'info')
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
      if (!report.valid && server.length === 0) {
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

  const confirmSave = async () => {
    const pending = pendingSave
    if (!pending || busy || saveAbort.current || hasBlockingIssue(pending.issues)) return
    if (pending.catalog !== catalogRef.current) {
      setPendingSave(null)
      notify('点表有新修改，请重新检查后保存。', 'warn')
      return
    }
    const controller = new AbortController()
    saveAbort.current = controller
    setSaving(true)
    setNotice(null)
    try {
      const saved = await props.onSave(toTagsJson(pending.catalog), etagRef.current, controller.signal)
      if (!mounted.current || controller.signal.aborted) return
      const next = catalogFromVersion(saved)
      setBase(cloneCatalog(next))
      // 只替换本次已确认的草稿。迟到的保存结果不能覆盖之后的本地修改。
      setCatalog(current => current === pending.catalog ? cloneCatalog(next) : current)
      setEtag(saved.etag)
      setPendingSave(null)
      setConflict(null)
      refsCache.current.clear()
      setRefsState({})
      setRefsGeneration((current) => current + 1)
      notify('本次确认的点表已保存。', 'success')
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
    if (reloading) return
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
      setEditor(null)
      refsCache.current.clear()
      setRefsState({})
      setRefsGeneration((current) => current + 1)
      setSelectedTagId((current) => current && next.tags.some((tag) => tag.id === current) ? current : null)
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
    setPendingSave(null)
    setView(next)
    setEditor(null)
    setDeleteConfirm(null)
  }

  const closeFileView = () => {
    changeView('signals')
    signalsTabRef.current?.focus({ preventScroll: true })
  }

  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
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
          <span className="hmi-dialog__sub">信号、设备与地址草稿 · 保存后写入工程</span>
        </div>
        <div className="hmi-tabs hmi-tagmanager__tabs" role="tablist" aria-label="点表视图">
          <button
            type="button"
            role="tab"
            ref={signalsTabRef}
            className="hmi-tab"
            aria-selected={view === 'signals'}
            data-active={view === 'signals' ? 'true' : undefined}
            onClick={() => changeView('signals')}
          >
            信号 <span className="tabular-nums">{catalog.tags.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="hmi-tab"
            aria-selected={view === 'devices'}
            data-active={view === 'devices' ? 'true' : undefined}
            onClick={() => changeView('devices')}
          >
            设备 <span className="tabular-nums">{catalog.devices.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="hmi-tab"
            aria-selected={view === 'import'}
            disabled={busy}
            data-active={view === 'import' ? 'true' : undefined}
            onClick={() => changeView('import')}
          >
            导入
          </button>
          <button
            type="button"
            role="tab"
            className="hmi-tab"
            aria-selected={view === 'export'}
            disabled={busy}
            data-active={view === 'export' ? 'true' : undefined}
            onClick={() => changeView('export')}
          >
            导出 TwinCAT 变量表
          </button>
        </div>
        <span className="hmi-badge hmi-tagmanager__dirty" data-dirty={dirty ? 'true' : 'false'}>
          {dirty ? `未保存 · ${diffTotal(diff)} 项` : '已与磁盘版本一致'}
        </span>
        <button type="button" className="hmi-icon-btn" aria-label="关闭点表管理" onClick={requestClose}>
          <IconClose size={15} />
        </button>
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
      {reloadConfirm
        ? (
          <div className="hmi-tagmanager__banner" data-tone="warn" role="alertdialog" aria-label="确认重新加载">
            <IconWarning size={14} />
            <span>重新加载会丢弃当前草稿中的 {diffTotal(diff)} 项修改，且无法恢复。</span>
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setReloadConfirm(false)}>取消</button>
            <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline" onClick={() => void doReload()}>确认重新加载</button>
          </div>
        )
        : null}
      {closeConfirm
        ? (
          <div className="hmi-tagmanager__banner" data-tone="warn" role="alertdialog" aria-label="确认关闭">
            <IconWarning size={14} />
            <span>还有未保存的点表修改。关闭会丢弃草稿，但不会影响已保存的画面和点表。</span>
            <button type="button" className="hmi-btn hmi-btn--tiny" autoFocus onClick={() => setCloseConfirm(false)}>继续编辑</button>
            <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline" onClick={finishClose}>丢弃并关闭</button>
          </div>
        )
        : null}
      {deleteConfirm
        ? (
          <div className="hmi-tagmanager__banner" data-tone="warn" role="alertdialog" aria-label="确认删除">
            <IconWarning size={14} />
            <span>
              {deleteConfirm.kind === 'tag'
                ? `确认从草稿删除信号 ${deleteConfirm.id}？保存后才会影响工程。`
                : `确认从草稿删除设备 ${deleteConfirm.id}？保存后才会影响工程。`}
            </span>
            <button type="button" className="hmi-btn hmi-btn--tiny" autoFocus onClick={() => setDeleteConfirm(null)}>取消</button>
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline"
              disabled={busy}
              onClick={() => {
                if (deleteConfirm.kind === 'tag') removeTagFromDraft(deleteConfirm.id)
                else removeDeviceFromDraft(deleteConfirm.id)
              }}
            >
              确认删除
            </button>
          </div>
        )
        : null}

      <div className="hmi-tagmanager__body" data-view={view}>
        {view === 'signals'
          ? (
            <aside className="hmi-tagmanager__filters" aria-label="设备与分组筛选">
          <div className="hmi-tagmanager__filter-section">
            <div className="hmi-tagmanager__filter-title">设备</div>
            <button
              type="button"
              className="hmi-tagmanager__filter-item"
              data-active={!filters.deviceId ? 'true' : undefined}
              onClick={() => {
                setFilters({ ...filters, deviceId: '' })
                setPage(1)
              }}
            >
              <span>全部设备</span>
              <span className="tabular-nums">{catalog.tags.length}</span>
            </button>
            {catalog.devices.map((device) => {
              const count = tagsUsingDevice(catalog.tags, device.id).length
              return (
                <button
                  key={device.id}
                  type="button"
                  className="hmi-tagmanager__filter-item"
                  data-active={filters.deviceId === device.id ? 'true' : undefined}
                  onClick={() => {
                    setFilters({ ...filters, deviceId: device.id })
                    setPage(1)
                  }}
                >
                  <span className="tabular-nums">{device.id}</span>
                  <span className="tabular-nums">{count}</span>
                </button>
              )
            })}
          </div>
          <div className="hmi-tagmanager__filter-section">
            <div className="hmi-tagmanager__filter-title">分组</div>
            <button
              type="button"
              className="hmi-tagmanager__filter-item"
              data-active={!filters.group ? 'true' : undefined}
              onClick={() => {
                setFilters({ ...filters, group: '' })
                setPage(1)
              }}
            >
              <span>全部分组</span>
            </button>
            {groups.map((item) => (
              <button
                key={item.group}
                type="button"
                className="hmi-tagmanager__filter-item"
                data-active={filters.group === item.group ? 'true' : undefined}
                onClick={() => {
                  setFilters({ ...filters, group: item.group })
                  setPage(1)
                }}
              >
                <span>{item.group}</span>
                <span className="tabular-nums">{item.count}</span>
              </button>
            ))}
          </div>
          <div className="hmi-tagmanager__filter-section">
            <label className="hmi-tagmanager__check">
              <input
                type="checkbox"
                checked={filters.changedOnly}
                onChange={(event) => {
                  setFilters({ ...filters, changedOnly: event.target.checked })
                  setPage(1)
                }}
              />
              只看已修改（{changedIds.size}）
            </label>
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
              filters={filters}
              sort={sort}
              devices={catalog.devices}
              values={props.values}
              selectedId={selectedTagId}
              changedIds={changedIds}
              draftCount={catalog.tags.length}
              importAvailable
              busy={busy}
              onSelect={(id) => {
                setSelectedTagId(id)
                setEditor(null)
              }}
              onSort={(key: TagSortKey) => {
                setSort((current) => current.key === key
                  ? { key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
                  : { key, direction: 'asc' })
              }}
              onFilters={(next) => {
                setFilters(next)
                setPage(1)
              }}
              onPage={setPage}
              onPageSize={(size) => {
                setPageSize(size)
                setPage(1)
              }}
              onAdd={() => {
                setEditor({ kind: 'new-tag' })
                setSelectedTagId(null)
                setDeleteConfirm(null)
              }}
              onCopy={() => {
                if (selectedTagId) {
                  setEditor({ kind: 'copy-tag', sourceId: selectedTagId })
                  setDeleteConfirm(null)
                }
              }}
              onDelete={() => {
                if (selectedTagId) void startDeleteTag(selectedTagId)
              }}
              onOpenImport={() => changeView('import')}
            />
          )
          : null}

        {view === 'devices'
          ? (
            <TagDeviceView
              devices={catalog.devices}
              tags={catalog.tags}
              unsavedDeviceIds={[...diff.addedDevices, ...diff.modifiedDevices]}
              statusSource={{
                signal: props.signal,
                mode: props.dataSourceMode,
                etag,
                observedEtag: props.observedTagsEtag,
                paused: busy || Boolean(pendingSave || deleteConfirm || conflict || closeConfirm || reloadConfirm),
                read: props.readDeviceStatus,
              }}
              selectedId={selectedDeviceId}
              mode={editor?.kind === 'new-device' ? 'new' : selectedDevice ? 'existing' : null}
              busy={busy}
              onSelect={(id) => {
                setSelectedDeviceId(id)
                setEditor(null)
              }}
              onAdd={() => {
                setEditor({ kind: 'new-device' })
                setSelectedDeviceId(null)
              }}
              onCreate={(device) => {
                if (catalog.devices.some(item => item.id === device.id)) {
                  notify(`设备编号 ${device.id} 已存在。请换一个编号，或从列表中选择原设备进行修改。`, 'error')
                  return
                }
                updateCatalog((current) => ({ ...current, devices: upsertDevice(current.devices, device) }))
                setEditor(null)
                setSelectedDeviceId(device.id)
                notify(`已新增设备 ${device.id} 到草稿。`, 'success')
              }}
              onApply={(device) => {
                updateCatalog((current) => ({ ...current, devices: upsertDevice(current.devices, device) }))
                notify(`设备 ${device.id} 的修改已进入草稿。`, 'success')
              }}
              onDelete={() => {
                if (selectedDeviceId) startDeleteDevice(selectedDeviceId)
              }}
              onBack={() => setSelectedDeviceId(null)}
              onCancelCreate={() => setEditor(null)}
            />
          )
          : null}

        {view === 'import'
          ? (
            <div className="hmi-tagmanager__import">
              <TagImportWizard
                catalog={importCatalog}
                parseFile={props.parseFile}
                validate={props.validate}
                onApply={(next) => {
                  if (props.signal.aborted || saveAbort.current || reloadAbort.current) return
                  setCatalog((current) => cloneCatalog({
                    schemaVersion: '1.0',
                    devices: current.devices,
                    tags: next.tags as EditableTag[],
                  }))
                  setPendingSave(null)
                  setConflict(null)
                  setDeleteConfirm(null)
                  setEditor(null)
                  setSelectedTagId(null)
                  setFilters(EMPTY_TAG_FILTERS)
                  setPage(1)
                  setView('signals')
                  signalsTabRef.current?.focus({ preventScroll: true })
                  notify(`导入结果已应用到草稿（共 ${next.tags.length} 条信号），尚未保存。`, 'success')
                }}
                onCancel={closeFileView}
              />
            </div>
          )
          : null}

        {view === 'export' && (
          <div className="hmi-tagmanager__import">
            <TagTwinCatExport
              catalog={importCatalog}
              signal={props.signal}
              exportFile={props.exportFile}
              onCancel={closeFileView}
            />
          </div>
        )}

        {view === 'signals' && editor?.kind === 'new-tag'
          ? (
            <TagCreateForm
              mode="new"
              devices={catalog.devices}
              existingIds={catalog.tags.map((tag) => tag.id)}
              defaultDeviceId={catalog.devices[0]?.id ?? ''}
              busy={busy}
              onCancel={() => setEditor(null)}
              onBack={() => setEditor(null)}
              onCreate={createTagAndSelect}
            />
          )
          : null}

        {view === 'signals' && editor?.kind === 'copy-tag' && copySource
          ? (
            <TagCreateForm
              mode="copy"
              source={copySource}
              devices={catalog.devices}
              existingIds={catalog.tags.map((tag) => tag.id)}
              defaultDeviceId={copySource.deviceId}
              busy={busy}
              onCancel={() => setEditor(null)}
              onBack={() => setEditor(null)}
              onCreate={createTagAndSelect}
            />
          )
          : null}

        {view === 'signals' && !editor && selectedTag
          ? (
            <TagSignalDetail
              key={`${selectedTag.id}:${JSON.stringify(selectedTag)}`}
              tag={selectedTag}
              tags={catalog.tags}
              devices={catalog.devices}
              values={props.values}
              refs={mergedRefs}
              refsLoading={refsLoading}
              refsError={refsError}
              busy={busy}
              onRetryRefs={() => loadRefs(selectedTag.id, true)}
              onApply={(patch) => applyPatch(selectedTag, patch)}
              onCopy={() => setEditor({ kind: 'copy-tag', sourceId: selectedTag.id })}
              onDelete={() => void startDeleteTag(selectedTag.id)}
              onBack={() => setSelectedTagId(null)}
            />
          )
          : null}

        {view === 'signals' && !editor && !selectedTag ? emptyDetail() : null}
      </div>

      {pendingSave
        ? (
          <section className="hmi-tagmanager__save-panel" aria-label="保存确认">
            <div className="hmi-tagmanager__save-head">
              <strong>保存确认</strong>
              <span className="hmi-muted">{pendingSave.summary}</span>
              <span className="hmi-tagmanager__save-version tabular-nums">原始版本 {etag}</span>
            </div>
            <div className="hmi-tagmanager__save-changes">
              {pendingSave.diff.addedTags.length > 0 ? <span><b>新增</b> {pendingSave.diff.addedTags.slice(0, 12).join('、')}{pendingSave.diff.addedTags.length > 12 ? '…' : ''}</span> : null}
              {pendingSave.diff.modifiedTags.length > 0 ? <span><b>修改</b> {pendingSave.diff.modifiedTags.slice(0, 12).join('、')}{pendingSave.diff.modifiedTags.length > 12 ? '…' : ''}</span> : null}
              {pendingSave.diff.removedTags.length > 0 ? <span><b>删除</b> {pendingSave.diff.removedTags.slice(0, 12).join('、')}{pendingSave.diff.removedTags.length > 12 ? '…' : ''}</span> : null}
              {pendingSave.diff.addedDevices.length + pendingSave.diff.modifiedDevices.length + pendingSave.diff.removedDevices.length > 0
                ? <span><b>设备变更</b> {[...pendingSave.diff.addedDevices, ...pendingSave.diff.modifiedDevices, ...pendingSave.diff.removedDevices].join('、')}</span>
                : null}
              {pendingSave.diff.addedTags.length + pendingSave.diff.modifiedTags.length + pendingSave.diff.removedTags.length === 0
                ? <span className="hmi-muted">信号没有字段变化。</span>
                : null}
            </div>
            <IssueList issues={pendingSave.issues} tone="error" />
            <IssueList issues={pendingSave.issues} tone="warn" />
            {pendingSave.issues.length === 0
              ? <p className="hmi-muted">本地结构与服务端校验均未发现问题。保存仍会重新核对磁盘版本与画面绑定。</p>
              : null}
            <div className="hmi-tagmanager__save-actions">
              <button type="button" className="hmi-btn" onClick={() => setPendingSave(null)}>返回修改</button>
              <button
                type="button"
                className="hmi-btn hmi-btn--primary"
                disabled={hasBlockingIssue(pendingSave.issues) || saving}
                onClick={() => void confirmSave()}
              >
                {saving ? '正在保存…' : '确认保存完整点表'}
              </button>
            </div>
          </section>
        )
        : null}

      <footer className="hmi-dialog__foot hmi-tagmanager__foot">
        <span className="hmi-muted tabular-nums">
          全表 {catalog.tags.length} 条信号 · {catalog.devices.length} 个设备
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
          disabled={busy || fileView}
          onClick={() => {
            if (dirty) setReloadConfirm(true)
            else void doReload()
          }}
        >
          <IconRefresh size={13} /> 重新加载
        </button>
        <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy || fileView} onClick={() => void prepareSave()}>
          <IconSave size={13} /> {checking ? '校验中…' : '保存…'}
        </button>
        <button type="button" className="hmi-btn" disabled={saving || reloading} onClick={requestClose}>关闭</button>
      </footer>
    </dialog>
  )
}
