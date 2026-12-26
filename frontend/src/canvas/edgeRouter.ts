import type { Point as HmiPoint } from '../contracts'

export const HMI_ORTH_ROUTER = 'hmi-orth'
export const HMI_ORTH_PADDING = 14

export type CardinalSide = 'top' | 'right' | 'bottom' | 'left'

export interface RouterEndpoint {
  x: number
  y: number
  side?: CardinalSide
}

const EPS = 1.5

function dirOf(side: CardinalSide): { x: number; y: number } {
  switch (side) {
    case 'top': return { x: 0, y: -1 }
    case 'bottom': return { x: 0, y: 1 }
    case 'left': return { x: -1, y: 0 }
    case 'right': return { x: 1, y: 0 }
  }
}

function isHorizontal(side: CardinalSide): boolean {
  return side === 'left' || side === 'right'
}

function isForward(side: CardinalSide, dx: number, dy: number): boolean {
  switch (side) {
    case 'right': return dx >= -EPS
    case 'left': return dx <= EPS
    case 'bottom': return dy >= -EPS
    case 'top': return dy <= EPS
  }
}

function samePoint(a: HmiPoint, b: HmiPoint): boolean {
  return Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5
}

function cleanWaypoints(start: HmiPoint, raw: readonly HmiPoint[], end: HmiPoint): HmiPoint[] {
  const full: HmiPoint[] = [start]
  for (const pt of raw) {
    if (!samePoint(full[full.length - 1], pt)) full.push({ x: pt.x, y: pt.y })
  }
  if (!samePoint(full[full.length - 1], end)) full.push(end)

  // 合并同一直线上的冗余中间点（保留 180° 折返以外的共线点）
  const simplified: HmiPoint[] = [full[0]]
  for (let i = 1; i < full.length - 1; i++) {
    const prev = simplified[simplified.length - 1]
    const curr = full[i]
    const next = full[i + 1]
    const sameX = Math.abs(prev.x - curr.x) <= 0.5 && Math.abs(curr.x - next.x) <= 0.5
    const sameY = Math.abs(prev.y - curr.y) <= 0.5 && Math.abs(curr.y - next.y) <= 0.5
    const monotonicX = (curr.x - prev.x) * (next.x - curr.x) >= -0.25
    const monotonicY = (curr.y - prev.y) * (next.y - curr.y) >= -0.25
    if ((sameX && monotonicY) || (sameY && monotonicX)) continue
    simplified.push(curr)
  }
  simplified.push(full[full.length - 1])
  return simplified.slice(1, -1)
}

function routeManualVertices(
  source: RouterEndpoint,
  target: RouterEndpoint,
  vertices: readonly HmiPoint[],
): HmiPoint[] {
  const out: HmiPoint[] = []
  let prev: HmiPoint = { x: source.x, y: source.y }
  let lastAxis: 'h' | 'v' | null = null

  const pushLeg = (from: HmiPoint, to: HmiPoint, preferHorizontalFirst: boolean) => {
    const dx = to.x - from.x
    const dy = to.y - from.y
    if (Math.abs(dx) <= EPS) {
      lastAxis = 'v'
      return
    }
    if (Math.abs(dy) <= EPS) {
      lastAxis = 'h'
      return
    }
    if (preferHorizontalFirst) {
      out.push({ x: to.x, y: from.y })
      lastAxis = 'v'
    } else {
      out.push({ x: from.x, y: to.y })
      lastAxis = 'h'
    }
  }

  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]
    const preferH = i === 0
      ? (source.side ? isHorizontal(source.side) : Math.abs(v.x - prev.x) >= Math.abs(v.y - prev.y))
      : lastAxis === 'v'
    pushLeg(prev, v, preferH)
    out.push({ x: v.x, y: v.y })
    prev = v
  }

  // 最后一段按目标端口轴向收口：进入 top/bottom 先水平再垂直，进入 left/right 先垂直再水平。
  const preferHLast = target.side
    ? !isHorizontal(target.side)
    : lastAxis === 'v'
  pushLeg(prev, target, preferHLast)

  return cleanWaypoints(source, out, target)
}

/**
 * 电气一次图正交路由器（`hmi-orth`）：
 * - 自动布线保证横平竖直、只在端部拐弯，绝不在连线中段产生多余 Z 字折弯；
 * - 垂直端口对（如右端口→上端口、下端口→左端口）用单直角 L 弯直接接入目标端口轴线；
 * - 错位对向端口（如上下/左右错位）主干拉直并在目标端部 `padding` 处折弯；
 * - 存在手动拐点时保留用户全部自定义拐点，并使各段自动对齐水平/垂直。
 */
