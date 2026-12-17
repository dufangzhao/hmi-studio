import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { useMemo, useState } from 'react'
import type { EdgeKind, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import type { NodePatch, EdgePatch } from '../canvas/HmiCanvas'
import type { WidgetSwapResult } from '../core/swapWidget'
import { widgetDefaults } from '../core/widgetRegistry'
import { supportsConnectionPoints } from '../core/connectionPoints'
import { patchLabelProps, readEditableLabel } from '../core/editableLabels'
import type { LabelPatch } from '../core/editableLabels'
import type { ScreenMetaDraft } from '../app/screenMeta'
import type { Notify } from '../app/toast'
import { IconLock, IconLayers, IconSwap } from '../app/icons'
import { styleDefaults, styleFormProps } from '../widgets/_shared/style'
import { ConnectionPointsSection } from './ConnectionPointsSection'
import { LabelInspector } from './LabelInspector'
import { PropsForm } from './PropsForm'
import { TagBindingPanel } from './TagBindingPanel'
import { dynamicSlotPatterns } from './tagFilter'
import { SwapWidgetDialog } from './SwapWidgetDialog'

const EDGE_KINDS: { value: EdgeKind; label: string }[] = [
  { value: 'bus', label: 'bus · 母线联络 4px 实线' },
  { value: 'cable', label: 'cable · 一次电缆 2.2px 实线' },
  { value: 'dashed', label: 'dashed · 备用/联络 2px 虚线' },
  { value: 'signal', label: 'signal · 测控信号 1.5px 点线' },
]

const THEME_CHOICES = [
  { value: '', label: '跟随工程默认主题' },
  { value: 'engineering-light', label: 'engineering-light · 浅蓝工程' },
  { value: 'control-dark', label: 'control-dark · 暗色中控' },
]

export interface InspectorProps {
  screen: ScreenJson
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
  onSwap: (widgetId: string) => WidgetSwapResult | undefined
  onMetaChange: (patch: ScreenMetaDraft) => void
  onNotify: Notify
  /** 由 EditorShell 传入：当前独立标签所属设备仍由 `node` 表示。 */
  selectedLabelKey?: string | null
  /** 返回控件属性或清除标签选择。 */
  onClearLabelSelection?: () => void
}

export function Inspector(props: InspectorProps) {
  const { node, edge, manifest } = props
  const labelKey = props.selectedLabelKey ?? null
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
    )
  }
  if (node && manifest) return <NodeInspector key={node.id} {...props} node={node} manifest={manifest} />
  if (edge) return <EdgeInspector {...props} edge={edge} />
  return <ScreenInspector {...props} />
}

