import type { CommandWriteRequest, CommandWriteResponse } from './transport'
import type { NodeTopologyState, ScreenNode, Size } from './screen'
import type { ControlCatalog, TagDataType, TagDefinition, TagRuntimeValue, TagValue } from './tags'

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

/** 通用样式契约 v1：能力声明写在 Manifest `style`，实例取值写在节点 `props`。 */
export type WidgetStyleTone = 'auto' | 'neutral' | 'accent' | 'warning' | 'alarm' | 'success'
export type WidgetStyleVariant = 'solid' | 'soft' | 'outline' | 'ghost'
export type WidgetStyleDensity = 'compact' | 'normal' | 'large'
export type WidgetStyleRadius = 'none' | 'sm' | 'md' | 'lg' | 'pill'
export type WidgetLabelPosition = 'top' | 'bottom' | 'left' | 'right' | 'inside'

export interface WidgetStyleCapability {
  tone?: readonly WidgetStyleTone[]
  variant?: readonly WidgetStyleVariant[]
  density?: readonly WidgetStyleDensity[]
  radius?: readonly WidgetStyleRadius[]
  /** 可选：是否支持通用 `showLabel`（多数控件已在 propsSchema 自带同义属性）。 */
  showLabel?: boolean
  /** 可选：`labelPosition` 的可用位置；缺省时从同义 propsSchema 枚举推导。 */
  labelPosition?: readonly WidgetLabelPosition[]
  /** 可选：是否允许用内置图形名或 `assets/` 相对路径覆盖装饰图标；安全符号可保持关闭。 */
  icon?: boolean
}

export interface WidgetManifest {
  schemaVersion: '1.0'
  id: string
  version: string
  name: string
  category: 'electrical' | 'control' | 'display' | 'equipment' | 'annotation'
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
  /** 可选；未声明表示该控件按「全部样式能力支持」处理。 */
  style?: WidgetStyleCapability
}

export interface PortLeadStyle {
  /** 连接该端口的连线最大线宽（画布 px），用于让控件端口短引线与外接连线无缝等宽。 */
  width: number
  /** 当该端口仅连接机械轴连线时，短引线同步机械轴色（默认中性灰或自定义轴色）且实线显示。 */
  mechanicalStroke?: string
}

export interface WidgetRenderProps extends Size {
  controlCatalog?: ControlCatalog
  controlReadonly?: boolean
  nodeId: string
  mode: 'run' | 'edit'
  props: Record<string, unknown>
  values: Record<string, TagRuntimeValue | undefined>
  tagBindings?: Readonly<Record<string, string>>
  /** 当前工程点表（tagId → TagDefinition），供需要读取工程单位等元数据的控件同步响应点表变化。 */
  tagsMap?: ReadonlyMap<string, TagDefinition>
  topology: NodeTopologyState
  /** 编辑时是已启用的点，运行时是实际接有连线的点。 */
  visiblePorts?: readonly WidgetPort[]
  /** 按端口 ID 汇总的外接连线样式，供端口引线自适应线宽与机械轴样式。 */
  portLeads?: Readonly<Record<string, PortLeadStyle>>
  selected: boolean
  onOpenFaceplate: (faceplateId: string, nodeId: string) => void
}

export interface FaceplateProps {
  controlCatalog?: ControlCatalog
  screenId: string
  node: ScreenNode
  manifest: WidgetManifest
  values: Record<string, TagRuntimeValue | undefined>
  /**
   * 当前工程点表的真实数据类型（tagId → dataType），由 App 复用 `useProjectSession`
   * 的点表经 `FaceplateHost` 传入。数值写入必须按该类型校验；缺省时退回 Manifest 声明。
   */
  tagTypes?: ReadonlyMap<string, TagDataType>
  readonly: boolean
  /** 当前画面正在拉取热重载后的新版本：禁止提交旧档位与旧联锁快照。 */
  reloading?: boolean
  /** Phase 11 防过期版本凭据：点表原样 ETag（已去除 HTTP 首尾引号）。 */
  expectedTagsEtag?: string | null
  /** Phase 11 防过期版本凭据：当前画面修订号。 */
  expectedScreenRevision?: number | null
  onClose: () => void
  writeCommand: (request: CommandWriteRequest) => Promise<CommandWriteResponse>
}
