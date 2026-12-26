import { EquipmentManagerModal } from './EquipmentManagerModal'
import type { EquipmentDefinition, ProjectJson, ProjectResponse, ScreenNode } from '../contracts'
import { equipmentPatch, equipmentSlots, screenUses } from '../core/equipment'
import { resolveDestination } from '../core/screenTarget'
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { HmiCanvas } from '../canvas/HmiCanvas'
import { CanvasContextMenu } from '../canvas/CanvasContextMenu'
import { editorShortcut } from '../canvas/editorShortcuts'
import type { CanvasBatchPatch, CanvasCommand } from '../canvas/selectionEditing'
import { staleDrop } from '../canvas/variableDrop'
import type { VariableDropPlan } from '../canvas/variableDrop'
import { ButtonTitleTooltips } from '../components/Tooltip'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type { CanvasContextMenuTarget, CanvasEditorState, HmiCanvasHandle, RunWidgetContextMenuRequest } from '../canvas/HmiCanvas'
import { ScreenConflictError } from '../contracts'
import type {
  AiConfigView, AlarmEvent, AlarmPriority, BuiltInThemeId, DeviceHealthSnapshot, Point, ProjectBranding, ScreenConflict, ScreenIndexEntry, ScreenJson, ScreenProposal,
  ScreenVersion, TagsProposal, WorkspaceProjectSummary,
} from '../contracts'
import type { ChannelGateSpec } from '../core/channelGate'
import type { TrendTarget } from '../panels/TrendDialog'
import { canApplyScreenProposal, canApplyTagsProposal, isAlarmHighPriority, isAlarmUnacknowledged, roleAllows } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { applyTheme } from '../core/themes'
import { apiClient, HmiApiError } from '../services/apiClient'
import { alarmAudio } from '../services/alarmAudio'
import { invalidateAlarmHistory } from '../services/alarmHistoryRevision'
import { authStore, useAuth } from '../services/authStore'
import type { AuthState } from '../services/authStore'
import { realtimeStore, useActiveAlarms, useConnectionStatus } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { isBlankStarterRoot, navigateToWorkspacePage, readCurrentWorkspaceLocation } from '../services/workspaceScope'
import type { WorkspaceNavigationTarget } from '../services/workspaceScope'
import { IconFolder, IconPlus, IconUpload, IconUser } from './icons'
import { DiagnosticsDialog, useDiagnostics } from './DiagnosticsDialog'
import { EditorShell } from '../editor/EditorShell'
import type { EditorRightPanel } from '../editor/EditorShell'
import type { LibraryTab } from '../editor/WidgetLibrary'
import { BatchCloneModal } from '../editor/BatchCloneModal'
import { ShortcutHelpModal } from '../editor/ShortcutHelpModal'
import { planBatchClone } from '../editor/batchClone'
import type { BatchCloneOptions } from '../editor/batchClone'
import type { VariableDrag } from '../editor/useVariableDrop'
import { normalizeEtag, sameEtag } from './screenSync'
import { EmbedStatusDot } from './EmbedStatusDot'
import { AssetManagerModal } from './AssetManagerModal'
import { FaceplateHost } from './FaceplateHost'
import { controlCatalog } from '../faceplates/ControlConditions'
import type { OpenFaceplate } from './FaceplateHost'
import { PopupScreenHost } from './PopupScreenHost'
import { ProjectExplorerSidebar } from './ProjectExplorerSidebar'
import { ProjectOnboardingModal } from './ProjectOnboardingModal'
import { RunQuickActionBar } from './RunQuickActionBar'
import { SimulatorDrawer } from './SimulatorDrawer'
import { TagManagementDialog } from './TagManagementDialog'
import { TopBar } from './TopBar'
import { ZoomBar } from './ZoomBar'
import { ScreenOverlays } from './banners'
import type { ConflictSummary } from './banners'
import { ConfirmDialog } from './confirm'
import type { ConfirmRequest } from './confirm'
import { postToHost } from './embedBridge'
import { ToastProvider, useToast } from './toast'
import { applyScreenMeta, diffScreenMeta, isScreenMetaDirty } from './screenMeta'
import type { ScreenMetaDraft } from './screenMeta'
import { useProjectSession } from './useProjectSession'
import { useTagSnapshot } from './useTagSnapshot'
import { useCanvasZoomLabel } from './useCanvasZoom'
import { parseAppUrlParams } from './urlParams'
import type { AppUrlParams } from './urlParams'
import { AlarmBanner, latestUrgentAlarm } from '../panels/AlarmBanner'
import { AlarmDrawer } from '../panels/AlarmDrawer'
import type { AlarmLocation } from '../panels/alarmTraceModel'
import { AuditDrawer } from '../panels/AuditDrawer'
import { LoginModal } from '../panels/LoginModal'
import { UserManagementModal } from '../panels/UserManagementModal'
import { AiSettingsModal } from '../ai/AiSettingsModal'
import { AiSidebar } from '../ai/AiSidebar'
import type { AiApplyState, AiChatTurn, AiSelectedNode, AiSelectedSlot } from '../ai/AiSidebar'
import type { AiPendingAttachment } from '../ai/attachments'
import {
  isScreenProposalStale, screenBaselineSignature, STALE_SCREEN_PROPOSAL, STALE_TAGS_PROPOSAL, tagsProposalIfMatch,
} from '../ai/proposalBaseline'
import type { ScreenProposalBaseline } from '../ai/proposalBaseline'
import '../panels/panels.css'
import './app.css'

const TrendDialog = lazy(() => import('../panels/TrendDialog').then((module) => ({
  default: module.TrendDialog,
})))
const AlarmTrace = lazy(() => import('../panels/AlarmTrace').then(module => ({ default: module.AlarmTrace })))
const TrendAnalysis = lazy(() => import('../panels/TrendAnalysis'))

const BUILT_IN_THEMES: readonly BuiltInThemeId[] = ['engineering-light', 'control-dark']

function asBuiltInTheme(value: string | null | undefined): BuiltInThemeId | null {
  return value && (BUILT_IN_THEMES as readonly string[]).includes(value) ? (value as BuiltInThemeId) : null
}

/**
 * `hmi:navigate` 只接受项目清单里精确存在的画面 ID。
 *
 * 未知或纯空白的 ID 必须静默忽略：既不触发脏草稿确认，也不弹「切换失败」提示。
 */
export const navScreenId = resolveDestination

