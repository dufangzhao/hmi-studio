import type { ElectricalState, NodeTopologyState, WidgetPort } from '../../contracts'
import { colorOf, dashOf } from './electrical'
import { oneOf } from './props'
import type { Props } from './props'

/**
 * 设备图通用排版与引线计算。
 *
 * 图像、读数/状态灯、名称/规格各占独立区域；外框内预留 `equipmentGutter()` 像素作为
 * 接线距离。端口引线只经过这段间距，终点落在可见的设备外框上，不穿过图像或文字。
 * 这里不识别任何设备 ID、文件名或固定坐标，全部由实际尺寸、图片比例和端口列表推导。
 */

export const equipmentSides = ['top', 'right', 'bottom', 'left'] as const
export type EquipmentSide = typeof equipmentSides[number]

const overlayKinds = ['led', 'value', 'badge'] as const
export type EquipmentOverlayKind = typeof overlayKinds[number]

const ledColors = ['good', 'alarm', 'warn', 'accent'] as const
export type EquipmentLedColor = typeof ledColors[number]

export const ledToken: Record<EquipmentLedColor, string> = {
  good: 'var(--hmi-good)',
  alarm: 'var(--hmi-alarm-high)',
  warn: 'var(--hmi-alarm-warn)',
  accent: 'var(--hmi-accent)',
}

export interface EquipmentOverlay {
  kind: EquipmentOverlayKind
  slot: string
  label: string
  color: EquipmentLedColor
  unit: string
  decimals?: number
  /** 旧画面的相对位置，仅用于恢复作者的顺序/分组，不再用于绝对定位。 */
  x: number
  y: number
  index: number
}

export type EquipmentLayout = 'footer' | 'rail'

export interface EquipmentLead {
  id: string
  side: EquipmentSide
  state: ElectricalState | undefined
  x1: number
  y1: number
  x2: number
  y2: number
  /** 外框上的接线端子短线；同侧端口过近时省略，避免视觉短接。 */
  pad?: { x1: number; y1: number; x2: number; y2: number }
}

export interface EquipmentLeadStyle {
  stroke: string
  dash?: string
  opacity?: number
}

function finiteRatio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0.5
  return Math.min(1, Math.max(0, value))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 旧 `overlays[].x/y` 表示作者摆放的位置。新布局不再把读数压到图上，
 * 但保留 x（左→右）与 y（上→下）的先后关系：同一列/同一行的读数保持相邻，
 * 同位置时按原数组顺序稳定排序。
 *
 * `index` 始终是 `props.overlays` 的原始数组下标（不是过滤或排序后的序号），
 * 单独编辑标签时用它定位 `overlay:N`，避免排序后改到相邻的读数。
 */
export function readEquipmentOverlays(props: Props): EquipmentOverlay[] {
  const entries = props.overlays
  if (!Array.isArray(entries)) return []
  return entries
    .flatMap((value, index): EquipmentOverlay[] => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return []
      const overlay = value as Props
      return [{
        kind: oneOf(overlay, 'kind', overlayKinds, 'badge'),
        slot: typeof overlay.slot === 'string' ? overlay.slot : '',
        label: typeof overlay.label === 'string' ? overlay.label : '',
        color: oneOf(overlay, 'color', ledColors, 'good'),
        unit: typeof overlay.unit === 'string' ? overlay.unit : '',
        decimals: typeof overlay.decimals === 'number' && Number.isFinite(overlay.decimals)
          ? overlay.decimals
          : undefined,
        x: finiteRatio(overlay.x),
        y: finiteRatio(overlay.y),
        index,
      }]
    })
    .sort((a, b) => a.x - b.x || a.y - b.y || a.index - b.index)
}

/** 外框与节点边界之间的接线距离，随控件尺寸收敛在 3–6 px。 */
export function equipmentGutter(width: number, height: number): number {
  const min = Math.min(width, height)
  if (!Number.isFinite(min) || min <= 0) return 4
  return Math.round(clamp(min * 0.045, 3, 6))
}

/**
 * 竖长图片放在宽控件里时，底部说明条会显著压缩图像；改为右侧说明栏可保留
 * 图像高度。其余情况使用底部说明条，保持常见设备图的横向占满。
 */
