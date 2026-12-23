export type NumericDataType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64'
/** 寄存器里实际存放的类型，只在保持寄存器/输入寄存器区可选。 */
export type ModbusRawType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32'
export type TagDataType = 'bool' | NumericDataType | 'string'
export type TagAccess = 'ro' | 'rw' | 'wo'
export type TagQuality = 'good' | 'bad' | 'uncertain' | 'simulated'
export type TagValue = boolean | number | string | null

interface DeviceBase {
  id: string
  enabled: boolean
  pollIntervalMs?: number
}

export type S7CpuType = 'S7-1200' | 'S7-1500' | 'S7-300' | 'S7-400' | 'S7-200Smart'

export interface DeviceHeartbeat {
  tagId: string
  timeoutMs: number
}

export interface S7Device {
  cpu: S7CpuType | (string & {})
  host: string
  rack: number
  slot: number
  port?: number
  timeoutMs?: number
  heartbeat?: DeviceHeartbeat
}

export interface S7Address {
  spec: string
  stringLength?: number
  scale?: number
  bias?: number
}

export interface AdsDevice {
  amsNetId: string
  adsPort: number
  targetHost?: string
  timeoutMs?: number
  readBatchSize?: number
  excludeSystemVars?: boolean
}

export interface AdsAddress {
  symbolPath: string
  rawType: string
  stringLength?: number
  sourceIndexGroup?: number
  sourceIndexOffset?: number
}

/** 最近一次确认的来源。核对状态不改变采集地址或实时质量。 */
export interface TagSourceMeta {
  origin: 'tmc' | 'tpy' | 'xml' | 'source' | 'ads-online'
  symbolPath: string
  rawType: string
  plcProject?: string
  rawComment?: string
  syncedAt?: string
  symbolVersion?: number
  status?: 'active' | 'missing'
  arrayBounds?: string
}

export type DeviceDefinition = DeviceBase & (
  | { protocol: 'simulator'; s7?: never; modbus?: never; ads?: never }
  | {
      protocol: 's7'
      s7: S7Device
      modbus?: never
      ads?: never
    }
  | {
      protocol: 'modbus-tcp'
      s7?: never
      ads?: never
      modbus: {
        host: string
        port: number
        unitId: number
        heartbeat?: { tagId: string; timeoutMs: number }
      }
    }
  | {
      protocol: 'modbus-rtu'
      s7?: never
      ads?: never
      modbus: {
        serialPort: string
        baudRate: number
        unitId: number
        dataBits?: 7 | 8
        parity?: 'none' | 'even' | 'odd'
        stopBits?: 1 | 2
        heartbeat?: { tagId: string; timeoutMs: number }
      }
    }
  | {
      protocol: 'beckhoff-ads'
      s7?: never
      modbus?: never
      ads: AdsDevice
    }
)

export interface TagAddress {
  s7?: S7Address
  modbus?: {
    area: 'coil' | 'discreteInput' | 'holdingRegister' | 'inputRegister'
    offset: number
    /** 寄存器原始类型；省略表示随信号类型，不写默认值。 */
    rawType?: ModbusRawType
    byteOrder?: 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'
    scale?: number
    bias?: number
    writeFunc?: 'fc05' | 'fc06' | 'fc16'
    /** 可选的寄存器位偏移（0..15，LSB=0），仅用于保持/输入寄存器按位解析 bool 信号。 */
    bitOffset?: number
  }
  ads?: AdsAddress
}

export interface TagAlarm {
  enabled: boolean
  hh?: number | null
  h?: number | null
  l?: number | null
  ll?: number | null
  onState?: boolean | null
  deadband?: number
  delaySec?: number
  priority?: 'low' | 'medium' | 'high' | 'critical'
  sound?: string
}

export type TagHistory = {
  deadband?: number
  retentionDays?: number
} & (
  | { enabled: false; mode?: 'interval' | 'cov'; intervalSec?: number }
  | { enabled: true; mode: 'cov'; intervalSec?: number }
  | { enabled: true; mode: 'interval'; intervalSec: number }
)

export interface TagDerivedIntCase {
  allTrue?: string[]
  allFalse?: string[]
  value: number
}

export interface TagDerivedRule {
  op: 'allTrue' | 'anyTrue' | 'boolMatch' | 'intCases'
  inputs?: string[]
  allTrue?: string[]
  allFalse?: string[]
  combineWithSource?: boolean
  cases?: TagDerivedIntCase[]
  defaultValue?: number
}

interface TagDefinitionBase {
  id: string
  name: string
  group?: string
  access: TagAccess
  deviceId: string
  unit?: string
  format?: string
  initialQuality?: TagQuality
  address?: TagAddress
  derived?: TagDerivedRule
  sourceMeta?: TagSourceMeta
  alarm?: TagAlarm
  history?: TagHistory
  allowWrite?: boolean
  writeLimits?: { min?: number; max?: number; step?: number }
  interlocks?: string[]
  /** Command-level restrictions in addition to project-wide write controls. */
  permissives?: string[]
  minWriteRole?: 'operator' | 'engineer' | 'admin'
}

