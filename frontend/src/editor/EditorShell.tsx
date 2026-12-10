import type { ReactNode, RefObject } from 'react'
import type { CanvasEditorState, EdgePatch, NodePatch } from '../canvas/HmiCanvas'
import type { Point, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import type { WidgetSwapResult } from '../core/swapWidget'
import type { ScreenMetaDraft } from '../app/screenMeta'
import type { Notify } from '../app/toast'
import { EditorToolbar } from './EditorToolbar'
import { Inspector } from './Inspector'
import { WidgetLibrary, readDraggedWidget } from './WidgetLibrary'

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
  errorCount: number | null
  zoomLabel: string
  gridVisible: boolean
  snapEnabled: boolean
  overlays?: ReactNode
  canvasHost: RefObject<HTMLDivElement>
  /** 画布节点：由壳层注入，保持 `HmiCanvas` 在中间栏内独立生命周期。 */
  children?: ReactNode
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
  onOpenDiagnostics: () => void
  onUpdateNode: (patch: NodePatch) => void
  onUpdateEdge: (patch: EdgePatch) => void
  onBindTag: (slotKey: string, tagId: string | null) => void
  onSwapWidget: (widgetId: string) => WidgetSwapResult | undefined
  onMetaChange: (patch: ScreenMetaDraft) => void
  onNotify: Notify
}

export function EditorShell(props: EditorShellProps) {
  return (
    <div className="hmi-editor">
      <WidgetLibrary onAdd={props.onAddWidget} />
      <div className="hmi-editor__center">
        <EditorToolbar
          state={props.editorState}
          revision={props.revision}
          zoomLabel={props.zoomLabel}
          gridVisible={props.gridVisible}
          snapEnabled={props.snapEnabled}
          saving={props.saving}
          errorCount={props.errorCount}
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
          onOpenDiagnostics={props.onOpenDiagnostics}
        />
        <div
          ref={props.canvasHost}
          className="hmi-editor__canvas"
          onDragOver={(event) => {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            event.preventDefault()
            const widgetId = readDraggedWidget(event.dataTransfer)
            if (!widgetId) return
            props.onDropWidget(widgetId, { x: event.clientX, y: event.clientY })
          }}
        >
          {props.children}
          {props.overlays}
        </div>
      </div>
      <aside className="hmi-editor__right" aria-label="属性与绑定检查器">
        <div className="hmi-editor__right-head">
          <span className="hmi-panel-title">属性检查器</span>
          <span className="hmi-muted tabular-nums">
            {props.selectedNode ? '节点' : props.selectedEdge ? '连线' : '画面'}
          </span>
        </div>
        <div className="hmi-editor__right-body">
          <Inspector
            screen={props.screen}
            revision={props.revision}
            edges={props.edges}
            node={props.selectedNode}
            edge={props.selectedEdge}
            manifest={props.selectedManifest}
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
        </div>
      </aside>
    </div>
  )
}
