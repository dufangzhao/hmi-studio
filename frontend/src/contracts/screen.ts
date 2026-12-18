export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface ScreenNode extends Point, Size {
  id: string
  widgetId: string
  rotation?: number
  zIndex?: number
  locked?: boolean
  props: Record<string, unknown>
  tagBindings: Record<string, string>
  faceplateOverride?: string | null
  groupId?: string
}

export type EdgeKind = 'bus' | 'cable' | 'dashed' | 'signal'

export interface EdgeEndpoint {
  nodeId: string
  portId: string
}

export interface ScreenEdge {
  id: string
  source: EdgeEndpoint
  target: EdgeEndpoint
  kind: EdgeKind
  voltageLevel?: string
  vertices?: Point[]
  label?: string
}

export interface ScreenJson {
  schemaVersion: '1.0'
  id: string
  title: string
  revision: number
  canvas: Size & { gridSize: number; backgroundToken: string }
  themeOverride?: string | null
  nodes: ScreenNode[]
  edges: ScreenEdge[]
}

export type ElectricalState = 'energized' | 'deenergized' | 'unknown'

export interface NodeTopologyState {
  state: ElectricalState
  ports: Record<string, ElectricalState>
}

export interface TopologyState {
  screenId: string
  nodes: Record<string, ElectricalState>
  ports: Record<string, ElectricalState>
  edges: Record<string, ElectricalState>
}
