import type {
  AdsAddress, AdsDevice, DeviceDefinition, S7Address, TagAccess, TagAddress, TagAlarm, TagDataType, TagDefinition, TagDerivedRule, TagHistory,
  TagQuality, TagRuntimeValue, TagSourceMeta, TagValue, TagsJson, TagsVersion,
} from '../contracts'

/** 草稿里的数据源：协议字段允许缺省，便于表单在切换协议时保留公共字段。 */
export interface EditableDevice {
  id: string
  enabled: boolean
  pollIntervalMs?: number
  protocol: DeviceDefinition['protocol']
  s7?: {
    cpu: string
    host: string
    rack: number
    slot: number
    port?: number
    timeoutMs?: number
    heartbeat?: { tagId?: string; timeoutMs?: number }
  }
  modbus?: {
    host?: string
    port?: number
    unitId?: number
    serialPort?: string
    baudRate?: number
    dataBits?: 7 | 8
    parity?: 'none' | 'even' | 'odd'
    stopBits?: 1 | 2
    heartbeat?: { tagId?: string; timeoutMs?: number }
  }
  ads?: Partial<AdsDevice>
}

export type WriteRole = 'operator' | 'engineer' | 'admin'

/** 可编辑信号：`initialValue` 使用完整的 `TagValue`，保存前由校验保证与 `dataType` 一致。 */
export interface EditableTag {
  id: string
  name: string
  group?: string
  dataType: TagDataType
  access: TagAccess
  deviceId: string
  unit?: string
  format?: string
  initialQuality?: TagQuality
  initialValue?: TagValue
  address?: TagAddress
  derived?: TagDerivedRule
  sourceMeta?: TagSourceMeta
  alarm?: TagAlarm
  history?: TagHistory
  allowWrite?: boolean
  writeLimits?: { min?: number; max?: number; step?: number }
  minWriteRole?: WriteRole
  permissives?: string[]
  interlocks?: string[]
}

export interface CatalogDraft {
  schemaVersion: '1.0'
  devices: EditableDevice[]
  tags: EditableTag[]
}

export interface DraftState {
  catalog: CatalogDraft
  etag: string
}

export type ModbusAddress = NonNullable<TagAddress['modbus']>
export type ModbusArea = ModbusAddress['area']
export type ModbusByteOrder = NonNullable<ModbusAddress['byteOrder']>
export type ModbusRawType = NonNullable<ModbusAddress['rawType']>
export type ModbusWriteFunc = NonNullable<ModbusAddress['writeFunc']>

export interface TagAddressPatch {
  s7?: {
    spec?: string
    stringLength?: number | null
    scale?: number | null
    bias?: number | null
  } | null
  modbus?: {
    area?: ModbusArea
    offset?: number
    rawType?: ModbusRawType | null
    byteOrder?: ModbusByteOrder | null
    scale?: number | null
    bias?: number | null
    writeFunc?: ModbusWriteFunc | null
    bitOffset?: number | null
  } | null
  ads?: AdsAddress | null
}

export interface TagAlarmPatch {
  enabled?: boolean
  hh?: number | null
  h?: number | null
  l?: number | null
  ll?: number | null
  onState?: boolean | null
  deadband?: number | null
  delaySec?: number | null
  priority?: TagAlarm['priority']
  sound?: string | null
}

export interface TagHistoryPatch {
  enabled?: boolean
  mode?: 'interval' | 'cov'
  intervalSec?: number | null
  deadband?: number | null
  retentionDays?: number | null
}

/**
 * 字段级补丁。`undefined` 表示不改；`null` 按字段语义表示清除：
 * - 可选文本/对象：删除字段；
 * - 可空数字（报警阈值、初始值）：写入 `null`；
 * - 可空的 Modbus 子项：删除子项。
 */
export interface TagPatch {
  name?: string
  group?: string | null
  deviceId?: string
  dataType?: TagDataType
  access?: TagAccess
  unit?: string | null
  format?: string | null
  initialQuality?: TagQuality | null
  initialValue?: TagValue
  address?: TagAddressPatch | null
  alarm?: TagAlarmPatch | null
  history?: TagHistoryPatch | null
  allowWrite?: boolean | null
  writeLimits?: { min?: number | null; max?: number | null; step?: number | null } | null
  minWriteRole?: WriteRole | null
  permissives?: string[] | null
  interlocks?: string[] | null
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function dropUndefined<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key]
  }
  return value
}

