import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkspaceProjectSummary, WorkspaceTemplate, WorkspaceVersionSummary } from '../contracts'
import { renderZipFilePicker } from '../components/FilePickerField'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { Tooltip } from '../components/Tooltip'
import { apiClient, HmiApiError } from '../services/apiClient'
import type { WorkspaceNavigationTarget } from '../services/workspaceScope'
import {
  IconChevronDown, IconChevronUp, IconClose, IconCopy, IconDownload, IconFolder, IconHistory,
  IconPlus, IconPublish, IconRefresh, IconUpload,
} from './icons'
import type { Notify } from './toast'
import './workspaceManager.css'
import './management.css'

export interface WorkspaceManagerModalProps {
  open: boolean
  currentWorkspaceId: string | null
  currentVersionId: string | null
  hasUnsavedChanges: boolean
  onClose: () => void
  onNavigate: (target: WorkspaceNavigationTarget) => void
  onNotify: Notify
}

interface CopyTargetState {
  workspaceId: string
  sourceName: string
  versionId?: string
  versionLabel?: string
}

interface RecentWorkspaceBanner {
  label: string
  target: WorkspaceNavigationTarget
}

export function formatWorkspaceTime(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '—'
  const date = new Date(tsMs)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function describeWorkspaceFailure(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.serverMessage) return cause.serverMessage
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return '当前账号无权操作个人工程（403）。'
    if (cause.status === 404) return '未找到目标个人工程或发布版本（404）。'
    if (cause.status === 400) return '工程校验未通过或请求参数无效（400）。'
  }
  if (cause instanceof Error && cause.message) return cause.message
  return String(cause)
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof URL === 'undefined' || typeof document === 'undefined') return
  const objectUrl = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = filename
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function sortedVersions(versions: readonly WorkspaceVersionSummary[]): WorkspaceVersionSummary[] {
  return [...versions].sort((a, b) => b.createdAt - a.createdAt)
}

