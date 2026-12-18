import {
  Graph, Selection, Transform, edgeToolPresets,
} from '@antv/x6'
import type { Edge, Node } from '@antv/x6'
import { register } from '@antv/x6-react-shape'
import {
  forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useSyncExternalStore,
} from 'react'
import type { CSSProperties } from 'react'
import type {
  NodeTopologyState, Point, ScreenEdge, ScreenJson, ScreenNode, TagDefinition, TopologyState, WidgetPort,
} from '../contracts'
import { parseConnectionPoints, supportsConnectionPoints } from '../core/connectionPoints'
import { computeWidgetSwap } from '../core/swapWidget'
import type { WidgetSwapResult } from '../core/swapWidget'
import { getWidgetComponent, getWidgetManifest, resolveBusbarPorts, widgetDefaults, widgetManifests } from '../core/widgetRegistry'
import { radiusValue, readStyle, resolveWidgetStyle, styleDefaults, toneColor } from '../widgets/_shared/style'
import { realtimeStore, useTagValues } from '../services/realtimeStore'
import type { RealtimeStore } from '../services/realtimeStore'
import {
  HMI_NODE_SHAPE, createNodePorts, edgeLineAttrs, edgePresentation, nodeFromX6Cell, nodeToX6Cell,
  screenToX6Cells, topologyColor, topologyPortKey, x6ToScreenJson,
} from './serialization'
import { applyScreenSnapshot, screenEdgeIdOf as screenEdgeId, writeNodeCell } from './applyScreenSnapshot'
import type { SnapshotApplyResult } from './applyScreenSnapshot'
import { bindEditorEdgeLayout } from './editorEdgeLayout'
import { ScreenHistory } from './screenHistory'
import type { ScreenMetaChange } from './screenHistory'
import type { ScreenMetaDraft } from '../app/screenMeta'
import { stableJson } from '../core/stableJson'
import { TREND_FACEPLATE_ID, trendFaceplateId } from './trendActivation'
import type { CanvasMode, HmiEdgeCell, HmiNodeCell, WidgetPortMetadata } from './serialization'
import { createFaceplateActivation } from './faceplateActivation'
import { bindLabelEditing } from './labelEditing'
import { newCellId, runSelectionCommand } from './selectionEditing'
import type { CanvasBatchPatch, CanvasClipboard, CanvasCommand } from './selectionEditing'
import { clipboardAt, createGroupFocus, expandGroups, groupOf, locked, selectionState } from './selectionGroups'
import type { GroupMemberFocus } from './selectionGroups'
import { bindSmartGuides, SmartGuidesOverlay } from './SmartGuidesOverlay'
import type { OverlayHandle } from './SmartGuidesOverlay'
import { batchEditSelection } from './selectionLayout'
import { bindLayerOrder } from './selectionLayers'
import { addVariableWidget } from './variablePlacement'
import { bindDroppedVariable, inspectVariableDrop } from './variableDrop'
import type { BindingTarget, VariableDropPlan } from './variableDrop'
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE, bindMiddleMousePan, viewportOptions } from './viewportOptions'
import './canvas.css'

export interface CanvasEditorState {
  selectedNodeId: string | null
  selectedLabelKey?: string | null
  selectedEdgeId: string | null
  selectionCount?: number
  selectedNodeCount?: number
  selectedNodeIds?: string[]
  selectionUnitCount?: number
  canGroup?: boolean
  canUngroup?: boolean
  canResizeSelection?: boolean
  selectionLocked?: boolean
  canPaste?: boolean
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
}

export type NodePatch = Partial<Omit<ScreenNode, 'id' | 'widgetId'>>
export type EdgePatch = Partial<Pick<ScreenEdge, 'kind' | 'label' | 'voltageLevel' | 'vertices'>>

export type CanvasContextMenuTarget =
  | { kind: 'blank'; clientX: number; clientY: number; canvasPoint: Point }
  | { kind: 'edge'; clientX: number; clientY: number; edgeId: string }
  | { kind: 'node'; clientX: number; clientY: number; nodeId: string; groupId: string | null }
  | { kind: 'selection'; clientX: number; clientY: number; nodeIds: string[]; groupId: string | null }

export interface RunWidgetContextMenuRequest {
  nodeId: string
  faceplateId: string | null
  clientX: number
  clientY: number
}

export interface HmiCanvasHandle {
  exportScreen(): ScreenJson
  /**
   * AI 提案单事务应用：整批增删改在**一个** `ai-apply` 批内完成，
   * 一次 `Ctrl+Z` 即完整回退到应用前状态，`Ctrl+Y` 完整重做。
   *
   * 返回 `undefined` 表示当前不在编辑态（运行态画布没有撤销栈，拒绝写入）。
   */
  applyScreenSnapshot(next: ScreenJson, meta: ScreenMetaChange): SnapshotApplyResult | undefined
  getUnsavedAiTxId(): number
  markAiChangesSaved(txId: number): void
  addNode(widgetId: string, pos?: Point): string | undefined
  addVariable(tagId: string, client?: Point): string | undefined
  variableDropAt(tagId: string, client: Point): VariableDropPlan | undefined
  bindVariable(target: BindingTarget, key: string): { ok: boolean; message: string } | undefined
  batchEdit(patch: CanvasBatchPatch): string | undefined
  runCommand(command: CanvasCommand): string | undefined
  paste(options?: { at?: Point }): boolean
  focusGroupMember(nodeId: string): void
  focusGroup(groupId: string): void
  clearFocusedRunNode(): void
  /** 清空编辑器选择（含节点与连线）；退出会话时使用，不写入撤销栈。 */
  clearSelection(): void
  clearLabelSelection(): void
  /** Confirm pending inline text before taking a save snapshot. */
  flushLabelEditor(): boolean
  updateNode(nodeId: string, patch: NodePatch): void
  updateEdge(edgeId: string, patch: EdgePatch): void
  swapNodeWidget(nodeId: string, newWidgetId: string): WidgetSwapResult | undefined
  undo(): void
  redo(): void
  zoomToFit(): void
  zoomIn(): void
  zoomOut(): void
  toggleGrid(): boolean
  toggleSnap(): boolean
  clientToCanvas(pos: Point): Point | undefined
}

