import type { AppearanceColor, EdgeKind, PortLeadStyle } from '../contracts'
import { resolveAppearanceColor } from '../core/appearanceColor'
import { edgeStrokeWidth } from './serialization'

export interface ConnectedPortEdge {
  portId: string
  kind: EdgeKind
  color?: AppearanceColor
}

/** 固定 viewBox（非 1:1 像素）的垂直引线控件：按 viewBox 宽度与节点宽度的比值换算 strokeWidth。 */
const FIXED_VIEWBOX_WIDTH: Readonly<Record<string, number>> = {
  'breaker-qf': 56,
  'disconnector-qs': 56,
  'contactor-km': 56,
  'load-switch-ql': 56,
  'power-source': 64,
}

const HOST_LEAD_PORTS = [
  ['top', 'top'],
  ['bottom', 'bottom'],
  ['left', 'left'],
  ['right', 'right'],
  ['out', 'out'],
  ['bottomLeft', 'bottomleft'],
  ['bottomRight', 'bottomright'],
  ['through', 'through'],
] as const

/**
 * 按节点每个端口实际接入的连线计算端口短引线的目标线宽与机械轴色：
 * - 多条线共接同一端口时取最大线宽；
 * - 端口仅接有机械轴连线时，引线同步机械轴色（中性灰或用户自定义色）并取消未知虚线；
 * - 互感器 CT/霍尔穿心母线（`through`）自动取上下端口的最大线宽。
 */
export function computePortLeads(
  edges: readonly ConnectedPortEdge[],
  widgetId: string,
): Record<string, PortLeadStyle> {
  const buckets = new Map<string, { width: number; allMechanical: boolean; mechanicalStroke?: string }>()
  for (const edge of edges) {
    if (!edge.portId) continue
    const width = edgeStrokeWidth(edge.kind)
    const isMechanical = edge.kind === 'mechanical'
    const mechColor = isMechanical ? (resolveAppearanceColor(edge.color) ?? 'var(--hmi-text-muted)') : undefined
    const prev = buckets.get(edge.portId)
    if (!prev) {
      buckets.set(edge.portId, {
        width,
        allMechanical: isMechanical,
        mechanicalStroke: mechColor,
      })
    } else {
      prev.width = Math.max(prev.width, width)
      prev.allMechanical = prev.allMechanical && isMechanical
      if (!prev.allMechanical) prev.mechanicalStroke = undefined
      else if (mechColor) prev.mechanicalStroke = mechColor
    }
  }

  const result: Record<string, PortLeadStyle> = {}
  for (const [portId, entry] of buckets) {
    result[portId] = entry.allMechanical && entry.mechanicalStroke
      ? { width: entry.width, mechanicalStroke: entry.mechanicalStroke }
      : { width: entry.width }
  }

  if (widgetId === 'instrument-transformer') {
    const top = result.top
    const bottom = result.bottom
    if (top || bottom) {
      const width = Math.max(top?.width ?? 0, bottom?.width ?? 0)
      const bothMech = (top ? Boolean(top.mechanicalStroke) : true) && (bottom ? Boolean(bottom.mechanicalStroke) : true)
      const mechStroke = bothMech ? (top?.mechanicalStroke ?? bottom?.mechanicalStroke) : undefined
      result.through = mechStroke ? { width, mechanicalStroke: mechStroke } : { width }
    }
  }

  return result
}

export function portLeadHostBindings(
  portLeads: Readonly<Record<string, PortLeadStyle>>,
  widgetId: string,
  nodeWidth: number,
): { attrs: Record<string, string>; vars: Record<string, string> } {
  const attrs: Record<string, string> = {}
  const vars: Record<string, string> = {}
  const vbWidth = FIXED_VIEWBOX_WIDTH[widgetId]
  const scaleX = vbWidth && nodeWidth > 0 ? vbWidth / nodeWidth : 1

  for (const [portId, key] of HOST_LEAD_PORTS) {
    const style = portLeads[portId]
    if (!style) continue
    // 仅垂直引线（top/bottom/out/through）在固定 viewBox 下受 X 方向缩放影响。
    const effectiveWidth = Math.round(style.width * scaleX * 100) / 100
    attrs[`data-lead-w-${key}`] = 'true'
    vars[`--hmi-lead-w-${key}`] = String(effectiveWidth)
    if (style.mechanicalStroke) {
      attrs[`data-lead-m-${key}`] = 'true'
      vars[`--hmi-lead-m-${key}`] = style.mechanicalStroke
    }
  }

  return { attrs, vars }
}