export function WorkspaceManagerModal({
  open,
  currentWorkspaceId,
  currentVersionId,
  hasUnsavedChanges,
  onClose,
  onNavigate,
  onNotify,
}: WorkspaceManagerModalProps) {
  const [projects, setProjects] = useState<readonly WorkspaceProjectSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [newName, setNewName] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [copyTarget, setCopyTarget] = useState<CopyTargetState | null>(null)
  const [copyName, setCopyName] = useState('')
  const [confirmDirtyPublishId, setConfirmDirtyPublishId] = useState<string | null>(null)
  const [recentBanner, setRecentBanner] = useState<RecentWorkspaceBanner | null>(null)
  const [expandedVersions, setExpandedVersions] = useState<Readonly<Record<string, boolean>>>({})

  const listRequestRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      listRequestRef.current?.abort()
    }
  }, [])

  const loadList = useCallback(async () => {
    listRequestRef.current?.abort()
    const controller = new AbortController()
    listRequestRef.current = controller
    setLoading(true)
    setError(null)
    try {
      const response = await apiClient.listWorkspaces(controller.signal)
      if (!mountedRef.current || controller.signal.aborted) return
      setProjects(Array.isArray(response.projects) ? response.projects : [])
    } catch (cause) {
      if (!mountedRef.current || controller.signal.aborted) return
      setError(`读取个人工程列表失败：${describeWorkspaceFailure(cause)}`)
    } finally {
      if (mountedRef.current && !controller.signal.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) {
      listRequestRef.current?.abort()
      return
    }
    setCopyTarget(null)
    setCopyName('')
    setConfirmDirtyPublishId(null)
    setRecentBanner(null)
    setImportOpen(false)
    setExpandedVersions({})
    setError(null)
    void loadList()
  }, [loadList, open])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || busy) return
      if (isOpenSelectTarget(event.target)) return
      if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose, open])

  if (!open) return null

  const currentProject = currentWorkspaceId
    ? projects.find((item) => item.id === currentWorkspaceId) ?? null
    : null

  const scopeLabel = !currentWorkspaceId
    ? '默认工程'
    : currentVersionId
      ? `只读发布版 · ${currentProject?.name ?? currentWorkspaceId.slice(0, 8)}`
      : `当前草稿 · ${currentProject?.name ?? currentWorkspaceId.slice(0, 8)}`

  async function handleCreate(template: WorkspaceTemplate) {
    const trimmed = newName.trim()
    if (!trimmed) {
      setError('请输入新工程名称。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await apiClient.createWorkspace({ name: trimmed, template })
      if (!mountedRef.current) return
      setNewName('')
      setRecentBanner({
        label: `已创建「${created.name}」（${template === 'blank' ? '空白工程' : '默认工程副本'}）`,
        target: { kind: 'workspace', workspaceId: created.id },
      })
      onNotify(`已创建个人工程「${created.name}」`, 'success')
      await loadList()
    } catch (cause) {
      if (!mountedRef.current) return
      const msg = describeWorkspaceFailure(cause)
      setError(`创建个人工程失败：${msg}`)
      onNotify(`创建个人工程失败：${msg}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleImport() {
    if (!importFile) {
      setError('请先选择要导入的 ZIP 备份文件。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await apiClient.importWorkspace(importFile, {
        name: importName.trim() || undefined,
      })
      if (!mountedRef.current) return
      setImportFile(null)
      setImportName('')
      setImportOpen(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
      setRecentBanner({
        label: `已导入「${created.name}」为新草稿`,
        target: { kind: 'workspace', workspaceId: created.id },
      })
      onNotify(`已导入个人工程「${created.name}」`, 'success')
      await loadList()
    } catch (cause) {
      if (!mountedRef.current) return
      const msg = describeWorkspaceFailure(cause)
      setError(`导入备份失败：${msg}`)
      onNotify(`导入备份失败：${msg}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function executePublish(workspace: WorkspaceProjectSummary) {
    setBusy(true)
    setError(null)
    setConfirmDirtyPublishId(null)
    try {
      const version = await apiClient.publishWorkspace(workspace.id)
      if (!mountedRef.current) return
      setExpandedVersions((current) => ({ ...current, [workspace.id]: true }))
      setRecentBanner({
        label: `已发布「${workspace.name}」只读快照（${version.id.slice(0, 8)}）`,
        target: { kind: 'workspace', workspaceId: workspace.id, versionId: version.id },
      })
      onNotify(`已发布只读版本 ${version.id.slice(0, 8)}`, 'success')
      await loadList()
    } catch (cause) {
      if (!mountedRef.current) return
      const msg = describeWorkspaceFailure(cause)
      setError(`发布只读版本失败：${msg}`)
      onNotify(`发布只读版本失败：${msg}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function requestPublish(workspace: WorkspaceProjectSummary) {
    if (workspace.id === currentWorkspaceId && !currentVersionId && hasUnsavedChanges) {
      setConfirmDirtyPublishId(workspace.id)
      return
    }
    void executePublish(workspace)
  }

  async function handleExport(workspace: WorkspaceProjectSummary, versionId?: string) {
    setBusy(true)
    setError(null)
    try {
      const file = await apiClient.exportWorkspace(workspace.id, { version: versionId })
      if (!mountedRef.current) return
      triggerBlobDownload(file.blob, file.filename)
      onNotify(`已导出备份：${file.filename}`, 'success')
    } catch (cause) {
      if (!mountedRef.current) return
      const msg = describeWorkspaceFailure(cause)
      setError(`导出备份失败：${msg}`)
      onNotify(`导出备份失败：${msg}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleConfirmCopy() {
    if (!copyTarget) return
    const trimmed = copyName.trim()
    if (!trimmed) {
      setError('请输入新草稿工程名称。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await apiClient.copyWorkspace(copyTarget.workspaceId, {
        name: trimmed,
        version: copyTarget.versionId,
      })
      if (!mountedRef.current) return
      const actionText = copyTarget.versionId ? '已从发布版本恢复为新草稿' : '已另存为新草稿'
      setCopyTarget(null)
      setCopyName('')
      setRecentBanner({
        label: `${actionText}「${created.name}」`,
        target: { kind: 'workspace', workspaceId: created.id },
      })
      onNotify(`${actionText}「${created.name}」`, 'success')
      await loadList()
    } catch (cause) {
      if (!mountedRef.current) return
      const msg = describeWorkspaceFailure(cause)
      setError(`生成新草稿失败：${msg}`)
      onNotify(`生成新草稿失败：${msg}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="hmi-dialog hmi-ws-modal"
        role="dialog"
        aria-modal="true"
        aria-label="个人工程管理"
      >
        <header className="hmi-dialog__head">
          <div className="hmi-ws-modal__head-title">
            <span className="hmi-ws-modal__head-icon" aria-hidden="true">
              <IconFolder size={16} />
            </span>
            <span className="hmi-dialog__title">个人工程</span>
            <span className="hmi-dialog__sub">{scopeLabel}</span>
          </div>
          <div className="hmi-ws-modal__head-ops">
            <Tooltip content="导入 ZIP 工程备份（生成独立新草稿）">
              <button
                type="button"
                className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                data-active={importOpen}
                aria-expanded={importOpen}
                disabled={busy}
                onClick={() => setImportOpen((prev) => !prev)}
              >
                <IconUpload size={13} />
                <span>导入备份</span>
              </button>
            </Tooltip>
            <Tooltip content="刷新工程列表">
              <button
                type="button"
                className="hmi-icon-btn"
                disabled={busy || loading}
                onClick={() => { void loadList() }}
                aria-label="刷新个人工程列表"
              >
                <IconRefresh size={14} />
              </button>
            </Tooltip>
            <Tooltip content="关闭（Esc）">
              <button
                type="button"
                className="hmi-icon-btn"
                disabled={busy}
                onClick={onClose}
                aria-label="关闭"
              >
                <IconClose size={14} />
              </button>
            </Tooltip>
          </div>
        </header>

        <div className="hmi-dialog__body hmi-ws-modal__body">
          {currentVersionId && (
            <div className="hmi-ws-notice hmi-ws-notice--info" role="status">
              <span>当前为只读版本。恢复为新草稿后可编辑。</span>
            </div>
          )}

          {hasUnsavedChanges && (
            <div className="hmi-ws-notice hmi-ws-notice--warn" role="status">
              <span>当前画面有未保存修改：切换工程前将提示确认，发布仅打包已保存文件。</span>
            </div>
          )}

          {error && (
            <div className="hmi-alert hmi-alert--error" role="alert">
              <div className="hmi-alert__main">{error}</div>
              <button type="button" className="hmi-icon-btn" onClick={() => setError(null)} aria-label="关闭提示">
                <IconClose size={12} />
              </button>
            </div>
          )}

          {recentBanner && (
            <div className="hmi-ws-notice hmi-ws-notice--success" role="status">
              <span>{recentBanner.label}</span>
              <button
                type="button"
                className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                disabled={busy}
                onClick={() => onNavigate(recentBanner.target)}
              >
                立即打开
              </button>
            </div>
          )}

          <section className="hmi-ws-create-bar" aria-label="新建个人工程">
            <label className="hmi-manage-field">
              <span>新工程名称</span>
              <input className="hmi-input" aria-label="新工程名称"
              value={newName}
              disabled={busy}
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && newName.trim()) {
                  event.preventDefault()
                  void handleCreate('blank')
                }
              }}
            />
            </label>
            <Tooltip content="创建仅含仿真数据源的空白工程">
              <button
                type="button"
                className="hmi-btn hmi-btn--primary"
                disabled={busy || !newName.trim()}
                onClick={() => { void handleCreate('blank') }}
              >
                <IconPlus size={13} />
                <span>新建空白</span>
              </button>
            </Tooltip>
            <Tooltip content="复制站点默认工程中已保存的画面、变量和素材">
              <button
                type="button"
                className="hmi-btn hmi-btn--outline"
                disabled={busy || !newName.trim()}
                onClick={() => { void handleCreate('current') }}
              >
                <span>复制默认工程</span>
              </button>
            </Tooltip>
          </section>

          {importOpen && (
            <section className="hmi-ws-section hmi-ws-import-panel" aria-label="导入备份">
              <div className="hmi-ws-section__head">
                <span className="hmi-section-title">导入 ZIP 备份</span>
                <span className="hmi-muted">生成独立新草稿，不覆盖已有工程</span>
              </div>
              <div className="hmi-ws-import-row">
                <div className="hmi-manage-field">
                  <span>工程备份 · ZIP</span>
                  {renderZipFilePicker({
                    inputRef: fileInputRef,
                    file: importFile,
                    ariaLabel: '选择备份 ZIP 文件',
                    placeholder: '未选择 .zip 文件',
                    className: 'hmi-ws-file-input',
                    disabled: busy,
                    onChange: setImportFile,
                  })}
                </div>
                <label className="hmi-manage-field">
                <span>工程名称（可选）</span>
                <input className="hmi-input" aria-label="导入工程名称（可选）"
                  value={importName}
                  disabled={busy}
                  onChange={(event) => setImportName(event.target.value)}
                />
                </label>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--primary"
                  disabled={busy || !importFile}
                  onClick={() => { void handleImport() }}
                >
                  <IconUpload size={13} />
                  <span>导入为新工程</span>
                </button>
              </div>
            </section>
          )}

          <section className="hmi-ws-list-wrap" aria-label="个人工程列表">
            <div className="hmi-ws-list-head">
              <span className="hmi-section-title">我的工程</span>
              <span className="hmi-badge tabular-nums">{projects.length}</span>
            </div>

            {loading && projects.length === 0 ? (
              <p className="hmi-muted hmi-ws-empty">正在读取工程列表…</p>
            ) : projects.length === 0 ? (
              <p className="hmi-muted hmi-ws-empty">暂无个人工程，可在上方新建或点击右上角导入 ZIP。</p>
            ) : (
              <div className="hmi-ws-list">
                {projects.map((proj) => {
                  const isCurrentDraft = currentWorkspaceId === proj.id && !currentVersionId
                  const isCurrentOwner = currentWorkspaceId === proj.id
                  const versions = sortedVersions(proj.versions ?? [])
                  const copyingThis = copyTarget?.workspaceId === proj.id
                  const confirmingPublish = confirmDirtyPublishId === proj.id
                  const versionsOpen = expandedVersions[proj.id] ?? (isCurrentOwner && versions.length > 0)

                  return (
                    <article
                      key={proj.id}
                      className="hmi-ws-card"
                      data-active={isCurrentOwner || undefined}
                    >
                      <div className="hmi-ws-card__head">
                        <div className="hmi-ws-card__meta">
                          <Tooltip content={proj.name}>
                            <strong className="hmi-ws-card__name">{proj.name}</strong>
                          </Tooltip>
                          {isCurrentDraft && <span className="hmi-badge hmi-badge--dir" data-dir="read">当前</span>}
                          {isCurrentOwner && currentVersionId && (
                            <span className="hmi-badge hmi-badge--dir" data-dir="write">只读版</span>
                          )}
                          {versions.length > 0 && (
                            <Tooltip content={versionsOpen ? '收起已发布只读版本' : '展开已发布只读版本'}>
                              <button
                                type="button"
                                className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-ws-ver-toggle tabular-nums"
                                data-active={versionsOpen}
                                aria-expanded={versionsOpen}
                                onClick={() => setExpandedVersions((prev) => ({ ...prev, [proj.id]: !versionsOpen }))}
                              >
                                <IconHistory size={12} />
                                <span>{versions.length} 版本</span>
                                {versionsOpen ? <IconChevronUp size={11} /> : <IconChevronDown size={11} />}
                              </button>
                            </Tooltip>
                          )}
                        </div>
                        <div className="hmi-ws-card__ops">
                          <button
                            type="button"
                            className={isCurrentDraft ? 'hmi-btn hmi-btn--tiny' : 'hmi-btn hmi-btn--primary hmi-btn--tiny'}
                            disabled={busy || isCurrentDraft}
                            onClick={() => onNavigate({ kind: 'workspace', workspaceId: proj.id })}
                          >
                            {isCurrentDraft ? '当前草稿' : '打开草稿'}
                          </button>
                          <Tooltip content="将已保存草稿发布为独立只读快照">
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--outline hmi-btn--tiny"
                              disabled={busy}
                              onClick={() => requestPublish(proj)}
                            >
                              <IconPublish size={12} />
                              <span>发布只读版本</span>
                            </button>
                          </Tooltip>
                          <Tooltip content="另存为独立新草稿">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-ws-icon-op"
                              disabled={busy}
                              aria-label="另存为新草稿"
                              onClick={() => {
                                setCopyTarget({ workspaceId: proj.id, sourceName: proj.name })
                                setCopyName(`${proj.name} 副本`)
                              }}
                            >
                              <IconCopy size={13} />
                              <span className="hmi-sr-only">另存为新草稿</span>
                            </button>
                          </Tooltip>
                          <Tooltip content="导出 ZIP 备份">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-ws-icon-op"
                              disabled={busy}
                              aria-label="导出备份"
                              onClick={() => { void handleExport(proj) }}
                            >
                              <IconDownload size={13} />
                              <span className="hmi-sr-only">导出备份</span>
                            </button>
                          </Tooltip>
                        </div>
                      </div>

                      {confirmingPublish && (
                        <div className="hmi-ws-inline-confirm" role="alert">
                          <span>当前画布有未保存修改，发布只读版本仅打包已保存文件。是否继续？</span>
                          <div className="hmi-ws-inline-confirm__ops">
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--tiny"
                              disabled={busy}
                              onClick={() => setConfirmDirtyPublishId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                              disabled={busy}
                              onClick={() => { void executePublish(proj) }}
                            >
                              发布已保存版本
                            </button>
                          </div>
                        </div>
                      )}

                      {copyingThis && copyTarget && (
                        <div className="hmi-ws-copy-box">
                          <div className="hmi-ws-copy-box__title">
                            {copyTarget.versionId
                              ? `从版本 ${copyTarget.versionLabel ?? copyTarget.versionId.slice(0, 8)} 恢复为新草稿`
                              : `将「${copyTarget.sourceName}」另存为新草稿`}
                          </div>
                          <div className="hmi-ws-copy-box__row">
                            <input
                              className="hmi-input"
                              aria-label="新草稿工程名称"
                              value={copyName}
                              disabled={busy}
                              onChange={(event) => setCopyName(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  void handleConfirmCopy()
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                              disabled={busy || !copyName.trim()}
                              onClick={() => { void handleConfirmCopy() }}
                            >
                              确认生成
                            </button>
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                              disabled={busy}
                              onClick={() => { setCopyTarget(null); setCopyName('') }}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}

                      {versions.length > 0 && versionsOpen && (
                        <div className="hmi-ws-versions">
                          <ul className="hmi-ws-versions__list">
                            {versions.map((ver) => {
                              const isCurrentVer = currentWorkspaceId === proj.id && currentVersionId === ver.id
                              return (
                                <li
                                  key={ver.id}
                                  className="hmi-ws-version-row"
                                  data-active={isCurrentVer || undefined}
                                >
                                  <div className="hmi-ws-version-row__info">
                                    <Tooltip content={ver.id}>
                                      <span className="hmi-badge tabular-nums">{ver.id.slice(0, 8)}</span>
                                    </Tooltip>
                                    <span className="hmi-ws-version-row__time tabular-nums">
                                      {formatWorkspaceTime(ver.createdAt)}
                                    </span>
                                    {isCurrentVer && (
                                      <span className="hmi-badge hmi-badge--dir" data-dir="write">当前只读版</span>
                                    )}
                                  </div>
                                  <div className="hmi-ws-version-row__ops">
                                    <button
                                      type="button"
                                      className="hmi-btn hmi-btn--tiny"
                                      disabled={busy || isCurrentVer}
                                      onClick={() => onNavigate({
                                        kind: 'workspace',
                                        workspaceId: proj.id,
                                        versionId: ver.id,
                                      })}
                                    >
                                      {isCurrentVer ? '当前版本' : '打开只读版'}
                                    </button>
                                    <Tooltip content="基于此只读快照生成独立新草稿">
                                      <button
                                        type="button"
                                        className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                                        disabled={busy}
                                        onClick={() => {
                                          setCopyTarget({
                                            workspaceId: proj.id,
                                            sourceName: proj.name,
                                            versionId: ver.id,
                                            versionLabel: `${ver.id.slice(0, 8)} (${formatWorkspaceTime(ver.createdAt)})`,
                                          })
                                          setCopyName(`${proj.name} 恢复草稿`)
                                        }}
                                      >
                                        恢复为新草稿
                                      </button>
                                    </Tooltip>
                                    <Tooltip content="导出此版本 ZIP 备份">
                                      <button
                                        type="button"
                                        className="hmi-icon-btn hmi-ws-icon-op"
                                        disabled={busy}
                                        aria-label="导出此版本备份"
                                        onClick={() => { void handleExport(proj, ver.id) }}
                                      >
                                        <IconDownload size={12} />
                                        <span className="hmi-sr-only">导出</span>
                                      </button>
                                    </Tooltip>
                                  </div>
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
