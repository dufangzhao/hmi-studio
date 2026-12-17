import type { ReactNode, RefObject } from 'react'
import type { CanvasEditorState, EdgePatch, NodePatch } from '../canvas/HmiCanvas'
import type { Point, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import type { WidgetSwapResult } from '../core/swapWidget'
import type { ScreenMetaDraft } from '../app/screenMeta'
import type { Notify } from '../app/toast'
import { ButtonTitleTooltips } from '../components/Tooltip'
import { EditorToolbar } from './EditorToolbar'
import { Inspector } from './Inspector'
import { WidgetLibrary, readDraggedWidget } from './WidgetLibrary'

/** 编辑态右侧栏：属性检查器 / AI 助手，二者共用同一栏位避免双侧栏挤压画布。 */
export type EditorRightPanel = 'props' | 'ai'

export interface EditorShellProps {
  screen: ScreenJson
  revision: number
  edges: readonly ScreenEdge[]
  tags: readonly TagDefinition[]
  tagsMap: ReadonlyMap<string, TagDefinition>
  editorState: CanvasEditorState
  selectedNode: ScreenNode | null
  selectedEdge: ScreenEdge | null
  selectedManifest: WidgetManifest | null
  meta: ScreenMetaDraft
  saving: boolean
  zoomLabel: string
  gridVisible: boolean
  snapEnabled: boolean
  overlays?: ReactNode
  canvasHost: RefObject<HTMLDivElement>
  /** 画布节点：由壳层注入，保持 `HmiCanvas` 在中间栏内独立生命周期。 */
  children?: ReactNode
  aiAvailable?: boolean
  rightPanel?: EditorRightPanel
  picking?: boolean
  onClearLabelSelection?: () => void
  /** AI 助手内容；仅在 `rightPanel === 'ai'` 且 `aiAvailable` 时挂载。 */
  aiPanel?: ReactNode
  onAddWidget: (widgetId: string) => void
  onDropWidget: (widgetId: string, client: Point) => void
  onSave: () => void
  onUndo: () => void
  onRedo: () => void
  onToggleGrid: () => void
  onToggleSnap: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomToFit: () => void
  onInsertText: () => void
  onDeleteSelected: () => void
  onUpdateNode: (patch: NodePatch) => void
  onUpdateEdge: (patch: EdgePatch) => void
  onBindTag: (slotKey: string, tagId: string | null) => void
  onSwapWidget: (widgetId: string) => WidgetSwapResult | undefined
  onMetaChange: (patch: ScreenMetaDraft) => void
  onNotify: Notify
}

export function EditorShell(props: EditorShellProps) {
  const aiAvailable = props.aiAvailable === true
  // 权限收紧时（`aiAvailable` 变假）立即回落到属性页，避免残留无权内容。
  const panel: EditorRightPanel = aiAvailable && props.rightPanel === 'ai' ? 'ai' : 'props'
  const inspected = props.editorState.selectedLabelKey ? '标签' : props.selectedNode ? '节点' : props.selectedEdge ? '连线' : '画面'
  return (
    <div className="hmi-editor" data-panel={panel}>
      <WidgetLibrary onAdd={props.onAddWidget} disabled={props.picking} />
      <div className="hmi-editor__center">
        <EditorToolbar
          state={props.editorState}
          revision={props.revision}
          zoomLabel={props.zoomLabel}
          gridVisible={props.gridVisible}
          snapEnabled={props.snapEnabled}
          saving={props.saving}
          onSave={props.onSave}
          onUndo={props.onUndo}
          onRedo={props.onRedo}
          onToggleGrid={props.onToggleGrid}
          onToggleSnap={props.onToggleSnap}
          onZoomIn={props.onZoomIn}
          onZoomOut={props.onZoomOut}
          onZoomToFit={props.onZoomToFit}
          onInsertText={props.onInsertText}
          onDeleteSelected={props.onDeleteSelected}
          picking={props.picking === true}
        />
        <div
          ref={props.canvasHost}
          className="hmi-editor__canvas"
          onDragOver={(event) => {
            event.preventDefault()
            event.dataTransfer.dropEffect = props.picking ? 'none' : 'copy'
          }}
          onDrop={(event) => {
            event.preventDefault()
            if (props.picking) return
            const widgetId = readDraggedWidget(event.dataTransfer)
            if (!widgetId) return
            props.onDropWidget(widgetId, { x: event.clientX, y: event.clientY })
          }}
        >
          {props.children}
          {props.overlays}
        </div>
      </div>
      <aside
        className="hmi-editor__right"
        data-panel={panel}
        aria-label={panel === 'ai' ? 'AI 助手侧栏' : '属性与绑定检查器'}
      >
        {panel === 'props' && (
          <div className="hmi-editor__right-head">
            <span className="hmi-panel-title">属性检查器</span>
            <span className="hmi-muted tabular-nums">{inspected}</span>
          </div>
        )}
        {panel === 'ai'
          ? <div className="hmi-editor__right-body hmi-editor__right-body--ai">{props.aiPanel}</div>
          : (
            <div className="hmi-editor__right-body">
              <ButtonTitleTooltips>
                <Inspector
                  screen={props.screen}
                  revision={props.revision}
                  edges={props.edges}
                  node={props.selectedNode}
                  edge={props.selectedEdge}
                  manifest={props.selectedManifest}
                  selectedLabelKey={props.editorState.selectedLabelKey}
                  onClearLabelSelection={props.onClearLabelSelection}
                  tags={props.tags}
                  tagsMap={props.tagsMap}
                  meta={props.meta}
                  onUpdateNode={props.onUpdateNode}
                  onUpdateEdge={props.onUpdateEdge}
                  onBind={props.onBindTag}
                  onSwap={props.onSwapWidget}
                  onMetaChange={props.onMetaChange}
                  onNotify={props.onNotify}
                />
              </ButtonTitleTooltips>
            </div>
          )}
      </aside>
    </div>
  )
}
