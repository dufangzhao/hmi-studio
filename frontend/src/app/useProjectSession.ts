import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScreenConflictError } from '../contracts'
import type {
  DataSourceMode, DiagnosticItem, ProjectResponse, ScreenJson, ScreenVersion, TagDefinition, TagsJson, TagsResponse, TagsVersion,
} from '../contracts'
import { setTagsMapUnitsVerified } from '../core/tagCatalogFreshness'
import { resolveDestination } from '../core/screenTarget'
import { apiClient, HmiApiError, HmiReadConnectionError, MissingTagsEtagError } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { readCurrentWorkspaceLocation } from '../services/workspaceScope'
import { createScreenSync, sameEtag } from './screenSync'
import type { ReloadHint, ScreenBaseline } from './screenSync'

export interface ProjectReloadError {
  file: string
  message: string
  diagnostics: DiagnosticItem[]
}

/**
 * 读取点表 + `ETag`。
 *
 * `ETag` 缺失时仍返回点表本体（只读展示不受影响），`etag` 退化为 `null`：
 * 点表提案应用会在缺少凭据时明确拒绝，而不是拿空值去做 `If-Match`。
 */
async function loadTagsVersion(): Promise<{ tags: TagsResponse; etag: string | null }> {
  try {
    return await apiClient.getTagsVersion()
  } catch (cause) {
    if (cause instanceof MissingTagsEtagError) return { tags: await apiClient.getTags(), etag: null }
    throw cause
  }
}

interface RefreshProjectOptions {
  clearOnFailure?: boolean
  loadMissing?: boolean
  shouldContinue?: () => boolean
}

type ScreenRead = { kind: 'switch'; token?: object } | { kind: 'reload' }

