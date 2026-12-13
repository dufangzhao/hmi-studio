import type { TagsJson } from '../../contracts'
import { buildAutoMapping } from './columns'
import type { ImportFieldKey, ParsedTagRow, ParsedTagSheet } from './types'

export const demoCatalog: TagsJson = {
  schemaVersion: '1.0',
  devices: [
    { id: 'sim-1', protocol: 'simulator', enabled: true },
    { id: 'mb-1', protocol: 'modbus-tcp', enabled: true, modbus: { host: '127.0.0.1', port: 502, unitId: 1 } },
  ],
  tags: [
    {
      id: 'T02.Temp1',
      name: 'T02 上层油温',
      group: 'HV/T02',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'sim-1',
      unit: '℃',
      format: '0.0',
      initialValue: 62.4,
      address: {
        s7: { spec: 'DB1.DBW10' },
        modbus: { area: 'inputRegister', offset: 414, byteOrder: 'ABCD', scale: 0.1, bias: 0 },
      },
      alarm: {
        enabled: true, hh: 95, h: 85, l: null, ll: null, onState: null,
        deadband: 0.5, delaySec: 5, priority: 'medium', sound: 'bell',
      },
      history: { enabled: true, mode: 'cov', deadband: 0.5, retentionDays: 180 },
    },
    {
      id: 'T02.Temp2',
      name: 'T02 绕组温度',
      group: 'HV/T02',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'sim-1',
      unit: '℃',
      format: '0.0',
      initialValue: 78.1,
      history: { enabled: true, mode: 'cov', deadband: 0.5, retentionDays: 180 },
    },
    {
      id: 'AH01.1QF.status',
      name: 'AH01.1QF 合闸反馈',
      group: 'HV/RMU',
      dataType: 'bool',
      access: 'ro',
      deviceId: 'sim-1',
      initialValue: false,
      address: {
        s7: { spec: 'DB2.DBX3.3' },
        modbus: { area: 'coil', offset: 27, byteOrder: 'ABCD', scale: 1, bias: 0 },
      },
    },
  ],
}

export function sheet(headers: string[], data: (string | number | boolean | null)[][]): ParsedTagSheet {
  const rows: ParsedTagRow[] = [{ rowNumber: 1, cells: headers }]
  data.forEach((cells, index) => rows.push({ rowNumber: index + 2, cells }))
  return { sheets: ['点表'], sheetIndex: 0, rows, warnings: [] }
}

export function autoMapping(
  rows: readonly ParsedTagRow[],
  sheetName = '点表',
  sheetIndex = 0,
): Record<number, ImportFieldKey | null> {
  return buildAutoMapping(rows, 0, [sheetName], sheetIndex)
}

export function clone<T>(value: T): T {
  return structuredClone(value)
}