export function routeHmiOrthogonal(
  source: RouterEndpoint,
  target: RouterEndpoint,
  vertices: readonly HmiPoint[] = [],
  padding = HMI_ORTH_PADDING,
): HmiPoint[] {
  const pad = Math.max(8, padding)
  if (vertices.length > 0) {
    return routeManualVertices(source, target, vertices)
  }

  const dx = target.x - source.x
  const dy = target.y - source.y
  const sSide = source.side
  const tSide = target.side

  // 1. 两侧端口方向均未知：单直角 L 弯
  if (!sSide && !tSide) {
    const corner = Math.abs(dx) >= Math.abs(dy)
      ? { x: target.x, y: source.y }
      : { x: source.x, y: target.y }
    return cleanWaypoints(source, [corner], target)
  }

  // 2. 仅源端口已知（拖拽拉线预览中）
  if (sSide && !tSide) {
    const sDir = dirOf(sSide)
    if (isHorizontal(sSide)) {
      if (isForward(sSide, dx, dy)) return cleanWaypoints(source, [{ x: target.x, y: source.y }], target)
      const sx2 = source.x + sDir.x * pad
      return cleanWaypoints(source, [{ x: sx2, y: source.y }, { x: sx2, y: target.y }], target)
    }
    if (isForward(sSide, dx, dy)) return cleanWaypoints(source, [{ x: source.x, y: target.y }], target)
    const sy2 = source.y + sDir.y * pad
    return cleanWaypoints(source, [{ x: source.x, y: sy2 }, { x: target.x, y: sy2 }], target)
  }

  // 3. 仅目标端口已知
  if (!sSide && tSide) {
    const tDir = dirOf(tSide)
    if (isHorizontal(tSide)) {
      if (isForward(tSide, -dx, -dy)) return cleanWaypoints(source, [{ x: source.x, y: target.y }], target)
      const tx2 = target.x + tDir.x * pad
      return cleanWaypoints(source, [{ x: tx2, y: source.y }, { x: tx2, y: target.y }], target)
    }
    if (isForward(tSide, -dx, -dy)) return cleanWaypoints(source, [{ x: target.x, y: source.y }], target)
    const ty2 = target.y + tDir.y * pad
    return cleanWaypoints(source, [{ x: source.x, y: ty2 }, { x: target.x, y: ty2 }], target)
  }

  const sDir = dirOf(sSide!)
  const tDir = dirOf(tSide!)
  const sH = isHorizontal(sSide!)
  const tH = isHorizontal(tSide!)
  const sFwd = isForward(sSide!, dx, dy)
  const tFwd = isForward(tSide!, -dx, -dy)

  // 4. 互相垂直的端口对（H→V 或 V→H，如右→上、下→左）
  if (sH !== tH) {
    if (sFwd && tFwd) {
      // 标准单直角 L 弯：主干拉满，只在端部 90° 折入目标端口，绝不在中段拐弯。
      const corner = sH ? { x: target.x, y: source.y } : { x: source.x, y: target.y }
      return cleanWaypoints(source, [corner], target)
    }
    if (sH) {
      const sx2 = source.x + sDir.x * pad
      const ty2 = target.y + tDir.y * pad
      return cleanWaypoints(source, [
        { x: sx2, y: source.y },
        { x: sx2, y: ty2 },
        { x: target.x, y: ty2 },
      ], target)
    }
    const sy2 = source.y + sDir.y * pad
    const tx2 = target.x + tDir.x * pad
    return cleanWaypoints(source, [
      { x: source.x, y: sy2 },
      { x: tx2, y: sy2 },
      { x: tx2, y: target.y },
    ], target)
  }

  // 5. 同向平行端口（top↔top、bottom↔bottom、left↔left、right↔right）：外侧 U 型端部折弯
  if (sSide === tSide) {
    if (sH) {
      const xOut = sSide === 'right' ? Math.max(source.x, target.x) + pad : Math.min(source.x, target.x) - pad
      return cleanWaypoints(source, [{ x: xOut, y: source.y }, { x: xOut, y: target.y }], target)
    }
    const yOut = sSide === 'bottom' ? Math.max(source.y, target.y) + pad : Math.min(source.y, target.y) - pad
    return cleanWaypoints(source, [{ x: source.x, y: yOut }, { x: target.x, y: yOut }], target)
  }

  // 6. 对向平行端口（right↔left、bottom↔top）
  if (sH) {
    if (sFwd) {
      if (Math.abs(dy) <= EPS) return []
      // 主干保持水平直拉至目标端部 padding 处，再垂直折入目标端口（绝不在中部折弯）。
      const endOffset = Math.min(pad, Math.abs(dx) / 2)
      const bendX = target.x + tDir.x * endOffset
      return cleanWaypoints(source, [{ x: bendX, y: source.y }, { x: bendX, y: target.y }], target)
    }
    const sx2 = source.x + sDir.x * pad
    const tx2 = target.x + tDir.x * pad
    const bendY = Math.abs(dy) <= 2 * pad
      ? source.y + (dy >= 0 ? -2 * pad : 2 * pad)
      : target.y - Math.sign(dy) * pad
    return cleanWaypoints(source, [
      { x: sx2, y: source.y },
      { x: sx2, y: bendY },
      { x: tx2, y: bendY },
      { x: tx2, y: target.y },
    ], target)
  }

  // 垂直对向（bottom↔top）
  if (sFwd) {
    if (Math.abs(dx) <= EPS) return []
    const endOffset = Math.min(pad, Math.abs(dy) / 2)
    const bendY = target.y + tDir.y * endOffset
    return cleanWaypoints(source, [{ x: source.x, y: bendY }, { x: target.x, y: bendY }], target)
  }
  const sy2 = source.y + sDir.y * pad
  const ty2 = target.y + tDir.y * pad
  const bendX = Math.abs(dx) <= 2 * pad
    ? source.x + (dx >= 0 ? -2 * pad : 2 * pad)
    : target.x - Math.sign(dx) * pad
  return cleanWaypoints(source, [
    { x: source.x, y: sy2 },
    { x: bendX, y: sy2 },
    { x: bendX, y: ty2 },
    { x: target.x, y: ty2 },
  ], target)
}
