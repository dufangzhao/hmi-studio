import type { CanvasEditorState } from '../canvas/HmiCanvas'
import {
  IconFit, IconGrid, IconRedo, IconSave, IconText, IconTrash, IconUndo, IconWarning, IconZoomIn,
  IconZoomOut,
} from '../app/icons'

export interface EditorToolbarProps {
  state: CanvasEditorState
  revision: number
  zoomLabel: string
  gridVisible: boolean
  snapEnabled: boolean
  saving: boolean
  errorCount: number | null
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
}

export function EditorToolbar(props: EditorToolbarProps) {
  const { state } = props
  const selection = state.selectedNodeId
    ? `节点 ${state.selectedNodeId}`
    : state.selectedEdgeId ? `连线 ${state.selectedEdgeId}` : '未选中'

  return (
    <div className="hmi-editor-toolbar" role="toolbar" aria-label="画面编辑工具栏">
      <button
        type="button"
        className="hmi-btn hmi-btn--primary hmi-btn--save"
        disabled={props.saving}
        onClick={props.onSave}
        title="保存画面（Ctrl+S）"
      >
        <IconSave size={14} />
        <span>保存</span>
        {state.dirty ? <span className="hmi-dirty-dot" aria-label="有未保存修改" /> : null}
      </button>
      <span className="hmi-badge tabular-nums" title="当前画面 revision">rev {props.revision}</span>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <button
        type="button"
        className="hmi-icon-btn"
        disabled={!state.canUndo}
        onClick={props.onUndo}
        title="撤销（Ctrl+Z）"
        aria-label="撤销"
      >
        <IconUndo size={15} />
      </button>
      <button
        type="button"
        className="hmi-icon-btn"
        disabled={!state.canRedo}
        onClick={props.onRedo}
        title="重做（Ctrl+Y）"
        aria-label="重做"
      >
        <IconRedo size={15} />
      </button>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <button
        type="button"
        className="hmi-icon-btn"
        data-active={props.gridVisible}
        onClick={props.onToggleGrid}
        title="显示 / 隐藏网格"
        aria-label="切换网格"
        aria-pressed={props.gridVisible}
      >
        <IconGrid size={15} />
      </button>
      <button
        type="button"
        className="hmi-btn hmi-btn--ghost"
        data-active={props.snapEnabled}
        onClick={props.onToggleSnap}
        title="切换对齐吸附"
        aria-pressed={props.snapEnabled}
      >
        吸附
      </button>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <button type="button" className="hmi-icon-btn" onClick={props.onZoomOut} title="缩小" aria-label="缩小">
        <IconZoomOut size={15} />
      </button>
      <span className="hmi-zoom-label tabular-nums" title="当前缩放">{props.zoomLabel}</span>
      <button type="button" className="hmi-icon-btn" onClick={props.onZoomIn} title="放大" aria-label="放大">
        <IconZoomIn size={15} />
      </button>
      <button type="button" className="hmi-btn hmi-btn--ghost" onClick={props.onZoomToFit} title="适配视口">
        <IconFit size={14} />
        <span>适配</span>
      </button>

      <span className="hmi-toolbar__sep" aria-hidden="true" />

      <button type="button" className="hmi-btn hmi-btn--ghost" onClick={props.onInsertText} title="插入文字标注">
        <IconText size={14} />
        <span>插入文字</span>
      </button>
      <button
        type="button"
        className="hmi-btn hmi-btn--ghost"
        disabled={!state.selectedNodeId && !state.selectedEdgeId}
        onClick={props.onDeleteSelected}
        title="删除选中节点或连线（Delete）"
      >
        <IconTrash size={14} />
        <span>删除选中</span>
      </button>

      <span className="hmi-toolbar__spacer" />
      <span className="hmi-toolbar__selection hmi-muted" title="当前选中">{selection}</span>
      <button
        type="button"
        className="hmi-btn hmi-btn--ghost"
        data-tone={props.errorCount && props.errorCount > 0 ? 'bad' : 'good'}
        onClick={props.onOpenDiagnostics}
        title="查看工程诊断列表"
      >
        <IconWarning size={14} />
        <span className="tabular-nums">
          {props.errorCount === null ? '校验' : props.errorCount > 0 ? `${props.errorCount} 错误` : '0 错误'}
        </span>
      </button>
    </div>
  )
}