function clockLabel(tsMs: number | null): string {
  if (tsMs === null) return '—'
  const date = new Date(tsMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const IDLE_EDITOR_STATE: CanvasEditorState = {
  selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
}

interface BatchCloneAnchor {
  screenId: string
  baseline: ScreenJson
  snapshot: ScreenJson
  canvasSize: { width: number; height: number }
  selectedNodeIds: string[]
  editSeq: number
  observedScreenEtag: string | null
  tagsCatalogVersion: string
  sessionVersion: number
}

interface ScreenDeletion {
  screenId: string
  state: 'requested' | 'missing' | 'restored'
}

interface ScreenFallback {
  sessionVersion: number
  sessionGeneration: number
  missingScreenId: string
  fallbackId: string
  screensKey: string
  confirmedEditSeq: number
}

function hasEditRole(auth: AuthState): boolean {
  return auth.authenticated && !auth.sessionExpired && roleAllows(auth.user?.role, 'engineer')
}

export default function App() {
  const params = useMemo(() => parseAppUrlParams(window.location.search), [])
  return (
    <ToastProvider>
      <AppShell params={params} />
    </ToastProvider>
  )
}

function AppShell({ params }: { params: AppUrlParams }) {
  const notify = useToast()
  const canvas = useRef<HmiCanvasHandle>(null)
  const canvasHost = useRef<HTMLDivElement>(null)
  const canvasBaseline = useRef<ScreenJson>()
  const editSeqRef = useRef(0)
  const canvasDirtyRef = useRef(false)
  const metaRef = useRef<ScreenMetaDraft>({})
  const reloadDiscardedDraft = useRef(false)

  const [mode, setMode] = useState<'run' | 'edit'>('run')
  const [themeChoice, setThemeChoice] = useState<BuiltInThemeId | null>(null)
  const [projectConfigSaving, setProjectConfigSaving] = useState(false)
  const projectConfigScope = useRef<{ saving: boolean } | null>(null)
  const [editorState, setEditorState] = useState<CanvasEditorState>(IDLE_EDITOR_STATE)
  const [meta, setMeta] = useState<ScreenMetaDraft>({})
  const [draft, setDraft] = useState<null | ReturnType<HmiCanvasHandle['exportScreen']>>(null)
  /** 最近一次画布实时草稿（含未保存新增/组合/拆组），仅用于编辑器展示与成员查询。 */
  const [draftScreen, setDraftScreen] = useState<ScreenJson | null>(null)
  const [conflict, setConflict] = useState<ConflictSummary | null>(null)
  const [saving, setSavingState] = useState(false)
  const savingRef = useRef(false)
  const setSaving = useCallback((next: boolean) => {
    savingRef.current = next
    setSavingState(next)
  }, [])
  const [faceplate, setFaceplate] = useState<OpenFaceplate | null>(null)
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuTarget | null>(null)
  const [runQuickBar, setRunQuickBar] = useState<RunWidgetContextMenuRequest | null>(null)
  const [focusedRunNodeId, setFocusedRunNodeId] = useState<string | null>(null)
  const [focusedGroupMember, setFocusedGroupMember] = useState<{ nodeId: string; groupId: string } | null>(null)
  const [simulatorOpen, setSimulatorOpen] = useState(false)
  const [drift, setDrift] = useState(false)
  const [driftCount, setDriftCount] = useState<number>()
  const [driftLoaded, setDriftLoaded] = useState(false)
  const [driftPending, setDriftPending] = useState(false)
  const driftSeqRef = useRef(0)
  const driftSyncingSeqRef = useRef<number | null>(null)
  const loggingOutRef = useRef(false)
  const tagManagerLifetime = useRef<AbortController | null>(null)
  const [tagManagerSession, setTagManagerSession] = useState<{
    version: number; signal: AbortSignal; initialTagId?: string; initialDeviceId?: string
  } | null>(null)
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)
  const [gridVisible, setGridVisible] = useState(true)
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [lastSync, setLastSync] = useState<number | null>(null)
  const lastSyncRef = useRef<number | null>(null)
  const [readyPosted, setReadyPosted] = useState(false)
  /* ---- Phase 2A · 认证、报警与审计 UI 状态 ---- */
  const [loginOpen, setLoginOpen] = useState(false)
  const [loginHint, setLoginHint] = useState<string | null>(null)
  const [usersOpen, setUsersOpen] = useState(false)
  const [alarmDrawerOpen, setAlarmDrawerOpen] = useState(false)
  const [trace, setTrace] = useState<AlarmEvent | null>(null)
  const [location, setLocation] = useState<AlarmLocation | null>(null)
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false)
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [muted, setMuted] = useState(() => alarmAudio.isMuted)
  const [ackPending, setAckPending] = useState(false)
  /* ---- Phase 12 · 业务弹窗、画面/素材/个人工程管理、趋势直达与批量复制 ---- */
  const workspaceScope = useMemo(() => readCurrentWorkspaceLocation(), [])
  const isPersonalWorkspace = workspaceScope.kind === 'workspace'
  const isPublishedVersion = workspaceScope.kind === 'workspace' && workspaceScope.versionId !== null
  const currentWorkspaceId = workspaceScope.kind === 'workspace' ? workspaceScope.workspaceId : null
  const currentVersionId = workspaceScope.kind === 'workspace' ? workspaceScope.versionId : null
  const workspaceMode: 'root' | 'draft' | 'published' = !isPersonalWorkspace
    ? 'root'
    : isPublishedVersion ? 'published' : 'draft'
  const [popupScreenId, setPopupScreenId] = useState<string | null>(null)
  const [trendTarget, setTrendTarget] = useState<TrendTarget | null>(null)
  const [retainedBrand, setRetainedBrand] = useState<{ branding?: ProjectBranding; projectName?: string } | null>(null)
  const [personalAuthRetryExhausted, setPersonalAuthRetryExhausted] = useState(false)
  const [analysis, setAnalysis] = useState<{ ids: string[]; minutes: number; range?: { fromMs: number; toMs: number } } | null>(null)
  const [equipmentDialog, setEquipmentDialog] = useState<{
    version: number; project: ProjectResponse; initial?: EquipmentDefinition; source?: ScreenNode; screenId: string
  } | null>(null)
  const [workspacesState, setWorkspacesState] = useState<{
    sessionKey: string
    items: readonly WorkspaceProjectSummary[]
    loaded: boolean
  }>({ sessionKey: '', items: [], loaded: false })
  const [workspacesLoading, setWorkspacesLoading] = useState(false)
  const workspacesRequestRef = useRef<AbortController | null>(null)
  /** 个人工程归属与角色核验状态机：仅当当前身份最新核验通过时放行，避免切号/降权/1008 残留旧工程。 */
  const [personalAccess, setPersonalAccess] = useState<
    | { status: 'initial' }
    | { status: 'verifying'; authKey: string }
    | { status: 'verified'; authKey: string }
    | { status: 'denied'; authKey: string }
  >({ status: 'initial' })
  const personalVerifySeqRef = useRef(0)
  const [embedPersonalVerifying, setEmbedPersonalVerifying] = useState(false)
  const saveOpSeqRef = useRef(0)
  const deletionsRef = useRef(new Set<ScreenDeletion>())
  const projectSessionVersionRef = useRef(0)
  const autoFallbackAttemptRef = useRef<{
    request: ScreenFallback
    cancel: () => void
  } | null>(null)
  const [deletedScreenFallback, setDeletedScreenFallback] = useState<ScreenFallback | null>(null)
  const [pendingDeleteFallback, setPendingDeleteFallback] = useState<ScreenFallback | null>(null)
  const resetAutoFallbackState = useCallback(() => {
    deletionsRef.current.clear()
    autoFallbackAttemptRef.current = null
    setDeletedScreenFallback(null)
    setPendingDeleteFallback(null)
  }, [])
  const onProjectAccepted = useCallback((next: ProjectResponse) => {
    // 根工程重新登录后保留旧目录展示，等新会话确认缺失后才能再次自动切屏。
    projectSessionVersionRef.current = authStore.getState().sessionVersion
    const includes = (id: string) => next.project.screens.some((entry) => entry.id === id)
    // 每个请求只记一次缺失和随后的恢复。更早的工程读取不能被后来的缺失重新解释。
    for (const deletion of deletionsRef.current) {
      if (deletion.state === 'restored') continue
      if (!includes(deletion.screenId)) deletion.state = 'missing'
      else if (deletion.state === 'missing') deletion.state = 'restored'
    }
    // 每次恢复都结束上一轮尝试，即使下一次删除的 ETag 相同且中间没有渲染。
    setPendingDeleteFallback((pending) => pending && includes(pending.missingScreenId) ? null : pending)
    const attempt = autoFallbackAttemptRef.current
    if (attempt && includes(attempt.request.missingScreenId)) {
      autoFallbackAttemptRef.current = null
      setDeletedScreenFallback(null)
      attempt.cancel()
    }
  }, [])
  const [explorerOpen, setExplorerOpen] = useState(true)
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('widgets')
  const [onboardingDismissedFor, setOnboardingDismissedFor] = useState<string | null>(null)
  const [onboardingForcedMode, setOnboardingForcedMode] = useState<'closed' | 'create' | 'import'>('closed')
  const initialEditAppliedRef = useRef(false)
  const [batchCloneAnchor, setBatchCloneAnchor] = useState<BatchCloneAnchor | null>(null)
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false)
  const [assetModal, setAssetModal] = useState<{ mode: 'manage' } | { mode: 'pick'; onPick: (path: string) => void } | null>(null)
  /* ---- Phase 2B · AI 侧栏、模型配置与提案应用 ---- */
  const [aiOpen, setAiOpen] = useState(false)
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false)
  const aiSessionScope = useRef<AbortController>()
  const aiSessionSignal = (aiSessionScope.current ??= new AbortController()).signal
  const aiSettingsScope = useRef<AbortController | null>(null)
  const [aiConfig, setAiConfig] = useState<AiConfigView | null>(null)
  const [aiConfigLoading, setAiConfigLoading] = useState(false)
  const aiConfigRequest = useRef<AbortController | null>(null)
  const [rightPanel, setRightPanel] = useState<EditorRightPanel>('props')
  // 只记录用户明确指定给 AI 的元素。画布编辑选区独立保存在 editorState。
  const [aiPickedNodeIds, setAiPickedNodeIds] = useState<readonly string[]>([])
  const [picking, setPicking] = useState(false)
  const [aiTurns, setAiTurns] = useState<readonly AiChatTurn[]>([])
  /**
   * 编辑态 AI 未发送草稿：连同所属画面记录，只属于「当前编辑会话 + 当前画面」。
   * 关闭助手会卸载 AI 面板，草稿因此留在壳层；退出编辑、切画面或换账号后按作用域失效。
   */
  const [aiDraftState, setAiDraftState] = useState<{ scope: string | null; text: string }>({
    scope: null, text: '',
  })
  /**
   * 未发送的附件与本次对话的临时模型选择：同样只属于「当前编辑会话 + 当前画面」。
   * 编辑面板与运行抽屉使用不同作用域前缀，互不携带；切属性页不卸载壳层状态。
   */
  const [aiComposerState, setAiComposerState] = useState<{
    scope: string | null
    attachments: readonly AiPendingAttachment[]
    model: string | null
  }>({ scope: null, attachments: [], model: null })
  const [aiApplyStates, setAiApplyStates] = useState<Readonly<Record<string, AiApplyState>>>({})
  /**
   * 待应用画面提案：运行态点击「应用到画布」时先切编辑态，等画布进入编辑态
   * 并完成首次快照后再执行单事务写入（运行态画布没有撤销栈）。
   */
  const pendingScreenApply = useRef<{
    proposal: ScreenProposal; baseline: ScreenProposalBaseline; key: string
  } | null>(null)

  const resetEditor = useCallback((nextScreen: ScreenJson | null = null) => {
    canvasDirtyRef.current = false
    metaRef.current = {}
    setEditorState(IDLE_EDITOR_STATE)
    setMeta(metaRef.current)
    setDraft(nextScreen)
    setDraftScreen(nextScreen)
    setConflict(null)
    setGridVisible(true)
    setSnapEnabled(true)
    setContextMenu(null)
    setRunQuickBar(null)
    setFocusedRunNodeId(null)
    setFocusedGroupMember(null)
  }, [])

  const onAdoptScreen = useCallback((next: ScreenJson) => {
    if (canvasBaseline.current?.id !== next.id) {
      setFaceplate(null)
      setPopupScreenId(null)
      autoFallbackAttemptRef.current = null
      setDeletedScreenFallback(null)
      // 在采用画面时清理旧请求，保留用户刚切入的画面在读取期间被删除的情况。
      setPendingDeleteFallback((current) => current?.missingScreenId === next.id ? current : null)
    }
    canvasBaseline.current = next
    resetEditor(next)
  }, [resetEditor])

  const readEdits = useCallback(() => ({
    editSeq: editSeqRef.current,
    dirty: canvasDirtyRef.current || isScreenMetaDirty(metaRef.current),
  }), [])

  const session = useProjectSession({
    requestedScreenId: params.screenId,
    requestedScreenProvided: params.screenParamPresent,
    strictScreen: params.display,
    persistentBootRetry: params.display,
    readEdits,
    onAdoptScreen,
    onProjectAccepted,
  })
  const dirty = editorState.dirty || isScreenMetaDirty(meta) || session.retainedDraft
  const status = useConnectionStatus(realtimeStore)
  const diagnostics = useDiagnostics()
  const auth = useAuth()
  const activeAlarms = useActiveAlarms()

  const project = session.project
  const screen = session.screen
  const personalAuthIdentity = (state: AuthState) =>
    `${state.sessionVersion}:${state.authenticated ? 1 : 0}:${state.sessionExpired ? 1 : 0}:${state.user?.id ?? ''}:${state.user?.role ?? ''}`
  const hasPersonalWorkspaceRole = (state: AuthState) =>
    state.ready && state.authenticated && !state.sessionExpired && hasEditRole(state)
  const currentPersonalAuthKey = personalAuthIdentity(auth)
  const personalRoleAllowed = hasPersonalWorkspaceRole(auth)
  // The first /auth/me read may have failed alongside /project during server startup.
  const recoveredBoot = session.bootRetry > 0 && !session.loading && !session.error && !session.authRequired
  const personalAuthRetrying = Boolean(
    isPersonalWorkspace && !params.embed && personalAccess.status === 'initial' &&
    auth.unreachable === true && !personalAuthRetryExhausted && !session.authRequired,
  )
  const personalBootDefer = Boolean(
    isPersonalWorkspace && !params.embed && personalAccess.status === 'initial' &&
    (personalAuthRetrying || session.loading || Boolean(session.error) || recoveredBoot),
  )
  const personalBootDeferRef = useRef(personalBootDefer)
  personalBootDeferRef.current = personalBootDefer
  const personalInitialBootLoadingRef = useRef(false)
  personalInitialBootLoadingRef.current = Boolean(
    isPersonalWorkspace && !params.embed && personalAccess.status === 'initial' && session.loading,
  )
  const sessionAuthRequiredRef = useRef(false)
  sessionAuthRequiredRef.current = session.authRequired
  const personalBootReady = Boolean(
    personalAccess.status === 'initial' &&
    personalRoleAllowed &&
    !session.loading &&
    project && (screen || Boolean(params.display && session.missingRequestedScreenId)) &&
    !session.authRequired && !session.error,
  )
  const personalWorkspaceVerified = !isPersonalWorkspace || params.embed || (
    personalRoleAllowed && (
      personalBootReady ||
      (personalAccess.status === 'verified' && personalAccess.authKey === currentPersonalAuthKey)
    )
  )
  const personalWorkspaceVerifying = Boolean(
    isPersonalWorkspace && (
      params.embed
        ? embedPersonalVerifying
        : (!auth.ready ||
          personalAuthRetrying ||
          (auth.unreachable === true && recoveredBoot) ||
          (personalRoleAllowed && (
            personalAccess.status === 'verifying' ||
            (personalAccess.status === 'verified' && personalAccess.authKey !== currentPersonalAuthKey)
          )))
    ),
  )
  const projectReadyForRealtime = Boolean(
    project && screen && !session.authRequired && !session.error && personalWorkspaceVerified && !personalWorkspaceVerifying,
  )
  const devMode = project?.mode === 'dev'
  const effectiveReadonly = params.readonly || params.display
  const embedOrReadonly = params.embed || effectiveReadonly
  const emptyWorkspaceLanding = !params.embed && !params.display && isBlankStarterRoot(project, currentWorkspaceId)
  const canEdit = !emptyWorkspaceLanding && !embedOrReadonly && devMode && hasEditRole(auth) && !isPublishedVersion && personalWorkspaceVerified && !personalWorkspaceVerifying
  const editing = mode === 'edit' && canEdit
  const tagManagerAvailable = canEdit && projectReadyForRealtime
  const equipmentOpen = tagManagerAvailable && equipmentDialog?.version === auth.sessionVersion
  useEffect(() => { if (!equipmentOpen) setEquipmentDialog(null) }, [equipmentOpen])
  const tagManagerOpen = tagManagerAvailable && tagManagerSession?.version === auth.sessionVersion
  const dataSourceMode = project?.project.dataSourceMode
  // The drawer is also the way back to simulation from a live project.
  const offline = dataSourceMode === 'simulator'
  const simulatorAvailable = canEdit && projectReadyForRealtime && (offline || workspaceMode === 'root')
  const canUseSimulation = simulatorAvailable && offline && !session.sourceModeMismatch
  const authSessionKey = `${auth.sessionVersion}:${auth.user?.id ?? ''}:${auth.user?.role ?? ''}`
  const lastSourceMode = useRef(dataSourceMode)
  useLayoutEffect(() => {
    const before = lastSourceMode.current
    lastSourceMode.current = dataSourceMode
    if (!before || !dataSourceMode || before === dataSourceMode) return
    // Going offline makes personal workspaces available. Stay in the current project.
    if (offline && !emptyWorkspaceLanding) setOnboardingDismissedFor(authSessionKey)
    // A confirmation from another source must never survive a project-wide mode switch.
    setFaceplate(null)
    setRunQuickBar(null)
    setPopupScreenId(null)
    setConfirmRequest(null)
    setDrift(false)
    setDriftPending(false)
  }, [dataSourceMode, offline, emptyWorkspaceLanding, authSessionKey])
  const canAck = roleAllows(auth.user?.role, 'operator') && !effectiveReadonly && !isPublishedVersion &&
    auth.authenticated && !auth.sessionExpired
  const canAudit = roleAllows(auth.user?.role, 'operator') && !params.display
  /**
   * 个人工程管理入口：`workspaceEnabled === true` + 工程师及以上 + 非 embed/readonly。
   * 发布版虽然 `mode === 'production'` 禁编辑，但仍保留目录查看与从发布版恢复草稿入口。
   */
  const workspaceManagerAvailable =
    !embedOrReadonly && project?.workspaceEnabled === true && hasEditRole(auth) && projectReadyForRealtime
  // 只读用户也能手动刷新目录。卸载、切换账号或编辑权限变化时，作废之前的读取和保存。
  useLayoutEffect(() => {
    projectConfigScope.current = { saving: false }
    setProjectConfigSaving(false)
    return () => { projectConfigScope.current = null }
  }, [authSessionKey, canEdit])

  const workspaces = workspaceManagerAvailable && workspacesState.sessionKey === authSessionKey
    ? workspacesState.items
    : []
  const workspacesLoaded = workspaceManagerAvailable && workspacesState.sessionKey === authSessionKey && workspacesState.loaded
  const autoOnboardingOpen =
    workspaceManagerAvailable && !isPersonalWorkspace && workspacesLoaded && workspaces.length === 0 &&
    onboardingDismissedFor !== authSessionKey && !loginOpen
  const onboardingOpen = workspaceManagerAvailable && (onboardingForcedMode !== 'closed' || autoOnboardingOpen)

  const verifyPersonalWorkspace = useCallback((targetKey: string) => {
    const seq = ++personalVerifySeqRef.current
    saveOpSeqRef.current += 1
    setSaving(false)
    resetAutoFallbackState()
    session.cancelPendingScreenOps()
    setPersonalAccess({ status: 'verifying', authKey: targetKey })
    wsClient.disconnect()
    void session.refreshProject({ clearOnFailure: true, loadMissing: true }).then((result) => {
      if (personalVerifySeqRef.current !== seq || result === 'stale') return
      const live = authStore.getState()
      const liveKey = `${live.sessionVersion}:${live.authenticated ? 1 : 0}:${live.sessionExpired ? 1 : 0}:${live.user?.id ?? ''}:${live.user?.role ?? ''}`
      if (result === 'ok' && liveKey === targetKey && live.ready && live.authenticated && !live.sessionExpired && hasEditRole(live)) {
        setPersonalAccess({ status: 'verified', authKey: targetKey })
        if (!params.embed && !loggingOutRef.current) wsClient.connect()
      } else {
        setPersonalAccess({ status: 'denied', authKey: liveKey })
      }
    })
  }, [params.embed, resetAutoFallbackState, session.cancelPendingScreenOps, session.refreshProject])

  // 首次成功进入个人工程时将 initial 状态锁定为当前身份的 verified 锚点；绝不在失败或切换后回退到 initial。
  useLayoutEffect(() => {
    if (!isPersonalWorkspace || params.embed) return
    if (personalAccess.status !== 'initial') return
    if (!auth.ready) return
    if (!personalRoleAllowed) {
      if (auth.unreachable && personalBootDefer) return
      personalVerifySeqRef.current += 1
      setPersonalAccess({ status: 'denied', authKey: currentPersonalAuthKey })
      session.clearForAccessLoss(
        auth.authenticated && !auth.sessionExpired ? 'forbidden' : 'unauthorized',
      )
      return
    }
    if (!session.loading && project && (screen || Boolean(params.display && session.missingRequestedScreenId)) && !session.authRequired && !session.error) {
      setPersonalAccess({ status: 'verified', authKey: currentPersonalAuthKey })
    }
  }, [
    auth.authenticated, auth.ready, auth.sessionExpired, auth.unreachable, currentPersonalAuthKey, isPersonalWorkspace,
    params.display, params.embed, personalAccess.status, personalBootDefer, personalRoleAllowed, project, screen, session,
  ])

  const refreshWorkspaces = useCallback(async () => {
    if (!workspaceManagerAvailable) return
    const startedSession = authStore.getState().sessionVersion
    const startedKey = authSessionKey
    workspacesRequestRef.current?.abort()
    const controller = new AbortController()
    workspacesRequestRef.current = controller
    setWorkspacesLoading(true)
    try {
      const response = await apiClient.listWorkspaces(controller.signal)
      const live = authStore.getState()
      if (
        controller.signal.aborted ||
        live.sessionVersion !== startedSession ||
        !live.authenticated || live.sessionExpired || !roleAllows(live.user?.role, 'engineer')
      ) return
      setWorkspacesState({
        sessionKey: startedKey,
        items: Array.isArray(response.projects) ? response.projects : [],
        loaded: true,
      })
    } catch {
      /* 读取个人工程列表失败时保持当前会话清空状态，避免残留上一账号数据，用户可点击刷新重试。 */
    } finally {
      if (!controller.signal.aborted && authStore.getState().sessionVersion === startedSession) {
        setWorkspacesLoading(false)
      }
    }
  }, [authSessionKey, workspaceManagerAvailable])

  // 账号或工作区权限变化时立即取消旧请求并重置加载态；渲染期已通过 sessionKey 同步屏蔽旧列表。
  useEffect(() => {
    workspacesRequestRef.current?.abort()
    workspacesRequestRef.current = null
    setOnboardingForcedMode('closed')
    if (!workspaceManagerAvailable) {
      setWorkspacesLoading(false)
      return
    }
    void refreshWorkspaces()
    return () => {
      workspacesRequestRef.current?.abort()
    }
  }, [authSessionKey, refreshWorkspaces, workspaceManagerAvailable])

  // 处理跨工程/引导创建带来的 `?edit=1`：就绪且具编辑权限时自动进入编辑态，并清除 URL 标志。
  useEffect(() => {
    if (!params.edit || initialEditAppliedRef.current || !canEdit || !projectReadyForRealtime) return
    initialEditAppliedRef.current = true
    setAiOpen(false)
    setRightPanel('props')
    setLibraryTab('widgets')
    setMode('edit')
    if (typeof window !== 'undefined' && typeof window.history?.replaceState === 'function') {
      try {
        const nextParams = new URLSearchParams(window.location.search.replace(/^\?/, ''))
        if (nextParams.has('edit')) {
          nextParams.delete('edit')
          const query = nextParams.toString()
          const nextUrl = query ? `${window.location.pathname}?${query}` : window.location.pathname
          window.history.replaceState(null, '', nextUrl)
        }
      } catch { /* ignore history restrictions in test stubs */ }
    }
  }, [canEdit, params.edit, projectReadyForRealtime])
  /**
   * AI 助手可见性：`dev` 模式 + 工程师/管理员 + 非 embed/readonly + 非个人工程。
   * 个人工程明确禁止 AI 助手。
   */
  const aiAvailable = !emptyWorkspaceLanding && !embedOrReadonly && devMode && hasEditRole(auth) && !isPersonalWorkspace
  const aiVisible = editing ? rightPanel === 'ai' : aiOpen
  // 切换编辑/运行模式、切画面或编辑权限变化时收起旧右键菜单、快捷栏与聚焦状态。
  useEffect(() => {
    setContextMenu(null)
    setRunQuickBar(null)
    setFocusedRunNodeId(null)
    setFocusedGroupMember(null)
  }, [editing, mode, screen?.id])
  /**
   * 未发送草稿的作用域：离开编辑、切画面后立刻不成立，旧文字不会在新上下文闪现。
   * 同一画面、同一编辑会话内关闭助手再打开时恢复。
   */
  const aiDraftScope = editing ? screen?.id ?? '' : null
  const aiDraft = aiDraftScope !== null && aiDraftState.scope === aiDraftScope ? aiDraftState.text : ''
  const setAiDraft = useCallback((text: string) => {
    setAiDraftState({ scope: aiDraftScope, text })
  }, [aiDraftScope])
  /** 编辑面板与运行抽屉互为隔离作用域；同一个画面内切属性页保持原附件与临时模型。 */
  const aiComposerScope = `${editing ? 'edit' : 'run'}:${screen?.id ?? ''}`
  const aiAttachments = aiComposerState.scope === aiComposerScope ? aiComposerState.attachments : []
  const aiSelectedModel = aiComposerState.scope === aiComposerScope ? aiComposerState.model : null
  const setAiAttachments = useCallback((next: readonly AiPendingAttachment[]) => {
    setAiComposerState((current) => current.scope === aiComposerScope
      ? { ...current, attachments: next }
      : { scope: aiComposerScope, attachments: next, model: null })
  }, [aiComposerScope])
  const setAiSelectedModel = useCallback((next: string | null) => {
    setAiComposerState((current) => current.scope === aiComposerScope
      ? { ...current, model: next }
      : { scope: aiComposerScope, attachments: [], model: next })
  }, [aiComposerScope])

  const theme: BuiltInThemeId =
    themeChoice ??
    asBuiltInTheme(params.theme) ??
    asBuiltInTheme(editing && meta.themeOverride !== undefined ? meta.themeOverride : screen?.themeOverride) ??
    asBuiltInTheme(project?.project.defaultTheme) ??
    'engineering-light'

  const zoomLabel = useCanvasZoomLabel(canvasHost, `${editing}:${screen?.id ?? ''}`)

  const simulatorTags = session.tags?.tags ?? []
  const controls = useMemo(() => controlCatalog(session.tagsMap, session.tags?.tags ?? [],
    session.tags?.devices ?? [], project?.project.dataSourceMode === 'live', project?.screenInterlocks,
    session.controlRulesVerified, project?.entryProtectedCommands, project?.project.screens, project?.project.equipment), [session.tagsMap, session.tags, project, session.controlRulesVerified])
  const simulatorTagIds = useMemo(() => simulatorTags.map(({ id }) => id), [simulatorTags])
  const simulatorValues = useTagSnapshot(simulatorOpen && canUseSimulation ? simulatorTagIds : [])
  // 复用当前工程点表：命令弹窗按绑定点位真实类型校验数值写入，而不是只看 Manifest 声明。
  const tagTypes = useMemo(
    () => new Map(Array.from(session.tagsMap, ([id, definition]) => [id, definition.dataType] as const)),
    [session.tagsMap],
  )

  useEffect(() => {
    if (!project) return
    setRetainedBrand({ branding: project.project.branding, projectName: project.project.name })
  }, [project])

  const branding = project?.project.branding ?? retainedBrand?.branding
  const effectiveProjectName = project?.project.name ?? retainedBrand?.projectName
  const hidePlatformBrand = branding?.hidePlatformBrand === true
  const neutralBrand = hidePlatformBrand || params.display
  const [deviceHealth, setDeviceHealth] = useState<DeviceHealthSnapshot | null>(null)
  const [deviceHealthUnavailable, setDeviceHealthUnavailable] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(() =>
    typeof document !== 'undefined' && Boolean(document.fullscreenElement),
  )

  useEffect(() => { applyTheme(theme) }, [theme])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const nextTitle = branding?.title?.trim() || effectiveProjectName?.trim() || '工业监控系统'
    document.title = nextTitle
  }, [branding?.title, effectiveProjectName])

  const shouldPollDeviceHealth = Boolean(
    params.display && dataSourceMode === 'live' && projectReadyForRealtime,
  )

  useEffect(() => {
    if (!shouldPollDeviceHealth) {
      setDeviceHealth(null)
      setDeviceHealthUnavailable(false)
      return
    }
    let cancelled = false
    let pollSeq = 0
    let consecutiveFailures = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let activeController: AbortController | null = null
    const scheduleNext = (seq: number) => {
      if (cancelled || seq !== pollSeq) return
      clearTimeout(timer)
      timer = setTimeout(() => { void poll() }, 5000)
    }
    const poll = async () => {
      if (cancelled) return
      clearTimeout(timer)
      timer = undefined
      const seq = ++pollSeq
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        scheduleNext(seq)
        return
      }
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      let timedOut = false
      const requestTimeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 4500)
      try {
        const snapshot = await apiClient.getDeviceHealth(controller.signal)
        if (cancelled || seq !== pollSeq || controller.signal.aborted) return
        consecutiveFailures = 0
        setDeviceHealth(snapshot)
        setDeviceHealthUnavailable(false)
      } catch (cause) {
        if (cancelled || seq !== pollSeq) return
        if (cause instanceof HmiApiError && cause.status === 401) {
          setDeviceHealth(null)
          setDeviceHealthUnavailable(false)
          return
        }
        if (!controller.signal.aborted || timedOut) {
          consecutiveFailures += 1
          if (consecutiveFailures >= 2) {
            setDeviceHealthUnavailable(true)
          }
        }
      } finally {
        clearTimeout(requestTimeout)
        if (activeController === controller) activeController = null
        scheduleNext(seq)
      }
    }
    void poll()
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible' && !cancelled) {
        clearTimeout(timer)
        timer = undefined
        void poll()
      }
    }
    const hasDocEvents = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    if (hasDocEvents) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      cancelled = true
      pollSeq += 1
      clearTimeout(timer)
      activeController?.abort()
      if (hasDocEvents && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [shouldPollDeviceHealth, session.tagsEtag, dataSourceMode])

  useEffect(() => {
    if (!params.display || typeof document === 'undefined') return
    const scheduleFit = () => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => canvas.current?.zoomToFit())
      } else {
        canvas.current?.zoomToFit()
      }
    }
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement))
      scheduleFit()
    }
    const hasDocEvents = typeof document !== 'undefined' && typeof document.addEventListener === 'function'
    if (hasDocEvents) document.addEventListener('fullscreenchange', onFullscreenChange)
    window.addEventListener('resize', scheduleFit)
    return () => {
      if (hasDocEvents && typeof document.removeEventListener === 'function') {
        document.removeEventListener('fullscreenchange', onFullscreenChange)
      }
      window.removeEventListener('resize', scheduleFit)
    }
  }, [params.display])

  useEffect(() => {
    if (!params.display || !screen?.id) return
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => canvas.current?.zoomToFit())
      return () => cancelAnimationFrame(id)
    }
    canvas.current?.zoomToFit()
  }, [params.display, screen?.id])

  const toggleFullscreen = useCallback(() => {
    if (typeof document === 'undefined') return
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {})
    } else {
      void document.documentElement?.requestFullscreen?.().catch(() => {})
    }
  }, [])

  const closeTagManager = useCallback(() => {
    tagManagerLifetime.current?.abort()
    tagManagerLifetime.current = null
    setTagManagerSession(null)
  }, [])

  const openTagManager = useCallback((initialTagId?: string, initialDeviceId?: string) => {
    const currentAuth = authStore.getState()
    if (!tagManagerAvailable || !hasEditRole(currentAuth) || loggingOutRef.current ||
      tagManagerLifetime.current || saving || session.switching) return
    const controller = new AbortController()
    tagManagerLifetime.current = controller
    setTagManagerSession({ version: currentAuth.sessionVersion, signal: controller.signal, initialTagId, initialDeviceId })
  }, [saving, session.switching, tagManagerAvailable])

  useLayoutEffect(() => {
    if (!tagManagerAvailable) closeTagManager()
  }, [closeTagManager, tagManagerAvailable])

  useLayoutEffect(() => {
    let version = authStore.getState().sessionVersion
    const unsubscribe = authStore.subscribe(() => {
      const current = authStore.getState()
      if (version !== current.sessionVersion || !hasEditRole(current)) closeTagManager()
      version = current.sessionVersion
    })
    return () => {
      unsubscribe()
      tagManagerLifetime.current?.abort()
      tagManagerLifetime.current = null
    }
  }, [closeTagManager])

  const onTagManagerAccessDenied = useCallback(() => {
    closeTagManager()
    notify('当前账号已无法管理点表。', 'warn')
    void authStore.refresh()
    void session.refreshProject({ clearOnFailure: isPersonalWorkspace })
  }, [closeTagManager, isPersonalWorkspace, notify, session.refreshProject])

  /* ---------- Phase 2A · 启动加载登录态 ---------- */

  const openLogin = useCallback((hint: string | null = null) => {
    setLoginHint(hint)
    setLoginOpen(true)
  }, [])

  useEffect(() => {
    if (params.embed) return
    void authStore.refresh()
  }, [params.embed])

  useEffect(() => {
    if (auth.unreachable !== true) setPersonalAuthRetryExhausted(false)
  }, [auth.unreachable])

  // 个人工程在 /api/auth/me 因服务未就绪返回 502/503/504 或网络中断时保留独立退避重试，
  // 直到服务端明确返回登录态（有效工程师 / 未登录 / 无权限）后再收敛状态。
  useEffect(() => {
    if (!personalAuthRetrying) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const delays = params.display ? [1000, 2000, 4000, 5000] : [1000, 2000, 4000]
    const schedule = (attempt: number) => {
      if (cancelled) return
      const delay = delays[Math.min(attempt, delays.length - 1)]
      timer = setTimeout(() => {
        void authStore.refresh().then((live) => {
          if (cancelled || !live.unreachable) return
          if (params.display || attempt + 1 < delays.length) {
            schedule(attempt + 1)
          } else {
            setPersonalAuthRetryExhausted(true)
          }
        })
      }, delay)
    }
    schedule(0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [params.display, personalAuthRetrying])

  useEffect(() => {
    if (recoveredBoot && !params.embed && (!authStore.getState().authenticated || authStore.getState().unreachable)) {
      void authStore.refresh()
    }
  }, [recoveredBoot, params.embed])

  const expireSession = useCallback(() => {
    if (loggingOutRef.current || authStore.getState().sessionExpired) return
    authStore.markSessionExpired()
    // 先同步断开 WS，防止随后到达的 1008/断线事件推进 projectRefresh.current 导致 refreshProject 的 401 被判 stale 而残留旧画面。
    wsClient.disconnect()
    realtimeStore.clearAlarms()
    setPopupScreenId(null)
    notify('会话已失效，请重新登录', 'warn')
    openLogin('会话已过期或被吊销，请重新登录后继续操作。')
    if (!isPersonalWorkspace) {
      const expectedSessionVersion = authStore.getState().sessionVersion
      void session.refreshProject().then((result) => {
        if (loggingOutRef.current || authStore.getState().sessionVersion !== expectedSessionVersion) return
        if (result === 'ok') {
          wsClient.connect()
        } else if (result === 'error' && params.display) {
          session.clearForAccessLoss('unauthorized')
        }
      })
    }
  }, [isPersonalWorkspace, notify, openLogin, params.display, session.clearForAccessLoss, session.refreshProject])

  useEffect(() => {
    if (params.embed) return
    return apiClient.onUnauthorized(() => {
      if (authStore.getState().authenticated || mode === 'edit' || (params.display && session.readProject() !== null)) {
        expireSession()
      }
    })
  }, [expireSession, mode, params.display, params.embed, session.readProject])

  // 个人工程常驻监听登录态与角色变化（绝不随核验中/错误态解绑），防止核验在途连续切号或同账号降权漏检。
  useLayoutEffect(() => {
    if (params.embed || !isPersonalWorkspace) return
    const keyOf = (s: AuthState) =>
      `${s.sessionVersion}:${s.authenticated ? 1 : 0}:${s.sessionExpired ? 1 : 0}:${s.user?.id ?? ''}:${s.user?.role ?? ''}`
    const initial = authStore.getState()
    let lastReady = initial.ready
    let lastKey = keyOf(initial)
    return authStore.subscribe(() => {
      const next = authStore.getState()
      const nextKey = keyOf(next)
      const wasReady = lastReady
      if (nextKey === lastKey && wasReady === next.ready) return
      lastReady = next.ready
      lastKey = nextKey
      if (!next.ready) return
      if (!wasReady) {
        if (!next.authenticated || next.sessionExpired || !hasEditRole(next)) {
          if (next.unreachable && !sessionAuthRequiredRef.current) return
          personalVerifySeqRef.current += 1
          saveOpSeqRef.current += 1
          setSaving(false)
          resetAutoFallbackState()
          wsClient.disconnect()
          setPersonalAccess({ status: 'denied', authKey: nextKey })
          session.clearForAccessLoss(
            next.authenticated && !next.sessionExpired ? 'forbidden' : 'unauthorized',
          )
        }
        return
      }
      if (loggingOutRef.current) return
      if (!next.authenticated || next.sessionExpired || !hasEditRole(next)) {
        if (next.unreachable && personalBootDeferRef.current) return
        personalVerifySeqRef.current += 1
        saveOpSeqRef.current += 1
        setSaving(false)
        resetAutoFallbackState()
        wsClient.disconnect()
        setPersonalAccess({ status: 'denied', authKey: nextKey })
        session.clearForAccessLoss(
          next.authenticated && !next.sessionExpired ? 'forbidden' : 'unauthorized',
        )
        return
      }
      // 首次启动期间工程接口仍在退避重试时，不以单次 refreshProject 打断 useProjectSession.boot() 的重试队列；
      // 待工程加载完成后由 personalAccess 首次锁定副作用完成核验。
      if (personalInitialBootLoadingRef.current) return
      verifyPersonalWorkspace(nextKey)
    })
  }, [isPersonalWorkspace, params.embed, resetAutoFallbackState, session.clearForAccessLoss, verifyPersonalWorkspace])

  // 根工程只取消旧会话的自动切屏，保留手动操作。登录成功后用新 Cookie 重连。
  useLayoutEffect(() => {
    if (params.embed || isPersonalWorkspace) return
    let sessionVersion = authStore.getState().sessionVersion
    return authStore.subscribe(() => {
      const next = authStore.getState()
      if (sessionVersion === next.sessionVersion) return
      sessionVersion = next.sessionVersion
      autoFallbackAttemptRef.current?.cancel()
      resetAutoFallbackState()
      if (!projectReadyForRealtime || loggingOutRef.current || !next.authenticated || next.sessionExpired) return
      // Replace the socket when the login response updates the cookie. A close
      // notification queued by the former socket is ignored by WsClient.
      wsClient.disconnect()
      wsClient.connect()
    })
  }, [isPersonalWorkspace, params.embed, projectReadyForRealtime, resetAutoFallbackState])

  useEffect(() => {
    if (!params.embed) return wsClient.onSessionExpired(expireSession)
    let probed = false
    let cancelled = false
    const unsubscribe = wsClient.onSessionExpired(() => {
      if (isPersonalWorkspace) {
        // 个人工程嵌入页在会话失效时立即隐藏旧画布并重新核对，禁止滞留旧画面；核对恢复后才重连。
        saveOpSeqRef.current += 1
        setSaving(false)
        resetAutoFallbackState()
        session.cancelPendingScreenOps()
        setEmbedPersonalVerifying(true)
        wsClient.disconnect()
        void session.refreshProject({ clearOnFailure: true, loadMissing: true }).then((result) => {
          if (cancelled || result === 'stale') return
          setEmbedPersonalVerifying(false)
          if (result === 'ok') wsClient.connect()
        })
        return
      }
      if (probed) return
      probed = true
      // 默认工程匿名嵌入：读鉴权仍开启时，保持断开，避免反复握手。
      void apiClient.getProject().then(() => {
        if (!cancelled) wsClient.connect()
      }, () => {})
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [expireSession, isPersonalWorkspace, params.embed, resetAutoFallbackState, session.cancelPendingScreenOps, session.refreshProject])

  useEffect(() => {
    if (!params.embed && session.authRequired) {
      openLogin(isPersonalWorkspace ? '此个人工程需要登录所属工程师账号后才能访问。' : '此工程需要登录后才能查看。')
    }
  }, [isPersonalWorkspace, openLogin, params.embed, session.authRequired])

  const { reloadScreen } = session
  useEffect(() => {
    if (mode === 'edit' && !canEdit) {
      reloadDiscardedDraft.current = dirty || readEdits().dirty
      setMode('run')
      resetEditor()
      setConfirmRequest(null)
    }
    // 保存或切屏还在收尾时，等操作结束再读盘。
    if (reloadDiscardedDraft.current && !saving && !session.switching) {
      reloadDiscardedDraft.current = false
      void reloadScreen()
    }
  }, [canEdit, dirty, mode, readEdits, reloadScreen, resetEditor, saving, session.switching])

  // 浏览器自动播放策略：任何一次用户手势都尝试解锁 AudioContext（失败静默）。
  useEffect(() => {
    if (params.embed) return
    const removeListeners = () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
    const unlock = () => {
      void alarmAudio.unlock().then(() => {
        if (alarmAudio.isUnlocked) removeListeners()
      })
    }
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)
    return removeListeners
  }, [params.embed])

  // Faceplate 内的「立即登录」按钮通过自定义事件请求壳层打开登录框（避免跨层 props 透传）。
  useEffect(() => {
    if (params.embed) return
    const onRequestLogin = (event: Event) => {
      const hint = (event as CustomEvent<{ hint?: string }>).detail?.hint ?? null
      setLoginHint(hint)
      setLoginOpen(true)
    }
    window.addEventListener('hmi:request-login', onRequestLogin)
    return () => window.removeEventListener('hmi:request-login', onRequestLogin)
  }, [params.embed])

  const urgentAlarm = useMemo(() => latestUrgentAlarm(activeAlarms), [activeAlarms])
  const unacknowledgedCount = useMemo(
    () => activeAlarms.filter(isAlarmUnacknowledged).length,
    [activeAlarms],
  )
  const hasUrgentUnack = useMemo(
    () => activeAlarms.some((alarm) => isAlarmUnacknowledged(alarm) && isAlarmHighPriority(alarm)),
    [activeAlarms],
  )

  const highestUrgentPriority = useMemo<AlarmPriority | null>(() => {
    let highest: AlarmPriority | null = null
    for (const alarm of activeAlarms) {
      if (!isAlarmUnacknowledged(alarm) || !isAlarmHighPriority(alarm)) continue
      if (alarm.priority === 'critical') return 'critical'
      highest = 'high'
    }
    return highest
  }, [activeAlarms])

  // 新产生高优先级未确认报警且未静音时触发离线合成告警音；未解锁期间与当前最高待确认级别实时对齐。
  const seenUrgentAlarmIds = useRef<Set<number>>(new Set())
  useEffect(() => () => {
    alarmAudio.dispose()
    seenUrgentAlarmIds.current.clear()
  }, [])
  useEffect(() => {
    if (!urgentAlarm || params.embed) {
      alarmAudio.clearPending()
      seenUrgentAlarmIds.current.clear()
      return
    }
    const activeUrgentIds = new Set<number>()
    let hasNewUrgent = false
    for (const alarm of activeAlarms) {
      if (!isAlarmUnacknowledged(alarm) || !isAlarmHighPriority(alarm)) continue
      activeUrgentIds.add(alarm.id)
      if (!seenUrgentAlarmIds.current.has(alarm.id)) hasNewUrgent = true
    }
    seenUrgentAlarmIds.current = activeUrgentIds
    alarmAudio.syncPending(muted ? null : highestUrgentPriority)
    if (!hasNewUrgent || muted || !highestUrgentPriority) return
    alarmAudio.play(highestUrgentPriority)
  }, [activeAlarms, highestUrgentPriority, urgentAlarm, muted, params.embed])

  useEffect(() => { setMuted(alarmAudio.isMuted) }, [])

  // 新的高优先级报警出现时自动恢复浮条（即使此前被手动收起）。
  useEffect(() => {
    if (urgentAlarm !== null) setBannerDismissed(false)
  }, [urgentAlarm?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return wsClient.onFrame(() => {
      const second = Math.floor(Date.now() / 1000) * 1000
      if (lastSyncRef.current === second) return
      lastSyncRef.current = second
      setLastSync(second)
    })
  }, [])

  useEffect(() => {
    if (session.autoSyncCount === 0) return
    notify('画布已同步外部变更', 'info')
  }, [session.autoSyncCount, notify])

  useEffect(() => {
    if (!screen || readyPosted) return
    setReadyPosted(true)
    postToHost('ready', { screenId: screen.id, title: screen.title, readonly: effectiveReadonly })
  }, [screen, readyPosted, effectiveReadonly])

  // 切屏或重置时让实时草稿与当前会话画面保持同屏；同屏编辑期间保留未保存草稿。
  useEffect(() => {
    if (!screen) return
    setDraftScreen((current) => (current && current.id === screen.id ? current : screen))
  }, [screen])

  useEffect(() => {
    if (!project || params.display) return
    void diagnostics.refresh()
  }, [project, params.display, diagnostics.refresh])

  useEffect(() => () => {
    driftSeqRef.current += 1
    driftSyncingSeqRef.current = null
  }, [])

  useEffect(() => {
    if (!simulatorAvailable) setSimulatorOpen(false)
    if (!canUseSimulation) {
      driftSeqRef.current += 1
      driftSyncingSeqRef.current = null
      setDrift(false)
      setDriftPending(false)
      setDriftLoaded(false)
      setDriftCount(undefined)
      return
    }
    if (driftLoaded || driftSyncingSeqRef.current !== null) return
    const seq = ++driftSeqRef.current
    driftSyncingSeqRef.current = seq
    void apiClient.getSimulatorDrift().then((result) => {
      if (driftSyncingSeqRef.current === seq) driftSyncingSeqRef.current = null
      if (seq === driftSeqRef.current) {
        setDrift(result.enabled)
        setDriftCount(result.eligibleCount)
        setDriftLoaded(true)
      }
    }, () => {
      if (driftSyncingSeqRef.current === seq) driftSyncingSeqRef.current = null
      /* 忽略静默同步失败，待重新打开抽屉时再试。 */
    })
  }, [driftLoaded, simulatorAvailable, canUseSimulation, simulatorOpen])

  // The service owns this setting. Recheck after a catalog change or a toggle in another tab.
  useEffect(() => {
    if (!simulatorOpen || !canUseSimulation || !driftLoaded || driftPending) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const seq = driftSeqRef.current
    const sync = async () => {
      const state = await apiClient.getSimulatorDrift().catch(() => null)
      if (cancelled || seq !== driftSeqRef.current) return
      if (state) {
        setDrift(state.enabled)
        setDriftCount(state.eligibleCount)
      } else setDriftCount(undefined)
      timer = setTimeout(sync, 4000)
    }
    timer = setTimeout(sync, 350)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [simulatorOpen, canUseSimulation, driftLoaded, driftPending, session.tagsEtag])

  // 权限收紧时立即关闭无权面板，避免残留在屏幕上的空壳抽屉。
  useEffect(() => {
    if (!canAudit) setAuditDrawerOpen(false)
  }, [canAudit])

  useEffect(() => {
    if (!roleAllows(auth.user?.role, 'admin')) setUsersOpen(false)
  }, [auth.user?.role])

  const markCanvasMutation = useCallback((baseline: ScreenJson) => {
    if (canvasBaseline.current !== baseline) return
    editSeqRef.current += 1
    canvasDirtyRef.current = true
  }, [])

  const handleEditorState = useCallback((next: CanvasEditorState, snapshot: ScreenJson, baseline: ScreenJson) => {
    if (canvasBaseline.current !== baseline) return
    if (canvasDirtyRef.current !== next.dirty) editSeqRef.current += 1
    canvasDirtyRef.current = next.dirty
    setEditorState(next)
    setDraft(snapshot)
    setDraftScreen(snapshot)
    if (next.selectedLabelKey) {
      setPicking(false)
      setRightPanel('props')
    }
  }, [])

  const refreshDraft = useCallback(() => {
    const snapshot = canvas.current?.exportScreen()
    if (snapshot) {
      setDraft(snapshot)
      setDraftScreen(snapshot)
    }
  }, [])

  const updateMeta = useCallback((patch: ScreenMetaDraft) => {
    editSeqRef.current += 1
    metaRef.current = { ...metaRef.current, ...patch }
    setMeta(metaRef.current)
  }, [])

  const restoreHistoryMeta = useCallback((next: ScreenMetaDraft, baseline: ScreenJson) => {
    if (canvasBaseline.current !== baseline) return
    editSeqRef.current += 1
    metaRef.current = next
    setMeta(next)
  }, [])

  /* ---------- Phase 2B · AI 侧栏：权限门控与配置加载 ---------- */

  const closeAiSettings = useCallback(() => {
    aiSettingsScope.current?.abort()
    aiSettingsScope.current = null
    setAiSettingsOpen(false)
  }, [])

  const closeAiForSession = useCallback(() => {
    aiSessionScope.current?.abort()
    aiSessionScope.current = new AbortController()
    aiConfigRequest.current?.abort()
    closeAiSettings()
    setAiConfig(null)
    setAiConfigLoading(false)
    setAiOpen(false)
    setRightPanel('props')
    setAiTurns([])
    setAiApplyStates({})
    setAiDraftState({ scope: null, text: '' })
    setAiComposerState({ scope: null, attachments: [], model: null })
    setPicking(false)
    setAiPickedNodeIds([])
    // 登出/换用户后旧节点不再是“当前目标”，同时撤掉画布上的选中框。
    canvas.current?.clearSelection()
    pendingScreenApply.current = null
  }, [closeAiSettings])

  useEffect(() => {
    if (!aiAvailable) {
      closeAiForSession()
      return
    }
    let sessionVersion = authStore.getState().sessionVersion
    return authStore.subscribe(() => {
      const current = authStore.getState()
      if (sessionVersion !== current.sessionVersion || !hasEditRole(current)) {
        sessionVersion = current.sessionVersion
        closeAiForSession()
      }
    })
  }, [aiAvailable, closeAiForSession])

  // 作用域变化（退出/重进编辑、切画面）后清掉内存里的旧文字，避免回到同一画面时旧草稿复活。
  useEffect(() => {
    setAiDraftState((current) => current.scope === aiDraftScope && current.text === ''
      ? current
      : { scope: aiDraftScope, text: '' })
  }, [aiDraftScope])

  // 附件与临时模型选择同样随作用域清空；关闭助手不改变作用域。
  useEffect(() => {
    setAiComposerState((current) => current.scope === aiComposerScope
      ? current
      : { scope: aiComposerScope, attachments: [], model: null })
  }, [aiComposerScope])

  // When settings are open they own the config read and can cancel it on close.
  useLayoutEffect(() => {
    if (!aiAvailable || !aiVisible || aiSettingsOpen || aiConfig) {
      setAiConfigLoading(false)
      return
    }
    const controller = new AbortController()
    aiConfigRequest.current = controller
    setAiConfigLoading(true)
    void apiClient.getAiConfig(controller.signal).then((view) => {
      if (!controller.signal.aborted) setAiConfig(view)
    }, () => {
      /* 读取失败时保留「未配置」提示，用户仍可打开设置手动填写。 */
    }).finally(() => {
      if (!controller.signal.aborted) setAiConfigLoading(false)
    })
    return () => {
      aiConfigRequest.current = null
      controller.abort()
    }
  }, [aiAvailable, aiConfig, aiVisible, aiSettingsOpen])

  const openAiSettings = useCallback(() => {
    if (aiSessionSignal.aborted || !hasEditRole(authStore.getState()) || loggingOutRef.current || aiSettingsScope.current) return
    aiSettingsScope.current = new AbortController()
    setAiSettingsOpen(true)
  }, [aiSessionSignal])
  const acceptAiConfig = useCallback((view: AiConfigView) => {
    if (!aiSessionSignal.aborted && hasEditRole(authStore.getState()) && !loggingOutRef.current) {
      setAiConfig(view)
      // 配置更新后，本次对话的临时模型选择与旧列表失效；未发送附件不受影响。
      setAiComposerState((current) => current.model === null ? current : { ...current, model: null })
    }
  }, [aiSessionSignal])

  const changeRightPanel = useCallback((panel: EditorRightPanel) => {
    setPicking(false)
    if (panel === 'ai') {
      setContextMenu(null)
      canvas.current?.clearLabelSelection?.()
    }
    setRightPanel(panel)
  }, [])

  const toggleAi = useCallback(() => {
    if (!aiAvailable) {
      notify('AI 助手仅在 dev 模式下对工程师及以上账号开放。', 'warn')
      return
    }
    setContextMenu(null)
    if (editing) {
      changeRightPanel(rightPanel === 'ai' ? 'props' : 'ai')
      return
    }
    setAiOpen((open) => {
      if (!open) {
        // 打开 AI 抽屉时关闭其它右侧抽屉，避免叠加挤压画布。
        setAlarmDrawerOpen(false)
        setAuditDrawerOpen(false)
        setSimulatorOpen(false)
      }
      return !open
    })
  }, [aiAvailable, changeRightPanel, editing, notify, rightPanel])

  const { readScreenVersions } = session
  const readTagDraftScreen = useCallback(() => {
    if (!readEdits().dirty && !session.retainedDraft) return undefined
    const activeId = readScreenVersions().screenId
    const live = canvas.current?.exportScreen()
    if (!editing || !live || live.id !== activeId || canvasBaseline.current !== screen ||
      !project?.project.screens.some(({ id }) => id === activeId)) {
      throw new Error('无法读取当前画面草稿，请关闭点表管理并确认画面后重试。')
    }
    return applyScreenMeta(live, metaRef.current)
  }, [editing, project, readEdits, readScreenVersions, screen, session.retainedDraft])
  const tagDraftScreen = useMemo(() =>
    tagManagerOpen && editing && dirty && draft?.id === screen?.id && draft
      ? applyScreenMeta(draft, meta) : undefined, [draft, dirty, editing, meta, screen?.id, tagManagerOpen])

  const readAiScreen = useCallback(() => {
    const version = readScreenVersions()
    if (!screen || canvasBaseline.current !== screen || version.screenId !== screen.id) return null
    const source = editing ? applyScreenMeta(canvas.current?.exportScreen() ?? screen, metaRef.current) : screen
    return { screen: source, etag: version.etag, observedEtag: version.observedEtag }
  }, [editing, readScreenVersions, screen])

  const aiAuthorized = () => !aiSessionSignal.aborted && aiAvailable && !loggingOutRef.current && hasEditRole(authStore.getState())

  const canCommitScreenProposal = (proposal: ScreenProposal, baseline: ScreenProposalBaseline) => {
    if (!aiAuthorized()) {
      notify('AI 助手已不可用，请重新登录后再试。', 'warn')
      return false
    }
    const source = readAiScreen()
    if (session.switching || !source || !canApplyScreenProposal(proposal, source.screen.id) ||
      proposal.screen.id !== source.screen.id ||
      isScreenProposalStale(proposal, baseline, {
        signature: screenBaselineSignature(source.screen), etag: source.observedEtag,
      })) {
      notify(STALE_SCREEN_PROPOSAL, 'warn')
      return false
    }
    return true
  }

  const setApplyState = (key: string, state: AiApplyState) =>
    setAiApplyStates((current) => ({ ...current, [key]: state }))

  const commitScreenProposal = (proposal: ScreenProposal, key: string) => {
    if (!screen) return
    const handle = canvas.current
    const result = handle?.applyScreenSnapshot(proposal.screen, {
      prevMeta: metaRef.current, nextMeta: diffScreenMeta(screen, proposal.screen),
    })
    if (!result || !handle) {
      setApplyState(key, 'idle')
      notify('画布尚未就绪，无法应用提案，请稍后重试。', 'warn')
      return
    }
    const applied = handle.exportScreen()
    setDraft(applied)
    setDraftScreen(applied)
    setApplyState(key, { signature: screenBaselineSignature(applyScreenMeta(applied, metaRef.current)) })
    notify('AI 提案已应用到草稿，可按 Ctrl+Z 一次撤销；满意后点击保存', 'success')
  }

  const applyScreenProposal = (proposal: ScreenProposal, baseline: ScreenProposalBaseline, key: string) => {
    if (!canCommitScreenProposal(proposal, baseline) || pendingScreenApply.current) return
    if (editing) return commitScreenProposal(proposal, key)
    pendingScreenApply.current = { proposal, baseline, key }
    setApplyState(key, 'pending')
    setAiOpen(false)
    setRightPanel('props')
    setLibraryTab('widgets')
    setMode('edit')
    setFaceplate(null)
    setContextMenu(null)
    setRunQuickBar(null)
    setFocusedRunNodeId(null)
    setFocusedGroupMember(null)
  }

  const applyTagsProposal = async (proposal: TagsProposal, key: string) => {
    if (!aiAuthorized()) {
      notify('AI 助手已不可用，请重新登录后再试。', 'warn')
      return
    }
    const state = aiApplyStates[key]
    if (!canApplyTagsProposal(proposal) || state === 'pending' || state === 'applied' || state === 'stale') return
    const etag = tagsProposalIfMatch(proposal, session.readTagsEtag())
    if (!etag) {
      notify(STALE_TAGS_PROPOSAL, 'warn')
      return
    }
    setApplyState(key, 'pending')
    try {
      await apiClient.saveTags(proposal.tagsCatalog, etag, 'ai.apply', aiSessionSignal)
      if (aiAuthorized()) {
        setApplyState(key, 'applied')
        notify('AI 点表提案已写入并热重载', 'success')
      }
      await session.refreshTags()
    } catch (cause) {
      if (!aiAuthorized()) return
      if (cause instanceof HmiApiError && cause.status === 409) {
        setApplyState(key, 'stale')
        notify('点表已被外部修改（409 冲突），已重新加载最新点表，请让 AI 重新生成提案', 'warn')
        await session.refreshTags()
        return
      }
      setApplyState(key, 'idle')
      notify(`应用点表提案失败：${describeApiFailure(cause, neutralBrand)}`, 'error')
    }
  }

  // The child installs the edit graph and History before this effect commits the proposal.
  useEffect(() => {
    if (!editing) return
    const pending = pendingScreenApply.current
    if (!pending) return
    pendingScreenApply.current = null
    const { proposal, baseline, key } = pending
    if (canCommitScreenProposal(proposal, baseline)) commitScreenProposal(proposal, key)
    else setApplyState(key, 'idle')
  })

  const guardDirty = useCallback((action: () => void, message: string) => {
    if (!readEdits().dirty && !session.retainedDraft) {
      action()
      return
    }
    setConfirmRequest({
      title: '存在未保存修改',
      message,
      confirmLabel: '放弃修改并继续',
      tone: 'danger',
      onConfirm: action,
    })
  }, [readEdits, session.retainedDraft])

  const isScreenBusy = useCallback(() => savingRef.current || session.isScreenBusy(), [session.isScreenBusy])
  const isCurrentFallback = useCallback((request: ScreenFallback) => {
    return authStore.getState().sessionVersion === request.sessionVersion &&
      session.readSessionGeneration() === request.sessionGeneration
  }, [session.readSessionGeneration])

  const switchScreen = useCallback(async (
    screenId: string,
    onDone?: () => void,
    options?: {
      discardDirty?: boolean
      guardEditSeq?: number
      onFailed?: () => void
      shouldContinue?: () => boolean
      switchToken?: object
    },
  ) => {
    // 重载期间仍允许用户看到未保存草稿的确认框。真正发起读取前再检查所有忙碌状态。
    if (savingRef.current || session.currentSaveToken() || session.isSwitching()) return
    if (options?.shouldContinue?.() === false) return
    // 同步读取实时画面编号，避免删除在途期间切换画面后命中过期闭包中的 activeScreenId。
    if (screenId === session.readScreenVersions().screenId) {
      onDone?.()
      return
    }
    const discardDirty = options?.discardDirty === true
    const run = async () => {
      if (isScreenBusy() || options?.shouldContinue?.() === false) return
      const startSeq = options?.guardEditSeq ?? editSeqRef.current
      const startGen = session.readSessionGeneration()
      const startedSessionVersion = authStore.getState().sessionVersion
      setLocation(null)
      setContextMenu(null)
      setRunQuickBar(null)
      setFocusedRunNodeId(null)
      setFocusedGroupMember(null)
      canvas.current?.clearLabelSelection?.()
      const ok = await session.switchScreen(screenId, startSeq, options?.shouldContinue, options?.switchToken)
      if (session.readSessionGeneration() !== startGen || authStore.getState().sessionVersion !== startedSessionVersion) return
      if (!ok) {
        if (options?.shouldContinue && !options.shouldContinue()) return
        if (editSeqRef.current !== startSeq) {
          notify('检测到新的本地编辑，已保留当前草稿并取消切换画面。', 'info')
        } else {
          notify('画面切换失败，请检查服务端连接。', 'error')
          options?.onFailed?.()
        }
        return
      }
      postToHost('screenChanged', { screenId })
      onDone?.()
    }
    if (discardDirty) {
      void run()
      return
    }
    guardDirty(() => { void run() }, '切换画面将丢弃当前画面未保存的编辑。')
  }, [guardDirty, isScreenBusy, notify, session])

  const buildProjectScreensKey = (
    etag: string | null | undefined,
    defaultScreen: string | null | undefined,
    screens: readonly ScreenIndexEntry[] | null | undefined,
  ) => `${normalizeEtag(etag ?? '')}|${defaultScreen ?? ''}|${(screens ?? []).map((s) => s.id).join(',')}`

  // 同一轮缺失中，同一工程版本只尝试一次。保存、切屏或手动重载期间不消耗这次机会。
  const attemptDeletedScreenFallback = useCallback((request: ScreenFallback): boolean => {
    if (!isCurrentFallback(request)) return true
    if (isScreenBusy()) return false
    const { missingScreenId, fallbackId, screensKey, confirmedEditSeq } = request
    const previous = autoFallbackAttemptRef.current?.request
    if (previous?.missingScreenId === missingScreenId && previous.screensKey === screensKey) return true

    const switchToken = {}
    const { cancelScreenSwitch } = session
    const attempt = { request, cancel: () => cancelScreenSwitch(switchToken) }
    autoFallbackAttemptRef.current = attempt
    setDeletedScreenFallback(null)
    void switchScreen(fallbackId, undefined, {
      discardDirty: true,
      guardEditSeq: confirmedEditSeq,
      switchToken,
      shouldContinue: () => autoFallbackAttemptRef.current === attempt && isCurrentFallback(request),
      onFailed: () => setDeletedScreenFallback(request),
    })
    return true
  }, [isCurrentFallback, isScreenBusy, session, switchScreen])

  // 由常驻 App 处理删除，切换侧栏不会中断刷新或丢弃确认后产生的草稿。
  const deleteScreenFromExplorer = useCallback(async (
    entry: ScreenIndexEntry,
    baseEtag: string,
    force: boolean,
  ) => {
    const startedSession = authStore.getState().sessionVersion
    const startedGen = session.readSessionGeneration()
    const isCurrent = () => {
      const live = authStore.getState()
      return live.sessionVersion === startedSession && session.readSessionGeneration() === startedGen &&
        !loggingOutRef.current && hasEditRole(live) && session.readProject()?.mode === 'dev'
    }
    if (!canEdit || auth.sessionVersion !== startedSession || !isCurrent()) return
    const confirmedActiveId = session.readScreenVersions().screenId
    const confirmedEditSeq = editSeqRef.current
    const deletion: ScreenDeletion = { screenId: entry.id, state: 'requested' }
    deletionsRef.current.add(deletion)
    let deleted
    try {
      deleted = await apiClient.deleteScreen(entry.id, baseEtag, { force })
      if (!isCurrent()) return
      // 刷新会同步作废所有更早发出的工程读取。此后再看到该编号，就能确认画面已恢复。
      if (deletion.state === 'requested') deletion.state = 'missing'
      await session.refreshProject({ shouldContinue: isCurrent })
      if (!isCurrent()) return
    } catch (cause) {
      if (isCurrent()) throw cause
      return
    } finally {
      deletionsRef.current.delete(deletion)
    }
    void diagnostics.refresh()
    if (workspaceManagerAvailable) void refreshWorkspaces()
    notify(`已删除「${entry.title}」`, 'success')

    const liveScreenId = session.readScreenVersions().screenId
    if (deletion.state === 'restored' || (liveScreenId !== entry.id && session.readLoadingScreenId() !== entry.id)) return
    const latest = session.readProject()
    const source = latest && !latest.project.screens.some((s) => s.id === entry.id) ? latest : deleted
    const fallbackId = source.project.defaultScreen
    if (!fallbackId || fallbackId === entry.id) return

    const editedAfterConfirm = liveScreenId === entry.id && (
      confirmedActiveId === entry.id
        ? editSeqRef.current !== confirmedEditSeq
        : (readEdits().dirty || session.retainedDraft)
    )
    if (editedAfterConfirm) {
      notify('当前画面在删除确认后产生了新的本地修改，已保留草稿。', 'warn')
      return
    }
    const request = {
      sessionVersion: startedSession,
      sessionGeneration: startedGen,
      missingScreenId: entry.id,
      fallbackId,
      screensKey: buildProjectScreensKey(source.projectEtag, fallbackId, source.project.screens),
      confirmedEditSeq: confirmedActiveId === entry.id ? confirmedEditSeq : editSeqRef.current,
    }
    if (!attemptDeletedScreenFallback(request)) setPendingDeleteFallback(request)
  }, [attemptDeletedScreenFallback, auth.sessionVersion, canEdit, diagnostics, notify, readEdits, refreshWorkspaces, session, workspaceManagerAvailable])

  useEffect(() => {
    if (!project || !screen || !projectReadyForRealtime) {
      if (pendingDeleteFallback) setPendingDeleteFallback(null)
      return
    }
    // 不能用已被更新的渲染结果启动新请求，尤其是刚恢复后又缺失同一编号时。
    if (session.projectAcceptSeq !== session.readProjectAcceptSeq() ||
        screen.id !== session.readScreenVersions().screenId || saving || session.screenBusy || isScreenBusy()) return
    const pending = pendingDeleteFallback?.missingScreenId === screen.id && isCurrentFallback(pendingDeleteFallback)
      ? pendingDeleteFallback : null
    if (pendingDeleteFallback && !pending) setPendingDeleteFallback(null)

    if (pending) {
      setPendingDeleteFallback(null)
      if (editSeqRef.current !== pending.confirmedEditSeq) {
        notify('当前画面在删除确认后产生了新的本地修改，已保留草稿。', 'warn')
        return
      }
    }
    if (project.project.screens.some((s) => s.id === screen.id && (!params.display || (s.kind ?? 'screen') !== 'popup'))) {
      // 删除成功但目录刷新失败，当前项目仍是旧目录。采用 DELETE 返回的默认画面。
      if (pending) attemptDeletedScreenFallback(pending)
      return
    }
    if (params.display) {
      session.markActiveScreenMissing(screen.id)
      return
    }
    if (!pending && (readEdits().dirty || session.retainedDraft)) return
    const fallbackId = project.project.defaultScreen
    if (!fallbackId || fallbackId === screen.id) return
    attemptDeletedScreenFallback({
      sessionVersion: pending?.sessionVersion ?? projectSessionVersionRef.current,
      sessionGeneration: pending?.sessionGeneration ?? session.readSessionGeneration(),
      missingScreenId: screen.id,
      fallbackId,
      screensKey: buildProjectScreensKey(project.projectEtag, fallbackId, project.project.screens),
      confirmedEditSeq: pending?.confirmedEditSeq ?? editSeqRef.current,
    })
  }, [attemptDeletedScreenFallback, isCurrentFallback, isScreenBusy, notify, pendingDeleteFallback, project,
    projectReadyForRealtime, readEdits, saving, screen, session])

  useEffect(() => {
    setTrace(null)
    setLocation(null)
    setAnalysis(null)
    if (!projectReadyForRealtime) return
    const show = (event: Event) => {
      const alarm = (event as CustomEvent<{ alarm?: AlarmEvent }>).detail?.alarm
      if (!alarm || !Number.isSafeInteger(alarm.id) || alarm.id < 1 || typeof alarm.tagId !== 'string' ||
          !Number.isFinite(alarm.raisedAtMs)) return
      setTrendTarget(null)
      setAnalysis(null)
      setTrace(alarm)
    }
    window.addEventListener('hmi:trace-alarm', show)
    return () => window.removeEventListener('hmi:trace-alarm', show)
  }, [auth.sessionVersion, projectReadyForRealtime, editing])

  useEffect(() => {
    if (!location) return
    const timer = setTimeout(() => setLocation(null), 9000)
    return () => clearTimeout(timer)
  }, [location])

  const onLocationMiss = useCallback(() => {
    setLocation(null)
    notify('关联控件已发生变化，请重新查询报警位置。', 'warn')
  }, [notify])

  const locateAlarm = (where: AlarmLocation) => {
    if (editing || dirty || saving || session.switching || !trace || where.tagId !== trace.tagId) return
    const entry = project?.project.screens.find(item => item.id === where.screenId)
    if (!entry) { onLocationMiss(); return }
    setTrace(null)
    setAlarmDrawerOpen(false)
    setRunQuickBar(null)
    setFaceplate(null)
    setSimulatorOpen(false)
    setAuditDrawerOpen(false)
    if (entry.kind === 'popup') setPopupScreenId(entry.id)
    else {
      setPopupScreenId(null)
      void switchScreen(entry.id)
    }
    setLocation(where)
  }

  // nav-button 只负责派发事件：先校验目标存在，再复用既有 switchScreen 的
  // 保存中、脏草稿确认与只读校验，未知目标静默忽略。
  useEffect(() => {
    const onNavigate = (event: Event) => {
      if (editing || tagManagerLifetime.current) return
      const screenId = navScreenId(project?.project.screens, (event as CustomEvent<{ screenId?: unknown }>).detail?.screenId, 'screen')
      if (screenId === null) return
      void switchScreen(screenId)
    }
    window.addEventListener('hmi:navigate', onNavigate)
    return () => window.removeEventListener('hmi:navigate', onNavigate)
  }, [editing, project, switchScreen])

  // Phase 12：业务弹窗打开事件（仅运行态响应，校验目标画面存在）。
  useEffect(() => {
    const onOpenPopup = (event: Event) => {
      if (editing || tagManagerLifetime.current) return
      const targetId = navScreenId(project?.project.screens, (event as CustomEvent<{ screenId?: unknown }>).detail?.screenId, 'popup')
      if (targetId === null) return
      setRunQuickBar(null)
      setPopupScreenId(targetId)
    }
    window.addEventListener('hmi:open-popup', onOpenPopup)
    return () => window.removeEventListener('hmi:open-popup', onOpenPopup)
  }, [editing, project])

  useEffect(() => {
    if (editing || !projectReadyForRealtime) return
    const show = (e: Event) => {
      const detail = (e as CustomEvent<NonNullable<typeof analysis>>).detail
      if (!Array.isArray(detail?.ids)) return
      const ids = [...new Set(detail.ids.filter((v): v is string => typeof v === 'string' && !!v.trim()))].slice(0, 8)
      const minutes = detail.minutes ?? 5
      setTrendTarget(null)
      const r = detail.range
      const range = r && Number.isSafeInteger(r.fromMs) && Number.isSafeInteger(r.toMs) &&
        r.fromMs >= 0 && r.toMs > r.fromMs && r.toMs <= 253402300799999 ? r : undefined
      setAnalysis({ ids, range, minutes: Number.isFinite(minutes) ? Math.min(Date.now() / 60000, Math.max(1, minutes)) : 5 })
    }
    window.addEventListener('hmi:analyze-trend', show)
    return () => window.removeEventListener('hmi:analyze-trend', show)
  }, [editing, projectReadyForRealtime])

  // Phase 12：遥测卡片/表格/柱状图点击打开趋势图（保留共享通道门控绑定）。
  useEffect(() => {
    const onOpenTrend = (event: Event) => {
      if (editing) return
      const detail = (event as CustomEvent<{ tagId?: unknown; gate?: unknown }>).detail
      const raw = detail?.tagId
      if (typeof raw !== 'string' || !raw.trim()) return
      const tagId = raw
      const def = session.tagsMap.get(tagId)
      let gate: ChannelGateSpec | undefined
      if (detail?.gate && typeof detail.gate === 'object') {
        const g = detail.gate as Record<string, unknown>
        const nextGate: ChannelGateSpec = {
          ...(typeof g.activeGateTag === 'string' && g.activeGateTag.trim() ? { activeGateTag: g.activeGateTag } : {}),
          ...(typeof g.conflictTag === 'string' && g.conflictTag.trim() ? { conflictTag: g.conflictTag } : {}),
          ...(typeof g.exclusivePeerTag === 'string' && g.exclusivePeerTag.trim() ? { exclusivePeerTag: g.exclusivePeerTag } : {}),
          ...(typeof g.inactiveText === 'string' ? { inactiveText: g.inactiveText } : {}),
          ...(typeof g.conflictText === 'string' ? { conflictText: g.conflictText } : {}),
        }
        if (nextGate.activeGateTag || nextGate.conflictTag || nextGate.exclusivePeerTag) {
          gate = nextGate
        }
      }
      setTrendTarget({ tagId, label: def?.name || tagId, ...(gate ? { gate } : {}) })
    }
    window.addEventListener('hmi:open-trend', onOpenTrend)
    return () => window.removeEventListener('hmi:open-trend', onOpenTrend)
  }, [editing, session.tagsMap])

  useEffect(() => {
    if (!canEdit) {
      setAssetModal(null)
    }
  }, [canEdit])

  const navigateWorkspace = useCallback((target: WorkspaceNavigationTarget) => {
    if (saving) {
      notify('画面正在保存，请稍候再切换工程。', 'warn')
      return
    }
    guardDirty(() => {
      setOnboardingForcedMode('closed')
      navigateToWorkspacePage(target)
    }, '切换工程或版本将重新加载页面，未保存的画面修改将丢失。')
  }, [guardDirty, notify, saving])

  const performSave = useCallback(async (force: boolean): Promise<'saved' | 'kept_draft' | 'failed'> => {
    if (!screen || canvasBaseline.current !== screen || !editing || !hasEditRole(authStore.getState())) return 'failed'
    setContextMenu(null)
    const handle = canvas.current
    if (handle?.flushLabelEditor?.() === false) return 'failed'
    const exported = handle?.exportScreen() ?? screen
    const anchor = session.beginSave(editSeqRef.current)
    if (!anchor) return 'failed'
    const saveToken = session.currentSaveToken()
    const startGen = session.readSessionGeneration()
    const mySaveSeq = ++saveOpSeqRef.current
    const merged = applyScreenMeta({ ...exported, revision: anchor.revision }, metaRef.current)
    // AI 应用后的首次保存标注来源：服务端据此把审计动作记为 `ai.apply`。
    const aiTxId = handle?.getUnsavedAiTxId() ?? 0
    const action = aiTxId ? 'ai.apply' : undefined
    setSaving(true)
    let version: ScreenVersion | undefined
    let keptDraft = false
    let stale = false
    try {
      version = await apiClient.saveScreen(merged, anchor.etag, { force, action })
      if (session.readSessionGeneration() !== startGen || !session.isSaveActive(saveToken)) {
        stale = true
        return 'failed'
      }
    } catch (cause) {
      if (session.readSessionGeneration() !== startGen || !session.isSaveActive(saveToken)) {
        stale = true
        return 'failed'
      }
      if (cause instanceof ScreenConflictError) {
        if (hasEditRole(authStore.getState())) {
          setConflict(toConflictSummary(cause, merged))
        }
        return 'failed'
      }
      notify(`保存失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      if (!stale && session.readSessionGeneration() === startGen && session.isSaveActive(saveToken)) {
        keptDraft = session.endSave(version, saveToken)
      } else {
        session.endSave(undefined, saveToken)
      }
      if (saveOpSeqRef.current === mySaveSeq) setSaving(false)
    }
    if (stale) return 'failed'
    if (version) {
      setConflict(null)
      if (keptDraft && aiTxId && canvasBaseline.current === screen) handle?.markAiChangesSaved(aiTxId)
      notify(keptDraft
        ? '已保存上一版本，保存期间的新修改已保留在草稿中'
        : `画面已保存 · rev ${version.screen.revision}`, 'success')
      void diagnostics.refresh()
      return keptDraft ? 'kept_draft' : 'saved'
    }
    return 'failed'
  }, [diagnostics, editing, notify, screen, session])

  const toggleEdit = useCallback(() => {
    if (saving || session.switching) return
    if (editing) {
      const exit = () => {
        setMode('run')
        resetEditor()
      }
      if (!readEdits().dirty && !session.retainedDraft) {
        exit()
        return
      }
      setConfirmRequest({
        title: '存在未保存修改',
        message: '退出编辑前要保存当前画面的修改吗？',
        cancelLabel: '继续编辑',
        confirmLabel: '放弃修改',
        tone: 'danger',
        onConfirm: () => {
          if (!session.retainedDraft) return exit()
          // 保存期间发生过新修改，丢弃草稿时须读取已保存的磁盘版本。
          void session.reloadScreen().then((ok) => {
            if (ok) setMode('run')
            else notify('重新加载磁盘版本失败。', 'error')
          })
        },
        primaryAction: {
          label: '保存并退出编辑',
          onAction: async () => {
            if (await performSave(false) === 'saved') exit()
          },
        },
      })
      return
    }
    if (!canEdit) {
      notify('当前运行模式不允许编辑画面。', 'warn')
      return
    }
    setAiOpen(false)
    setRightPanel('props')
    setLibraryTab('widgets')
    setMode('edit')
    setFaceplate(null)
    setPopupScreenId(null)
    setContextMenu(null)
    setRunQuickBar(null)
    setFocusedRunNodeId(null)
    setFocusedGroupMember(null)
    const liveDraft = canvas.current?.exportScreen() ?? screen ?? null
    setDraft(liveDraft)
    setDraftScreen(liveDraft)
  }, [canEdit, editing, notify, performSave, readEdits, resetEditor, saving, screen, session])

  const pickable = editing && aiAvailable && rightPanel === 'ai'
  const pickingElements = pickable && picking

  useLayoutEffect(() => {
    setPicking(false)
    setAiPickedNodeIds([])
  }, [aiDraftScope])

  useLayoutEffect(() => {
    if (!draft) return
    setAiPickedNodeIds((ids) => {
      if (!ids.length) return ids
      const live = new Set(draft.nodes.map(({ id }) => id))
      const valid = ids.filter((id) => live.has(id))
      return valid.length === ids.length ? ids : valid
    })
  }, [draft])

  useEffect(() => {
    if (!picking) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (isOpenSelectTarget(event.target)) return
      // 弹窗（设置、确认等）优先消费 Esc；拾取只处理没有弹窗的场景。
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], .hmi-ai-model__panel')) return
      event.preventDefault()
      setPicking(false)
    }
    const options = { capture: true }
    window.addEventListener('keydown', onKey, options)
    return () => window.removeEventListener('keydown', onKey, options)
  }, [picking])

  const toggleAiPickNode = useCallback((nodeId: string) => {
    if (!pickingElements) return
    setAiPickedNodeIds((ids) => ids.includes(nodeId) ? ids.filter((id) => id !== nodeId) : [...ids, nodeId])
  }, [pickingElements])

  const save = useCallback(() => { void performSave(false) }, [performSave])

  const openBatchClone = useCallback(() => {
    const currentAuth = authStore.getState()
    const handle = canvas.current
    if (
      !editing || !canEdit || pickingElements || saving || session.switching ||
      loggingOutRef.current || !screen || !handle || canvasBaseline.current !== screen ||
      currentAuth.sessionVersion !== auth.sessionVersion || !hasEditRole(currentAuth) ||
      tagManagerLifetime.current || confirmRequest
    ) return
    if (editorState.selectedLabelKey) {
      notify('请先退出标签选中状态，再使用批量复制。', 'warn')
      return
    }
    if (handle.flushLabelEditor?.() === false) return
    const selectedIds = editorState.selectedNodeIds?.length
      ? [...editorState.selectedNodeIds]
      : editorState.selectedNodeId ? [editorState.selectedNodeId] : []
    if (selectedIds.length === 0) {
      notify('请先在画布中选中 1 个及以上源设备或组合作为模板。', 'warn')
      return
    }
    const live = handle.exportScreen()
    if (live.id !== screen.id) return
    const effectiveCanvas = applyScreenMeta(live, metaRef.current).canvas
    setContextMenu(null)
    setBatchCloneAnchor({
      screenId: screen.id,
      baseline: screen,
      snapshot: live,
      canvasSize: { width: effectiveCanvas.width, height: effectiveCanvas.height },
      selectedNodeIds: selectedIds,
      editSeq: editSeqRef.current,
      observedScreenEtag: session.readScreenVersions().observedEtag,
      tagsCatalogVersion: normalizeEtag(session.readTagsEtag() ?? ''),
      sessionVersion: currentAuth.sessionVersion,
    })
  }, [
    auth.sessionVersion, canEdit, confirmRequest, editing, editorState.selectedLabelKey,
    editorState.selectedNodeId, editorState.selectedNodeIds, notify, pickingElements,
    saving, screen, session,
  ])

  useEffect(() => {
    if (!batchCloneAnchor) return
    if (
      !editing || !canEdit || pickingElements || saving || session.switching ||
      !screen || screen.id !== batchCloneAnchor.screenId ||
      canvasBaseline.current !== batchCloneAnchor.baseline ||
      auth.sessionVersion !== batchCloneAnchor.sessionVersion
    ) {
      setBatchCloneAnchor(null)
    }
  }, [auth.sessionVersion, batchCloneAnchor, canEdit, editing, pickingElements, saving, screen, session.switching])

  const applyBatchClone = useCallback((options: BatchCloneOptions) => {
    if (!batchCloneAnchor) return
    const currentAuth = authStore.getState()
    const handle = canvas.current
    const currentVersions = session.readScreenVersions()
    const currentTagsVersion = normalizeEtag(session.readTagsEtag() ?? '')
    const stale =
      !editing || !canEdit || pickingElements || saving || session.switching ||
      loggingOutRef.current || !screen || !handle ||
      canvasBaseline.current !== batchCloneAnchor.baseline ||
      screen.id !== batchCloneAnchor.screenId ||
      currentVersions.screenId !== batchCloneAnchor.screenId ||
      currentVersions.observedEtag !== batchCloneAnchor.observedScreenEtag ||
      currentTagsVersion !== batchCloneAnchor.tagsCatalogVersion ||
      editSeqRef.current !== batchCloneAnchor.editSeq ||
      currentAuth.sessionVersion !== batchCloneAnchor.sessionVersion ||
      !hasEditRole(currentAuth)
    if (stale) {
      setBatchCloneAnchor(null)
      notify('画布草稿、选区、点表或登录状态已变化，已取消本次批量复制；请重新打开预览。', 'warn')
      return
    }
    const live = handle.exportScreen()
    if (live.id !== batchCloneAnchor.screenId) {
      setBatchCloneAnchor(null)
      notify('当前画面已变化，请重新打开批量复制。', 'warn')
      return
    }
    const effectiveCanvas = applyScreenMeta(live, metaRef.current).canvas
    const plan = planBatchClone(
      live,
      batchCloneAnchor.selectedNodeIds,
      session.tagsMap,
      options,
      { canvasSize: { width: effectiveCanvas.width, height: effectiveCanvas.height } },
    )
    if (!plan.canApply) {
      notify('批量复制校验未通过，请先修复缺失变量、类型/权限不符或未改写的写入/联锁目标。', 'warn')
      return
    }
    const prevAiTxId = handle.getUnsavedAiTxId()
    const result = handle.applyScreenSnapshot(plan.nextScreen, {
      prevMeta: metaRef.current,
      nextMeta: metaRef.current,
    })
    if (!result) {
      notify('画布尚未就绪，无法应用批量复制，请稍后重试。', 'warn')
      return
    }
    // 批量复制属于人工画布编辑，避免把原本无 AI 变更的草稿误标为 ai.apply 审计来源。
    const afterAiTxId = handle.getUnsavedAiTxId()
    if (prevAiTxId === 0 && afterAiTxId > 0) {
      handle.markAiChangesSaved(afterAiTxId)
    }
    const applied = handle.exportScreen()
    setDraft(applied)
    setDraftScreen(applied)
    setBatchCloneAnchor(null)
    notify(
      `已批量复制 ${plan.copies.length} 组设备（新增 ${plan.addedNodes.length} 个控件` +
      `${plan.addedEdges.length > 0 ? `、${plan.addedEdges.length} 条内部连线` : ''}），` +
      '可按 Ctrl+Z 一次撤销；满意后请手动保存',
      'success',
    )
  }, [batchCloneAnchor, canEdit, editing, notify, pickingElements, saving, screen, session])

  const runCanvasEdit = useCallback((edit: (handle: HmiCanvasHandle) => string | void) => {
    const current = authStore.getState()
    if (!editing || pickingElements || current.sessionVersion !== auth.sessionVersion || !hasEditRole(current) ||
      !canvas.current || canvasBaseline.current !== screen || tagManagerLifetime.current || confirmRequest ||
      document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], .hmi-ai-model__panel')) return
    const warning = edit(canvas.current)
    if (warning) notify(warning, 'warn')
  }, [auth.sessionVersion, confirmRequest, editing, notify, pickingElements, screen])

  const runCanvasCommand = useCallback((command: CanvasCommand) => {
    runCanvasEdit((handle) => handle.runCommand(command))
  }, [runCanvasEdit])

  const handleCanvasCommand = useCallback((command: CanvasCommand) => {
    setContextMenu(null)
    runCanvasCommand(command)
  }, [runCanvasCommand])

  const toggleGrid = useCallback(() => {
    setGridVisible(canvas.current?.toggleGrid() ?? false)
  }, [])

  const toggleSnap = useCallback(() => {
    setSnapEnabled(canvas.current?.toggleSnap() ?? false)
  }, [])

  const toggleContextLock = useCallback((locked: boolean) => {
    const nodeIds = contextMenu?.kind === 'node'
      ? [contextMenu.nodeId]
      : contextMenu?.kind === 'selection' ? contextMenu.nodeIds : []
    if (!nodeIds.length) return
    // 选中节点（含多选/组合）在同一事务内批量加锁或解锁，只产生一个撤销步。
    runCanvasEdit((handle) => handle.batchEdit({ locked }))
  }, [contextMenu, runCanvasEdit])

  const batchEdit = useCallback((patch: CanvasBatchPatch) => {
    runCanvasEdit((handle) => handle.batchEdit(patch))
  }, [runCanvasEdit])

  const addVariable = useCallback((tagId: string, client?: Point) => {
    runCanvasEdit((handle) => handle.addVariable(tagId, client))
  }, [runCanvasEdit])

  // A reload notice can arrive before the corresponding saved catalog. Remember
  // the version that accompanied the map, not the version of a pending read.
  const { tagsMap, readTagsEtag, observedScreenEtag } = session
  const catalogVersion = useMemo(() => normalizeEtag(session.tagsEtag ?? ''), [tagsMap])
  const beginVariableDrag = useCallback((tagId: string): VariableDrag | undefined => {
    let drag: VariableDrag | undefined
    runCanvasEdit((source) => {
      const seq = editSeqRef.current
      const current = (handle: HmiCanvasHandle) => handle === source && editSeqRef.current === seq &&
        !loggingOutRef.current && catalogVersion === normalizeEtag(readTagsEtag() ?? '') &&
        observedScreenEtag === readScreenVersions().observedEtag
      if (!current(source) || !tagsMap.has(tagId)) return staleDrop
      drag = {
        inspect(client) {
          let plan: VariableDropPlan | undefined
          runCanvasEdit((handle) => {
            plan = current(handle) ? handle.variableDropAt(tagId, client) : { tone: 'reject', message: staleDrop }
          })
          return plan
        },
        bind(target, key) {
          runCanvasEdit((handle) => {
            if (!current(handle) || target.tag.id !== tagId) return staleDrop
            const result = handle.bindVariable(target, key)
            if (!result?.ok) return result?.message ?? staleDrop
            changeRightPanel('props')
            notify(result.message, 'success')
          })
        },
      }
    })
    return drag
  }, [runCanvasEdit, catalogVersion, tagsMap, readTagsEtag, observedScreenEtag, readScreenVersions, changeRightPanel, notify])

  const reloadFromDisk = useCallback(async () => {
    const ok = await session.reloadScreen()
    if (!ok) {
      notify('重新加载磁盘版本失败。', 'error')
      return
    }
    notify('已重新加载磁盘版本', 'info')
  }, [notify, session])

  useEffect(() => {
    if (!editing || pickingElements) setShortcutHelpOpen(false)
  }, [editing, pickingElements])

  useEffect(() => {
    if (!editing) return
    const onKey = (event: KeyboardEvent) => {
      const command = editorShortcut(event)
      if (!command || (command === 'clear' && (pickingElements || canvasHost.current?.hasAttribute('data-hmi-variable-drag')))) return
      if (tagManagerLifetime.current) {
        if (command === 'save') event.preventDefault()
        return
      }
      if (
        confirmRequest || shortcutHelpOpen || batchCloneAnchor || equipmentOpen || onboardingOpen || assetModal ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], .hmi-ai-model__panel, [role="menu"]')
      ) return
      event.preventDefault()
      if (command === 'save') {
        save()
        return
      }
      if (pickingElements) return
      if (command === 'undo') runCanvasEdit((handle) => handle.undo())
      else if (command === 'redo') runCanvasEdit((handle) => handle.redo())
      else if (command === 'zoomToFit') {
        if (!event.repeat) runCanvasEdit((handle) => { handle.zoomToFit() })
      } else if (command === 'batchClone') {
        if (!event.repeat && (editorState.selectedNodeId || (editorState.selectedNodeIds?.length ?? 0) > 0)) {
          openBatchClone()
        }
      } else if (command === 'shortcutHelp') {
        if (!event.repeat) setShortcutHelpOpen(true)
      } else if (!event.repeat) runCanvasCommand(command)
    }
    const options = { capture: true }
    window.addEventListener('keydown', onKey, options)
    return () => window.removeEventListener('keydown', onKey, options)
  }, [
    assetModal, batchCloneAnchor, confirmRequest, editing, editorState.selectedNodeId, editorState.selectedNodeIds,
    onboardingOpen, openBatchClone, pickingElements, runCanvasCommand, runCanvasEdit, save, equipmentOpen, shortcutHelpOpen,
  ])

  const addWidget = useCallback((widgetId: string, clientPoint?: Point) => {
    const manifest = getWidgetManifest(widgetId)
    if (!manifest) {
      notify(`控件「${widgetId}」未注册，无法添加。`, 'error')
      return
    }
    const offset = { x: manifest.defaultSize.width / 2, y: manifest.defaultSize.height / 2 }
    const point = clientPoint
      ? canvas.current?.clientToCanvas(clientPoint)
      : undefined
    const position = point ? { x: point.x - offset.x, y: point.y - offset.y } : undefined
    const nodeId = canvas.current?.addNode(widgetId, position)
    if (!nodeId) notify('添加失败：画布未处于编辑态。', 'error')
  }, [notify])

  const updateNode = useCallback((patch: Parameters<HmiCanvasHandle['updateNode']>[1]) => {
    const nodeId = editorState.selectedNodeId
    if (!nodeId) return
    canvas.current?.updateNode(nodeId, patch)
    // 检查器表单是受控的，必须立刻回读画布，否则输入值会被旧快照弹回。
    refreshDraft()
  }, [editorState.selectedNodeId, refreshDraft])

  const updateEdge = useCallback((patch: Parameters<HmiCanvasHandle['updateEdge']>[1]) => {
    const edgeId = editorState.selectedEdgeId
    if (!edgeId) return
    canvas.current?.updateEdge(edgeId, patch)
    refreshDraft()
  }, [editorState.selectedEdgeId, refreshDraft])

  const bindTag = useCallback((slotKey: string, tagId: string | null) => {
    // 以画布当前快照为准，避免依赖可能滞后的检查器草稿。
    const live = canvas.current?.exportScreen() ?? draft
    const node = live?.nodes.find(({ id }) => id === editorState.selectedNodeId)
    if (!node) return
    const tagBindings = { ...node.tagBindings }
    if (tagId) tagBindings[slotKey] = tagId
    else delete tagBindings[slotKey]
    canvas.current?.updateNode(node.id, { tagBindings })
    refreshDraft()
  }, [draft, editorState.selectedNodeId, refreshDraft])

  const swapWidget = useCallback((widgetId: string) => {
    const nodeId = editorState.selectedNodeId
    if (!nodeId) return undefined
    const result = canvas.current?.swapNodeWidget(nodeId, widgetId)
    refreshDraft()
    return result
  }, [editorState.selectedNodeId, refreshDraft])

  const openFaceplate = useCallback((faceplateId: string, nodeId: string) => {
    setRunQuickBar(null)
    setFaceplate({ faceplateId, nodeId })
    const node = draft?.nodes.find(({ id }) => id === nodeId)
    postToHost('tagSelected', {
      screenId: screen?.id,
      nodeId,
      faceplateId,
      widgetId: node?.widgetId,
      tagBindings: node?.tagBindings ?? {},
    })
  }, [draft, screen?.id])

  const closeFaceplate = useCallback(() => setFaceplate(null), [])

  /* ---------- Phase 2A · 认证、报警与审计操作 ---------- */

  const toggleEditWithAuth = useCallback(() => {
    if (!devMode) {
      notify('当前运行模式不允许编辑画面。', 'warn')
      return
    }
    if (!roleAllows(auth.user?.role, 'engineer')) {
      notify('编辑画面需要工程师及以上账号，请先登录。', 'warn')
      openLogin('编辑画面需要工程师（engineer）或管理员（admin）账号。')
      return
    }
    toggleEdit()
  }, [auth.user?.role, devMode, notify, openLogin, toggleEdit])

  const toggleSimulatorWithAuth = useCallback(() => {
    if (!simulatorAvailable) {
      if (devMode && !roleAllows(auth.user?.role, 'engineer')) {
        notify('仿真面板需要工程师及以上账号，请先登录。', 'warn')
        openLogin('仿真写入与微波动需要工程师（engineer）或管理员（admin）账号。')
      }
      return
    }
    setAlarmDrawerOpen(false)
    setAuditDrawerOpen(false)
    setAiOpen(false)
    setSimulatorOpen((open) => !open)
  }, [auth.user?.role, devMode, notify, openLogin, simulatorAvailable])

  const changeDrift = async (enabled: boolean) => {
    if (!canUseSimulation || !driftLoaded || driftPending || session.readProject()?.project.dataSourceMode !== 'simulator') return
    const seq = ++driftSeqRef.current
    setDriftPending(true)
    try {
      const result = await apiClient.setSimulatorDrift(enabled)
      if (seq !== driftSeqRef.current) return
      setDrift(result.enabled)
      setDriftCount(result.eligibleCount)
      if (result.enabled && result.eligibleCount === 0) notify('微波动已开启，当前没有可波动的变量。请检查数据源和初值。', 'warn')
    } catch (cause) {
      if (seq !== driftSeqRef.current) return
      notify(`微波动开关失败：${describeApiFailure(cause, neutralBrand)}`, 'error')
    } finally {
      if (seq === driftSeqRef.current) setDriftPending(false)
    }
  }

  const toggleMute = useCallback(() => {
    const next = alarmAudio.toggleMuted()
    setMuted(next)
    notify(next ? '告警音已静音' : '告警音已恢复', 'info')
  }, [notify])

  const ackAlarm = useCallback(async (alarm: AlarmEvent) => {
    if (effectiveReadonly) return
    if (!canAck) {
      notify('确认报警需要操作员及以上账号，请先登录。', 'warn')
      openLogin('确认报警需要操作员（operator）及以上账号。')
      return
    }
    setAckPending(true)
    try {
      await apiClient.ackAlarm(alarm.id)
      invalidateAlarmHistory()
      notify(`已确认报警 ${alarm.tagId}`, 'success')
    } catch (cause) {
      notify(`确认报警失败：${describeApiFailure(cause, neutralBrand)}`, 'error')
    } finally {
      setAckPending(false)
    }
  }, [canAck, effectiveReadonly, neutralBrand, notify, openLogin])

  const logout = useCallback(async () => {
    loggingOutRef.current = true
    closeTagManager()
    closeAiForSession()
    try {
      // 先主动断开 WS，避免服务端吊销会话瞬间发出的 1008 竞态误触「会话已失效」弹窗。
      wsClient.disconnect()
      realtimeStore.clearAlarms()
      setPopupScreenId(null)
      await authStore.logout()
      notify('已退出登录', 'info')
      if (isPersonalWorkspace) {
        const cur = authStore.getState()
        const curKey = `${cur.sessionVersion}:${cur.authenticated ? 1 : 0}:${cur.sessionExpired ? 1 : 0}:${cur.user?.id ?? ''}:${cur.user?.role ?? ''}`
        personalVerifySeqRef.current += 1
        saveOpSeqRef.current += 1
        setSaving(false)
        resetAutoFallbackState()
        setPersonalAccess({ status: 'denied', authKey: curKey })
        session.clearForAccessLoss('unauthorized')
      } else {
        const status = await session.refreshProject()
        if (status === 'ok') {
          wsClient.connect()
        } else if (status === 'error') {
          // 无法确认匿名读取权限（如退出后遭遇 503）：清除旧会话工程数据，避免退出后继续展示旧画面。
          session.clearForAccessLoss('unauthorized')
        }
      }
    } catch (cause) {
      const cur = authStore.getState()
      if (isPersonalWorkspace && (!cur.authenticated || cur.sessionExpired || !hasEditRole(cur))) {
        const curKey = `${cur.sessionVersion}:${cur.authenticated ? 1 : 0}:${cur.sessionExpired ? 1 : 0}:${cur.user?.id ?? ''}:${cur.user?.role ?? ''}`
        personalVerifySeqRef.current += 1
        setPersonalAccess({ status: 'denied', authKey: curKey })
        session.clearForAccessLoss(cur.authenticated && !cur.sessionExpired ? 'forbidden' : 'unauthorized')
      } else {
        wsClient.connect()
      }
      notify(`退出登录失败：${describeApiFailure(cause, neutralBrand)}`, 'error')
    } finally {
      loggingOutRef.current = false
    }
  }, [closeAiForSession, closeTagManager, isPersonalWorkspace, neutralBrand, notify, session])

  const onLoginSuccess = useCallback((username: string) => {
    notify(`已登录：${username}`, 'success')
    setLoginHint(null)
    if (isPersonalWorkspace) {
      // 个人工程的归属核验由常驻 authStore.subscribe 统一发起，不在此重复调用 session.retry() 形成并发干扰。
      return
    }
    if (!projectReadyForRealtime) {
      session.retry()
      return
    }
    if (session.retainedDraft && !editing) void reloadScreen()
  }, [editing, isPersonalWorkspace, notify, projectReadyForRealtime, reloadScreen, session.retainedDraft, session.retry])

  const openAudit = useCallback(() => {
    if (!canAudit) {
      notify('审计查询需要操作员及以上账号，请先登录。', 'warn')
      openLogin('审计查询需要操作员（operator）及以上账号。')
      return
    }
    setAlarmDrawerOpen(false)
    setAiOpen(false)
    setSimulatorOpen(false)
    setAuditDrawerOpen((open) => !open)
  }, [canAudit, notify, openLogin])

  const toggleAlarmDrawer = useCallback(() => {
    setAuditDrawerOpen(false)
    setSimulatorOpen(false)
    setAiOpen(false)
    setAlarmDrawerOpen((open) => !open)
  }, [])

  const resolvedDraftScreen = screen
    ? (draftScreen && draftScreen.id === screen.id ? draftScreen
      : draft && draft.id === screen.id ? draft : screen)
    : (draftScreen ?? draft)
  const equipmentUses = useMemo(() => {
    const saved = project?.equipmentUses ?? []
    if (!editing || !resolvedDraftScreen) return saved
    return [...saved.filter(entry => entry.screenId !== resolvedDraftScreen.id),
      ...screenUses(resolvedDraftScreen.id, resolvedDraftScreen.nodes)]
  }, [editing, project, resolvedDraftScreen])
  const selectedNode = useMemo(
    () => resolvedDraftScreen?.nodes.find(({ id }) => id === editorState.selectedNodeId) ?? null,
    [resolvedDraftScreen, editorState.selectedNodeId],
  )
  const selectedEdge = useMemo(
    () => resolvedDraftScreen?.edges.find(({ id }) => id === editorState.selectedEdgeId) ?? null,
    [resolvedDraftScreen, editorState.selectedEdgeId],
  )
  const selectedManifest = selectedNode ? getWidgetManifest(selectedNode.widgetId) ?? null : null
  const selectedCanvasNodes = useMemo(() => {
    const ids = editorState.selectedNodeIds
    if (!ids?.length) return []
    const nodes = (resolvedDraftScreen ?? screen)?.nodes ?? []
    const byId = new Map(nodes.map((node) => [node.id, node]))
    return ids.flatMap((id) => {
      const node = byId.get(id)
      return node ? [node] : []
    })
  }, [resolvedDraftScreen, editorState.selectedNodeIds, screen])
  const aiSelectedNodes = useMemo<AiSelectedNode[]>(() => {
    if (!editing || !draft || draft.id !== screen?.id || !aiPickedNodeIds.length) return []
    const nodes = new Map(draft.nodes.map((node) => [node.id, node]))
    return aiPickedNodeIds.flatMap((id) => {
      const node = nodes.get(id)
      if (!node) return []
      const manifest = getWidgetManifest(node.widgetId)
      const label = typeof node.props.label === 'string' ? node.props.label.trim() : ''
      const text = typeof node.props.text === 'string' ? node.props.text.trim() : ''
      const slots: AiSelectedSlot[] = Object.entries(node.tagBindings ?? {}).map(([slot, tagId]) => ({
        slot, label: manifest?.tagSlots?.[slot]?.label || slot, tagId: tagId || null,
      }))
      return [{
        id, name: label || text || manifest?.name || node.widgetId,
        widgetName: manifest?.name ?? null, screenId: draft.id, widgetId: node.widgetId,
        label: label || text || null, locked: node.locked === true, slots,
      }]
    })
  }, [aiPickedNodeIds, draft, editing, screen?.id])
  const diagnosticReport = diagnostics.loading ? null : diagnostics.report
  const currentAiBaseline = useMemo(() => {
    if (!aiAvailable || !aiVisible || !screen) return null
    const source = editing ? applyScreenMeta(draft ?? screen, meta) : screen
    return { signature: screenBaselineSignature(source), etag: session.observedScreenEtag }
  }, [aiAvailable, aiVisible, draft, editing, meta, screen, session.observedScreenEtag])
  const loginModal = !params.embed && (
    <ButtonTitleTooltips>
      <LoginModal
        open={loginOpen}
        devQuickAccounts={auth.devQuickAccounts}
        hint={loginHint}
        branding={branding}
        projectName={effectiveProjectName}
        displayMode={params.display}
        onClose={() => { setLoginOpen(false); setLoginHint(null) }}
        onSuccess={onLoginSuccess}
      />
    </ButtonTitleTooltips>
  )

  const retryBoot = useCallback(() => {
    setPersonalAuthRetryExhausted(false)
    if ((session.bootRetry || authStore.getState().unreachable) && !params.embed && !authStore.getState().authenticated) {
      void authStore.refresh()
    }
    if (isPersonalWorkspace && !params.embed) {
      const live = authStore.getState()
      const liveKey = `${live.sessionVersion}:${live.authenticated ? 1 : 0}:${live.sessionExpired ? 1 : 0}:${live.user?.id ?? ''}:${live.user?.role ?? ''}`
      if (live.ready && live.authenticated && !live.sessionExpired && hasEditRole(live)) {
        verifyPersonalWorkspace(liveKey)
        return
      }
    }
    session.retry()
  }, [isPersonalWorkspace, params.embed, session, verifyPersonalWorkspace])

  const personalNeedsLogin = isPersonalWorkspace && !params.embed && auth.ready && !auth.unreachable && (!auth.authenticated || auth.sessionExpired)
  const personalForbiddenRole = isPersonalWorkspace && !params.embed && auth.ready && auth.authenticated && !auth.sessionExpired && !hasEditRole(auth)

  if (
    params.display &&
    !session.loading &&
    !personalWorkspaceVerifying &&
    personalWorkspaceVerified &&
    !session.authRequired &&
    !session.error &&
    project &&
    !screen &&
    session.missingRequestedScreenId
  ) {
    const availableMainScreens = project.project.screens.filter((entry) => (entry.kind ?? 'screen') !== 'popup')
    return (
      <div className="hmi-app" data-mode="display">
        <TopBar
          displayMode
          branding={branding}
          deviceHealth={deviceHealth}
          deviceHealthUnavailable={deviceHealthUnavailable}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
          dataSourceMode={project.project.dataSourceMode}
          projectName={project.project.name}
          screens={project.project.screens}
          activeScreenId=""
          status={status}
          theme={theme}
          editing={false}
          canEdit={false}
          simulatorAvailable={false}
          simulatorOpen={false}
          diagnosticErrors={null}
          switching={session.switching}
          saving={false}
          auth={auth}
          unacknowledgedAlarms={unacknowledgedCount}
          urgentAlarms={hasUrgentUnack}
          muted={muted}
          alarmDrawerOpen={alarmDrawerOpen}
          auditDrawerOpen={false}
          aiAvailable={false}
          aiOpen={false}
          onToggleAi={toggleAi}
          onSelectScreen={(id) => { void switchScreen(id) }}
          onToggleTheme={() => setThemeChoice(theme === 'control-dark' ? 'engineering-light' : 'control-dark')}
          onToggleEdit={toggleEditWithAuth}
          onToggleSimulator={toggleSimulatorWithAuth}
          onOpenDiagnostics={diagnostics.show}
          onToggleAlarmDrawer={toggleAlarmDrawer}
          onToggleMute={toggleMute}
          onOpenAudit={openAudit}
          onOpenLogin={() => openLogin(null)}
          onOpenUsers={() => setUsersOpen(true)}
          onLogout={() => { void logout() }}
          lastSyncLabel={clockLabel(lastSync)}
        />
        <main className="hmi-main">
          <section className="hmi-missing-screen" role="alert" aria-label="未找到指定画面">
            <div className="hmi-missing-screen__card">
              <h1 className="hmi-missing-screen__title">
                未找到指定画面：{session.missingRequestedScreenId}
              </h1>
              <p className="hmi-missing-screen__desc">
                当前工程中不存在编号为「{session.missingRequestedScreenId}」的主画面，监控展示态不自动回退至默认画面。请选择以下可用试验台画面：
              </p>
              <div className="hmi-missing-screen__actions">
                {availableMainScreens.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    className="hmi-btn hmi-btn--primary"
                    disabled={session.switching}
                    onClick={() => { void switchScreen(entry.id) }}
                  >
                    {entry.title}
                  </button>
                ))}
              </div>
            </div>
          </section>
          {alarmDrawerOpen
            ? (
              <AlarmDrawer
                open={alarmDrawerOpen}
                activeAlarms={activeAlarms}
                canAck={canAck}
                neutralBrand={neutralBrand}
                onClose={() => setAlarmDrawerOpen(false)}
                onNotify={notify}
              />
            )
            : null}
        </main>
        {loginModal}
      </div>
    )
  }

  if (session.loading || personalWorkspaceVerifying || !personalWorkspaceVerified || session.authRequired || session.error || !project || !screen) {
    const showAuthPrompt = session.authRequired || personalNeedsLogin
    const showSwitchAccount = !showAuthPrompt && (session.errorStatus === 403 || personalForbiddenRole) && !params.embed && isPersonalWorkspace
    const rawBootErrorText = personalForbiddenRole
      ? '当前账号无权访问该工程（个人工程仅所属工程师或管理员可访问）。'
      : (session.error ?? '缺少画面数据')
    const bootErrorText = neutralBrand ? neutralizePlatformText(rawBootErrorText) : rawBootErrorText
    const reconnectText = neutralBrand
      ? `正在等待监控服务就绪（第 ${session.bootRetry} 次重试）…`
      : `正在重新连接 HMI 服务（第 ${session.bootRetry} 次）…`
    return (
      <div className="hmi-app" data-mode={params.embed ? 'embed' : params.display ? 'display' : 'run'}>
        {session.loading || personalWorkspaceVerifying
          ? <div className="hmi-boot" role="status">
              <span className="hmi-boot__spinner" aria-hidden="true" />
              {personalWorkspaceVerifying ? '正在核对个人工程权限…'
                : session.bootRetry ? reconnectText : '正在加载工程…'}
            </div>
          : (
            <div className="hmi-boot hmi-boot--error" role="alert">
              <span>
                {showAuthPrompt
                  ? (isPersonalWorkspace ? '此个人工程需要登录后才能查看。' : '此工程需要登录后才能查看。')
                  : `工程加载失败：${bootErrorText}`}
              </span>
              <div className="hmi-boot__actions">
                {showAuthPrompt && !params.embed && (
                  <button type="button" className="hmi-btn hmi-btn--primary" onClick={() => openLogin()}>立即登录</button>
                )}
                {showSwitchAccount && (
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--primary"
                    onClick={() => openLogin('请切换为该个人工程所属的工程师或管理员账号。')}
                  >
                    切换账号登录
                  </button>
                )}
                {workspaceScope.kind !== 'root' && !params.embed && (
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--outline"
                    onClick={() => navigateToWorkspacePage({ kind: 'root' })}
                  >
                    返回默认工程
                  </button>
                )}
                {workspaceScope.kind !== 'invalid' && (
                  <button type="button" className="hmi-btn" onClick={retryBoot}>重试</button>
                )}
              </div>
            </div>
          )}
        {loginModal}
      </div>
    )
  }

  // 受控真机与发布版只读门控：发布快照强制只读禁写，live 工程默认只读，FaceplateHost/RunQuickActionBar/PopupScreenHost 共用同一判定。
  const requireVersionContext = project.project.dataSourceMode === 'live'
  const writeReadonly = effectiveReadonly || isPublishedVersion || session.reconnectUnverified || session.sourceModeMismatch ||
    (isPersonalWorkspace && project.project.dataSourceMode !== 'simulator') ||
    (requireVersionContext && project.liveControlEnabled !== true)
  // Phase 11 防过期版本凭据：去除 HTTP ETag 首尾可选引号，与后端原样 ETag 对齐。
  const stripOuterQuotes = (etag: string | null | undefined): string | null => {
    if (typeof etag !== 'string') return null
    const trimmed = etag.trim()
    if (!trimmed) return null
    return trimmed.replace(/^"|"$/g, '')
  }
  // 优先使用会话已观察到的版本凭据：WS 新版本通知会先推进它以立即阻断旧版本写入，
  // 点表本体随后由同一 GET 与版标一起发布。
  const currentTagsEtag = stripOuterQuotes(session.tagsEtag) ?? stripOuterQuotes(session.tags?.tagsEtag)
  const currentScreenRevision = screen.revision ?? session.revision

  const projectDefaultTheme = asBuiltInTheme(project.project.defaultTheme) ?? 'engineering-light'
  const currentMainScreen = project.project.screens.find(entry => entry.id === screen.id && entry.kind !== 'popup')
  const projectRequestGuard = (scope: { saving: boolean }) => {
    const startedGeneration = session.readSessionGeneration()
    return () => {
      const live = authStore.getState()
      const location = readCurrentWorkspaceLocation()
      const sameWorkspace = location.kind === 'root'
        ? workspaceScope.kind === 'root'
        : location.kind === 'workspace' && location.workspaceId === currentWorkspaceId && location.versionId === currentVersionId
      return projectConfigScope.current === scope && sameWorkspace && !loggingOutRef.current &&
        personalAuthIdentity(live) === currentPersonalAuthKey && session.readSessionGeneration() === startedGeneration &&
        (!canEdit || (hasEditRole(live) && session.readProject()?.mode === 'dev'))
    }
  }

  const refreshExplorerProject = async () => {
    const scope = projectConfigScope.current
    if (!scope) return
    const isCurrent = projectRequestGuard(scope)
    if (!isCurrent()) return
    // 采用工程后由监听 project 的副作用刷新诊断，旧请求不再单独发起诊断。
    await session.refreshProject({ shouldContinue: isCurrent })
  }

  const saveProjectConfig = async (
    next: ProjectJson,
    message: string,
    baseEtag = project.projectEtag,
    onThemeSaved = () => setThemeChoice(null),
  ): Promise<boolean> => {
    const scope = projectConfigScope.current
    if (!canEdit || !scope || scope.saving) return false
    const isCurrent = projectRequestGuard(scope)
    if (!isCurrent()) return false
    scope.saving = true
    setProjectConfigSaving(true)
    try {
      if (!baseEtag || baseEtag !== session.readProject()?.projectEtag) {
        notify('工程版本冲突，正在重新读取，请核对后重试。', 'warn')
        await session.refreshProject({ shouldContinue: isCurrent })
        return false
      }
      const saved = next.dataSourceMode !== project.project.dataSourceMode
        ? await apiClient.saveProject(next, baseEtag, undefined, session.tagsEtag ?? undefined)
        : await apiClient.saveProject(next, baseEtag)
      if (!isCurrent()) return false
      const result = await session.refreshProject({ shouldContinue: isCurrent })
      if (!isCurrent()) return false
      if (result === 'error' || result === 'unauthorized') {
        notify('工程已保存，但读取最新配置失败，请刷新后核对。', 'warn')
        return false
      }
      if (result === 'stale') {
        // 另一轮读取可能已经采用了结果，也可能只使本次读取失效。
        const latest = session.readProject()
        const changed = (['defaultTheme', 'defaultScreen', 'name', 'dataSourceMode'] as const).filter(key => next[key] !== project.project[key])
        const synced = changed.length > 0
          ? changed.every(key => latest?.project[key] === next[key])
          : !!latest?.projectEtag && sameEtag(latest.projectEtag, saved.projectEtag)
        if (!synced) {
          notify('已提交保存，但工程目录尚未同步最新状态，请稍后刷新核对。', 'warn')
          return false
        }
      }
      // 新工程被采用后，监听 project 的副作用会统一刷新诊断。
      if (workspaceManagerAvailable) void refreshWorkspaces()
      if (next.defaultTheme !== project.project.defaultTheme) onThemeSaved()
      notify(message, 'success')
      return true
    } catch (cause) {
      if (!isCurrent()) return false
      if (cause instanceof HmiApiError && cause.status === 409) {
        notify('工程版本冲突，请核对最新配置后重试。', 'warn')
        if (next.dataSourceMode !== project.project.dataSourceMode) void session.refreshTags()
        await session.refreshProject({ shouldContinue: isCurrent })
      } else {
        notify(`保存工程配置失败：${describeApiFailure(cause, neutralBrand)}`, 'error')
      }
      return false
    } finally {
      if (projectConfigScope.current === scope) {
        scope.saving = false
        setProjectConfigSaving(false)
      }
    }
  }

  const activeFieldDevices = session.tags?.devices.filter(d => d.protocol !== 'simulator' && d.enabled) ?? []
  const sourceBusy = saving || status !== 'connected' || projectConfigSaving || session.screenBusy || !project.projectEtag || !session.tagsEtag || !session.tags || !session.controlRulesVerified ||
    session.reconnectUnverified || session.sourceModeMismatch || !!confirmRequest || tagManagerOpen || driftPending
  const changeOfflineMode = (offline: boolean) => {
    const nextMode = offline ? 'simulator' : 'live'
    if (!canEdit || workspaceMode !== 'root' || sourceBusy || status !== 'connected' ||
      !project.projectEtag || !session.tags || nextMode === dataSourceMode) return
    const enabled = activeFieldDevices
    const save = () => {
      if (session.readTagsEtag() !== session.tagsEtag || session.readProject()?.projectEtag !== project.projectEtag) {
        notify('工程或点表已变化，请核对后重新切换。', 'warn')
        return
      }
      void saveProjectConfig({ ...project.project, dataSourceMode: nextMode },
        offline ? '已切换到离线模拟，现场采集已停止。' :
          enabled.length ? '已切换到现场模式，请查看 PLC 连接状态。' : '已回到现场模式，PLC 采集仍暂停。')
    }
    if (!enabled.length && !project.liveControlEnabled) {
      save()
      return
    }
    setConfirmRequest({
      title: offline ? '切换到离线模拟？' : '切换到现场模式？',
      message: (offline ? '现场采集将停止，所有打开此工程的页面将改用仿真数据。' :
        enabled.length ? `将停止模拟，尝试连接已启用且获准的设备（${enabled.map(d => d.id).join('、')}）。` :
          '将停止模拟，当前没有启用的现场设备。') +
        (!offline && project.liveControlEnabled ? ' 服务台已允许现场写入，请核对操作权限。' : ''),
      confirmLabel: offline ? '开始离线模拟' : '切换到现场',
      onConfirm: save,
    })
  }

  const openEquipment = (initial?: EquipmentDefinition, source?: ScreenNode) => {
    if (!tagManagerAvailable || saving || session.switching || tagManagerLifetime.current) return
    if (!session.controlRulesVerified || !project.projectEtag || !session.tags) {
      notify('正在核对工程和点表，请稍后再试', 'warn')
      return
    }
    setEquipmentDialog({ version: auth.sessionVersion, project, initial, source, screenId: screen.id })
  }
  const saveEquipment = async (next: EquipmentDefinition[], selected?: EquipmentDefinition) => {
    const current = authStore.getState()
    if (!equipmentDialog || !equipmentOpen || !hasEditRole(current) || current.sessionVersion !== equipmentDialog.version ||
      loggingOutRef.current || !session.controlRulesVerified || !equipmentDialog.project.projectEtag)
      throw new Error('工程或账号状态已变化，请重新打开设备管理')
    const base = equipmentDialog.project
    if (project.projectEtag !== base.projectEtag) throw new Error('工程已被修改，请重新打开设备管理')
    const saved = await apiClient.saveProject({ ...base.project, equipment: next }, equipmentDialog.project.projectEtag)
    if (authStore.getState().sessionVersion !== current.sessionVersion) return
    setEquipmentDialog(null)
    const result = await session.refreshProject()
    if (result !== 'ok' || authStore.getState().sessionVersion !== current.sessionVersion) return
    const source = equipmentDialog.source
    const item = saved.project.equipment?.find(e => e.id === selected?.id)
    if (source && item && !base.project.equipment?.some(e => e.id === item.id)) {
      const live = canvas.current?.exportScreen()
      const target = live?.nodes.find(n => n.id === source.id)
      if (live?.id !== equipmentDialog.screenId || !target || target.locked || target.widgetId !== item.kind ||
        target.equipmentId !== source.equipmentId || JSON.stringify(target.tagBindings) !== JSON.stringify(source.tagBindings) ||
        equipmentSlots(item.kind).some(k => !!target.tagBindings[k] && target.tagBindings[k] !== item.bindings[k])) {
        notify('已保存设备。请在控件上选择设备并核对变量。', 'info')
        return
      }
      canvas.current?.updateNode(target.id, equipmentPatch(target, item))
      refreshDraft()
      notify('设备已关联，请保存画面', 'success')
    } else notify('设备管理已保存', 'success')
  }

  const fitRunPage = !editing && !params.embed
  const runCanvas = (
    <HmiCanvas
      ref={canvas}
      fitPage={fitRunPage}
      editSize={editing ? applyScreenMeta(screen, meta).canvas : undefined}
      controlCatalog={controls}
      controlReadonly={writeReadonly || session.reloadingScreen}
      screen={screen}
      mode={editing ? 'edit' : 'run'}
      sessionVersion={auth.sessionVersion}
      embed={params.embed}
      tagsMap={session.tagsMap}
      store={realtimeStore}
      onOpenFaceplate={openFaceplate}
      focusedRunNodeId={focusedRunNodeId}
      alarmLocation={screen.id === location?.screenId && !session.reloadingScreen && !session.pendingReload &&
        !session.reconnectUnverified && !session.switching && !session.reloadError ? location : null}
      onLocationMiss={onLocationMiss}
      onFocusRunNode={setFocusedRunNodeId}
      onCanvasContextMenu={setContextMenu}
      onRunWidgetContextMenu={setRunQuickBar}
      onFocusedGroupMemberChange={setFocusedGroupMember}
      onDraftMutation={markCanvasMutation}
      onHistoryMetaChange={restoreHistoryMeta}
      onEditorStateChange={handleEditorState}
      picking={pickingElements}
      aiPickedNodeIds={pickable ? aiPickedNodeIds : undefined}
      onToggleAiPickNode={pickingElements ? toggleAiPickNode : undefined}
    />
  )

  // 高优先级报警浮条置顶于同一个 `.hmi-overlay-stack`（工具栏下方，不遮挡保存按钮）。
  const alarmBanner = !params.embed && urgentAlarm !== null && !bannerDismissed
    ? (
      <AlarmBanner
        alarms={activeAlarms}
        canAck={canAck}
        pending={ackPending}
        muted={muted}
        onAck={(alarm) => { void ackAlarm(alarm) }}
        onOpenAll={() => { setAuditDrawerOpen(false); setSimulatorOpen(false); setAiOpen(false); setAlarmDrawerOpen(true) }}
        onToggleMute={toggleMute}
        onDismiss={() => setBannerDismissed(true)}
      />
    )
    : null

  const deletedScreenBanner = !params.embed && deletedScreenFallback && isCurrentFallback(deletedScreenFallback) &&
    screen.id === deletedScreenFallback.missingScreenId
    ? (
      <div className="hmi-alert hmi-alert--warn" role="alert">
        <div className="hmi-alert__main">
          <div className="hmi-alert__line">
            <strong>当前画面已被删除，自动切换至默认画面失败</strong>
          </div>
          <div className="hmi-alert__sub">请检查连接后手动重试，或在左侧工程目录中选择其他画面。</div>
        </div>
        <div className="hmi-alert__actions">
          <button
            type="button"
            className="hmi-btn hmi-btn--primary"
            disabled={saving || session.screenBusy}
            onClick={() => {
              void switchScreen(
                deletedScreenFallback.fallbackId,
                () => setDeletedScreenFallback(null),
                { shouldContinue: () => isCurrentFallback(deletedScreenFallback) },
              )
            }}
          >
            重试切换默认画面
          </button>
        </div>
      </div>
    )
    : null

  const leadingOverlays = alarmBanner || deletedScreenBanner
    ? <>{alarmBanner}{deletedScreenBanner}</>
    : null

  const stackedOverlays = !params.embed
    ? (
      <ScreenOverlays
        conflict={editing ? conflict : null}
        pendingReload={session.pendingReload}
        reloadError={session.reloadError}
        saving={saving}
        displayMode={neutralBrand}
        leading={leadingOverlays}
        onReload={() => { void reloadFromDisk() }}
        onForce={() => { void performSave(true) }}
        onKeep={session.dismissPendingReload}
        onDismissError={session.dismissReloadError}
      />
    )
    : null

  // 编辑态才把最新草稿发给模型；运行态只带画面 ID，绝不外发本地脏草稿。
  const aiPanel = aiAvailable && aiVisible
    ? (
      <AiSidebar
        variant={editing ? 'panel' : 'drawer'}
        sessionSignal={aiSessionSignal}
        config={aiConfig}
        configLoading={aiConfigLoading}
        activeScreenId={session.activeScreenId ?? screen.id}
        selectedNodes={aiSelectedNodes}
        picking={pickingElements}
        onTogglePick={pickable ? () => setPicking((active) => !active) : undefined}
        onRemoveSelectedNode={(nodeId) => setAiPickedNodeIds((ids) => ids.filter((id) => id !== nodeId))}
        onClearSelectedNodes={() => setAiPickedNodeIds([])}
        readRequestScreen={readAiScreen}
        currentBaseline={currentAiBaseline}
        tagsEtag={session.tagsEtag}
        turns={aiTurns}
        setTurns={setAiTurns}
        draft={editing ? aiDraft : undefined}
        onDraftChange={editing ? setAiDraft : undefined}
        attachments={aiAttachments}
        onAttachmentsChange={setAiAttachments}
        selectedModel={aiSelectedModel}
        onSelectedModelChange={setAiSelectedModel}
        applyStates={aiApplyStates}
        onClose={editing ? () => changeRightPanel('props') : () => setAiOpen(false)}
        onOpenSettings={openAiSettings}
        onApplyScreen={applyScreenProposal}
        onApplyTags={(proposal, key) => { void applyTagsProposal(proposal, key) }}
        onNotify={notify}
        disabled={!aiAvailable}
        settingsOpen={aiSettingsOpen}
      />
    )
    : null

  const zoomBar = !editing && (
    <ZoomBar
      zoomLabel={zoomLabel}
      variant={params.embed || params.display ? 'embed' : 'run'}
      onZoomIn={() => canvas.current?.zoomIn()}
      onZoomOut={() => canvas.current?.zoomOut()}
      onZoomToFit={() => canvas.current?.zoomToFit()}
    />
  )

  const toggleExplorer = () => {
    if (editing) {
      setLibraryTab((current) => (current === 'project' ? 'widgets' : 'project'))
      return
    }
    setExplorerOpen((open) => !open)
  }

  const editScreenFromExplorer = (targetScreenId: string) => {
    void switchScreen(targetScreenId, () => {
      if (canEdit) {
        setAiOpen(false)
        setRightPanel('props')
        setLibraryTab('widgets')
        setMode('edit')
      }
    })
  }

  const explorerNode = (variant: 'docked' | 'embedded') => (
    <ProjectExplorerSidebar
      key={`${variant}:${authSessionKey}`}
      variant={variant}
      sessionVersion={auth.sessionVersion}
      project={project}
      activeScreenId={session.activeScreenId ?? screen.id}
      editing={editing}
      canEdit={canEdit}
      hasUnsavedChanges={dirty}
      workspaceEnabled={project.workspaceEnabled === true}
      workspaceManagerAvailable={workspaceManagerAvailable}
      currentWorkspaceId={currentWorkspaceId}
      currentVersionId={currentVersionId}
      workspaces={workspaces}
      workspacesLoading={workspacesLoading}
      tagCount={session.tags?.tags.length ?? 0}
      equipmentCount={project.project.equipment?.length ?? 0}
      onRefreshWorkspaces={refreshWorkspaces}
      onSaveProjectPatch={saveProjectConfig}
      projectConfigBusy={projectConfigSaving}
      onProjectDefaultThemeSaved={() => setThemeChoice(null)}
      onProjectChanged={refreshExplorerProject}
      onDeleteScreen={deleteScreenFromExplorer}
      onSelectScreen={(id, opts) => {
        void switchScreen(id, () => {
          if (editing) setLibraryTab('widgets')
        }, opts)
      }}
      onEditScreen={editScreenFromExplorer}
      onPreviewPopup={(id) => setPopupScreenId(id)}
      onNavigateWorkspace={navigateWorkspace}
      onOpenTagManager={tagManagerAvailable ? () => openTagManager() : undefined}
      onOpenEquipment={tagManagerAvailable ? () => openEquipment() : undefined}
      onOpenAssetManager={tagManagerAvailable ? () => setAssetModal({ mode: 'manage' }) : undefined}
      onOpenOnboarding={workspaceManagerAvailable ? () => setOnboardingForcedMode('create') : undefined}
      onClose={variant === 'docked' ? () => setExplorerOpen(false) : undefined}
      onNotify={notify}
    />
  )

  return (
    <div
      className="hmi-app"
      data-mode={params.embed ? 'embed' : params.display ? 'display' : editing ? 'edit' : 'run'}
      data-neutral-brand={neutralBrand ? 'true' : undefined}
    >
      {params.embed
        ? null
        : (
          <TopBar
            branding={branding}
            displayMode={params.display}
            deviceHealth={deviceHealth}
            deviceHealthUnavailable={deviceHealthUnavailable}
            isFullscreen={isFullscreen}
            onToggleFullscreen={params.display ? toggleFullscreen : undefined}
            dataSourceMode={project.project.dataSourceMode}
            projectName={project.project.name}
            screens={project.project.screens}
            activeScreenId={session.activeScreenId ?? screen.id}
            status={status}
            theme={theme}
            editing={editing}
            canEdit={canEdit}
            simulatorAvailable={simulatorAvailable}
            simulatorOpen={simulatorOpen}
            fieldPaused={!!session.tags && activeFieldDevices.length === 0}
            diagnosticErrors={params.display ? null : (diagnosticReport?.errorCount ?? null)}
            switching={session.switching}
            saving={saving}
            auth={auth}
            unacknowledgedAlarms={unacknowledgedCount}
            urgentAlarms={hasUrgentUnack}
            muted={muted}
            alarmDrawerOpen={alarmDrawerOpen}
            auditDrawerOpen={auditDrawerOpen}
            aiAvailable={aiAvailable}
            aiOpen={editing ? rightPanel === 'ai' : aiOpen}
            onToggleAi={toggleAi}
            onOpenEquipment={tagManagerAvailable ? () => openEquipment() : undefined}
            onOpenTagManager={tagManagerAvailable ? openTagManager : undefined}
            onOpenAssetManager={tagManagerAvailable ? () => setAssetModal({ mode: 'manage' }) : undefined}
            workspaceMode={workspaceMode}
            workspaceId={currentWorkspaceId}
            versionId={currentVersionId}
            emptyWorkspace={emptyWorkspaceLanding}
            explorerOpen={editing ? libraryTab === 'project' : explorerOpen}
            onToggleExplorer={params.display || (emptyWorkspaceLanding && (!workspaceManagerAvailable || workspaces.length === 0)) ? undefined : toggleExplorer}
            onSelectScreen={(id) => { void switchScreen(id) }}
            onToggleTheme={() => setThemeChoice(theme === 'control-dark' ? 'engineering-light' : 'control-dark')}
            onToggleEdit={toggleEditWithAuth}
            onToggleSimulator={toggleSimulatorWithAuth}
            onOpenDiagnostics={diagnostics.show}
            onToggleAlarmDrawer={toggleAlarmDrawer}
            onAnalyze={!params.display && !editing && projectReadyForRealtime ? () => setAnalysis({ ids: [], minutes: 5 }) : undefined}
            onToggleMute={toggleMute}
            onOpenAudit={openAudit}
            onOpenLogin={() => openLogin(null)}
            onOpenUsers={() => setUsersOpen(true)}
            onLogout={() => { void logout() }}
            lastSyncLabel={clockLabel(lastSync)}
          />
        )}

      <main className="hmi-main">
        {params.embed
          ? (
            <EmbedStatusDot
              status={status}
              reloadError={session.reloadError}
              pendingReload={session.pendingReload}
            />
          )
          : null}
        {emptyWorkspaceLanding
          ? (
            <div className="hmi-run-shell">
              {workspaceManagerAvailable && workspaces.length > 0 && explorerOpen && explorerNode('docked')}
              <section className="hmi-empty-workspace" aria-label="工程工作台">
                <div className="hmi-empty-workspace__inner">
                  <span className="hmi-empty-workspace__icon" aria-hidden="true">
                    <IconFolder size={22} />
                  </span>
                  <h1 className="hmi-empty-workspace__title">
                    {workspaceManagerAvailable && workspaces.length > 0 ? '选择一个工程' : '还没有工程'}
                  </h1>
                  <p className="hmi-empty-workspace__desc">
                    {!auth.authenticated || auth.sessionExpired
                      ? '请先登录工程师账号，然后创建或导入你的第一个工程。'
                      : !workspaceManagerAvailable
                        ? '当前账号无创建工程权限，请切换工程师账号，或通过发布链接访问已有画面。'
                        : workspaces.length > 0
                          ? '打开已有工程继续组态，或新建、导入工程备份。'
                          : '创建一个新工程，或导入已有的 .zip 工程备份开始组态。'}
                  </p>
                  <div className="hmi-empty-workspace__actions">
                    {!auth.authenticated || auth.sessionExpired
                      ? (
                        <button type="button" className="hmi-btn hmi-btn--primary" onClick={() => openLogin(null)}>
                          <IconUser size={14} />
                          <span>登录并开始</span>
                        </button>
                      )
                      : !workspaceManagerAvailable
                        ? (
                          <button type="button" className="hmi-btn hmi-btn--outline" onClick={() => openLogin(null)}>
                            <IconUser size={14} />
                            <span>切换账号</span>
                          </button>
                        )
                        : (
                          <>
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--primary"
                              onClick={() => setOnboardingForcedMode('create')}
                            >
                              <IconPlus size={14} />
                              <span>{workspaces.length > 0 ? '新建工程' : '创建第一个工程'}</span>
                            </button>
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--outline"
                              onClick={() => setOnboardingForcedMode('import')}
                            >
                              <IconUpload size={14} />
                              <span>导入工程备份</span>
                            </button>
                          </>
                        )}
                  </div>
                  {workspaceManagerAvailable && workspaces.length > 0 && (
                    <div className="hmi-empty-workspace__list" role="list" aria-label="我的工程">
                      {workspaces.map((ws) => {
                        const screenCount = ws.screens?.length ?? 0
                        return (
                          <button
                            key={ws.id}
                            type="button"
                            role="listitem"
                            className="hmi-empty-workspace__item"
                            onClick={() => navigateWorkspace({
                              kind: 'workspace',
                              workspaceId: ws.id,
                              screenId: ws.defaultScreen ?? ws.screens?.[0]?.id,
                            })}
                          >
                            <span className="hmi-empty-workspace__item-icon" aria-hidden="true">
                              <IconFolder size={15} />
                            </span>
                            <span className="hmi-empty-workspace__item-name">{ws.name}</span>
                            <span className="hmi-empty-workspace__item-meta tabular-nums">
                              {screenCount} 个画面
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )
          : editing
            ? (
            <EditorShell
              screen={screen}
              screenEntries={project.project.screens}
              defaultScreenId={project.project.defaultScreen}
              projectDefaultTheme={projectDefaultTheme}
              projectConfigBusy={projectConfigSaving}
              onSetDefaultScreen={currentMainScreen ? (id) => {
                if (id !== currentMainScreen.id || id === project.project.defaultScreen) return
                void saveProjectConfig({ ...project.project, defaultScreen: id }, `已将「${currentMainScreen.title}」设为默认主画面`)
              } : undefined}
              onChangeProjectDefaultTheme={(theme) => {
                if (theme === projectDefaultTheme) return
                void saveProjectConfig({ ...project.project, defaultTheme: theme }, '工程默认主题已保存')
              }}
              equipment={{ items: project.project.equipment ?? [], uses: equipmentUses, screens: project.project.screens, open: openEquipment }}
              onManageScreens={tagManagerAvailable ? () => setLibraryTab('project') : undefined}
              libraryTab={libraryTab}
              onLibraryTabChange={setLibraryTab}
              projectPanel={explorerNode('embedded')}
              simulator={project?.project.dataSourceMode === 'simulator'}
              draftNodes={(resolvedDraftScreen ?? screen).nodes}
              revision={session.revision ?? screen.revision}
              tags={session.tags?.tags ?? []}
              tagsMap={session.tagsMap}
              edges={(resolvedDraftScreen ?? screen).edges}
              editorState={{ ...editorState, dirty }}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              selectedManifest={selectedManifest}
              meta={meta}
              focusedGroupInfo={focusedGroupMember}
              saving={saving}
              zoomLabel={zoomLabel}
              gridVisible={gridVisible}
              snapEnabled={snapEnabled}
              overlays={stackedOverlays}
              canvasHost={canvasHost}
              aiAvailable={aiAvailable}
              rightPanel={rightPanel}
              picking={pickingElements}
              onClearLabelSelection={() => canvas.current?.clearLabelSelection?.()}
              aiPanel={aiPanel}
              onAddWidget={addWidget}
              onDropWidget={(widgetId, client) => addWidget(widgetId, client)}
              onSave={save}
              onUndo={() => runCanvasEdit((handle) => handle.undo())}
              onRedo={() => runCanvasEdit((handle) => handle.redo())}
              onToggleGrid={toggleGrid}
              onToggleSnap={toggleSnap}
              onZoomIn={() => canvas.current?.zoomIn()}
              onZoomOut={() => canvas.current?.zoomOut()}
              onZoomToFit={() => canvas.current?.zoomToFit()}
              onInsertText={() => addWidget('text-label')}
              onCommand={runCanvasCommand}
              onOpenBatchClone={openBatchClone}
              onOpenShortcutHelp={() => setShortcutHelpOpen(true)}
              onInspectMember={(nodeId) => canvas.current?.focusGroupMember(nodeId)}
              onReturnToGroup={(groupId) => canvas.current?.focusGroup(groupId)}
              onBatchEdit={batchEdit}
              onAddVariable={addVariable}
              onBeginVariableDrag={beginVariableDrag}
              onUpdateNode={updateNode}
              onUpdateEdge={updateEdge}
              onBindTag={bindTag}
              onPolicy={openTagManager}
              onSwapWidget={swapWidget}
              onMetaChange={updateMeta}
              onNotify={notify}
              onOpenAssetPicker={(onPick) => setAssetModal({ mode: 'pick', onPick })}
            >
              {runCanvas}
            </EditorShell>
          )
          : (
            <div className="hmi-run-shell">
              {!params.embed && !params.display && explorerOpen && explorerNode('docked')}
              <div ref={canvasHost} className="hmi-stage">
                {runCanvas}
                {stackedOverlays}
                {zoomBar}
              </div>
            </div>
          )}

        {!emptyWorkspaceLanding && simulatorOpen && simulatorAvailable
          ? (
            <ButtonTitleTooltips>
              <SimulatorDrawer
                controlCatalog={controls}
                offline={offline}
                onOfflineChange={workspaceMode === 'root' ? changeOfflineMode : undefined}
                sourceBusy={sourceBusy}
                fieldPaused={!!session.tags && activeFieldDevices.length === 0}
                simulationValues={offline ? project.project.simulationValues : undefined}
                onOpenDevice={id => openTagManager(undefined, id)}
                tags={simulatorTags}
                values={simulatorValues}
                drift={drift}
                driftCount={driftCount}
                driftPending={driftPending || !driftLoaded}
                onDriftChange={(enabled) => { void changeDrift(enabled) }}
                onClose={() => setSimulatorOpen(false)}
                onNotify={notify}
              />
            </ButtonTitleTooltips>
          )
          : null}

        {!emptyWorkspaceLanding && !params.embed && alarmDrawerOpen
          ? (
            <AlarmDrawer
              open={alarmDrawerOpen}
              activeAlarms={activeAlarms}
              canAck={canAck}
              neutralBrand={neutralBrand}
              onClose={() => setAlarmDrawerOpen(false)}
              onNotify={notify}
            />
          )
          : null}

        {!emptyWorkspaceLanding && !params.embed && !params.display && auditDrawerOpen
          ? (
            <AuditDrawer
              open={auditDrawerOpen}
              canQuery={canAudit}
              onClose={() => setAuditDrawerOpen(false)}
            />
          )
          : null}

        {/* 运行态：AI 侧栏作为右侧 380px 停靠抽屉，与其它抽屉互斥（打开任一自动关闭其余）。 */}
        {!params.embed && !editing && aiOpen && aiAvailable ? aiPanel : null}
      </main>

      {editing && !pickingElements && (
        <CanvasContextMenu
          target={contextMenu}
          selectedNodes={selectedCanvasNodes}
          canPaste={editorState.canPaste === true}
          canGroup={editorState.canGroup === true}
          canUngroup={editorState.canUngroup === true}
          showGrid={gridVisible}
          snapEnabled={snapEnabled}
          onClose={() => setContextMenu(null)}
          onCopy={() => handleCanvasCommand('copy')}
          onCut={() => handleCanvasCommand('cut')}
          onDuplicate={() => handleCanvasCommand('duplicate')}
          onDelete={() => handleCanvasCommand('delete')}
          onSelectAll={() => handleCanvasCommand('selectAll')}
          onPasteAt={(point) => canvas.current?.paste({ at: point })}
          onAlign={(kind) => handleCanvasCommand(kind)}
          onDistribute={(axis) => handleCanvasCommand(axis)}
          onReorder={(dir) => handleCanvasCommand(dir)}
          onGroup={() => handleCanvasCommand('group')}
          onUngroup={() => handleCanvasCommand('ungroup')}
          onToggleLock={toggleContextLock}
          onInspectMember={(nodeId) => canvas.current?.focusGroupMember(nodeId)}
          onInsertText={(point) => canvas.current?.addNode('text-label', point)}
          onFitView={() => canvas.current?.zoomToFit()}
          onToggleGrid={toggleGrid}
          onToggleSnap={toggleSnap}
        />
      )}

      {mode === 'run' && (
        <RunQuickActionBar
          controlCatalog={controls}
          request={runQuickBar}
          screen={screen}
          tagTypes={tagTypes}
          readonly={writeReadonly}
          reloading={session.reloadingScreen}
          expectedTagsEtag={currentTagsEtag}
          expectedScreenRevision={currentScreenRevision}
          requireVersionContext={requireVersionContext}
          onClose={() => setRunQuickBar(null)}
          onOpenFullPanel={(faceplateId, nodeId) => {
            setRunQuickBar(null)
            openFaceplate(faceplateId, nodeId)
          }}
          onNotify={(kind, message) => notify(message, kind)}
        />
      )}

      <ButtonTitleTooltips>
        <FaceplateHost
          controlCatalog={controls}
          open={faceplate}
          screen={screen}
          tagTypes={tagTypes}
          readonly={writeReadonly}
          reloading={session.reloadingScreen}
          expectedTagsEtag={currentTagsEtag}
          expectedScreenRevision={currentScreenRevision}
          requireVersionContext={requireVersionContext}
          onClose={closeFaceplate}
          onNotify={notify}
        />
        {!params.display && (
          <DiagnosticsDialog
            open={diagnostics.open}
            report={diagnosticReport}
            loading={diagnostics.loading}
            onRefresh={() => { void diagnostics.refresh() }}
            onClose={diagnostics.close}
          />
        )}
      </ButtonTitleTooltips>

      {loginModal}

      {tagManagerOpen && tagManagerSession && (
        <TagManagementDialog
          initialTagId={tagManagerSession.initialTagId}
          initialDeviceId={tagManagerSession.initialDeviceId}
          controlCatalog={controls}
          signal={tagManagerSession.signal}
          dataSourceMode={project.project.dataSourceMode}
          observedTagsEtag={session.tagsEtag}
          tagIds={simulatorTagIds}
          draftScreen={tagDraftScreen}
          readDraftScreen={readTagDraftScreen}
          readCatalog={session.readTagCatalog}
          saveCatalog={session.saveTagCatalog}
          onClose={closeTagManager}
          onAccessDenied={onTagManagerAccessDenied}
        />
      )}

      {!params.embed && !params.display && usersOpen && roleAllows(auth.user?.role, 'admin')
        ? <UserManagementModal open={usersOpen} onClose={() => setUsersOpen(false)} onNotify={notify} />
        : null}

      {aiAvailable
        ? (
          <ButtonTitleTooltips>
            <AiSettingsModal
              open={aiSettingsOpen}
              config={aiConfig}
              sessionSignal={aiSettingsScope.current?.signal}
              onClose={closeAiSettings}
              onSaved={acceptAiConfig}
              onNotify={notify}
            />
          </ButtonTitleTooltips>
        )
        : null}

      {!editing && (
        <PopupScreenHost
          controlCatalog={controls}
          popupScreenId={popupScreenId}
          alarmLocation={popupScreenId === location?.screenId ? location : null}
          onLocationMiss={onLocationMiss}
          project={project}
          tagsMap={session.tagsMap}
          tagTypes={tagTypes}
          sessionVersion={auth.sessionVersion}
          embed={params.embed}
          readonly={writeReadonly}
          neutralBrand={neutralBrand}
          expectedTagsEtag={currentTagsEtag}
          requireVersionContext={requireVersionContext}
          onClose={() => { setPopupScreenId(null); setLocation(null) }}
          onNotify={notify}
        />
      )}

      {trace && (
        <Suspense fallback={<div className="hmi-modal-backdrop"><p className="hmi-boot">加载报警记录…</p></div>}>
          <AlarmTrace key={trace.id} alarm={trace} neutralBrand={neutralBrand} onClose={() => setTrace(null)} onNotify={notify}
            onLocate={editing || dirty || saving || session.switching ? undefined : locateAlarm} />
        </Suspense>
      )}
      {!trace && analysis && !editing && projectReadyForRealtime && (
        <Suspense fallback={<div className="hmi-modal-backdrop"><p className="hmi-boot">加载历史分析…</p></div>}>
          <TrendAnalysis initial={analysis} tags={session.tagsMap} tagsEtag={session.tags?.tagsEtag ?? null}
            observedEtag={session.tagsEtag} onRefreshTags={session.refreshTags}
            onClose={() => setAnalysis(null)} />
        </Suspense>
      )}
      {!trace && !analysis && trendTarget && (
        <Suspense fallback={<div className="hmi-modal-backdrop" role="presentation"><p className="hmi-boot">加载趋势图…</p></div>}>
          <TrendDialog
            target={trendTarget}
            neutralBrand={neutralBrand}
            onClose={() => setTrendTarget(null)}
            onNotify={notify}
          />
        </Suspense>
      )}

      {equipmentOpen && equipmentDialog && (
        <EquipmentManagerModal
          equipment={equipmentDialog.project.project.equipment ?? []}
          uses={equipmentUses}
          screens={project.project.screens}
          tags={session.tags?.tags ?? []}
          initial={equipmentDialog.initial}
          disabled={tagManagerOpen || !session.controlRulesVerified || !session.tags || saving || session.switching}
          onClose={() => setEquipmentDialog(null)}
          onSave={saveEquipment}
          onPolicy={openTagManager}
        />
      )}

      {tagManagerAvailable && assetModal && (
        <AssetManagerModal
          open
          mode={assetModal.mode}
          onClose={() => setAssetModal(null)}
          onPick={assetModal.mode === 'pick' ? assetModal.onPick : undefined}
          onNotify={notify}
        />
      )}

      {workspaceManagerAvailable && (
        <ProjectOnboardingModal
          key={authSessionKey}
          open={onboardingOpen}
          initialImportOpen={onboardingForcedMode === 'import'}
          sessionVersion={auth.sessionVersion}
          onDismiss={() => {
            setOnboardingForcedMode('closed')
            setOnboardingDismissedFor(authSessionKey)
          }}
          onNavigate={navigateWorkspace}
          onWorkspacesChanged={() => { void refreshWorkspaces() }}
          onNotify={notify}
        />
      )}

      {editing && batchCloneAnchor && (
        <BatchCloneModal
          screenNames={controls.screenNames}
          open
          screen={batchCloneAnchor.snapshot}
          canvasSize={batchCloneAnchor.canvasSize}
          selectedNodeIds={batchCloneAnchor.selectedNodeIds}
          tagsMap={session.tagsMap}
          onClose={() => setBatchCloneAnchor(null)}
          onApply={applyBatchClone}
        />
      )}

      {editing && shortcutHelpOpen && (
        <ShortcutHelpModal
          open
          onClose={() => setShortcutHelpOpen(false)}
        />
      )}

      {session.sourceModeMismatch && (
        <div className="hmi-source-sync" role="status">
          正在核对数据来源，已暂停显示读数。
          <button type="button" className="hmi-btn" onClick={() => void session.refreshProject()}>重新核对</button>
        </div>
      )}
      {confirmRequest && (mode !== 'edit' || canEdit)
        ? <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(null)} />
        : null}
    </div>
  )
}

/** 将底层 API/网络错误文案中性化，避免监控展示态或去平台品牌工程泄露平台字样。 */
function neutralizePlatformText(text: string): string {
  return text
    .replace(/HMI\s*API\s*请求失败/g, '服务请求失败')
    .replace(/HMI\s*服务/g, '监控服务')
    .replace(/\bHMI\b/g, '系统')
}

/** 统一把 API 失败转成可读文案，区分 401/403 与其它错误。 */
function describeApiFailure(cause: unknown, neutralBrand = false): string {
  const format = (text: string) => (neutralBrand ? neutralizePlatformText(text) : text)
  if (cause instanceof HmiApiError && cause.serverMessage) return format(cause.serverMessage)
  if (cause && typeof cause === 'object' && 'status' in cause) {
    const status = (cause as { status?: unknown }).status
    if (status === 401) return '登录已失效，请重新登录（401）'
    if (status === 403) return '当前账号无权执行该操作（403）'
    if (status === 404) return '目标记录不存在（404）'
    if (typeof status === 'number') return `HTTP ${status}`
  }
  if (cause instanceof Error) return format(cause.message)
  return format(String(cause))
}

function toConflictSummary(error: ScreenConflictError, local: { revision: number; nodes: unknown[]; edges: unknown[] }): ConflictSummary {
  const conflict: ScreenConflict = error.conflict
  return {
    localRevision: local.revision,
    diskRevision: conflict.currentRevision ?? null,
    localNodes: local.nodes.length,
    localEdges: local.edges.length,
    diskNodes: conflict.diskNodeCount ?? null,
    diskEdges: conflict.diskEdgeCount ?? null,
    message: conflict.message ?? '文件已被外部修改，为防丢失改动已暂停保存。',
  }
}