export type TagDefinition = TagDefinitionBase & (
  | { dataType: 'bool'; initialValue?: boolean | null }
  | { dataType: 'string'; initialValue?: string | null }
  | { dataType: NumericDataType; initialValue?: number | null }
)

export interface ControlCatalog {
  tags: ReadonlyMap<string, TagDefinition>
  equipmentNames?: ReadonlyMap<string, string>
  screenNames?: ReadonlyMap<string, string>
  entryProtectedCommands?: ReadonlySet<string>
  screenBlocks: ReadonlyMap<string, readonly string[]>
  verified: boolean
  devices: readonly DeviceDefinition[]
  live: boolean
  duplicates: ReadonlySet<string>
}

export interface TagsJson {
  schemaVersion: '1.0'
  devices: DeviceDefinition[]
  tags: TagDefinition[]
}

export type TwinCatDataType = Exclude<TagDataType, 'string'>

export interface PlcopenExportRequest {
  groupName: string
  variables: {
    name: string
    dataType: TwinCatDataType
    description?: string
    initialValue?: boolean | number
  }[]
}

export interface PlcopenExportFile {
  blob: Blob
  filename: string
}

export interface TagRuntimeValue {
  id: string
  value: TagValue
  quality: TagQuality
  tsMs: number
  /** 服务端为同一信号的连续有效数值提供的标识。只在本次连接内比较是否相等。 */
  continuityId?: number
}
import type { DataSourceMode } from './project'


export type DeviceReadState =
  | 'simulated' | 'disabled' | 'unconfigured' | 'blocked' | 'connecting'
  | 'connected' | 'partial' | 'stale' | 'disconnected' | 'retrying' | 'unsupported' | 'plc_stopped'

export interface DeviceReadStatus {
  deviceId: string
  state: DeviceReadState
  lastSuccessMs?: number | null
  lastAttemptMs?: number | null
  failureCount: number
  message: string
  issues: { tagId?: string | null; code: string; message: string }[]
  /** 以下 ADS 运行态遥测仅在 beckhoff-ads 设备状态中返回。 */
  adsState?: string | null
  symbolVersion?: number | null
  activeHandleCount?: number | null
  batchCount?: number | null
  lastCycleMs?: number | null
}

export interface DeviceStatusResponse {
  mode: DataSourceMode
  tagsEtag: string
  devices: DeviceReadStatus[]
}

/* ---------- Beckhoff ADS 只读接口 DTO（对齐 backend/Hmi.Server/AdsEndpoints.cs 与 AdsSymbolTreeBuilder.cs） ---------- */

export interface AdsEndpointDiagnostic {
  code: string
  message: string
}

export interface AdsTestRequest {
  amsNetId: string
  adsPort: number
  timeoutMs?: number
}

export interface AdsTestResponse {
  reachable: boolean
  amsNetId: string
  adsPort: number
  adsState: string | null
  rawAdsState: number | null
  deviceState: number | null
  symbolVersion: number | null
  symbolCountEstimate: number | null
  latencyMs: number
  diagnostic: AdsEndpointDiagnostic | null
}

export interface AdsSymbolNode {
  symbolPath: string
  name: string
  rawType: string
  hmiType?: TagDataType | null
  canBind: boolean
  rejectReason?: string | null
  hasChildren: boolean
  arrayBounds?: string | null
  isSystem: boolean
  isBitString?: boolean
  stringLength?: number | null
  comment?: string | null
  sourceIndexGroup?: number | null
  sourceIndexOffset?: number | null
  childCount?: number | null
  truncated?: boolean
}

/** 文件解析与主动在线核对共用，父节点先于子节点。 */
export interface TwinCatSnapshot {
  origin: TagSourceMeta['origin']
  plcProject?: string | null
  symbolVersion?: number | null
  complete: boolean
  warnings: string[]
  nodes: { parentPath?: string | null; node: AdsSymbolNode }[]
}

export interface AdsSymbolsRequest {
  amsNetId: string
  adsPort: number
  timeoutMs?: number
  parentPath?: string
  search?: string
  excludeSystemVars?: boolean
  maxNodes?: number
  expandArrays?: boolean
  maxArrayExpand?: number
}

export interface AdsSymbolsResponse {
  amsNetId: string
  adsPort: number
  adsState: string
  symbolVersion: number | null
  nodes: AdsSymbolNode[]
  totalCount: number
  visibleCount: number
  systemHiddenCount: number
  bindableCount: number
  truncated: boolean
  parentPath: string | null
}

/** 严格只有后端 AdsPreviewSelectedSymbol 接受的 7 个属性；禁止附加 AdsSymbolNode 的展示字段。 */
export interface AdsPreviewSelectedSymbol {
  symbolPath: string
  name?: string
  rawType: string
  comment?: string
  stringLength?: number
  sourceIndexGroup?: number
  sourceIndexOffset?: number
}