export interface HmiCanvasProps {
  screen: ScreenJson
  mode: CanvasMode
  sessionVersion?: number
  /** 仅在编辑态拾取 AI 引用，不使用 X6 的编辑选区。 */
  picking?: boolean
  aiPickedNodeIds?: readonly string[]
  onToggleAiPickNode?: (nodeId: string) => void
  embed?: boolean
  tagsMap?: ReadonlyMap<string, TagDefinition>
  store?: RealtimeStore
  onOpenFaceplate?: (faceplateId: string, nodeId: string) => void
  focusedRunNodeId?: string | null
  onFocusRunNode?: (nodeId: string | null) => void
  onCanvasContextMenu?: (request: CanvasContextMenuTarget) => void
  onRunWidgetContextMenu?: (request: RunWidgetContextMenuRequest) => void
  onFocusedGroupMemberChange?: (info: GroupMemberFocus | null) => void
  onDraftMutation?: (baseline: ScreenJson) => void
  onHistoryMetaChange?: (meta: ScreenMetaDraft, baseline: ScreenJson) => void
  onEditorStateChange?: (state: CanvasEditorState, draft: ScreenJson, baseline: ScreenJson) => void
  className?: string
}

interface CanvasRuntime {
  screenId: string
  mode: CanvasMode
  store: RealtimeStore
  faceplate: ReturnType<typeof createFaceplateActivation>
  pickOrder: Map<string, number>
  focusedRunNodeId: string | null
  viewListeners: Set<() => void>
}

const runtimeByGraph = new WeakMap<Graph, CanvasRuntime>()
const DRAFT_CELL_FIELDS = new Set(['data', 'position', 'size', 'angle', 'zIndex', 'source', 'target', 'vertices'])

function useNodeTopology(graph: Graph, node: Node, runtime: CanvasRuntime): NodeTopologyState {
  const selector = useMemo(() => {
    let previous: NodeTopologyState = { state: 'unknown', ports: {} }
    return {
      subscribe: (listener: () => void) => runtime.store.subscribeTopology(runtime.screenId, listener),
      snapshot: () => {
        const topology = runtime.store.getTopology(runtime.screenId)
        const ids = node.getPorts().flatMap(({ id }) => id === undefined ? [] : [id])
        const state = topology?.nodes[node.id] ?? 'unknown'
        const portState = (id: string) => topology?.ports[topologyPortKey(node.id, id)] ?? 'unknown'
        if (previous.state === state && Object.keys(previous.ports).length === ids.length &&
          ids.every((id) => previous.ports[id] === portState(id))) return previous
        previous = { state, ports: Object.fromEntries(ids.map((id) => [id, portState(id)])) }
        return previous
      },
    }
  }, [graph, node, runtime])
  return useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
}

function WidgetNodeView({ node, graph }: { node: Node; graph: Graph }) {
  const runtime = runtimeByGraph.get(graph)
  const data = node.getData<ScreenNode | undefined>()
  // A removed X6 cell can lose its data before React Shape unmounts its view.
  return runtime && data ? <WidgetNodeContent {...{ node, graph, runtime, data }} /> : null
}

function WidgetNodeContent({ node, graph, runtime, data }: {
  node: Node
  graph: Graph
  runtime: CanvasRuntime
  data: ScreenNode
}) {
  const manifest = getWidgetManifest(data.widgetId)
  const Component = getWidgetComponent(data.widgetId)
  const size = node.getSize()
  const visiblePorts = node.getPorts().flatMap(({ widgetPort, hmiVisible }: WidgetPortMetadata): WidgetPort[] =>
    widgetPort && hmiVisible ? [widgetPort] : [],
  )
  const values = useTagValues(data.tagBindings, runtime.store)
  const topology = useNodeTopology(graph, node, runtime)
  const selector = useMemo(() => ({
    subscribe: (listener: () => void) => {
      if (runtime.mode !== 'edit') return () => {}
      graph.on('selection:changed', listener)
      return () => { graph.off('selection:changed', listener) }
    },
    subscribeView: (listener: () => void) => {
      runtime.viewListeners.add(listener)
      return () => { runtime.viewListeners.delete(listener) }
    },
    snapshot: () => runtime.mode === 'edit' && graph.isSelected(node),
    marker: () => runtime.mode === 'run' ? runtime.focusedRunNodeId === node.id : runtime.pickOrder.get(node.id),
  }), [graph, node, runtime])
  const selected = useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
  const marker = useSyncExternalStore(selector.subscribeView, selector.marker, selector.marker)
  const faceplate = manifest && (data.faceplateOverride ?? manifest.faceplate)
  const trendId = trendFaceplateId(runtime.mode, data, faceplate)
  const faceplateId = runtime.mode === 'run' ? (trendId ?? faceplate) : null
  const title = faceplateId === TREND_FACEPLATE_ID ? '左键聚焦 · 双击查看历史趋势'
    : faceplateId ? '左键聚焦 · 右键快捷操作 · 双击打开面板'
      : runtime.mode === 'run' && data.widgetId === 'nav-button' ? '左键聚焦 · 双击切换画面' : undefined
  const support = useMemo(() => manifest ? resolveWidgetStyle(manifest) : undefined, [manifest])
  const props = useMemo(() => ({
    ...(manifest ? styleDefaults(manifest) : {}),
    ...(manifest ? widgetDefaults(manifest) : {}),
    ...data.props,
  }), [manifest, data.props])
  const style = readStyle(props)
  const explicitRadius = support?.radius.find((radius) => radius === data.props.radius)
  // 旧画面没保存圆角时沿用控件外观；显式保存的 md 和其他档位一样生效。
  const styleVars = useMemo(() => {
    if (!support) return {} as CSSProperties
    const vars: Record<string, string> = {}
    if (support.tone.length > 0 && style.tone !== 'auto') {
      const color = toneColor(style.tone)
      if (color) vars['--hmi-style-tone'] = color
    }
    if (explicitRadius) vars['--hmi-style-radius'] = radiusValue(explicitRadius)
    return vars as CSSProperties
  }, [support, style.tone, explicitRadius])

  function open(id: string, target: string) {
    if (runtime.mode === 'run' && manifest) {
      runtime.faceplate.open(target === node.id ? (data.faceplateOverride ?? id) : id, target)
    }
  }

  const pickName = [data.props.label, data.props.text].find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  )
  return <div
    className="hmi-widget-host"
    data-ai-picked={typeof marker === 'number' ? marker : undefined}
    data-run-focused={marker === true ? 'true' : undefined}
    title={title}
    data-pick-name={runtime.mode === 'edit' ? pickName || manifest?.name || node.id : undefined}
    data-locked={data.locked ? '' : undefined}
    data-faceplate={faceplateId || undefined}
    data-style-tone={support && support.tone.length > 0 && style.tone !== 'auto' ? style.tone : undefined}
    data-style-variant={support && support.variant.length > 0 && style.variant !== 'solid' ? style.variant : undefined}
    data-style-density={support && support.density.length > 0 && style.density !== 'normal' ? style.density : undefined}
    data-style-radius={explicitRadius}
    style={styleVars}
    role={faceplateId ? 'button' : undefined}
    tabIndex={runtime.mode === 'run' ? (faceplateId ? 0 : -1) : undefined}
  >
    <Component
      {...size} nodeId={node.id} mode={runtime.mode} props={props} values={values} tagBindings={data.tagBindings}
      topology={topology} visiblePorts={visiblePorts} selected={selected} onOpenFaceplate={open}
    />
  </div>
}

