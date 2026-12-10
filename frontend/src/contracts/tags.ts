export type NumericDataType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32' | 'float64'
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
      modbus: { host: string; port: number; unitId: number }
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
      }
    }
)

export interface TagAddress {
  s7?: { spec: string }
  modbus?: {
    area: 'coil' | 'discreteInput' | 'holdingRegister' | 'inputRegister'
    offset: number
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

export interface TagRuntimeValue {
  id: string
  value: TagValue
  quality: TagQuality
  tsMs: number
}
