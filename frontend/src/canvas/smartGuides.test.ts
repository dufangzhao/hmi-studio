import type { Graph } from '@antv/x6'
import { Model } from '@antv/x6/es/index.js'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { ScreenHistory } from './screenHistory'
import { bindSmartGuides, GuideDrawing, startSelectionDrag } from './SmartGuidesOverlay'
import { computeSmartGuides } from './smartGuides'

vi.mock('@antv/x6', async () => ({
  ...await import('@antv/x6/es/index.js'),
  // The native plugin otherwise injects a stylesheet into the browser head.
  Snapline: class { constructor(readonly options: unknown) {} },
}))

const box = (x: number, y: number, width = 40, height = 40) => ({ x, y, width, height })

it('chooses the nearest edge or center on each axis and uses the final corrected geometry for guides', () => {
  const active = box(100, 100)
  const refs = [box(94, 0), box(91, 300, 54), box(400, 123, 40, 20)]
  const { delta, lines } = computeSmartGuides(active, refs)
  expect(delta).toEqual({ x: -2, y: 3 })
  expect(lines).toContainEqual({ from: { x: 118, y: 103 }, to: { x: 118, y: 340 } })
  expect(lines).toContainEqual({ from: { x: 98, y: 143 }, to: { x: 440, y: 143 } })
  expect(computeSmartGuides(active, [box(94, 146)]).delta).toEqual({ x: -6, y: 6 })
  const outside = computeSmartGuides(active, [box(93, 147)])
  expect(outside.delta).toEqual({ x: 0, y: 0 })
  expect(outside.lines).toMatchObject([{ distance: 7, equal: false }])
})

it.each(['x', 'y'] as const)('snaps between uneven sizes and displays equal 24px gaps on %s', (axis) => {
  const project = (start: number, size: number) => axis === 'x' ? box(start, 0, size) : box(0, start, 40, size)
  const { delta, lines } = computeSmartGuides(project(51, 60), [project(0, 24), project(132, 55)])
  expect(delta[axis]).toBe(-3)
  expect(lines.filter((line) => line.distance)).toMatchObject([
    { distance: 24, equal: true }, { distance: 24, equal: true },
  ])
})

it('continues a row from either end, using only adjacent overlapping projections', () => {
  const refs = [box(64, 0), box(128, 0), box(200, 40)]
  const end = computeSmartGuides(box(195, 0), refs)
  expect(end.delta.x).toBe(-3)
  expect(end.lines.filter((line) => line.equal).map((line) => line.distance)).toEqual([24, 24])
  expect(computeSmartGuides(box(4, 0), refs).delta.x).toBe(-4)
  const unequal = computeSmartGuides(box(230, 0), refs)
  expect(unequal.lines.filter((line) => line.distance)).toMatchObject([{ distance: 62, equal: false }])
  const separate = computeSmartGuides(box(196, 50), [box(64, 0), box(128, 30, 40, 40)])
  expect(separate.lines.some((line) => line.equal)).toBe(false)
})

it('keeps X6 resize geometry intact while showing nearby centers and actual distances', () => {
  const { delta, lines } = computeSmartGuides(box(100, 100), [box(92, 200, 64)], true)
  expect(delta).toEqual({ x: 0, y: 0 })
  expect(lines).toContainEqual({ from: { x: 124, y: 100 }, to: { x: 124, y: 240 } })
  expect(lines).toContainEqual({ from: { x: 120, y: 140 }, to: { x: 120, y: 200 }, distance: 60, equal: false })
})