export interface AdsPreviewRequest {
  deviceId: string
  selectedSymbols: AdsPreviewSelectedSymbol[]
  defaultGroup?: string
  catalog?: TagsJson
}

export type AdsPreviewStatus = 'create' | 'existing_preserved' | 'type_conflict' | 'unsupported'

export interface AdsPreviewSummary {
  total: number
  createCount: number
  preservedCount: number
  conflictCount: number
  unsupportedCount: number
}

export interface AdsPreviewItem {
  symbolPath: string
  rawType: string
  status: AdsPreviewStatus
  hmiType?: TagDataType | null
  reason?: string | null
  existingDataType?: TagDataType | null
  incomingHmiType?: TagDataType | null
  tagId?: string | null
  tag?: TagDefinition | null
  preservedFields?: string[]
  screenRefsCount: number
}

export interface AdsPreviewResponse {
  deviceId: string
  summary: AdsPreviewSummary
  items: AdsPreviewItem[]
  candidateTags: TagDefinition[]
}

/* ---------- Phase 10 · Modbus 自动地址规划与 TwinCAT GVL/ST 代码生成 DTO ---------- */

export type ModbusPlanPreset = 'beckhoff-tf6250' | 'generic-zero'
export type ModbusPlanMode = 'compact' | 'grouped'
export type ModbusPlanBoolMode = 'packBits' | 'bitArea'
export type ModbusPlanScope = 'unmappedOnly' | 'repackAll'

export interface ModbusPlanRequest {
  catalog: TagsJson
  deviceId: string
  preset?: ModbusPlanPreset
  baseOffset?: number
  mode?: ModbusPlanMode
  boolMode?: ModbusPlanBoolMode
  scope?: ModbusPlanScope
  groupGap?: number
  wordByteOrder16?: 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'
  wordByteOrder32?: 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'
}

export interface ModbusPlanItem {
  tagId: string
  name?: string | null
  group?: string | null
  dataType: TagDataType
  access: TagAccess
  allowWrite: boolean
  status: 'assigned' | 'preserved' | 'skipped'
  /** 后端与 `status` 等值的兼容别名。 */
  action: 'assigned' | 'preserved' | 'skipped'
  reason?: string | null
  address?: NonNullable<TagAddress['modbus']> | null
  previousAddress?: NonNullable<TagAddress['modbus']> | null
  width?: number | null
  area?: string | null
  offset?: number | null
  bitOffset?: number | null
  rawType?: string | null
  writeFunc?: string | null
  byteOrder?: string | null
  direction?: string | null
}

export interface ModbusPlanResponse {
  deviceId: string
  preset: ModbusPlanPreset
  baseOffset: number
  mode: ModbusPlanMode
  boolMode: ModbusPlanBoolMode
  scope: ModbusPlanScope
  assignedCount: number
  preservedCount: number
  skippedCount: number
  blockCountEstimate: number
  items: ModbusPlanItem[]
  warnings: string[]
  errors: string[]
  tags: TagDefinition[]
}

export interface ModbusCodegenRequest {
  catalog: TagsJson
  deviceId: string
  baseOffset?: number
  gvlName?: string
  pouName?: string
  sourcePrefix?: string
  includeHeartbeat?: boolean
}

export interface ModbusCodegenEntry {
  tagId: string
  name?: string | null
  plcSymbol: string
  arrayName: string
  /** 与 `arrayName` 等值的兼容别名。 */
  array: string
  area: string
  functionCode: number
  readFunctionCode?: number | null
  writeFunctionCode?: number | null
  offset: number
  index: number
  width: number
  bitOffset?: number | null
  byteOrder?: string | null
  rawType?: string | null
  dataType: string
  plcType: string
  scale: number
  bias: number
  direction: string
  directionKind: 'hmiToPlc' | 'plcToModbus'
  isRegisterBit: boolean
  formula?: string | null
}

export interface ModbusCodegenHeartbeatInfo {
  tagId: string
  timeoutMs: number
  plcSymbol: string
  included: boolean
  statement?: string | null
  comment?: string | null
}

export interface ModbusCodegenArrayBound {
  arrayName: string
  start: number
  end: number
  count: number
  declaration: string
  maxIndex: number
}

export interface ModbusCodegenArrayBounds {
  inputCoils?: ModbusCodegenArrayBound | null
  outputCoils?: ModbusCodegenArrayBound | null
  inputRegisters?: ModbusCodegenArrayBound | null
  outputRegisters?: ModbusCodegenArrayBound | null
}

export interface ModbusCodegenSkipped {
  tagId: string
  name?: string | null
  reason: string
}

export interface ModbusCodegenResponse {
  deviceId: string
  baseOffset: number
  gvlName: string
  pouName: string
  gvlFileName: string
  pouFileName: string
  gvlXml: string
  gvlDeclaration: string
  pouXml: string
  stProgram: string
  heartbeat?: ModbusCodegenHeartbeatInfo | null
  arrayBounds: ModbusCodegenArrayBounds
  entries: ModbusCodegenEntry[]
  skipped: ModbusCodegenSkipped[]
  warnings: string[]
}
