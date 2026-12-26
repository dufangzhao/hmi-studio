import type { ScreenEdge } from '../contracts'

/** 末端只在三角尖端的对侧接线。贯通时方向只改变符号，不改变导通方向。 */
export function cableTerminalLayout(props: Record<string, unknown>) {
  const through = props.terminalMode === 'through'
  const up = props.terminalDirection === 'up'
  return { through, up, top: through || !up, bottom: through || up }
}

export function connectedCablePorts(nodeId: string, edges: readonly ScreenEdge[]) {
  const ports = new Set<string>()
  for (const { source, target } of edges) {
    if (source.nodeId === nodeId) ports.add(source.portId)
    if (target.nodeId === nodeId) ports.add(target.portId)
  }
  return ports
}

export function disconnectedCablePort(nodeId: string, props: Record<string, unknown>, edges: readonly ScreenEdge[]) {
  const { through, up } = cableTerminalLayout(props)
  if (through) return
  const removed = up ? 'top' : 'bottom'
  if (connectedCablePorts(nodeId, edges).has(removed)) return removed
}
