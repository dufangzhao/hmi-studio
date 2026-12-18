import type { Point, Size } from '../contracts'

export interface GuideBox extends Point, Size {}
export interface GuideLine {
  from: Point
  to: Point
  distance?: number
  equal?: boolean
}

export const GUIDE_TOLERANCE = 6
const epsilon = 1e-6
type Axis = 'x' | 'y'

function project(box: GuideBox, axis: Axis) {
  const horizontal = axis === 'x'
  const start = box[axis]
  const size = horizontal ? box.width : box.height
  const low = horizontal ? box.y : box.x
  return {
    start, end: start + size, anchors: [start, start + size / 2, start + size],
    low, high: low + (horizontal ? box.height : box.width),
  }
}
type Projection = ReturnType<typeof project>

function neighbours(active: Projection, refs: Projection[]) {
  let before: Projection | undefined
  let after: Projection | undefined
  for (const ref of refs) {
    if (ref.high <= active.low || ref.low >= active.high) continue
    if (ref.end <= active.start && (!before || ref.end > before.end)) before = ref
    if (ref.start >= active.end && (!after || ref.start < after.start)) after = ref
  }
  return { before, after }
}

function overlaps(a: Projection, b: Projection, c: Projection) {
  return Math.min(a.high, b.high, c.high) > Math.max(a.low, b.low, c.low)
}

// Compare the current gap both with the opposite gap and with the preceding
// pair in the same row/column. A label outside this row cannot set its rhythm.
function spacing(active: Projection, refs: Projection[]) {
  const { before, after } = neighbours(active, refs)
  const previous = before && neighbours(before, refs).before
  const next = after && neighbours(after, refs).after
  const gap = (a: Projection, b: Projection) => b.start - a.end
  const middle = before && after && overlaps(before, active, after)
    ? (gap(active, after) - gap(before, active)) / 2 : undefined
  const leading = before && previous && overlaps(previous, before, active)
    ? gap(previous, before) - gap(before, active) : undefined
  const trailing = after && next && overlaps(active, after, next)
    ? gap(active, after) - gap(after, next) : undefined
  return { before, after, previous, next, middle, leading, trailing }
}

function snap(active: Projection, refs: Projection[]) {
  let best = Infinity
  const consider = (delta: number | undefined) => {
    if (delta !== undefined && Math.abs(delta) <= GUIDE_TOLERANCE && Math.abs(delta) < Math.abs(best)) best = delta
  }
  for (const ref of refs) {
    for (const a of active.anchors) {
      for (const b of ref.anchors) consider(b - a)
    }
  }
  const { middle, leading, trailing } = spacing(active, refs)
  consider(middle)
  consider(leading)
  consider(trailing)
  return Number.isFinite(best) && Math.abs(best) > epsilon ? best : 0
}

function drawAxis(axis: Axis, active: Projection, refs: Projection[], resizing: boolean, lines: GuideLine[]) {
  const point = (along: number, across: number) =>
    axis === 'x' ? { x: along, y: across } : { x: across, y: along }
  for (const anchor of active.anchors) {
    let low = active.low
    let high = active.high
    let nearest = Infinity
    let position = anchor
    for (const ref of refs) {
      for (const value of ref.anchors) {
        const distance = Math.abs(value - anchor)
        if (distance > (resizing ? GUIDE_TOLERANCE : epsilon) || distance > nearest) continue
        if (distance < nearest) {
          low = active.low
          high = active.high
          nearest = distance
          position = value
        }
        if (position === value) {
          low = Math.min(low, ref.low)
          high = Math.max(high, ref.high)
        }
      }
    }
    if (Number.isFinite(nearest)) lines.push({ from: point(position, low), to: point(position, high) })
  }

  const { before, after, previous, next, middle, leading, trailing } = spacing(active, refs)
  const exact = (value?: number) => value !== undefined && Math.abs(value) < epsilon
  function measure(a: Projection, b: Projection, equal: boolean) {
    const distance = b.start - a.end
    if (distance <= epsilon) return
    const across = (Math.max(a.low, b.low) + Math.min(a.high, b.high)) / 2
    lines.push({ from: point(a.end, across), to: point(b.start, across), distance, equal })
  }
  if (before) {
    measure(before, active, exact(middle) || exact(leading))
    if (previous && exact(leading)) measure(previous, before, true)
  }
  if (after) {
    measure(active, after, exact(middle) || exact(trailing))
    if (next && exact(trailing)) measure(after, next, true)
  }
}

/** All measurements are in drawing pixels. Resize geometry belongs to X6. */
export function computeSmartGuides(active: GuideBox, references: GuideBox[], resizing = false) {
  const xRefs = references.map((box) => project(box, 'x'))
  const yRefs = references.map((box) => project(box, 'y'))
  const delta = {
    x: resizing ? 0 : snap(project(active, 'x'), xRefs),
    y: resizing ? 0 : snap(project(active, 'y'), yRefs),
  }
  const final = { ...active, x: active.x + delta.x, y: active.y + delta.y }
  const lines: GuideLine[] = []
  drawAxis('x', project(final, 'x'), xRefs, resizing, lines)
  drawAxis('y', project(final, 'y'), yRefs, resizing, lines)
  return { delta, lines }
}
