import {
  Graph, Keyboard, Selection, Snapline, Transform, edgeToolPresets,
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
import { applyScreenSnapshot, writeNodeCell } from './applyScreenSnapshot'
import type { SnapshotApplyResult } from './applyScreenSnapshot'
import { bindEditorEdgeLayout } from './editorEdgeLayout'
import { ScreenHistory } from './screenHistory'
import type { ScreenMetaChange } from './screenHistory'
import type { ScreenMetaDraft } from '../app/screenMeta'
import { stableJson } from '../core/stableJson'
import { trendFaceplateId } from './trendActivation'
import type { CanvasMode, HmiEdgeCell, HmiNodeCell, WidgetPortMetadata } from './serialization'
import { createFaceplateActivation } from './faceplateActivation'
import { bindLabelEditing } from './labelEditing'
import { CANVAS_MAX_SCALE, CANVAS_MIN_SCALE, bindMiddleMousePan, viewportOptions } from './viewportOptions'
import './canvas.css'

export interface CanvasEditorState {
  selectedNodeId: string | null
  selectedLabelKey?: string | null
  selectedEdgeId: string | null
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
}

export type NodePatch = Partial<Omit<ScreenNode, 'id' | 'widgetId'>>
export type EdgePatch = Partial<Pick<ScreenEdge, 'kind' | 'label' | 'voltageLevel' | 'vertices'>>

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
  deleteSelected(): void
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
  /** 仅在编辑态拾取 AI 引用，不使用 X6 的编辑选区。 */
  picking?: boolean
  aiPickedNodeIds?: readonly string[]
  onToggleAiPickNode?: (nodeId: string) => void
  embed?: boolean
  tagsMap?: ReadonlyMap<string, TagDefinition>
  store?: RealtimeStore
  onOpenFaceplate?: (faceplateId: string, nodeId: string) => void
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
  pickListeners: Set<() => void>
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
    subscribePick: (listener: () => void) => {
      if (runtime.mode !== 'edit') return () => {}
      runtime.pickListeners.add(listener)
      return () => { runtime.pickListeners.delete(listener) }
    },
    snapshot: () => runtime.mode === 'edit' && graph.isSelected(node),
    pickIndex: () => runtime.pickOrder.get(node.id),
  }), [graph, node, runtime])
  const selected = useSyncExternalStore(selector.subscribe, selector.snapshot, selector.snapshot)
  const pickIndex = useSyncExternalStore(selector.subscribePick, selector.pickIndex, selector.pickIndex)
  const faceplate = manifest && (data.faceplateOverride ?? manifest.faceplate)
  // 运行态下绑定了 `value` 点位的 numeric-box 复用同一条 faceplate 激活通道打开趋势图：
  // 不改 `manifest.json`（保持 gen-widget-ref 零漂移），也不影响编辑态点击只选中节点。
  const trendId = trendFaceplateId(runtime.mode, data, faceplate)
  const faceplateId = runtime.mode === 'run' ? (trendId ?? faceplate) : null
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
    data-ai-picked={pickIndex}
    data-pick-name={runtime.mode === 'edit' ? pickName || manifest?.name || node.id : undefined}
    data-locked={data.locked ? '' : undefined}
    data-faceplate={faceplateId || undefined}
    data-style-tone={support && support.tone.length > 0 && style.tone !== 'auto' ? style.tone : undefined}
    data-style-variant={support && support.variant.length > 0 && style.variant !== 'solid' ? style.variant : undefined}
    data-style-density={support && support.density.length > 0 && style.density !== 'normal' ? style.density : undefined}
    data-style-radius={explicitRadius}
    style={styleVars}
    role={faceplateId ? 'button' : undefined}
    tabIndex={faceplateId ? 0 : undefined}
    onKeyDown={faceplateId ? (event) => {
      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        open(faceplateId, node.id)
      }
    } : undefined}
  >
    <Component
      {...size} nodeId={node.id} mode={runtime.mode} props={props} values={values}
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

function locked(node: Node): boolean {
  return node.getData<ScreenNode | undefined>()?.locked === true
}

