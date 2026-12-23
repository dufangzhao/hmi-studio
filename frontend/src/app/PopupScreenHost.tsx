import { RunQuickActionBar } from './RunQuickActionBar'
import type { RunQuickActionRequest } from './RunQuickActionBar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { AlarmLocation } from '../panels/alarmTraceModel'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type { ControlCatalog, ProjectResponse, ScreenJson, TagDataType, TagDefinition } from '../contracts'
import { apiClient } from '../services/apiClient'
import { realtimeStore, useScreenTopology } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { FaceplateHost } from './FaceplateHost'
import type { OpenFaceplate } from './FaceplateHost'
import { IconClose } from './icons'
import type { Notify } from './toast'
import './phase12.css'

export interface ActivePopupContext {
  screen: ScreenJson
  revision: number
  reloading: boolean
}

export interface PopupScreenHostProps {
  controlCatalog?: ControlCatalog
  alarmLocation?: AlarmLocation | null
  onLocationMiss?: () => void
  popupScreenId: string | null
  project: ProjectResponse
  tagsMap: ReadonlyMap<string, TagDefinition>
  tagTypes: ReadonlyMap<string, TagDataType>
  sessionVersion: number
  embed: boolean
  readonly: boolean
  neutralBrand?: boolean
  expectedTagsEtag: string | null
  requireVersionContext: boolean
  onClose: () => void
  onNotify: Notify
  onContextChange?: (context: ActivePopupContext | null) => void
}