export function catalogFromVersion(version: TagsVersion): CatalogDraft {
  return {
    schemaVersion: '1.0',
    devices: clone(version.tags.devices) as EditableDevice[],
    tags: clone(version.tags.tags) as EditableTag[],
  }
}

export function cloneCatalog(catalog: CatalogDraft): CatalogDraft {
  return clone(catalog)
}

/** 保存边界：校验后的草稿转为正式 `TagsJson`，实时值不进入目录。 */
export function toTagsJson(catalog: CatalogDraft): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: clone(catalog.devices) as DeviceDefinition[],
    tags: clone(catalog.tags) as TagDefinition[],
  }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export function isCatalogDirty(catalog: CatalogDraft, base: CatalogDraft): boolean {
  return canonicalJson(catalog) !== canonicalJson(base)
}

const BLANK_TAG_ID_PATTERN = /^[\s\u0085\uFEFF]*$/
const TRIM_BLANK_PATTERN = /^[\s\u0085\uFEFF]+|[\s\u0085\uFEFF]+$/g

/** 判断信号编号是否为空或仅含空白字符（覆盖 ECMA `\s`、`.NET Char.IsWhiteSpace` 的 `\u0085` 与 `\uFEFF`）。 */
export function isBlankTagId(value: string): boolean {
  return BLANK_TAG_ID_PATTERN.test(value)
}

/** 剥离首尾所有与后端 `char.IsWhiteSpace(ch) || ch == '\uFEFF'` 对齐的空白字符。 */
export function trimBlankText(value: string): string {
  return value.replace(TRIM_BLANK_PATTERN, '')
}

export function adsPathKey(path: string): string {
  return trimBlankText(path).toLowerCase()
}

/** 数据源、类型与 ADS 符号身份未变时，原来源信息仍适用；诊断索引不参与比较。 */
export function sameTagSource(prev: EditableTag, next: EditableTag): boolean {
  const before = prev.address?.ads
  const after = next.address?.ads
  return prev.deviceId === next.deviceId && prev.dataType === next.dataType &&
    adsPathKey(before?.symbolPath ?? '') === adsPathKey(after?.symbolPath ?? '') &&
    trimBlankText(before?.rawType ?? '').toUpperCase() === trimBlankText(after?.rawType ?? '').toUpperCase() &&
    before?.stringLength === after?.stringLength
}

export function hasTagId(tags: readonly EditableTag[], id: string, exceptId?: string): boolean {
  const needle = id.trim()
  return tags.some((tag) => tag.id === needle && tag.id !== exceptId)
}

/** 复制时给出唯一候选编号；只做简单后缀递增，最终仍以表单校验为准。 */
export function suggestCopyId(items: readonly { id: string }[], sourceId: string): string {
  const base = `${sourceId}.copy`
  if (!items.some((item) => item.id === base)) return base
  let index = 2
  while (items.some((item) => item.id === `${base}${index}`)) index += 1
  return `${base}${index}`
}

export function createTag(
  input: Pick<EditableTag, 'id' | 'deviceId'> & Partial<Pick<EditableTag, 'name' | 'dataType' | 'access'>>,
): EditableTag {
  return {
    id: input.id.trim(),
    name: input.name?.trim() || '新变量',
    dataType: input.dataType ?? 'bool',
    access: input.access ?? 'ro',
    deviceId: input.deviceId,
  }
}

export function copyTag(source: EditableTag, id: string): EditableTag {
  const copy = clone(source)
  delete copy.sourceMeta
  // 复制点位不得继承真机写入授权；角色限制、许可条件、限幅与联锁等受限策略随副本保留，不默认降低权限。
  delete copy.allowWrite
  return { ...copy, id: id.trim(), name: `${source.name}（副本）` }
}

export function upsertTag(tags: readonly EditableTag[], tag: EditableTag): EditableTag[] {
  const index = tags.findIndex((item) => item.id === tag.id)
  if (index < 0) return [...tags, clone(tag)]
  const next = [...tags]
  next[index] = clone(tag)
  return next
}

export function upsertDevice(devices: readonly EditableDevice[], device: EditableDevice): EditableDevice[] {
  const index = devices.findIndex((item) => item.id === device.id)
  if (index < 0) return [...devices, clone(device)]
  const next = [...devices]
  next[index] = clone(device)
  return next
}

