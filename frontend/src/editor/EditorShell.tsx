import type { EquipmentControls } from './EquipmentBinding'
import type { ScreenIndexEntry } from '../contracts'
import type { ReactNode, RefObject } from 'react'
import type { CanvasEditorState, EdgePatch, NodePatch } from '../canvas/HmiCanvas'
import type { CanvasBatchPatch, CanvasCommand } from '../canvas/selectionEditing'
import type { Point, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import type { WidgetSwapResult } from '../core/swapWidget'
import type { ScreenMetaDraft } from '../app/screenMeta'
import type { Notify } from '../app/toast'
import { ButtonTitleTooltips } from '../components/Tooltip'
import { BatchInspector } from './BatchInspector'
import { EditorToolbar } from './EditorToolbar'
import { Inspector, type ProjectConfigProps } from './Inspector'
import { useVariableDrop } from './useVariableDrop'
import type { VariableDrag } from './useVariableDrop'
import { WidgetLibrary } from './WidgetLibrary'
import type { LibraryTab } from './WidgetLibrary'
import './editor.css'

/** 编辑态右侧栏：属性检查器 / AI 助手，二者共用同一栏位避免双侧栏挤压画布。 */
export type EditorRightPanel = 'props' | 'ai'

export interface EditorShellProps extends ProjectConfigProps {
  screen: ScreenJson
  equipment?: EquipmentControls
  onManageScreens?: () => void
  screenEntries?: readonly ScreenIndexEntry[]
  simulator?: boolean
  /** 当前画布实时草稿节点（含未保存新增/组合/拆组）；仅用于检查器展示与成员查询，不改保存基线。 */
  draftNodes?: readonly ScreenNode[]
  revision: number
  edges: readonly ScreenEdge[]
  tags: readonly TagDefinition[]
  tagsMap: ReadonlyMap<string, TagDefinition>
  editorState: CanvasEditorState
  selectedNode: ScreenNode | null
  selectedEdge: ScreenEdge | null
  selectedManifest: WidgetManifest | null
  meta: ScreenMetaDraft
  /** 组合内单成员聚焦信息；存在时由壳层透传给单节点 `Inspector`。 */
  focusedGroupInfo?: { nodeId: string; groupId: string } | null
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
  /** 左侧栏当前标签（传入 `projectPanel` 时支持在 工程 / 控件 / 变量 间受控切换）。 */
  libraryTab?: LibraryTab
  onLibraryTabChange?: (tab: LibraryTab) => void
  /** 左侧栏「工程」目录树内容。 */
  projectPanel?: ReactNode
  onAddWidget: (widgetId: string) => void
  onDropWidget: (widgetId: string, client: Point) => void
  onAddVariable?: (tagId: string, client?: Point) => void
  onBeginVariableDrag?: (tagId: string) => VariableDrag | undefined
  onBatchEdit?: (patch: CanvasBatchPatch) => void
  onSave: () => void
  onUndo: () => void
  onRedo: () => void
  onToggleGrid: () => void
  onToggleSnap: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomToFit: () => void
  onInsertText: () => void
  onCommand: (command: CanvasCommand) => void
  onOpenBatchClone?: () => void
  onOpenShortcutHelp?: () => void
  /** 组成员清单/右键菜单进入单成员聚焦编辑。 */
  onInspectMember?: (nodeId: string) => void
  /** 单节点聚焦时返回整组选中。 */
  onReturnToGroup?: (groupId: string) => void
  /** 批量面板组合；缺省回退到 `onCommand('group')`。 */
  onGroup?: () => void
  /** 批量面板/单节点面板取消组合；缺省回退到 `onCommand('ungroup')`。 */
  onUngroup?: () => void
  onUpdateNode: (patch: NodePatch) => void
  onUpdateEdge: (patch: EdgePatch) => void
  onBindTag: (slotKey: string, tagId: string | null) => void
  onPolicy?: (tagId: string) => void
  onSwapWidget: (widgetId: string) => WidgetSwapResult | undefined
  onMetaChange: (patch: ScreenMetaDraft) => void
  onNotify: Notify
  onOpenAssetPicker?: (onPick: (relativePath: string) => void) => void
}

function selectedNodesOf(nodes: readonly ScreenNode[], ids: readonly string[] | undefined): ScreenNode[] {
  if (!ids?.length) return []
  const byId = new Map(nodes.map((node) => [node.id, node]))
  return ids.flatMap((id) => {
    const node = byId.get(id)
    return node ? [node] : []
  })
}

export function EditorShell(props: EditorShellProps) {
  const drop = useVariableDrop(props)
  const aiAvailable = props.aiAvailable === true
  // 权限收紧时（`aiAvailable` 变假）立即回落到属性页，避免残留无权内容。
  const panel: EditorRightPanel = aiAvailable && props.rightPanel === 'ai' ? 'ai' : 'props'
  const { selectionCount = 0 } = props.editorState
  const multiple = selectionCount > 1
  const inspected = multiple ? '多选' : props.editorState.selectedLabelKey ? '标签'
    : props.selectedNode ? '节点' : props.selectedEdge ? '连线' : '画面'
  const selectedNodes = selectedNodesOf(props.draftNodes ?? props.screen.nodes, props.editorState.selectedNodeIds)
  // 草稿只替换节点与连线供检查器展示/成员查询；标题、修订号、画布元数据与保存基线仍取 props.screen。
  const inspectorScreen = props.draftNodes
    ? { ...props.screen, nodes: [...props.draftNodes], edges: [...props.edges] }
    : props.screen
  const onGroup = props.onGroup ?? (() => props.onCommand('group'))
  const onUngroup = props.onUngroup ?? (() => props.onCommand('ungroup'))
  return (
    <div className="hmi-editor" data-panel={panel}>
      <WidgetLibrary
        tags={props.tags}
        tab={props.libraryTab}
        onTabChange={props.onLibraryTabChange}
        projectPanel={props.projectPanel}
        onAdd={props.onAddWidget}
        onAddVariable={props.onAddVariable}
        onVariableDrag={drop.onVariableDrag}
        disabled={props.picking}
      />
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
          onCommand={props.onCommand}
          onOpenBatchClone={props.onOpenBatchClone}
          onOpenShortcutHelp={props.onOpenShortcutHelp}
          picking={props.picking === true}
        />
        <div
          ref={props.canvasHost}
          className="hmi-editor__canvas"
          {...drop.handlers}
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
            <span className="hmi-muted hmi-editor__right-kind">{inspected}</span>
          </div>
        )}
        {panel === 'ai'
          ? <div className="hmi-editor__right-body hmi-editor__right-body--ai">{props.aiPanel}</div>
          : multiple ? (
            <BatchInspector
              state={props.editorState}
              picking={props.picking === true}
              selectedNodes={selectedNodes}
              screen={inspectorScreen}
              onBatchEdit={props.onBatchEdit}
              onCommand={props.onCommand}
              onInspectMember={props.onInspectMember}
              onGroup={onGroup}
              onUngroup={onUngroup}
            />
          ) : (
            <div className="hmi-editor__right-body">
              <ButtonTitleTooltips>
                <Inspector
                  screenEntries={props.screenEntries}
                  defaultScreenId={props.defaultScreenId}
                  onSetDefaultScreen={props.onSetDefaultScreen}
                  projectDefaultTheme={props.projectDefaultTheme}
                  onChangeProjectDefaultTheme={props.onChangeProjectDefaultTheme}
                  projectConfigBusy={props.projectConfigBusy}
                  onManageScreens={props.onManageScreens}
                  equipment={props.equipment}
                  simulator={props.simulator}
                  screen={inspectorScreen}
                  revision={props.revision}
                  edges={props.edges}
                  node={props.selectedNode}
                  edge={props.selectedEdge}
                  manifest={props.selectedManifest}
                  selectedLabelKey={props.editorState.selectedLabelKey}
                  onClearLabelSelection={props.onClearLabelSelection}
                  focusedGroupInfo={props.focusedGroupInfo}
                  onReturnToGroup={props.onReturnToGroup}
                  onUngroup={onUngroup}
                  tags={props.tags}
                  tagsMap={props.tagsMap}
                  meta={props.meta}
                  onUpdateNode={props.onUpdateNode}
                  onUpdateEdge={props.onUpdateEdge}
                  onBind={props.onBindTag}
                  onPolicy={props.onPolicy}
                  onSwap={props.onSwapWidget}
                  onMetaChange={props.onMetaChange}
                  onNotify={props.onNotify}
                  onOpenAssetPicker={props.onOpenAssetPicker}
                />
              </ButtonTitleTooltips>
            </div>
          )}
      </aside>
      {drop.feedback}
    </div>
  )
}
