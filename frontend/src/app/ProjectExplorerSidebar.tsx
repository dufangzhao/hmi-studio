import { useEffect, useMemo, useRef, useState } from 'react'
import { renderZipFilePicker } from '../components/FilePickerField'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type {
  DuplicateScreenPreviewResponse,
  ProjectJson,
  ProjectResponse,
  ScreenIndexEntry,
  ScreenKind,
  WorkspaceProjectSummary,
  WorkspaceScreenSummary,
  WorkspaceVersionSummary,
} from '../contracts'
import { roleAllows } from '../contracts'
import { Tooltip } from '../components/Tooltip'
import { apiClient, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import type { WorkspaceNavigationTarget } from '../services/workspaceScope'
import { isBlankStarterRoot } from '../services/workspaceScope'
import {
  IconChevronDown, IconChevronUp, IconClose, IconCopy, IconDownload, IconEdit, IconEquipment,
  IconFolder, IconGrid, IconHistory, IconImage, IconMoon, IconMore, IconPlus, IconPopup, IconPublish,
  IconRefresh, IconScreens, IconStar, IconSun, IconTrash, IconUpload,
} from './icons'
import type { Notify } from './toast'
import './projectExplorer.css'

export interface ProjectExplorerSidebarProps {
  variant: 'docked' | 'embedded'
  sessionVersion?: number
  project: ProjectResponse
  activeScreenId: string
  editing: boolean
  canEdit: boolean
  hasUnsavedChanges: boolean
  workspaceEnabled: boolean
  workspaceManagerAvailable: boolean
  currentWorkspaceId: string | null
  currentVersionId: string | null
  workspaces: readonly WorkspaceProjectSummary[]
  workspacesLoading: boolean
  tagCount: number
  equipmentCount: number
  onRefreshWorkspaces: () => Promise<void>
  onProjectChanged: () => Promise<void>
  onProjectDefaultThemeSaved?: () => void
  /** 保存过程由 App 持有，切换侧栏后仍能刷新工程，并与画面设置互斥。 */
  onSaveProjectPatch?: (next: ProjectJson, message: string, etag: string, onThemeSaved?: () => void) => Promise<boolean>
  projectConfigBusy?: boolean
  /** 由常驻宿主（App）执行删除与后续切屏，确保切侧栏卸载目录树时不丢失删除收尾，并保护确认后的新增编辑。 */
  onDeleteScreen?: (entry: ScreenIndexEntry, baseEtag: string, force: boolean) => Promise<void>
  onSelectScreen: (screenId: string, options?: { discardDirty?: boolean }) => void
  onEditScreen: (screenId: string) => void
  onPreviewPopup?: (screenId: string) => void
  onNavigateWorkspace: (target: WorkspaceNavigationTarget) => void
  onOpenTagManager?: () => void
  onOpenEquipment?: () => void
  onOpenAssetManager?: () => void
  onOpenOnboarding?: () => void
  onClose?: () => void
  onNotify: Notify
}

interface TreeProjectNode {
  key: string
  workspaceId: string | null
  name: string
  isActiveProject: boolean
  isCurrentDraft: boolean
  isCurrentPublished: boolean
  defaultScreen?: string
  screens: readonly WorkspaceScreenSummary[]
  versions: readonly WorkspaceVersionSummary[]
}

interface CopyWorkspaceState {
  workspaceId: string
  sourceName: string
  versionId?: string
  versionLabel?: string
}

interface PendingDeleteScreen {
  entry: ScreenIndexEntry
  baseEtag: string
  message?: string
}

interface RenamingScreenState {
  entry: ScreenIndexEntry
  baseEtag: string
}

interface DuplicateSourceState {
  entry: ScreenIndexEntry
  baseEtag: string
}

function allocateScreenId(kind: ScreenKind): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  return `${kind}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

function describeFailure(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.serverMessage) return cause.serverMessage
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return '当前账号无权执行此操作（403）。'
    if (cause.status === 404) return '目标工程或画面不存在（404）。'
    if (cause.status === 400) return '请求参数或配置校验未通过（400）。'
  }
  return cause instanceof Error && cause.message ? cause.message : String(cause)
}

function formatShortTime(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '—'
  const date = new Date(tsMs)
  const pad = (v: number) => String(v).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function triggerDownload(blob: Blob, filename: string): void {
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

export function ProjectExplorerSidebar({
  variant,
  sessionVersion,
  project,
  activeScreenId,
  editing,
  canEdit,
  hasUnsavedChanges,
  workspaceEnabled,
  workspaceManagerAvailable,
  currentWorkspaceId,
  currentVersionId,
  workspaces,
  workspacesLoading,
  tagCount,
  equipmentCount,
  onRefreshWorkspaces,
  onProjectChanged,
  onProjectDefaultThemeSaved,
  onSaveProjectPatch,
  projectConfigBusy = false,
  onDeleteScreen,
  onSelectScreen,
  onEditScreen,
  onPreviewPopup,
  onNavigateWorkspace,
  onOpenTagManager,
  onOpenEquipment,
  onOpenAssetManager,
  onOpenOnboarding,
  onClose,
  onNotify,
}: ProjectExplorerSidebarProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const mountedRef = useRef(true)
  const latestPermsRef = useRef({ canEdit, workspaceManagerAvailable, isPublishedPage: Boolean(currentVersionId) })
  latestPermsRef.current = { canEdit, workspaceManagerAvailable, isPublishedPage: Boolean(currentVersionId) }

  const [localBusy, setBusy] = useState(false)
  const busy = localBusy || projectConfigBusy
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null)

  // 展开折叠状态：当前所在工程默认展开，其余工程默认收起。
  const [expandedProjects, setExpandedProjects] = useState<Readonly<Record<string, boolean>>>({})
  const [collapsedFolders, setCollapsedFolders] = useState<Readonly<Record<string, boolean>>>({})

  // 新建工程 / 导入 ZIP 内联面板
  const [createProjectOpen, setCreateProjectOpen] = useState(false)
  const [newProjName, setNewProjName] = useState('')
  const [newProjScreen, setNewProjScreen] = useState('')
  const [importOpen, setImportOpen] = useState(false)
  const [importName, setImportName] = useState('')
  const [importFile, setImportFile] = useState<File | null>(null)

  // 工程发布 / 另存草稿内联确认
  const [confirmPublishWsId, setConfirmPublishWsId] = useState<string | null>(null)
  const [copyWs, setCopyWs] = useState<CopyWorkspaceState | null>(null)
  const [copyWsName, setCopyWsName] = useState('')

  // 新建画面 / 弹窗内联表单
  const [creatingScreenKind, setCreatingScreenKind] = useState<ScreenKind | null>(null)
  const [newScreenTitle, setNewScreenTitle] = useState('')
  const [newScreenW, setNewScreenW] = useState(1920)
  const [newScreenH, setNewScreenH] = useState(1080)

  // 内联重命名画面（锚定打开时的 projectEtag，防止覆盖并发修改）
  const [renamingScreen, setRenamingScreen] = useState<RenamingScreenState | null>(null)
  const [renameText, setRenameText] = useState('')

  // 复制画面（含前缀替换预览与 ETag 锚定）
  const [dupSource, setDupSource] = useState<DuplicateSourceState | null>(null)
  const [dupNewId, setDupNewId] = useState('')
  const [dupNewTitle, setDupNewTitle] = useState('')
  const [dupFrom, setDupFrom] = useState('')
  const [dupTo, setDupTo] = useState('')
  const [dupPreview, setDupPreview] = useState<DuplicateScreenPreviewResponse | null>(null)

  // 删除画面 / 409 SCREEN_IN_USE 强制删除（锚定 ETag）
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteScreen | null>(null)

  const [renamingProject, setRenamingProject] = useState<{
    baseEtag: string
    originalName: string
    name: string
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // 登录会话切换（即使父组件未重建实例）立即屏蔽并清空所有未提交表单、已选文件与待确认状态，严防跨账号串户。
  const prevSessionRef = useRef(sessionVersion)
  const sessionChanged = prevSessionRef.current !== sessionVersion
  useEffect(() => {
    if (prevSessionRef.current === sessionVersion) return
    prevSessionRef.current = sessionVersion
    setOpenMenuKey(null)
    setCreateProjectOpen(false)
    setNewProjName('')
    setNewProjScreen('')
    setImportOpen(false)
    setImportName('')
    setImportFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    setConfirmPublishWsId(null)
    setCopyWs(null)
    setCopyWsName('')
    setCreatingScreenKind(null)
    setNewScreenTitle('')
    setRenamingScreen(null)
    setRenameText('')
    setDupSource(null)
    setDupPreview(null)
    setPendingDelete(null)
    setRenamingProject(null)
    setBusy(false)
  }, [sessionVersion])

  // 权限收紧时立即收起对应的内联操作表单与确认状态，杜绝残留可执行入口。
  useEffect(() => {
    if (!canEdit) {
      setCreatingScreenKind(null)
      setRenamingScreen(null)
      setDupSource(null)
      setDupPreview(null)
      setPendingDelete(null)
      setRenamingProject(null)
    }
  }, [canEdit])

  function closeCreateProjectPanel() {
    setCreateProjectOpen(false)
    setNewProjName('')
    setNewProjScreen('')
  }

  function closeImportPanel() {
    setImportOpen(false)
    setImportFile(null)
    setImportName('')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  useEffect(() => {
    if (!workspaceManagerAvailable) {
      closeCreateProjectPanel()
      closeImportPanel()
      setConfirmPublishWsId(null)
      setCopyWs(null)
      setCopyWsName('')
    }
  }, [workspaceManagerAvailable])

  useEffect(() => {
    if (currentVersionId) setConfirmPublishWsId(null)
  }, [currentVersionId])

  const hasActiveInlinePanel = Boolean(
    openMenuKey || createProjectOpen || importOpen || confirmPublishWsId || copyWs ||
    creatingScreenKind || renamingScreen || dupSource || pendingDelete || renamingProject,
  )

  // 统一关闭悬浮菜单与内联表单（点外部关菜单，按 Esc 依次收起菜单或内联卡片）。
  useEffect(() => {
    if (!hasActiveInlinePanel || typeof document === 'undefined' || typeof window === 'undefined') return
    const onDown = (event: MouseEvent) => {
      if (!openMenuKey) return
      const target = event.target as HTMLElement | null
      if (!target?.closest('.hmi-tree__menu-wrap')) setOpenMenuKey(null)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || busy) return
      if (isOpenSelectTarget(event.target)) return
      if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      if (renamingProject) { setRenamingProject(null); return }
      if (openMenuKey) {
        setOpenMenuKey(null)
        return
      }
      if (renamingScreen) { setRenamingScreen(null); return }
      if (pendingDelete) { setPendingDelete(null); return }
      if (confirmPublishWsId) { setConfirmPublishWsId(null); return }
      if (dupSource) { setDupSource(null); setDupPreview(null); return }
      if (copyWs) { setCopyWs(null); setCopyWsName(''); return }
      if (creatingScreenKind) { setCreatingScreenKind(null); return }
      if (importOpen) { closeImportPanel(); return }
      if (createProjectOpen) { closeCreateProjectPanel() }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [
    busy, confirmPublishWsId, copyWs, createProjectOpen, creatingScreenKind, dupSource,
    hasActiveInlinePanel, importOpen, openMenuKey, pendingDelete, renamingProject, renamingScreen,
  ])

  const activeScreenEntries = project.project.screens
  const activeMainScreens = useMemo(
    () => activeScreenEntries.filter((s) => (s.kind ?? 'screen') !== 'popup'),
    [activeScreenEntries],
  )
  const activePopupScreens = useMemo(
    () => activeScreenEntries.filter((s) => s.kind === 'popup'),
    [activeScreenEntries],
  )

  const blankStarterRoot = isBlankStarterRoot(project, currentWorkspaceId)

  const projectNodes = useMemo<TreeProjectNode[]>(() => {
    const activeScreens: WorkspaceScreenSummary[] = activeScreenEntries.map((s) => ({
      id: s.id,
      title: s.title,
      kind: s.kind ?? 'screen',
    }))
    const list: TreeProjectNode[] = []

    if (!currentWorkspaceId && !blankStarterRoot) {
      list.push({
        key: '__root__',
        workspaceId: null,
        name: project.project.name,
        isActiveProject: true,
        isCurrentDraft: canEdit,
        isCurrentPublished: false,
        defaultScreen: project.project.defaultScreen,
        screens: activeScreens,
        versions: [],
      })
    }

    for (const ws of workspaces) {
      const isActive = currentWorkspaceId === ws.id
      list.push({
        key: ws.id,
        workspaceId: ws.id,
        name: isActive ? project.project.name : ws.name,
        isActiveProject: isActive,
        isCurrentDraft: isActive && !currentVersionId,
        isCurrentPublished: isActive && Boolean(currentVersionId),
        defaultScreen: isActive ? project.project.defaultScreen : ws.defaultScreen,
        screens: isActive ? activeScreens : (ws.screens ?? []),
        versions: [...(ws.versions ?? [])].sort((a, b) => b.createdAt - a.createdAt),
      })
    }

    // 若 URL 指向的个人工程尚未在 workspaces 列表中返回（加载中或同步延迟），保底展示当前工程节点。
    if (currentWorkspaceId && !list.some((node) => node.workspaceId === currentWorkspaceId)) {
      list.unshift({
        key: currentWorkspaceId,
        workspaceId: currentWorkspaceId,
        name: project.project.name,
        isActiveProject: true,
        isCurrentDraft: !currentVersionId,
        isCurrentPublished: Boolean(currentVersionId),
        defaultScreen: project.project.defaultScreen,
        screens: activeScreens,
        versions: [],
      })
    }
    return list
  }, [activeScreenEntries, blankStarterRoot, canEdit, currentVersionId, currentWorkspaceId, project.project.defaultScreen, project.project.name, workspaces])

  const projectEtag = project.projectEtag ?? ''
  const isPublishedPage = Boolean(currentVersionId)

  function isSessionCurrent(startedSession: number | undefined, scope: 'edit' | 'workspace' = 'workspace'): boolean {
    if (!mountedRef.current) return false
    if (scope === 'edit' && !latestPermsRef.current.canEdit) return false
    if (scope === 'workspace' && !latestPermsRef.current.workspaceManagerAvailable) return false
    if (startedSession !== undefined) {
      const current = authStore.getState()
      if (current.sessionVersion !== startedSession) return false
      if (current.ready && (!current.authenticated || current.sessionExpired || !roleAllows(current.user?.role, 'engineer'))) {
        return false
      }
    }
    return true
  }

  function isProjectExpanded(node: TreeProjectNode): boolean {
    if (Object.hasOwn(expandedProjects, node.key)) return expandedProjects[node.key]
    return node.isActiveProject
  }

  function toggleProject(key: string, currentOpen: boolean) {
    setExpandedProjects((prev) => ({ ...prev, [key]: !currentOpen }))
  }

  function isFolderOpen(folderKey: string, defaultOpen = true): boolean {
    if (Object.hasOwn(collapsedFolders, folderKey)) return !collapsedFolders[folderKey]
    return defaultOpen
  }

  function toggleFolder(folderKey: string, currentOpen: boolean) {
    setCollapsedFolders((prev) => ({ ...prev, [folderKey]: currentOpen }))
  }

  async function saveProjectPatch(nextProject: ProjectJson, successMsg: string, etagOverride?: string): Promise<boolean> {
    if (!canEdit || busy) return false
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'edit')) return false
    const etag = etagOverride ?? projectEtag
    if (onSaveProjectPatch) {
      return onSaveProjectPatch(nextProject, successMsg, etag, onProjectDefaultThemeSaved)
    }
    setBusy(true)
    try {
      await apiClient.saveProject(nextProject, etag)
      if (!isSessionCurrent(startedSession, 'edit')) return false
      await onProjectChanged()
      if (!isSessionCurrent(startedSession, 'edit')) return false
      if (latestPermsRef.current.workspaceManagerAvailable) void onRefreshWorkspaces()
      if (nextProject.defaultTheme !== project.project.defaultTheme) onProjectDefaultThemeSaved?.()
      onNotify(successMsg, 'success')
      return true
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'edit')) return false
      if (cause instanceof HmiApiError && cause.status === 409) {
        void onProjectChanged()
        onNotify('工程配置已被更新（版本冲突），已刷新最新配置，请重新核对后再保存。', 'warn')
      } else {
        onNotify(`保存工程配置失败：${describeFailure(cause)}`, 'error')
      }
      return false
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function sameActiveScreenName(kind: ScreenKind, title: string, exceptId?: string): boolean {
    const list = kind === 'popup' ? activePopupScreens : activeMainScreens
    return list.some((s) => s.id !== exceptId && s.title.trim() === title.trim())
  }

  async function handleCreateProject(mode: 'blank' | 'copyCurrent') {
    if (!workspaceManagerAvailable || busy) return
    const trimmed = newProjName.trim()
    if (!trimmed) {
      onNotify('请输入新工程名称。', 'warn')
      return
    }
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession)) return
    setBusy(true)
    try {
      const created = mode === 'copyCurrent' && currentWorkspaceId
        ? await apiClient.copyWorkspace(currentWorkspaceId, {
          name: trimmed,
          version: currentVersionId ?? undefined,
        })
        : await apiClient.createWorkspace({
          name: trimmed,
          template: mode === 'copyCurrent' ? 'current' : 'blank',
          initialScreenTitle: mode === 'blank' ? (newProjScreen.trim() || undefined) : undefined,
        })
      if (!isSessionCurrent(startedSession, 'workspace')) return
      closeCreateProjectPanel()
      onNotify(`已创建工程「${created.name}」`, 'success')
      await onRefreshWorkspaces()
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNavigateWorkspace({
        kind: 'workspace',
        workspaceId: created.id,
        screenId: created.defaultScreen ?? created.screens?.[0]?.id,
        edit: true,
      })
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNotify(`创建工程失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleImportWorkspace() {
    if (!workspaceManagerAvailable || busy || !importFile) {
      if (!importFile) onNotify('请先选择 ZIP 备份文件。', 'warn')
      return
    }
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'workspace')) return
    setBusy(true)
    try {
      const created = await apiClient.importWorkspace(importFile, {
        name: importName.trim() || undefined,
      })
      if (!isSessionCurrent(startedSession, 'workspace')) return
      closeImportPanel()
      onNotify(`已导入工程「${created.name}」`, 'success')
      await onRefreshWorkspaces()
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNavigateWorkspace({
        kind: 'workspace',
        workspaceId: created.id,
        screenId: created.defaultScreen ?? created.screens?.[0]?.id,
        edit: true,
      })
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNotify(`导入工程失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function executePublish(workspaceId: string, name: string) {
    if (!workspaceManagerAvailable || isPublishedPage || busy) return
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'workspace')) return
    setBusy(true)
    setConfirmPublishWsId(null)
    try {
      const version = await apiClient.publishWorkspace(workspaceId)
      if (!isSessionCurrent(startedSession, 'workspace') || latestPermsRef.current.isPublishedPage) return
      onNotify(`已发布「${name}」只读版本 ${version.id.slice(0, 8)}`, 'success')
      await onRefreshWorkspaces()
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNotify(`发布只读版本失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function requestPublish(node: TreeProjectNode) {
    if (!node.workspaceId || !workspaceManagerAvailable || isPublishedPage) return
    setOpenMenuKey(null)
    if (node.isCurrentDraft && hasUnsavedChanges) {
      setConfirmPublishWsId(node.workspaceId)
      return
    }
    void executePublish(node.workspaceId, node.name)
  }

  async function handleExport(workspaceId: string, versionId?: string) {
    if (!workspaceManagerAvailable || busy) return
    setOpenMenuKey(null)
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'workspace')) return
    setBusy(true)
    try {
      const file = await apiClient.exportWorkspace(workspaceId, { version: versionId })
      if (!isSessionCurrent(startedSession, 'workspace')) return
      triggerDownload(file.blob, file.filename)
      onNotify(`已导出备份：${file.filename}`, 'success')
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNotify(`导出备份失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleConfirmCopyWorkspace() {
    if (!workspaceManagerAvailable || !copyWs || busy) return
    const trimmed = copyWsName.trim()
    if (!trimmed) {
      onNotify('请输入新草稿工程名称。', 'warn')
      return
    }
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'workspace')) return
    setBusy(true)
    try {
      const created = await apiClient.copyWorkspace(copyWs.workspaceId, {
        name: trimmed,
        version: copyWs.versionId,
      })
      if (!isSessionCurrent(startedSession, 'workspace')) return
      const label = copyWs.versionId ? '已恢复为新草稿' : '已另存为新草稿'
      setCopyWs(null)
      setCopyWsName('')
      onNotify(`${label}「${created.name}」`, 'success')
      await onRefreshWorkspaces()
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNavigateWorkspace({
        kind: 'workspace',
        workspaceId: created.id,
        screenId: created.defaultScreen ?? created.screens?.[0]?.id,
        edit: true,
      })
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'workspace')) return
      onNotify(`生成新草稿失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function openCreateScreen(kind: ScreenKind) {
    if (!canEdit) return
    setCreatingScreenKind(kind)
    setNewScreenTitle('')
    setNewScreenW(kind === 'popup' ? 760 : 1920)
    setNewScreenH(kind === 'popup' ? 520 : 1080)
    setOpenMenuKey(null)
  }

  async function handleCreateScreen() {
    if (!canEdit || !creatingScreenKind || busy) return
    const kind = creatingScreenKind
    const title = newScreenTitle.trim()
    if (!title) return
    if (sameActiveScreenName(kind, title)) {
      onNotify('此名称已使用，请换一个名称。', 'warn')
      return
    }
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'edit')) return
    const id = allocateScreenId(kind)
    const width = Math.max(320, Number(newScreenW) || (kind === 'popup' ? 760 : 1920))
    const height = Math.max(240, Number(newScreenH) || (kind === 'popup' ? 520 : 1080))
    setBusy(true)
    try {
      await apiClient.createScreen({
        id,
        title,
        kind,
        width,
        height,
        gridSize: 16,
        popup: kind === 'popup' ? { width, height, closeOnBackdrop: true } : undefined,
      }, projectEtag)
      if (!isSessionCurrent(startedSession, 'edit')) return
      setCreatingScreenKind(null)
      setNewScreenTitle('')
      await onProjectChanged()
      if (!isSessionCurrent(startedSession, 'edit')) return
      if (latestPermsRef.current.workspaceManagerAvailable) void onRefreshWorkspaces()
      onNotify(`已新建${kind === 'popup' ? '业务弹窗' : '主画面'}「${title}」`, 'success')
      onEditScreen(id)
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'edit')) return
      onNotify(`新建失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleCommitRename() {
    if (!canEdit || !renamingScreen || busy) return
    const { entry, baseEtag } = renamingScreen
    if (baseEtag !== projectEtag) {
      setRenamingScreen(null)
      onNotify('工程目录已更新，请核对最新名称后再重命名。', 'warn')
      return
    }
    const nextTitle = renameText.trim()
    const kind: ScreenKind = entry.kind === 'popup' ? 'popup' : 'screen'
    if (nextTitle && sameActiveScreenName(kind, nextTitle, entry.id)) {
      onNotify('名称已使用，请换一个名称。', 'warn')
      return
    }
    if (!nextTitle || nextTitle === entry.title) {
      setRenamingScreen(null)
      return
    }
    const nextScreens = activeScreenEntries.map((s) => (s.id === entry.id ? { ...s, title: nextTitle } : s))
    const ok = await saveProjectPatch({ ...project.project, screens: nextScreens }, `已重命名为「${nextTitle}」`, baseEtag)
    if (ok) setRenamingScreen(null)
  }

  async function handleMoveScreen(entry: ScreenIndexEntry, delta: -1 | 1) {
    if (!canEdit || busy) return
    setOpenMenuKey(null)
    const sameKind = entry.kind === 'popup' ? activePopupScreens : activeMainScreens
    const neighbor = sameKind[sameKind.indexOf(entry) + delta]
    if (!neighbor) return
    const next = activeScreenEntries.map((s) => (s === entry ? neighbor : s === neighbor ? entry : s))
    await saveProjectPatch({ ...project.project, screens: next }, '已调整画面顺序')
  }

  async function handleSetDefault(entry: ScreenIndexEntry) {
    if (!canEdit || busy) return
    setOpenMenuKey(null)
    await saveProjectPatch({ ...project.project, defaultScreen: entry.id }, `已将「${entry.title}」设为默认主画面`)
  }

  async function handleDeleteScreen(pending: PendingDeleteScreen, force = false) {
    if (!canEdit || busy) return
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'edit')) return
    if (pending.baseEtag !== projectEtag) {
      setPendingDelete(null)
      onNotify('工程配置已更新，已取消本次删除，请重新核对目标。', 'warn')
      void onProjectChanged()
      return
    }
    const { entry, baseEtag } = pending
    setBusy(true)
    try {
      if (onDeleteScreen) {
        // 交由常驻 App 执行删除与后续目录刷新/默认画面回退，即使中途切离工程标签页也不会中断收尾。
        await onDeleteScreen(entry, baseEtag, force)
        if (isSessionCurrent(startedSession, 'edit')) setPendingDelete(null)
        return
      }
      const deletingActive = entry.id === activeScreenId
      await apiClient.deleteScreen(entry.id, baseEtag, { force })
      if (!isSessionCurrent(startedSession, 'edit')) return
      setPendingDelete(null)
      await onProjectChanged()
      if (!isSessionCurrent(startedSession, 'edit')) return
      if (latestPermsRef.current.workspaceManagerAvailable) void onRefreshWorkspaces()
      onNotify(`已删除「${entry.title}」`, 'success')
      if (deletingActive && project.project.defaultScreen !== entry.id) {
        onSelectScreen(project.project.defaultScreen, { discardDirty: true })
      }
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'edit')) return
      if (!force && cause instanceof HmiApiError && cause.status === 409 && cause.code === 'SCREEN_IN_USE') {
        setPendingDelete({
          entry,
          baseEtag,
          message: cause.serverMessage || '该画面仍被其他画面引用。',
        })
      } else if (cause instanceof HmiApiError && cause.status === 409) {
        setPendingDelete(null)
        void onProjectChanged()
        if (latestPermsRef.current.workspaceManagerAvailable) void onRefreshWorkspaces()
        onNotify('工程配置已更新（版本冲突），已刷新目录，请重新核对目标后再删除。', 'warn')
      } else {
        onNotify(`删除失败：${describeFailure(cause)}`, 'error')
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handlePreviewDuplicate() {
    if (!canEdit || !dupSource || !dupNewTitle.trim() || busy) return
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'edit')) return
    setBusy(true)
    try {
      const preview = await apiClient.previewDuplicateScreen(dupSource.entry.id, {
        newId: dupNewId,
        newTitle: dupNewTitle.trim(),
        prefixReplace: { from: dupFrom.trim(), to: dupTo.trim(), includeLabels: true, dryRun: true },
      })
      if (isSessionCurrent(startedSession, 'edit')) setDupPreview(preview)
    } catch (cause) {
      if (isSessionCurrent(startedSession, 'edit')) onNotify(`预览复制失败：${describeFailure(cause)}`, 'error')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleConfirmDuplicate() {
    if (!canEdit || !dupSource || !dupNewTitle.trim() || busy) return
    if (dupSource.baseEtag !== projectEtag) {
      onNotify('工程配置已更新，请关闭并重新打开复制面板核对后再试。', 'warn')
      return
    }
    const kind: ScreenKind = dupSource.entry.kind === 'popup' ? 'popup' : 'screen'
    if (sameActiveScreenName(kind, dupNewTitle)) {
      onNotify('此名称已使用，请换一个名称。', 'warn')
      return
    }
    const startedSession = sessionVersion
    if (!isSessionCurrent(startedSession, 'edit')) return
    setBusy(true)
    try {
      const res = await apiClient.duplicateScreen(dupSource.entry.id, {
        newId: dupNewId,
        newTitle: dupNewTitle.trim(),
        prefixReplace: dupFrom.trim()
          ? { from: dupFrom.trim(), to: dupTo.trim(), includeLabels: true }
          : undefined,
      }, dupSource.baseEtag)
      if (!isSessionCurrent(startedSession, 'edit')) return
      setDupSource(null)
      setDupPreview(null)
      await onProjectChanged()
      if (!isSessionCurrent(startedSession, 'edit')) return
      if (latestPermsRef.current.workspaceManagerAvailable) void onRefreshWorkspaces()
      onNotify(`已复制生成「${res.screen.title}」（替换 ${res.remappedCount} 处绑定）`, 'success')
    } catch (cause) {
      if (!isSessionCurrent(startedSession, 'edit')) return
      if (cause instanceof HmiApiError && cause.status === 409) {
        void onProjectChanged()
        onNotify('工程配置已更新（版本冲突），已刷新目录，请重新打开复制后再试。', 'warn')
      } else {
        onNotify(`复制失败：${describeFailure(cause)}`, 'error')
      }
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function handleRenameProject() {
    if (!canEdit || busy || !renamingProject || !isSessionCurrent(sessionVersion, 'edit')) return
    const { baseEtag, originalName, name } = renamingProject
    const trimmed = name.trim()
    if (!trimmed) {
      onNotify('工程名称不能为空。', 'warn')
      return
    }
    if (trimmed === originalName) {
      setRenamingProject(null)
      return
    }
    if (baseEtag !== projectEtag) {
      onNotify('工程版本冲突，请核对最新名称后重新打开重命名。', 'warn')
      void onProjectChanged()
      return
    }
    const ok = await saveProjectPatch({ ...project.project, name: trimmed }, `工程已重命名为「${trimmed}」`, baseEtag)
    if (ok) setRenamingProject(null)
  }

  const isDark = project.project.defaultTheme === 'control-dark'
  const nextThemeLabel = isDark ? '明亮工程' : '暗色中控'

  async function handleToggleProjectTheme() {
    if (!canEdit || busy) return
    setOpenMenuKey(null)
    await saveProjectPatch({
      ...project.project,
      defaultTheme: isDark ? 'engineering-light' : 'control-dark',
    }, `工程默认主题已切换为「${nextThemeLabel}」`)
  }

  function handleClickScreen(node: TreeProjectNode, scr: WorkspaceScreenSummary) {
    const isPopup = scr.kind === 'popup'
    if (node.isActiveProject) {
      if (editing) {
        onSelectScreen(scr.id)
      } else if (isPopup) {
        if (canEdit) onEditScreen(scr.id)
        else onPreviewPopup?.(scr.id)
      } else {
        onSelectScreen(scr.id)
      }
      return
    }
    if (node.workspaceId) {
      onNavigateWorkspace({
        kind: 'workspace',
        workspaceId: node.workspaceId,
        screenId: scr.id,
        edit: editing || isPopup,
      })
    }
  }

  const createScreenDuplicate = creatingScreenKind !== null && Boolean(newScreenTitle.trim()) &&
    sameActiveScreenName(creatingScreenKind, newScreenTitle)
  const pendingDeleteDiscardsDraft = Boolean(
    pendingDelete && pendingDelete.entry.id === activeScreenId && hasUnsavedChanges,
  )

  return (
    <div
      ref={rootRef}
      className="hmi-explorer"
      data-variant={variant}
    >
      <div className="hmi-explorer__head">
        <span className="hmi-explorer__title">工程目录</span>
        <div className="hmi-explorer__head-ops">
          {workspaceManagerAvailable && (
            <>
              <Tooltip content="新建个人工程">
                <button
                  type="button"
                  className="hmi-icon-btn hmi-explorer__head-btn"
                  aria-label="新建个人工程"
                  data-active={createProjectOpen}
                  disabled={busy}
                  onClick={() => {
                    if (createProjectOpen) closeCreateProjectPanel()
                    else {
                      closeImportPanel()
                      setCreateProjectOpen(true)
                    }
                  }}
                >
                  <IconPlus size={14} />
                </button>
              </Tooltip>
              <Tooltip content="导入 ZIP 工程备份">
                <button
                  type="button"
                  className="hmi-icon-btn hmi-explorer__head-btn"
                  aria-label="导入工程备份"
                  data-active={importOpen}
                  disabled={busy}
                  onClick={() => {
                    if (importOpen) closeImportPanel()
                    else {
                      closeCreateProjectPanel()
                      setImportOpen(true)
                    }
                  }}
                >
                  <IconUpload size={13} />
                </button>
              </Tooltip>
            </>
          )}
          <Tooltip content="刷新工程目录">
            <button
              type="button"
              className="hmi-icon-btn hmi-explorer__head-btn"
              aria-label="刷新工程目录"
              disabled={busy || workspacesLoading}
              onClick={() => {
                void onProjectChanged()
                if (workspaceManagerAvailable) void onRefreshWorkspaces()
              }}
            >
              <IconRefresh size={13} />
            </button>
          </Tooltip>
          {variant === 'docked' && onClose && (
            <Tooltip content="收起工程目录">
              <button
                type="button"
                className="hmi-icon-btn hmi-explorer__head-btn"
                aria-label="收起工程目录"
                onClick={onClose}
              >
                <IconClose size={13} />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="hmi-explorer__body">
        {!sessionChanged && createProjectOpen && workspaceManagerAvailable && (
          <form
            className="hmi-explorer__card"
            onSubmit={(event) => {
              event.preventDefault()
              void handleCreateProject('blank')
            }}
          >
            <div className="hmi-explorer__card-head">
              <strong>新建工程</strong>
              <button
                type="button"
                className="hmi-icon-btn hmi-explorer__tiny-icon"
                aria-label="取消新建工程"
                disabled={busy}
                onClick={() => { if (!busy) closeCreateProjectPanel() }}
              >
                <IconClose size={12} />
              </button>
            </div>
            <label className="hmi-form__row">
              <span className="hmi-form__label">工程名称</span>
              <input
                className="hmi-input"
                aria-label="新工程名称"
                placeholder="输入工程名称"
                autoFocus
                required
                disabled={busy}
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
              />
            </label>
            <label className="hmi-form__row">
              <span className="hmi-form__label">首个画面名称（可选）</span>
              <input
                className="hmi-input"
                aria-label="首个画面名称"
                placeholder="默认「主画面」"
                disabled={busy}
                value={newProjScreen}
                onChange={(e) => setNewProjScreen(e.target.value)}
              />
            </label>
            <div className="hmi-explorer__card-actions">
              <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !newProjName.trim()}>
                {blankStarterRoot ? '创建工程' : '新建空白'}
              </button>
              {!blankStarterRoot && (
                <button
                  type="button"
                  className="hmi-btn hmi-btn--outline hmi-btn--tiny"
                  disabled={busy || !newProjName.trim()}
                  onClick={() => { void handleCreateProject('copyCurrent') }}
                >
                  {currentWorkspaceId ? '复制当前工程' : '复制默认工程'}
                </button>
              )}
            </div>
          </form>
        )}

        {!sessionChanged && importOpen && workspaceManagerAvailable && (
          <div className="hmi-explorer__card">
            <div className="hmi-explorer__card-head">
              <strong>导入 ZIP 备份</strong>
              <button
                type="button"
                className="hmi-icon-btn hmi-explorer__tiny-icon"
                aria-label="取消导入"
                disabled={busy}
                onClick={() => { if (!busy) closeImportPanel() }}
              >
                <IconClose size={12} />
              </button>
            </div>
            <div className="hmi-form__row">
              <span className="hmi-form__label">备份文件（.zip）</span>
              {renderZipFilePicker({
                inputRef: fileInputRef,
                file: importFile,
                ariaLabel: '选择备份 ZIP 文件',
                placeholder: '未选择 .zip',
                compact: true,
                className: 'hmi-explorer__file',
                disabled: busy,
                onChange: setImportFile,
              })}
            </div>
            <label className="hmi-form__row">
              <span className="hmi-form__label">工程名称（可选）</span>
              <input
                className="hmi-input"
                aria-label="导入工程名称（可选）"
                placeholder="留空沿用备份内名称"
                disabled={busy}
                value={importName}
                onChange={(e) => setImportName(e.target.value)}
              />
            </label>
            <div className="hmi-explorer__card-actions">
              <button
                type="button"
                className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                disabled={busy || !importFile}
                onClick={() => { void handleImportWorkspace() }}
              >
                导入为新工程
              </button>
            </div>
          </div>
        )}

        {!sessionChanged && confirmPublishWsId && workspaceManagerAvailable && !isPublishedPage && (
          <div className="hmi-explorer__card hmi-explorer__card--warn" role="alert">
            <p className="hmi-explorer__warn-text">
              当前画布有未保存修改，发布只读版本仅打包已保存文件。是否继续？
            </p>
            <div className="hmi-explorer__card-actions">
              <button type="button" className="hmi-btn hmi-btn--tiny" disabled={busy} onClick={() => setConfirmPublishWsId(null)}>
                取消
              </button>
              <button
                type="button"
                className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                disabled={busy}
                onClick={() => {
                  const target = projectNodes.find((n) => n.workspaceId === confirmPublishWsId)
                  if (target?.workspaceId) void executePublish(target.workspaceId, target.name)
                }}
              >
                发布已保存版本
              </button>
            </div>
          </div>
        )}

        {!sessionChanged && copyWs && workspaceManagerAvailable && (
          <form
            className="hmi-explorer__card"
            onSubmit={(e) => {
              e.preventDefault()
              void handleConfirmCopyWorkspace()
            }}
          >
            <div className="hmi-explorer__card-head">
              <strong>{copyWs.versionId ? '从只读版恢复草稿' : '另存为新草稿'}</strong>
              <button
                type="button"
                className="hmi-icon-btn hmi-explorer__tiny-icon"
                aria-label="取消另存"
                disabled={busy}
                onClick={() => { if (!busy) { setCopyWs(null); setCopyWsName('') } }}
              >
                <IconClose size={12} />
              </button>
            </div>
            <label className="hmi-form__row">
              <span className="hmi-form__label">新工程名称</span>
              <input
                className="hmi-input"
                aria-label="新草稿工程名称"
                autoFocus
                disabled={busy}
                value={copyWsName}
                onChange={(e) => setCopyWsName(e.target.value)}
              />
            </label>
            <div className="hmi-explorer__card-actions">
              <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !copyWsName.trim()}>
                确认生成
              </button>
              <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" disabled={busy} onClick={() => setCopyWs(null)}>
                取消
              </button>
            </div>
          </form>
        )}

        {!sessionChanged && pendingDelete && canEdit && (
          <div className="hmi-explorer__card hmi-explorer__card--warn" role="alert">
            <p className="hmi-explorer__warn-text">
              <strong>{pendingDelete.message ? `「${pendingDelete.entry.title}」仍被引用` : `确认删除「${pendingDelete.entry.title}」？`}</strong>
              {pendingDelete.message && <span>{pendingDelete.message}</span>}
              {pendingDeleteDiscardsDraft && (
                <span>当前画面存在未保存修改，删除后将放弃这些修改并切换到默认画面。</span>
              )}
            </p>
            <div className="hmi-explorer__card-actions">
              <button type="button" className="hmi-btn hmi-btn--tiny" disabled={busy} onClick={() => setPendingDelete(null)}>
                取消
              </button>
              <button
                type="button"
                className="hmi-btn hmi-btn--danger hmi-btn--tiny"
                disabled={busy}
                onClick={() => { void handleDeleteScreen(pendingDelete, Boolean(pendingDelete.message)) }}
              >
                {pendingDelete.message
                  ? '强制删除'
                  : pendingDeleteDiscardsDraft ? '放弃修改并删除' : '确认删除'}
              </button>
            </div>
          </div>
        )}

        {!sessionChanged && dupSource && canEdit && (
          <div className="hmi-explorer__card">
            <div className="hmi-explorer__card-head">
              <strong>复制 · {dupSource.entry.title}</strong>
              <button
                type="button"
                className="hmi-icon-btn hmi-explorer__tiny-icon"
                aria-label="取消复制画面"
                disabled={busy}
                onClick={() => { if (!busy) { setDupSource(null); setDupPreview(null) } }}
              >
                <IconClose size={12} />
              </button>
            </div>
            <label className="hmi-form__row">
              <span className="hmi-form__label">副本名称</span>
              <input
                className="hmi-input"
                autoFocus
                disabled={busy}
                value={dupNewTitle}
                onChange={(e) => { setDupNewTitle(e.target.value); setDupPreview(null) }}
              />
            </label>
            <div className="hmi-grid2">
              <label className="hmi-form__row">
                <span className="hmi-form__label">原前缀</span>
                <input
                  className="hmi-input"
                  placeholder="如 VFD1."
                  disabled={busy}
                  value={dupFrom}
                  onChange={(e) => { setDupFrom(e.target.value); setDupPreview(null) }}
                />
              </label>
              <label className="hmi-form__row">
                <span className="hmi-form__label">新前缀</span>
                <input
                  className="hmi-input"
                  placeholder="如 VFD2."
                  disabled={busy}
                  value={dupTo}
                  onChange={(e) => { setDupTo(e.target.value); setDupPreview(null) }}
                />
              </label>
            </div>
            {dupPreview && (
              <p className="hmi-form__hint">
                预计替换 <strong className="tabular-nums">{dupPreview.remappedCount}</strong> 处绑定（匹配 {dupPreview.matchedTagCount} 处
                {dupPreview.missingTagIds.length > 0 ? `，缺 ${dupPreview.missingTagIds.length} 项` : ''}）。
              </p>
            )}
            <div className="hmi-explorer__card-actions">
              <button type="button" className="hmi-btn hmi-btn--tiny" disabled={busy || !dupNewTitle.trim()} onClick={() => { void handlePreviewDuplicate() }}>
                预览
              </button>
              <button type="button" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !dupNewTitle.trim()} onClick={() => { void handleConfirmDuplicate() }}>
                确认复制
              </button>
            </div>
          </div>
        )}

        {workspaceEnabled && workspaceManagerAvailable && !currentWorkspaceId && workspaces.length === 0 && !workspacesLoading && onOpenOnboarding && (
          <div className="hmi-explorer__empty-cta">
            <span>尚无个人工程，立即创建专属工程与画面。</span>
            <button type="button" className="hmi-btn hmi-btn--primary hmi-btn--tiny" onClick={onOpenOnboarding}>
              <IconPlus size={12} />
              <span>创建我的工程</span>
            </button>
          </div>
        )}

        <div className="hmi-tree" role="tree" aria-label="工程与画面目录树">
          {projectNodes.map((node) => {
            const expanded = isProjectExpanded(node)
            const mainScreens = node.screens.filter((s) => (s.kind ?? 'screen') !== 'popup')
            const popupScreens = node.screens.filter((s) => s.kind === 'popup')
            const canMutateThisProject = node.isActiveProject && canEdit
            const canManageWorkspace = node.workspaceId && workspaceManagerAvailable
            const rename = canMutateThisProject && !sessionChanged ? renamingProject : null
            const mainFolderKey = `${node.key}:main`
            const popupFolderKey = `${node.key}:popup`
            const resFolderKey = `${node.key}:resources`
            const verFolderKey = `${node.key}:versions`
            const mainOpen = isFolderOpen(mainFolderKey, true)
            const popupOpen = isFolderOpen(popupFolderKey, popupScreens.length > 0 || creatingScreenKind === 'popup')
            const resOpen = isFolderOpen(resFolderKey, true)
            const verOpen = isFolderOpen(verFolderKey, node.isCurrentPublished)
            const projectMenuKey = `proj:${node.key}`

            return (
              <section
                key={node.key}
                className="hmi-tree__project"
                data-active={node.isActiveProject || undefined}
                role="treeitem"
                aria-expanded={expanded}
              >
                <div className="hmi-tree__row hmi-tree__row--project" data-active={node.isActiveProject || undefined}>
                  {rename ? (
                    <form
                      className="hmi-tree__rename"
                      onSubmit={(e) => { e.preventDefault(); void handleRenameProject() }}
                    >
                      <input
                        className="hmi-input"
                        autoFocus
                        aria-label="工程名称"
                        value={rename.name}
                        disabled={busy}
                        onChange={(e) => setRenamingProject({ ...rename, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
                          e.preventDefault()
                          e.stopPropagation()
                          setRenamingProject(null)
                        }}
                      />
                      <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy}>存</button>
                      <button
                        type="button"
                        className="hmi-icon-btn hmi-explorer__tiny-icon"
                        aria-label="取消重命名工程"
                        disabled={busy}
                        onClick={() => setRenamingProject(null)}
                      >
                        <IconClose size={12} />
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="hmi-tree__toggle"
                      aria-label={expanded ? `收起 ${node.name}` : `展开 ${node.name}`}
                      onClick={() => toggleProject(node.key, expanded)}
                    >
                      <span className="hmi-tree__caret" data-open={expanded} aria-hidden="true">▸</span>
                      <IconFolder size={14} className="hmi-tree__icon" />
                      <Tooltip content={node.name}>
                        <span className="hmi-tree__label">{node.name}</span>
                      </Tooltip>
                    </button>
                  )}
                  {node.isCurrentPublished && (
                    <span className="hmi-badge hmi-badge--micro hmi-badge--dir" data-dir="write">只读</span>
                  )}
                  {!rename && (canMutateThisProject || canManageWorkspace) && (
                    <div className="hmi-tree__menu-wrap">
                      <button
                        type="button"
                        className="hmi-icon-btn hmi-tree__more"
                        aria-label={`${node.name} 更多操作`}
                        aria-haspopup="menu"
                        aria-expanded={openMenuKey === projectMenuKey}
                        disabled={busy}
                        onClick={() => setOpenMenuKey((k) => (k === projectMenuKey ? null : projectMenuKey))}
                      >
                        <IconMore size={13} />
                      </button>
                      {openMenuKey === projectMenuKey && (
                        <div className="hmi-tree__menu" role="menu">
                          {canMutateThisProject && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                className="hmi-tree__menu-item"
                                onClick={() => {
                                  setOpenMenuKey(null)
                                  setRenamingProject({ name: node.name, originalName: node.name, baseEtag: projectEtag })
                                }}
                              >
                                <IconEdit size={12} />
                                <span>重命名工程</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="hmi-tree__menu-item"
                                onClick={() => { void handleToggleProjectTheme() }}
                              >
                                {isDark ? <IconSun size={12} /> : <IconMoon size={12} />}
                                <span>默认主题：切换为{nextThemeLabel}</span>
                              </button>
                            </>
                          )}
                          {canManageWorkspace && (
                            <>
                              {!node.isCurrentDraft && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="hmi-tree__menu-item"
                                  onClick={() => {
                                    setOpenMenuKey(null)
                                    onNavigateWorkspace({ kind: 'workspace', workspaceId: node.workspaceId!, edit: editing })
                                  }}
                                >
                                  <IconFolder size={12} />
                                  <span>打开草稿</span>
                                </button>
                              )}
                              {!isPublishedPage && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="hmi-tree__menu-item"
                                  onClick={() => requestPublish(node)}
                                >
                                  <IconPublish size={12} />
                                  <span>发布只读版本</span>
                                </button>
                              )}
                              <button
                                type="button"
                                role="menuitem"
                                className="hmi-tree__menu-item"
                                onClick={() => {
                                  setOpenMenuKey(null)
                                  setCopyWs({ workspaceId: node.workspaceId!, sourceName: node.name })
                                  setCopyWsName(`${node.name} 副本`)
                                }}
                              >
                                <IconCopy size={12} />
                                <span>另存为新草稿</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                className="hmi-tree__menu-item"
                                onClick={() => { void handleExport(node.workspaceId!) }}
                              >
                                <IconDownload size={12} />
                                <span>导出备份 (.zip)</span>
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {expanded && (
                  <div className="hmi-tree__children" role="group">
                    {/* 主画面文件夹 */}
                    <div className="hmi-tree__folder">
                      <div className="hmi-tree__row hmi-tree__row--folder">
                        <button
                          type="button"
                          className="hmi-tree__toggle"
                          aria-expanded={mainOpen}
                          onClick={() => toggleFolder(mainFolderKey, mainOpen)}
                        >
                          <span className="hmi-tree__caret" data-open={mainOpen} aria-hidden="true">▸</span>
                          <span className="hmi-tree__folder-name">主画面</span>
                          <span className="hmi-tree__count tabular-nums">{mainScreens.length}</span>
                        </button>
                        {canMutateThisProject && (
                          <Tooltip content="新建主画面">
                            <button
                              type="button"
                              className="hmi-icon-btn hmi-tree__folder-add"
                              aria-label="新建主画面"
                              disabled={busy}
                              onClick={() => openCreateScreen('screen')}
                            >
                              <IconPlus size={12} />
                            </button>
                          </Tooltip>
                        )}
                      </div>

                      {canMutateThisProject && creatingScreenKind === 'screen' && (
                        <form
                          className="hmi-explorer__inline-create"
                          onSubmit={(e) => { e.preventDefault(); void handleCreateScreen() }}
                        >
                          <input
                            className="hmi-input"
                            aria-label="主画面名称"
                            placeholder="主画面名称"
                            autoFocus
                            required
                            disabled={busy}
                            value={newScreenTitle}
                            onChange={(e) => setNewScreenTitle(e.target.value)}
                          />
                          <div className="hmi-grid2">
                            <input
                              className="hmi-input hmi-input--num tabular-nums"
                              type="number"
                              min={320}
                              aria-label="宽度"
                              disabled={busy}
                              value={newScreenW || ''}
                              onChange={(e) => setNewScreenW(Number(e.target.value))}
                            />
                            <input
                              className="hmi-input hmi-input--num tabular-nums"
                              type="number"
                              min={240}
                              aria-label="高度"
                              disabled={busy}
                              value={newScreenH || ''}
                              onChange={(e) => setNewScreenH(Number(e.target.value))}
                            />
                          </div>
                          {createScreenDuplicate && <small className="hmi-form__error">此名称已使用</small>}
                          <div className="hmi-explorer__card-actions">
                            <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !newScreenTitle.trim() || createScreenDuplicate}>
                              创建
                            </button>
                            <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" onClick={() => setCreatingScreenKind(null)}>
                              取消
                            </button>
                          </div>
                        </form>
                      )}

                      {mainOpen && (
                        <div className="hmi-tree__leaves">
                          {mainScreens.length === 0 ? (
                            node.workspaceId && !node.isActiveProject ? (
                              <button
                                type="button"
                                className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-tree__open-fallback"
                                onClick={() => onNavigateWorkspace({ kind: 'workspace', workspaceId: node.workspaceId!, edit: editing })}
                              >
                                打开此工程
                              </button>
                            ) : <span className="hmi-tree__empty">暂无主画面</span>
                          ) : mainScreens.map((scr, idx) => {
                            const isActive = node.isActiveProject && scr.id === activeScreenId
                            const isDefault = scr.id === node.defaultScreen
                            const fullEntry = canMutateThisProject
                              ? activeScreenEntries.find((e) => e.id === scr.id) ?? null
                              : null
                            const isRenaming = canMutateThisProject && renamingScreen?.entry.id === scr.id
                            const menuKey = `scr:${node.key}:${scr.id}`

                            return (
                              <div key={scr.id} className="hmi-tree__row hmi-tree__row--leaf" data-active={isActive || undefined}>
                                {isRenaming && fullEntry ? (
                                  <form
                                    className="hmi-tree__rename"
                                    onSubmit={(e) => { e.preventDefault(); void handleCommitRename() }}
                                  >
                                    <input
                                      className="hmi-input"
                                      autoFocus
                                      aria-label="新名称"
                                      value={renameText}
                                      onChange={(e) => setRenameText(e.target.value)}
                                      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenamingScreen(null) } }}
                                    />
                                    <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !renameText.trim()}>存</button>
                                  </form>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="hmi-tree__leaf-btn"
                                      aria-current={isActive ? 'page' : undefined}
                                      onClick={() => handleClickScreen(node, scr)}
                                    >
                                      <IconScreens size={13} className="hmi-tree__icon" />
                                      <Tooltip content={scr.title}>
                                        <span className="hmi-tree__label">{scr.title}</span>
                                      </Tooltip>
                                      {isDefault && <span className="hmi-tree__tag">默认</span>}
                                    </button>
                                    {fullEntry && (
                                      <div className="hmi-tree__menu-wrap">
                                        <button
                                          type="button"
                                          className="hmi-icon-btn hmi-tree__more"
                                          aria-label={`${scr.title} 操作`}
                                          aria-haspopup="menu"
                                          aria-expanded={openMenuKey === menuKey}
                                          disabled={busy}
                                          onClick={() => setOpenMenuKey((k) => (k === menuKey ? null : menuKey))}
                                        >
                                          <IconMore size={12} />
                                        </button>
                                        {openMenuKey === menuKey && (
                                          <div className="hmi-tree__menu" role="menu">
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item"
                                              onClick={() => {
                                                setOpenMenuKey(null)
                                                onEditScreen(fullEntry.id)
                                              }}
                                            >
                                              <IconEdit size={12} />
                                              <span>编辑画面</span>
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item"
                                              onClick={() => {
                                                setOpenMenuKey(null)
                                                setRenamingScreen({ entry: fullEntry, baseEtag: projectEtag })
                                                setRenameText(fullEntry.title)
                                              }}
                                            >
                                              <IconEdit size={12} />
                                              <span>重命名</span>
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item"
                                              onClick={() => {
                                                setOpenMenuKey(null)
                                                setDupSource({ entry: fullEntry, baseEtag: projectEtag })
                                                setDupNewId(allocateScreenId('screen'))
                                                setDupNewTitle(`${fullEntry.title} 副本`)
                                                setDupFrom('')
                                                setDupTo('')
                                                setDupPreview(null)
                                              }}
                                            >
                                              <IconCopy size={12} />
                                              <span>复制画面…</span>
                                            </button>
                                            {!isDefault && (
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                onClick={() => { void handleSetDefault(fullEntry) }}
                                              >
                                                <IconStar size={12} />
                                                <span>设为默认</span>
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item"
                                              disabled={idx === 0}
                                              onClick={() => { void handleMoveScreen(fullEntry, -1) }}
                                            >
                                              <IconChevronUp size={12} />
                                              <span>上移</span>
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item"
                                              disabled={idx === mainScreens.length - 1}
                                              onClick={() => { void handleMoveScreen(fullEntry, 1) }}
                                            >
                                              <IconChevronDown size={12} />
                                              <span>下移</span>
                                            </button>
                                            <button
                                              type="button"
                                              role="menuitem"
                                              className="hmi-tree__menu-item hmi-tree__menu-item--danger"
                                              disabled={isDefault}
                                              onClick={() => {
                                                setOpenMenuKey(null)
                                                setPendingDelete({ entry: fullEntry, baseEtag: projectEtag })
                                              }}
                                            >
                                              <IconTrash size={12} />
                                              <span>删除</span>
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>

                    {/* 业务弹窗文件夹 */}
                    {(popupScreens.length > 0 || canMutateThisProject) && (
                      <div className="hmi-tree__folder">
                        <div className="hmi-tree__row hmi-tree__row--folder">
                          <button
                            type="button"
                            className="hmi-tree__toggle"
                            aria-expanded={popupOpen}
                            onClick={() => toggleFolder(popupFolderKey, popupOpen)}
                          >
                            <span className="hmi-tree__caret" data-open={popupOpen} aria-hidden="true">▸</span>
                            <span className="hmi-tree__folder-name">业务弹窗</span>
                            <span className="hmi-tree__count tabular-nums">{popupScreens.length}</span>
                          </button>
                          {canMutateThisProject && (
                            <Tooltip content="新建业务弹窗">
                              <button
                                type="button"
                                className="hmi-icon-btn hmi-tree__folder-add"
                                aria-label="新建业务弹窗"
                                disabled={busy}
                                onClick={() => openCreateScreen('popup')}
                              >
                                <IconPlus size={12} />
                              </button>
                            </Tooltip>
                          )}
                        </div>

                        {canMutateThisProject && creatingScreenKind === 'popup' && (
                          <form
                            className="hmi-explorer__inline-create"
                            onSubmit={(e) => { e.preventDefault(); void handleCreateScreen() }}
                          >
                            <input
                              className="hmi-input"
                              aria-label="业务弹窗名称"
                              placeholder="业务弹窗名称"
                              autoFocus
                              required
                              disabled={busy}
                              value={newScreenTitle}
                              onChange={(e) => setNewScreenTitle(e.target.value)}
                            />
                            <div className="hmi-grid2">
                              <input
                                className="hmi-input hmi-input--num tabular-nums"
                                type="number"
                                min={320}
                                aria-label="弹窗宽度"
                                disabled={busy}
                                value={newScreenW || ''}
                                onChange={(e) => setNewScreenW(Number(e.target.value))}
                              />
                              <input
                                className="hmi-input hmi-input--num tabular-nums"
                                type="number"
                                min={240}
                                aria-label="弹窗高度"
                                disabled={busy}
                                value={newScreenH || ''}
                                onChange={(e) => setNewScreenH(Number(e.target.value))}
                              />
                            </div>
                            {createScreenDuplicate && <small className="hmi-form__error">此名称已使用</small>}
                            <div className="hmi-explorer__card-actions">
                              <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !newScreenTitle.trim() || createScreenDuplicate}>
                                创建
                              </button>
                              <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" onClick={() => setCreatingScreenKind(null)}>
                                取消
                              </button>
                            </div>
                          </form>
                        )}

                        {popupOpen && (
                          <div className="hmi-tree__leaves">
                            {popupScreens.length === 0 ? (
                              <span className="hmi-tree__empty">暂无业务弹窗</span>
                            ) : popupScreens.map((scr, idx) => {
                              const isActive = node.isActiveProject && scr.id === activeScreenId
                              const fullEntry = canMutateThisProject
                                ? activeScreenEntries.find((e) => e.id === scr.id) ?? null
                                : null
                              const isRenaming = canMutateThisProject && renamingScreen?.entry.id === scr.id
                              const menuKey = `pop:${node.key}:${scr.id}`

                              return (
                                <div key={scr.id} className="hmi-tree__row hmi-tree__row--leaf" data-active={isActive || undefined}>
                                  {isRenaming && fullEntry ? (
                                    <form
                                      className="hmi-tree__rename"
                                      onSubmit={(e) => { e.preventDefault(); void handleCommitRename() }}
                                    >
                                      <input
                                        className="hmi-input"
                                        autoFocus
                                        aria-label="新名称"
                                        value={renameText}
                                        onChange={(e) => setRenameText(e.target.value)}
                                        onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenamingScreen(null) } }}
                                      />
                                      <button type="submit" className="hmi-btn hmi-btn--primary hmi-btn--tiny" disabled={busy || !renameText.trim()}>存</button>
                                    </form>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="hmi-tree__leaf-btn"
                                        aria-current={isActive ? 'page' : undefined}
                                        onClick={() => handleClickScreen(node, scr)}
                                      >
                                        <IconPopup size={13} className="hmi-tree__icon" />
                                        <Tooltip content={scr.title}>
                                          <span className="hmi-tree__label">{scr.title}</span>
                                        </Tooltip>
                                      </button>
                                      {fullEntry && (
                                        <div className="hmi-tree__menu-wrap">
                                          <button
                                            type="button"
                                            className="hmi-icon-btn hmi-tree__more"
                                            aria-label={`${scr.title} 操作`}
                                            aria-haspopup="menu"
                                            aria-expanded={openMenuKey === menuKey}
                                            disabled={busy}
                                            onClick={() => setOpenMenuKey((k) => (k === menuKey ? null : menuKey))}
                                          >
                                            <IconMore size={12} />
                                          </button>
                                          {openMenuKey === menuKey && (
                                            <div className="hmi-tree__menu" role="menu">
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                onClick={() => {
                                                  setOpenMenuKey(null)
                                                  onEditScreen(fullEntry.id)
                                                }}
                                              >
                                                <IconEdit size={12} />
                                                <span>编辑弹窗</span>
                                              </button>
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                onClick={() => {
                                                  setOpenMenuKey(null)
                                                  setRenamingScreen({ entry: fullEntry, baseEtag: projectEtag })
                                                  setRenameText(fullEntry.title)
                                                }}
                                              >
                                                <IconEdit size={12} />
                                                <span>重命名</span>
                                              </button>
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                onClick={() => {
                                                  setOpenMenuKey(null)
                                                  setDupSource({ entry: fullEntry, baseEtag: projectEtag })
                                                  setDupNewId(allocateScreenId('popup'))
                                                  setDupNewTitle(`${fullEntry.title} 副本`)
                                                  setDupFrom('')
                                                  setDupTo('')
                                                  setDupPreview(null)
                                                }}
                                              >
                                                <IconCopy size={12} />
                                                <span>复制弹窗…</span>
                                              </button>
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                disabled={idx === 0}
                                                onClick={() => { void handleMoveScreen(fullEntry, -1) }}
                                              >
                                                <IconChevronUp size={12} />
                                                <span>上移</span>
                                              </button>
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item"
                                                disabled={idx === popupScreens.length - 1}
                                                onClick={() => { void handleMoveScreen(fullEntry, 1) }}
                                              >
                                                <IconChevronDown size={12} />
                                                <span>下移</span>
                                              </button>
                                              <button
                                                type="button"
                                                role="menuitem"
                                                className="hmi-tree__menu-item hmi-tree__menu-item--danger"
                                                onClick={() => {
                                                  setOpenMenuKey(null)
                                                  setPendingDelete({ entry: fullEntry, baseEtag: projectEtag })
                                                }}
                                              >
                                                <IconTrash size={12} />
                                                <span>删除</span>
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 工程资源文件夹（当前可编辑工程） */}
                    {canMutateThisProject && (
                      <div className="hmi-tree__folder">
                        <div className="hmi-tree__row hmi-tree__row--folder">
                          <button
                            type="button"
                            className="hmi-tree__toggle"
                            aria-expanded={resOpen}
                            onClick={() => toggleFolder(resFolderKey, resOpen)}
                          >
                            <span className="hmi-tree__caret" data-open={resOpen} aria-hidden="true">▸</span>
                            <span className="hmi-tree__folder-name">工程资源</span>
                          </button>
                        </div>
                        {resOpen && (
                          <div className="hmi-tree__leaves">
                            {onOpenTagManager && (
                              <div className="hmi-tree__row hmi-tree__row--leaf">
                                <button type="button" className="hmi-tree__leaf-btn" onClick={onOpenTagManager}>
                                  <IconGrid size={13} className="hmi-tree__icon" />
                                  <span className="hmi-tree__label">点表管理</span>
                                  <span className="hmi-tree__count tabular-nums">{tagCount}</span>
                                </button>
                              </div>
                            )}
                            {onOpenEquipment && (
                              <div className="hmi-tree__row hmi-tree__row--leaf">
                                <button type="button" className="hmi-tree__leaf-btn" onClick={onOpenEquipment}>
                                  <IconEquipment size={13} className="hmi-tree__icon" />
                                  <span className="hmi-tree__label">设备管理</span>
                                  <span className="hmi-tree__count tabular-nums">{equipmentCount}</span>
                                </button>
                              </div>
                            )}
                            {onOpenAssetManager && (
                              <div className="hmi-tree__row hmi-tree__row--leaf">
                                <button type="button" className="hmi-tree__leaf-btn" onClick={onOpenAssetManager}>
                                  <IconImage size={13} className="hmi-tree__icon" />
                                  <span className="hmi-tree__label">素材库</span>
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 已发布版本文件夹（个人工程） */}
                    {node.workspaceId && node.versions.length > 0 && (
                      <div className="hmi-tree__folder">
                        <div className="hmi-tree__row hmi-tree__row--folder">
                          <button
                            type="button"
                            className="hmi-tree__toggle"
                            aria-expanded={verOpen}
                            onClick={() => toggleFolder(verFolderKey, verOpen)}
                          >
                            <span className="hmi-tree__caret" data-open={verOpen} aria-hidden="true">▸</span>
                            <span className="hmi-tree__folder-name">已发布版本</span>
                            <span className="hmi-tree__count tabular-nums">{node.versions.length}</span>
                          </button>
                        </div>
                        {verOpen && (
                          <div className="hmi-tree__leaves">
                            {node.versions.map((ver) => {
                              const isActiveVer = node.workspaceId === currentWorkspaceId && currentVersionId === ver.id
                              const menuKey = `ver:${node.key}:${ver.id}`
                              return (
                                <div key={ver.id} className="hmi-tree__row hmi-tree__row--leaf" data-active={isActiveVer || undefined}>
                                  <button
                                    type="button"
                                    className="hmi-tree__leaf-btn"
                                    onClick={() => {
                                      if (!isActiveVer) {
                                        onNavigateWorkspace({
                                          kind: 'workspace',
                                          workspaceId: node.workspaceId!,
                                          versionId: ver.id,
                                        })
                                      }
                                    }}
                                  >
                                    <IconHistory size={12} className="hmi-tree__icon" />
                                    <Tooltip content={`${ver.id} · ${formatShortTime(ver.createdAt)}`}>
                                      <span className="hmi-tree__label tabular-nums">{ver.id.slice(0, 8)}</span>
                                    </Tooltip>
                                    <span className="hmi-tree__time tabular-nums">{formatShortTime(ver.createdAt)}</span>
                                  </button>
                                  <div className="hmi-tree__menu-wrap">
                                    <button
                                      type="button"
                                      className="hmi-icon-btn hmi-tree__more"
                                      aria-label={`版本 ${ver.id.slice(0, 8)} 操作`}
                                      aria-haspopup="menu"
                                      aria-expanded={openMenuKey === menuKey}
                                      disabled={busy}
                                      onClick={() => setOpenMenuKey((k) => (k === menuKey ? null : menuKey))}
                                    >
                                      <IconMore size={12} />
                                    </button>
                                    {openMenuKey === menuKey && (
                                      <div className="hmi-tree__menu" role="menu">
                                        {!isActiveVer && (
                                          <button
                                            type="button"
                                            role="menuitem"
                                            className="hmi-tree__menu-item"
                                            onClick={() => {
                                              setOpenMenuKey(null)
                                              onNavigateWorkspace({
                                                kind: 'workspace',
                                                workspaceId: node.workspaceId!,
                                                versionId: ver.id,
                                              })
                                            }}
                                          >
                                            <IconHistory size={12} />
                                            <span>打开只读版</span>
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          role="menuitem"
                                          className="hmi-tree__menu-item"
                                          onClick={() => {
                                            setOpenMenuKey(null)
                                            setCopyWs({
                                              workspaceId: node.workspaceId!,
                                              sourceName: node.name,
                                              versionId: ver.id,
                                              versionLabel: ver.id.slice(0, 8),
                                            })
                                            setCopyWsName(`${node.name} 恢复草稿`)
                                          }}
                                        >
                                          <IconCopy size={12} />
                                          <span>恢复为新草稿</span>
                                        </button>
                                        <button
                                          type="button"
                                          role="menuitem"
                                          className="hmi-tree__menu-item"
                                          onClick={() => { void handleExport(node.workspaceId!, ver.id) }}
                                        >
                                          <IconDownload size={12} />
                                          <span>导出备份</span>
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