register({
  shape: HMI_NODE_SHAPE,
  component: WidgetNodeView,
  effect: ['data', 'size', 'ports'],
  attrs: { fo: { overflow: 'visible' } },
})

function snapshot(screen: ScreenJson, graph: Graph): ScreenJson {
  return x6ToScreenJson(screen, {
    nodes: graph.getNodes().map((node) => node.toJSON() as HmiNodeCell),
    edges: graph.getEdges().map((edge) => edge.toJSON() as HmiEdgeCell),
  })
}

function editNode(
  cell: Node, next: ScreenNode, edges: ScreenEdge[],
): void {
  writeNodeCell(cell, next, createNodePorts(next, getWidgetManifest(next.widgetId), edges, 'edit'))
}

export function applyNodePatch(current: ScreenNode, patch: NodePatch): ScreenNode {
  const next = { ...current, ...patch }
  if (current.locked === true && patch.locked !== false) {
    for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
      if (!Object.hasOwn(patch, key)) continue
      if (current[key] === undefined) delete next[key]
      else (next as Record<string, unknown>)[key] = current[key]
    }
  }
  return next
}

function refreshTopology(graph: Graph, topology?: TopologyState): void {
  for (const edge of graph.getEdges()) {
    const kind = edge.getData<HmiEdgeCell['data']>().kind
    const state = topology?.edges[screenEdgeId(edge)] ?? 'unknown'
    const attrs = edgeLineAttrs(kind, state)
    if (edge.attr('line/stroke') !== attrs.stroke) edge.attr('line', attrs)
  }
  for (const node of graph.getNodes()) {
    for (const { id } of node.getPorts()) {
      if (id === undefined) continue
      const state = topology?.ports[topologyPortKey(node.id, id)] ?? 'unknown'
      const color = topologyColor(state)
      const path = 'attrs/portBody/stroke'
      if (node.getPortProp(id, path) !== color) node.setPortProp(id, path, color)
    }
  }
}

type VertexHandle = ReturnType<NonNullable<typeof edgeToolPresets.vertices.defaults.createHandle>>

function squareVertexHandle(handle: VertexHandle): void {
  handle.undelegateEvents()
  handle.container = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
  handle.setAttrs({
    width: 8, height: 8, fill: 'var(--hmi-surface)', stroke: 'var(--hmi-accent)',
    strokeWidth: 1.5, cursor: 'move',
  })
  handle.addClass(handle.prefixClassName('edge-tool-vertex'))
  handle.updatePosition = (x, y) => handle.setAttrs({ x: x - 4, y: y - 4 })
  handle.delegateEvents({ mousedown: 'onMouseDown', touchstart: 'onMouseDown', dblclick: 'onDoubleClick' })
}

function showEdgeEditing(edge: Edge, selection: 'none' | 'single' | 'multiple'): void {
  edge.attr('selection/strokeWidth', selection === 'none' ? 0 : 6, { presentationOnly: true })
  if (selection === 'single') {
    edge.addTools([
      { name: 'vertices', args: {
        removeRedundancies: false,
        processHandle: squareVertexHandle,
      } },
      { name: 'source-arrowhead', args: { attrs: { fill: 'var(--hmi-accent)', stroke: 'var(--hmi-surface)' } } },
      { name: 'target-arrowhead', args: { attrs: { fill: 'var(--hmi-accent)', stroke: 'var(--hmi-surface)' } } },
    ], { presentationOnly: true, reset: true })
  } else {
    edge.removeTools({ presentationOnly: true })
  }
}

function fit(graph: Graph): void {
  if (graph.getCells().length && graph.options.width > 0 && graph.options.height > 0) {
    graph.zoomToFit({ padding: 12 })
    graph.centerContent()
  }
}

