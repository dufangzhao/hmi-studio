import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ScreenConflictError } from '../contracts'
import type {
  DiagnosticItem, ProjectResponse, ScreenJson, ScreenVersion, TagDefinition, TagsResponse,
} from '../contracts'
import { apiClient } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createScreenSync } from './screenSync'
import type { ReloadHint, ScreenBaseline } from './screenSync'

export interface ProjectReloadError {
  file: string
  message: string
  diagnostics: DiagnosticItem[]
}

export interface ProjectSession {
  loading: boolean
  error: string | null
  switching: boolean
  project: ProjectResponse | null
  tags: TagsResponse | null
  tagsMap: ReadonlyMap<string, TagDefinition>
  screen: ScreenJson | null
  revision: number | null
  retainedDraft: boolean
  activeScreenId: string | null
  pendingReload: ReloadHint | null
  reloadError: ProjectReloadError | null
  reconnectUnverified: boolean
  /** 非脏态下被外部变更自动热重载的累计次数，供壳层弹轻量 Toast。 */
  autoSyncCount: number
  retry: () => void
  switchScreen: (screenId: string) => Promise<boolean>
  reloadScreen: () => Promise<boolean>
  refreshTags: () => Promise<void>
  refreshProject: () => Promise<void>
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
  const [baseline, setBaseline] = useState<ScreenBaseline | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [switching, setSwitching] = useState(false)
  const [pendingReload, setPendingReload] = useState<ReloadHint | null>(null)
  const [reloadError, setReloadError] = useState<ProjectReloadError | null>(null)
  const [reconnectUnverified, setReconnectUnverified] = useState(false)
  const [autoSyncCount, setAutoSyncCount] = useState(0)
  const [attempt, setAttempt] = useState(0)

  const syncRef = useRef<ReturnType<typeof createScreenSync>>()
  if (!syncRef.current) {
    syncRef.current = createScreenSync({
      getScreen: apiClient.getScreen,
      readEdits,
      setBaseline(next, replaceDraft) {
        if (replaceDraft) onAdoptScreen(next.screen)
        setBaseline(next)
      },
      setPendingReload,
      onAutoSync: () => setAutoSyncCount((count) => count + 1),
      setReconnectUnverified,
    })
  }
  const sync = syncRef.current

  const tagsRefresh = useRef(0)
  const projectRefresh = useRef(0)
  const refreshTags = useCallback(async () => {
    const request = ++tagsRefresh.current
    try {
      const next = await apiClient.getTags()
      if (request === tagsRefresh.current) setTags(next)
    } catch {
      /* 静默刷新：失败时保留上一份点表，避免打断操作员。 */
    }
  }, [])

  const refreshProject = useCallback(async () => {
    const request = ++projectRefresh.current
    try {
      const next = await apiClient.getProject()
      if (request === projectRefresh.current) setProject(next)
    } catch {
      /* 同上。 */
    }
  }, [])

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
    wsClient.connect()
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const projectResponse = await apiClient.getProject()
        if (cancelled) return
        const screens = projectResponse.project.screens
        const initialId = requestedScreenId && screens.some(({ id }) => id === requestedScreenId)
          ? requestedScreenId
          : projectResponse.project.defaultScreen
        const [tagsResponse, version] = await Promise.all([
          apiClient.getTags(),
          apiClient.getScreen(initialId),
        ])
        if (cancelled) return
        setProject(projectResponse)
        setTags(tagsResponse)
        sync.adoptScreen(version)
        wsClient.subscribeScreen(initialId)
        initialized = true
        needsReconnectSync = wsClient.connectionStatus === 'reconnecting'
      } catch (cause) {
        if (!cancelled) setError(describeError(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
      offStatus()
      sync.cancelAutoReloads()
      tagsRefresh.current += 1
      projectRefresh.current += 1
      unbind()
      wsClient.disconnect()
    }
  }, [requestedScreenId, attempt, refreshProject, refreshTags, sync])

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
      void sync.onReload(payload)
      return
    }
    if (payload.scope === 'tags') {
      void refreshTags()
      return
    }
    if (payload.scope === 'project') void refreshProject()
  }), [refreshProject, refreshTags, sync])

  const tagsMap = useMemo(
    () => new Map((tags?.tags ?? []).map((tag) => [tag.id, tag])),
    [tags],
  )

  return {
    loading, error, switching, project, tags, tagsMap,
    screen: baseline?.screen ?? null,
    revision: baseline?.revision ?? null,
    retainedDraft: baseline?.retainedDraft ?? false,
    activeScreenId: baseline?.screen.id ?? null,
    pendingReload, reloadError, reconnectUnverified,
    retry, switchScreen, reloadScreen, refreshTags, refreshProject,
    beginSave: sync.beginSave, endSave: sync.endSave,
    dismissPendingReload, dismissReloadError, autoSyncCount,
  }
}

export function describeError(cause: unknown): string {
  if (cause instanceof ScreenConflictError) return cause.message
  if (cause instanceof Error) return cause.message
  return String(cause)
}
