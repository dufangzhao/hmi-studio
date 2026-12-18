import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScreenConflictError } from '../contracts'
import type {
  DiagnosticItem, ProjectResponse, ScreenJson, ScreenVersion, TagDefinition, TagsJson, TagsResponse, TagsVersion,
} from '../contracts'
import { apiClient, HmiApiError, MissingTagsEtagError } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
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

export interface ProjectSession {
  loading: boolean
  error: string | null
  authRequired: boolean
  switching: boolean
  project: ProjectResponse | null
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
  /** 当前活动画面收到新 ETag 重载通知且正在拉取新版画面。 */
  reloadingScreen: boolean
  pendingReload: ReloadHint | null
  reloadError: ProjectReloadError | null
  reconnectUnverified: boolean
  /** 非脏态下被外部变更自动热重载的累计次数，供壳层弹轻量 Toast。 */
  autoSyncCount: number
  retry: () => void
  switchScreen: (screenId: string) => Promise<boolean>
  reloadScreen: () => Promise<boolean>
  refreshTags: () => Promise<void>
  readTagCatalog: (signal: AbortSignal) => Promise<TagsVersion>
  saveTagCatalog: (catalog: TagsJson, etag: string, signal: AbortSignal) => Promise<TagsVersion>
  refreshProject: () => Promise<'ok' | 'unauthorized' | 'error'>
  beginSave: (saveStartSeq: number) => { etag: string; revision: number } | undefined
  endSave: (version?: ScreenVersion) => boolean
  dismissPendingReload: () => void
  dismissReloadError: () => void
}

interface SessionOptions {
  requestedScreenId: string | null
  readEdits: () => { editSeq: number; dirty: boolean }
  onAdoptScreen: (screen: ScreenJson) => void
}