interface ActiveCanvas {
  graph: Graph
  history?: ScreenHistory
  labels?: ReturnType<typeof bindLabelEditing>
  groups?: ReturnType<typeof createGroupFocus>
  focusMember?: (id: string) => void
  focusRun?: (id: string | null, notify?: boolean) => void
  guides?: ReturnType<typeof bindSmartGuides>
  publish: () => void
  setPicking: (active: boolean) => void
  runtime: CanvasRuntime
  screen: ScreenJson
  editing: boolean
  gridVisible: boolean
  snapToGridEnabled: boolean
  drawGrid: () => void
}

function pickOrder(ids?: readonly string[]) {
  return new Map(ids?.map((id, index) => [id, index + 1]))
}

function cellAt(graph: Graph, target: EventTarget | null) {
  if (!(target instanceof Element) || !graph.container.contains(target)) return
  const id = target.closest('[data-cell-id]')?.getAttribute('data-cell-id')
  if (id) return graph.getCellById(id)
  if (target.closest('.x6-widget-transform')) return graph.getSelectedCells()[0]
}

export function editContextTarget(
  graph: Graph, cell: ReturnType<typeof cellAt>, { clientX, clientY }: MouseEvent,
  clearGroupFocus?: () => void,
): CanvasContextMenuTarget {
  const point = { clientX, clientY }
  if (!cell) return { kind: 'blank', ...point, canvasPoint: graph.clientToLocal(clientX, clientY).toJSON() }
  if (cell.isEdge()) {
    const selected = graph.getSelectedCells()
    if (selected.length !== 1 || selected[0] !== cell) {
      clearGroupFocus?.()
      graph.resetSelection([cell])
    }
    return { kind: 'edge', ...point, edgeId: screenEdgeId(cell) }
  }
  if (!graph.isSelected(cell)) graph.resetSelection(cell)
  const nodes = graph.getSelectedCells().filter((item) => item.isNode())
  const groupId = cell.isNode() ? groupOf(cell) ?? null : null
  if (nodes.length > 1) {
    return {
      kind: 'selection', ...point, nodeIds: nodes.map((node) => node.id),
      groupId: groupId && nodes.every((node) => groupOf(node) === groupId) ? groupId : null,
    }
  }
  return { kind: 'node', ...point, nodeId: cell.id, groupId }
}

export function bindRunInteractions(
  graph: Graph, runtime: Pick<CanvasRuntime, 'faceplate' | 'focusedRunNodeId' | 'viewListeners'>,
  props: () => Pick<HmiCanvasProps, 'onFocusRunNode' | 'onRunWidgetContextMenu'>, signal: AbortSignal,
) {
  const { container } = graph
  const doc = container.ownerDocument
  const capture = { capture: true, signal }
  const { faceplate } = runtime
  const nodeAt = (target: EventTarget | null) => {
    const cell = cellAt(graph, target)
    return cell?.isNode() ? cell : null
  }
  const widgetOf = (node: Node) => graph.findViewByCell(node)?.container.querySelector<HTMLElement>('.hmi-widget-host')
  const focus = (id: string | null, notify = true) => {
    if (runtime.focusedRunNodeId === id) return
    runtime.focusedRunNodeId = id
    runtime.viewListeners.forEach((listener) => listener())
    if (notify) props().onFocusRunNode?.(id)
    if (!id && doc.activeElement instanceof HTMLElement && container.contains(doc.activeElement)) doc.activeElement.blur()
  }
  const focusNode = (node: Node) => {
    focus(node.id)
    widgetOf(node)?.focus({ preventScroll: true })
  }
  const activate = (node: Node) => {
    const id = widgetOf(node)?.dataset.faceplate
    if (id) faceplate.open(id, node.id)
    else {
      const data = node.getData<ScreenNode>()
      const screenId = data.props.targetScreen
      if (data.widgetId === 'nav-button' && typeof screenId === 'string' && screenId) {
        window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId } }))
      }
    }
  }
  doc.addEventListener('mousedown', (event) => {
    if (event.button !== 0 && event.button !== 2) return
    const node = nodeAt(event.target)
    if (node) event.preventDefault() // Focus only after a completed click, never on a drag.
    faceplate.press(event, node)
  }, capture)
  doc.addEventListener('mousemove', faceplate.move, capture)
  doc.addEventListener('mouseup', (event) => {
    if (event.button === 0 || event.button === 2) faceplate.release(event, nodeAt(event.target))
  }, capture)
  container.addEventListener('focusin', (event) => {
    const node = nodeAt(event.target)
    if (node) focus(node.id)
  }, capture)
  container.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const node = nodeAt(event.target)
    if (!faceplate.captureClick(event, node)) return
    if (node) focusNode(node)
    else focus(null)
  }, capture)
  container.addEventListener('dblclick', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const node = nodeAt(event.target)
    if (!node || !faceplate.captureDoubleClick(event, node)) return
    focusNode(node)
    activate(node)
  }, capture)
  container.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      focus(null)
      return
    }
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.stopPropagation()
    const node = nodeAt(event.target)
    if (!node || node.id !== runtime.focusedRunNodeId || !faceplate.captureKey(event)) return
    event.preventDefault()
    activate(node)
  }, capture)
  container.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const node = nodeAt(event.target)
    if (!node || !faceplate.captureContextMenu(event, node)) return
    focusNode(node)
    props().onRunWidgetContextMenu?.({
      nodeId: node.id, faceplateId: widgetOf(node)?.dataset.faceplate ?? null,
      clientX: event.clientX, clientY: event.clientY,
    })
  }, capture)
  return focus
}

