import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { DataSourceMode, ScreenJson, TagsJson, TagsVersion } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { useConnectionStatus } from '../services/realtimeStore'
import { TagManager } from '../tags/TagManager'
import type { TagManagerProps } from '../tags/TagManager'
import { useTagSnapshot } from './useTagSnapshot'

interface TagManagementDialogProps {
  initialTagId?: string
  initialDeviceId?: string
  controlCatalog?: TagManagerProps['controlCatalog']
  signal: AbortSignal
  dataSourceMode: DataSourceMode
  observedTagsEtag: string | null
  tagIds: readonly string[]
  draftScreen?: ScreenJson
  readDraftScreen: () => ScreenJson | undefined
  readCatalog: TagManagerProps['onReload']
  saveCatalog: TagManagerProps['onSave']
  onAccessDenied: () => void
  onClose: () => void
}

export function TagManagementDialog({
  initialTagId, initialDeviceId,
  controlCatalog,
  signal, dataSourceMode, observedTagsEtag, tagIds, draftScreen, readDraftScreen, readCatalog, saveCatalog,
  onAccessDenied, onClose,
}: TagManagementDialogProps) {
  const [initial, setInitial] = useState<TagsVersion | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const connection = useConnectionStatus()
  const snapshot = useTagSnapshot(initial && connection === 'connected' ? tagIds : [])
  const values = useMemo(() => Object.fromEntries(Object.entries(snapshot).flatMap(([id, value]) =>
    value === undefined ? [] : [[id, value] as const])), [snapshot])

  const run = useCallback(async <T,>(operation: (active: AbortSignal) => Promise<T>, local?: AbortSignal) => {
    const active = local ? AbortSignal.any([signal, local]) : signal
    active.throwIfAborted()
    try {
      const result = await operation(active)
      active.throwIfAborted()
      return result
    } catch (cause) {
      active.throwIfAborted()
      // ADS 白名单拒绝（403 ADS_TARGET_NOT_ALLOWED）只在 ADS 表单/面板内联提示，
      // 不能当作会话权限不足把工程师踢出点表管理窗口。
      if (cause instanceof HmiApiError && cause.status === 403 && cause.code !== 'ADS_TARGET_NOT_ALLOWED') {
        onAccessDenied()
      }
      throw cause
    }
  }, [signal, onAccessDenied])

  const readDeviceStatus = useCallback(
    (local: AbortSignal) => run(apiClient.getDeviceStatus, local),
    [run],
  )

  useEffect(() => {
    const load = new AbortController()
    void run(readCatalog, load.signal).then((version) => {
      if (!signal.aborted && !load.signal.aborted) setInitial(version)
    }, (cause) => {
      if (signal.aborted || load.signal.aborted) return
      setError(cause instanceof TypeError ? '无法连接 HMI 服务。' :
        cause instanceof Error ? cause.message : '无法读取工程点表。')
    })
    return () => load.abort()
  }, [attempt, readCatalog, run, signal])

  if (!initial) {
    return <TagCatalogLoading error={error} onClose={onClose} onRetry={() => {
      setError(null)
      setAttempt((value) => value + 1)
    }} />
  }

  return (
    <TagManager
      initialTagId={initialTagId}
      initialDeviceId={initialDeviceId}
      controlCatalog={controlCatalog}
      initial={initial}
      signal={signal}
      dataSourceMode={dataSourceMode}
      observedTagsEtag={observedTagsEtag}
      readDeviceStatus={readDeviceStatus}
      values={values}
      draftScreen={draftScreen}
      parseFile={(file, sheetIndex, encoding, local) =>
        run((active) => apiClient.parseTagFile(file, sheetIndex, encoding, active), local)}
      exportFile={(input, local) => run((active) => apiClient.exportPlcopenTags(input, active), local)}
      validate={(catalog, local) => run((active) => apiClient.validateTagCatalog(catalog, readDraftScreen(), active), local)}
      getRefs={(id, local) => run((active) => apiClient.getTagRefs(id, active), local)}
      onSave={(catalog: TagsJson, etag, local) => run((active) => saveCatalog(catalog, etag, active), local)}
      onReload={(local) => run(readCatalog, local)}
      testAds={(body, local) => run((active) => apiClient.testAdsConnection(body, active), local)}
      fetchAdsSymbols={(body, local) => run((active) => apiClient.fetchAdsSymbols(body, active), local)}
      previewAdsImport={(body, local) => run((active) => apiClient.previewAdsImport(body, active), local)}
      readTwinCatFiles={(files, local) => run((active) => apiClient.readTwinCatFiles(files, active), local)}
      readAdsSnapshot={(body, local) => run((active) => apiClient.readAdsSnapshot(body, active), local)}
      planModbus={(body, local) => run((active) => apiClient.planModbusAddresses(body, active), local)}
      generateModbusCode={(body, local) => run((active) => apiClient.generateModbusTwinCatCode(body, active), local)}
      onClose={onClose}
    />
  )
}

function TagCatalogLoading({ error, onRetry, onClose }: {
  error: string | null
  onRetry: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const previous = document.activeElement as HTMLElement | null
    dialog.showModal()
    return () => {
      dialog.close()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className="hmi-dialog hmi-dialog--narrow hmi-tag-loading"
      role="dialog"
      aria-modal="true"
      aria-label="点表管理"
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header className="hmi-dialog__head"><span className="hmi-dialog__title">点表管理</span></header>
      <div className="hmi-dialog__body">
        {error ? <p role="alert">读取点表失败。{error}</p> : <p role="status">正在读取工程点表…</p>}
      </div>
      <footer className="hmi-dialog__foot">
        {error && <button type="button" className="hmi-btn hmi-btn--primary" onClick={onRetry}>重试</button>}
        <button type="button" className="hmi-btn" onClick={onClose}>取消</button>
      </footer>
    </dialog>
  )
}
