import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HmiCanvas } from '../canvas/HmiCanvas'
import type { CanvasEditorState, HmiCanvasHandle } from '../canvas/HmiCanvas'
import { ScreenConflictError } from '../contracts'
import type { BuiltInThemeId, Point, ScreenConflict, ScreenJson, ScreenVersion } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import { applyTheme } from '../core/themes'
import { apiClient } from '../services/apiClient'
import { realtimeStore, useConnectionStatus } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { DiagnosticsDialog, useDiagnostics } from './DiagnosticsDialog'
import { EditorShell } from '../editor/EditorShell'
import { EmbedStatusDot } from './EmbedStatusDot'
import { FaceplateHost } from './FaceplateHost'
import type { OpenFaceplate } from './FaceplateHost'
import { SimulatorDrawer } from './SimulatorDrawer'
import { TopBar } from './TopBar'
import { ZoomBar } from './ZoomBar'
import { ScreenOverlays } from './banners'
import type { ConflictSummary } from './banners'
import { ConfirmDialog } from './confirm'
import type { ConfirmRequest } from './confirm'
import { postToHost } from './embedBridge'
import { ToastProvider, useToast } from './toast'
import { applyScreenMeta, isScreenMetaDirty } from './screenMeta'
import type { ScreenMetaDraft } from './screenMeta'
import { useProjectSession } from './useProjectSession'
import { useTagSnapshot } from './useTagSnapshot'
import { useCanvasZoomLabel } from './useCanvasZoom'
import { parseAppUrlParams } from './urlParams'
import type { AppUrlParams } from './urlParams'
import './app.css'

const BUILT_IN_THEMES: readonly BuiltInThemeId[] = ['engineering-light', 'control-dark']