/** 在 X6 和控件收到事件前拦截操作。标签和端口均指向所属节点。 */
export function bindAiPicking(host: HTMLElement, toggle: (id: string) => void) {
  const controller = new AbortController()
  const capture = { capture: true, signal: controller.signal }
  let start: Point | undefined
  let dragged = false
  const block = (event: Event) => {
    event.stopPropagation()
    event.preventDefault()
  }
  host.addEventListener('pointerdown', (event) => {
    start = { x: event.clientX, y: event.clientY }
    dragged = false
    block(event)
  }, capture)
  host.addEventListener('pointermove', (event) => {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) dragged = true
  }, capture)
  host.addEventListener('click', (event) => {
    block(event)
    start = undefined
    if (dragged || event.button !== 0 || !(event.target instanceof Element)) return
    const id = event.target.closest('.x6-node[data-cell-id]')?.getAttribute('data-cell-id')
    if (id) toggle(id)
  }, capture)
  for (const type of ['mousedown', 'mouseup', 'dblclick', 'dragstart', 'wheel', 'contextmenu']) {
    host.addEventListener(type, block, { ...capture, passive: false })
  }
  host.addEventListener('touchstart', (event) => event.stopPropagation(), capture)
  return () => controller.abort()
}

export const HmiCanvas = forwardRef<HmiCanvasHandle, HmiCanvasProps>(function HmiCanvas(props, ref) {
  const { screen, mode, embed = false, store = realtimeStore, className } = props
  const host = useRef<HTMLDivElement>(null)
  const overlay = useRef<OverlayHandle>(null)
  const active = useRef<ActiveCanvas>()
  const clipboard = useRef<CanvasClipboard>({ pastes: 0 })
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })
  useLayoutEffect(() => {
    clipboard.current = { pastes: 0 }
    active.current?.publish()
  }, [mode, screen.id, props.sessionVersion])

  useEffect(() => {
    const hostElement = host.current!
    const container = document.createElement('div')
    container.className = 'hmi-x6-surface'
    container.style.background = `var(${screen.canvas.backgroundToken}, var(--hmi-bg-canvas))`
    hostElement.appendChild(container)
    const editing = mode === 'edit'
    let snapToGridEnabled = editing
    // 拾取开关只改变已有 Graph 的交互，不重建画布/撤销栈。
    const pick = { active: false }
    const canEditLabels = () => latest.current.mode === 'edit' && latest.current.screen === screen &&
      !latest.current.picking && hostElement.isConnected
    const graph: Graph = new Graph({
      container,
      grid: { size: screen.canvas.gridSize, visible: editing },
      ...viewportOptions(embed, mode),
      interacting: editing
        ? {
            nodeMovable: ({ cell }) => !pick.active && cell.isNode() && !locked(cell) &&
              (!groupOf(cell) || !expandGroups([cell], graph.getNodes()).some(locked)),
            magnetConnectable: ({ cell }) => !pick.active && cell.isNode() && !locked(cell),
            edgeMovable: false,
            edgeLabelMovable: false,
          }
        : false,
      connecting: {
        anchor: 'center',
        connectionPoint: 'anchor',
        router: 'orth',
        allowBlank: false,
        allowLoop: false,
        allowEdge: false,
        allowNode: false,
        allowMulti: 'withPort',
        snap: { radius: 12 },
        validateConnection: ({ sourceCell, targetCell, sourcePort, targetPort }) =>
          editing && !pick.active && !!sourcePort && !!targetPort && !!sourceCell?.isNode() && !!targetCell?.isNode() &&
          sourceCell.hasPort(sourcePort) && targetCell.hasPort(targetPort),
        createEdge() {
          const edge = this.createEdge({
            data: { kind: 'cable' },
            zIndex: -1,
            ...edgePresentation({ kind: 'cable' }, 'deenergized'),
          })
          return edge
        },
      },
    })
    const gridSize = graph.getGridSize.bind(graph)
    // X6 node dragging and selection translation both read graph.getGridSize().
    // A 1px grid disables visible grid snapping while keeping the drawn grid intact.
    graph.getGridSize = () => (snapToGridEnabled ? gridSize() : 1)
    const runtime: CanvasRuntime = {
      screenId: screen.id, mode, store,
      pickOrder: pickOrder(props.aiPickedNodeIds), focusedRunNodeId: editing ? null : props.focusedRunNodeId ?? null,
      viewListeners: new Set(),
      faceplate: createFaceplateActivation((id, nodeId) => latest.current.onOpenFaceplate?.(id, nodeId)),
    }
    runtimeByGraph.set(graph, runtime)
    const inputListeners = new AbortController()
    if (!embed) bindMiddleMousePan(container, graph, inputListeners.signal)
    const drawGrid = () => graph.drawGrid({
      type: 'dot',
      args: { color: getComputedStyle(container).getPropertyValue('--hmi-grid-dot').trim(), thickness: 1 },
    })
    const topology = () => store.getTopology(screen.id)
    const unbindLayerOrder = editing ? bindLayerOrder(graph, screen) : undefined
    graph.fromJSON(screenToX6Cells(screen, widgetManifests, mode, topology()))
    const initial = stableJson(snapshot(screen, graph))
    let previousDraft: string | undefined
    let state: CanvasEditorState | undefined
    let disposed = false
    let stateQueued = false
    let mutated = false
    const publish = () => {
      if (stateQueued) return
      stateQueued = true
      queueMicrotask(() => {
        stateQueued = false
        if (disposed) return
        const selected = editing ? graph.getSelectedCells() : []
        const single = selected.length === 1 ? selected[0] : undefined
        const nodes = selected.filter((cell) => cell.isNode())
        const label = session.labels?.selected
        const draft = editing ? snapshot(screen, graph) : screen
        const serialized = editing ? stableJson(draft) : initial
        const next = {
          selectedNodeId: label?.node.id ?? (single?.isNode() ? single.id : null),
          selectedLabelKey: label?.key ?? null,
          selectedEdgeId: single?.isEdge() ? screenEdgeId(single) : null,
          selectionCount: selected.length,
          ...selectionState(nodes),
          canPaste: editing && !!clipboard.current.fragment,
          dirty: serialized !== initial,
          canUndo: editing && graph.canUndo(),
          canRedo: editing && graph.canRedo(),
        }
        const previousIds = state?.selectedNodeIds
        if (previousIds?.length === nodes.length && previousIds.every((id, i) => id === nodes[i].id)) {
          next.selectedNodeIds = previousIds
        }
        if (mutated || serialized !== previousDraft || !state ||
          Object.keys(next).some((key) => next[key as keyof CanvasEditorState] !== state?.[key as keyof CanvasEditorState])) {
          mutated = false
          previousDraft = serialized
          state = next
          latest.current.onEditorStateChange?.(next, draft, screen)
        }
      })
    }
    const session: ActiveCanvas = {
      graph, runtime, screen, editing, gridVisible: editing, drawGrid, publish, setPicking: () => {},
      get snapToGridEnabled() { return snapToGridEnabled },
      set snapToGridEnabled(value: boolean) { snapToGridEnabled = value },
    }
    active.current = session
    const colorSubscription = editing ? undefined : store.subscribeTopology(screen.id, () => refreshTopology(graph, topology()))
    let themeObserver: MutationObserver | undefined
    if (!editing) {
      session.focusRun = bindRunInteractions(graph, runtime, () => latest.current, inputListeners.signal)
    } else {
      const signal = inputListeners.signal
      const guides = bindSmartGuides(graph, (frame) => overlay.current?.show(frame), signal)
      session.guides = guides
      const groups = createGroupFocus(graph, (info) => {
        guides.group(info?.groupId)
        latest.current.onFocusedGroupMemberChange?.(info)
      })
      session.groups = groups
      const selection = new Selection({
        enabled: true, multiple: true, rubberband: true,
        multipleSelectionModifiers: ['ctrl', 'meta'],
        eventTypes: ['leftMouseDown'], modifiers: null,
        // The boxes are visual only (canvas.css). Keep X6's automatic peer movement off.
        showNodeSelectionBox: true, movable: false, pointerEvents: 'auto',
      })
      graph.use(selection)
      const canTransform = (node: Node) => graph.getSelectedCellCount() === 1 && graph.isSelected(node) && !locked(node)
      const transform = new Transform({
        resizing: { enabled: (node) => canTransform(node) && !!getWidgetManifest(node.getData<ScreenNode>().widgetId)?.resizable },
        rotating: { enabled: (node) => canTransform(node) && !!getWidgetManifest(node.getData<ScreenNode>().widgetId)?.rotatable },
      })
      graph.use(transform)
      session.history = new ScreenHistory(
        (meta) => latest.current.onHistoryMetaChange?.(meta, screen),
        {
          captureFocus: () => groups.memberFocus,
          restore: (selection) => groups.restoreSelection(selection.ids, selection.focus),
        },
      )
      graph.use(session.history)
      bindEditorEdgeLayout(graph.model)
      // The app routes all editor shortcuts, including Delete, through the same input/dialog guards.
      container.tabIndex = -1
      const focusCanvas = ({ e }: { e: { target: EventTarget | null } }) => {
        if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return
        container.focus({ preventScroll: true })
      }
      graph.on('cell:mouseup', focusCanvas)
      graph.on('blank:mouseup', focusCanvas)
      session.labels = bindLabelEditing(hostElement, container, graph, inputListeners.signal, canEditLabels, publish)
      session.focusMember = (id) => {
        if (!canEditLabels() || session.labels?.editing || graph.model.hasActiveBatch()) return
        const node = groups.selectIsolatedGroupMember(id)
        if (!node) return
        session.labels?.clear()
        transform.createWidget(node)
        container.focus({ preventScroll: true })
      }
      container.addEventListener('dblclick', (event) => {
        const target = event.target instanceof Element ? event.target : null
        const labelTarget = target?.closest('[data-label-key]') ?? target?.closest('.hmi-node-label')
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
          !target || labelTarget || target.closest('[magnet="true"]')) return
        const cell = cellAt(graph, event.target)
        if (cell?.isNode() && groupOf(cell)) session.focusMember?.(cell.id)
      }, { capture: true, signal })
      container.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!canEditLabels() || graph.model.hasActiveBatch() || !session.labels?.flushEditor()) return
        session.labels.clear()
        const request = editContextTarget(graph, cellAt(graph, event.target), event, () => groups.clear())
        latest.current.onCanvasContextMenu?.(request)
      }, { capture: true, signal })
      container.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || pick.active ||
          !groups.groupId || graph.model.hasActiveBatch()) return
        event.preventDefault()
        groups.focusGroupMembers(groups.groupId)
      }, { signal })

      let unbindPicking: (() => void) | undefined
      inputListeners.signal.addEventListener('abort', () => unbindPicking?.(), { once: true })
      session.setPicking = (active) => {
        if (pick.active === active) return
        pick.active = active
        if (active) {
          guides.hide()
          selection.disable()
          transform.disable()
          unbindPicking = bindAiPicking(hostElement, (id) => {
            if (graph.getCellById(id)?.isNode()) latest.current.onToggleAiPickNode?.(id)
          })
        } else {
          unbindPicking?.()
          unbindPicking = undefined
          selection.enable()
          transform.enable()
        }
      }

      graph.on('selection:changed', ({ added, removed, selected, options }) => {
        if (added.length && session.labels?.selected) session.labels.clear()
        transform.clearWidgets()
        removed.forEach((cell) => { if (cell.isEdge()) showEdgeEditing(cell, 'none') })
        selected.forEach((cell) => {
          if (cell.isEdge()) showEdgeEditing(cell, selected.length === 1 ? 'single' : 'multiple')
        })
        groups.sync(selected, options.ui ? [] : removed)
        publish()
      })
      graph.on('node:change:data', ({ node }) => {
        if (graph.isSelected(node) && locked(node)) transform.clearWidgets()
        if (groups.groupId && graph.isSelected(node) && groupOf(node) !== groups.groupId) groups.clear()
      })
      graph.on('history:change', () => {
        groups.sync(graph.getSelectedCells())
        publish()
      })
      // Report persisted edits synchronously, including changes inside an unfinished drag batch.
      const markMutation = () => {
        mutated = true
        latest.current.onDraftMutation?.(screen)
        if (!graph.model.hasActiveBatch()) publish()
      }
      graph.on('batch:stop', () => {
        if (mutated && !graph.model.hasActiveBatch()) publish()
      })
      graph.on('cell:added', markMutation)
      graph.on('cell:removed', markMutation)
      graph.on('cell:change:*', ({ key }) => {
        if (typeof key === 'string' && DRAFT_CELL_FIELDS.has(key)) markMutation()
      })
      session.setPicking(props.picking === true)
      drawGrid()
      themeObserver = new MutationObserver(() => { if (session.gridVisible) drawGrid() })
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-hmi-theme', 'style'] })
    }

    const resize = () => {
      const { clientWidth: width, clientHeight: height } = hostElement
      graph.resize(width, height)
      if (embed && width > 0 && height > 0) fit(graph)
    }
    const resizeObserver = new ResizeObserver(resize)
    resizeObserver.observe(hostElement)
    resize()
    publish()

    return () => {
      disposed = true
      active.current = undefined
      session.groups?.clear()
      inputListeners.abort()
      unbindLayerOrder?.()
      resizeObserver.disconnect()
      themeObserver?.disconnect()
      colorSubscription?.()
      container.remove()
      // React Shape owns separate React roots when mounted without the app portal.
      queueMicrotask(() => graph.dispose())
    }
  }, [screen, mode, embed, store])

  // 拾取只切换已有 Graph 的交互，不重建画布与撤销栈。
  useLayoutEffect(() => {
    active.current?.setPicking(mode === 'edit' && props.picking === true)
  }, [mode, props.picking])

  // React Shape 的独立根只更新显示序号，不往图元数据、选区或撤销记录写入引用。
  useLayoutEffect(() => {
    const runtime = active.current?.runtime
    if (!runtime || runtime.mode !== 'edit') return
    runtime.pickOrder = pickOrder(props.aiPickedNodeIds)
    runtime.viewListeners.forEach((listener) => listener())
  }, [props.aiPickedNodeIds])

  useLayoutEffect(() => {
    if (mode === 'run' && props.focusedRunNodeId !== undefined) {
      active.current?.focusRun?.(props.focusedRunNodeId, false)
    }
  }, [mode, props.focusedRunNodeId])

  function editableSession() {
    const session = active.current
    if (!session?.editing || latest.current.mode !== 'edit' || latest.current.screen !== session.screen ||
      latest.current.picking || session.labels?.editing || session.graph.model.hasActiveBatch()) return
    return session
  }

  useImperativeHandle(ref, () => ({
    exportScreen() {
      const session = active.current
      return session ? snapshot(session.screen, session.graph) : structuredClone(latest.current.screen)
    },
    applyScreenSnapshot(next, meta) {
      const session = active.current
      if (!session?.history) return undefined
      session.labels?.cancelInteraction()
      const metaChanged = stableJson(meta.prevMeta) !== stableJson(meta.nextMeta)
      return applyScreenSnapshot(session.graph, next, widgetManifests, (changed) => {
        if (!changed && !metaChanged) return
        session.history?.recordAiApply(meta, metaChanged)
        if (metaChanged) latest.current.onHistoryMetaChange?.(meta.nextMeta, session.screen)
      })
    },
    getUnsavedAiTxId() { return active.current?.history?.getUnsavedAiTxId() ?? 0 },
    markAiChangesSaved(txId) {
      const session = active.current
      session?.history?.markAiChangesSaved(txId)
      session?.publish()
    },
    addNode(widgetId, pos) {
      const session = editableSession()
      const manifest = getWidgetManifest(widgetId)
      if (!session || !manifest) return
      const { graph, screen } = session
      const size = manifest.defaultSize
      const point = pos ?? { x: (screen.canvas.width - size.width) / 2, y: (screen.canvas.height - size.height) / 2 }
      const node: ScreenNode = {
        id: newCellId('n'), widgetId, ...point, ...size,
        props: widgetDefaults(manifest), tagBindings: {}, zIndex: 1,
      }
      session.labels?.clear()
      graph.resetSelection(graph.addNode(nodeToX6Cell(node, manifest, [], 'edit')))
      graph.container.focus({ preventScroll: true })
      return node.id
    },
    addVariable(tagId, client) {
      const session = editableSession()
      if (!session) return
      return session.history?.withSelection(() => addVariableWidget(session.graph, latest.current.tagsMap, tagId, client))
    },
    variableDropAt(tagId, client) {
      const session = editableSession()
      if (session) return inspectVariableDrop(session.graph, latest.current.tagsMap, tagId, client)
    },
    bindVariable(target, key) {
      const session = editableSession()
      if (!session) return
      return session.history?.withSelection(() => bindDroppedVariable(session.graph, latest.current.tagsMap, target, key))
    },
    batchEdit(patch) {
      const session = editableSession()
      if (!session || session.labels?.selected) return
      return session.history?.withSelection(() => batchEditSelection(session.graph, patch))
    },
    runCommand(command) {
      const session = editableSession()
      if (!session) return
      if (session.labels?.selected) {
        if (command !== 'clear' && command !== 'selectAll') return
        session.labels.clear()
      }
      // The shell captures Escape before the canvas receives keydown.
      if ((command === 'clear' || command === 'ungroup') && session.groups?.groupId) {
        session.groups.focusGroupMembers(session.groups.groupId)
        if (command === 'clear') return
      }
      const warning = session.history?.withSelection(() =>
        runSelectionCommand(session.graph, session.screen, clipboard.current, command))
      if (command === 'copy' && !warning) session.publish()
      return warning
    },
    paste(options) {
      const session = editableSession()
      const { fragment } = clipboard.current
      if (!session?.history || session.labels?.selected || !fragment?.nodes.length) return false
      const at = options?.at
      if (at && (!Number.isFinite(at.x) || !Number.isFinite(at.y))) return false
      const source = at ? clipboardAt(fragment, session.screen.canvas, at, session.snapToGridEnabled) : clipboard.current
      session.history.withSelection(() => runSelectionCommand(session.graph, session.screen, source, 'paste'))
      return true
    },
    focusGroupMember(id) { editableSession()?.focusMember?.(id) },
    focusGroup(id) { editableSession()?.groups?.focusGroupMembers(id) },
    clearFocusedRunNode() { active.current?.focusRun?.(null) },
    clearSelection() {
      const session = active.current
      if (!session?.editing) return
      session.labels?.clear()
      session.graph.cleanSelection()
    },
    clearLabelSelection() { active.current?.labels?.clear(true) },
    flushLabelEditor() { return active.current?.labels?.flushEditor() ?? true },
    updateNode(nodeId, patch) {
      const session = active.current
      if (!session?.editing) return
      const { graph, screen } = session
      const cell = graph.getCellById(nodeId)
      if (!cell?.isNode()) return
      if (session.labels?.selected?.node === cell && locked(cell)) return
      const current = nodeFromX6Cell(cell.toJSON() as HmiNodeCell)
      const next = applyNodePatch(current, patch)
      const edges = snapshot(screen, graph).edges
      const manifest = getWidgetManifest(next.widgetId)
      if (manifest && supportsConnectionPoints(next.widgetId) &&
        (Object.hasOwn(current.props, 'connectionPoints') !== Object.hasOwn(next.props, 'connectionPoints') ||
          stableJson(current.props.connectionPoints) !== stableJson(next.props.connectionPoints))) {
        if (locked(cell) || (Object.hasOwn(next.props, 'connectionPoints') && !parseConnectionPoints(next.props.connectionPoints))) return
        const ids = new Set(resolveBusbarPorts(next, manifest, edges).map(({ id }) => id))
        if (edges.some(({ source, target }) => [source, target].some(({ nodeId: id, portId }) =>
          id === nodeId && !ids.has(portId)))) return
      }
      graph.batchUpdate('update-node', () => editNode(cell, next, edges))
    },
    updateEdge(edgeId, patch) {
      const session = active.current
      if (!session?.editing) return
      const { graph } = session
      const cell = graph.getEdges().find((edge) => screenEdgeId(edge) === edgeId)
      if (!cell) return
      graph.batchUpdate('update-edge', () => {
        const { vertices, ...fields } = patch
        const data = { ...cell.getData<HmiEdgeCell['data']>(), ...fields }
        cell.replaceData(data)
        const style = edgePresentation(data, 'deenergized')
        cell.setConnector(style.connector)
        cell.attr('line', edgeLineAttrs(data.kind, 'deenergized'))
        if (vertices !== undefined) cell.setVertices(vertices)
      })
    },
    swapNodeWidget(nodeId, widgetId) {
      const session = active.current
      const manifest = getWidgetManifest(widgetId)
      if (!session?.editing || latest.current.picking || !manifest) return
      const { graph, screen } = session
      const cell = graph.getCellById(nodeId)
      if (!cell?.isNode() || locked(cell)) return
      const node = nodeFromX6Cell(cell.toJSON() as HmiNodeCell)
      const edges = snapshot(screen, graph).edges
      const result = computeWidgetSwap(node, getWidgetManifest(node.widgetId), manifest, latest.current.tagsMap ?? new Map(), edges)
      graph.startBatch('swap-widget')
      try {
        const dropped = new Set(result.droppedEdgeIds)
        const removed = graph.getEdges().filter((edge) => dropped.has(screenEdgeId(edge)))
        graph.unselect(removed)
        graph.removeCells(removed)
        editNode(cell, result.nextNode, edges.filter((edge) => !dropped.has(edge.id)))
      } finally {
        graph.stopBatch('swap-widget')
      }
      return result
    },
    undo() {
      const session = active.current
      if (!session?.editing || latest.current.picking || session.graph.model.hasActiveBatch()) return
      session.labels?.cancelInteraction()
      session.graph.undo()
    },
    redo() {
      const session = active.current
      if (!session?.editing || latest.current.picking || session.graph.model.hasActiveBatch()) return
      session.labels?.cancelInteraction()
      session.graph.redo()
    },
    zoomToFit() { if (!latest.current.picking && active.current) fit(active.current.graph) },
    zoomIn() { if (!latest.current.picking) active.current?.graph.zoom(0.1, { minScale: CANVAS_MIN_SCALE, maxScale: CANVAS_MAX_SCALE }) },
    zoomOut() { if (!latest.current.picking) active.current?.graph.zoom(-0.1, { minScale: CANVAS_MIN_SCALE, maxScale: CANVAS_MAX_SCALE }) },
    toggleGrid() {
      const session = active.current
      if (!session?.editing) return false
      session.gridVisible = !session.gridVisible
      if (session.gridVisible) {
        session.graph.showGrid()
        session.drawGrid()
      } else {
        session.graph.hideGrid()
      }
      return session.gridVisible
    },
    toggleSnap() {
      const session = active.current
      if (!session?.editing) return false
      session.snapToGridEnabled = !session.snapToGridEnabled
      session.graph.toggleSnapline()
      if (!session.snapToGridEnabled) session.guides?.hide()
      return session.snapToGridEnabled
    },
    clientToCanvas(pos) { return active.current?.graph.clientToLocal(pos).toJSON() },
  }), [])

  const picking = mode === 'edit' && props.picking === true
  return (
    <div
      ref={host}
      className={className ? `hmi-canvas ${className}` : 'hmi-canvas'}
      data-picking={picking ? 'true' : undefined}
      data-label-editing={mode === 'edit' && !picking ? '' : undefined}
    >
      {mode === 'edit' && <SmartGuidesOverlay ref={overlay} />}
      {picking
        ? (
          <div className="hmi-canvas__pick-hint" role="status" aria-live="polite">
            点击元素添加或取消引用，按 Esc 结束选择
          </div>
        )
        : null}
    </div>
  )
})