export function removeTag(tags: readonly EditableTag[], id: string): EditableTag[] {
  return tags.filter((tag) => tag.id !== id)
}

/** 批量删除只按原始编号精确匹配，不做裁剪、大小写折叠或别名替换。 */
export function removeTags(tags: readonly EditableTag[], ids: Iterable<string>): EditableTag[] {
  const removed = new Set(ids)
  if (removed.size === 0) return tags.slice()
  return tags.filter((tag) => !removed.has(tag.id))
}

export interface DeviceDeletePlan {
  /** 基线中属于该数据源、但在草稿中已被明确删除的变量编号（按基线顺序）。 */
  removedTagIds: string[]
  /** 草稿中仍属于该数据源的变量编号（按草稿顺序）；存在时不能删除数据源。 */
  draftTagIds: string[]
  /** 基线中属于该数据源、在草稿中已改绑到其他数据源但尚未保存的变量编号。 */
  reboundTagIds: string[]
}

/**
 * 计算删除数据源的提交范围：只允许删除磁盘基线中的目标数据源，
 * 以及草稿中已明确删除的所属变量；草稿里仍属于该源的变量或尚未保存的改绑都会阻止删除。
 */
export function planDeviceDelete(
  base: CatalogDraft,
  draft: CatalogDraft,
  deviceId: string,
): DeviceDeletePlan {
  const draftById = new Map(draft.tags.map((tag) => [tag.id, tag]))
  const removedTagIds: string[] = []
  const reboundTagIds: string[] = []
  for (const tag of base.tags) {
    if (tag.deviceId !== deviceId) continue
    const draftTag = draftById.get(tag.id)
    if (!draftTag) removedTagIds.push(tag.id)
    else if (draftTag.deviceId !== deviceId) reboundTagIds.push(tag.id)
  }
  const draftTagIds = draft.tags.filter((tag) => tag.deviceId === deviceId).map((tag) => tag.id)
  return { removedTagIds, draftTagIds, reboundTagIds }
}

/** 仅从磁盘基线移除目标数据源和明确已删除的所属变量，不夹带其他草稿修改。 */
export function deleteDeviceCandidate(
  base: CatalogDraft,
  deviceId: string,
  removedTagIds: readonly string[] = [],
): CatalogDraft {
  const removed = new Set(removedTagIds)
  return {
    ...base,
    devices: removeDevice(base.devices, deviceId),
    tags: removed.size === 0
      ? base.tags.slice()
      : base.tags.filter((tag) => !(removed.has(tag.id) && tag.deviceId === deviceId)),
  }
}

export function removeDevice(devices: readonly EditableDevice[], id: string): EditableDevice[] {
  return devices.filter((device) => device.id !== id)
}

export function tagsUsingDevice(tags: readonly EditableTag[], deviceId: string): EditableTag[] {
  return tags.filter((tag) => tag.deviceId === deviceId)
}

export function protocolLabel(protocol: DeviceDefinition['protocol']): string {
  switch (protocol) {
    case 'simulator': return '模拟器'
    case 's7': return '西门子 S7'
    case 'modbus-tcp': return 'Modbus TCP'
    case 'modbus-rtu': return 'Modbus RTU'
    case 'beckhoff-ads': return '倍福 ADS'
  }
}

export function accessLabel(access: TagAccess): string {
  switch (access) {
    case 'ro': return '只读'
    case 'rw': return '读写'
    case 'wo': return '只写'
  }
}