function asBuiltInTheme(value: string | null | undefined): BuiltInThemeId | null {
  return value && (BUILT_IN_THEMES as readonly string[]).includes(value) ? (value as BuiltInThemeId) : null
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

  const [mode, setMode] = useState<'run' | 'edit'>('run')
  const [themeChoice, setThemeChoice] = useState<BuiltInThemeId | null>(null)
  const [editorState, setEditorState] = useState<CanvasEditorState>(IDLE_EDITOR_STATE)
  const [meta, setMeta] = useState<ScreenMetaDraft>({})
  const [draft, setDraft] = useState<null | ReturnType<HmiCanvasHandle['exportScreen']>>(null)
  const [conflict, setConflict] = useState<ConflictSummary | null>(null)
  const [saving, setSaving] = useState(false)
  const [faceplate, setFaceplate] = useState<OpenFaceplate | null>(null)
  const [simulatorOpen, setSimulatorOpen] = useState(false)
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null)
  const [gridVisible, setGridVisible] = useState(true)
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [lastSync, setLastSync] = useState<number | null>(null)
  const [readyPosted, setReadyPosted] = useState(false)

  const editing = mode === 'edit'

  const resetEditor = useCallback((nextScreen: ScreenJson | null = null) => {
    canvasDirtyRef.current = false
    metaRef.current = {}
    setEditorState(IDLE_EDITOR_STATE)
    setMeta(metaRef.current)
    setDraft(nextScreen)
    setConflict(null)
    setGridVisible(true)
    setSnapEnabled(true)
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

  const project = session.project
  const screen = session.screen
  const canEdit = !params.embed && !params.readonly && project?.mode === 'dev'
  const simulatorAvailable = !params.embed && !params.readonly &&
    project?.mode === 'dev' && project.project.dataSourceMode === 'simulator'

  const theme: BuiltInThemeId =
    themeChoice ??
    asBuiltInTheme(params.theme) ??
    asBuiltInTheme(screen?.themeOverride) ??
    asBuiltInTheme(project?.project.defaultTheme) ??
    'engineering-light'

  const zoomLabel = useCanvasZoomLabel(canvasHost, `${mode}:${screen?.id ?? ''}`)

  const simulatorTags = session.tags?.tags ?? []
  const simulatorTagIds = useMemo(() => simulatorTags.map(({ id }) => id), [simulatorTags])
  const simulatorValues = useTagSnapshot(simulatorOpen ? simulatorTagIds : [])

  useEffect(() => { applyTheme(theme) }, [theme])

  useEffect(() => {
    const off = wsClient.onFrame(() => setLastSync(Date.now()))
    return off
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

  useEffect(() => {
    if (!project) return
    void diagnostics.refresh()
  }, [project, diagnostics.refresh])

  useEffect(() => {
    if (!simulatorAvailable) setSimulatorOpen(false)
  }, [simulatorAvailable])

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
  }, [])

  const refreshDraft = useCallback(() => {
    const snapshot = canvas.current?.exportScreen()
    if (snapshot) setDraft(snapshot)
  }, [])

  const updateMeta = useCallback((patch: ScreenMetaDraft) => {
    editSeqRef.current += 1
    metaRef.current = { ...metaRef.current, ...patch }
    setMeta(metaRef.current)
  }, [])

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

  const toggleEdit = useCallback(() => {
    if (saving || session.switching) return
    if (editing) {
      guardDirty(() => {
        if (session.retainedDraft) {
          // The canvas still uses its original baseline after a save with newer edits.
          void session.reloadScreen().then((ok) => {
            if (ok) setMode('run')
            else notify('重新加载磁盘版本失败。', 'error')
          })
          return
        }
        setMode('run')
        resetEditor()
      }, '退出编辑将丢弃当前画面未保存的编辑。')
      return
    }
    if (!canEdit) {
      notify('当前运行模式不允许编辑画面。', 'warn')
      return
    }
    setMode('edit')
    setFaceplate(null)
    // 进入编辑态时以画布当前内容建立检查器基线。
    setDraft(canvas.current?.exportScreen() ?? screen ?? null)
  }, [canEdit, editing, guardDirty, notify, resetEditor, saving, screen, session])

  const performSave = useCallback(async (force: boolean) => {
    if (!screen) return
    const exported = canvas.current?.exportScreen() ?? screen
    const anchor = session.beginSave(editSeqRef.current)
    if (!anchor) return
    const merged = applyScreenMeta({ ...exported, revision: anchor.revision }, metaRef.current)
    setSaving(true)
    let version: ScreenVersion | undefined
    let keptDraft: boolean
    try {
      version = await apiClient.saveScreen(merged, anchor.etag, { force })
    } catch (cause) {
      if (cause instanceof ScreenConflictError) {
        setConflict(toConflictSummary(cause, merged))
        return
      }
      notify(`保存失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      keptDraft = session.endSave(version)
      setSaving(false)
    }
    if (version) {
      setConflict(null)
      notify(keptDraft
        ? '已保存上一版本，保存期间的新修改已保留在草稿中'
        : `画面已保存 · rev ${version.screen.revision}`, 'success')
      void diagnostics.refresh()
    }
  }, [diagnostics, notify, screen, session])

  const save = useCallback(() => { void performSave(false) }, [performSave])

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
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      if (!confirmRequest) save()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmRequest, editing, save])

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

  const selectedNode = useMemo(
    () => draft?.nodes.find(({ id }) => id === editorState.selectedNodeId) ?? null,
    [draft, editorState.selectedNodeId],
  )
  const selectedEdge = useMemo(
    () => draft?.edges.find(({ id }) => id === editorState.selectedEdgeId) ?? null,
    [draft, editorState.selectedEdgeId],
  )
  const selectedManifest = selectedNode ? getWidgetManifest(selectedNode.widgetId) ?? null : null
  const errorCount = diagnostics.report?.errorCount ?? null

  if (session.loading) {
    return <div className="hmi-boot"><span className="hmi-boot__spinner" aria-hidden="true" />正在加载工程…</div>
  }
  if (session.error || !project || !screen) {
    return (
      <div className="hmi-boot hmi-boot--error" role="alert">
        <span>工程加载失败：{session.error ?? '缺少画面数据'}</span>
        <button type="button" className="hmi-btn hmi-btn--primary" onClick={session.retry}>重试</button>
      </div>
    )
  }

  const runCanvas = (
    <HmiCanvas
      ref={canvas}
      screen={screen}
      mode={editing ? 'edit' : 'run'}
      embed={params.embed}
      tagsMap={session.tagsMap}
      store={realtimeStore}
      onOpenFaceplate={openFaceplate}
      onDraftMutation={markCanvasMutation}
      onEditorStateChange={handleEditorState}
    />
  )

  const overlays = !params.embed ? (
    <ScreenOverlays
      conflict={conflict}
      pendingReload={session.pendingReload}
      reloadError={session.reloadError}
      saving={saving}
      onReload={() => { void reloadFromDisk() }}
      onForce={() => { void performSave(true) }}
      onKeep={session.dismissPendingReload}
      onDismissError={session.dismissReloadError}
    />
  ) : null

  return (
    <div className="hmi-app" data-mode={params.embed ? 'embed' : mode}>
      {params.embed
        ? null
        : (
          <TopBar
            projectName={project.project.name}
            screens={project.project.screens}
            activeScreenId={session.activeScreenId ?? screen.id}
            status={status}
            theme={theme}
            editing={editing}
            canEdit={canEdit}
            simulatorAvailable={simulatorAvailable}
            simulatorOpen={simulatorOpen}
            diagnosticErrors={errorCount}
            switching={session.switching}
            saving={saving}
            onSelectScreen={(id) => { void switchScreen(id) }}
            onToggleTheme={() => setThemeChoice(theme === 'control-dark' ? 'engineering-light' : 'control-dark')}
            onToggleEdit={toggleEdit}
            onToggleSimulator={() => setSimulatorOpen((open) => !open)}
            onOpenDiagnostics={diagnostics.show}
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
              revision={session.revision ?? screen.revision}
              tags={session.tags?.tags ?? []}
              tagsMap={session.tagsMap}
              edges={draft?.edges ?? screen.edges}
              editorState={{ ...editorState, dirty }}
              selectedNode={selectedNode}
              selectedEdge={selectedEdge}
              selectedManifest={selectedManifest}
              meta={meta}
              saving={saving}
              errorCount={errorCount}
              zoomLabel={zoomLabel}
              gridVisible={gridVisible}
              snapEnabled={snapEnabled}
              overlays={overlays}
              canvasHost={canvasHost}
              onAddWidget={addWidget}
              onDropWidget={(widgetId, client) => addWidget(widgetId, client)}
              onSave={save}
              onUndo={() => canvas.current?.undo()}
              onRedo={() => canvas.current?.redo()}
              onToggleGrid={() => setGridVisible(canvas.current?.toggleGrid() ?? false)}
              onToggleSnap={() => setSnapEnabled(canvas.current?.toggleSnap() ?? false)}
              onZoomIn={() => canvas.current?.zoomIn()}
              onZoomOut={() => canvas.current?.zoomOut()}
              onZoomToFit={() => canvas.current?.zoomToFit()}
              onInsertText={() => addWidget('text-label')}
              onDeleteSelected={() => canvas.current?.deleteSelected()}
              onOpenDiagnostics={diagnostics.show}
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
              {overlays}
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
            <SimulatorDrawer
              tags={simulatorTags}
              values={simulatorValues}
              onClose={() => setSimulatorOpen(false)}
              onNotify={notify}
            />
          )
          : null}
      </main>

      <FaceplateHost
        open={faceplate}
        screen={screen}
        readonly={params.readonly || session.reconnectUnverified}
        onClose={closeFaceplate}
      />

      <DiagnosticsDialog
        open={diagnostics.open}
        report={diagnostics.report}
        loading={diagnostics.loading}
        onRefresh={() => { void diagnostics.refresh() }}
        onClose={diagnostics.close}
      />

      {confirmRequest
        ? <ConfirmDialog request={confirmRequest} onCancel={() => setConfirmRequest(null)} />
        : null}
    </div>
  )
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
