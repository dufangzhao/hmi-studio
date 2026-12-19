import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  AiConfigView, AlarmEvent, AlarmPriority, BuiltInThemeId, Point, ScreenConflict, ScreenJson, ScreenProposal,
  ScreenVersion, TagsProposal,
} from '../contracts'
import { canApplyScreenProposal, canApplyTagsProposal, isAlarmHighPriority, isAlarmUnacknowledged, roleAllows } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { applyTheme } from '../core/themes'
import { apiClient, HmiApiError } from '../services/apiClient'
import { alarmAudio } from '../services/alarmAudio'
import { authStore, useAuth } from '../services/authStore'
import type { AuthState } from '../services/authStore'
import { realtimeStore, useActiveAlarms, useConnectionStatus } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { DiagnosticsDialog, useDiagnostics } from './DiagnosticsDialog'
import { EditorShell } from '../editor/EditorShell'
import type { EditorRightPanel } from '../editor/EditorShell'
import type { VariableDrag } from '../editor/useVariableDrop'
import { normalizeEtag } from './screenSync'
import { EmbedStatusDot } from './EmbedStatusDot'
import { FaceplateHost } from './FaceplateHost'
import type { OpenFaceplate } from './FaceplateHost'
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

const BUILT_IN_THEMES: readonly BuiltInThemeId[] = ['engineering-light', 'control-dark']

function asBuiltInTheme(value: string | null | undefined): BuiltInThemeId | null {
  return value && (BUILT_IN_THEMES as readonly string[]).includes(value) ? (value as BuiltInThemeId) : null
}

/**
 * `hmi:navigate` 只接受项目清单里精确存在的画面 ID。
 *
 * 未知或纯空白的 ID 必须静默忽略：既不触发脏草稿确认，也不弹「切换失败」提示。
 */
export function navScreenId(
  screens: readonly { id: string }[] | undefined, raw: unknown,
): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  // 原始 ID 精确匹配优先：画面 ID 本身允许包含首尾空格时必须命中它，而不是 trim 后的同名画面。
  if (screens?.some((screen) => screen.id === raw)) return raw
  const target = raw.trim()
  return screens?.some((screen) => screen.id === target) ? target : null
}

