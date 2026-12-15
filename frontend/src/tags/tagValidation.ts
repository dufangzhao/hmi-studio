import type { DiagnosticItem, ScreenJson } from '../contracts'
import { classifyS7Address } from './tagAddress'
import { isBlankTagId, type CatalogDraft, type CatalogDiff, type EditableDevice, type EditableTag } from './tagDraft'
import { describeModbusOverlap, findModbusOverlaps, modbusAddressProblems } from './modbusMapping'

export interface CatalogIssue {
  severity: 'error' | 'warn'
  code: string
  message: string
  tagId?: string
  deviceId?: string
  field?: string
}

const DATA_TYPES = new Set(['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64', 'string'])
const ACCESS = new Set(['ro', 'rw', 'wo'])
const PRIORITIES = new Set(['low', 'medium', 'high', 'critical'])
const HISTORY_MODES = new Set(['cov', 'interval'])
const PROTOCOLS = new Set(['simulator', 's7', 'modbus-tcp', 'modbus-rtu'])

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function checkTag(
  tag: EditableTag,
  devices: ReadonlyMap<string, EditableDevice>,
  issues: CatalogIssue[],
): void {
  const where = tag.id ? `信号 ${tag.id}` : '信号'
  if (!tag.id || !tag.id.trim()) {
    issues.push({ severity: 'error', code: 'TAG_ID', message: `${where}：编号不能为空或只包含空白字符。`, tagId: tag.id, field: 'id' })
  }
  if (!tag.name || !tag.name.trim()) {
    issues.push({ severity: 'error', code: 'TAG_NAME', message: `${where}：名称不能为空。`, tagId: tag.id, field: 'name' })
  }
  if (!DATA_TYPES.has(tag.dataType)) {
    issues.push({ severity: 'error', code: 'TAG_TYPE', message: `${where}：数据类型 ${String(tag.dataType)} 不受支持。`, tagId: tag.id, field: 'dataType' })
  }
  if (!ACCESS.has(tag.access)) {
    issues.push({ severity: 'error', code: 'TAG_ACCESS', message: `${where}：读写权限 ${String(tag.access)} 不受支持。`, tagId: tag.id, field: 'access' })
  }
  if (!tag.deviceId) {
    issues.push({ severity: 'error', code: 'TAG_DEVICE', message: `${where}：必须选择设备。`, tagId: tag.id, field: 'deviceId' })
  } else if (!devices.has(tag.deviceId)) {
    issues.push({ severity: 'error', code: 'TAG_DEVICE_MISSING', message: `${where}：设备 ${tag.deviceId} 不存在，请先在设备页建立。`, tagId: tag.id, field: 'deviceId' })
  }

  const value = tag.initialValue
  if (value !== undefined && value !== null) {
    if (tag.dataType === 'bool' && typeof value !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：开关量初始值必须是 true / false。`, tagId: tag.id, field: 'initialValue' })
    } else if (tag.dataType === 'string' && typeof value !== 'string') {
      issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：字符串信号初始值必须是文本。`, tagId: tag.id, field: 'initialValue' })
    } else if (tag.dataType !== 'bool' && tag.dataType !== 'string') {
      if (!finite(value)) {
        issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：数值信号初始值必须是有效数字。`, tagId: tag.id, field: 'initialValue' })
      } else if (tag.dataType.startsWith('int') || tag.dataType.startsWith('uint')) {
        if (!Number.isInteger(value)) {
          issues.push({ severity: 'error', code: 'TAG_INITIAL_INTEGER', message: `${where}：整数类型的初始值不能带小数。`, tagId: tag.id, field: 'initialValue' })
        } else if (tag.dataType.startsWith('uint') && value < 0) {
          issues.push({ severity: 'error', code: 'TAG_INITIAL_RANGE', message: `${where}：无符号整数初始值不能为负数。`, tagId: tag.id, field: 'initialValue' })
        }
      }
    }
  }

  const s7 = tag.address?.s7?.spec
  if (s7) {
    const classification = classifyS7Address(s7)
    if (classification.kind === 'invalid') {
      issues.push({ severity: 'error', code: 'TAG_S7_ADDRESS', message: `${where}：${classification.message}`, tagId: tag.id, field: 'address.s7' })
    } else if (classification.kind === 'symbolic') {
      issues.push({ severity: 'warn', code: 'TAG_S7_SYMBOLIC', message: `${where}：${classification.message}`, tagId: tag.id, field: 'address.s7' })
    }
  }

  const modbus = tag.address?.modbus
  if (modbus) {
    const codeByField: Record<string, string> = {
      area: 'TAG_MODBUS_AREA',
      offset: 'TAG_MODBUS_OFFSET',
      rawType: 'TAG_MODBUS_RAW_TYPE',
      byteOrder: 'TAG_MODBUS_BYTE_ORDER',
      scale: 'TAG_MODBUS_SCALE',
      bias: 'TAG_MODBUS_BIAS',
      writeFunc: 'TAG_MODBUS_WRITE_FUNC',
      dataType: 'TAG_MODBUS_DATA_TYPE',
    }
    // 与后端校验一致：只做结构/区域/跨度错误，读取建议留给详情和导入预览。
    for (const problem of modbusAddressProblems({
      address: modbus,
      dataType: tag.dataType,
      device: devices.get(tag.deviceId),
      includeReadAdvice: false,
    })) {
      issues.push({
        severity: problem.severity,
        code: codeByField[problem.field] ?? 'TAG_MODBUS_ADDRESS',
        message: `${where}：${problem.message}`,
        tagId: tag.id,
        field: `address.modbus.${problem.field}`,
      })
    }
    if (tag.access === 'ro' && modbus.writeFunc) {
      issues.push({ severity: 'warn', code: 'TAG_MODBUS_READONLY_WRITE', message: `${where}：只读信号配置了写入功能码，保存后仍不会下发写入。`, tagId: tag.id, field: 'address.modbus.writeFunc' })
    }
  }

  const alarm = tag.alarm
  if (alarm) {
    if (typeof alarm.enabled !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_ALARM_ENABLED', message: `${where}：报警启用状态必须是 true / false。`, tagId: tag.id, field: 'alarm.enabled' })
    }
    for (const field of ['hh', 'h', 'l', 'll'] as const) {
      const item = alarm[field]
      if (item !== undefined && item !== null && !finite(item)) {
        issues.push({ severity: 'error', code: 'TAG_ALARM_VALUE', message: `${where}：报警阈值 ${field.toUpperCase()} 必须是数字。`, tagId: tag.id, field: `alarm.${field}` })
      }
    }
    if (alarm.deadband !== undefined && (!finite(alarm.deadband) || alarm.deadband < 0)) {
      issues.push({ severity: 'error', code: 'TAG_ALARM_DEADBAND', message: `${where}：报警死区不能为负数。`, tagId: tag.id, field: 'alarm.deadband' })
    }
    if (alarm.delaySec !== undefined && (!finite(alarm.delaySec) || alarm.delaySec < 0)) {
      issues.push({ severity: 'error', code: 'TAG_ALARM_DELAY', message: `${where}：报警延时不能为负数。`, tagId: tag.id, field: 'alarm.delaySec' })
    }
    if (alarm.priority !== undefined && !PRIORITIES.has(alarm.priority)) {
      issues.push({ severity: 'error', code: 'TAG_ALARM_PRIORITY', message: `${where}：报警优先级 ${String(alarm.priority)} 无效。`, tagId: tag.id, field: 'alarm.priority' })
    }
    if (alarm.onState !== undefined && alarm.onState !== null && typeof alarm.onState !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_ALARM_ON_STATE', message: `${where}：开关量报警动作值必须是 true / false。`, tagId: tag.id, field: 'alarm.onState' })
    }
    if (alarm.enabled && tag.dataType === 'string') {
      issues.push({ severity: 'warn', code: 'TAG_ALARM_STRING', message: `${where}：字符串信号不支持数值阈值报警。`, tagId: tag.id, field: 'alarm' })
    }
    if (alarm.enabled && tag.dataType === 'bool' && alarm.onState === undefined) {
      issues.push({ severity: 'warn', code: 'TAG_ALARM_BOOL_STATE', message: `${where}：开关量报警未指定动作值（0 或 1），可能不会触发。`, tagId: tag.id, field: 'alarm.onState' })
    }
    if (finite(alarm.hh) && finite(alarm.h) && alarm.hh < alarm.h) {
      issues.push({ severity: 'warn', code: 'TAG_ALARM_ORDER', message: `${where}：高高限低于高限，请确认阈值顺序。`, tagId: tag.id, field: 'alarm.hh' })
    }
    if (finite(alarm.l) && finite(alarm.ll) && alarm.l < alarm.ll) {
      issues.push({ severity: 'warn', code: 'TAG_ALARM_ORDER', message: `${where}：低限低于低低限，请确认阈值顺序。`, tagId: tag.id, field: 'alarm.l' })
    }
  }

  const history = tag.history
  if (history) {
    if (typeof history.enabled !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_ENABLED', message: `${where}：历史启用状态必须是 true / false。`, tagId: tag.id, field: 'history.enabled' })
    }
    if (history.mode !== undefined && !HISTORY_MODES.has(history.mode)) {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_MODE', message: `${where}：历史记录方式 ${String(history.mode)} 无效。`, tagId: tag.id, field: 'history.mode' })
    }
    if (history.intervalSec !== undefined && (!finite(history.intervalSec) || history.intervalSec <= 0)) {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_INTERVAL', message: `${where}：历史采样周期必须大于 0 秒。`, tagId: tag.id, field: 'history.intervalSec' })
    }
    if (history.enabled && history.mode === 'interval' && history.intervalSec === undefined) {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_INTERVAL_REQUIRED', message: `${where}：按固定周期记录时必须填写采样周期。`, tagId: tag.id, field: 'history.intervalSec' })
    }
    if (history.deadband !== undefined && (!finite(history.deadband) || history.deadband < 0)) {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_DEADBAND', message: `${where}：历史死区不能为负数。`, tagId: tag.id, field: 'history.deadband' })
    }
    if (history.retentionDays !== undefined && (!finite(history.retentionDays) || history.retentionDays < 0)) {
      issues.push({ severity: 'error', code: 'TAG_HISTORY_RETENTION', message: `${where}：历史保留天数不能为负数。`, tagId: tag.id, field: 'history.retentionDays' })
    }
  }
}

function checkDevice(
  device: EditableDevice,
  tags: ReadonlyMap<string, EditableTag>,
  issues: CatalogIssue[],
): void {
  const where = device.id ? `设备 ${device.id}` : '设备'
  if (!device.id || device.id !== device.id.trim()) {
    issues.push({ severity: 'error', code: 'DEVICE_ID', message: `${where}：编号不能为空，也不能包含首尾空格。`, deviceId: device.id, field: 'id' })
  }
  if (!PROTOCOLS.has(device.protocol)) {
    issues.push({ severity: 'error', code: 'DEVICE_PROTOCOL', message: `${where}：协议 ${String(device.protocol)} 不受支持。`, deviceId: device.id, field: 'protocol' })
  }
  if (device.pollIntervalMs !== undefined && (!Number.isInteger(device.pollIntervalMs) || device.pollIntervalMs < 50)) {
    issues.push({ severity: 'warn', code: 'DEVICE_POLL', message: `${where}：轮询周期低于 50 ms 可能给设备带来压力。`, deviceId: device.id, field: 'pollIntervalMs' })
  }
  if (device.protocol === 's7') {
    if (!device.s7?.cpu.trim()) issues.push({ severity: 'error', code: 'DEVICE_S7_CPU', message: `${where}：缺少 PLC 型号/CPU。`, deviceId: device.id, field: 's7.cpu' })
    if (!device.s7?.host.trim()) issues.push({ severity: 'error', code: 'DEVICE_S7_HOST', message: `${where}：缺少 PLC 地址。`, deviceId: device.id, field: 's7.host' })
    if (device.s7 && (!Number.isInteger(device.s7.rack) || device.s7.rack < 0 || !Number.isInteger(device.s7.slot) || device.s7.slot < 0)) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_SLOT', message: `${where}：机架号和槽号必须是非负整数。`, deviceId: device.id, field: 's7' })
    }
  }
  if (device.protocol === 'modbus-tcp') {
    if (!device.modbus?.host?.trim()) issues.push({ severity: 'error', code: 'DEVICE_MODBUS_HOST', message: `${where}：缺少 Modbus TCP 主机地址。`, deviceId: device.id, field: 'modbus.host' })
    if (device.modbus?.port === undefined || !Number.isInteger(device.modbus.port) || device.modbus.port < 1 || device.modbus.port > 65535) {
      issues.push({ severity: 'error', code: 'DEVICE_MODBUS_PORT', message: `${where}：端口需在 1–65535 之间。`, deviceId: device.id, field: 'modbus.port' })
    }
    if (device.modbus?.unitId === undefined || !Number.isInteger(device.modbus.unitId) || device.modbus.unitId < 0 || device.modbus.unitId > 255) {
      issues.push({ severity: 'error', code: 'DEVICE_MODBUS_UNIT', message: `${where}：站号需在 0–255 之间。`, deviceId: device.id, field: 'modbus.unitId' })
    }
  }
  if (device.protocol === 'modbus-rtu') {
    if (!device.modbus?.serialPort?.trim()) issues.push({ severity: 'error', code: 'DEVICE_RTU_PORT', message: `${where}：缺少串口名称。`, deviceId: device.id, field: 'modbus.serialPort' })
    if (device.modbus?.baudRate === undefined || !Number.isInteger(device.modbus.baudRate) || device.modbus.baudRate <= 0) {
      issues.push({ severity: 'error', code: 'DEVICE_RTU_BAUD', message: `${where}：波特率必须是正整数。`, deviceId: device.id, field: 'modbus.baudRate' })
    }
    if (device.modbus?.unitId === undefined || !Number.isInteger(device.modbus.unitId) || device.modbus.unitId < 0 || device.modbus.unitId > 255) {
      issues.push({ severity: 'error', code: 'DEVICE_RTU_UNIT', message: `${where}：站号需在 0–255 之间。`, deviceId: device.id, field: 'modbus.unitId' })
    }
  }
  const heartbeat = device.modbus?.heartbeat
  if (heartbeat) {
    const tagId = typeof heartbeat.tagId === 'string' ? heartbeat.tagId : ''
    if (!tagId || isBlankTagId(tagId)) {
      issues.push({
        severity: 'error',
        code: 'HMI006',
        message: `设备「${device.id}」的心跳信号编号不能为空。`,
        deviceId: device.id,
        field: 'modbus.heartbeat.tagId',
      })
    } else {
      const tag = tags.get(tagId)
      if (!tag) {
        issues.push({
          severity: 'error',
          code: 'HMI006',
          message: `设备「${device.id}」引用的心跳信号「${tagId}」不存在。`,
          deviceId: device.id,
          field: 'modbus.heartbeat.tagId',
        })
      } else if (tag.deviceId !== device.id) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `心跳信号「${tag.id}」必须属于设备「${device.id}」。`,
          deviceId: device.id,
          field: 'modbus.heartbeat.tagId',
        })
      } else if (tag.access !== 'ro' && tag.access !== 'rw') {
        issues.push({
          severity: 'error',
          code: 'HMI008',
          message: `设备「${device.id}」需要读取心跳信号「${tag.id}」，请保留读权限。`,
          deviceId: device.id,
          field: 'modbus.heartbeat.tagId',
        })
      }
    }
    if (typeof heartbeat.timeoutMs !== 'number' || !Number.isInteger(heartbeat.timeoutMs)
      || heartbeat.timeoutMs < 500 || heartbeat.timeoutMs > 300000) {
      issues.push({
        severity: 'error',
        code: 'HMI001',
        message: `设备「${device.id}」的心跳超时时间需为 500–300000 之间的整数（毫秒）。`,
        deviceId: device.id,
        field: 'modbus.heartbeat.timeoutMs',
      })
    }
  }
}

/** 本地结构校验：保存前先拦住明显错误，服务端校验仍是最终权威。 */
export function validateCatalog(catalog: CatalogDraft): CatalogIssue[] {
  const issues: CatalogIssue[] = []
  if (catalog.schemaVersion !== '1.0') {
    issues.push({ severity: 'error', code: 'SCHEMA_VERSION', message: '点表版本必须为 1.0。' })
  }
  const devices = new Map<string, EditableDevice>()
  const tagsById = new Map<string, EditableTag>()
  for (const tag of catalog.tags) {
    if (!tagsById.has(tag.id)) tagsById.set(tag.id, tag)
  }
  for (const device of catalog.devices) {
    if (devices.has(device.id)) {
      issues.push({ severity: 'error', code: 'DEVICE_DUPLICATE', message: `设备编号 ${device.id} 重复。`, deviceId: device.id, field: 'id' })
    }
    devices.set(device.id, device)
    checkDevice(device, tagsById, issues)
  }
  const tagIds = new Set<string>()
  for (const tag of catalog.tags) {
    if (tagIds.has(tag.id)) {
      issues.push({ severity: 'error', code: 'TAG_DUPLICATE', message: `信号编号 ${tag.id} 重复；编号区分大小写，但同一编号只能出现一次。`, tagId: tag.id, field: 'id' })
    }
    tagIds.add(tag.id)
    checkTag(tag, devices, issues)
  }
  for (const overlap of findModbusOverlaps(catalog.tags, catalog.devices)) {
    issues.push({
      severity: 'warn',
      code: 'HMI013',
      message: describeModbusOverlap(overlap),
      tagId: overlap.secondId,
      field: 'address.modbus.offset',
    })
  }
  return issues
}

/** 当前画面草稿引用了草稿中已不存在的信号：删除或保存前阻止。 */
export function validateDraftScreen(catalog: CatalogDraft, screen: ScreenJson | undefined): CatalogIssue[] {
  if (!screen) return []
  const ids = new Set(catalog.tags.map((tag) => tag.id))
  const issues: CatalogIssue[] = []
  for (const node of screen.nodes) {
    for (const [slotKey, tagId] of Object.entries(node.tagBindings)) {
      if (!tagId || ids.has(tagId)) continue
      issues.push({
        severity: 'error',
        code: 'SCREEN_TAG_MISSING',
        message: `当前画面「${screen.title}」的控件 ${node.id}（${node.widgetId}）仍绑定不存在的信号 ${tagId}（${slotKey}）。`,
        tagId,
        field: 'screen',
      })
    }
  }
  return issues
}

export function issuesFromDiagnostics(diagnostics: readonly DiagnosticItem[]): CatalogIssue[] {
  return diagnostics.map((item) => ({
    severity: item.severity,
    code: item.code,
    message: item.message + (item.path ? `（${item.file} · ${item.path}）` : item.file ? `（${item.file}）` : ''),
    field: item.path,
  }))
}

export function hasBlockingIssue(issues: readonly CatalogIssue[]): boolean {
  return issues.some((issue) => issue.severity === 'error')
}

export function countIssues(issues: readonly CatalogIssue[]): { errors: number; warnings: number } {
  return {
    errors: issues.filter((issue) => issue.severity === 'error').length,
    warnings: issues.filter((issue) => issue.severity === 'warn').length,
  }
}

export function issueKey(issue: CatalogIssue, index: number): string {
  return `${issue.code}-${issue.tagId ?? issue.deviceId ?? ''}-${issue.field ?? ''}-${index}`
}

export function saveSummary(catalog: CatalogDraft, diff: CatalogDiff): string {
  const tagChanges = diff.addedTags.length + diff.modifiedTags.length + diff.removedTags.length
  const deviceChanges = diff.addedDevices.length + diff.modifiedDevices.length + diff.removedDevices.length
  return `将保存 ${catalog.tags.length} 条信号、${catalog.devices.length} 个设备；` +
    `信号新增 ${diff.addedTags.length} / 修改 ${diff.modifiedTags.length} / 删除 ${diff.removedTags.length}，` +
    `设备变更 ${deviceChanges} 个（共 ${tagChanges} 条信号变更）。`
}

export function catalogIssueText(issue: CatalogIssue): string {
  const scope = issue.tagId ? `[${issue.tagId}] ` : issue.deviceId ? `[${issue.deviceId}] ` : ''
  return `${scope}${issue.message}`
}
