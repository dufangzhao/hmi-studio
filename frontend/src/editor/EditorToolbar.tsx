import { Tooltip } from '../components/Tooltip'
import type { CanvasEditorState } from '../canvas/HmiCanvas'
import type { CanvasCommand } from '../canvas/selectionEditing'
import {
  IconCopy, IconCut, IconDuplicate, IconFit, IconGrid, IconGroup, IconPaste, IconRedo, IconSave,
  IconSelectAll, IconText, IconTrash, IconUndo, IconUngroup, IconZoomIn, IconZoomOut,
} from '../app/icons'
import { ArrangeMenu } from './ArrangeMenu'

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
  onCommand: (command: CanvasCommand) => void
  picking?: boolean
}

const commands = [
  ['selectAll', '全选', 'A', IconSelectAll],
  ['cut', '剪切', 'X', IconCut],
  ['copy', '复制', 'C', IconCopy],
  ['paste', '粘贴', 'V', IconPaste],
  ['duplicate', '创建副本', 'D', IconDuplicate],
  ['delete', '删除选中', 'Delete', IconTrash],
] as const

export function EditorToolbar(props: EditorToolbarProps) {
  const { state } = props
  const count = state.selectionCount ?? (state.selectedNodeId || state.selectedEdgeId ? 1 : 0)
  const nodeCount = state.selectedNodeCount ?? Number(!!state.selectedNodeId)
  const singleGroupSelected =
    state.canUngroup === true && (state.selectionUnitCount ?? 0) === 1 && nodeCount >= 2
  const selection = state.selectedLabelKey
    ? '标签已选中'
    : singleGroupSelected
      ? `已选组合（${nodeCount} 项）`
      : count
        ? `已选 ${count} 项`
        : '未选中'
  const modifier = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'
  const hasNodes = nodeCount > 0
  const canEdit = !props.picking && !state.selectedLabelKey && !state.selectionLocked
  const canGroup = canEdit && state.canGroup === true
  const canUngroup = canEdit && state.canUngroup === true

  const enabled = {
    selectAll: !props.picking,
    cut: canEdit && hasNodes,
    copy: canEdit && hasNodes,
    paste: !props.picking && !state.selectedLabelKey && state.canPaste,
    duplicate: canEdit && hasNodes,
    delete: canEdit && count > 0,
  }

  const groupHint = props.picking
    ? '选择 AI 目标期间不可组合'
    : state.selectedLabelKey
      ? '标签选中时不可组合控件'
      : state.selectionLocked
        ? '选区中有锁定的控件，解锁后可组合或取消组合'
        : canUngroup
          ? `取消组合（${modifier}+Shift+G）· 拆散组合为独立控件；无需拆散也可双击或从右侧成员清单单独编辑成员`
          : canGroup
            ? `组合选中控件（${modifier}+G）· 组合后可整体拖动、对齐和复制`
            : `选中 2 个及以上未成组控件后可组合（${modifier}+G）`

  const groupAction = canUngroup ? (
    <button
      type="button"
      className="hmi-btn hmi-btn--ghost"
      data-active="true"
      aria-label="取消组合"
      aria-keyshortcuts="Control+Shift+G Meta+Shift+G"
      onClick={() => props.onCommand('ungroup')}
    >
      <IconUngroup size={14} />
      <span>取消组合</span>
    </button>
  ) : (
    <button
      type="button"
      className="hmi-btn hmi-btn--ghost"
      data-active={canGroup ? 'true' : undefined}
      disabled={!canGroup}
      aria-label="组合"
      aria-keyshortcuts="Control+G Meta+G"
      onClick={() => props.onCommand('group')}
    >
      <IconGroup size={14} />
      <span>组合</span>
    </button>
  )

  return (
    <div className="hmi-editor-toolbar" role="toolbar" aria-label="画面编辑工具栏">
      <div className="hmi-toolbar__group">
        <Tooltip content={`保存画面（${modifier}+S）`}>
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
        <Tooltip content="当前画面版本"><span className="hmi-badge tabular-nums">rev {props.revision}</span></Tooltip>

        <Tooltip content={`撤销（${modifier}+Z）`}>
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
        <Tooltip content={`重做（${modifier}+Y）`}>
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
      </div>
      <div className="hmi-toolbar__group hmi-toolbar__editing">
        {commands.map(([command, label, key, Icon]) => {
          const shortcut = command === 'delete' ? key : `${modifier}+${key}`
          const hint = command === 'selectAll' ? `。按住 ${modifier} 点击可加选或取消，也可拖框多选。` : ''
          const action = (
            <button type="button" className="hmi-icon-btn" disabled={!enabled[command]} aria-label={label}
              aria-keyshortcuts={command === 'delete' ? key : `Control+${key} Meta+${key}`}
              onClick={() => props.onCommand(command)}>
              <Icon size={15} />
            </button>
          )
          return (
            <Tooltip key={command} content={`${label}（${shortcut}）${hint}`}>
              {enabled[command] ? action : <span className="hmi-toolbar__action">{action}</span>}
            </Tooltip>
          )
        })}
        <Tooltip content={groupHint}>
          {canUngroup || canGroup ? groupAction : <span className="hmi-toolbar__action">{groupAction}</span>}
        </Tooltip>
        <ArrangeMenu state={state} picking={props.picking === true} modifier={modifier} onCommand={props.onCommand} />
      </div>
      <div className="hmi-toolbar__group">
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

        <Tooltip content="插入文字标注">
          <button type="button" className="hmi-btn hmi-btn--ghost" aria-label="插入文字" disabled={props.picking} onClick={props.onInsertText}>
            <IconText size={14} />
            <span>插入文字</span>
          </button>
        </Tooltip>
      </div>
      <div className="hmi-toolbar__group">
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
          <button type="button" className="hmi-btn hmi-btn--ghost" aria-label="适配视口" disabled={props.picking} onClick={props.onZoomToFit}>
            <IconFit size={14} />
            <span>适配</span>
          </button>
        </Tooltip>
      </div>
      <Tooltip content={`${state.selectedNodeId ?? state.selectedEdgeId ?? selection} · 取消选择（Esc）`}>
        <button type="button" className="hmi-btn hmi-btn--ghost hmi-toolbar__selection tabular-nums"
          disabled={props.picking || (!count && !state.selectedLabelKey)}
          onClick={() => props.onCommand('clear')} aria-label="取消选择" aria-live="polite">{selection}</button>
      </Tooltip>
    </div>
  )
}