it('redraws the group and dimensions on pan/zoom, then hides guides on Escape, mouseup and disposal', () => {
  const model = new Model() as unknown as Graph['model']
  const a = model.addNode({ id: 'a', ...box(0, 0), data: { groupId: 'g' } })
  model.addNode({ id: 'b', ...box(64, 0), data: { groupId: 'g' } })
  const doc = new EventTarget()
  const events = new Map<string, (args: { node: typeof a }) => void>()
  const emit = (name: string) => events.get(name)!({ node: a })
  const matrix = { a: 1, d: 1, e: 0, f: 0 }
  const graph = {
    container: { ownerDocument: doc }, getNodes: () => model.getNodes(), getEdges: () => [],
    getCellsBBox: model.getCellsBBox.bind(model), getSelectedCells: () => [a],
    isSelected: (node: typeof a) => node === a, isSnaplineEnabled: () => true,
    use: vi.fn(), hideSnapline: vi.fn(), matrix: () => matrix,
    on: (name: string, handler: (args: { node: typeof a }) => void) => events.set(name, handler),
  }
  let html = ''
  const controller = new AbortController()
  const guides = bindSmartGuides(graph as unknown as Graph, (frame) => {
    html = frame ? renderToStaticMarkup(createElement(GuideDrawing, frame)) : ''
  }, controller.signal)
  expect(graph.use.mock.calls[0][0].options).toMatchObject({ enabled: true, resizing: true, sharp: true, tolerance: 6 })
  guides.group('g')
  emit('node:move')
  emit('node:moving')
  expect(html).toContain('24 px')
  expect(html).toContain('data-group-context="true"')
  matrix.a = matrix.d = 2
  emit('scale')
  expect(html).toContain('width="224"')
  matrix.e = 50
  emit('translate')
  expect(html).toContain('x1="130"')
  expect(html).toContain('24 px')
  doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }))
  emit('node:moving')
  expect(html).not.toContain('24 px')
  expect(html).toContain('data-group-context="true"')
  emit('node:moved')
  guides.group()
  emit('node:resize')
  emit('node:resizing')
  expect(html).toContain('24 px')
  doc.dispatchEvent(new Event('mouseup'))
  expect(html).toBe('')
  expect(graph.hideSnapline).toHaveBeenCalled()
  guides.group('g')
  controller.abort()
  expect(html).toBe('')
})

it.each([true, false])('translates the whole selection and internal bends exactly once in one X6 undo step (grouped %s)', (grouped) => {
  const model = new Model() as unknown as Graph['model']
  const data = grouped ? { groupId: 'g' } : {}
  const a = model.addNode({ id: 'a', ...box(0, 0), data })
  const b = model.addNode({ id: 'b', ...box(80, 0), data })
  const fixed = model.addNode({ id: 'locked', ...box(400, 400), data: { locked: true } })
  model.addNode({ id: 'ref', ...box(106, 300, 100) })
  const edge = model.addEdge({ source: 'a', target: 'b', vertices: [{ x: 70, y: 27 }] })
  const outer = model.addEdge({ source: 'b', target: 'locked', vertices: [{ x: 270, y: 74 }] })
  const selected = [a, b, fixed]
  const graph = {
    model, getNodes: () => model.getNodes(), getEdges: () => model.getEdges(),
    getCellsBBox: model.getCellsBBox.bind(model), getSelectedCells: () => selected,
    isSelected: (node: typeof a) => selected.includes(node), trigger() {},
  } as unknown as Graph
  const history = new ScreenHistory(() => {})
  history.init(graph)
  model.batchUpdate('mouse', () => {
    const update = startSelectionDrag(graph, a)!
    a.setPosition(40, 30, { ui: true, deep: true })
    update(false)
    expect(b.getPosition()).toEqual({ x: 120, y: 30 })
    a.setPosition(90, 60, { ui: true, deep: true })
    const lines = update(true)
    expect(lines).toContainEqual({ from: { x: 206, y: 60 }, to: { x: 206, y: 340 } })
    a.setPosition(90, 60, { ui: true, deep: true })
    update(true)
  })
  expect(a.getPosition()).toEqual({ x: 86, y: 60 })
  expect(b.getPosition()).toEqual({ x: 166, y: 60 })
  expect(edge.getVertices()).toEqual([{ x: 156, y: 87 }])
  expect(outer.getVertices()).toEqual([{ x: 270, y: 74 }])
  expect(fixed.getPosition()).toEqual({ x: 400, y: 400 })
  expect(history.getUndoSize()).toBe(1)
  history.undo()
  expect(a.getPosition()).toEqual({ x: 0, y: 0 })
  expect(b.getPosition()).toEqual({ x: 80, y: 0 })
  expect(edge.getVertices()).toEqual([{ x: 70, y: 27 }])
  history.redo()
  expect(edge.getVertices()).toEqual([{ x: 156, y: 87 }])
})
