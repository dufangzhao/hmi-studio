import { useEffect, useMemo, useState } from 'react'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type {
  BuiltInThemeId,
  DuplicateScreenPreviewResponse,
  ProjectJson,
  ProjectResponse,
  ScreenIndexEntry,
  ScreenKind,
} from '../contracts'
import { Tooltip } from '../components/Tooltip'
import { apiClient, HmiApiError } from '../services/apiClient'
import {
  IconChevronDown, IconChevronUp, IconClose, IconCopy, IconEdit, IconPlus, IconScreens, IconStar, IconTrash,
} from './icons'
import type { Notify } from './toast'
import './phase12.css'
import './management.css'

export interface ScreenManagerModalProps {
  open: boolean
  project: ProjectResponse
  activeScreenId: string
  onClose: () => void
  onOpenScreen: (screenId: string) => void
  onProjectChanged: () => Promise<void>
  onNotify: Notify
}

type ManagerTab = 'main' | 'popup' | 'settings'

interface PendingForceDelete {
  screenId: string
  title: string
  message?: string
}

// The index keeps the same key through renames and changes of display order.
function allocateScreenId(kind: ScreenKind) {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return kind + '-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function ScreenManagerModal({
  open,
  project,
  activeScreenId,
  onClose,
  onOpenScreen,
  onProjectChanged,
  onNotify,
}: ScreenManagerModalProps) {
  const [tab, setTab] = useState<ManagerTab>('main')
  const [busy, setBusy] = useState(false)

  // 新建表单
  const [newTitle, setNewTitle] = useState('')
  const [newWidth, setNewWidth] = useState(1920)
  const [newHeight, setNewHeight] = useState(1080)

  // 复制表单
  const [dupSource, setDupSource] = useState<ScreenIndexEntry | null>(null)
  const [dupNewId, setDupNewId] = useState('')
  const [dupNewTitle, setDupNewTitle] = useState('')
  const [dupFrom, setDupFrom] = useState('')
  const [dupTo, setDupTo] = useState('')
  const [dupPreview, setDupPreview] = useState<DuplicateScreenPreviewResponse | null>(null)

  // 内联重命名
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')

  // 409 SCREEN_IN_USE 强制删除二次确认
  const [pendingDelete, setPendingDelete] = useState<PendingForceDelete | null>(null)

  // 工程设置表单
  const [projName, setProjName] = useState(project.project.name)
  const [projDefaultScreen, setProjDefaultScreen] = useState(project.project.defaultScreen)
  const [projDefaultTheme, setProjDefaultTheme] = useState<BuiltInThemeId>(
    project.project.defaultTheme === 'control-dark' ? 'control-dark' : 'engineering-light',
  )

  useEffect(() => {
    if (!open) return
    setTab(project.project.screens.find(s => s.id === activeScreenId)?.kind === 'popup' ? 'popup' : 'main')
    setNewTitle('')
  }, [open, activeScreenId])

  useEffect(() => {
    if (!open) return
    setProjName(project.project.name)
    setProjDefaultScreen(project.project.defaultScreen)
    setProjDefaultTheme(project.project.defaultTheme === 'control-dark' ? 'control-dark' : 'engineering-light')
    setPendingDelete(null)
    setDupSource(null)
    setDupPreview(null)
    setRenamingId(null)
  }, [open, project])

  useEffect(() => {
    setDupSource(null)
    setDupPreview(null)
    setRenamingId(null)
    setPendingDelete(null)
    setNewTitle('')
    if (tab === 'popup') {
      setNewWidth(760)
      setNewHeight(520)
    } else if (tab === 'main') {
      setNewWidth(1920)
      setNewHeight(1080)
    }
  }, [tab])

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

  const screens = project.project.screens
  const mainScreens = useMemo(() => screens.filter((s) => (s.kind ?? 'screen') !== 'popup'), [screens])
  const popupScreens = useMemo(() => screens.filter((s) => s.kind === 'popup'), [screens])
  const visibleScreens = tab === 'popup' ? popupScreens : mainScreens

  if (!open) return null

  const projectEtag = project.projectEtag ?? ''

  async function saveProjectPatch(nextProject: ProjectJson, successMsg: string) {
    setBusy(true)
    try {
      await apiClient.saveProject(nextProject, projectEtag)
      await onProjectChanged()
      onNotify(successMsg, 'success')
    } catch (cause) {
      onNotify(`保存工程配置失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const noun = tab === 'popup' ? '弹窗' : '画面'
  const sameName = (title: string, except?: string) => visibleScreens.some(s => s.id !== except && s.title.trim() === title.trim())
  const duplicateName = !!newTitle.trim() && sameName(newTitle)
  const canCreate = !!newTitle.trim() && !duplicateName && newWidth >= 320 && newHeight >= 240
  const canCopy = !!dupNewTitle.trim() && !sameName(dupNewTitle)
  async function handleCreate() {
    if (busy || !canCreate) return
    const kind: ScreenKind = tab === 'popup' ? 'popup' : 'screen'
    const id = allocateScreenId(kind)
    const title = newTitle.trim()
    setBusy(true)
    try {
      await apiClient.createScreen({
        id,
        title,
        kind,
        width: Math.max(320, Number(newWidth) || (kind === 'popup' ? 760 : 1920)),
        height: Math.max(240, Number(newHeight) || (kind === 'popup' ? 520 : 1080)),
        gridSize: 16,
        popup: kind === 'popup'
          ? {
            width: Math.max(320, Number(newWidth) || 760),
            height: Math.max(240, Number(newHeight) || 520),
            closeOnBackdrop: true,
          }
          : undefined,
      }, projectEtag)
      setNewTitle('')
      await onProjectChanged()
      onNotify(`已新建${kind === 'popup' ? '业务弹窗' : '主画面'}「${title}」`, 'success')
    } catch (cause) {
      onNotify(`新建失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function handlePreviewDuplicate() {
    if (!dupSource || !canCopy || busy) return
    const id = dupNewId
    setBusy(true)
    try {
      const preview = await apiClient.previewDuplicateScreen(dupSource.id, {
        newId: id,
        newTitle: dupNewTitle.trim(),
        prefixReplace: { from: dupFrom.trim(), to: dupTo.trim(), includeLabels: true, dryRun: true },
      })
      setDupPreview(preview)
    } catch (cause) {
      onNotify(`预览复制失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function handleConfirmDuplicate() {
    if (!dupSource || !canCopy || busy) return
    const id = dupNewId
    setBusy(true)
    try {
      const res = await apiClient.duplicateScreen(dupSource.id, {
        newId: id,
        newTitle: dupNewTitle.trim(),
        prefixReplace: dupFrom.trim()
          ? { from: dupFrom.trim(), to: dupTo.trim(), includeLabels: true }
          : undefined,
      }, projectEtag)
      setDupSource(null)
      setDupPreview(null)
      await onProjectChanged()
      onNotify(`已复制生成「${res.screen.title}」（替换 ${res.remappedCount} 处绑定）`, 'success')
    } catch (cause) {
      onNotify(`复制失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(entry: ScreenIndexEntry, force = false) {
    setBusy(true)
    try {
      await apiClient.deleteScreen(entry.id, projectEtag, { force })
      setPendingDelete(null)
      await onProjectChanged()
      onNotify(`已删除画面「${entry.title}」`, 'success')
      if (entry.id === activeScreenId && project.project.defaultScreen !== entry.id) {
        onOpenScreen(project.project.defaultScreen)
      }
    } catch (cause) {
      if (!force && cause instanceof HmiApiError && cause.status === 409) {
        setPendingDelete({
          screenId: entry.id,
          title: entry.title,
          message: cause.message || '该画面仍被其他画面引用。',
        })
      } else {
        onNotify(`删除失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleMove(entry: ScreenIndexEntry, delta: -1 | 1) {
    const idx = screens.findIndex((s) => s.id === entry.id)
    const neighbor = visibleScreens[visibleScreens.indexOf(entry) + delta]
    if (!neighbor || idx < 0) return
    const next = screens.map(s => s === entry ? neighbor : s === neighbor ? entry : s)
    await saveProjectPatch({ ...project.project, screens: next }, '已调整画面顺序')
  }

  async function handleCommitRename(entry: ScreenIndexEntry) {
    const nextTitle = renameText.trim()
    if (sameName(nextTitle, entry.id)) {
      onNotify('名称已使用，请换一个名称', 'warn')
      return
    }
    setRenamingId(null)
    if (!nextTitle || nextTitle === entry.title) return
    const nextScreens = screens.map((s) => (s.id === entry.id ? { ...s, title: nextTitle } : s))
    await saveProjectPatch({ ...project.project, screens: nextScreens }, `已重命名为「${nextTitle}」`)
  }

  async function handleSetDefault(entry: ScreenIndexEntry) {
    await saveProjectPatch({ ...project.project, defaultScreen: entry.id }, `已将「${entry.title}」设为默认画面`)
  }

  async function handleSaveSettings() {
    const name = projName.trim()
    if (!name) {
      onNotify('工程名称不能为空。', 'warn')
      return
    }
    await saveProjectPatch(
      {
        ...project.project,
        name,
        defaultScreen: projDefaultScreen,
        defaultTheme: projDefaultTheme,
      },
      '工程设置已保存',
    )
  }

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) onClose()
      }}
    >
      <div className="hmi-dialog hmi-p12-modal" role="dialog" aria-modal="true" aria-label="画面与工程管理">
        <header className="hmi-dialog__head">
          <span className="hmi-p12-head-icon" aria-hidden="true">
            <IconScreens size={16} />
          </span>
          <span className="hmi-dialog__title">画面管理</span>
          <span className="hmi-dialog__sub">
            {project.project.name}
          </span>
          <Tooltip content="关闭（Esc）">
            <button type="button" className="hmi-icon-btn hmi-p12-head-close" onClick={onClose} disabled={busy} aria-label="关闭">
              <IconClose size={14} />
            </button>
          </Tooltip>
        </header>

        <div className="hmi-p12-tabs" role="tablist">
          <button type="button" role="tab" className="hmi-p12-tab" aria-selected={tab === 'main'} disabled={busy} data-active={tab === 'main'} onClick={() => setTab('main')}>
            主画面 ({mainScreens.length})
          </button>
          <button type="button" role="tab" className="hmi-p12-tab" aria-selected={tab === 'popup'} disabled={busy} data-active={tab === 'popup'} onClick={() => setTab('popup')}>
            业务弹窗 ({popupScreens.length})
          </button>
          <button type="button" role="tab" className="hmi-p12-tab" aria-selected={tab === 'settings'} disabled={busy} data-active={tab === 'settings'} onClick={() => setTab('settings')}>
            工程设置
          </button>
        </div>

        <div className="hmi-dialog__body hmi-p12-modal__body">
          {pendingDelete && (
            <div className="hmi-alert hmi-alert--warn" role="alert">
              <div className="hmi-alert__main">
                <strong>{pendingDelete.message ? `「${pendingDelete.title}」仍被引用` : `确认删除「${pendingDelete.title}」？`}</strong>
                <span>{pendingDelete.message}</span>
              </div>
              <div className="hmi-alert__actions">
                <button type="button" className="hmi-btn hmi-btn--tiny" disabled={busy} onClick={() => setPendingDelete(null)}>取消</button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--danger hmi-btn--tiny"
                  disabled={busy}
                  onClick={() => {
                    const entry = screens.find((s) => s.id === pendingDelete.screenId)
                    if (entry) void handleDelete(entry, !!pendingDelete.message)
                  }}
                >
                  {pendingDelete.message ? '强制删除' : '确认删除'}
                </button>
              </div>
            </div>
          )}

          {tab === 'settings' ? (
            <div className="hmi-form">
              <label className="hmi-form__row">
                <span className="hmi-form__label">工程名称</span>
                <input className="hmi-input" value={projName} onChange={(e) => setProjName(e.target.value)} />
              </label>
              <label className="hmi-form__row">
                <span className="hmi-form__label">默认主画面</span>
                <select
                  className="hmi-input"
                  value={projDefaultScreen}
                  onChange={(e) => setProjDefaultScreen(e.target.value)}
                >
                  {mainScreens.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                </select>
              </label>
              <label className="hmi-form__row">
                <span className="hmi-form__label">默认主题</span>
                <select
                  className="hmi-input"
                  value={projDefaultTheme}
                  onChange={(e) => setProjDefaultTheme(e.target.value as BuiltInThemeId)}
                >
                  <option value="engineering-light">浅蓝工程</option>
                  <option value="control-dark">暗色中控</option>
                </select>
              </label>
              <div className="hmi-p12-actions-end">
                <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy} onClick={() => { void handleSaveSettings() }}>
                  保存工程设置
                </button>
              </div>
            </div>
          ) : (
            <>
              <form className="hmi-p12-create-bar" onSubmit={event => { event.preventDefault(); void handleCreate() }}>
                <label className="hmi-manage-field">
                  <span>{noun}名称</span>
                  <input className="hmi-input" required disabled={busy} value={newTitle}
                    autoComplete="off" aria-invalid={duplicateName} onChange={e => setNewTitle(e.target.value)} />
                </label>
                <label className="hmi-manage-field">
                  <span>宽度 · px</span>
                  <input className="hmi-input tabular-nums" type="number" min={320} required disabled={busy}
                    value={newWidth || ''} onChange={e => setNewWidth(Number(e.target.value))} aria-label="宽度"/>
                </label>
                <label className="hmi-manage-field">
                  <span>高度 · px</span>
                  <input className="hmi-input tabular-nums" type="number" min={240} required disabled={busy}
                    value={newHeight || ''} onChange={e => setNewHeight(Number(e.target.value))} aria-label="高度"/>
                </label>
                <button type="submit" className="hmi-btn hmi-btn--primary" disabled={busy || !canCreate}>
                  <IconPlus size={14} />新建{noun}
                </button>
                {duplicateName && <small role="alert">此名称已使用</small>}
              </form>

              <div className="hmi-p12-list">
                {visibleScreens.length === 0 ? (
                  <p className="hmi-muted">暂无{tab === 'popup' ? '业务弹窗' : '主画面'}。</p>
                ) : (
                  visibleScreens.map((entry, index) => {
                    const isDefault = entry.id === project.project.defaultScreen
                    const isActive = entry.id === activeScreenId
                    const isRenaming = renamingId === entry.id
                    return (
                      <div key={entry.id} className="hmi-p12-list__row" data-active={isActive}>
                        <div className="hmi-p12-list__info">
                          {isRenaming ? (
                            <form className="hmi-rename" onSubmit={e => { e.preventDefault(); void handleCommitRename(entry) }}>
                              <input className="hmi-input" autoFocus aria-label="新名称" value={renameText}
                                onChange={e => setRenameText(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Escape') { e.stopPropagation(); setRenamingId(null) }
                                }}/>
                              <button className="hmi-btn hmi-btn--primary" disabled={busy || !renameText.trim()}>保存</button>
                              <button type="button" className="hmi-btn" onClick={() => setRenamingId(null)}>取消</button>
                            </form>
                          ) : (
                            <>
                              <button type="button" className="hmi-screen-name" aria-label={`重命名 ${entry.title}`}
                                title={`${entry.title} · 重命名`} disabled={busy}
                                onClick={() => { setRenamingId(entry.id); setRenameText(entry.title) }}>
                                <span className="hmi-p12-list__title">{entry.title}</span>
                                <IconEdit size={14} />
                              </button>
                              {isDefault && <span className="hmi-badge hmi-badge--dir" data-dir="read">默认</span>}
                              {isActive && <span className="hmi-badge">当前</span>}
                            </>
                          )}
                        </div>
                        {!isRenaming && <div className="hmi-p12-list__ops">
                          <button
                            type="button"
                            className="hmi-btn hmi-btn--tiny"
                            disabled={busy}
                            onClick={() => {
                              onOpenScreen(entry.id)
                              onClose()
                            }}
                          >
                            打开编辑
                          </button>
                          <Tooltip content="复制并替换前缀">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-p12-row-icon"
                              aria-label={`复制 ${entry.title}`}
                              disabled={busy}
                              onClick={() => {
                                setDupSource(entry)
                                setDupNewId(allocateScreenId(entry.kind ?? 'screen'))
                                setDupNewTitle(`${entry.title} 副本`)
                                setDupFrom('')
                                setDupTo('')
                                setDupPreview(null)
                              }}
                            >
                              <IconCopy size={13} />
                            </button>
                          </Tooltip>
                          {tab === 'main' && !isDefault && (
                            <Tooltip content="设为默认主画面">
                              <button
                                type="button"
                                className="hmi-icon-btn hmi-p12-row-icon"
                                aria-label={`将 ${entry.title} 设为默认`}
                                disabled={busy}
                                onClick={() => { void handleSetDefault(entry) }}
                              >
                                <IconStar size={13} />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip content="上移">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-p12-row-icon"
                              aria-label={`上移 ${entry.title}`}
                              disabled={busy || index === 0}
                              onClick={() => { void handleMove(entry, -1) }}
                            >
                              <IconChevronUp size={13} />
                            </button>
                          </Tooltip>
                          <Tooltip content="下移">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-p12-row-icon"
                              aria-label={`下移 ${entry.title}`}
                              disabled={busy || index === visibleScreens.length - 1}
                              onClick={() => { void handleMove(entry, 1) }}
                            >
                              <IconChevronDown size={13} />
                            </button>
                          </Tooltip>
                          <Tooltip content={isDefault ? '默认主画面不可直接删除' : '删除此画面'}>
                            <span className="hmi-p12-tip-wrap">
                              <button
                                type="button"
                                className="hmi-icon-btn hmi-p12-row-icon hmi-p12-row-icon--danger"
                                aria-label={`删除 ${entry.title}`}
                                disabled={busy || isDefault}
                                onClick={() => setPendingDelete({ screenId: entry.id, title: entry.title })}
                              >
                                <IconTrash size={13} />
                              </button>
                            </span>
                          </Tooltip>
                        </div>}
                      </div>
                    )
                  })
                )}
              </div>

              {dupSource && (
                <div className="hmi-p12-dup-box">
                  <div className="hmi-p12-dup-box__head">
                    <strong>复制{noun} · {dupSource.title}</strong>
                    <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" onClick={() => { setDupSource(null); setDupPreview(null) }}>
                      取消
                    </button>
                  </div>
                  <div className="hmi-grid2">
                    <label className="hmi-form__row">
                      <span className="hmi-form__label">副本名称</span>
                      <input className="hmi-input" autoFocus disabled={busy} value={dupNewTitle}
                        onChange={e => { setDupNewTitle(e.target.value); setDupPreview(null) }} />
                      {sameName(dupNewTitle) && <small role="alert">此名称已使用</small>}
                    </label>
                    <label className="hmi-form__row">
                      <span className="hmi-form__label">变量前缀替换（原前缀）</span>
                      <input className="hmi-input tabular-nums" placeholder="如 VFD_INU1." value={dupFrom} disabled={busy} onChange={e => { setDupFrom(e.target.value); setDupPreview(null) }} />
                    </label>
                    <label className="hmi-form__row">
                      <span className="hmi-form__label">替换为（新前缀）</span>
                      <input className="hmi-input tabular-nums" placeholder="如 VFD_INU2." value={dupTo} disabled={busy} onChange={e => { setDupTo(e.target.value); setDupPreview(null) }} />
                    </label>
                  </div>
                  {dupPreview && (
                    <div className="hmi-p12-dup-preview">
                      <span>预计替换绑定：<strong className="tabular-nums">{dupPreview.remappedCount}</strong> 处（匹配点表 {dupPreview.matchedTagCount} 处）</span>
                      {dupPreview.missingTagIds.length > 0 && (
                        <span className="hmi-p12-warn-text">
                          点表缺失 {dupPreview.missingTagIds.length} 个变量：{dupPreview.missingTagIds.slice(0, 5).join(', ')}
                          {dupPreview.missingTagIds.length > 5 ? '…' : ''}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="hmi-p12-actions-end">
                    <button type="button" className="hmi-btn" disabled={busy || !canCopy} onClick={() => { void handlePreviewDuplicate() }}>
                      预览替换
                    </button>
                    <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy || !canCopy} onClick={() => { void handleConfirmDuplicate() }}>
                      确认复制
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