export function useProjectSession({ requestedScreenId, readEdits, onAdoptScreen }: SessionOptions): ProjectSession {
  const [project, setProject] = useState<ProjectResponse | null>(null)
  const [tags, setTags] = useState<TagsResponse | null>(null)
  const [tagsEtag, setTagsEtag] = useState<string | null>(null)
  const tagsEtagRef = useRef<string | null>(null)
  const [baseline, setBaseline] = useState<ScreenBaseline | null>(null)
  const baselineRef = useRef<ScreenBaseline | null>(null)
  const [observedScreenEtag, setObservedScreenEtag] = useState<string | null>(null)
  const observedScreenEtagRef = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [authRequired, setAuthRequired] = useState(false)
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState(false)
  const [reloadingScreen, setReloadingScreen] = useState(false)
  const reloadingSeq = useRef(0)
  const [pendingReload, setPendingReload] = useState<ReloadHint | null>(null)
  const [reloadError, setReloadError] = useState<ProjectReloadError | null>(null)
  const [reconnectUnverified, setReconnectUnverified] = useState(false)
  const [autoSyncCount, setAutoSyncCount] = useState(0)
  const [attempt, setAttempt] = useState(0)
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
        baselineRef.current = next
        observeScreenEtag(next.etag)
        if (replaceDraft) onAdoptScreen(next.screen)
        setBaseline(next)
      },
      setPendingReload(hint) {
        if (hint) observeScreenEtag(hint.etag)
        setPendingReload(hint)
      },
      onAutoSync: () => setAutoSyncCount((count) => count + 1),
      setReconnectUnverified,
    })
  }
  const sync = syncRef.current

  const tagReads = useRef({ issued: 0, accepted: 0 })
  const projectRefresh = useRef(0)
  const publishTags = useCallback((request: number, next: { tags: TagsResponse; etag: string | null }) => {
    if (request <= tagReads.current.accepted) return false
    tagReads.current.accepted = request
    // 点表本体与版本凭据必须来自同一次读取：头部 ETag 可用时同步写入 tagsEtag 字段，
    // 避免读取方在 `tags` 与 `tagsEtag` 之间看到不同版本的组合。
    setTags(next.etag === null ? next.tags : { ...next.tags, tagsEtag: next.etag })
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
    const observedBeforeSave = tagsEtagRef.current
    const saved = await apiClient.saveTagCatalog(catalog, etag, signal)
    signal.throwIfAborted()
    const version = { tags: { ...saved.tags, values: {} }, etag: saved.etag }
    const observed = tagsEtagRef.current
    // A newer notice or read can arrive after the write and before its HTTP response.
    // Keep that observation in the app, but give the dialog the version it actually saved.
    if (!observed || observed === observedBeforeSave || sameEtag(observed, etag) || sameEtag(observed, version.etag)) {
      publishTags(++tagReads.current.issued, version)
    }
    return version
  }, [publishTags])

  const refreshProject = useCallback(async (): Promise<'ok' | 'unauthorized' | 'error'> => {
    const request = ++projectRefresh.current
    try {
      const next = await apiClient.getProject()
      if (request === projectRefresh.current) {
        setProject(next)
        setAuthRequired(false)
      }
      return 'ok'
    } catch (cause) {
      if (request === projectRefresh.current && cause instanceof HmiApiError && cause.status === 401) {
        tagReads.current.accepted = tagReads.current.issued
        setProject(null)
        setTags(null)
        observeTagsEtag(null)
        baselineRef.current = null
        setBaseline(null)
        observeScreenEtag(null)
        setError(null)
        setAuthRequired(true)
        wsClient.disconnect()
        return 'unauthorized'
      }
      return 'error'
    }
  }, [observeScreenEtag, observeTagsEtag])

  useEffect(() => {
    let cancelled = false
    let initialized = false
    let needsReconnectSync = false
    const offStatus = wsClient.onConnectionStatus((status) => {
      if (!initialized) return
      if (status === 'reconnecting' || status === 'disconnected') needsReconnectSync = true
      if (status !== 'connected' || !needsReconnectSync) return
      needsReconnectSync = false
      void sync.onReconnect()
      void refreshProject()
      void refreshTags()
    })
    const unbind = realtimeStore.bind(wsClient)
    setLoading(true)
    setError(null)
    setAuthRequired(false)

    void (async () => {
      try {
        const projectResponse = await apiClient.getProject()
        if (cancelled) return
        const screens = projectResponse.project.screens
        const initialId = requestedScreenId && screens.some(({ id }) => id === requestedScreenId)
          ? requestedScreenId
          : projectResponse.project.defaultScreen
        const tagsRequest = ++tagReads.current.issued
        const [tagsVersion, version] = await Promise.all([
          loadTagsVersion(),
          apiClient.getScreen(initialId),
        ])
        if (cancelled) return
        setProject(projectResponse)
        publishTags(tagsRequest, tagsVersion)
        sync.adoptScreen(version)
        wsClient.subscribeScreen(initialId)
        initialized = true
        wsClient.connect()
      } catch (cause) {
        if (cancelled) return
        if (cause instanceof HmiApiError && cause.status === 401) {
          setAuthRequired(true)
          wsClient.disconnect()
        } else {
          setError(describeError(cause))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
      offStatus()
      sync.cancelAutoReloads()
      tagReads.current.accepted = tagReads.current.issued
      projectRefresh.current += 1
      unbind()
      wsClient.disconnect()
    }
  }, [requestedScreenId, attempt, publishTags, refreshProject, refreshTags, sync])

  const reloadScreen = useCallback(async () => {
    const screenId = sync.activeScreenId()
    if (!screenId) return false
    return sync.loadScreen(screenId)
  }, [sync])

  const switchScreen = useCallback(async (screenId: string) => {
    if (screenId === sync.activeScreenId()) return true
    setSwitching(true)
    try {
      if (!await sync.loadScreen(screenId)) return false
      setReloadError(null)
      wsClient.subscribeScreen(screenId)
      return true
    } finally {
      setSwitching(false)
    }
  }, [sync])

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
    if (payload.scope === 'screen') {
      const active = payload.screenId === baselineRef.current?.screen.id
      if (active && typeof payload.etag === 'string') observeScreenEtag(payload.etag)
      const freshActive = active && baselineRef.current !== null &&
        typeof payload.etag === 'string' && !sameEtag(payload.etag, baselineRef.current.etag)
      if (!freshActive) {
        void sync.onReload(payload)
        return
      }
      // 拉取新版画面期间对 Faceplate 暴露 reloading，旧档位确认必须立即撤回。
      const seq = ++reloadingSeq.current
      setReloadingScreen(true)
      void sync.onReload(payload).finally(() => {
        if (reloadingSeq.current === seq) setReloadingScreen(false)
      })
      return
    }
    if (payload.scope === 'tags') {
      if (typeof payload.etag === 'string') {
        const observed = tagsEtagRef.current
        if (!observed || !sameEtag(observed, payload.etag)) {
          // 新版本通知立即推进版本凭据（阻断旧版本写入/拖放），并作废更早的在途读取；
          // 点表本体由 refreshTags 的读取在 publishTags 中与响应 ETag 原子发布并保持一致。
          tagReads.current.accepted = tagReads.current.issued
          observeTagsEtag(payload.etag)
        }
      }
      void refreshTags()
      return
    }
    if (payload.scope === 'project') void refreshProject()
  }), [observeScreenEtag, observeTagsEtag, refreshProject, refreshTags, sync])

  const tagsMap = useMemo(
    () => new Map((tags?.tags ?? []).map((tag) => [tag.id, tag])),
    [tags],
  )

  return {
    loading, error, authRequired, switching, project, tags, tagsEtag, readTagsEtag, tagsMap,
    screen: baseline?.screen ?? null,
    observedScreenEtag,
    readScreenVersions,
    revision: baseline?.revision ?? null,
    retainedDraft: baseline?.retainedDraft ?? false,
    activeScreenId: baseline?.screen.id ?? null,
    reloadingScreen,
    pendingReload, reloadError, reconnectUnverified,
    retry, switchScreen, reloadScreen, refreshTags, readTagCatalog, saveTagCatalog, refreshProject,
    beginSave: sync.beginSave, endSave: sync.endSave,
    dismissPendingReload, dismissReloadError, autoSyncCount,
  }
}

export function describeError(cause: unknown): string {
  if (cause instanceof ScreenConflictError) return cause.message
  if (cause instanceof Error) return cause.message
  return String(cause)
}