export function chooseEquipmentLayout(
  width: number, height: number, imageAspect: number | undefined,
): EquipmentLayout {
  if (!imageAspect || !Number.isFinite(imageAspect) || imageAspect <= 0) return 'footer'
  if (!Number.isFinite(width) || !Number.isFinite(height)) return 'footer'
  if (width < 150 || height < 100) return 'footer'
  return imageAspect < 1.1 ? 'rail' : 'footer'
}

/**
 * 从真实端口锚点（top/bottom 用 offset×宽，left/right 用 offset×高）向设备外框
 * 画短引线。端口在圆角附近时，只将外框上的落点向内移，真实锚点和外部接线不动。
 */
export function equipmentLeads(
  ports: readonly WidgetPort[] | undefined,
  width: number,
  height: number,
  gutter: number,
  topology?: NodeTopologyState,
): EquipmentLead[] {
  if (!ports || ports.length === 0) return []
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return []
  const inset = clamp(Number.isFinite(gutter) ? gutter : 0, 0, Math.min(width, height) / 2)
  const seen = new Set<string>()
  const valid = ports.filter((port) => {
    if (!port || typeof port.id !== 'string' || port.id.length === 0) return false
    if (!equipmentSides.includes(port.side)) return false
    if (typeof port.offset !== 'number' || !Number.isFinite(port.offset)) return false
    if (port.offset < 0 || port.offset > 1 || seen.has(port.id)) return false
    seen.add(port.id)
    return true
  })
  const padHalf = 3.5
  // 两个端子短线各带圆头，间距小于 10 px 时视觉上会连成一条，跳过端子标记。
  const padMinGap = 10

  // 在边角预留一个圆角半径。靠近同一角的多个点按比例过渡，避免挤到同一个落点。
  function contactPosition(along: number, length: number): number {
    const span = Math.min(4 * inset, length / 2)
    return along + (Math.max(0, span - along) - Math.max(0, span - (length - along))) / 2
  }

  return valid.map((port) => {
    const edgeLength = port.side === 'top' || port.side === 'bottom' ? width : height
    const along = port.offset * edgeLength
    const contact = contactPosition(along, edgeLength)
    const x = port.side === 'left' ? 0 : port.side === 'right' ? width : along
    const y = port.side === 'top' ? 0 : port.side === 'bottom' ? height : along
    const x2 = port.side === 'left' ? inset : port.side === 'right' ? width - inset : contact
    const y2 = port.side === 'top' ? inset : port.side === 'bottom' ? height - inset : contact

    const neighbour = valid.some((other) => {
      if (other.id === port.id || other.side !== port.side) return false
      return Math.abs(contactPosition(other.offset * edgeLength, edgeLength) - contact) < padMinGap
    })
    const padStart = Math.max(inset, contact - padHalf)
    const padEnd = Math.min(edgeLength - inset, contact + padHalf)
    let pad: EquipmentLead['pad']
    if (!neighbour && padEnd - padStart >= 1) {
      if (port.side === 'top' || port.side === 'bottom') {
        pad = { x1: padStart, y1: y2, x2: padEnd, y2 }
      } else {
        pad = { x1: x2, y1: padStart, x2, y2: padEnd }
      }
    }

    return {
      id: port.id,
      side: port.side,
      state: topology?.ports[port.id],
      x1: x,
      y1: y,
      x2,
      y2,
      ...(pad ? { pad } : {}),
    }
  })
}

/**
 * 运行态按各端口实际电气状态着色；未知态用虚线，避免被误读为确定失电。
 * 编辑态画布线为中性色，端口手柄为强调色，引线取半透明强调色与二者协调；
 * 此时不显示「未知」琥珀虚线，避免把编辑状态误读成运行态未知。
 */
export function equipmentLeadStyle(
  state: ElectricalState | undefined, mode: 'run' | 'edit',
): EquipmentLeadStyle {
  if (mode === 'edit') return { stroke: 'var(--hmi-accent)', opacity: 0.55 }
  const resolved = state ?? 'unknown'
  return { stroke: colorOf(resolved), dash: dashOf(resolved) }
}