export function deviceDefaults(protocol: DeviceDefinition['protocol'], id: string): EditableDevice {
  switch (protocol) {
    case 'simulator':
      return { id, protocol, enabled: true, pollIntervalMs: 500 }
    case 's7':
      return {
        id, protocol, enabled: false, pollIntervalMs: 1000,
        s7: { cpu: 'S7-1500', host: '', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }
    case 'modbus-tcp':
      return {
        id, protocol, enabled: false, pollIntervalMs: 1000,
        modbus: { host: '', port: 502, unitId: 1 },
      }
    case 'modbus-rtu':
      return {
        id, protocol, enabled: false, pollIntervalMs: 1000,
        modbus: { serialPort: '', baudRate: 9600, unitId: 1, dataBits: 8, parity: 'none', stopBits: 1 },
      }
    case 'beckhoff-ads':
      return {
        id, protocol, enabled: false, pollIntervalMs: 1000,
        ads: {
          amsNetId: '127.0.0.1.1.1',
          adsPort: 851,
          timeoutMs: 2000,
          readBatchSize: 250,
          excludeSystemVars: true,
        },
      }
  }
}

/**
 * 切换协议只换协议私有段，保留编号、启用状态和读取间隔。
 * 原协议的字段立即丢弃，避免把 S7 主机写进 Modbus 数据源。
 */
export function switchDeviceProtocol(
  device: EditableDevice,
  protocol: DeviceDefinition['protocol'],
): EditableDevice {
  const next: EditableDevice = { id: device.id, enabled: device.enabled, protocol }
  if (device.pollIntervalMs !== undefined) next.pollIntervalMs = device.pollIntervalMs
  const defaults = deviceDefaults(protocol, device.id)
  if (defaults.s7) next.s7 = clone(defaults.s7)
  if (defaults.modbus) {
    next.modbus = clone(defaults.modbus)
    const wasModbus = device.protocol === 'modbus-tcp' || device.protocol === 'modbus-rtu'
    if (wasModbus && device.modbus?.heartbeat) {
      next.modbus.heartbeat = clone(device.modbus.heartbeat)
    }
  }
  if (defaults.ads) next.ads = clone(defaults.ads)
  return next
}

export function formatDeviceEndpoint(device: EditableDevice): string {
  switch (device.protocol) {
    case 'simulator': return '本地模拟'
    case 's7': {
      if (!device.s7) return '未填写 S7 参数'
      const host = device.s7.host || '未填写主机'
      const portSuffix = device.s7.port !== undefined && device.s7.port !== 102 ? `:${device.s7.port}` : ''
      return `${host}${portSuffix} · CPU ${device.s7.cpu} · 机架 ${device.s7.rack} / 槽 ${device.s7.slot}`
    }
    case 'modbus-tcp': return device.modbus ? `${device.modbus.host ?? '未填写主机'}:${device.modbus.port ?? 502} · 站号 ${device.modbus.unitId ?? 1}` : '未填写 Modbus 参数'
    case 'modbus-rtu': {
      if (!device.modbus) return '未填写串口参数'
      const { serialPort, baudRate, dataBits, parity, stopBits, unitId } = device.modbus
      return `${serialPort ?? '未填写串口'} · ${baudRate ?? 9600} ${dataBits ?? 8}${parity === 'even' ? 'E' : parity === 'odd' ? 'O' : 'N'}${stopBits ?? 1} · 站号 ${unitId ?? 1}`
    }
    case 'beckhoff-ads': {
      if (!device.ads) return '未填写 ADS 参数'
      const amsNetId = trimBlankText(device.ads.amsNetId ?? '') || '未填写 AMS NetID'
      const adsPort = device.ads.adsPort ?? 851
      const targetHost = trimBlankText(device.ads.targetHost ?? '')
      return `${amsNetId}:${adsPort}${targetHost ? ` (${targetHost})` : ''}`
    }
  }
}

function mergeModbus(
  current: ModbusAddress | undefined,
  patch: NonNullable<TagAddressPatch['modbus']>,
): ModbusAddress {
  const next: ModbusAddress = { ...(current ?? { area: 'holdingRegister', offset: 0 }) }
  if (patch.area !== undefined) next.area = patch.area
  if (patch.offset !== undefined) next.offset = patch.offset
  if ('rawType' in patch) {
    if (patch.rawType === null || patch.rawType === undefined) delete next.rawType
    else next.rawType = patch.rawType
  }
  if ('bitOffset' in patch) {
    if (patch.bitOffset === null || patch.bitOffset === undefined) delete next.bitOffset
    else next.bitOffset = patch.bitOffset
  }
  for (const key of ['byteOrder', 'scale', 'bias', 'writeFunc'] as const) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === null || value === undefined) delete next[key]
    else if (key === 'byteOrder') next.byteOrder = value as ModbusByteOrder
    else if (key === 'writeFunc') next.writeFunc = value as ModbusWriteFunc
    else if (key === 'scale') next.scale = value as number
    else next.bias = value as number
  }
  return next
}

