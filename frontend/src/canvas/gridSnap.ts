import type { Point, Size, WidgetPort } from '../contracts'
import { portAnchor } from './serialization'

export interface GridAnchorSubject extends Size {
  widgetId?: string
  rotation?: number
  ports?: readonly WidgetPort[]
}

const CENTER_TOLERANCE = 1

/**
 * 计算控件对齐到画布点阵的锚点偏移（相对于左上角 `(x, y)`）：
 * - 有垂直对称端口（`top`/`bottom` 位于 `width / 2`）的电气/设备控件：X 轴按 `width / 2` 对齐点阵，
 *   确保不论控件宽度为 44/52/56/64/72/88/96/112 还是任意 `gridSize`（8/10/16/20），竖中心线始终精准落在点阵上；
 * - 有水平对称端口（`left`/`right` 位于 `height / 2`，含旋转 90° 后的开关/电机与扭矩传感器、节点点）：Y 轴按 `height / 2` 对齐点阵；
 * - 母线（`busbar`）与无端口卡片/分组框保持左上角对齐。
 */
export function nodeGridAnchorOffset(subject: GridAnchorSubject): Point {
  const { widgetId, width, height, rotation = 0, ports } = subject
  if (!ports || ports.length === 0 || widgetId === 'busbar') {
    return { x: 0, y: 0 }
  }

  const ref = { x: 0, y: 0, width, height, rotation }
  let centerX = false
  let centerY = false

  for (const port of ports) {
    const anchor = portAnchor(ref, port)
    if (!anchor) continue
    if ((anchor.side === 'top' || anchor.side === 'bottom') && Math.abs(anchor.x - width / 2) <= CENTER_TOLERANCE) {
      centerX = true
    }
    if ((anchor.side === 'left' || anchor.side === 'right') && Math.abs(anchor.y - height / 2) <= CENTER_TOLERANCE) {
      centerY = true
    }
  }

  return {
    x: centerX ? width / 2 : 0,
    y: centerY ? height / 2 : 0,
  }
}

/** 按指定锚点将节点左上角坐标吸附到 `gridSize` 网格。 */
export function snapPointByAnchor(point: Point, anchor: Point, gridSize: number): Point {
  if (!Number.isFinite(gridSize) || gridSize <= 1) return { x: point.x, y: point.y }
  return {
    x: Math.round((point.x + anchor.x) / gridSize) * gridSize - anchor.x,
    y: Math.round((point.y + anchor.y) / gridSize) * gridSize - anchor.y,
  }
}

/** 提取节点在画布坐标系下的垂直端口 X 轴集合与水平端口 Y 轴集合，用于端口对端口智能对齐。 */
export function nodePortAxes(
  box: Point & Size,
  ports: readonly WidgetPort[] | undefined,
  rotation = 0,
): { portX: number[]; portY: number[] } {
  if (!ports || ports.length === 0) return { portX: [], portY: [] }
  const node = { ...box, rotation }
  const portX: number[] = []
  const portY: number[] = []

  const addUnique = (list: number[], value: number) => {
    if (!list.some((existing) => Math.abs(existing - value) <= 0.5)) list.push(value)
  }

  for (const port of ports) {
    const anchor = portAnchor(node, port)
    if (!anchor) continue
    if (anchor.side === 'top' || anchor.side === 'bottom') addUnique(portX, anchor.x)
    else addUnique(portY, anchor.y)
  }

  return { portX, portY }
}
