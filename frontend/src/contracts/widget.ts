import type { CommandWriteRequest, CommandWriteResponse } from './transport'
import type { NodeTopologyState, ScreenNode, Size } from './screen'
import type { TagDataType, TagRuntimeValue, TagValue } from './tags'

export type WidgetProp =
  | { type: 'string' | 'color' | 'asset'; title: string; default?: string }
  | { type: 'number'; title: string; default?: number }
  | { type: 'boolean'; title: string; default?: boolean }
  | { type: 'enum'; title: string; default?: string; options: string[] }
  | { type: 'array'; title: string; default?: unknown[] }
  | { type: 'object'; title: string; default?: Record<string, unknown> }

export interface WidgetSlot {
  label: string
  dataTypes: TagDataType[]
  direction: 'read' | 'write'
  required: boolean
}

export interface WidgetPort {
  id: string
  side: 'top' | 'right' | 'bottom' | 'left'
  offset: number
  electrical: boolean
}

export interface SlotCondition {
  whenSlot: string
  equals: NonNullable<TagValue>
}

export type ConditionalConduction = SlotCondition & { mode: 'conditional'; pairs: [string, string][] }
export type WidgetConduction = ConditionalConduction | { mode: 'always'; pairs?: [string, string][] }

export type WidgetTopology = { sourceWhen?: SlotCondition } & (
  | { role: 'switch'; conduction: ConditionalConduction }
  | { role: 'none' | 'source' | 'conductor' | 'terminal'; conduction?: WidgetConduction }
)

export interface WidgetManifest {
  schemaVersion: '1.0'
  id: string
  version: string
  name: string
  category: 'electrical' | 'display' | 'equipment' | 'annotation'
  renderKind: 'svg' | 'image-overlay' | 'composite'
  defaultSize: Size
  resizable: boolean
  rotatable: boolean
  dynamicPorts?: boolean
  propsSchema: Record<string, WidgetProp>
  tagSlots: Record<string, WidgetSlot>
  dynamicSlots?: Record<string, WidgetSlot & { required: false }>
  ports: WidgetPort[]
  topology: WidgetTopology
  faceplate?: string | null
  themeTokens: string[]
}

export interface WidgetRenderProps extends Size {
  nodeId: string
  mode: 'run' | 'edit'
  props: Record<string, unknown>
  values: Record<string, TagRuntimeValue | undefined>
  topology: NodeTopologyState
  selected: boolean
  onOpenFaceplate: (faceplateId: string, nodeId: string) => void
}

export interface FaceplateProps {
  screenId: string
  node: ScreenNode
  manifest: WidgetManifest
  values: Record<string, TagRuntimeValue | undefined>
  readonly: boolean
  onClose: () => void
  writeCommand: (request: CommandWriteRequest) => Promise<CommandWriteResponse>
}