function mergeS7(
  current: S7Address | undefined,
  patch: NonNullable<TagAddressPatch['s7']>,
): S7Address {
  const next: S7Address = { ...(current ?? { spec: '' }) }
  if (patch.spec !== undefined) next.spec = patch.spec
  for (const key of ['stringLength', 'scale', 'bias'] as const) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === null || value === undefined) delete next[key]
    else next[key] = value
  }
  return next
}

function mergeAds(patch: AdsAddress): AdsAddress {
  const next: AdsAddress = { symbolPath: patch.symbolPath, rawType: patch.rawType }
  if (patch.stringLength !== undefined) next.stringLength = patch.stringLength
  if (patch.sourceIndexGroup !== undefined) next.sourceIndexGroup = patch.sourceIndexGroup
  if (patch.sourceIndexOffset !== undefined) next.sourceIndexOffset = patch.sourceIndexOffset
  return next
}

function mergeAddress(current: TagAddress | undefined, patch: TagAddressPatch): TagAddress | undefined {
  if (!current && !patch.s7 && !patch.modbus && !patch.ads) return undefined
  const next: TagAddress = { ...(current ?? {}) }
  if (patch.s7 === null) delete next.s7
  else if (patch.s7 !== undefined) next.s7 = mergeS7(next.s7, patch.s7)
  if (patch.modbus === null) delete next.modbus
  else if (patch.modbus !== undefined) next.modbus = mergeModbus(next.modbus, patch.modbus)
  if (patch.ads === null) delete next.ads
  else if (patch.ads !== undefined) next.ads = mergeAds(patch.ads)
  return next.s7 || next.modbus || next.ads ? next : undefined
}

function mergeAlarm(current: TagAlarm | undefined, patch: TagAlarmPatch): TagAlarm {
  const next: TagAlarm = { ...(current ?? { enabled: patch.enabled ?? true }) }
  if (patch.enabled !== undefined) next.enabled = patch.enabled
  if ('hh' in patch) next.hh = patch.hh ?? null
  if ('h' in patch) next.h = patch.h ?? null
  if ('l' in patch) next.l = patch.l ?? null
  if ('ll' in patch) next.ll = patch.ll ?? null
  if ('onState' in patch) next.onState = patch.onState ?? null
  if ('deadband' in patch) {
    if (patch.deadband === null || patch.deadband === undefined) delete next.deadband
    else next.deadband = patch.deadband
  }
  if ('delaySec' in patch) {
    if (patch.delaySec === null || patch.delaySec === undefined) delete next.delaySec
    else next.delaySec = patch.delaySec
  }
  if ('priority' in patch) {
    if (patch.priority === undefined) delete next.priority
    else next.priority = patch.priority
  }
  if ('sound' in patch) {
    if (patch.sound === null || patch.sound === undefined) delete next.sound
    else next.sound = patch.sound
  }
  return next
}

function mergeHistory(current: TagHistory | undefined, patch: TagHistoryPatch): TagHistory {
  const next = {
    ...(current ?? { enabled: patch.enabled ?? false, mode: patch.mode ?? 'cov' }),
  } as { enabled: boolean; mode?: 'interval' | 'cov'; intervalSec?: number; deadband?: number; retentionDays?: number }
  if (patch.enabled !== undefined) next.enabled = patch.enabled
  if (patch.mode !== undefined) next.mode = patch.mode
  if ('intervalSec' in patch) {
    if (patch.intervalSec === null || patch.intervalSec === undefined) delete next.intervalSec
    else next.intervalSec = patch.intervalSec
  }
  if ('deadband' in patch) {
    if (patch.deadband === null || patch.deadband === undefined) delete next.deadband
    else next.deadband = patch.deadband
  }
  if ('retentionDays' in patch) {
    if (patch.retentionDays === null || patch.retentionDays === undefined) delete next.retentionDays
    else next.retentionDays = patch.retentionDays
  }
  return next as TagHistory
}

/**
 * 深合并字段补丁：未出现在补丁里的可选字段、嵌套地址、报警与历史配置全部保留。
 * `dataType` 与 `initialValue` 的一致性由保存前校验负责，不在合并时静默改写数据。
 */
