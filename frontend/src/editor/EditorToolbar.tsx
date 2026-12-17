import { Tooltip } from '../components/Tooltip'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import {
  IconFit, IconGrid, IconRedo, IconSave, IconText, IconTrash, IconUndo,
  IconZoomIn, IconZoomOut,
} from '../app/icons'

export interface EditorToolbarProps {
  state: CanvasEditorState
  revision: number
  zoomLabel: string
  gridVisible: boolean
  snapEnabled: boolean
  saving: boolean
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
  picking?: boolean
}

export function EditorToolbar(props: EditorToolbarProps) {
  const { state } = props
  const selection = state.selectedLabelKey ? '标签已选中' : state.selectedNodeId
    ? `控件 ${state.selectedNodeId}`
    : state.selectedEdgeId ? `连线 ${state.selectedEdgeId}` : '未选中'

  return (
    <div className="hmi-editor-toolbar" role="toolbar" aria-label="画面编辑工具栏">
      <Tooltip content="保存画面（Ctrl+S）">
        <button
          type="button"
          className="hmi-btn hmi-btn--primary hmi-btn--save"
          disabled={props.saving}
          onClick={props.onSave}
        >
          <IconSave size={14} />
          <span>保存</span>
          {state.dirty ? <span className="hmi-dirty-dot" aria-label="有未保存修改" /> : null}
        </button>
      </Tooltip>
      <Tooltip content="当前画面 revision"><span className="hmi-badge tabular-nums">rev {props.revision}</span></Tooltip>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <Tooltip content="撤销（Ctrl+Z）">
        <button
          type="button"
          className="hmi-icon-btn"
          disabled={props.picking || !state.canUndo}
          onClick={props.onUndo}
          aria-label="撤销"
        >
          <IconUndo size={15} />
        </button>
      </Tooltip>
      <Tooltip content="重做（Ctrl+Y）">
        <button
          type="button"
          className="hmi-icon-btn"
          disabled={props.picking || !state.canRedo}
          onClick={props.onRedo}
          aria-label="重做"
        >
          <IconRedo size={15} />
        </button>
      </Tooltip>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <Tooltip content="显示 / 隐藏网格">
        <button
          type="button"
          className="hmi-icon-btn"
          data-active={props.gridVisible}
          onClick={props.onToggleGrid}
          aria-label="切换网格"
          aria-pressed={props.gridVisible}
        >
          <IconGrid size={15} />
        </button>
      </Tooltip>
      <Tooltip content="切换对齐吸附">
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost"
          data-active={props.snapEnabled}
          onClick={props.onToggleSnap}
          aria-pressed={props.snapEnabled}
        >
          吸附
        </button>
      </Tooltip>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <Tooltip content="缩小">
        <button type="button" className="hmi-icon-btn" disabled={props.picking} onClick={props.onZoomOut} aria-label="缩小">
          <IconZoomOut size={15} />
        </button>
      </Tooltip>
      <Tooltip content="当前缩放"><span className="hmi-zoom-label tabular-nums">{props.zoomLabel}</span></Tooltip>
      <Tooltip content="放大">
        <button type="button" className="hmi-icon-btn" disabled={props.picking} onClick={props.onZoomIn} aria-label="放大">
          <IconZoomIn size={15} />
        </button>
      </Tooltip>
      <Tooltip content="适配视口">
        <button type="button" className="hmi-btn hmi-btn--ghost" disabled={props.picking} onClick={props.onZoomToFit}>
          <IconFit size={14} />
          <span>适配</span>
        </button>
      </Tooltip>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <Tooltip content="插入文字标注">
        <button type="button" className="hmi-btn hmi-btn--ghost" disabled={props.picking} onClick={props.onInsertText}>
          <IconText size={14} />
          <span>插入文字</span>
        </button>
      </Tooltip>
      <Tooltip content="删除选中节点或连线（Delete）">
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost"
          disabled={props.picking || !!state.selectedLabelKey || (!state.selectedNodeId && !state.selectedEdgeId)}
          aria-label="删除选中"
          onClick={props.onDeleteSelected}
        >
          <IconTrash size={14} />
          <span>删除选中</span>
        </button>
      </Tooltip>

      <span className="hmi-toolbar__spacer" />
      <Tooltip content="当前选中"><span className="hmi-toolbar__selection hmi-muted">{selection}</span></Tooltip>
    </div>
  )
}
