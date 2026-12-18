import type { Graph, Node } from '@antv/x6'
import type { Point, ScreenNode, TagDefinition } from '../contracts'
import { getWidgetManifest, widgetDefaults } from '../core/widgetRegistry'
import { bindingOptions, bindVariableToNode } from '../editor/variableBinding'
import type { VariableBindingOption } from '../editor/variableBinding'
import { variableWidget } from '../editor/variableWidget'
import { expandGroups, groupOf, locked } from './selectionGroups'

type Tags = ReadonlyMap<string, TagDefinition>
type DropGraph = Pick<Graph, 'model' | 'container' | 'findViewByElem' | 'clientToLocal' | 'resetSelection'>

export interface BindingTarget {
  cell: Node
  data: ScreenNode
  widgetName: string
  tag: TagDefinition
  tags: Tags
  options: VariableBindingOption[]
}

export type VariableDropPlan = { message: string; element?: Element } & (
  | { tone: 'reject' | 'create' }
  | { tone: 'bind' | 'choose'; target: BindingTarget }
)

export const staleDrop = '画面或变量已更新，请重新拖放。'

function blocked(graph: DropGraph, cell: Node) {
  const group = groupOf(cell)
  return locked(cell) || (!!group && graph.model.getNodes().some((node) => groupOf(node) === group && locked(node)))
}

export function inspectVariableDrop(
  graph: DropGraph, tags: Tags | undefined, id: string, client: Point,
): VariableDropPlan {
  const tag = tags?.get(id)
  if (!tags || !tag || tag.id !== id) return { tone: 'reject', message: staleDrop }
  const { container } = graph
  // The browser already accounts for viewport transforms, SVG rotation, overflowing
  // labels and the actual paint order. Selection boxes aren't the node they surround.
  const stack = container.ownerDocument.elementsFromPoint(client.x, client.y)
  if (!stack.length || !container.contains(stack[0])) return { tone: 'reject', message: '请拖到画布内。' }
  for (const hit of stack) {
    if (!container.contains(hit)) break
    const element = hit.closest('.x6-node[data-cell-id]')
    if (!element) continue
    const view = graph.findViewByElem(element)
    const cell = view?.cell
    if (!cell?.isNode() || view?.container !== element || graph.model.getCell(cell.id) !== cell) {
      return { tone: 'reject', message: staleDrop }
    }
    const data = cell.getData<ScreenNode>()
    const widgetName = getWidgetManifest(data.widgetId)?.name ?? cell.id
    if (blocked(graph, cell)) {
      return { tone: 'reject', element, message: '控件或同组成员已锁定。' }
    }
    const options = bindingOptions(data, tag, tags)
    if (!options.length) {
      return { tone: 'reject', element, message: `${widgetName}没有适合此变量的读取位置。` }
    }
    if (options.every((option) => option.currentId === id)) {
      return { tone: 'reject', element, message: `${widgetName}已绑定此变量。` }
    }
    const target = { cell, data, widgetName, tag, tags, options }
    const [option] = options
    if (options.length > 1 || option.currentId !== undefined || option.confirm) {
      const action = options.length > 1 ? '选择绑定位置' : option.currentId ? '确认替换' : '确认绑定'
      return { tone: 'choose', element, target, message: `${widgetName} · 松开后${action}` }
    }
    return { tone: 'bind', element, target, message: `${widgetName} · 松开绑定到「${option.label}」` }
  }

  // A line, a resize handle or a node waiting for X6 to mount is not empty space.
  // X6 Point.rotate uses the opposite sign to the SVG node transform.
  const point = graph.clientToLocal(client)
  if (stack[0].closest('.x6-edge, .x6-cell-tools, .x6-widget-transform, .x6-widget-selection-box') ||
    graph.model.getNodes().some((cell) => {
      const box = cell.getBBox()
      const angle = cell.getAngle()
      return box.containsPoint(angle ? point.clone().rotate(angle, box.getCenter()) : point)
    })) return { tone: 'reject', message: '请拖到控件或画布空白处。' }
  const widget = variableWidget(tag)
  return widget.ok
    ? { tone: 'create', message: `松开新建${getWidgetManifest(widget.widgetId)?.name ?? '显示控件'}` }
    : { tone: 'reject', message: widget.reason }
}

export function bindDroppedVariable(
  graph: DropGraph, tags: Tags | undefined, target: BindingTarget, key: string,
) {
  const { cell, data, tag } = target
  if (tags !== target.tags || tags.get(tag.id) !== tag || graph.model.getCell(cell.id) !== cell ||
    cell.getData() !== data || blocked(graph, cell) || !target.options.some((option) => option.key === key)) {
    return { ok: false, message: staleDrop }
  }
  const next = bindVariableToNode(data, tag, key, tags)
  if (!next) return { ok: false, message: staleDrop }
  if (next === data) return { ok: false, message: '此位置已绑定该变量。' }

  // Data is one X6 history command. Leave live geometry, ports, wires and layers alone.
  cell.replaceData(next)
  graph.resetSelection(expandGroups([cell], graph.model.getNodes()), { batch: true })
  graph.container.focus({ preventScroll: true })
  let message = `${target.widgetName}已绑定「${tag.name || tag.id}」。`
  if (data.widgetId === 'analog-gauge') {
    const { min, max } = { ...widgetDefaults(getWidgetManifest(data.widgetId)!), ...data.props }
    message += `当前量程 ${min}–${max}，请核对量程及色带。`
  }
  return { ok: true, message }
}