export function applyTagPatch(tag: EditableTag, patch: TagPatch): EditableTag {
  const next: EditableTag = clone(tag)
  if (patch.name !== undefined) next.name = patch.name
  if (patch.deviceId !== undefined) next.deviceId = patch.deviceId
  if (patch.dataType !== undefined) next.dataType = patch.dataType
  if (patch.access !== undefined) next.access = patch.access
  for (const key of ['group', 'unit', 'format', 'initialQuality'] as const) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (value === null || value === undefined) delete next[key]
    else next[key] = value as never
  }
  if ('initialValue' in patch) next.initialValue = patch.initialValue
  if ('address' in patch) {
    const address = patch.address === null ? undefined : patch.address
    if (!address) delete next.address
    else {
      const merged = mergeAddress(next.address, address)
      if (merged) next.address = merged
      else delete next.address
    }
  }
  if ('alarm' in patch) {
    if (patch.alarm === null) delete next.alarm
    else if (patch.alarm) next.alarm = dropUndefined(mergeAlarm(next.alarm, patch.alarm))
  }
  if ('history' in patch) {
    if (patch.history === null) delete next.history
    else if (patch.history) next.history = dropUndefined(mergeHistory(next.history, patch.history))
  }
  if ('allowWrite' in patch && patch.allowWrite !== undefined) {
    if (patch.allowWrite === null) delete next.allowWrite
    else next.allowWrite = patch.allowWrite
  }
  if ('writeLimits' in patch && patch.writeLimits !== undefined) {
    if (patch.writeLimits === null) {
      delete next.writeLimits
    } else {
      const merged: { min?: number; max?: number; step?: number } = { ...(next.writeLimits ?? {}) }
      for (const key of ['min', 'max', 'step'] as const) {
        if (!(key in patch.writeLimits)) continue
        const value = patch.writeLimits[key]
        if (value === null || value === undefined) delete merged[key]
        else merged[key] = value
      }
      if (Object.keys(merged).length > 0) next.writeLimits = merged
      else delete next.writeLimits
    }
  }
  if ('minWriteRole' in patch && patch.minWriteRole !== undefined) {
    if (patch.minWriteRole === null) delete next.minWriteRole
    else next.minWriteRole = patch.minWriteRole
  }
  if ('permissives' in patch && patch.permissives !== undefined) {
    if (patch.permissives === null) delete next.permissives
    else next.permissives = [...patch.permissives]
  }
  if ('interlocks' in patch && patch.interlocks !== undefined) {
    if (patch.interlocks === null) delete next.interlocks
    else next.interlocks = [...patch.interlocks]
  }
  // 手工换源后，原 PLC 注释和核对结果不再适用。仅修改诊断索引不改变符号身份。
  if (next.sourceMeta && !sameTagSource(tag, next)) delete next.sourceMeta
  return next
}

export function runtimeFor(values: Readonly<Record<string, TagRuntimeValue>>, tagId: string): TagRuntimeValue | undefined {
  return Object.hasOwn(values, tagId) ? values[tagId] : undefined
}

export interface CatalogDiff {
  addedTags: string[]
  modifiedTags: string[]
  removedTags: string[]
  addedDevices: string[]
  modifiedDevices: string[]
  removedDevices: string[]
}

export function diffCatalog(base: CatalogDraft, next: CatalogDraft): CatalogDiff {
  const compare = <T extends { id: string }>(before: readonly T[], after: readonly T[]) => {
    const beforeMap = new Map(before.map((item) => [item.id, canonicalJson(item)]))
    const afterMap = new Map(after.map((item) => [item.id, canonicalJson(item)]))
    const added: string[] = []
    const modified: string[] = []
    const removed: string[] = []
    for (const [id, value] of afterMap) {
      if (!beforeMap.has(id)) added.push(id)
      else if (beforeMap.get(id) !== value) modified.push(id)
    }
    for (const id of beforeMap.keys()) if (!afterMap.has(id)) removed.push(id)
    return { added, modified, removed }
  }
  const tags = compare(base.tags, next.tags)
  const devices = compare(base.devices, next.devices)
  return {
    addedTags: tags.added,
    modifiedTags: tags.modified,
    removedTags: tags.removed,
    addedDevices: devices.added,
    modifiedDevices: devices.modified,
    removedDevices: devices.removed,
  }
}

export function diffTotal(diff: CatalogDiff): number {
  return diff.addedTags.length + diff.modifiedTags.length + diff.removedTags.length +
    diff.addedDevices.length + diff.modifiedDevices.length + diff.removedDevices.length
}