export function PopupScreenHost({
  controlCatalog,
  alarmLocation,
  onLocationMiss,
  popupScreenId,
  project,
  tagsMap,
  tagTypes,
  sessionVersion,
  embed,
  readonly,
  neutralBrand = false,
  expectedTagsEtag,
  requireVersionContext,
  onClose,
  onNotify,
  onContextChange,
}: PopupScreenHostProps) {
  const [loaded, setLoaded] = useState<{ screen: ScreenJson; revision: number; etag: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [reloadingScreenId, setReloadingScreenId] = useState<string | null>(null)
  const [error, setError] = useState<{ screenId: string; message: string } | null>(null)
  const [quick, setQuick] = useState<RunQuickActionRequest | null>(null)
  const [faceplate, setFaceplate] = useState<OpenFaceplate | null>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const requestSeqRef = useRef(0)
  const activePopupIdRef = useRef<string | null>(popupScreenId)
  const mountedRef = useRef(true)
  activePopupIdRef.current = popupScreenId

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestSeqRef.current += 1
    }
  }, [])

  const entry = popupScreenId
    ? project.project.screens.find((s) => s.id === popupScreenId)
    : undefined
  const popupMeta = entry?.popup
  const closeOnBackdrop = popupMeta?.closeOnBackdrop !== false

  const handleClose = useCallback(() => {
    requestSeqRef.current += 1
    activePopupIdRef.current = null
    setQuick(null)
    setFaceplate(null)
    onClose()
  }, [onClose])

  /**
   * 首次加载、WS 热重载刷新与手动重试统一走同一单调序号门控：
   * 任意关闭、切换弹窗或更新请求都会立即作废旧在途响应（含成功、异常与 finally），
   * 杜绝 A 的迟到响应覆盖 B 或误清 B 的加载态；重载开始即关闭原确认弹窗。
   */
  const loadPopup = useCallback(async (id: string, isReload: boolean) => {
    const seq = ++requestSeqRef.current
    const isCurrent = () =>
      mountedRef.current &&
      requestSeqRef.current === seq &&
      activePopupIdRef.current === id

    setQuick(null)
    setFaceplate(null)
    if (isReload) {
      setReloadingScreenId(id)
      setError((current) => (current?.screenId === id ? null : current))
    } else {
      setLoaded((current) => (current?.screen.id === id ? current : null))
      setLoading(true)
      setReloadingScreenId(null)
      setError(null)
    }

    try {
      const version = await apiClient.getScreen(id)
      if (!isCurrent()) return
      if (version.screen.id !== id) {
        setLoaded(null)
        setFaceplate(null)
        setError({ screenId: id, message: `弹窗加载失败：返回画面编号（${version.screen.id}）与目标（${id}）不符` })
        return
      }
      setLoaded({ screen: version.screen, revision: version.screen.revision, etag: version.etag })
      setError(null)
    } catch (cause) {
      if (!isCurrent()) return
      const rawMessage = cause instanceof Error ? cause.message : String(cause)
      const message = neutralBrand
        ? rawMessage.replace(/HMI\s*API\s*请求失败/g, '服务请求失败').replace(/HMI\s*服务/g, '监控服务').replace(/\bHMI\b/g, '系统')
        : rawMessage
      setLoaded(null)
      setFaceplate(null)
      setError({ screenId: id, message: `弹窗加载失败：${message}` })
    } finally {
      if (isCurrent()) {
        setLoading(false)
        setReloadingScreenId((current) => (current === id ? null : current))
      }
    }
  }, [neutralBrand])

  useEffect(() => {
    setQuick(null)
    setFaceplate(null)
    if (!popupScreenId) {
      requestSeqRef.current += 1
      setLoaded(null)
      setError(null)
      setLoading(false)
      setReloadingScreenId(null)
      return
    }
    void loadPopup(popupScreenId, false)
    return () => {
      requestSeqRef.current += 1
    }
  }, [loadPopup, popupScreenId])

  useEffect(() => {
    if (!popupScreenId || entry?.kind !== 'popup') return
    wsClient.subscribeAuxScreen(popupScreenId)
    return () => {
      wsClient.unsubscribeAuxScreen(popupScreenId)
    }
  }, [entry?.kind, popupScreenId])

  useEffect(() => {
    if (!popupScreenId) return
    if (entry?.kind !== 'popup') {
      onNotify(`弹窗画面「${popupScreenId}」已被移除。`, 'warn')
      handleClose()
    }
  }, [entry, handleClose, onNotify, popupScreenId])

  useEffect(() => {
    if (!popupScreenId) return
    let waiting = false
    let verifyOnSnapshot = wsClient.connectionStatus !== 'connected'
    const offStatus = wsClient.onConnectionStatus(status => {
      if (status !== 'reconnecting' && status !== 'disconnected') return
      waiting = true
      setQuick(null)
      requestSeqRef.current += 1
      setLoaded(null)
      setLoading(true)
      setFaceplate(null)
      setError(null)
      setReloadingScreenId(popupScreenId)
    })
    const offFrame = wsClient.onFrame((frame) => {
      // The first snapshot arrives after the subscription is registered. Changes
      // made while disconnected may not generate a separate screen notification.
      if (frame.type === 'tag_snapshot' && (waiting || verifyOnSnapshot)) {
        waiting = false
        verifyOnSnapshot = false
        void loadPopup(popupScreenId, true)
        return
      }
      if (waiting) return
      if (frame.type !== 'project_reloaded') return
      if (frame.payload.scope === 'screen' && frame.payload.screenId === popupScreenId) {
        void loadPopup(popupScreenId, true)
      }
    })
    return () => { offStatus(); offFrame() }
  }, [loadPopup, popupScreenId])

  // 严格校验已加载画面 ID 与当前弹窗 ID 一致：切换瞬间或加载失败时绝不暴露旧画面的操作入口或确认框。
  const activeLoaded = entry?.kind === 'popup' && popupScreenId !== null && loaded?.screen.id === popupScreenId ? loaded : null
  const popupTopology = useScreenTopology(activeLoaded?.screen.id ?? null)
  const activeError = popupScreenId !== null && error?.screenId === popupScreenId ? error.message : null
  const activeReloading = popupScreenId !== null && reloadingScreenId === popupScreenId
  const activeFaceplate = activeLoaded && !activeError && !activeReloading ? faceplate : null

  useEffect(() => {
    if (!popupScreenId || !activeLoaded || activeError) {
      onContextChange?.(null)
      return
    }
    onContextChange?.({ screen: activeLoaded.screen, revision: activeLoaded.revision, reloading: activeReloading })
    return () => { onContextChange?.(null) }
  }, [activeError, activeLoaded, activeReloading, onContextChange, popupScreenId])

  // Esc 分层关闭：原生下拉菜单与任何位于弹窗之上的模态层（确认框 / Faceplate / 趋势图 / 登录框等）优先消费，最后关闭业务弹窗。
  useEffect(() => {
    if (!popupScreenId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (isOpenSelectTarget(event.target)) return
      if (activeFaceplate && activeLoaded?.screen.nodes.some((n) => n.id === activeFaceplate.nodeId)) return
      if (typeof document !== 'undefined') {
        const modals = document.querySelectorAll(
          'dialog[open], [role="alertdialog"][aria-modal="true"], [role="dialog"][aria-modal="true"]',
        )
        if (Array.from(modals).some((el) => el !== dialogRef.current)) return
        const backdrops = document.querySelectorAll('.hmi-modal-backdrop, .hmi-faceplate-backdrop')
        if (Array.from(backdrops).some((el) => el !== backdropRef.current)) return
      }
      event.preventDefault()
      event.stopPropagation()
      handleClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeFaceplate, activeLoaded, handleClose, popupScreenId])

  if (!popupScreenId) return null

  const title = entry?.title || activeLoaded?.screen.title || '业务弹窗'
  const canvasW = popupMeta?.width ?? activeLoaded?.screen.canvas.width ?? 760
  const canvasH = popupMeta?.height ?? activeLoaded?.screen.canvas.height ?? 520

  return (
    <div
      ref={backdropRef}
      className="hmi-modal-backdrop hmi-popup-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) handleClose()
      }}
    >
      <div
        ref={dialogRef}
        className="hmi-dialog hmi-popup-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{
          width: `min(94vw, ${Math.max(360, canvasW + 24)}px)`,
          height: `min(88vh, ${Math.max(280, canvasH + 56)}px)`,
        }}
      >
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">{title}</span>
          {activeReloading && <span className="hmi-muted">同步中…</span>}
          <button type="button" className="hmi-icon-btn" onClick={handleClose} aria-label="关闭弹窗">
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-popup-dialog__body">
          {activeError ? (
            <div className="hmi-boot hmi-boot--error" role="alert">
              <span>{activeError}</span>
              <button type="button" className="hmi-btn" onClick={() => { void loadPopup(popupScreenId, false) }}>
                重试
              </button>
            </div>
          ) : loading && !activeLoaded ? (
            <div className="hmi-boot">正在加载弹窗画面…</div>
          ) : activeLoaded ? (
            <HmiCanvas
              screen={activeLoaded.screen}
              controlCatalog={controlCatalog}
              controlReadonly={readonly || activeReloading}
              alarmLocation={activeReloading || activeError ? null : alarmLocation}
              onLocationMiss={onLocationMiss}
              fitPage={!embed}
              mode="run"
              sessionVersion={sessionVersion}
              embed={embed}
              tagsMap={tagsMap}
              store={realtimeStore}
              topology={popupTopology}
              onRunWidgetContextMenu={embed ? undefined : request => {
                if (activePopupIdRef.current !== activeLoaded.screen.id || activeReloading) return
                setFaceplate(null)
                setQuick(request)
              }}
              onOpenFaceplate={(faceplateId, nodeId) => {
                setQuick(null)
                if (activePopupIdRef.current !== activeLoaded.screen.id || activeReloading) return
                setFaceplate({ faceplateId, nodeId })
              }}
            />
          ) : (
            <div className="hmi-boot">正在加载弹窗画面…</div>
          )}
        </div>
      </div>

      {quick && activeLoaded && !activeError && !activeReloading && !embed && (
        <RunQuickActionBar
          key={activeLoaded.etag}
          controlCatalog={controlCatalog}
          request={quick}
          screen={activeLoaded.screen}
          tagTypes={tagTypes}
          readonly={readonly}
          expectedTagsEtag={expectedTagsEtag}
          expectedScreenRevision={activeLoaded.revision}
          requireVersionContext={requireVersionContext}
          onClose={() => setQuick(null)}
          onOpenFullPanel={(faceplateId, nodeId) => {
            if (activePopupIdRef.current !== activeLoaded.screen.id) return
            setQuick(null)
            setFaceplate({faceplateId, nodeId})
          }}
          onNotify={(tone, message) => onNotify(message, tone)}
        />
      )}
      {activeLoaded && !activeError && (
        <FaceplateHost
          controlCatalog={controlCatalog}
          open={activeFaceplate}
          screen={activeLoaded.screen}
          tagTypes={tagTypes}
          readonly={readonly}
          reloading={activeReloading}
          expectedTagsEtag={expectedTagsEtag}
          expectedScreenRevision={activeLoaded.revision}
          requireVersionContext={requireVersionContext}
          onClose={() => setFaceplate(null)}
          onNotify={onNotify}
        />
      )}
    </div>
  )
}
