export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export type OperationMode = 'operate' | 'monitor' | 'conditional'

export interface ScreenNode extends Point, Size {
  equipmentId?: string
  operationMode?: OperationMode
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

export type EdgeKind = 'bus' | 'cable' | 'dashed' | 'signal' | 'mechanical'
export type EdgeArrow = 'none' | 'end' | 'start' | 'both'
export type AppearanceColorPreset = 'auto' | 'energized' | 'accent' | 'good' | 'warning' | 'deenergized' | 'neutral'
export type AppearanceColor = AppearanceColorPreset | `#${string}`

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
  arrow?: EdgeArrow
  color?: AppearanceColor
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