export interface ProjectSession {
  controlRulesVerified: boolean
  sourceModeMismatch: boolean
  loading: boolean
  bootRetry: number
  error: string | null
  errorStatus: number | null
  authRequired: boolean
  switching: boolean
  isSwitching: () => boolean
  screenBusy: boolean
  isScreenBusy: () => boolean
  project: ProjectResponse | null
  readProject: () => ProjectResponse | null
  projectAcceptSeq: number
  readProjectAcceptSeq: () => number
  readLoadingScreenId: () => string | null
  tags: TagsResponse | null
  /** Latest known tag catalog version from a GET or reload notification. */
  tagsEtag: string | null
  readTagsEtag: () => string | null
  tagsMap: ReadonlyMap<string, TagDefinition>
  screen: ScreenJson | null
  /** Latest known disk version, even when the working draft was kept during a reload. */
  observedScreenEtag: string | null
  readScreenVersions: () => { screenId: string | null; etag: string | null; observedEtag: string | null }
  revision: number | null
  retainedDraft: boolean
  activeScreenId: string | null
  /** 严格画面校验模式下，请求了不存在的主画面编号（不静默回落到 defaultScreen）。 */
  missingRequestedScreenId: string | null
  /** 当前活动画面收到新 ETag 重载通知且正在拉取新版画面。 */
  reloadingScreen: boolean
  pendingReload: ReloadHint | null
  reloadError: ProjectReloadError | null
  reconnectUnverified: boolean
  /** 非脏态下被外部变更自动热重载的累计次数，供壳层弹轻量 Toast。 */
  autoSyncCount: number
  retry: () => void
  switchScreen: (
    screenId: string,
    guardEditSeq?: number,
    shouldContinue?: () => boolean,
    switchToken?: object,
  ) => Promise<boolean>
  cancelScreenSwitch: (expectedToken: object) => void
  reloadScreen: () => Promise<boolean>
  refreshTags: () => Promise<void>
  readTagCatalog: (signal: AbortSignal) => Promise<TagsVersion>
  saveTagCatalog: (catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>
  refreshProject: (options?: RefreshProjectOptions) => Promise<'ok' | 'unauthorized' | 'error' | 'stale'>
  clearForAccessLoss: (reason: 'unauthorized' | 'forbidden', message?: string) => void
  markActiveScreenMissing: (screenId: string) => void
  cancelPendingScreenOps: () => void
  readSessionGeneration: () => number
  beginSave: (saveStartSeq: number) => { etag: string; revision: number } | undefined
  currentSaveToken: () => object | undefined
  isSaveActive: (token: object | undefined) => boolean
  endSave: (version?: ScreenVersion, token?: object) => boolean
  dismissPendingReload: () => void
  dismissReloadError: () => void
}

interface SessionOptions {
  requestedScreenId: string | null
  /** URL 查询串是否显式包含 `screen` 参数（用于拦截 `?mode=display&screen=` 空值）。 */
  requestedScreenProvided?: boolean
  /** 监控展示态开启严格校验：当 `?screen=` 指定的画面不存在时，不回退到 defaultScreen。 */
  strictScreen?: boolean
  /** 监控大屏态对服务晚启或 503 持续低频重试，不提前停止自动恢复。 */
  persistentBootRetry?: boolean
  readEdits: () => { editSeq: number; dirty: boolean }
  onAdoptScreen: (screen: ScreenJson) => void
  onProjectAccepted?: (project: ProjectResponse) => void
}

export function useProjectSession({
  requestedScreenId, requestedScreenProvided = false, strictScreen = false, persistentBootRetry = false,
  readEdits, onAdoptScreen, onProjectAccepted,
}: SessionOptions): ProjectSession {
  const [project, setProjectState] = useState<ProjectResponse | null>(null)
  const projectRef = useRef<ProjectResponse | null>(null)
  const [projectAcceptSeq, setProjectAcceptSeq] = useState(0)
  const projectAcceptSeqRef = useRef(0)
  const setProject = useCallback((next: ProjectResponse | null) => {
    projectRef.current = next
    setProjectState(next)
    if (next !== null) {
      projectAcceptSeqRef.current += 1
      setProjectAcceptSeq(projectAcceptSeqRef.current)
      // React 可能合并多次渲染。每次接受工程时同步通知，保留中间发生的删除和恢复。
      onProjectAccepted?.(next)
    }
  }, [onProjectAccepted])
  const readProject = useCallback(() => projectRef.current, [])
  const readProjectAcceptSeq = useCallback(() => projectAcceptSeqRef.current, [])
  const [tags, setTags] = useState<TagsResponse | null>(null)
  const tagsRef = useRef<TagsResponse | null>(null)
  const [tagsEtag, setTagsEtag] = useState<string | null>(null)
  const tagsEtagRef = useRef<string | null>(null)
  const [baseline, setBaseline] = useState<ScreenBaseline | null>(null)
  const baselineRef = useRef<ScreenBaseline | null>(null)
  const [observedScreenEtag, setObservedScreenEtag] = useState<string | null>(null)
  const observedScreenEtagRef = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorStatus, setErrorStatus] = useState<number | null>(null)
  const [authRequired, setAuthRequired] = useState(false)
  const [missingRequestedScreenId, setMissingRequestedScreenId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [screenRead, setScreenReadState] = useState<ScreenRead | null>(null)
  const screenReadRef = useRef<ScreenRead | null>(null)
  const setScreenRead = useCallback((next: ScreenRead | null) => {
    screenReadRef.current = next
    setScreenReadState(next)
  }, [])
  const sessionGenerationRef = useRef(0)
  const readSessionGeneration = useCallback(() => sessionGenerationRef.current, [])
  const [controlRulesVerified, setControlRulesVerified] = useState(false)
  const [streamMode, setStreamMode] = useState<DataSourceMode>()
  const [reloadingScreen, setReloadingScreen] = useState(false)
  const [pendingReload, setPendingReload] = useState<ReloadHint | null>(null)
  const [reloadError, setReloadError] = useState<ProjectReloadError | null>(null)
  const [reconnectUnverified, setReconnectUnverified] = useState(false)
  const [autoSyncCount, setAutoSyncCount] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [bootRetry, setBootRetry] = useState(0)
  const observeTagsEtag = useCallback((etag: string | null) => {
    tagsEtagRef.current = etag
    setTagsEtag(etag)
  }, [])
  const readTagsEtag = useCallback(() => tagsEtagRef.current, [])
  const observeScreenEtag = useCallback((etag: string | null) => {
    observedScreenEtagRef.current = etag
    setObservedScreenEtag(etag)
  }, [])
  const readScreenVersions = useCallback(() => ({
    screenId: baselineRef.current?.screen.id ?? null,
    etag: baselineRef.current?.etag ?? null,
    observedEtag: observedScreenEtagRef.current,
  }), [])

  const syncRef = useRef<ReturnType<typeof createScreenSync>>()
  if (!syncRef.current) {
    syncRef.current = createScreenSync({
      getScreen: apiClient.getScreen,
      readEdits,
      setBaseline(next, replaceDraft) {
        const changedScreen = baselineRef.current?.screen.id !== next.screen.id
        baselineRef.current = next
        setMissingRequestedScreenId(null)
        observeScreenEtag(next.etag)
        if (replaceDraft) onAdoptScreen(next.screen)
        setBaseline(next)
        // 与 loadScreen 的最后一次有效性检查、采用画面在同一次同步调用中完成。
        if (changedScreen) {
          setReloadError(null)
          wsClient.subscribeScreen(next.screen.id)
        }
      },
      setPendingReload(hint) {
        if (hint) observeScreenEtag(hint.etag)
        setPendingReload(hint)
      },
      onAutoSync: () => setAutoSyncCount((count) => count + 1),
      setReconnectUnverified,
      setReloadingScreen,
    })
  }
  const sync = syncRef.current
  const readLoadingScreenId = useCallback(() => sync.loadingScreenId(), [sync])
  const isSwitching = useCallback(() => screenReadRef.current?.kind === 'switch', [])
  const isScreenBusy = useCallback(() => screenReadRef.current !== null || sync.isBusy(), [sync])

  const tagReads = useRef({ issued: 0, accepted: 0 })
  const tagTrustEpoch = useRef(0)
  const projectRefresh = useRef(0)
  const initializedRef = useRef(false)
  const subscriptionReady = useRef(false)
  const tagsMapRef = useRef<ReadonlyMap<string, TagDefinition>>(new Map())
  const tagsUnitsVerifiedRef = useRef(false)
  const publishedTagsEtagRef = useRef<string | null>(null)

  const invalidateTagUnits = useCallback(() => {
    // 断线、重连、新版本通知与清理均推进核验代次，使更早发起的保存在途响应无权恢复可信单位。
    tagTrustEpoch.current += 1
    tagsUnitsVerifiedRef.current = false
    setTagsMapUnitsVerified(tagsMapRef.current, false)
  }, [])

  const publishTags = useCallback((request: number, next: { tags: TagsResponse; etag: string | null }) => {
    if (request <= tagReads.current.accepted) return false
    // 已观测到更新的点表版本通知时，若返回仍是已被取代的旧 ETag，不得当成新版本恢复单位可信度。
    const observed = tagsEtagRef.current
    const published = publishedTagsEtagRef.current
    if (
      next.etag !== null &&
      observed !== null &&
      published !== null &&
      !sameEtag(observed, published) &&
      sameEtag(next.etag, published)
    ) {
      return false
    }
    tagReads.current.accepted = request
    tagsUnitsVerifiedRef.current = true
    publishedTagsEtagRef.current = next.etag
    // 点表本体与版本凭据必须来自同一次读取：头部 ETag 可用时同步写入 tagsEtag 字段，
    // 避免读取方在 `tags` 与 `tagsEtag` 之间看到不同版本的组合。
    // 每次发布构造新对象引用，保证重连核验返回相同 ETag 时也能产出已核验的新 tagsMap。
    const nextTags = next.etag === null ? { ...next.tags } : { ...next.tags, tagsEtag: next.etag }
    tagsRef.current = nextTags
    setTags(nextTags)
    observeTagsEtag(next.etag)
    return true
  }, [observeTagsEtag])

  const refreshTags = useCallback(async () => {
    const request = ++tagReads.current.issued
    try {
      // 必须走带 `ETag` 的版本入口：点表提案应用依赖最新乐观锁凭据。
      publishTags(request, await loadTagsVersion())
    } catch {
      /* 静默刷新：失败时保留上一份点表，避免打断操作员。 */
    }
  }, [publishTags])

  const readTagCatalog = useCallback(async (signal: AbortSignal) => {
    for (;;) {
      signal.throwIfAborted()
      const request = ++tagReads.current.issued
      const version = await apiClient.getTagsVersion(undefined, signal)
      signal.throwIfAborted()
      if (publishTags(request, version)) return version
      // A save or reload superseded this read while it was in flight.
      if (tagsEtagRef.current && sameEtag(tagsEtagRef.current, version.etag)) return version
    }
  }, [publishTags])

  const saveTagCatalog = useCallback(async (catalog: TagsJson, etag: string, signal: AbortSignal) => {
    const saveEpoch = tagTrustEpoch.current
    const observedBeforeSave = tagsEtagRef.current
    const saved = await apiClient.saveTagCatalog(catalog, etag, signal)
    signal.throwIfAborted()
    const version = { tags: { ...saved.tags, values: {} }, etag: saved.etag }
    // 保存发起后若发生断线、重连、新版本更新或会话清理，迟到的旧 PUT 响应不得恢复单位可信度或覆盖新点表。
    if (tagTrustEpoch.current !== saveEpoch) return version
    const observed = tagsEtagRef.current
    // A newer notice or read can arrive after the write and before its HTTP response.
    // Keep that observation in the app, but give the dialog the version it actually saved.
    if (!observed || observed === observedBeforeSave || sameEtag(observed, etag) || sameEtag(observed, version.etag)) {
      publishTags(++tagReads.current.issued, version)
    }
    return version
  }, [publishTags])

  const cancelPendingScreenOps = useCallback(() => {
    sessionGenerationRef.current += 1
    setScreenRead(null)
    sync.cancelInFlightOperations()
  }, [setScreenRead, sync])

  const clearSessionData = useCallback(() => {
    sessionGenerationRef.current += 1
    setScreenRead(null)
    sync.resetSession()
    tagReads.current.accepted = tagReads.current.issued
    publishedTagsEtagRef.current = null
    invalidateTagUnits()
    initializedRef.current = false
    subscriptionReady.current = false
    setStreamMode(undefined)
    setControlRulesVerified(false)
    setProject(null)
    tagsRef.current = null
    setTags(null)
    observeTagsEtag(null)
    baselineRef.current = null
    setBaseline(null)
    setMissingRequestedScreenId(null)
    observeScreenEtag(null)
    setPendingReload(null)
    realtimeStore.clearAlarms()
    wsClient.disconnect()
  }, [invalidateTagUnits, observeScreenEtag, observeTagsEtag, setProject, setScreenRead, sync])

  const markActiveScreenMissing = useCallback((screenId: string) => {
    setScreenRead(null)
    sync.resetSession()
    baselineRef.current = null
    setBaseline(null)
    observeScreenEtag(null)
    setPendingReload(null)
    setMissingRequestedScreenId(screenId)
  }, [observeScreenEtag, setScreenRead, sync])

  const clearForAccessLoss = useCallback((reason: 'unauthorized' | 'forbidden', message?: string) => {
    projectRefresh.current += 1
    clearSessionData()
    setLoading(false)
    if (reason === 'unauthorized') {
      setError(null)
      setErrorStatus(401)
      setAuthRequired(true)
    } else {
      setAuthRequired(false)
      setErrorStatus(403)
      setError(message ?? '当前账号无权访问该工程（个人工程仅所属工程师或管理员可访问）。')
    }
  }, [clearSessionData])

  const refreshProject = useCallback(async (
    options?: RefreshProjectOptions,
  ): Promise<'ok' | 'unauthorized' | 'error' | 'stale'> => {
    const scope = readCurrentWorkspaceLocation()
    if (scope.kind === 'invalid') {
      projectRefresh.current += 1
      clearSessionData()
      setLoading(false)
      setAuthRequired(false)
      setError(scope.reason)
      setErrorStatus(400)
      return 'error'
    }
    const request = ++projectRefresh.current
    // 请求所属操作可能已失去权限。必须在发布工程前检查，否则会间接触发诊断和自动切屏。
    const isStale = () => request !== projectRefresh.current || options?.shouldContinue?.() === false
    try {
      const next = await apiClient.getProject()
      if (isStale()) return 'stale'
      if (options?.loadMissing && (!baselineRef.current || !tagsRef.current)) {
        const screens = next.project.screens
        const resolvedRequested = resolveDestination(screens, requestedScreenId, strictScreen ? 'screen' : undefined)
        const tagsRequest = ++tagReads.current.issued
        const strictExplicitScreen = strictScreen && (requestedScreenProvided || requestedScreenId !== null)
        if (strictExplicitScreen && (requestedScreenId === null || resolvedRequested === null)) {
          const tagsVersion = await loadTagsVersion()
          if (isStale()) return 'stale'
          setProject(next)
          publishTags(tagsRequest, tagsVersion)
          setMissingRequestedScreenId(requestedScreenId ?? '（空画面编号）')
          initializedRef.current = true
          setControlRulesVerified(subscriptionReady.current)
          setAuthRequired(false)
          setError(null)
          setErrorStatus(null)
          setLoading(false)
          return 'ok'
        }
        const initialId = resolvedRequested ?? next.project.defaultScreen
        const [tagsVersion, version] = await Promise.all([
          loadTagsVersion(),
          apiClient.getScreen(initialId),
        ])
        if (isStale()) return 'stale'
        setProject(next)
        publishTags(tagsRequest, tagsVersion)
        setMissingRequestedScreenId(null)
        sync.adoptScreen(version)
        initializedRef.current = true
        setControlRulesVerified(subscriptionReady.current)
        setAuthRequired(false)
        setError(null)
        setErrorStatus(null)
        setLoading(false)
        return 'ok'
      }
      setProject(next)
      setControlRulesVerified(subscriptionReady.current)
      setAuthRequired(false)
      setError(null)
      setErrorStatus(null)
      return 'ok'
    } catch (cause) {
      if (isStale()) return 'stale'
      if (cause instanceof HmiApiError && cause.status === 401) {
        clearSessionData()
        setLoading(false)
        setError(null)
        setErrorStatus(401)
        setAuthRequired(true)
        return 'unauthorized'
      }
      if (scope.kind === 'workspace' &&
        (options?.clearOnFailure === true || (cause instanceof HmiApiError && (cause.status === 403 || cause.status === 404)))) {
        // 个人工程权限被收回、跨账号切号核验失败（含 500/网络异常）或版本不存在时立即退出缓存视图，防止残留他人工程数据。
        clearSessionData()
        setLoading(false)
        setAuthRequired(false)
        setError(describeError(cause))
        setErrorStatus(cause instanceof HmiApiError ? cause.status : null)
        return 'error'
      }
      return 'error'
    }
  }, [clearSessionData, publishTags, requestedScreenId, requestedScreenProvided, setProject, strictScreen, sync])

  useEffect(() => {
    let cancelled = false
    let needsReconnectSync = false
    setBootRetry(0)
    initializedRef.current = false
    subscriptionReady.current = false
    setControlRulesVerified(false)
    const scope = readCurrentWorkspaceLocation()
    if (scope.kind === 'invalid') {
      clearSessionData()
      setAuthRequired(false)
      setError(scope.reason)
      setErrorStatus(400)
      setLoading(false)
      return
    }
    const offStatus = wsClient.onConnectionStatus((status) => {
      if (!initializedRef.current) return
      if (status === 'reconnecting' || status === 'disconnected') {
        subscriptionReady.current = false
        setStreamMode(undefined)
        projectRefresh.current += 1
        setControlRulesVerified(false)
        needsReconnectSync = true
        // 断线期间可能错过点表变更通知：立即作废更早在途读取并停用旧单位，不清空旧变量列表与草稿。
        tagReads.current.accepted = tagReads.current.issued
        invalidateTagUnits()
      }
    })
    // The server registers the subscription before sending its first tag snapshot.
    // An open socket alone leaves a gap in which a different screen can gain an inhibit.
    const offSnapshot = wsClient.onFrame(frame => {
      if (!initializedRef.current || frame.type !== 'tag_snapshot') return
      setStreamMode(frame.payload.dataSourceMode)
      if (subscriptionReady.current) return
      subscriptionReady.current = true
      tagReads.current.accepted = tagReads.current.issued
      invalidateTagUnits()
      if (needsReconnectSync) void sync.onReconnect()
      needsReconnectSync = false
      void refreshProject()
      void refreshTags()
    })
    const unbind = realtimeStore.bind(wsClient)
    setLoading(true)
    setError(null)
    setErrorStatus(null)
    setAuthRequired(false)
    setMissingRequestedScreenId(null)

    // Only retry the initial reads. A newer session, access check or manual retry supersedes this one.
    const bootRequest = ++projectRefresh.current
    const delays = persistentBootRetry ? [1000, 2000, 4000, 5000] : [1000, 2000, 4000]
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const boot = async (retries: number) => {
      if (cancelled || projectRefresh.current !== bootRequest) return
      try {
        const projectResponse = await apiClient.getProject()
        if (cancelled || projectRefresh.current !== bootRequest) return
        const screens = projectResponse.project.screens
        const resolvedRequested = resolveDestination(screens, requestedScreenId, strictScreen ? 'screen' : undefined)
        const tagsRequest = ++tagReads.current.issued
        const strictExplicitScreen = strictScreen && (requestedScreenProvided || requestedScreenId !== null)
        if (strictExplicitScreen && (requestedScreenId === null || resolvedRequested === null)) {
          const tagsVersion = await loadTagsVersion()
          if (cancelled || projectRefresh.current !== bootRequest) return
          setProject(projectResponse)
          publishTags(tagsRequest, tagsVersion)
          setMissingRequestedScreenId(requestedScreenId ?? '（空画面编号）')
          initializedRef.current = true
          wsClient.connect()
        } else {
          const initialId = resolvedRequested ?? projectResponse.project.defaultScreen
          const [tagsVersion, version] = await Promise.all([
            loadTagsVersion(),
            apiClient.getScreen(initialId),
          ])
          if (cancelled || projectRefresh.current !== bootRequest) return
          setProject(projectResponse)
          publishTags(tagsRequest, tagsVersion)
          setMissingRequestedScreenId(null)
          sync.adoptScreen(version)
          initializedRef.current = true
          wsClient.connect()
        }
      } catch (cause) {
        if (cancelled || projectRefresh.current !== bootRequest) return
        const retryable = cause instanceof HmiReadConnectionError ||
          (cause instanceof HmiApiError && (cause.status === 502 || cause.status === 503 || cause.status === 504))
        if (retryable && (persistentBootRetry || retries < delays.length)) {
          setBootRetry(retries + 1)
          const delay = delays[Math.min(retries, delays.length - 1)]
          retryTimer = setTimeout(() => void boot(retries + 1), delay)
          return
        }
        if (cause instanceof HmiApiError && cause.status === 401) {
          setErrorStatus(401)
          setAuthRequired(true)
          wsClient.disconnect()
        } else {
          setErrorStatus(cause instanceof HmiApiError ? cause.status : null)
          setError(describeError(cause))
        }
      }
      if (!cancelled && projectRefresh.current === bootRequest) setLoading(false)
    }
    void boot(0)

    return () => {
      cancelled = true
      clearTimeout(retryTimer)
      offStatus()
      offSnapshot()
      initializedRef.current = false
      subscriptionReady.current = false
      sync.cancelAutoReloads()
      tagReads.current.accepted = tagReads.current.issued
      publishedTagsEtagRef.current = null
      invalidateTagUnits()
      projectRefresh.current += 1
      unbind()
      wsClient.disconnect()
    }
  }, [requestedScreenId, requestedScreenProvided, strictScreen, persistentBootRetry, attempt, clearSessionData, invalidateTagUnits, publishTags, refreshProject, refreshTags, setProject, sync])

  // 手动重载和切屏共用忙碌状态。失败也要通知界面，旧读取不能清除新请求。
  const loadScreen = useCallback(async (
    read: ScreenRead,
    screenId: string,
    guardEditSeq?: number,
    shouldContinue?: () => boolean,
  ) => {
    if (isScreenBusy() || shouldContinue?.() === false) return false
    setScreenRead(read)
    try {
      return await sync.loadScreen(screenId, guardEditSeq, shouldContinue)
    } finally {
      if (screenReadRef.current === read) setScreenRead(null)
    }
  }, [isScreenBusy, setScreenRead, sync])

  const reloadScreen = useCallback(() => {
    const screenId = sync.activeScreenId()
    return screenId ? loadScreen({ kind: 'reload' }, screenId) : Promise.resolve(false)
  }, [loadScreen, sync])

  const cancelScreenSwitch = useCallback((expectedToken: object) => {
    const read = screenReadRef.current
    if (read?.kind !== 'switch' || read.token !== expectedToken || sync.loadingScreenId() === null) return
    setScreenRead(null)
    sync.cancelLoading()
  }, [setScreenRead, sync])

  const switchScreen = useCallback((
    screenId: string,
    guardEditSeq?: number,
    shouldContinue?: () => boolean,
    switchToken?: object,
  ) => {
    if (screenId === sync.activeScreenId()) return Promise.resolve(true)
    return loadScreen({ kind: 'switch', token: switchToken }, screenId, guardEditSeq, shouldContinue)
  }, [loadScreen, sync])

  const dismissPendingReload = useCallback(() => setPendingReload(null), [])
  const dismissReloadError = useCallback(() => setReloadError(null), [])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  useEffect(() => wsClient.onFrame((frame) => {
    if (frame.type === 'project_reload_error') {
      setReloadError({
        file: frame.payload.file,
        message: frame.payload.message,
        diagnostics: frame.payload.diagnostics,
      })
      return
    }
    if (frame.type !== 'project_reloaded') return
    // 任何一次合法重载都意味着磁盘重新可用，坏 JSON 诊断条自动消除。
    setReloadError(null)
    const payload = frame.payload
    // Even a different screen can change the inhibits on this screen's commands.
    if (payload.scope === 'screen' || payload.scope === 'project' || payload.scope === 'tags') {
      setControlRulesVerified(false)
      void refreshProject()
    }
    if (payload.scope === 'screen') {
      const active = payload.screenId === baselineRef.current?.screen.id
      if (active && typeof payload.etag === 'string') observeScreenEtag(payload.etag)
      void sync.onReload(payload)
      return
    }
    if (payload.scope === 'tags') {
      const hasEtag = typeof payload.etag === 'string' && payload.etag.length > 0
      const matchesPublished = hasEtag && publishedTagsEtagRef.current !== null &&
        sameEtag(publishedTagsEtagRef.current, payload.etag)
      if (!matchesPublished || !tagsUnitsVerifiedRef.current) {
        // 新版本通知立即作废更早在途读取并使旧单位不可用于同期判断，同时保留旧变量列表与编辑草稿。
        tagReads.current.accepted = tagReads.current.issued
        invalidateTagUnits()
      }
      if (hasEtag) {
        const observed = tagsEtagRef.current
        if (!observed || !sameEtag(observed, payload.etag)) {
          observeTagsEtag(payload.etag)
        }
      }
      void refreshTags()
      return
    }
  }), [invalidateTagUnits, observeScreenEtag, observeTagsEtag, refreshProject, refreshTags, sync])

  const tagsMap = useMemo(() => {
    const map = new Map((tags?.tags ?? []).map((tag) => [tag.id, tag]))
    setTagsMapUnitsVerified(map, tags !== null && tagsUnitsVerifiedRef.current)
    return map
  }, [tags])
  tagsMapRef.current = tagsMap
  const sourceModeMismatch = streamMode !== undefined && streamMode !== project?.project.dataSourceMode

  return {
    loading, bootRetry, error, errorStatus, authRequired, project, readProject,
    switching: screenRead?.kind === 'switch', isSwitching,
    screenBusy: screenRead !== null || sync.isBusy(), isScreenBusy,
    projectAcceptSeq, readProjectAcceptSeq, readLoadingScreenId,
    tags, tagsEtag, readTagsEtag, tagsMap,
    sourceModeMismatch,
    controlRulesVerified: controlRulesVerified && tagsUnitsVerifiedRef.current && !sourceModeMismatch,
    screen: baseline?.screen ?? null,
    observedScreenEtag,
    readScreenVersions,
    revision: baseline?.revision ?? null,
    retainedDraft: baseline?.retainedDraft ?? false,
    activeScreenId: baseline?.screen.id ?? null,
    missingRequestedScreenId,
    reloadingScreen,
    pendingReload, reloadError, reconnectUnverified,
    retry, switchScreen, cancelScreenSwitch, reloadScreen, refreshTags, readTagCatalog, saveTagCatalog, refreshProject, clearForAccessLoss, markActiveScreenMissing,
    cancelPendingScreenOps, readSessionGeneration,
    beginSave: sync.beginSave, currentSaveToken: sync.currentSaveToken, isSaveActive: sync.isSaveActive, endSave: sync.endSave,
    dismissPendingReload, dismissReloadError, autoSyncCount,
  }
}

export function describeError(cause: unknown): string {
  if (cause instanceof ScreenConflictError) return cause.message
  if (cause instanceof HmiApiError) {
    if (cause.serverMessage) return cause.serverMessage
    if (cause.status === 403) return '当前账号无权访问该工程（个人工程仅所属工程师或管理员可访问）。'
    if (cause.status === 404) return '未找到指定的工程或发布版本。'
  }
  if (cause instanceof Error) return cause.message
  return String(cause)
}
