import { useCallback, useEffect, useRef, useState } from 'react'
import { renderZipFilePicker } from '../components/FilePickerField'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { roleAllows } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import type { WorkspaceNavigationTarget } from '../services/workspaceScope'
import { IconClose, IconFolder, IconPlus, IconUpload } from './icons'
import type { Notify } from './toast'
import './projectOnboarding.css'

export interface ProjectOnboardingModalProps {
  open: boolean
  initialImportOpen?: boolean
  sessionVersion?: number
  onDismiss: () => void
  onNavigate: (target: WorkspaceNavigationTarget) => void
  onWorkspacesChanged?: () => void
  onNotify: Notify
}

function describeError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.serverMessage) return cause.serverMessage
    if (cause.status === 401) return '登录已失效，请重新登录。'
    if (cause.status === 403) return '当前账号无权创建个人工程。'
    if (cause.status === 400) return '参数无效或工程名称不符合要求。'
  }
  return cause instanceof Error && cause.message ? cause.message : String(cause)
}

export function ProjectOnboardingModal({
  open,
  initialImportOpen = false,
  sessionVersion,
  onDismiss,
  onNavigate,
  onWorkspacesChanged,
  onNotify,
}: ProjectOnboardingModalProps) {
  const [projectName, setProjectName] = useState('')
  const [screenTitle, setScreenTitle] = useState('')
  const [importOpen, setImportOpen] = useState(initialImportOpen)
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const resetFormState = useCallback((openImport = false) => {
    setProjectName('')
    setScreenTitle('')
    setImportOpen(openImport)
    setImportName('')
    setImportFile(null)
    if (fileRef.current) fileRef.current.value = ''
    setError(null)
  }, [])

  const handleDismiss = useCallback(() => {
    if (busy) return
    resetFormState(false)
    onDismiss()
  }, [busy, onDismiss, resetFormState])

  useEffect(() => {
    resetFormState(Boolean(open && initialImportOpen))
    setBusy(false)
  }, [initialImportOpen, open, resetFormState, sessionVersion])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || busy) return
      if (isOpenSelectTarget(event.target)) return
      if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      handleDismiss()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, handleDismiss, open])

  if (!open) return null

  const trimmedProject = projectName.trim()
  const trimmedScreen = screenTitle.trim()

  const isStillCurrent = (startedSession: number | undefined) => {
    if (!mountedRef.current) return false
    if (startedSession !== undefined) {
      const current = authStore.getState()
      if (current.sessionVersion !== startedSession) return false
      if (current.ready && (!current.authenticated || current.sessionExpired || !roleAllows(current.user?.role, 'engineer'))) {
        return false
      }
    }
    return true
  }

  function closeImportSection() {
    setImportOpen(false)
    setImportFile(null)
    setImportName('')
    if (fileRef.current) fileRef.current.value = ''
  }

  async function handleCreate() {
    if (busy || !trimmedProject) {
      if (!trimmedProject) setError('请输入工程名称。')
      return
    }
    const startedSession = sessionVersion
    if (!isStillCurrent(startedSession)) return
    setBusy(true)
    setError(null)
    try {
      const created = await apiClient.createWorkspace({
        name: trimmedProject,
        template: 'blank',
        initialScreenTitle: trimmedScreen || undefined,
      })
      if (!isStillCurrent(startedSession)) return
      onWorkspacesChanged?.()
      onNotify(`已创建工程「${created.name}」并进入编辑`, 'success')
      onNavigate({
        kind: 'workspace',
        workspaceId: created.id,
        screenId: created.defaultScreen ?? created.screens?.[0]?.id,
        edit: true,
      })
    } catch (cause) {
      if (!isStillCurrent(startedSession)) return
      const msg = describeError(cause)
      setError(`创建工程失败：${msg}`)
      onNotify(`创建工程失败：${msg}`, 'error')
    } finally {
      if (isStillCurrent(startedSession)) setBusy(false)
    }
  }

  async function handleImport() {
    if (busy || !importFile) {
      if (!importFile) setError('请先选择要导入的 ZIP 备份文件。')
      return
    }
    const startedSession = sessionVersion
    if (!isStillCurrent(startedSession)) return
    setBusy(true)
    setError(null)
    try {
      const created = await apiClient.importWorkspace(importFile, {
        name: importName.trim() || undefined,
      })
      if (!isStillCurrent(startedSession)) return
      if (fileRef.current) fileRef.current.value = ''
      onWorkspacesChanged?.()
      onNotify(`已导入工程「${created.name}」`, 'success')
      onNavigate({
        kind: 'workspace',
        workspaceId: created.id,
        screenId: created.defaultScreen ?? created.screens?.[0]?.id,
        edit: true,
      })
    } catch (cause) {
      if (!isStillCurrent(startedSession)) return
      const msg = describeError(cause)
      setError(`导入工程失败：${msg}`)
      onNotify(`导入工程失败：${msg}`, 'error')
    } finally {
      if (isStillCurrent(startedSession)) setBusy(false)
    }
  }

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) handleDismiss()
      }}
    >
      <div
        className="hmi-dialog hmi-onboarding-modal"
        role="dialog"
        aria-modal="true"
        aria-label="创建首个工程与画面"
      >
        <header className="hmi-dialog__head">
          <span className="hmi-onboarding__icon" aria-hidden="true">
            <IconFolder size={16} />
          </span>
          <div className="hmi-onboarding__titles">
            <span className="hmi-dialog__title">开始创建工程</span>
            <span className="hmi-dialog__sub">当前账号还没有个人工程，请先创建工程与首个画面</span>
          </div>
          <button
            type="button"
            className="hmi-icon-btn hmi-onboarding__close"
            disabled={busy}
            aria-label="关闭引导"
            onClick={handleDismiss}
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body hmi-onboarding__body">
          {error && (
            <div className="hmi-alert hmi-alert--error" role="alert">
              <div className="hmi-alert__main">{error}</div>
              <button
                type="button"
                className="hmi-icon-btn"
                aria-label="关闭错误提示"
                onClick={() => setError(null)}
              >
                <IconClose size={12} />
              </button>
            </div>
          )}

          <form
            className="hmi-form"
            onSubmit={(event) => {
              event.preventDefault()
              void handleCreate()
            }}
          >
            <label className="hmi-form__row">
              <span className="hmi-form__label">工程名称</span>
              <input
                className="hmi-input"
                aria-label="工程名称"
                placeholder="例如：12MW 试验站仿真工程"
                autoFocus
                required
                disabled={busy}
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
              />
            </label>

            <label className="hmi-form__row">
              <span className="hmi-form__label">首个画面名称</span>
              <input
                className="hmi-input"
                aria-label="首个画面名称"
                placeholder="例如：主接线画面（留空默认「主画面」）"
                disabled={busy}
                value={screenTitle}
                onChange={(event) => setScreenTitle(event.target.value)}
              />
            </label>

            <p className="hmi-form__hint">
              创建后将自动打开新工程的编辑画布，你可随时在左侧「工程目录」中新增画面、业务弹窗与点表。
            </p>

            <div className="hmi-onboarding__primary-actions">
              <button
                type="submit"
                className="hmi-btn hmi-btn--primary"
                disabled={busy || !trimmedProject}
              >
                <IconPlus size={14} />
                <span>{busy ? '正在创建…' : '创建并进入工程'}</span>
              </button>
            </div>
          </form>

          <div className="hmi-onboarding__divider">
            <button
              type="button"
              className="hmi-btn hmi-btn--ghost hmi-onboarding__import-toggle"
              aria-expanded={importOpen}
              disabled={busy}
              onClick={() => {
                if (importOpen) closeImportSection()
                else setImportOpen(true)
                setError(null)
              }}
            >
              <IconUpload size={13} />
              <span>{importOpen ? '收起导入工程备份' : '或导入已有工程备份（.zip）'}</span>
            </button>
          </div>

          {importOpen && (
            <div className="hmi-onboarding__import-box">
              <div className="hmi-form__row">
                <span className="hmi-form__label">工程备份文件（ZIP）</span>
                {renderZipFilePicker({
                  inputRef: fileRef,
                  file: importFile,
                  ariaLabel: '选择工程备份 ZIP 文件',
                  placeholder: '点击或拖拽 .zip 备份文件到此处',
                  className: 'hmi-onboarding__file',
                  disabled: busy,
                  onChange: setImportFile,
                })}
              </div>
              <label className="hmi-form__row">
                <span className="hmi-form__label">导入后工程名称（可选）</span>
                <input
                  className="hmi-input"
                  aria-label="导入后工程名称"
                  placeholder="留空则使用备份内原名称"
                  disabled={busy}
                  value={importName}
                  onChange={(event) => setImportName(event.target.value)}
                />
              </label>
              <div className="hmi-onboarding__import-actions">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--outline"
                  disabled={busy || !importFile}
                  onClick={() => { void handleImport() }}
                >
                  <IconUpload size={13} />
                  <span>导入并进入工程</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <footer className="hmi-dialog__foot">
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost"
            disabled={busy}
            onClick={handleDismiss}
          >
            稍后再建
          </button>
        </footer>
      </div>
    </div>
  )
}
