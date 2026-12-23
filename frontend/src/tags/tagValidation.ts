import type { DiagnosticItem, ScreenJson, TagSourceMeta } from '../contracts'
import { classifyS7Address, isValidS7Cpu, parseS7Address, parseS7StringLengthFromSpec, s7HostError } from './tagAddress'
import { adsPathKey, isBlankTagId, trimBlankText, type CatalogDraft, type CatalogDiff, type EditableDevice, type EditableTag } from './tagDraft'
import { adsTypeMismatchMessage, mapAdsRawTypeToHmi } from './tagType'
import { describeModbusOverlap, findModbusOverlaps, modbusAddressProblems } from './modbusMapping'
import { adsNetIdError, validateWritePolicy } from './tagForm'
import { validateDerivedCatalog } from './import/values'

export interface CatalogIssue {
  severity: 'error' | 'warn'
  code: string
  message: string
  tagId?: string
  deviceId?: string
  field?: string
  technical?: string
}

const DATA_TYPES = new Set(['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64', 'string'])
const ACCESS = new Set(['ro', 'rw', 'wo'])
const PRIORITIES = new Set(['low', 'medium', 'high', 'critical'])
const HISTORY_MODES = new Set(['cov', 'interval'])
const PROTOCOLS = new Set(['simulator', 's7', 'modbus-tcp', 'modbus-rtu', 'beckhoff-ads'])
const TWINCAT_ORIGINS = new Set<TagSourceMeta['origin']>(['tmc', 'tpy', 'xml', 'source', 'ads-online'])

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 比较 PLC 声明时保留位串语义和有效长度，不能只看 HMI 类型。 */
export function adsTypeKey(rawType: string, stringLength?: number | null): string | undefined {
  const mapping = mapAdsRawTypeToHmi(rawType)
  if (!mapping.ok) return undefined
  if (mapping.dataType !== 'string') return stringLength == null ? mapping.normalizedRawType : undefined
  const length = stringLength ?? mapping.stringLength
  if (length === undefined || !Number.isInteger(length) || length < 1 || length > 65535 ||
      (mapping.normalizedRawType !== 'STRING' && length !== mapping.stringLength)) return undefined
  return `STRING(${length})`
}

function sourceMetaError(tag: EditableTag): string | undefined {
  const meta = tag.sourceMeta
  if (meta === undefined) return
  if (!meta || !TWINCAT_ORIGINS.has(meta.origin) ||
      typeof meta.symbolPath !== 'string' || isBlankTagId(meta.symbolPath) ||
      typeof meta.rawType !== 'string' || isBlankTagId(meta.rawType)) {
    return '请核对 TwinCAT 来源、完整变量路径和原始类型。'
  }
  if ((meta.status !== undefined && meta.status !== 'active' && meta.status !== 'missing') ||
      (meta.symbolVersion !== undefined && (!Number.isInteger(meta.symbolVersion) || meta.symbolVersion < 0 || meta.symbolVersion > 4294967295)) ||
      [meta.plcProject, meta.rawComment, meta.arrayBounds].some(value => value !== undefined && typeof value !== 'string') ||
      (meta.syncedAt !== undefined && (typeof meta.syncedAt !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(meta.syncedAt) ||
        !Number.isFinite(Date.parse(meta.syncedAt))))) {
    return 'TwinCAT 来源信息格式有误，请重新核对。'
  }
  const ads = tag.address?.ads
  const type = mapAdsRawTypeToHmi(meta.rawType)
  if (!type.ok || type.dataType !== tag.dataType || (ads && (
    typeof ads.symbolPath !== 'string' || adsPathKey(meta.symbolPath) !== adsPathKey(ads.symbolPath) ||
    adsTypeKey(meta.rawType) !== adsTypeKey(ads.rawType, ads.stringLength)
  ))) return 'TwinCAT 来源与当前变量路径或类型不一致，请重新核对。'
}

