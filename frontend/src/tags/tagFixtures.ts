import type { DeviceDefinition, ScreenJson, TagDefinition, TagRuntimeValue, TagsVersion } from '../contracts'
import type { EditableDevice, EditableTag } from './tagDraft'

export const simDevice: DeviceDefinition = { id: 'sim-1', protocol: 'simulator', pollIntervalMs: 500, enabled: true }
export const s7Device: DeviceDefinition = {
  id: 'plc-s7-1', protocol: 's7', enabled: false,
  s7: { cpu: 'S71500', host: '192.168.1.10', rack: 0, slot: 1 },
}
export const modbusDevice: DeviceDefinition = {
  id: 'meter-mb-1', protocol: 'modbus-tcp', enabled: false,
  modbus: { host: '192.168.1.20', port: 502, unitId: 1 },
}

export const tempTag: TagDefinition = {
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
    s7: { spec: 'DB1.DBW6' },
    modbus: { area: 'inputRegister', offset: 410, byteOrder: 'ABCD', scale: 0.1, bias: 0 },
  },
  alarm: {
    enabled: true, hh: 95, h: 85, l: null, ll: null, onState: null,
    deadband: 0.5, delaySec: 5, priority: 'medium', sound: 'bell',
  },
  history: { enabled: true, mode: 'cov', deadband: 0.5, retentionDays: 180 },
}

export const boolTag: TagDefinition = {
  id: 'T02.PressureOk',
  name: 'T02 压力释放正常',
  group: 'HV/T02',
  dataType: 'bool',
  access: 'ro',
  deviceId: 'sim-1',
  initialValue: true,
  address: {
    s7: { spec: 'DB2.DBX4.1' },
    modbus: { area: 'coil', offset: 33, byteOrder: 'ABCD', scale: 1, bias: 0 },
  },
}

export const doubleTag: TagDefinition = {
  id: 'GEN.Speed',
  name: '机组转速',
  group: 'GEN',
  dataType: 'float64',
  access: 'ro',
  deviceId: 'sim-1',
  unit: 'rpm',
  format: '0.00',
  initialValue: 9.6,
  history: { enabled: true, mode: 'interval', intervalSec: 10, retentionDays: 90 },
}

export function tagsVersion(): TagsVersion {
  return {
    etag: '"tags-v1"',
    tags: {
      devices: [simDevice, s7Device, modbusDevice],
      tags: [tempTag, boolTag, doubleTag],
      values: {},
    },
  }
}

export function editableDevices(): EditableDevice[] {
  return [
    { ...simDevice } as EditableDevice,
    { ...s7Device } as EditableDevice,
    { ...modbusDevice } as EditableDevice,
  ]
}

export function editableTags(): EditableTag[] {
  return [
    { ...structuredClone(tempTag) } as EditableTag,
    { ...structuredClone(boolTag) } as EditableTag,
    { ...structuredClone(doubleTag) } as EditableTag,
  ]
}

export function runtimeValues(): Record<string, TagRuntimeValue> {
  return {
    'T02.Temp1': { id: 'T02.Temp1', value: 62.4, quality: 'simulated', tsMs: 1_700_000_000_000 },
    'T02.PressureOk': { id: 'T02.PressureOk', value: true, quality: 'good', tsMs: 1_700_000_000_000 },
  }
}

export function draftScreen(): ScreenJson {
  return {
    schemaVersion: '1.0',
    id: 'main-power',
    title: '主接线图',
    revision: 3,
    canvas: { width: 1600, height: 900, gridSize: 20, backgroundToken: 'grid' },
    nodes: [
      {
        id: 'n-t02', widgetId: 'numeric-box', x: 10, y: 10, width: 120, height: 40,
        props: { label: 'T02 油温' }, tagBindings: { value: 'T02.Temp1' },
      },
      {
        id: 'n-t02-alarm', widgetId: 'status-badge', x: 10, y: 60, width: 120, height: 24,
        props: {}, tagBindings: { state: 'T02.Temp1' },
      },
    ],
    edges: [],
  }
}

export function managerProps() {
  return {
    initial: tagsVersion(),
    signal: new AbortController().signal,
    dataSourceMode: 'simulator' as const,
    observedTagsEtag: null,
    readDeviceStatus: async () => ({ mode: 'simulator' as const, tagsEtag: 'tags-v1', devices: [] }),
    values: runtimeValues(),
    draftScreen: draftScreen(),
    parseFile: async () => ({ sheets: ['Sheet1'], sheetIndex: 0, rows: [], warnings: [] }),
    exportFile: async () => ({ blob: new Blob(), filename: 'test.xml' }),
    validate: async () => ({ diagnostics: [], errorCount: 0, warningCount: 0, valid: true }),
    getRefs: async (id: string) => ({ tagId: id, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }),
    onSave: async () => tagsVersion(),
    onClose: () => {},
    onReload: async () => tagsVersion(),
  }
}
