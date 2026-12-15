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

export type DeviceDefinition = DeviceBase & (
  | { protocol: 'simulator'; s7?: never; modbus?: never }
  | {
      protocol: 's7'
      s7: { cpu: string; host: string; rack: number; slot: number }
      modbus?: never
    }
  | {
      protocol: 'modbus-tcp'
      s7?: never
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
  alarm?: TagAlarm
  history?: TagHistory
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
  | 'connected' | 'partial' | 'stale' | 'disconnected' | 'retrying' | 'unsupported'

export interface DeviceReadStatus {
  deviceId: string
  state: DeviceReadState
  lastSuccessMs?: number | null
  lastAttemptMs?: number | null
  failureCount: number
  message: string
  issues: { tagId?: string | null; code: string; message: string }[]
}

export interface DeviceStatusResponse {
  mode: DataSourceMode
  tagsEtag: string
  devices: DeviceReadStatus[]
}