function checkTag(
  tag: EditableTag,
  devices: ReadonlyMap<string, EditableDevice>,
  tags: ReadonlyMap<string, EditableTag>,
  issues: CatalogIssue[],
): void {
  const where = tag.id ? `变量 ${tag.id}` : '变量'
  if (!tag.id || !trimBlankText(tag.id)) {
    issues.push({ severity: 'error', code: 'TAG_ID', message: `${where}：编号不能为空或只包含空白字符。`, tagId: tag.id, field: 'id' })
  }
  if (!tag.name || !trimBlankText(tag.name)) {
    issues.push({ severity: 'error', code: 'TAG_NAME', message: `${where}：名称不能为空。`, tagId: tag.id, field: 'name' })
  }
  if (!DATA_TYPES.has(tag.dataType)) {
    issues.push({ severity: 'error', code: 'TAG_TYPE', message: `${where}：数据类型 ${String(tag.dataType)} 不受支持。`, tagId: tag.id, field: 'dataType' })
  }
  if (!ACCESS.has(tag.access)) {
    issues.push({ severity: 'error', code: 'TAG_ACCESS', message: `${where}：读写权限 ${String(tag.access)} 不受支持。`, tagId: tag.id, field: 'access' })
  }
  if (!tag.deviceId) {
    issues.push({ severity: 'error', code: 'TAG_DEVICE', message: `${where}：必须选择数据源。`, tagId: tag.id, field: 'deviceId' })
  } else if (!devices.has(tag.deviceId)) {
    issues.push({ severity: 'error', code: 'TAG_DEVICE_MISSING', message: `${where}：数据源 ${tag.deviceId} 不存在，请先在数据源页建立。`, tagId: tag.id, field: 'deviceId' })
  }

  const value = tag.initialValue
  if (value !== undefined && value !== null) {
    if (tag.dataType === 'bool' && typeof value !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：开关量初始值必须是 true / false。`, tagId: tag.id, field: 'initialValue' })
    } else if (tag.dataType === 'string' && typeof value !== 'string') {
      issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：字符串变量初始值必须是文本。`, tagId: tag.id, field: 'initialValue' })
    } else if (tag.dataType !== 'bool' && tag.dataType !== 'string') {
      if (!finite(value)) {
        issues.push({ severity: 'error', code: 'TAG_INITIAL_TYPE', message: `${where}：数值变量初始值必须是有效数字。`, tagId: tag.id, field: 'initialValue' })
      } else if (tag.dataType.startsWith('int') || tag.dataType.startsWith('uint')) {
        if (!Number.isInteger(value)) {
          issues.push({ severity: 'error', code: 'TAG_INITIAL_INTEGER', message: `${where}：整数类型的初始值不能带小数。`, tagId: tag.id, field: 'initialValue' })
        } else if (tag.dataType.startsWith('uint') && value < 0) {
          issues.push({ severity: 'error', code: 'TAG_INITIAL_RANGE', message: `${where}：无符号整数初始值不能为负数。`, tagId: tag.id, field: 'initialValue' })
        }
      }
    }
  }

  const device = devices.get(tag.deviceId)
  const s7Addr = tag.address?.s7
  if (device?.protocol === 's7' && (!tag.derived || tag.derived.combineWithSource === true || tag.address !== undefined)) {
    if (!s7Addr || !s7Addr.spec?.trim()) {
      issues.push({ severity: 'error', code: 'HMI011', message: `${where}：缺少 S7 地址。`, tagId: tag.id, field: 'address.s7' })
    } else {
      const parsedS7 = parseS7Address(s7Addr, tag.dataType)
      if (!parsedS7.ok) {
        const fieldMap = {
          spec: 'address.s7',
          stringLength: 'address.s7.stringLength',
          scale: 'address.s7.scale',
          bias: 'address.s7.bias',
        } as const
        const primaryField = fieldMap[parsedS7.field]
        issues.push({ severity: 'error', code: 'HMI011', message: `${where}：${parsedS7.message}`, tagId: tag.id, field: primaryField })
        if (primaryField !== 'address.s7.scale' && s7Addr.scale !== undefined && (!finite(s7Addr.scale) || s7Addr.scale === 0)) {
          issues.push({ severity: 'error', code: 'HMI011', message: `${where}：S7 比例必须为非零有限数字。`, tagId: tag.id, field: 'address.s7.scale' })
        }
        if (primaryField !== 'address.s7.bias' && s7Addr.bias !== undefined && !finite(s7Addr.bias)) {
          issues.push({ severity: 'error', code: 'HMI011', message: `${where}：S7 偏置必须为有限数字。`, tagId: tag.id, field: 'address.s7.bias' })
        }
      } else if (parsedS7.mapping.area === 'I' && (tag.access === 'rw' || tag.access === 'wo')) {
        issues.push({ severity: 'error', code: 'HMI011', message: `${where}：S7 过程输入区只能读取。`, tagId: tag.id, field: 'access' })
      }
    }
  } else if (s7Addr) {
    const s7 = s7Addr.spec
    if (s7) {
      const classification = classifyS7Address(s7)
      if (classification.kind === 'invalid') {
        issues.push({ severity: 'error', code: 'TAG_S7_ADDRESS', message: `${where}：${classification.message}`, tagId: tag.id, field: 'address.s7' })
      } else if (classification.kind === 'symbolic') {
        issues.push({ severity: 'warn', code: 'TAG_S7_SYMBOLIC', message: `${where}：${classification.message}`, tagId: tag.id, field: 'address.s7' })
      }
    }
    if (s7Addr.stringLength !== undefined) {
      if (!Number.isInteger(s7Addr.stringLength) || s7Addr.stringLength < 1 || s7Addr.stringLength > 254) {
        issues.push({ severity: 'error', code: 'TAG_S7_STRING_LENGTH', message: `${where}：S7 字符串长度需为 1–254 之间的整数。`, tagId: tag.id, field: 'address.s7.stringLength' })
      } else if (tag.dataType !== 'string') {
        issues.push({ severity: 'error', code: 'TAG_S7_STRING_LENGTH', message: `${where}：S7 字符串长度仅可用于字符串（string）类型。`, tagId: tag.id, field: 'address.s7.stringLength' })
      } else if (s7) {
        const inlineLen = parseS7StringLengthFromSpec(s7)
        if (inlineLen !== null && inlineLen !== s7Addr.stringLength) {
          issues.push({ severity: 'error', code: 'TAG_S7_STRING_LENGTH', message: `${where}：S7 字符串长度 ${s7Addr.stringLength} 与地址中的长度 ${inlineLen} 冲突。`, tagId: tag.id, field: 'address.s7.stringLength' })
        }
      }
    }
    if (s7Addr.scale !== undefined && (!finite(s7Addr.scale) || s7Addr.scale === 0)) {
      issues.push({ severity: 'error', code: 'TAG_S7_SCALE', message: `${where}：S7 比例必须为非零有限数字。`, tagId: tag.id, field: 'address.s7.scale' })
    }
    if (s7Addr.bias !== undefined && !finite(s7Addr.bias)) {
      issues.push({ severity: 'error', code: 'TAG_S7_BIAS', message: `${where}：S7 偏置必须为有限数字。`, tagId: tag.id, field: 'address.s7.bias' })
    }
    if ((tag.dataType === 'bool' || tag.dataType === 'string') && s7Addr.scale !== undefined && s7Addr.scale !== 1) {
      issues.push({ severity: 'error', code: 'TAG_S7_SCALE', message: `${where}：布尔和字符串信号只能使用默认比例（1）和偏置（0）。`, tagId: tag.id, field: 'address.s7.scale' })
    }
    if ((tag.dataType === 'bool' || tag.dataType === 'string') && s7Addr.bias !== undefined && s7Addr.bias !== 0) {
      issues.push({ severity: 'error', code: 'TAG_S7_BIAS', message: `${where}：布尔和字符串信号只能使用默认比例（1）和偏置（0）。`, tagId: tag.id, field: 'address.s7.bias' })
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
      bitOffset: 'TAG_MODBUS_BIT_OFFSET',
      dataType: 'TAG_MODBUS_DATA_TYPE',
    }
    // 与后端校验一致：只做结构/区域/跨度错误，读取建议留给详情和导入预览。
    for (const problem of modbusAddressProblems({
      address: modbus,
      dataType: tag.dataType,
      access: tag.access,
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
      issues.push({ severity: 'warn', code: 'TAG_MODBUS_READONLY_WRITE', message: `${where}：只读变量配置了写入功能码，保存后仍不会下发写入。`, tagId: tag.id, field: 'address.modbus.writeFunc' })
    }
  }

  const ads = tag.address?.ads
  const metaError = sourceMetaError(tag)
  if (metaError) {
    issues.push({ severity: 'error', code: 'TAG_SOURCE_META', message: `${where}：${metaError}`, tagId: tag.id, field: 'sourceMeta' })
  }
  if (device?.protocol === 'beckhoff-ads') {
    if (!ads && (!tag.derived || tag.derived.combineWithSource === true)) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：属于倍福 ADS 数据源的变量必须配置 ADS 地址（变量路径与原始类型）。`,
        tagId: tag.id,
        field: 'address.ads',
      })
    }
    if (tag.address?.modbus) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：属于倍福 ADS 数据源的变量禁止同时挂载 Modbus 地址，避免混淆主通道。`,
        tagId: tag.id,
        field: 'address.modbus',
      })
    }
  }
  if (ads) {
    const symbolPath = typeof ads.symbolPath === 'string' ? ads.symbolPath : ''
    if (!symbolPath || isBlankTagId(symbolPath)) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：ADS 变量路径 不能为空或只包含空白字符。`,
        tagId: tag.id,
        field: 'address.ads.symbolPath',
      })
    }

    const rawMapping = mapAdsRawTypeToHmi(typeof ads.rawType === 'string' ? ads.rawType : '')
    if (!rawMapping.ok) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：${rawMapping.reason}`,
        tagId: tag.id,
        field: 'address.ads.rawType',
      })
    } else if (rawMapping.dataType !== tag.dataType) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：${adsTypeMismatchMessage(rawMapping, tag.dataType)}`,
        tagId: tag.id,
        field: 'address.ads.rawType',
      })
    }

    for (const field of ['sourceIndexGroup', 'sourceIndexOffset'] as const) {
      const item = ads[field]
      if (item !== undefined && !(typeof item === 'number' && Number.isInteger(item) && item >= 0 && item <= 4294967295)) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `${where}：ADS ${field === 'sourceIndexGroup' ? '源索引组' : '源索引偏移'}须为 0–4294967295 之间的整数。`,
          tagId: tag.id,
          field: `address.ads.${field}`,
        })
      }
    }

    if (ads.stringLength !== undefined) {
      const normalizedRawType = typeof ads.rawType === 'string' ? trimBlankText(ads.rawType).toUpperCase() : ''
      if (!Number.isInteger(ads.stringLength) || ads.stringLength < 1 || ads.stringLength > 65535) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `${where}：ADS 字符串长度 需为 1–65535 之间的整数。`,
          tagId: tag.id,
          field: 'address.ads.stringLength',
        })
      } else if ((!rawMapping.ok || rawMapping.dataType !== 'string') && !normalizedRawType.startsWith('STRING(')) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `${where}：ADS 字符串长度 仅可用于 STRING 类型。`,
          tagId: tag.id,
          field: 'address.ads.stringLength',
        })
      } else if (rawMapping.ok && rawMapping.dataType === 'string') {
        const explicit = /^STRING\((\d+)\)$/.exec(rawMapping.normalizedRawType)
        if (explicit && Number(explicit[1]) !== ads.stringLength) {
          issues.push({
            severity: 'error',
            code: 'HMI011',
            message: `${where}：ADS 字符串长度 ${ads.stringLength} 与原始类型 ${rawMapping.normalizedRawType} 的长度 ${explicit[1]} 冲突。`,
            tagId: tag.id,
            field: 'address.ads.stringLength',
          })
        }
      }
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
      issues.push({ severity: 'error', code: 'TAG_ALARM_DELAY', message: `${where}：报警条件持续时间（秒）不能为负数。`, tagId: tag.id, field: 'alarm.delaySec' })
    }
    if (alarm.priority !== undefined && !PRIORITIES.has(alarm.priority)) {
      issues.push({ severity: 'error', code: 'TAG_ALARM_PRIORITY', message: `${where}：报警优先级 ${String(alarm.priority)} 无效。`, tagId: tag.id, field: 'alarm.priority' })
    }
    if (alarm.onState !== undefined && alarm.onState !== null && typeof alarm.onState !== 'boolean') {
      issues.push({ severity: 'error', code: 'TAG_ALARM_ON_STATE', message: `${where}：开关量报警动作值必须是 true / false。`, tagId: tag.id, field: 'alarm.onState' })
    }
    if (alarm.enabled && tag.dataType === 'string') {
      issues.push({ severity: 'warn', code: 'TAG_ALARM_STRING', message: `${where}：字符串变量不支持数值阈值报警。`, tagId: tag.id, field: 'alarm' })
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

  for (const problem of validateWritePolicy(tag, device, tags)) {
    issues.push({
      severity: 'error',
      code: problem.code,
      message: `${where}：${problem.message}`,
      tagId: tag.id,
      field: problem.field,
    })
  }
}

function checkDevice(
  device: EditableDevice,
  tags: ReadonlyMap<string, EditableTag>,
  issues: CatalogIssue[],
): void {
  const where = device.id ? `数据源 ${device.id}` : '数据源'
  if (!device.id || device.id !== device.id.trim()) {
    issues.push({ severity: 'error', code: 'DEVICE_ID', message: `${where}：编号不能为空，也不能包含首尾空格。`, deviceId: device.id, field: 'id' })
  }
  if (!PROTOCOLS.has(device.protocol)) {
    issues.push({ severity: 'error', code: 'DEVICE_PROTOCOL', message: `${where}：协议 ${String(device.protocol)} 不受支持。`, deviceId: device.id, field: 'protocol' })
  }
  if (device.pollIntervalMs !== undefined) {
    if (!Number.isInteger(device.pollIntervalMs) || device.pollIntervalMs < 1) {
      issues.push({ severity: 'error', code: 'DEVICE_POLL', message: `${where}：读取间隔必须是大于 0 的整数（毫秒）。`, deviceId: device.id, field: 'pollIntervalMs' })
    } else if (device.pollIntervalMs < 50) {
      issues.push({ severity: 'warn', code: 'DEVICE_POLL', message: `${where}：读取间隔低于 50 ms 可能给数据源带来压力。`, deviceId: device.id, field: 'pollIntervalMs' })
    }
  }
  if (device.protocol !== 'beckhoff-ads' && device.ads !== undefined) {
    issues.push({
      severity: 'error',
      code: 'HMI011',
      message: `${where}：协议 ${String(device.protocol)} 不能配置 ADS 参数。`,
      deviceId: device.id,
      field: 'ads',
    })
  }
  if (device.protocol === 's7') {
    if (!device.s7?.cpu?.trim()) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_CPU', message: `${where}：缺少 PLC 型号/CPU。`, deviceId: device.id, field: 's7.cpu' })
    } else if (!isValidS7Cpu(device.s7.cpu)) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_CPU', message: `${where}：不支持的 S7 型号「${device.s7.cpu}」。`, deviceId: device.id, field: 's7.cpu' })
    }
    const hostErr = s7HostError(device.s7?.host ?? '')
    if (hostErr) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_HOST', message: `${where}：${hostErr}`, deviceId: device.id, field: 's7.host' })
    }
    if (device.s7 && (!Number.isInteger(device.s7.rack) || device.s7.rack < 0 || device.s7.rack > 7 || !Number.isInteger(device.s7.slot) || device.s7.slot < 0 || device.s7.slot > 31)) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_SLOT', message: `${where}：机架号需为 0–7、槽号需为 0–31 的整数。`, deviceId: device.id, field: 's7' })
    }
    if (device.s7?.port !== undefined && (!Number.isInteger(device.s7.port) || device.s7.port < 1 || device.s7.port > 65535)) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_PORT', message: `${where}：S7 端口需在 1–65535 之间。`, deviceId: device.id, field: 's7.port' })
    }
    if (device.s7?.timeoutMs !== undefined && (!Number.isInteger(device.s7.timeoutMs) || device.s7.timeoutMs < 200 || device.s7.timeoutMs > 30000)) {
      issues.push({ severity: 'error', code: 'DEVICE_S7_TIMEOUT', message: `${where}：S7 超时时间需为 200–30000 之间的整数（毫秒）。`, deviceId: device.id, field: 's7.timeoutMs' })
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
  if (device.protocol === 'beckhoff-ads') {
    if (device.modbus !== undefined) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：倍福 ADS 数据源禁止同时配置 Modbus 参数。`,
        deviceId: device.id,
        field: 'modbus',
      })
    }
    if (device.s7 !== undefined) {
      issues.push({
        severity: 'error',
        code: 'HMI011',
        message: `${where}：倍福 ADS 数据源禁止同时配置 S7 参数。`,
        deviceId: device.id,
        field: 's7',
      })
    }
    const ads = device.ads
    const amsNetId = ads?.amsNetId
    const netIdError = adsNetIdError(typeof amsNetId === 'string' ? amsNetId : '')
    if (netIdError) {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_AMS_NET_ID',
        message: `${where}：${netIdError}`,
        deviceId: device.id,
        field: 'ads.amsNetId',
      })
    }
    if (ads?.adsPort === undefined || !Number.isInteger(ads.adsPort) || ads.adsPort < 1 || ads.adsPort > 65535) {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_PORT',
        message: `${where}：ADS 端口需在 1–65535 之间。`,
        deviceId: device.id,
        field: 'ads.adsPort',
      })
    }
    if (ads?.targetHost !== undefined && (typeof ads.targetHost !== 'string' || isBlankTagId(ads.targetHost))) {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_TARGET_HOST',
        message: `${where}：ADS 目标主机备注不能为空或只包含空白字符。`,
        deviceId: device.id,
        field: 'ads.targetHost',
      })
    }
    if (ads?.timeoutMs !== undefined && (!Number.isInteger(ads.timeoutMs) || ads.timeoutMs < 200 || ads.timeoutMs > 30000)) {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_TIMEOUT',
        message: `${where}：ADS 超时时间需为 200–30000 之间的整数（毫秒）。`,
        deviceId: device.id,
        field: 'ads.timeoutMs',
      })
    }
    if (ads?.readBatchSize !== undefined && (!Number.isInteger(ads.readBatchSize) || ads.readBatchSize < 1 || ads.readBatchSize > 1000)) {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_BATCH_SIZE',
        message: `${where}：ADS 每批变量数需为 1–1000 之间的整数。`,
        deviceId: device.id,
        field: 'ads.readBatchSize',
      })
    }
    if (ads?.excludeSystemVars !== undefined && typeof ads.excludeSystemVars !== 'boolean') {
      issues.push({
        severity: 'error',
        code: 'DEVICE_ADS_EXCLUDE_SYSTEM_VARS',
        message: `${where}：请重新选择是否隐藏系统变量。`,
        deviceId: device.id,
        field: 'ads.excludeSystemVars',
      })
    }
  }
  const heartbeatPrefix = device.protocol === 's7' ? 's7' : 'modbus'
  const heartbeat = device.protocol === 's7' ? device.s7?.heartbeat : device.modbus?.heartbeat
  if (heartbeat) {
    const tagId = typeof heartbeat.tagId === 'string' ? heartbeat.tagId : ''
    if (!tagId || isBlankTagId(tagId)) {
      issues.push({
        severity: 'error',
        code: 'HMI006',
        message: `数据源「${device.id}」的心跳变量编号不能为空。`,
        deviceId: device.id,
        field: `${heartbeatPrefix}.heartbeat.tagId`,
      })
    } else {
      const tag = tags.get(tagId)
      if (!tag) {
        issues.push({
          severity: 'error',
          code: 'HMI006',
          message: `数据源「${device.id}」引用的心跳变量「${tagId}」不存在。`,
          deviceId: device.id,
          field: `${heartbeatPrefix}.heartbeat.tagId`,
        })
      } else if (tag.deviceId !== device.id) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `心跳变量「${tag.id}」必须属于数据源「${device.id}」。`,
          deviceId: device.id,
          field: `${heartbeatPrefix}.heartbeat.tagId`,
        })
      } else if (tag.access !== 'ro' && tag.access !== 'rw') {
        issues.push({
          severity: 'error',
          code: 'HMI008',
          message: `数据源「${device.id}」需要读取心跳变量「${tag.id}」，请保留读权限。`,
          deviceId: device.id,
          field: `${heartbeatPrefix}.heartbeat.tagId`,
        })
      } else if (tag.derived) {
        issues.push({
          severity: 'error',
          code: 'HMI011',
          message: `数据源「${device.id}」的心跳变量「${tag.id}」必须使用设备原始读数，不能使用派生信号。`,
          deviceId: device.id,
          field: `${heartbeatPrefix}.heartbeat.tagId`,
        })
      }
    }
    if (typeof heartbeat.timeoutMs !== 'number' || !Number.isInteger(heartbeat.timeoutMs)
      || heartbeat.timeoutMs < 500 || heartbeat.timeoutMs > 300000) {
      issues.push({
        severity: 'error',
        code: 'HMI001',
        message: `数据源「${device.id}」的心跳超时时间需为 500–300000 之间的整数（毫秒）。`,
        deviceId: device.id,
        field: `${heartbeatPrefix}.heartbeat.timeoutMs`,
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
      issues.push({ severity: 'error', code: 'DEVICE_DUPLICATE', message: `数据源编号 ${device.id} 重复。`, deviceId: device.id, field: 'id' })
    }
    devices.set(device.id, device)
    checkDevice(device, tagsById, issues)
  }
  const tagIds = new Set<string>()
  for (const tag of catalog.tags) {
    if (tagIds.has(tag.id)) {
      issues.push({ severity: 'error', code: 'TAG_DUPLICATE', message: `变量编号 ${tag.id} 重复；编号区分大小写，但同一编号只能出现一次。`, tagId: tag.id, field: 'id' })
    }
    tagIds.add(tag.id)
    checkTag(tag, devices, tagsById, issues)
  }
  const adsSymbols = new Map<string, EditableTag>()
  for (const tag of catalog.tags) {
    const ads = tag.address?.ads
    if (!ads) continue
    const symbolPath = typeof ads.symbolPath === 'string' ? ads.symbolPath : ''
    if (!symbolPath || isBlankTagId(symbolPath)) continue
    const normalized = adsPathKey(symbolPath)
    const key = `${tag.deviceId}\u0000${normalized}`
    const first = adsSymbols.get(key)
    if (first && first.id !== tag.id) {
      const firstPath = typeof first.address?.ads?.symbolPath === 'string'
        ? trimBlankText(first.address.ads.symbolPath)
        : trimBlankText(symbolPath)
      issues.push({
        severity: 'warn',
        code: 'HMI013',
        message: `重复变量路径：数据源「${tag.deviceId}」下变量「${first.id}」与「${tag.id}」重复绑定 ADS 符号路径「${firstPath}」（忽略首尾空格与大小写比较）。`,
        tagId: tag.id,
        field: 'address.ads.symbolPath',
      })
    } else {
      adsSymbols.set(key, tag)
    }
  }
  for (const overlap of findModbusOverlaps(catalog.tags, catalog.devices)) {
    issues.push({
      severity: 'warn',
      code: 'HMI013',
      message: describeModbusOverlap(overlap),
      tagId: overlap.secondId,
      field: overlap.bitOffset !== undefined ? 'address.modbus.bitOffset' : 'address.modbus.offset',
    })
  }
  const s7Entries: { endpoint: string; area: string; start: number; end: number; tag: EditableTag }[] = []
  for (const tag of catalog.tags) {
    const dev = devices.get(tag.deviceId)
    if (dev?.protocol !== 's7' || !dev.s7 || !tag.address?.s7) continue
    const parsed = parseS7Address(tag.address.s7, tag.dataType)
    if (!parsed.ok) continue
    const endpoint = `${dev.s7.host}:${dev.s7.port ?? 102}:r${dev.s7.rack}:s${dev.s7.slot}`
    s7Entries.push({
      endpoint,
      area: parsed.mapping.area,
      start: parsed.mapping.bitOffset,
      end: parsed.mapping.bitOffset + parsed.mapping.bitWidth,
      tag,
    })
  }
  for (let i = 0; i < s7Entries.length; i++) {
    const first = s7Entries[i]
    for (let j = i + 1; j < s7Entries.length; j++) {
      const second = s7Entries[j]
      if (first.endpoint !== second.endpoint || first.area !== second.area) continue
      if (first.start >= second.end || second.start >= first.end) continue
      const writable = first.tag.access !== 'ro' || second.tag.access !== 'ro'
      issues.push({
        severity: writable ? 'error' : 'warn',
        code: writable ? 'HMI_WRITE_ALIAS' : 'HMI013',
        message: writable
          ? `信号「${first.tag.id}」与「${second.tag.id}」的 S7 物理地址重叠（${first.area}），且含写权限，禁止写入。`
          : `信号「${first.tag.id}」与「${second.tag.id}」的 S7 物理地址存在重叠（${first.area}），请核对地址偏移与数据类型。`,
        tagId: second.tag.id,
        field: 'address.s7',
      })
    }
  }
  for (const derivedIssue of validateDerivedCatalog(catalog.tags)) {
    issues.push({
      severity: 'error',
      code: 'HMI015',
      message: derivedIssue.message,
      tagId: derivedIssue.tagId,
      field: derivedIssue.field,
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
        message: `当前画面「${screen.title}」的控件 ${node.id}（${node.widgetId}）仍绑定不存在的变量 ${tagId}（${slotKey}）。`,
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
    message: item.message.replaceAll('设备', '数据源'),
    technical: [item.code, item.file, item.path].filter(Boolean).join(' · '),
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
  return `将保存 ${catalog.tags.length} 个变量、${catalog.devices.length} 个数据源；` +
    `变量新增 ${diff.addedTags.length} / 修改 ${diff.modifiedTags.length} / 删除 ${diff.removedTags.length}，` +
    `数据源变更 ${deviceChanges} 个（共 ${tagChanges} 个变量变更）。`
}

export function catalogIssueText(issue: CatalogIssue): string {
  const scope = issue.tagId ? `[${issue.tagId}] ` : issue.deviceId ? `[${issue.deviceId}] ` : ''
  return `${scope}${issue.message}`
}
