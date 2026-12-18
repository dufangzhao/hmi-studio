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
      s7: { cpu: string; host: string; rack: number; slot: number }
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
  s7?: { spec: string }
  modbus?: {
    area: 'coil' | 'discreteInput' | 'holdingRegister' | 'inputRegister'
    offset: number
    /** 寄存器原始类型；省略表示随信号类型，不写默认值。 */
    rawType?: ModbusRawType
    byteOrder?: 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'
    scale?: number
    bias?: number
    writeFunc?: 'fc05' | 'fc06' | 'fc16'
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
  sourceMeta?: TagSourceMeta
  alarm?: TagAlarm
  history?: TagHistory
  allowWrite?: boolean
  writeLimits?: { min?: number; max?: number; step?: number }
  interlocks?: string[]
}

export type TagDefinition = TagDefinitionBase & (
  | { dataType: 'bool'; initialValue?: boolean | null }
  | { dataType: 'string'; initialValue?: string | null }
  | { dataType: NumericDataType; initialValue?: number | null }
)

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