function NodeInspector(props: InspectorProps & { node: ScreenNode; manifest: WidgetManifest }) {
  const { node, manifest, onUpdateNode, onBind, onSwap, onNotify, tags } = props
  const [swapping, setSwapping] = useState(false)
  const merged = useMemo(
    () => ({ ...styleDefaults(manifest), ...widgetDefaults(manifest), ...node.props }),
    [manifest, node.props],
  )
  // 通用样式能力来自 Manifest 与既有 propsSchema 的同一份解析，只补未在动态属性中声明的键。
  const styleSchema = useMemo(() => styleFormProps(manifest), [manifest])
  const connectionPointWidget = supportsConnectionPoints(manifest.id)
  // 设备图的连接点由专用分区编辑；原始数组不再出现在动态属性里，避免手改 JSON。
  const dynamicSchema = useMemo(() => {
    if (!supportsConnectionPoints(manifest.id)) return manifest.propsSchema
    return Object.fromEntries(
      Object.entries(manifest.propsSchema)
        .filter(([name]) => name !== 'enabledPorts' && name !== 'connectionPoints'),
    )
  }, [manifest])
  const hasJsonProps = Object.values(dynamicSchema).some(prop => prop.type === 'array' || prop.type === 'object')
  const bindingPatterns = dynamicSlotPatterns(manifest)
  const locked = node.locked === true

  function updateProp(name: string, value: unknown) {
    // 只落用户改动的键，不把默认值整体物化进 JSON，保持磁盘 diff 最小。
    const next = { ...node.props }
    if (value === undefined) delete next[name]
    else next[name] = value
    onUpdateNode({ props: next })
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

  return (
    <div className="hmi-inspector">
      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">{manifest.name}</span>
          <span className="hmi-badge tabular-nums">{manifest.category}</span>
        </header>
        <Tooltip content="节点 ID"><div className="hmi-inspector__id tabular-nums">{node.id}</div></Tooltip>
        <div className="hmi-muted tabular-nums">{manifest.id}</div>
        <Tooltip content={locked ? '节点已锁定，请先解锁' : '替换为其它控件'}>
          <button
            type="button"
            className="hmi-btn hmi-btn--outline hmi-btn--block"
            onClick={() => setSwapping(true)}
            disabled={locked}
          >
            <IconSwap size={14} />
            <span>替换控件</span>
          </button>
        </Tooltip>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">几何与层</span>
          <span className="hmi-muted">{locked ? '已锁定' : '可编辑'}</span>
        </header>
        <div className="hmi-grid2">
          <NumberField label="X" value={node.x} step={1} onChange={(x) => onUpdateNode({ x })} />
          <NumberField label="Y" value={node.y} step={1} onChange={(y) => onUpdateNode({ y })} />
          <NumberField label="W" value={node.width} step={1} min={1} onChange={(width) => onUpdateNode({ width })} />
          <NumberField label="H" value={node.height} step={1} min={1} onChange={(height) => onUpdateNode({ height })} />
        </div>
        <div className="hmi-grid2">
          <NumberField
            label="旋转°"
            value={node.rotation ?? 0}
            step={15}
            disabled={!manifest.rotatable}
            onChange={(rotation) => onUpdateNode({ rotation })}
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

      {Object.keys(styleSchema).length > 0 && (
        <section className="hmi-inspector__section">
          <header className="hmi-inspector__head">
            <span className="hmi-section-title">
              通用样式<SectionHint label="通用样式" content="样式只改变装饰。带电、报警、未知和联锁状态的颜色始终优先。" />
            </span>
            <span className="hmi-muted">{Object.keys(styleSchema).length} 项</span>
          </header>
          <PropsForm
            schema={styleSchema}
            props={{ ...merged, radius: node.props.radius }}
            onChange={updateProp}
            resettableEnum="radius"
          />
        </section>
      )}

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            动态属性{hasJsonProps && <SectionHint label="动态属性" content="离开 JSON 输入框时会检查格式。检查通过后，修改才会应用到画面。" />}
          </span>
          <span className="hmi-muted">{Object.keys(dynamicSchema).length}</span>
        </header>
        <PropsForm
          schema={dynamicSchema}
          props={merged}
          onChange={updateProp}
        />
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            变量绑定{bindingPatterns.length > 0 && <SectionHint label="变量绑定"
              content={`扩展字段名称需符合以下格式\n${bindingPatterns.join(' / ')}`} />}
          </span>
          <span className="hmi-muted tabular-nums">{Object.keys(node.tagBindings).length}</span>
        </header>
        <TagBindingPanel node={node} manifest={manifest} tags={tags} onBind={onBind} onNotify={onNotify} />
      </section>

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
  return (
    <div className="hmi-inspector">
      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">连线</span>
          <span className="hmi-badge">{edge.kind}</span>
        </header>
        <div className="hmi-inspector__id tabular-nums">{edge.id}</div>
        <div className="hmi-muted tabular-nums">
          {edge.source.nodeId}:{edge.source.portId} → {edge.target.nodeId}:{edge.target.portId}
        </div>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head"><span className="hmi-section-title">线型</span></header>
        <label className="hmi-form__row">
          <span className="hmi-form__label">kind</span>
          <select
            className="hmi-input"
            value={edge.kind}
            onChange={(event) => onUpdateEdge({ kind: event.target.value as EdgeKind })}
          >
            {EDGE_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
        </label>
        <label className="hmi-form__row">
          <span className="hmi-form__label">voltageLevel</span>
          <input
            className="hmi-input tabular-nums"
            value={edge.voltageLevel ?? ''}
            placeholder="如 35kV / 400V"
            onChange={(event) => onUpdateEdge({ voltageLevel: event.target.value || undefined })}
          />
        </label>
        <label className="hmi-form__row">
          <span className="hmi-form__label">label</span>
          <input
            className="hmi-input"
            value={edge.label ?? ''}
            placeholder="线中段胶囊标签"
            onChange={(event) => onUpdateEdge({ label: event.target.value || undefined })}
          />
        </label>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            拐点<SectionHint label="拐点" content="单击连线添加拐点。拖动拐点可移动，双击可删除。" />
          </span>
          <span className="hmi-muted tabular-nums">{edge.vertices?.length ?? 0} 个</span>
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
  const { screen, meta, onMetaChange } = props
  const title = meta.title ?? screen.title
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
        <label className="hmi-form__row">
          <span className="hmi-form__label">标题</span>
          <input
            className="hmi-input"
            value={title}
            onChange={(event) => onMetaChange({ title: event.target.value })}
          />
        </label>
        <div className="hmi-grid2">
          <NumberField label="画布宽" value={width} step={10} min={320} onChange={(value) => onMetaChange({ width: value })} />
          <NumberField label="画布高" value={height} step={10} min={240} onChange={(value) => onMetaChange({ height: value })} />
        </div>
        <NumberField label="网格" value={gridSize} step={1} min={2} onChange={(value) => onMetaChange({ gridSize: value })} />
        <label className="hmi-form__row">
          <span className="hmi-form__label">themeOverride</span>
          <select
            className="hmi-input"
            value={themeOverride ?? ''}
            onChange={(event) => onMetaChange({ themeOverride: event.target.value || null })}
          >
            {THEME_CHOICES.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </select>
        </label>
        <p className="hmi-form__hint">画布尺寸与网格在保存并重新加载后生效。</p>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">画面统计</span>
          <IconLayers size={14} />
        </header>
        <dl className="hmi-kv">
          <dt>节点</dt><dd className="tabular-nums">{screen.nodes.length}</dd>
          <dt>连线</dt><dd className="tabular-nums">{screen.edges.length}</dd>
          <dt>画面 ID</dt><dd className="tabular-nums">{screen.id}</dd>
        </dl>
      </section>
    </div>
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