function editNode(
  cell: Node, next: ScreenNode, edges: ScreenEdge[],
): void {
  writeNodeCell(cell, next, createNodePorts(next, getWidgetManifest(next.widgetId), edges, 'edit'))
}

function screenEdgeId(edge: Edge): string {
  return edge.getData<HmiEdgeCell['data'] | undefined>()?.screenEdgeId ?? edge.id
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

function showEdgeEditing(edge: Edge, enabled: boolean): void {
  edge.attr('selection/strokeWidth', enabled ? 6 : 0, { presentationOnly: true })
  if (enabled) {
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
  publish: () => void
  setPicking: (active: boolean) => void
  runtime: CanvasRuntime
  deleteSelected: () => void
  screen: ScreenJson
  editing: boolean
  gridVisible: boolean
  drawGrid: () => void
}

function pickOrder(ids?: readonly string[]) {
  return new Map(ids?.map((id, index) => [id, index + 1]))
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
  const active = useRef<ActiveCanvas>()
  const latest = useRef(props)
  useLayoutEffect(() => { latest.current = props })

  useEffect(() => {
    const hostElement = host.current!
    const container = document.createElement('div')
    container.className = 'hmi-x6-surface'
    container.style.background = `var(${screen.canvas.backgroundToken}, var(--hmi-bg-canvas))`
    hostElement.appendChild(container)
    const editing = mode === 'edit'
    // 拾取开关只改变已有 Graph 的交互，不重建画布/撤销栈。
    const pick = { active: false }
    const canEditLabels = () => latest.current.mode === 'edit' && latest.current.screen === screen &&
      !latest.current.picking && hostElement.isConnected
    const graph = new Graph({
      container,
      grid: { size: screen.canvas.gridSize, visible: editing },
      ...viewportOptions(embed, mode),
      interacting: editing
        ? {
            nodeMovable: ({ cell }) => !pick.active && cell.isNode() && !locked(cell),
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
    const runtime: CanvasRuntime = {
      screenId: screen.id, mode, store,
      pickOrder: pickOrder(props.aiPickedNodeIds), pickListeners: new Set(),
      faceplate: createFaceplateActivation((id, nodeId) => latest.current.onOpenFaceplate?.(id, nodeId)),
    }
    runtimeByGraph.set(graph, runtime)
    const inputListeners = new AbortController()
    if (!embed) bindMiddleMousePan(container, graph, inputListeners.signal)
    if (!editing) {
      const { faceplate } = runtime
      const signal = inputListeners.signal
      const capture = { capture: true, signal }
      const widgetAt = (target: EventTarget | null) =>
        target instanceof Element ? target.closest('.hmi-widget-host') : null
      const doc = container.ownerDocument
      doc.addEventListener('mousedown', (event) => {
        const widget = widgetAt(event.target)
        if (event.button === 0) faceplate.press(event, widget && container.contains(widget) ? widget : null)
      }, capture)
      doc.addEventListener('mousemove', faceplate.move, capture)
      doc.addEventListener('mouseup', (event) => {
        if (event.button === 0) faceplate.release(event, widgetAt(event.target))
      }, capture)
      container.addEventListener('click', (event) => faceplate.captureClick(event, widgetAt(event.target)), capture)
      container.addEventListener('keydown', faceplate.captureKey, capture)
      container.addEventListener('click', faceplate.openFallback, { signal })
      graph.on('node:click', ({ e, node }) => {
        const widget = widgetAt(e.target)
        const faceplateId = widget?.getAttribute('data-faceplate')
        // X6 emits node:click during mouseup, before the widget receives its native click.
        if (widget && faceplateId) faceplate.offerFallback(widget, faceplateId, node.id)
      })
    }
    const drawGrid = () => graph.drawGrid({
      type: 'dot',
      args: { color: getComputedStyle(container).getPropertyValue('--hmi-grid-dot').trim(), thickness: 1 },
    })
    const topology = () => store.getTopology(screen.id)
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
        const edge = selected.find((cell) => cell.isEdge())
        const label = session.labels?.selected
        const draft = editing ? snapshot(screen, graph) : screen
        const serialized = editing ? stableJson(draft) : initial
        const next = {
          selectedNodeId: label?.node.id ?? selected.find((cell) => cell.isNode())?.id ?? null,
          selectedLabelKey: label?.key ?? null,
          selectedEdgeId: edge ? screenEdgeId(edge) : null,
          dirty: serialized !== initial,
          canUndo: editing && graph.canUndo(),
          canRedo: editing && graph.canRedo(),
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
      deleteSelected() {
        if (editing && !pick.active && !session.labels?.selected && !session.labels?.editing) deleteSelection(graph)
      },
    }
    active.current = session
    const colorSubscription = editing ? undefined : store.subscribeTopology(screen.id, () => refreshTopology(graph, topology()))
    let themeObserver: MutationObserver | undefined
    if (editing) {
      graph.use(new Snapline({ enabled: true }))
      const selection = new Selection({
        enabled: true, multiple: true, rubberband: true,
        eventTypes: ['leftMouseDown'], modifiers: null,
        showNodeSelectionBox: true, movable: false, pointerEvents: 'none',
      })
      graph.use(selection)
      const transform = new Transform({
        resizing: { enabled: (node) => !locked(node) && !!getWidgetManifest(node.getData<ScreenNode>().widgetId)?.resizable },
        rotating: { enabled: (node) => !locked(node) && !!getWidgetManifest(node.getData<ScreenNode>().widgetId)?.rotatable },
      })
      graph.use(transform)
      session.history = new ScreenHistory((meta) => latest.current.onHistoryMetaChange?.(meta, screen))
      graph.use(session.history)
      bindEditorEdgeLayout(graph.model)
      graph.use(new Keyboard({ enabled: true }))
      session.labels = bindLabelEditing(hostElement, container, graph, inputListeners.signal, canEditLabels, publish)
      graph.bindKey(['del', 'backspace'], () => {
        session.deleteSelected()
        return false
      })

      let unbindPicking: (() => void) | undefined
      inputListeners.signal.addEventListener('abort', () => unbindPicking?.(), { once: true })
      session.setPicking = (active) => {
        if (pick.active === active) return
        pick.active = active
        if (active) {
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

      graph.on('selection:changed', ({ added, removed }) => {
        if (added.length && session.labels?.selected) session.labels.clear()
        removed.forEach((cell) => { if (cell.isEdge()) showEdgeEditing(cell, false) })
        added.forEach((cell) => { if (cell.isEdge()) showEdgeEditing(cell, true) })
        publish()
      })
      graph.on('history:change', publish)
      graph.on('history:undo', publish)
      graph.on('history:redo', publish)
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
      inputListeners.abort()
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
    runtime.pickListeners.forEach((listener) => listener())
  }, [props.aiPickedNodeIds])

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
      const session = active.current
      const manifest = getWidgetManifest(widgetId)
      if (!session?.editing || latest.current.picking || !manifest) return
      const { graph, screen } = session
      const size = manifest.defaultSize
      const point = pos ?? { x: (screen.canvas.width - size.width) / 2, y: (screen.canvas.height - size.height) / 2 }
      const node: ScreenNode = {
        id: `n-${Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, '0')).join('')}`, widgetId, ...point, ...size,
        props: widgetDefaults(manifest), tagBindings: {}, zIndex: 1,
      }
      session.labels?.clear()
      graph.resetSelection(graph.addNode(nodeToX6Cell(node, manifest, [], 'edit')))
      return node.id
    },
    deleteSelected() {
      active.current?.deleteSelected()
    },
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
      const next = { ...current, ...patch }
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
      if (!session?.editing || latest.current.picking) return
      session.labels?.cancelInteraction()
      session.graph.undo()
    },
    redo() {
      const session = active.current
      if (!session?.editing || latest.current.picking) return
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
      session.graph.toggleSnapline()
      return session.graph.isSnaplineEnabled()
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

function deleteSelection(graph: Graph): void {
  const cells = graph.getSelectedCells().filter((cell) => !cell.isNode() || !locked(cell))
  if (cells.length) {
    graph.cleanSelection()
    graph.batchUpdate('delete-selection', () => graph.removeCells(cells))
  }
}