function clockLabel(tsMs: number | null): string {
  if (tsMs === null) return '—'
  const date = new Date(tsMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const IDLE_EDITOR_STATE: CanvasEditorState = {
  selectedNodeId: null, selectedEdgeId: null, dirty: false, canUndo: false, canRedo: false,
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
  const [editorState, setEditorState] = useState<CanvasEditorState>(IDLE_EDITOR_STATE)
  const [meta, setMeta] = useState<ScreenMetaDraft>({})
  const [draft, setDraft] = useState<null | ReturnType<HmiCanvasHandle['exportScreen']>>(null)
  /** 最近一次画布实时草稿（含未保存新增/组合/拆组），仅用于编辑器展示与成员查询。 */
  const [draftScreen, setDraftScreen] = useState<ScreenJson | null>(null)
  const [conflict, setConflict] = useState<ConflictSummary | null>(null)
  const [saving, setSaving] = useState(false)
  const [faceplate, setFaceplate] = useState<OpenFaceplate | null>(null)
  const [contextMenu, setContextMenu] = useState<CanvasContextMenuTarget | null>(null)
  const [runQuickBar, setRunQuickBar] = useState<RunWidgetContextMenuRequest | null>(null)
  const [focusedRunNodeId, setFocusedRunNodeId] = useState<string | null>(null)
  const [focusedGroupMember, setFocusedGroupMember] = useState<{ nodeId: string; groupId: string } | null>(null)
  const [simulatorOpen, setSimulatorOpen] = useState(false)
  const [drift, setDrift] = useState(false)
  const [driftLoaded, setDriftLoaded] = useState(false)
  const [driftPending, setDriftPending] = useState(false)
  const driftSeqRef = useRef(0)
  const driftSyncingSeqRef = useRef<number | null>(null)
  const loggingOutRef = useRef(false)
  const tagManagerLifetime = useRef<AbortController | null>(null)
  const [tagManagerSession, setTagManagerSession] = useState<{ version: number; signal: AbortSignal } | null>(null)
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
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false)
  const [bannerDismissed, setBannerDismissed] = useState(false)
  const [muted, setMuted] = useState(() => alarmAudio.isMuted)
  const [ackPending, setAckPending] = useState(false)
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
    canvasBaseline.current = next
    resetEditor(next)
  }, [resetEditor])

  const readEdits = useCallback(() => ({
    editSeq: editSeqRef.current,
    dirty: canvasDirtyRef.current || isScreenMetaDirty(metaRef.current),
  }), [])

  const session = useProjectSession({
    requestedScreenId: params.screenId,
    readEdits,
    onAdoptScreen,
  })
  const dirty = editorState.dirty || isScreenMetaDirty(meta) || session.retainedDraft
  const status = useConnectionStatus(realtimeStore)
  const diagnostics = useDiagnostics()
  const auth = useAuth()
  const activeAlarms = useActiveAlarms()

  const project = session.project
  const screen = session.screen
  const projectReadyForRealtime = Boolean(project && screen && !session.authRequired && !session.error)
  const devMode = project?.mode === 'dev'
  const embedOrReadonly = params.embed || params.readonly
  const canEdit = !embedOrReadonly && devMode && hasEditRole(auth)
  const editing = mode === 'edit' && canEdit
  const tagManagerAvailable = canEdit && projectReadyForRealtime
  const tagManagerOpen = tagManagerAvailable && tagManagerSession?.version === auth.sessionVersion
  const simulatorAvailable = canEdit && project?.project.dataSourceMode === 'simulator'
  const canAck = roleAllows(auth.user?.role, 'operator')
  const canAudit = roleAllows(auth.user?.role, 'operator')
  /**
   * AI 助手可见性：`dev` 模式 + 工程师/管理员 + 非 embed/readonly。
   * 与服务端 `/api/ai/*` 的 `RequireRole(Engineer, devOnly: true)` 完全对齐。
   */
  const aiAvailable = !embedOrReadonly && devMode && hasEditRole(auth)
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
  const simulatorTagIds = useMemo(() => simulatorTags.map(({ id }) => id), [simulatorTags])
  const simulatorValues = useTagSnapshot(simulatorOpen ? simulatorTagIds : [])
  // 复用当前工程点表：命令弹窗按绑定点位真实类型校验数值写入，而不是只看 Manifest 声明。
  const tagTypes = useMemo(
    () => new Map(Array.from(session.tagsMap, ([id, definition]) => [id, definition.dataType] as const)),
    [session.tagsMap],
  )

  useEffect(() => { applyTheme(theme) }, [theme])

  const closeTagManager = useCallback(() => {
    tagManagerLifetime.current?.abort()
    tagManagerLifetime.current = null
    setTagManagerSession(null)
  }, [])

  const openTagManager = useCallback(() => {
    const currentAuth = authStore.getState()
    if (!tagManagerAvailable || !hasEditRole(currentAuth) || loggingOutRef.current ||
      tagManagerLifetime.current || saving || session.switching) return
    const controller = new AbortController()
    tagManagerLifetime.current = controller
    setTagManagerSession({ version: currentAuth.sessionVersion, signal: controller.signal })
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
    void session.refreshProject()
  }, [closeTagManager, notify, session.refreshProject])

  /* ---------- Phase 2A · 启动加载登录态 ---------- */

  const openLogin = useCallback((hint: string | null = null) => {
    setLoginHint(hint)
    setLoginOpen(true)
  }, [])

  useEffect(() => {
    if (params.embed) return
    void authStore.refresh()
  }, [params.embed])

  const expireSession = useCallback(() => {
    if (loggingOutRef.current || authStore.getState().sessionExpired) return
    authStore.markSessionExpired()
    notify('会话已失效，请重新登录', 'warn')
    openLogin('会话已过期或被吊销，请重新登录后继续操作。')
  }, [notify, openLogin])

  useEffect(() => {
    if (params.embed) return
    return apiClient.onUnauthorized(() => {
      if (authStore.getState().authenticated || mode === 'edit') expireSession()
    })
  }, [expireSession, mode, params.embed])

  useLayoutEffect(() => {
    if (params.embed || !projectReadyForRealtime) return
    let sessionVersion = authStore.getState().sessionVersion
    return authStore.subscribe(() => {
      const next = authStore.getState()
      if (sessionVersion === next.sessionVersion) return
      sessionVersion = next.sessionVersion
      if (!next.authenticated || next.sessionExpired || loggingOutRef.current) return
      // Replace the socket when the login response updates the cookie. A close
      // notification queued by the former socket is ignored by WsClient.
      wsClient.disconnect()
      wsClient.connect()
    })
  }, [params.embed, projectReadyForRealtime])

  useEffect(() => {
    if (!params.embed) return wsClient.onSessionExpired(expireSession)
    let probed = false
    let cancelled = false
    const unsubscribe = wsClient.onSessionExpired(() => {
      if (probed) return
      probed = true
      // 读鉴权仍开启时，保持断开，避免反复握手。
      void apiClient.getProject().then(() => {
        if (!cancelled) wsClient.connect()
      }, () => {})
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [expireSession, params.embed])

  useEffect(() => {
    if (!params.embed && session.authRequired) openLogin('此工程需要登录后才能查看。')
  }, [openLogin, params.embed, session.authRequired])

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
    postToHost('ready', { screenId: screen.id, title: screen.title, readonly: params.readonly })
  }, [screen, readyPosted, params.readonly])

  // 切屏或重置时让实时草稿与当前会话画面保持同屏；同屏编辑期间保留未保存草稿。
  useEffect(() => {
    if (!screen) return
    setDraftScreen((current) => (current && current.id === screen.id ? current : screen))
  }, [screen])

  useEffect(() => {
    if (!project) return
    void diagnostics.refresh()
  }, [project, diagnostics.refresh])

  useEffect(() => () => {
    driftSeqRef.current += 1
    driftSyncingSeqRef.current = null
  }, [])

  useEffect(() => {
    if (!simulatorAvailable) {
      driftSeqRef.current += 1
      driftSyncingSeqRef.current = null
      setSimulatorOpen(false)
      setDriftLoaded(false)
      return
    }
    if (driftLoaded || driftSyncingSeqRef.current !== null) return
    const seq = ++driftSeqRef.current
    driftSyncingSeqRef.current = seq
    void apiClient.getSimulatorDrift().then((result) => {
      if (driftSyncingSeqRef.current === seq) driftSyncingSeqRef.current = null
      if (seq === driftSeqRef.current) {
        setDrift(result.enabled)
        setDriftLoaded(true)
      }
    }, () => {
      if (driftSyncingSeqRef.current === seq) driftSyncingSeqRef.current = null
      /* 忽略静默同步失败，待重新打开抽屉时再试。 */
    })
  }, [driftLoaded, simulatorAvailable, simulatorOpen])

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
      notify(`应用点表提案失败：${describeApiFailure(cause)}`, 'error')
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

  const switchScreen = useCallback(async (screenId: string) => {
    if (saving || screenId === session.activeScreenId) return
    const run = async () => {
      setContextMenu(null)
      setRunQuickBar(null)
      setFocusedRunNodeId(null)
      setFocusedGroupMember(null)
      canvas.current?.clearLabelSelection?.()
      const ok = await session.switchScreen(screenId)
      if (!ok) {
        notify('画面切换失败，请检查服务端连接。', 'error')
        return
      }
      setFaceplate(null)
      postToHost('screenChanged', { screenId })
    }
    guardDirty(() => { void run() }, '切换画面将丢弃当前画面未保存的编辑。')
  }, [guardDirty, notify, saving, session])

  // nav-button 只负责派发事件：先校验目标存在，再复用既有 switchScreen 的
  // 保存中、脏草稿确认与只读校验，未知目标静默忽略。
  useEffect(() => {
    const onNavigate = (event: Event) => {
      if (editing || tagManagerLifetime.current) return
      const screenId = navScreenId(project?.project.screens, (event as CustomEvent<{ screenId?: unknown }>).detail?.screenId)
      if (screenId === null) return
      void switchScreen(screenId)
    }
    window.addEventListener('hmi:navigate', onNavigate)
    return () => window.removeEventListener('hmi:navigate', onNavigate)
  }, [editing, project, switchScreen])

  const performSave = useCallback(async (force: boolean): Promise<'saved' | 'kept_draft' | 'failed'> => {
    if (!screen || canvasBaseline.current !== screen || !editing || !hasEditRole(authStore.getState())) return 'failed'
    setContextMenu(null)
    const handle = canvas.current
    if (handle?.flushLabelEditor?.() === false) return 'failed'
    const exported = handle?.exportScreen() ?? screen
    const anchor = session.beginSave(editSeqRef.current)
    if (!anchor) return 'failed'
    const merged = applyScreenMeta({ ...exported, revision: anchor.revision }, metaRef.current)
    // AI 应用后的首次保存标注来源：服务端据此把审计动作记为 `ai.apply`。
    const aiTxId = handle?.getUnsavedAiTxId() ?? 0
    const action = aiTxId ? 'ai.apply' : undefined
    setSaving(true)
    let version: ScreenVersion | undefined
    let keptDraft: boolean
    try {
      version = await apiClient.saveScreen(merged, anchor.etag, { force, action })
    } catch (cause) {
      if (cause instanceof ScreenConflictError) {
        if (hasEditRole(authStore.getState())) {
          setConflict(toConflictSummary(cause, merged))
        }
        return 'failed'
      }
      notify(`保存失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      keptDraft = session.endSave(version)
      setSaving(false)
    }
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
    setMode('edit')
    setFaceplate(null)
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
    if (!editing) return
    const onKey = (event: KeyboardEvent) => {
      const command = editorShortcut(event)
      if (!command || (command === 'clear' && (pickingElements || canvasHost.current?.hasAttribute('data-hmi-variable-drag')))) return
      if (tagManagerLifetime.current) {
        if (command === 'save') event.preventDefault()
        return
      }
      if (confirmRequest || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], .hmi-ai-model__panel, [role="menu"]')) return
      event.preventDefault()
      if (command === 'save') {
        save()
        return
      }
      if (pickingElements) return
      if (command === 'undo') runCanvasEdit((handle) => handle.undo())
      else if (command === 'redo') runCanvasEdit((handle) => handle.redo())
      else if (!event.repeat) runCanvasCommand(command)
    }
    const options = { capture: true }
    window.addEventListener('keydown', onKey, options)
    return () => window.removeEventListener('keydown', onKey, options)
  }, [confirmRequest, editing, pickingElements, runCanvasCommand, runCanvasEdit, save])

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
      if (devMode && project?.project.dataSourceMode === 'simulator' &&
        !roleAllows(auth.user?.role, 'engineer')) {
        notify('仿真面板需要工程师及以上账号，请先登录。', 'warn')
        openLogin('仿真写入与微波动需要工程师（engineer）或管理员（admin）账号。')
      }
      return
    }
    setSimulatorOpen((open) => !open)
  }, [auth.user?.role, devMode, notify, openLogin, project?.project.dataSourceMode, simulatorAvailable])

  // 仿真抽屉与 AI 侧栏互斥：打开仿真面板时收起 AI 侧栏。
  useEffect(() => {
    if (simulatorOpen) setAiOpen(false)
  }, [simulatorOpen])

  const changeDrift = async (enabled: boolean) => {
    if (!driftLoaded || driftPending) return
    const seq = ++driftSeqRef.current
    setDriftPending(true)
    try {
      const result = await apiClient.setSimulatorDrift(enabled)
      if (seq === driftSeqRef.current) setDrift(result.enabled)
      notify(result.enabled ? '已开启演示微波动，遥测曲线将缓慢起伏' : '已关闭演示微波动', 'success')
    } catch (cause) {
      notify(`微波动开关失败：${describeApiFailure(cause)}`, 'error')
    } finally {
      setDriftPending(false)
    }
  }

  const toggleMute = useCallback(() => {
    const next = alarmAudio.toggleMuted()
    setMuted(next)
    notify(next ? '告警音已静音' : '告警音已恢复', 'info')
  }, [notify])

  const ackAlarm = useCallback(async (alarm: AlarmEvent) => {
    if (!canAck) {
      notify('确认报警需要操作员及以上账号，请先登录。', 'warn')
      openLogin('确认报警需要操作员（operator）及以上账号。')
      return
    }
    setAckPending(true)
    try {
      await apiClient.ackAlarm(alarm.id)
      notify(`已确认报警 ${alarm.tagId}`, 'success')
    } catch (cause) {
      notify(`确认报警失败：${describeApiFailure(cause)}`, 'error')
    } finally {
      setAckPending(false)
    }
  }, [canAck, notify, openLogin])

  const logout = useCallback(async () => {
    loggingOutRef.current = true
    closeTagManager()
    closeAiForSession()
    try {
      // 先主动断开 WS，避免服务端吊销会话瞬间发出的 1008 竞态误触「会话已失效」弹窗。
      wsClient.disconnect()
      await authStore.logout()
      notify('已退出登录', 'info')
      const status = await session.refreshProject()
      if (status !== 'unauthorized') wsClient.connect()
    } catch (cause) {
      wsClient.connect()
      notify(`退出登录失败：${describeApiFailure(cause)}`, 'error')
    } finally {
      loggingOutRef.current = false
    }
  }, [closeAiForSession, closeTagManager, notify, session])

  const onLoginSuccess = useCallback((username: string) => {
    notify(`已登录：${username}`, 'success')
    setLoginHint(null)
    if (!projectReadyForRealtime) {
      session.retry()
      return
    }
    if (session.retainedDraft && !editing) void reloadScreen()
  }, [editing, notify, projectReadyForRealtime, reloadScreen, session.retainedDraft, session.retry])

  const openAudit = useCallback(() => {
    if (!canAudit) {
      notify('审计查询需要操作员及以上账号，请先登录。', 'warn')
      openLogin('审计查询需要操作员（operator）及以上账号。')
      return
    }
    setAlarmDrawerOpen(false)
    setAiOpen(false)
    setAuditDrawerOpen((open) => !open)
  }, [canAudit, notify, openLogin])

  const toggleAlarmDrawer = useCallback(() => {
    setAuditDrawerOpen(false)
    // 右侧抽屉互斥：打开报警中心必须收起 AI 侧栏，避免两侧栏叠加挤占画布。
    setAiOpen(false)
    setAlarmDrawerOpen((open) => !open)
  }, [])

  const resolvedDraftScreen = screen
    ? (draftScreen && draftScreen.id === screen.id ? draftScreen
      : draft && draft.id === screen.id ? draft : screen)
    : (draftScreen ?? draft)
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
        onClose={() => { setLoginOpen(false); setLoginHint(null) }}
        onSuccess={onLoginSuccess}
      />
    </ButtonTitleTooltips>
  )

  if (session.loading || session.authRequired || session.error || !project || !screen) {
    return (
      <div className="hmi-app" data-mode={params.embed ? 'embed' : 'run'}>
        {session.loading
          ? <div className="hmi-boot"><span className="hmi-boot__spinner" aria-hidden="true" />正在加载工程…</div>
          : (
            <div className="hmi-boot hmi-boot--error" role="alert">
              <span>{session.authRequired ? '此工程需要登录后才能查看。' : `工程加载失败：${session.error ?? '缺少画面数据'}`}</span>
              {session.authRequired && !params.embed && (
                <button type="button" className="hmi-btn hmi-btn--primary" onClick={() => openLogin()}>立即登录</button>
              )}
              <button type="button" className="hmi-btn" onClick={session.retry}>重试</button>
            </div>
          )}
        {loginModal}
      </div>
    )
  }

  // 受控真机只读门控：默认关闭显式开关时 live 工程仍强制只读，FaceplateHost 与运行快捷栏共用同一判定。
  const requireVersionContext = project.project.dataSourceMode === 'live'
  const writeReadonly = params.readonly || session.reconnectUnverified ||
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

  const runCanvas = (
    <HmiCanvas
      ref={canvas}
      screen={screen}
      mode={editing ? 'edit' : 'run'}
      sessionVersion={auth.sessionVersion}
      embed={params.embed}
      tagsMap={session.tagsMap}
      store={realtimeStore}
      onOpenFaceplate={openFaceplate}
      focusedRunNodeId={focusedRunNodeId}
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
        onOpenAll={() => { setAuditDrawerOpen(false); setAlarmDrawerOpen(true) }}
        onToggleMute={toggleMute}
        onDismiss={() => setBannerDismissed(true)}
      />
    )
    : null

  const stackedOverlays = !params.embed
    ? (
      <ScreenOverlays
        conflict={editing ? conflict : null}
        pendingReload={session.pendingReload}
        reloadError={session.reloadError}
        saving={saving}
        leading={alarmBanner}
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

  return (
    <div className="hmi-app" data-mode={params.embed ? 'embed' : editing ? 'edit' : 'run'}>
      {params.embed
        ? null
        : (
          <TopBar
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
            diagnosticErrors={diagnosticReport?.errorCount ?? null}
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
            onOpenTagManager={tagManagerAvailable ? openTagManager : undefined}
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
        {editing
          ? (
            <EditorShell
              screen={screen}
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
              onInspectMember={(nodeId) => canvas.current?.focusGroupMember(nodeId)}
              onReturnToGroup={(groupId) => canvas.current?.focusGroup(groupId)}
              onBatchEdit={batchEdit}
              onAddVariable={addVariable}
              onBeginVariableDrag={beginVariableDrag}
              onUpdateNode={updateNode}
              onUpdateEdge={updateEdge}
              onBindTag={bindTag}
              onSwapWidget={swapWidget}
              onMetaChange={updateMeta}
              onNotify={notify}
            >
              {runCanvas}
            </EditorShell>
          )
          : (
            <div ref={canvasHost} className="hmi-stage">
              {runCanvas}
              {stackedOverlays}
            </div>
          )}

        {!editing
          ? (
            <ZoomBar
              zoomLabel={zoomLabel}
              variant={params.embed ? 'embed' : 'run'}
              onZoomIn={() => canvas.current?.zoomIn()}
              onZoomOut={() => canvas.current?.zoomOut()}
              onZoomToFit={() => canvas.current?.zoomToFit()}
            />
          )
          : null}

        {simulatorOpen && simulatorAvailable
          ? (
            <ButtonTitleTooltips>
              <SimulatorDrawer
                tags={simulatorTags}
                values={simulatorValues}
                drift={drift}
                driftPending={driftPending || !driftLoaded}
                onDriftChange={(enabled) => { void changeDrift(enabled) }}
                onClose={() => setSimulatorOpen(false)}
                onNotify={notify}
              />
            </ButtonTitleTooltips>
          )
          : null}

        {!params.embed && alarmDrawerOpen
          ? (
            <AlarmDrawer
              open={alarmDrawerOpen}
              activeAlarms={activeAlarms}
              canAck={canAck}
              onClose={() => setAlarmDrawerOpen(false)}
              onNotify={notify}
            />
          )
          : null}

        {!params.embed && auditDrawerOpen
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
        <DiagnosticsDialog
          open={diagnostics.open}
          report={diagnosticReport}
          loading={diagnostics.loading}
          onRefresh={() => { void diagnostics.refresh() }}
          onClose={diagnostics.close}
        />
      </ButtonTitleTooltips>

      {loginModal}

      {tagManagerOpen && tagManagerSession && (
        <TagManagementDialog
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

      {!params.embed && usersOpen && roleAllows(auth.user?.role, 'admin')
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

      {confirmRequest && (mode !== 'edit' || canEdit)
        ? <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(null)} />
        : null}
    </div>
  )
}

/** 统一把 API 失败转成可读文案，区分 401/403 与其它错误。 */
function describeApiFailure(cause: unknown): string {
  if (cause && typeof cause === 'object' && 'status' in cause) {
    const status = (cause as { status?: unknown }).status
    if (status === 401) return '登录已失效，请重新登录（401）'
    if (status === 403) return '当前账号无权执行该操作（403）'
    if (status === 404) return '目标记录不存在（404）'
    if (typeof status === 'number') return `HTTP ${status}`
  }
  if (cause instanceof Error) return cause.message
  return String(cause)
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
