import { EquipmentBinding } from './EquipmentBinding'
import { equipmentKinds } from '../core/equipment'
import type { EquipmentControls } from './EquipmentBinding'
import { resolveDestination } from '../core/screenTarget'
import { disconnectedCablePort } from '../core/cableTerminal'
import type { BuiltInThemeId, ScreenIndexEntry } from '../contracts'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { useMemo, useState } from 'react'
import type { EdgeArrow, EdgeKind, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import type { NodePatch, EdgePatch } from '../canvas/HmiCanvas'
import { rotatedBox } from '../canvas/selectionGroups'
import type { WidgetSwapResult } from '../core/swapWidget'
import { resolveWidgetSlot, widgetDefaults } from '../core/widgetRegistry'
import { supportsConnectionPoints } from '../core/connectionPoints'
import { patchLabelProps, readEditableLabel } from '../core/editableLabels'
import type { LabelPatch } from '../core/editableLabels'
import type { ScreenMetaDraft } from '../app/screenMeta'
import type { Notify } from '../app/toast'
import {
  IconChevronDown, IconChevronUp, IconCopy, IconEdit, IconInfo, IconLayers, IconLock, IconStar, IconSwap,
} from '../app/icons'
import { styleDefaults } from '../widgets/_shared/style'
import { telemetryCardDefaultRows } from '../widgets/telemetry-card'
import { hasTelemetryCardRowBindings } from './telemetryCardGroups'
import { DEFAULT_GAUGE_MAX, DEFAULT_GAUGE_MIN, rescaleZonesForRange } from '../widgets/analog-gauge/zones'
import { ConnectionPointsSection } from './ConnectionPointsSection'
import { AppearanceColorField } from './AppearanceColorField'
import { InspectorGaugeZones } from './InspectorGaugeZones'
import {
  LedMatrixItemsEditor,
  MultiStateMappingsEditor,
  TelemetryCardRowsEditor,
  TelemetryTableAxisEditor,
  TelemetryTableCellsEditor,
  TrendPanelSeriesEditor,
} from './InspectorStructuredProps'
import { LabelInspector } from './LabelInspector'
import { PropsForm } from './PropsForm'
import type { PropCustomFieldRenderer } from './PropsForm'
import { TagBindingPanel } from './TagBindingPanel'
import { dynamicSlotPatterns } from './tagFilter'
import { SwapWidgetDialog } from './SwapWidgetDialog'

const EDGE_ARROWS: { value: EdgeArrow; label: string }[] = [
  { value: 'none', label: '无箭头' },
  { value: 'end', label: '终点箭头' },
  { value: 'start', label: '起点箭头' },
  { value: 'both', label: '双向箭头' },
]

const EDGE_KINDS: { value: EdgeKind; label: string; short: string }[] = [
  { value: 'bus', label: '母线联络（4px 实线）', short: '母线' },
  { value: 'cable', label: '一次电缆（2.2px 实线）', short: '电缆' },
  { value: 'dashed', label: '备用 / 联络（2px 虚线）', short: '虚线' },
  { value: 'signal', label: '测控信号（1.5px 点线）', short: '信号' },
  { value: 'mechanical', label: '机械轴连线（4px 实线）', short: '机械轴' },
]

const THEME_CHOICES = [
  { value: 'engineering-light', label: '明亮工程' },
  { value: 'control-dark', label: '暗色中控' },
]

const CATEGORY_LABEL: Record<string, string> = {
  electrical: '电气一次',
  control: '操作控制',
  display: '监测显示',
  equipment: '设备图元',
  annotation: '标注装饰',
}

function readNodeCaption(node: ScreenNode): string | null {
  for (const key of ['title', 'label', 'text', 'subtitle'] as const) {
    const value = node.props[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function copyIdentifier(text: string, label: string, onNotify: Notify): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(
      () => onNotify(`已复制${label}`, 'info'),
      () => onNotify(`${label}：${text}`, 'info'),
    )
    return
  }
  onNotify(`${label}：${text}`, 'info')
}

export interface ProjectConfigProps {
  defaultScreenId?: string
  onSetDefaultScreen?: (screenId: string) => void
  projectDefaultTheme?: BuiltInThemeId
  onChangeProjectDefaultTheme?: (theme: BuiltInThemeId) => void
  projectConfigBusy?: boolean
}

export interface InspectorProps extends ProjectConfigProps {
  screen: ScreenJson
  equipment?: EquipmentControls
  onManageScreens?: () => void
  screenEntries?: readonly ScreenIndexEntry[]
  simulator?: boolean
  revision: number
  edges: readonly ScreenEdge[]
  node: ScreenNode | null
  edge: ScreenEdge | null
  manifest: WidgetManifest | null
  tags: readonly TagDefinition[]
  tagsMap: ReadonlyMap<string, TagDefinition>
  meta: ScreenMetaDraft
  onUpdateNode: (patch: NodePatch) => void
  onUpdateEdge: (patch: EdgePatch) => void
  onBind: (slotKey: string, tagId: string | null) => void
  onPolicy?: (tagId: string) => void
  onSwap: (widgetId: string) => WidgetSwapResult | undefined
  onMetaChange: (patch: ScreenMetaDraft) => void
  onNotify: Notify
  /** 由 EditorShell 传入：当前独立标签所属设备仍由 `node` 表示。 */
  selectedLabelKey?: string | null
  /** 返回控件属性或清除标签选择。 */
  onClearLabelSelection?: () => void
  /** 组合内单成员聚焦编辑时由 EditorShell 传入（WP-W1-D2 透传）。 */
  focusedGroupInfo?: { nodeId: string; groupId: string } | null
  onReturnToGroup?: (groupId: string) => void
  onUngroup?: () => void
  /** Phase 12：打开素材库选择器并回填相对路径。 */
  onOpenAssetPicker?: (onPick: (relativePath: string) => void) => void
}

export function Inspector(props: InspectorProps) {
  const { node, edge, manifest } = props
  const labelKey = props.selectedLabelKey ?? null
  const focusedGroup = node && props.focusedGroupInfo && props.focusedGroupInfo.nodeId === node.id
    ? props.focusedGroupInfo
    : null
  const focusBanner = focusedGroup
    ? (
      <GroupFocusBanner
        groupId={focusedGroup.groupId}
        onReturnToGroup={props.onReturnToGroup}
        onUngroup={props.onUngroup}
      />
    )
    : null
  const label = useMemo(() => {
    // 独立 text-label 继续走原节点属性；只有真实存在的标签才切到专用面板。
    if (!node || !labelKey || node.widgetId === 'text-label') return undefined
    return readEditableLabel(node, labelKey)
  }, [node, labelKey])

  if (node && label && labelKey) {
    const patchLabel = (patch: LabelPatch) => {
      if (node.locked === true) return
      const next = patchLabelProps(node, labelKey, patch)
      // `patchLabelProps` 在无改动时返回原对象，避免失焦写入空事务。
      if (next === node.props) return
      props.onUpdateNode({ props: next })
    }
    return (
      <>
        {focusBanner}
        <LabelInspector
          key={`${node.id}:${labelKey}`}
          node={node}
          manifest={manifest}
          labelKey={labelKey}
          label={label}
          locked={node.locked === true}
          onPatch={patchLabel}
          onBack={() => props.onClearLabelSelection?.()}
        />
      </>
    )
  }
  if (node && manifest) return <NodeInspector key={node.id} {...props} node={node} manifest={manifest} />
  if (edge) return <EdgeInspector {...props} edge={edge} />
  return <ScreenInspector {...props} />
}

function GroupFocusBanner({ groupId, onReturnToGroup, onUngroup }: {
  groupId: string
  onReturnToGroup?: (groupId: string) => void
  onUngroup?: () => void
}) {
  return (
    <div className="hmi-inspector__group-focus-banner" role="status">
      <p className="hmi-inspector__group-focus-text">
        {`正在单独编辑组合内成员（${groupId}）—— 修改不会拆散原有组合`}
      </p>
      <div className="hmi-inspector__group-focus-actions">
        <button
          type="button"
          className="hmi-btn hmi-btn--outline"
          onClick={() => onReturnToGroup?.(groupId)}
        >
          返回整组
        </button>
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost"
          onClick={() => onUngroup?.()}
        >
          取消组合
        </button>
      </div>
    </div>
  )
}

function NodeInspector(props: InspectorProps & { node: ScreenNode; manifest: WidgetManifest }) {
  const { node, manifest, onUpdateNode, onBind, onSwap, onNotify, tags } = props
  const [swapping, setSwapping] = useState(false)
  const [techOpen, setTechOpen] = useState(false)
  const [rawBindingsOpen, setRawBindingsOpen] = useState(false)
  const merged = useMemo(() => {
    const next: Record<string, unknown> = { ...styleDefaults(manifest), ...widgetDefaults(manifest), ...node.props }
    if (manifest.id === 'telemetry-card' && node.props.rows === undefined) {
      next.rows = telemetryCardDefaultRows()
    }
    return next
  }, [manifest, node.props])
  const focusedGroup = props.focusedGroupInfo && props.focusedGroupInfo.nodeId === node.id
    ? props.focusedGroupInfo
    : null
  const connectionPointWidget = supportsConnectionPoints(manifest.id)
  // 设备图的连接点由专用分区编辑；原始数组不再出现在动态属性里，避免手改 JSON。
  // 通用装饰样式（tone/density/radius 与 manifest.style.variant 覆盖的 variant）统一隐藏，
  // 控件自有语义 variant（plain/badge/card、primary/danger/neutral 等）继续保留。
  const action = merged.openMode ?? merged.clickAction ?? merged.action
  const linksPopup = action === 'popup' || action === 'open-popup'
  const linksScreen = action === 'screen' || action === 'navigate'
  const dynamicSchema = useMemo(() => {
    return Object.fromEntries(
      Object.entries(manifest.propsSchema).filter(([name]) => {
        if (manifest.id === 'push-button' && action !== 'write' &&
          ['confirm', 'confirmText', 'directConfirm', 'writeValue'].includes(name)) return false
        if (name === 'simulationFeedback' || (name === 'interlockText' && !node.tagBindings.interlock)) return false
        if (name === 'targetScreen' && !linksScreen || name === 'targetPopup' && !linksPopup) return false
        if (name === 'decimals' && manifest.id === 'numeric-box' && merged.format !== 'decimal') return false
        if (manifest.id === 'vfd-converter' && name.startsWith('simMax') && merged.simulateDrive !== true) return false
        if (supportsConnectionPoints(manifest.id) && (name === 'enabledPorts' || name === 'connectionPoints')) {
          return false
        }
        if (name === 'tone' || name === 'density' || name === 'radius' || name === 'color') return false
        if (name === 'variant' && Array.isArray(manifest.style?.variant)) return false
        return true
      }),
    )
  }, [manifest, merged.simulateDrive, merged.format, linksScreen, linksPopup, action, node.tagBindings.interlock])
  const gaugeZonesField = (name: string) => manifest.id === 'analog-gauge' && name === 'zones'
  const isStructuredField = (name: string) =>
    gaugeZonesField(name) ||
    (manifest.id === 'selector-switch' && name === 'options') ||
    (manifest.id === 'telemetry-card' && name === 'rows') ||
    (manifest.id === 'telemetry-table' && (name === 'rows' || name === 'columns')) ||
    (manifest.id === 'led-matrix' && name === 'items') ||
    (manifest.id === 'multi-state-text' && name === 'mappings') ||
    (manifest.id === 'trend-panel' && name === 'series')
  const hasJsonProps = Object.entries(dynamicSchema).some(([name, prop]) =>
    !isStructuredField(name) && (prop.type === 'array' || prop.type === 'object'))
  const bindingPatterns = dynamicSlotPatterns(manifest).filter(pattern => !pattern.startsWith('^entry'))
  const locked = node.locked === true
  const { defaultSize } = manifest
  const customSize = manifest.resizable && (node.width !== defaultSize.width || node.height !== defaultSize.height)
  function resetSize() {
    if (!customSize || locked) return
    // 从中心缩放以保留接线轴线。靠近画布边缘时让外框留在画布内。
    const pageW = props.meta.width ?? props.screen.canvas.width
    const pageH = props.meta.height ?? props.screen.canvas.height
    const x = node.x + (node.width - defaultSize.width) / 2
    const y = node.y + (node.height - defaultSize.height) / 2
    const bounds = rotatedBox({ x, y, ...defaultSize, rotation: node.rotation })
    if (bounds.right - bounds.left > pageW + 0.001 || bounds.bottom - bounds.top > pageH + 0.001) {
      onNotify('默认尺寸超出画布，请调整画布或手动设置宽高。', 'warn')
      return
    }
    onUpdateNode({
      x: x + Math.max(0, -bounds.left) - Math.max(0, bounds.right - pageW),
      y: y + Math.max(0, -bounds.top) - Math.max(0, bounds.bottom - pageH),
      ...defaultSize,
    })
  }
  const gaugeMin = finiteNumber(merged.min, DEFAULT_GAUGE_MIN)
  const gaugeMax = finiteNumber(merged.max, DEFAULT_GAUGE_MAX)

  function updateProp(name: string, value: unknown) {
    // 只落用户改动的键，不把默认值整体物化进 JSON，保持磁盘 diff 最小。
    const next: Record<string, unknown> = { ...node.props }
    if (['openMode', 'clickAction', 'action'].includes(name) && value !== action) {
      const popup = value === 'popup' || value === 'open-popup'
      const screen = value === 'screen' || value === 'navigate'
      if (popup || screen) {
        const raw = popup ? next.targetPopup || next.targetScreen : next.targetScreen
        const target = resolveDestination(props.screenEntries, raw, popup ? 'popup' : 'screen')
        delete next.targetScreen
        delete next.targetPopup
        if (target) next[popup ? 'targetPopup' : 'targetScreen'] = target
      }
    }
    if (name === 'targetPopup' || name === 'targetScreen') {
      // Remove the legacy fallback so clearing a target cannot open a hidden destination.
      delete next.targetScreen
      delete next.targetPopup
    }
    if (value === undefined) delete next[name]
    else next[name] = value
    if (manifest.id === 'cable-terminal' && (name === 'terminalMode' || name === 'terminalDirection')) {
      const removed = disconnectedCablePort(node.id, next, props.edges)
      if (removed) {
        onNotify(`${removed === 'top' ? '上端' : '下端'}仍有连线。请先移开该连线，或使用贯通连接。`, 'warn')
        return
      }
    }
    if (manifest.id === 'analog-gauge' && (name === 'min' || name === 'max')
      && typeof value === 'number' && Number.isFinite(value)) {
      const oldMin = finiteNumber(merged.min, DEFAULT_GAUGE_MIN)
      const oldMax = finiteNumber(merged.max, DEFAULT_GAUGE_MAX)
      const newMin = name === 'min' ? value : oldMin
      const newMax = name === 'max' ? value : oldMax
      if (newMin !== oldMin || newMax !== oldMax) {
        const rescaled = rescaleZonesForRange(node.props.zones ?? merged.zones, oldMin, oldMax, newMin, newMax)
        if (rescaled) next.zones = rescaled
      }
    }
    onUpdateNode({ props: next })
  }

  function updatePropAndBindings(name: string, value: unknown, tagBindings: Record<string, string>) {
    if (locked) return
    const next: Record<string, unknown> = { ...node.props }
    if (value === undefined) delete next[name]
    else next[name] = value
    const patch: NodePatch = { props: next, tagBindings }
    // 第一次批量填入时保留原先十行卡的容量。手调尺寸、已有读数或下方没有空位时沿用滚动列表。
    if (manifest.id === 'telemetry-card' && name === 'rows' && Array.isArray(value) &&
      Array.isArray(merged.rows) && merged.rows.length === 1 && !hasTelemetryCardRowBindings(node.tagBindings) &&
      !customSize && !node.rotation) {
      const lines = Math.ceil(value.length / (String(merged.columns) === '2' ? 2 : 1))
      const height = Math.min(240, 40 + lines * (merged.compact === false ? 24 : 20))
      if (height > node.height && node.y + height <= (props.meta.height ?? props.screen.canvas.height)) {
        const occupied = props.screen.nodes.some(other => {
          if (other.id === node.id) return false
          const box = rotatedBox(other)
          return box.right > node.x && box.left < node.x + node.width &&
            box.bottom > node.y + node.height && box.top < node.y + height
        })
        if (!occupied) patch.height = height
      }
    }
    onUpdateNode(patch)
  }

  const customField: PropCustomFieldRenderer = (name, _prop, value, change) => {
    if (name === 'targetScreen' || name === 'targetPopup') {
      const popup = name === 'targetPopup'
      const entries = (props.screenEntries ?? []).filter(entry => (entry.kind === 'popup') === popup)
      const raw = String(value || (popup ? merged.targetScreen ?? '' : ''))
      const selected = resolveDestination(props.screenEntries, raw, popup ? 'popup' : 'screen') ?? raw
      const noun = popup ? '弹窗' : '画面'
      return <select className="hmi-input" id={`prop-${name}`} aria-label={`目标${noun}`}
        disabled={locked} value={selected} onChange={e => change(e.target.value)}>
        <option value="">{entries.length ? `选择${noun}…` : `请先新建${noun}`}</option>
        {selected && !entries.some(entry => entry.id === selected) &&
          <option value={selected} disabled>原目标不可用，请重新选择</option>}
        {entries.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
      </select>
    }
    if (manifest.id === 'selector-switch' && name === 'options' && Array.isArray(value)) {
      return <div className="hmi-struct-editor">
        {value.map((option, i) => (
          <div key={i} className="hmi-binding__row">
            <span className="hmi-badge">{i}</span>
            <input className="hmi-input" aria-label={`档位 ${i} 名称`} value={String(option)} disabled={locked}
              onChange={e => change(value.map((old, j) => j === i ? e.target.value : old))}
              onBlur={e => {
                if (!e.target.value.trim()) change(value.map((old,j) => j === i ? `档位 ${i + 1}（示例）` : old))
              }} />
            {i === value.length - 1 && i > 0 &&
              <button type="button" className="hmi-btn hmi-btn--tiny" disabled={locked}
                aria-label="删除末档" onClick={() => change(value.slice(0, -1))}>移除</button>}
          </div>
        ))}
        <button type="button" className="hmi-btn hmi-btn--outline" disabled={locked}
          onClick={() => change([...value, `档位 ${value.length + 1}（示例）`])}>＋ 添加档位</button>
      </div>
    }
    if (gaugeZonesField(name)) {
      return (
        <InspectorGaugeZones
          value={value}
          min={gaugeMin}
          max={gaugeMax}
          disabled={locked}
          onChange={change}
        />
      )
    }
    if (manifest.id === 'telemetry-card' && name === 'rows') {
      return (
        <TelemetryCardRowsEditor
          value={value}
          onChange={change}
          onCommit={(nextRows, nextBindings) => updatePropAndBindings('rows', nextRows, nextBindings)}
          disabled={locked}
          tags={tags}
          tagBindings={node.tagBindings}
          slot={resolveWidgetSlot(manifest, 'row1')}
          onBind={onBind}
        />
      )
    }
    if (manifest.id === 'telemetry-table' && (name === 'rows' || name === 'columns')) {
      return (
        <TelemetryTableAxisEditor
          axis={name}
          value={value}
          onChange={change}
          tagBindings={node.tagBindings}
          onCommit={(nextItems, nextBindings) => updatePropAndBindings(name, nextItems, nextBindings)}
          disabled={locked}
        />
      )
    }
    if (manifest.id === 'led-matrix' && name === 'items') {
      return (
        <LedMatrixItemsEditor
          value={value}
          onChange={change}
          onCommit={(nextItems, nextBindings) => updatePropAndBindings('items', nextItems, nextBindings)}
          disabled={locked}
          tags={tags}
          tagBindings={node.tagBindings}
          slot={resolveWidgetSlot(manifest, 'led1')}
          onBind={onBind}
        />
      )
    }
    if (manifest.id === 'multi-state-text' && name === 'mappings') {
      return (
        <MultiStateMappingsEditor
          value={value}
          onChange={change}
          disabled={locked}
        />
      )
    }
    if (manifest.id === 'trend-panel' && name === 'series') {
      return (
        <TrendPanelSeriesEditor
          value={value}
          onChange={change}
          onCommit={(nextSeries, nextBindings) => updatePropAndBindings('series', nextSeries, nextBindings)}
          disabled={locked}
          tags={tags}
          tagBindings={node.tagBindings}
          slot={resolveWidgetSlot(manifest, 'series1')}
          onBind={onBind}
        />
      )
    }
    return undefined
  }

  function swap(widgetId: string) {
    const result = onSwap(widgetId)
    setSwapping(false)
    if (!result) {
      onNotify('替换失败：画布未处于编辑态或目标控件未注册。', 'error')
      return
    }
    const dropped = result.droppedEdgeIds.length
    if (result.warnings.length === 0) {
      onNotify(`已替换为 ${widgetId}，绑定与连线全部保留。`, 'success')
      return
    }
    onNotify(
      `已替换为 ${widgetId}：保留 ${result.keptEdgeIds.length} 条连线，丢弃 ${dropped} 条连线。`,
      'warn',
      result.warnings.join('；'),
    )
  }

  const displayCaption = readNodeCaption(node)
  const bindingCount = Object.keys(node.tagBindings).length

  return (
    <div className="hmi-inspector">
      {focusedGroup && (
        <GroupFocusBanner
          groupId={focusedGroup.groupId}
          onReturnToGroup={props.onReturnToGroup}
          onUngroup={props.onUngroup}
        />
      )}
      <section className="hmi-inspector__section hmi-inspector__identity">
        <header className="hmi-inspector__head hmi-inspector__identity-head">
          <div className="hmi-inspector__identity-main">
            <span className="hmi-section-title">{manifest.name}</span>
            {displayCaption && (
              <Tooltip content={displayCaption}>
                <span className="hmi-inspector__caption">{displayCaption}</span>
              </Tooltip>
            )}
          </div>
          <div className="hmi-inspector__identity-ops">
            <Tooltip content={techOpen ? '收起技术详情与属性键' : '查看节点 ID、控件标识与属性键'}>
              <button
                type="button"
                className="hmi-icon-btn hmi-inspector__tech-btn"
                data-active={techOpen}
                aria-label="技术详情"
                aria-expanded={techOpen}
                onClick={() => setTechOpen((open) => !open)}
              >
                <IconInfo size={14} />
              </button>
            </Tooltip>
            <Tooltip content={locked ? '节点已锁定，请先解锁' : '替换为其它控件'}>
              <button
                type="button"
                className="hmi-btn hmi-btn--outline hmi-btn--tiny"
                aria-label="替换控件"
                onClick={() => setSwapping(true)}
                disabled={locked}
              >
                <IconSwap size={13} />
                <span>替换</span>
              </button>
            </Tooltip>
          </div>
        </header>
        {techOpen && (
          <div className="hmi-inspector__tech-panel" role="region" aria-label="控件技术详情">
            <div className="hmi-inspector__tech-row">
              <span className="hmi-muted">分类</span>
              <span className="hmi-badge">{CATEGORY_LABEL[manifest.category] ?? manifest.category} · {manifest.category}</span>
            </div>
            <div className="hmi-inspector__tech-row">
              <span className="hmi-muted">控件</span>
              <code className="hmi-inspector__tech-code tabular-nums">{manifest.id}</code>
              <Tooltip content="复制控件类型">
                <button
                  type="button"
                  className="hmi-icon-btn hmi-inspector__copy-btn"
                  aria-label="复制控件类型"
                  onClick={() => copyIdentifier(manifest.id, '控件类型', onNotify)}
                >
                  <IconCopy size={12} />
                </button>
              </Tooltip>
            </div>
            <div className="hmi-inspector__tech-row">
              <span className="hmi-muted">节点</span>
              <code className="hmi-inspector__tech-code tabular-nums">{node.id}</code>
              <Tooltip content="复制节点编号">
                <button
                  type="button"
                  className="hmi-icon-btn hmi-inspector__copy-btn"
                  aria-label="复制节点编号"
                  onClick={() => copyIdentifier(node.id, '节点编号', onNotify)}
                >
                  <IconCopy size={12} />
                </button>
              </Tooltip>
            </div>
          </div>
        )}
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">几何与层</span>
          {customSize && !locked
            ? <Tooltip content={`恢复到 ${defaultSize.width} × ${defaultSize.height}，保留变量和接线`}>
                <button type="button" className="hmi-btn hmi-btn--ghost hmi-btn--tiny" onClick={resetSize}>
                  恢复默认尺寸
                </button>
              </Tooltip>
            : <span className="hmi-muted">{locked ? '已锁定' : '可编辑'}</span>}
        </header>
        <div className="hmi-grid2">
          <NumberField
            label="X" value={node.x} step={1} disabled={locked}
            onChange={(x) => { if (!locked) onUpdateNode({ x }) }}
          />
          <NumberField
            label="Y" value={node.y} step={1} disabled={locked}
            onChange={(y) => { if (!locked) onUpdateNode({ y }) }}
          />
          <NumberField
            label="W" value={node.width} step={1} min={1} disabled={locked}
            onChange={(width) => { if (!locked) onUpdateNode({ width }) }}
          />
          <NumberField
            label="H" value={node.height} step={1} min={1} disabled={locked}
            onChange={(height) => { if (!locked) onUpdateNode({ height }) }}
          />
        </div>
        <div className="hmi-grid2">
          <NumberField
            label="旋转°"
            value={node.rotation ?? 0}
            step={15}
            disabled={!manifest.rotatable || locked}
            onChange={(rotation) => { if (!locked) onUpdateNode({ rotation }) }}
          />
          <NumberField
            label="Z 层"
            value={node.zIndex ?? 0}
            step={1}
            onChange={(zIndex) => onUpdateNode({ zIndex })}
          />
        </div>
        <Tooltip content="锁定后不可拖动、缩放或删除">
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-btn--block"
            data-active={locked}
            onClick={() => onUpdateNode({ locked: !locked })}
          >
            <IconLock size={14} />
            <span>{locked ? '已锁定（点击解锁）' : '锁定节点'}</span>
          </button>
        </Tooltip>
      </section>

      {connectionPointWidget && (
        <ConnectionPointsSection
          node={node}
          manifest={manifest}
          edges={props.edges}
          locked={locked}
          onUpdateNode={onUpdateNode}
          onNotify={onNotify}
        />
      )}

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head"><span className="hmi-section-title">外观</span></header>
        <AppearanceColorField
          id={`node-color-${node.id}`}
          label="控件颜色"
          hint="默认跟随状态与主题。指定颜色后在编辑态与正常/带电态生效；运行态遇到失电、故障、告警或未知质量时仍优先显示安全语义色。"
          value={node.props.color}
          disabled={locked}
          onChange={(color) => updateProp('color', color)}
        />
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            动态属性{hasJsonProps && <SectionHint label="动态属性" content="离开 JSON 输入框时会检查格式。检查通过后，修改才会应用到画面。" />}
          </span>
          <span className="hmi-muted">{Object.keys(dynamicSchema).length}</span>
        </header>
        {manifest.id === 'busbar' && (
          <div className="hmi-muted">母线左右两端各有一个固定接线点，可直接拖线。下方的端口数只计算上下支路。</div>
        )}
        <PropsForm
          schema={dynamicSchema}
          props={merged}
          onChange={updateProp}
          customField={customField}
          showKeys={techOpen}
          onPickAsset={props.onOpenAssetPicker && !locked
            ? (propName) => props.onOpenAssetPicker?.((path) => updateProp(propName, path))
            : undefined}
        />
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            变量绑定{bindingPatterns.length > 0 && <SectionHint label="变量绑定"
              content={`扩展字段名称需符合以下格式\n${bindingPatterns.join(' / ')}`} />}
          </span>
          <span className="hmi-muted tabular-nums">{bindingCount}</span>
        </header>
        {props.equipment && equipmentKinds.includes(node.widgetId) &&
          !(node.widgetId === 'push-button' && action !== 'write') &&
          <EquipmentBinding key={node.id} node={node} controls={props.equipment} tags={tags}
            screenId={props.screen.id} onUpdate={onUpdateNode}/>}
        {manifest.id === 'telemetry-table' ? (
          <>
            <TelemetryTableCellsEditor
              rows={merged.rows}
              columns={merged.columns}
              disabled={locked}
              tags={tags}
              tagBindings={node.tagBindings}
              slot={resolveWidgetSlot(manifest, 'cell_r1_c1')}
              onBind={onBind}
            />
            {bindingCount > 0 && (
              <div className="hmi-inspector__raw-bindings">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-inspector__raw-toggle"
                  aria-expanded={rawBindingsOpen}
                  onClick={() => setRawBindingsOpen((open) => !open)}
                >
                  <span>原始槽位明细 (<span className="tabular-nums">{bindingCount}</span>)</span>
                  {rawBindingsOpen ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                </button>
                {rawBindingsOpen && (
                  <TagBindingPanel node={node} manifest={manifest} tags={tags} disabled={locked} onBind={onBind} onNotify={onNotify} />
                )}
              </div>
            )}
          </>
        ) : (
          <TagBindingPanel node={node} manifest={manifest} tags={tags} disabled={locked} onBind={onBind} onNotify={onNotify} onPolicy={props.onPolicy} onUpdate={onUpdateNode} />
        )}
      </section>

      {props.simulator && manifest.propsSchema.simulationFeedback && (
        <details className="hmi-inspector__section hmi-simulation-settings">
          <summary className="hmi-section-title">仿真设置</summary>
          <div className="hmi-binding__head">
            自动模拟分合闸
            <SectionHint label="自动模拟分合闸" content="开启后，分合闸指令会更新绑定的只读位置反馈。关闭后可在仿真面板手动改变位置，测试拒动或延迟。" />
            <button type="button" className="hmi-switch hmi-switch--compact" role="switch"
              aria-label="自动模拟分合闸" aria-checked={merged.simulationFeedback === 'bound'}
              data-on={merged.simulationFeedback === 'bound'} disabled={locked}
              onClick={() => updateProp('simulationFeedback', merged.simulationFeedback === 'bound' ? 'manual' : 'bound')}>
              <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
              {merged.simulationFeedback === 'bound' ? '开' : merged.simulationFeedback === 'manual' ? '关' : '旧配置'}
            </button>
          </div>
          {merged.simulationFeedback === 'legacy' && <small className="hmi-muted">沿用旧编号匹配。开启后改用绑定的反馈。</small>}
        </details>
      )}
      {swapping
        ? (
          <SwapWidgetDialog
            node={node}
            current={manifest}
            edges={props.edges}
            tagsMap={props.tagsMap}
            onCancel={() => setSwapping(false)}
            onConfirm={swap}
          />
        )
        : null}
    </div>
  )
}

function EdgeInspector(props: InspectorProps & { edge: ScreenEdge }) {
  const { edge, onUpdateEdge, onNotify } = props
  const [techOpen, setTechOpen] = useState(false)
  const kindMeta = EDGE_KINDS.find((item) => item.value === edge.kind)
  return (
    <div className="hmi-inspector">
      <section className="hmi-inspector__section hmi-inspector__identity">
        <header className="hmi-inspector__head hmi-inspector__identity-head">
          <div className="hmi-inspector__identity-main">
            <span className="hmi-section-title">连线</span>
            <span className="hmi-badge">{kindMeta?.short ?? edge.kind}</span>
          </div>
          <Tooltip content={techOpen ? '收起连线技术详情' : '查看连线编号与端点'}>
            <button
              type="button"
              className="hmi-icon-btn hmi-inspector__tech-btn"
              data-active={techOpen}
              aria-label="技术详情"
              aria-expanded={techOpen}
              onClick={() => setTechOpen((open) => !open)}
            >
              <IconInfo size={14} />
            </button>
          </Tooltip>
        </header>
        {techOpen && (
          <div className="hmi-inspector__tech-panel" role="region" aria-label="连线技术详情">
            <div className="hmi-inspector__tech-row">
              <span className="hmi-muted">编号</span>
              <code className="hmi-inspector__tech-code tabular-nums">{edge.id}</code>
              <Tooltip content="复制连线编号">
                <button
                  type="button"
                  className="hmi-icon-btn hmi-inspector__copy-btn"
                  aria-label="复制连线编号"
                  onClick={() => copyIdentifier(edge.id, '连线编号', onNotify)}
                >
                  <IconCopy size={12} />
                </button>
              </Tooltip>
            </div>
            <div className="hmi-inspector__tech-row">
              <span className="hmi-muted">端点</span>
              <code className="hmi-inspector__tech-code tabular-nums">
                {edge.source.nodeId}:{edge.source.portId} → {edge.target.nodeId}:{edge.target.portId}
              </code>
            </div>
          </div>
        )}
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head"><span className="hmi-section-title">外观</span></header>
        <label className="hmi-form__row">
          <span className="hmi-form__label">线型</span>
          <select
            className="hmi-input"
            value={edge.kind}
            onChange={(event) => onUpdateEdge({ kind: event.target.value as EdgeKind })}
          >
            {EDGE_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
        </label>
        <label className="hmi-form__row">
          <span className="hmi-form__label">电压等级</span>
          <input
            className="hmi-input tabular-nums"
            value={edge.voltageLevel ?? ''}
            placeholder="如 35kV / 400V"
            onChange={(event) => onUpdateEdge({ voltageLevel: event.target.value || undefined })}
          />
        </label>
        <label className="hmi-form__row">
          <span className="hmi-form__label">连线标签</span>
          <input
            className="hmi-input"
            value={edge.label ?? ''}
            placeholder="线中段胶囊标签"
            onChange={(event) => onUpdateEdge({ label: event.target.value || undefined })}
          />
        </label>
        <label className="hmi-form__row">
          <span className="hmi-form__label">箭头样式</span>
          <select
            className="hmi-input"
            value={edge.arrow ?? 'none'}
            onChange={(event) => {
              const next = event.target.value as EdgeArrow
              onUpdateEdge({ arrow: next === 'none' ? undefined : next })
            }}
          >
            {EDGE_ARROWS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </label>
        <AppearanceColorField
          id={`edge-color-${edge.id}`}
          label="连线颜色"
          hint="默认跟随带电拓扑自动着色。指定颜色后在编辑态与带电态生效；运行态遇到失电或未知时仍自动切换为安全语义色。"
          value={edge.color}
          onChange={(color) => onUpdateEdge({ color })}
        />
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            拐点<SectionHint label="拐点" content="单击连线添加拐点。拖动拐点可移动，双击可删除。" />
          </span>
          <span className="hmi-muted"><span className="tabular-nums">{edge.vertices?.length ?? 0}</span> 个</span>
        </header>
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-btn--block"
          onClick={() => {
            onUpdateEdge({ vertices: [] })
            onNotify('已重置为正交自动路由', 'info')
          }}
        >
          重置为自动正交
        </button>
      </section>
    </div>
  )
}

function ScreenInspector(props: InspectorProps) {
  const { screen, meta, onMetaChange, defaultScreenId, onSetDefaultScreen,
    projectDefaultTheme, onChangeProjectDefaultTheme, projectConfigBusy } = props
  const entry = props.screenEntries?.find(item => item.id === screen.id)
  const title = entry?.title ?? meta.title ?? screen.title
  const width = meta.width ?? screen.canvas.width
  const height = meta.height ?? screen.canvas.height
  const gridSize = meta.gridSize ?? screen.canvas.gridSize
  const themeOverride = meta.themeOverride !== undefined ? meta.themeOverride : screen.themeOverride ?? null

  return (
    <div className="hmi-inspector">
      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">画面设置</span>
          <span className="hmi-badge tabular-nums">rev {props.revision}</span>
        </header>
        <div className="hmi-form__row">
          <span className="hmi-form__label">{entry?.kind === 'popup' ? '弹窗名称' : '画面名称'}</span>
          {props.onManageScreens
            ? <button type="button" className="hmi-inspector__screen-name" onClick={props.onManageScreens} title="在工程目录中重命名或管理画面">
                <span className="hmi-inspector__screen-title">{title}</span><IconEdit size={13}/>
              </button>
            : <input className="hmi-input" value={title} readOnly={!!entry}
                onChange={event => onMetaChange({ title: event.target.value })} />}
        </div>
        {entry != null && entry.kind !== 'popup' && defaultScreenId && (
          screen.id === defaultScreenId ? (
            <span className="hmi-inspector__default-screen">
              <IconStar size={13} />当前为工程默认主画面
            </span>
          ) : onSetDefaultScreen && (
            <button
              type="button"
              className="hmi-btn"
              disabled={projectConfigBusy}
              onClick={() => onSetDefaultScreen(screen.id)}
            >
              <IconStar size={13} />设为工程默认主画面
            </button>
          )
        )}
        <div className="hmi-grid2">
          <StackedNumberField label="画布宽" value={width} step={10} min={320} onChange={(value) => onMetaChange({ width: value })} />
          <StackedNumberField label="画布高" value={height} step={10} min={240} onChange={(value) => onMetaChange({ height: value })} />
        </div>
        <StackedNumberField label="网格" value={gridSize} step={1} min={2} onChange={(value) => onMetaChange({ gridSize: value })} />
        {projectDefaultTheme && onChangeProjectDefaultTheme && (
          <label className="hmi-form__row">
            <span className="hmi-form__label">工程默认主题</span>
            <select
              className="hmi-input"
              aria-label="工程默认主题"
              value={projectDefaultTheme}
              disabled={projectConfigBusy}
              onChange={(event) => {
                const next = event.target.value as BuiltInThemeId
                if (next !== projectDefaultTheme) onChangeProjectDefaultTheme(next)
              }}
            >
              {THEME_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
            </select>
          </label>
        )}
        <label className="hmi-form__row">
          <span className="hmi-form__label">画面主题</span>
          <select
            className="hmi-input"
            value={themeOverride ?? ''}
            onChange={(event) => onMetaChange({ themeOverride: event.target.value || null })}
          >
            <option value="">跟随工程默认主题</option>
            {THEME_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </select>
        </label>
        <p className="hmi-form__hint">边框内为运行画面。网格在保存后更新。</p>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">画面概览</span>
          <IconLayers size={14} />
        </header>
        <dl className="hmi-kv">
          <dt>节点</dt><dd className="tabular-nums">{screen.nodes.length}</dd>
          <dt>连线</dt><dd className="tabular-nums">{screen.edges.length}</dd>
        </dl>
      </section>
    </div>
  )
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function StackedNumberField({ label, value, step, min, disabled, onChange }: {
  label: string
  value: number
  step: number
  min?: number
  disabled?: boolean
  onChange: (value: number) => void
}) {
  return (
    <label className="hmi-form__row">
      <span className="hmi-form__label">{label}</span>
      <input
        className="hmi-input hmi-input--num tabular-nums"
        type="number"
        step={step}
        min={min}
        disabled={disabled}
        value={Number.isFinite(value) ? String(value) : '0'}
        onChange={(event) => {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed)) onChange(parsed)
        }}
      />
    </label>
  )
}

function NumberField({ label, value, step, min, disabled, onChange }: {
  label: string
  value: number
  step: number
  min?: number
  disabled?: boolean
  onChange: (value: number) => void
}) {
  return (
    <label className="hmi-numfield">
      <span className="hmi-numfield__label">{label}</span>
      <input
        className="hmi-input hmi-input--num tabular-nums"
        type="number"
        step={step}
        min={min}
        disabled={disabled}
        value={Number.isFinite(value) ? String(value) : '0'}
        onChange={(event) => {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed)) onChange(parsed)
        }}
      />
    </label>
  )
}
