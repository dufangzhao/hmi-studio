import type { Point, Size } from '../contracts'

export interface GuideBox extends Point, Size {
  /** 节点的垂直端口（top/bottom）X 坐标，用于高优先级端口对齐。 */
  portX?: readonly number[]
  /** 节点的水平端口（left/right）Y 坐标，用于高优先级端口对齐。 */
  portY?: readonly number[]
  /** 背景分组框标记：拖动前景控件时不让分组框边框抢占对齐吸附。 */
  isFrame?: boolean
}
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
  const ports = (horizontal ? box.portX : box.portY) ?? []
  return {
    start, end: start + size, anchors: [start, start + size / 2, start + size],
    ports,
    low, high: low + (horizontal ? box.height : box.width),
  }
}
type Projection = ReturnType<typeof project>

function perpendicularGap(a: Projection, b: Projection): number {
  if (a.high < b.low) return b.low - a.high
  if (b.high < a.low) return a.low - b.high
  return 0
}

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

function snap(active: Projection, refs: Projection[]): { delta: number; matched: boolean } {
  // 1) 端口对端口优先对齐：避免远处无关节点边框抢占电气元件的端口对齐。
  if (active.ports.length > 0) {
    let bestPort = Infinity
    let bestPerp = Infinity
    for (const ref of refs) {
      if (ref.ports.length === 0) continue
      const perp = perpendicularGap(active, ref)
      for (const a of active.ports) {
        for (const b of ref.ports) {
          const delta = b - a
          const abs = Math.abs(delta)
          if (abs > GUIDE_TOLERANCE) continue
          const bestAbs = Math.abs(bestPort)
          if (abs + 0.5 < bestAbs || (Math.abs(abs - bestAbs) <= 0.5 && perp < bestPerp)) {
            bestPort = delta
            bestPerp = perp
          }
        }
      }
    }
    if (Number.isFinite(bestPort)) {
      return { delta: Math.abs(bestPort) > epsilon ? bestPort : 0, matched: true }
    }
  }

  // 2) 常规外框三锚点（起/中/终）与等距分布对齐，等距差时优先就近参照。
  let best = Infinity
  let bestPerp = Infinity
  const consider = (delta: number | undefined, perp: number) => {
    if (delta === undefined) return
    const abs = Math.abs(delta)
    if (abs > GUIDE_TOLERANCE) return
    const bestAbs = Math.abs(best)
    if (abs < bestAbs - epsilon || (Math.abs(abs - bestAbs) <= epsilon && perp < bestPerp)) {
      best = delta
      bestPerp = perp
    }
  }
  for (const ref of refs) {
    const perp = perpendicularGap(active, ref)
    for (const a of active.anchors) {
      for (const b of ref.anchors) consider(b - a, perp)
    }
  }
  const { middle, leading, trailing } = spacing(active, refs)
  consider(middle, 0)
  consider(leading, 0)
  consider(trailing, 0)
  if (!Number.isFinite(best)) return { delta: 0, matched: false }
  return { delta: Math.abs(best) > epsilon ? best : 0, matched: true }
}

function uniqueNumbers(primary: readonly number[], extra: readonly number[]): number[] {
  const out = [...primary]
  for (const v of extra) {
    if (!out.some((item) => Math.abs(item - v) <= epsilon)) out.push(v)
  }
  return out
}

function drawAxis(axis: Axis, active: Projection, refs: Projection[], resizing: boolean, lines: GuideLine[]) {
  const point = (along: number, across: number) =>
    axis === 'x' ? { x: along, y: across } : { x: across, y: along }
  const activeValues = uniqueNumbers(active.anchors, active.ports)
  for (const anchor of activeValues) {
    let low = active.low
    let high = active.high
    let nearest = Infinity
    let position = anchor
    for (const ref of refs) {
      const refValues = uniqueNumbers(ref.anchors, ref.ports)
      for (const value of refValues) {
        const distance = Math.abs(value - anchor)
        if (distance > (resizing ? GUIDE_TOLERANCE : epsilon) || distance > nearest) continue
        if (distance < nearest) {
          low = active.low
          high = active.high
          nearest = distance
          position = value
        }
        if (Math.abs(position - value) <= epsilon) {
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
  const filteredRefs = active.isFrame ? references : references.filter((ref) => !ref.isFrame)
  const xRefs = filteredRefs.map((box) => project(box, 'x'))
  const yRefs = filteredRefs.map((box) => project(box, 'y'))
  const xSnap = resizing ? { delta: 0, matched: false } : snap(project(active, 'x'), xRefs)
  const ySnap = resizing ? { delta: 0, matched: false } : snap(project(active, 'y'), yRefs)
  const delta = { x: xSnap.delta, y: ySnap.delta }
  const final: GuideBox = {
    ...active,
    x: active.x + delta.x,
    y: active.y + delta.y,
    portX: active.portX?.map((v) => v + delta.x),
    portY: active.portY?.map((v) => v + delta.y),
  }
  const lines: GuideLine[] = []
  drawAxis('x', project(final, 'x'), xRefs, resizing, lines)
  drawAxis('y', project(final, 'y'), yRefs, resizing, lines)
  return { delta, snapped: { x: xSnap.matched, y: ySnap.matched }, lines }
}
