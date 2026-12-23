import type { AdsAddress, AdsTestRequest, S7Address, TagAccess, TagDataType, TagQuality, TagValue } from '../contracts'
import {
  classifyS7Address, isValidS7Cpu, parseInteger, parseModbusOffset, parseOptionalNumber, parseS7Address,
  parseS7StringLengthFromSpec, s7HostError,
} from './tagAddress'
import type {
  EditableDevice, EditableTag, ModbusArea, ModbusAddress, ModbusByteOrder, ModbusRawType,
  ModbusWriteFunc, TagPatch, WriteRole,
} from './tagDraft'
import { applyTagPatch, canonicalJson, deviceDefaults, isBlankTagId, switchDeviceProtocol, trimBlankText } from './tagDraft'
import { isRegisterArea, modbusAddressProblems, registerWidth } from './modbusMapping'
import { adsTypeMismatchMessage, mapAdsRawTypeToHmi } from './tagType'

export interface FormIssue {
  field: string
  message: string
  code?: string
}

export interface TagFormState {
  name: string
  group: string
  deviceId: string
  dataType: TagDataType
  access: TagAccess
  unit: string
  format: string
  initialQuality: '' | TagQuality
  initialValue: string
  initialValueCleared: boolean
  s7: string
  s7StringLength: string
  s7Scale: string
  s7Bias: string
  modbusArea: '' | ModbusArea
  modbusOffset: string
  modbusBitOffset: string
  modbusRawType: '' | ModbusRawType
  modbusByteOrder: '' | ModbusByteOrder
  modbusScale: string
  modbusBias: string
  modbusWriteFunc: '' | ModbusWriteFunc
  adsSymbolPath: string
  adsRawType: string
  adsStringLength: string
  adsSourceIndexGroup: string
  adsSourceIndexOffset: string
  alarmConfigured: boolean
  alarmEnabled: boolean
  alarmHh: string
  alarmH: string
  alarmL: string
  alarmLl: string
  alarmOnState: '' | 'true' | 'false'
  alarmDeadband: string
  alarmDelaySec: string
  alarmPriority: '' | 'low' | 'medium' | 'high' | 'critical'
  alarmSound: string
  historyConfigured: boolean
  historyEnabled: boolean
  historyMode: 'cov' | 'interval'
  historyIntervalSec: string
  historyDeadband: string
  historyRetentionDays: string
  allowWrite: boolean
  writeLimitMin: string
  writeLimitMax: string
  writeLimitStep: string
  minWriteRole: WriteRole
  /** 精确编号数组：避免含首尾空格、逗号或分号的编号在 join/parse 时被误截。 */
  permissives: string[]
  interlocks: string[]
  interlocksText: string
}

function text(value: string | number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value)
}

function initialValueText(value: TagValue | undefined): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}

export function tagFormFromTag(tag: EditableTag): TagFormState {
  const interlocks = tag.interlocks ? [...tag.interlocks] : []
  return {
    name: tag.name,
    group: tag.group ?? '',
    deviceId: tag.deviceId,
    dataType: tag.dataType,
    access: tag.access,
    unit: tag.unit ?? '',
    format: tag.format ?? '',
    initialQuality: tag.initialQuality ?? '',
    initialValue: initialValueText(tag.initialValue),
    initialValueCleared: tag.initialValue === null,
    s7: tag.address?.s7?.spec ?? '',
    s7StringLength: text(tag.address?.s7?.stringLength),
    s7Scale: text(tag.address?.s7?.scale),
    s7Bias: text(tag.address?.s7?.bias),
    modbusArea: tag.address?.modbus?.area ?? '',
    modbusOffset: text(tag.address?.modbus?.offset),
    modbusBitOffset: text(tag.address?.modbus?.bitOffset),
    modbusRawType: tag.address?.modbus?.rawType ?? '',
    modbusByteOrder: tag.address?.modbus?.byteOrder ?? '',
    modbusScale: text(tag.address?.modbus?.scale),
    modbusBias: text(tag.address?.modbus?.bias),
    modbusWriteFunc: tag.address?.modbus?.writeFunc ?? '',
    adsSymbolPath: tag.address?.ads?.symbolPath ?? '',
    adsRawType: tag.address?.ads?.rawType ?? '',
    adsStringLength: text(tag.address?.ads?.stringLength),
    adsSourceIndexGroup: text(tag.address?.ads?.sourceIndexGroup),
    adsSourceIndexOffset: text(tag.address?.ads?.sourceIndexOffset),
    alarmConfigured: tag.alarm !== undefined,
    alarmEnabled: tag.alarm?.enabled ?? false,
    alarmHh: text(tag.alarm?.hh),
    alarmH: text(tag.alarm?.h),
    alarmL: text(tag.alarm?.l),
    alarmLl: text(tag.alarm?.ll),
    alarmOnState: tag.alarm?.onState === true ? 'true' : tag.alarm?.onState === false ? 'false' : '',
    alarmDeadband: text(tag.alarm?.deadband),
    alarmDelaySec: text(tag.alarm?.delaySec),
    alarmPriority: tag.alarm?.priority ?? '',
    alarmSound: tag.alarm?.sound ?? '',
    historyConfigured: tag.history !== undefined,
    historyEnabled: tag.history?.enabled ?? false,
    historyMode: tag.history?.mode ?? 'cov',
    historyIntervalSec: text(tag.history?.intervalSec),
    historyDeadband: text(tag.history?.deadband),
    historyRetentionDays: text(tag.history?.retentionDays),
    allowWrite: tag.allowWrite === true,
    writeLimitMin: text(tag.writeLimits?.min),
    writeLimitMax: text(tag.writeLimits?.max),
    writeLimitStep: text(tag.writeLimits?.step),
    minWriteRole: tag.minWriteRole ?? 'operator',
    permissives: tag.permissives ? [...tag.permissives] : [],
    interlocks,
    interlocksText: interlocks.join(', '),
  }
}

const WRITE_LIMIT_KEYS = ['min', 'max', 'step'] as const
type WriteLimitKey = (typeof WRITE_LIMIT_KEYS)[number]
const WRITE_LIMIT_LABELS: Record<WriteLimitKey, string> = {
  min: '最小值',
  max: '最大值',
  step: '步长',
}

/** 联锁点位输入：逗号（中英文）/分号/换行分隔，保序去重并忽略空白项。 */
export function parseInterlockIds(text: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const part of text.split(/[\r\n,，;；]+/)) {
    const id = trimBlankText(part)
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/** 可作为联锁点位的候选信号：非自身、布尔类型、可读（非只写）且编号非空。 */
export function isInterlockCandidate(candidate: EditableTag, targetTagId: string): boolean {
  return candidate.id !== targetTagId
    && candidate.dataType === 'bool'
    && candidate.access !== 'wo'
    && !isBlankTagId(candidate.id)
}

/** 许可条件只接受当前工程内其它只读布尔信号。 */
export function isPermissiveCandidate(candidate: EditableTag, targetTagId: string): boolean {
  return candidate.id !== targetTagId
    && candidate.dataType === 'bool'
    && candidate.access === 'ro'
    && !isBlankTagId(candidate.id)
}

/**
 * 表单中的精确联锁编号：文本未改动时直接使用保存的数组，避免 `join(', ')` 后再解析把
 * 含首尾空格、逗号或分号的编号截断；手工改写文本时沿用既有分隔解析规则。
 */
export function formInterlocks(form: Pick<TagFormState, 'interlocks' | 'interlocksText'>): string[] {
  return form.interlocksText === form.interlocks.join(', ')
    ? [...form.interlocks]
    : parseInterlockIds(form.interlocksText)
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export type WritePolicyTag = Pick<
  EditableTag,
  'id' | 'dataType' | 'access' | 'deviceId' | 'allowWrite' | 'writeLimits' | 'minWriteRole' | 'permissives'
  | 'interlocks' | 'address' | 'derived'
>

export interface WritePolicyIssue extends FormIssue {
  code: string
}

export type TagCollection = readonly EditableTag[] | ReadonlyMap<string, EditableTag>

function lookupTag(tags: TagCollection | undefined, id: string): { found: boolean; tag?: EditableTag } {
  if (!tags) return { found: false }
  if (Array.isArray(tags)) {
    const tag = tags.find((item) => item.id === id)
    return tag ? { found: true, tag } : { found: false }
  }
  const map = tags as ReadonlyMap<string, EditableTag>
  return map.has(id) ? { found: true, tag: map.get(id) } : { found: false }
}

function writeLimitsValid(limits: EditableTag['writeLimits'] | undefined): boolean {
  if (!limits) return false
  if (!WRITE_LIMIT_KEYS.some((key) => limits[key] !== undefined)) return false
  for (const key of WRITE_LIMIT_KEYS) {
    const value = limits[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return false
  }
  const { min, max, step } = limits
  if (min !== undefined && max !== undefined && min > max) return false
  if (step !== undefined && !(step > 0)) return false
  return true
}

/**
 * 与后端 `Diagnostics.HasLiveWritePolicy` 对齐的受控写入条件检查。
 * 统一以读写权限（rw/wo）作为可写前提；数值类型须给出有效 min/max；
 * Modbus TCP 还须具备与区域和宽度相符的写功能码，且禁止寄存器按位解析点位写入。
 */
export function hasLiveWritePolicy(
  device: Pick<EditableDevice, 'protocol'>,
  tag: WritePolicyTag,
): boolean {
  if (tag.derived) return false
  if (tag.access !== 'rw' && tag.access !== 'wo') return false
  // 含寄存器位偏移的信号共享同一寄存器字，禁止写入以避免读-改-写竞争。
  if (tag.address?.modbus?.bitOffset !== undefined) return false
  if (tag.dataType !== 'bool' && tag.dataType !== 'string') {
    const limits = tag.writeLimits
    if (!limits || !writeLimitsValid(limits) || limits.min === undefined || limits.max === undefined) return false
  }
  if (device.protocol === 's7') {
    const s7 = tag.address?.s7
    if (!s7) return false
    const parsed = parseS7Address(s7, tag.dataType)
    return parsed.ok && parsed.mapping.area !== 'I'
  }
  if (device.protocol !== 'modbus-tcp') return true
  const modbus = tag.address?.modbus
  if (!modbus) return false
  if (modbus.area === 'coil') return modbus.writeFunc === 'fc05'
  if (modbus.area === 'holdingRegister') {
    const width = registerWidth(modbus.rawType ?? tag.dataType)
    if (modbus.writeFunc === 'fc06') return width === 1
    if (modbus.writeFunc === 'fc16') return width > 0
  }
  return false
}

const WRITE_ROLES = new Set<WriteRole>(['operator', 'engineer', 'admin'])

/**
 * 受控写入策略校验（Diagnostics.cs 第 120–160 / 230–250 行前端镜像）：
 * writeLimits 结构/数值、最低操作角色、许可条件与联锁引用约束。
 */
export function validateWritePolicy(
  tag: WritePolicyTag,
  device?: Pick<EditableDevice, 'protocol'> | null,
  tags?: TagCollection,
): WritePolicyIssue[] {
  const issues: WritePolicyIssue[] = []
  const limits = tag.writeLimits
  if (limits !== undefined && limits !== null) {
    const numeric = tag.dataType !== 'bool' && tag.dataType !== 'string'
    const present = WRITE_LIMIT_KEYS.some((key) => limits[key] !== undefined)
    if (!numeric || !present) {
      issues.push({
        field: 'writeLimits',
        code: 'HMI001',
        message: '仅数值信号可以设置写入范围。最小值不得大于最大值，步长必须为正数。',
      })
    } else {
      for (const key of WRITE_LIMIT_KEYS) {
        const value = limits[key]
        if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
          issues.push({
            field: `writeLimits.${key}`,
            code: 'HMI001',
            message: `写入范围${WRITE_LIMIT_LABELS[key]}必须为有限数字。`,
          })
        }
      }
      const { min, max, step } = limits
      if (typeof min === 'number' && Number.isFinite(min) &&
          typeof max === 'number' && Number.isFinite(max) && min > max) {
        issues.push({
          field: 'writeLimits.min',
          code: 'HMI001',
          message: '写入范围最小值不得大于最大值。',
        })
      }
      if (typeof step === 'number' && Number.isFinite(step) && step <= 0) {
        issues.push({
          field: 'writeLimits.step',
          code: 'HMI001',
          message: '写入步长必须为正数。',
        })
      }
    }
  }

  if (tag.address?.modbus?.bitOffset !== undefined) {
    if (tag.access === 'wo') {
      issues.push({
        field: 'access',
        code: 'HMI011',
        message: `信号「${tag.id}」含寄存器位偏移（bitOffset），必须可读，不能设为只写（wo）。`,
      })
    } else if (tag.access === 'rw') {
      issues.push({
        field: 'access',
        code: 'HMI_WRITE_POLICY',
        message: `信号「${tag.id}」为寄存器按位解析点位，禁止设为可写权限。`,
      })
    }
  }

  if (tag.minWriteRole !== undefined && !WRITE_ROLES.has(tag.minWriteRole)) {
    issues.push({
      field: 'minWriteRole',
      code: 'HMI_WRITE_POLICY',
      message: '最低操作角色无效，只能是操作员、工程师或管理员。',
    })
  }

  if (tag.interlocks !== undefined && tag.interlocks !== null) {
    for (let index = 0; index < tag.interlocks.length; index++) {
      const id = tag.interlocks[index]
      const field = `interlocks.${index}`
      if (typeof id !== 'string' || isBlankTagId(id)) {
        issues.push({ field, code: 'HMI006', message: `找不到联锁信号「${String(id)}」。` })
        continue
      }
      if (id === tag.id) {
        issues.push({
          field,
          code: 'HMI_INTERLOCK_TARGET',
          message: `信号「${tag.id}」不能用自身或同一物理地址作为联锁。`,
        })
        continue
      }
      if (tags === undefined) continue
      const gate = lookupTag(tags, id)
      if (!gate.found) {
        issues.push({ field, code: 'HMI006', message: `找不到联锁信号「${id}」。` })
      } else if (gate.tag && (gate.tag.dataType !== 'bool' || gate.tag.access === 'wo')) {
        issues.push({ field, code: 'HMI008', message: `联锁信号「${id}」必须是可读取的布尔信号。` })
      }
    }
  }

  if (tag.permissives !== undefined && tag.permissives !== null) {
    if (!Array.isArray(tag.permissives)) {
      issues.push({
        field: 'permissives',
        code: 'HMI_WRITE_POLICY',
        message: '许可条件必须是信号编号列表。',
      })
    } else {
      const interlockIds = new Set(tag.interlocks ?? [])
      for (let index = 0; index < tag.permissives.length; index++) {
        const id = tag.permissives[index]
        const field = `permissives.${index}`
        if (typeof id !== 'string' || isBlankTagId(id)) {
          issues.push({ field, code: 'HMI006', message: `找不到许可条件「${String(id)}」。` })
          continue
        }
        if (id === tag.id) {
          issues.push({
            field,
            code: 'HMI_PERMISSIVE_TARGET',
            message: `信号「${tag.id}」不能将自身作为许可条件。`,
          })
          continue
        }
        if (interlockIds.has(id)) {
          issues.push({
            field,
            code: 'HMI_WRITE_POLICY_CONFLICT',
            message: `信号「${id}」不能同时作为联锁点位和许可条件。`,
          })
        }
        if (tags === undefined) continue
        const gate = lookupTag(tags, id)
        if (!gate.found) {
          issues.push({ field, code: 'HMI006', message: `找不到许可条件「${id}」。` })
        } else if (gate.tag && (gate.tag.dataType !== 'bool' || gate.tag.access !== 'ro')) {
          issues.push({ field, code: 'HMI008', message: `许可条件「${id}」必须是只读布尔信号。` })
        }
      }
    }
  }

  return issues
}

function parseInitialValue(form: TagFormState, tag: EditableTag): { value: TagValue | undefined; issue?: FormIssue } {
  if (form.initialValueCleared) return { value: null }
  const raw = form.initialValue
  if (tag.dataType === 'bool') {
    if (!raw.trim()) return { value: null }
    if (raw === 'true' || raw === '1' || raw === '是') return { value: true }
    if (raw === 'false' || raw === '0' || raw === '否') return { value: false }
    return { value: undefined, issue: { field: 'initialValue', message: '布尔量初始值只能选择 true、false 或未设置。' } }
  }
  if (tag.dataType === 'string') return { value: raw }
  const parsed = parseOptionalNumber(raw, '初始值')
  if (!parsed.ok) return { value: undefined, issue: { field: 'initialValue', message: parsed.message ?? '初始值无效。' } }
  return { value: parsed.value }
}

function initialValueEqual(original: TagValue | undefined, next: TagValue | undefined): boolean {
  if (original === undefined && next === null) return true
  return Object.is(original, next)
}

function numberEqual(original: number | undefined | null, next: number | null, absentIsNull = true): boolean {
  if (absentIsNull && original === undefined) return next === null
  return Object.is(original ?? null, next)
}

const ADS_NET_ID_PATTERN = /^(local|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){5}(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))$/

/**
 * 与后端 `AdsTargets.TryParseCanonicalNetId` 保持一致的规范 AMS NetID 校验。
 * 合法值为 `local` 或 6 段 0–255（无前导零），并显式拒绝空 NetID 与广播 NetID。
 */
export function adsNetIdError(value: string): string | null {
  if (!value) {
    return '请填写 ADS AMS NetID（local 或 6 段 0–255 地址，例如 127.0.0.1.1.1）。'
  }
  if (value === '0.0.0.0.0.0') {
    return 'AMS NetID 不能为 0.0.0.0.0.0（空 NetID），请填写实际目标地址或 local。'
  }
  if (value === '255.255.255.255.255.255') {
    return 'AMS NetID 不能为 255.255.255.255.255.255（广播 NetID），请填写实际目标地址或 local。'
  }
  if (!ADS_NET_ID_PATTERN.test(value)) {
    return 'AMS NetID 须为 local 或 6 段 0–255 的地址（例如 127.0.0.1.1.1）。'
  }
  return null
}

function parseAdsNetId(value: string): { value: string | null; error?: string } {
  const netId = trimBlankText(value)
  const error = adsNetIdError(netId)
  if (error) return { value: null, error }
  return { value: netId }
}

function parseAdsPort(value: string): { value: number | null; error?: string } {
  const parsed = parseInteger(value, 'ADS 端口', 1, 65535)
  if (!parsed.ok) return { value: null, error: parsed.message ?? 'ADS 端口无效。' }
  return { value: parsed.value ?? 851 }
}

function parseAdsTimeout(value: string): { value: number | undefined; error?: string } {
  if (!value.trim()) return { value: undefined }
  const parsed = parseInteger(value, 'ADS 超时时间', 200, 30000)
  if (!parsed.ok) return { value: undefined, error: parsed.message ?? 'ADS 超时时间无效。' }
  return { value: parsed.value ?? undefined }
}

function comparableAds(ads: AdsAddress): AdsAddress {
  const mapping = mapAdsRawTypeToHmi(ads.rawType)
  const next: AdsAddress = {
    symbolPath: trimBlankText(ads.symbolPath),
    rawType: mapping.ok ? mapping.normalizedRawType : trimBlankText(ads.rawType),
  }
  if (ads.stringLength !== undefined) next.stringLength = ads.stringLength
  if (ads.sourceIndexGroup !== undefined) next.sourceIndexGroup = ads.sourceIndexGroup
  if (ads.sourceIndexOffset !== undefined) next.sourceIndexOffset = ads.sourceIndexOffset
  return next
}

function adsAddressesEqual(left: AdsAddress, right: AdsAddress): boolean {
  return canonicalJson(comparableAds(left)) === canonicalJson(comparableAds(right))
}

export interface TagFormContext {
  /** 当前草稿中的全部点位；用于检查联锁引用是否存在、可读且不是自身。 */
  tags?: TagCollection
}

/**
 * 表单 → 字段补丁。只有与原始数据不同的字段才进入补丁；
 * 失焦和下拉选择本身不会调用本函数，详情区需要用户明确点击“应用修改”。
 */
export function patchFromForm(
  form: TagFormState,
  tag: EditableTag,
  device?: Pick<EditableDevice, 'protocol'> | null,
  context?: TagFormContext,
): { patch: TagPatch; errors: FormIssue[]; warnings: string[] } {
  const errors: FormIssue[] = []
  const warnings: string[] = []
  const patch: TagPatch = {}
  const isAdsDevice = device?.protocol === 'beckhoff-ads'

  const name = form.name.trim()
  if (!name) errors.push({ field: 'name', message: '变量名称不能为空。' })
  else if (form.name !== tag.name) patch.name = name

  if (form.group !== (tag.group ?? '')) patch.group = form.group.trim() || null
  if (form.deviceId !== tag.deviceId) patch.deviceId = form.deviceId
  if (form.dataType !== tag.dataType) patch.dataType = form.dataType
  if (form.access !== tag.access) patch.access = form.access

  if (form.unit !== (tag.unit ?? '')) patch.unit = form.unit.trim() || null
  if (form.format !== (tag.format ?? '')) patch.format = form.format.trim() || null
  if (form.initialQuality !== (tag.initialQuality ?? '')) {
    patch.initialQuality = form.initialQuality || null
  }

  const initial = parseInitialValue(form, { ...tag, dataType: form.dataType })
  if (initial.issue) errors.push(initial.issue)
  else if (!initialValueEqual(tag.initialValue, initial.value)) patch.initialValue = initial.value

  const originalS7Obj = tag.address?.s7
  const s7 = form.s7.trim()
  const originalS7 = originalS7Obj?.spec?.trim() ?? ''
  const s7StringLength = parseInteger(form.s7StringLength, 'S7 字符串长度', 1, 254)
  if (!s7StringLength.ok) {
    errors.push({ field: 's7StringLength', message: s7StringLength.message ?? 'S7 字符串长度无效。' })
  }
  const s7Scale = parseOptionalNumber(form.s7Scale, 'S7 比例')
  if (!s7Scale.ok) {
    errors.push({ field: 's7Scale', message: s7Scale.message ?? 'S7 比例无效。' })
  } else if (s7Scale.value === 0) {
    errors.push({ field: 's7Scale', message: 'S7 比例不能为 0。' })
  }
  const s7Bias = parseOptionalNumber(form.s7Bias, 'S7 偏置')
  if (!s7Bias.ok) {
    errors.push({ field: 's7Bias', message: s7Bias.message ?? 'S7 偏置无效。' })
  }

  const isS7Device = device?.protocol === 's7'
  const s7ExtrasPresent = form.s7StringLength.trim() !== '' || form.s7Scale.trim() !== '' || form.s7Bias.trim() !== ''
  if (!s7) {
    if (s7ExtrasPresent) {
      errors.push({ field: 's7', message: '配置 S7 字符串长度、比例或偏置前需填写 S7 地址。' })
    } else if (isS7Device && (!tag.derived || tag.derived.combineWithSource === true)) {
      errors.push({ field: 's7', message: '属于西门子 S7 数据源的变量必须填写 S7 绝对地址。' })
    } else if (originalS7Obj) {
      patch.address = { ...(patch.address ?? {}), s7: null }
    }
  } else {
    if (isS7Device) {
      if (s7StringLength.ok && s7Scale.ok && s7Scale.value !== 0 && s7Bias.ok) {
        const effectiveS7: S7Address = { spec: s7 }
        if (s7StringLength.value !== null) effectiveS7.stringLength = s7StringLength.value
        if (s7Scale.value !== null) effectiveS7.scale = s7Scale.value
        if (s7Bias.value !== null) effectiveS7.bias = s7Bias.value
        const parsedS7 = parseS7Address(effectiveS7, form.dataType)
        if (!parsedS7.ok) {
          const fieldMap = { spec: 's7', stringLength: 's7StringLength', scale: 's7Scale', bias: 's7Bias' } as const
          errors.push({ field: fieldMap[parsedS7.field], message: parsedS7.message })
        } else if (parsedS7.mapping.area === 'I' && (form.access === 'rw' || form.access === 'wo')) {
          errors.push({ field: 'access', message: 'S7 过程输入区（I）只能读取，不能设为读写或只写。' })
        }
      }
    } else {
      const classification = classifyS7Address(s7)
      if (classification.kind === 'invalid') errors.push({ field: 's7', message: classification.message })
      else if (classification.kind === 'symbolic') warnings.push(classification.message)

      if (s7StringLength.ok && s7StringLength.value !== null) {
        if (form.dataType !== 'string') {
          errors.push({ field: 's7StringLength', message: 'S7 字符串长度仅可用于字符串（string）类型。' })
        } else {
          const inlineLen = parseS7StringLengthFromSpec(s7)
          if (inlineLen !== null && inlineLen !== s7StringLength.value) {
            errors.push({
              field: 's7StringLength',
              message: `S7 字符串长度 ${s7StringLength.value} 与地址中的长度 ${inlineLen} 冲突。`,
            })
          }
        }
      }
      if ((form.dataType === 'bool' || form.dataType === 'string') && s7Scale.ok && s7Scale.value !== null && s7Scale.value !== 1) {
        errors.push({ field: 's7Scale', message: '布尔和字符串信号只能使用默认比例（1）和偏置（0）。' })
      }
      if ((form.dataType === 'bool' || form.dataType === 'string') && s7Bias.ok && s7Bias.value !== null && s7Bias.value !== 0) {
        errors.push({ field: 's7Bias', message: '布尔和字符串信号只能使用默认比例（1）和偏置（0）。' })
      }
    }

    const s7Patch: NonNullable<NonNullable<TagPatch['address']>['s7']> = {}
    if (!originalS7Obj || s7 !== originalS7) s7Patch.spec = s7
    if (s7StringLength.ok && !numberEqual(originalS7Obj?.stringLength, s7StringLength.value)) {
      s7Patch.stringLength = s7StringLength.value
    }
    if (s7Scale.ok && s7Scale.value !== 0 && !numberEqual(originalS7Obj?.scale, s7Scale.value)) {
      s7Patch.scale = s7Scale.value
    }
    if (s7Bias.ok && !numberEqual(originalS7Obj?.bias, s7Bias.value)) {
      s7Patch.bias = s7Bias.value
    }
    if (Object.keys(s7Patch).length > 0) {
      patch.address = { ...(patch.address ?? {}), s7: s7Patch }
    }
  }

  const originalModbus = tag.address?.modbus
  if (!form.modbusArea) {
    if (originalModbus) patch.address = { ...(patch.address ?? {}), modbus: null }
  } else {
    const offset = parseModbusOffset(form.modbusOffset)
    let offsetValid = true
    if (offset.value === null && !offset.ok) {
      errors.push({ field: 'modbusOffset', message: offset.message ?? 'Modbus 偏移无效。' })
      offsetValid = false
    } else if (offset.value === null) {
      errors.push({ field: 'modbusOffset', message: '选择 Modbus 区域后必须填写从 0 起的偏移。' })
      offsetValid = false
    } else if (offset.source === 'hex') {
      warnings.push(
        `十六进制 ${offset.raw} 按零基偏移解析为 ${offset.value}；若该值来自 4xxxx/3xxxx 参考编号，请勿再减一次，本窗口不会双重换算。`,
      )
    }
    const scale = parseOptionalNumber(form.modbusScale, 'Modbus 比例')
    if (!scale.ok) errors.push({ field: 'modbusScale', message: scale.message ?? 'Modbus 比例无效。' })
    const bias = parseOptionalNumber(form.modbusBias, 'Modbus 偏置')
    if (!bias.ok) errors.push({ field: 'modbusBias', message: bias.message ?? 'Modbus 偏置无效。' })
    const bitOffset = parseInteger(form.modbusBitOffset, 'Modbus 位偏移', 0, 15)
    if (!bitOffset.ok) {
      errors.push({ field: 'modbusBitOffset', message: bitOffset.message ?? 'Modbus 位偏移无效。' })
    }

    const modbusPatch: NonNullable<NonNullable<TagPatch['address']>['modbus']> = {}
    if (offset.value !== null && originalModbus?.area !== form.modbusArea) {
      modbusPatch.area = form.modbusArea
    }
    if (offset.value !== null && originalModbus?.offset !== offset.value) {
      modbusPatch.offset = offset.value
    }
    if (bitOffset.ok && !numberEqual(originalModbus?.bitOffset, bitOffset.value)) {
      modbusPatch.bitOffset = bitOffset.value
    }
    // 空选项表示“随信号类型/未设置”，只有用户明确清除时才写 null；打开表单不会补默认值。
    if ((originalModbus?.rawType ?? '') !== form.modbusRawType) {
      modbusPatch.rawType = form.modbusRawType || null
    }
    if ((originalModbus?.byteOrder ?? '') !== form.modbusByteOrder) {
      modbusPatch.byteOrder = form.modbusByteOrder || null
    }
    if (scale.ok && !numberEqual(originalModbus?.scale, scale.value)) modbusPatch.scale = scale.value
    if (bias.ok && !numberEqual(originalModbus?.bias, bias.value)) modbusPatch.bias = bias.value
    if ((originalModbus?.writeFunc ?? '') !== form.modbusWriteFunc) {
      modbusPatch.writeFunc = form.modbusWriteFunc || null
    }
    if (!originalModbus) {
      modbusPatch.area = form.modbusArea
      if (offset.value !== null) modbusPatch.offset = offset.value
    }
    if (Object.keys(modbusPatch).length > 0) {
      patch.address = { ...(patch.address ?? {}), modbus: modbusPatch }
    }

    // 单位只影响显示；改单位不能替代“整数 624 × 0.1”这类数值换算。
    if (form.unit !== (tag.unit ?? '') && isRegisterArea(form.modbusArea)
      && bitOffset.ok && bitOffset.value === null) {
      const integerRaw = form.modbusRawType === 'int16' || form.modbusRawType === 'uint16'
        || form.modbusRawType === 'int32' || form.modbusRawType === 'uint32'
      if (integerRaw && scale.ok && (scale.value === null || scale.value === 1)
        && (originalModbus?.scale === undefined || originalModbus?.scale === 1)) {
        warnings.push(
          '只改单位不会改变读数或换算。若数据源用整数表示工程量（例如 624 表示 62.4），'
          + '请把「寄存器原始类型」设为对应整数类型，并把比例设为 0.1。',
        )
      }
    }

    // 手工编辑与批量导入共用同一套区域/原始类型/跨度/字节序判定。
    if (offsetValid && offset.value !== null && scale.ok && bias.ok && bitOffset.ok) {
      const effective: ModbusAddress = { area: form.modbusArea, offset: offset.value }
      if (form.modbusRawType) effective.rawType = form.modbusRawType
      if (form.modbusByteOrder) effective.byteOrder = form.modbusByteOrder
      if (scale.value !== null) effective.scale = scale.value
      if (bias.value !== null) effective.bias = bias.value
      if (form.modbusWriteFunc) effective.writeFunc = form.modbusWriteFunc
      if (bitOffset.value !== null) effective.bitOffset = bitOffset.value
      const formFieldByProblem: Record<string, string> = {
        area: 'modbusArea',
        offset: 'modbusOffset',
        rawType: 'modbusRawType',
        byteOrder: 'modbusByteOrder',
        scale: 'modbusScale',
        bias: 'modbusBias',
        writeFunc: 'modbusWriteFunc',
        bitOffset: 'modbusBitOffset',
        dataType: 'dataType',
      }
      for (const problem of modbusAddressProblems({ address: effective, dataType: form.dataType, access: form.access, device })) {
        const field = formFieldByProblem[problem.field] ?? problem.field
        if (problem.severity === 'error') {
          if (!errors.some((issue) => issue.field === field)) {
            errors.push({ field, message: problem.message })
          }
        } else if (!warnings.includes(problem.message)) {
          warnings.push(problem.message)
        }
      }
    }
  }

  if (isAdsDevice && form.modbusArea) {
    errors.push({
      field: 'modbusArea',
      message: '倍福 ADS 数据源下的变量禁止同时配置 Modbus 地址；请移除旧的 Modbus 地址。',
    })
    if (patch.address && patch.address.modbus !== undefined) {
      delete patch.address.modbus
      if (Object.keys(patch.address).length === 0) delete patch.address
    }
  }

  const originalAds = tag.address?.ads
  const pureDerived = Boolean(tag.derived && !tag.derived.combineWithSource)
  const adsInputPresent = Boolean(
    trimBlankText(form.adsSymbolPath)
    || trimBlankText(form.adsRawType)
    || form.adsStringLength.trim()
    || form.adsSourceIndexGroup.trim()
    || form.adsSourceIndexOffset.trim(),
  )
  const adsShouldRemove = originalAds !== undefined && (!isAdsDevice || pureDerived) && !adsInputPresent
  if (adsShouldRemove) {
    patch.address = { ...(patch.address ?? {}), ads: null }
  } else if ((isAdsDevice && !pureDerived) || originalAds !== undefined || adsInputPresent) {
    let adsInvalid = false
    const addAdsIssue = (field: string, message: string): void => {
      adsInvalid = true
      errors.push({ field, message })
    }

    const symbolPath = trimBlankText(form.adsSymbolPath)
    if (!symbolPath || isBlankTagId(symbolPath)) {
      addAdsIssue('adsSymbolPath', 'ADS 变量路径 不能为空或只包含空白字符。')
    }

    const rawMapping = mapAdsRawTypeToHmi(form.adsRawType)
    if (!rawMapping.ok) {
      addAdsIssue('adsRawType', rawMapping.reason)
    } else if (rawMapping.dataType !== form.dataType) {
      addAdsIssue('adsRawType', adsTypeMismatchMessage(rawMapping, form.dataType))
    }

    const stringLength = parseInteger(form.adsStringLength, 'ADS 字符串长度', 1, 65535)
    if (!stringLength.ok) {
      addAdsIssue('adsStringLength', stringLength.message ?? 'ADS 字符串长度 无效。')
    } else if (stringLength.value !== null && rawMapping.ok) {
      if (rawMapping.dataType !== 'string') {
        addAdsIssue('adsStringLength', 'ADS 字符串长度 仅可用于 STRING 类型。')
      } else {
        const explicit = /^STRING\((\d+)\)$/.exec(rawMapping.normalizedRawType)
        if (explicit && Number(explicit[1]) !== stringLength.value) {
          addAdsIssue(
            'adsStringLength',
            `ADS 字符串长度 ${stringLength.value} 与原始类型 ${rawMapping.normalizedRawType} 的长度 ${explicit[1]} 冲突。`,
          )
        }
      }
    }

    const sourceIndexGroup = parseInteger(form.adsSourceIndexGroup, 'ADS 源索引组', 0, 4294967295)
    if (!sourceIndexGroup.ok) {
      addAdsIssue('adsSourceIndexGroup', sourceIndexGroup.message ?? 'ADS 源索引组无效。')
    }
    const sourceIndexOffset = parseInteger(form.adsSourceIndexOffset, 'ADS 源索引偏移', 0, 4294967295)
    if (!sourceIndexOffset.ok) {
      addAdsIssue('adsSourceIndexOffset', sourceIndexOffset.message ?? 'ADS 源索引偏移无效。')
    }

    if (!adsInvalid && rawMapping.ok && symbolPath) {
      const desiredAds: AdsAddress = {
        symbolPath,
        rawType: rawMapping.normalizedRawType,
      }
      if (stringLength.value !== null) desiredAds.stringLength = stringLength.value
      if (sourceIndexGroup.value !== null) desiredAds.sourceIndexGroup = sourceIndexGroup.value
      if (sourceIndexOffset.value !== null) desiredAds.sourceIndexOffset = sourceIndexOffset.value
      if (!originalAds || !adsAddressesEqual(originalAds, desiredAds)) {
        patch.address = { ...(patch.address ?? {}), ads: desiredAds }
      }
    }
  }

  if (!form.alarmConfigured) {
    if (tag.alarm) patch.alarm = null
  } else {
    const alarmPatch: NonNullable<TagPatch['alarm']> = {}
    const original = tag.alarm
    if (!original || original.enabled !== form.alarmEnabled) alarmPatch.enabled = form.alarmEnabled
    const setNumber = (field: 'hh' | 'h' | 'l' | 'll', raw: string) => {
      const parsed = parseOptionalNumber(raw, `报警 ${field.toUpperCase()}`)
      if (!parsed.ok) {
        errors.push({ field: `alarm.${field}`, message: parsed.message ?? '报警阈值无效。' })
        return null
      }
      if (!numberEqual(original?.[field], parsed.value)) alarmPatch[field] = parsed.value
      return parsed.value
    }
    const hh = setNumber('hh', form.alarmHh)
    const h = setNumber('h', form.alarmH)
    const l = setNumber('l', form.alarmL)
    const ll = setNumber('ll', form.alarmLl)
    const onState = form.alarmOnState === '' ? null : form.alarmOnState === 'true'
    if ((original?.onState ?? null) !== onState) alarmPatch.onState = onState
    const deadband = parseOptionalNumber(form.alarmDeadband, '报警死区')
    if (!deadband.ok) errors.push({ field: 'alarm.deadband', message: deadband.message ?? '报警死区无效。' })
    else if (deadband.value !== null && deadband.value < 0) errors.push({ field: 'alarm.deadband', message: '报警死区不能为负数。' })
    else if (!numberEqual(original?.deadband, deadband.value)) alarmPatch.deadband = deadband.value
    const delay = parseOptionalNumber(form.alarmDelaySec, '报警条件持续时间（秒）')
    if (!delay.ok) errors.push({ field: 'alarm.delaySec', message: delay.message ?? '报警条件持续时间（秒）无效。' })
    else if (delay.value !== null && delay.value < 0) errors.push({ field: 'alarm.delaySec', message: '报警条件持续时间（秒）不能为负数。' })
    else if (!numberEqual(original?.delaySec, delay.value)) alarmPatch.delaySec = delay.value
    if ((original?.priority ?? '') !== form.alarmPriority) alarmPatch.priority = form.alarmPriority || undefined
    if ((original?.sound ?? '') !== form.alarmSound.trim()) alarmPatch.sound = form.alarmSound.trim() || null
    if (!original) {
      alarmPatch.enabled = form.alarmEnabled
      patch.alarm = alarmPatch
    } else if (Object.keys(alarmPatch).length > 0) {
      patch.alarm = alarmPatch
    }
    if (form.dataType === 'string' && form.alarmEnabled) {
      warnings.push('字符串变量没有数值阈值；报警仅作为状态记录使用。')
    }
    const numeric = form.dataType !== 'bool' && form.dataType !== 'string'
    if (numeric && form.alarmEnabled) {
      if (hh !== null && h !== null && hh < h) {
        warnings.push('高高限低于高限，请确认阈值顺序。')
      }
      if (l !== null && ll !== null && l < ll) {
        warnings.push('低限低于低低限，请确认阈值顺序。')
      }
    }
  }

  if (!form.historyConfigured) {
    if (tag.history) patch.history = null
  } else {
    const historyPatch: NonNullable<TagPatch['history']> = {}
    const original = tag.history
    if (!original || original.enabled !== form.historyEnabled) historyPatch.enabled = form.historyEnabled
    if (!original || original.mode !== form.historyMode) historyPatch.mode = form.historyMode
    const interval = parseInteger(form.historyIntervalSec, '历史采样周期', 1, 86400)
    if (!interval.ok) errors.push({ field: 'history.interval', message: interval.message ?? '历史采样周期无效。' })
    else if (form.historyEnabled && form.historyMode === 'interval' && interval.value === null) {
      errors.push({ field: 'history.interval', message: '按固定周期记录时必须填写采样周期（秒）。' })
    } else if (!numberEqual(original?.intervalSec, interval.value)) {
      historyPatch.intervalSec = interval.value
    }
    const deadband = parseOptionalNumber(form.historyDeadband, '历史死区')
    if (!deadband.ok) errors.push({ field: 'history.deadband', message: deadband.message ?? '历史死区无效。' })
    else if (deadband.value !== null && deadband.value < 0) errors.push({ field: 'history.deadband', message: '历史死区不能为负数。' })
    else if (!numberEqual(original?.deadband, deadband.value)) historyPatch.deadband = deadband.value
    const retention = parseInteger(form.historyRetentionDays, '历史保留天数', 0, 36500)
    if (!retention.ok) errors.push({ field: 'history.retention', message: retention.message ?? '历史保留天数无效。' })
    else if (!numberEqual(original?.retentionDays, retention.value)) historyPatch.retentionDays = retention.value
    if (!original) {
      historyPatch.enabled = form.historyEnabled
      historyPatch.mode = form.historyMode
      patch.history = historyPatch
    } else if (Object.keys(historyPatch).length > 0) {
      patch.history = historyPatch
    }
  }

  const originalAllowWrite = tag.allowWrite === true
  if (form.allowWrite !== originalAllowWrite) {
    patch.allowWrite = form.allowWrite ? true : null
  }

  const minParsed = parseOptionalNumber(form.writeLimitMin, '最小写入值')
  const maxParsed = parseOptionalNumber(form.writeLimitMax, '最大写入值')
  const stepParsed = parseOptionalNumber(form.writeLimitStep, '写入步长')
  if (!minParsed.ok) errors.push({ field: 'writeLimits.min', message: minParsed.message ?? '最小写入值无效。' })
  if (!maxParsed.ok) errors.push({ field: 'writeLimits.max', message: maxParsed.message ?? '最大写入值无效。' })
  if (!stepParsed.ok) errors.push({ field: 'writeLimits.step', message: stepParsed.message ?? '写入步长无效。' })
  const limitsParseOk = minParsed.ok && maxParsed.ok && stepParsed.ok
  const desiredLimits: { min?: number; max?: number; step?: number } = {}
  if (minParsed.ok && minParsed.value !== null) desiredLimits.min = minParsed.value
  if (maxParsed.ok && maxParsed.value !== null) desiredLimits.max = maxParsed.value
  if (stepParsed.ok && stepParsed.value !== null) desiredLimits.step = stepParsed.value
  const hasDesiredLimits = WRITE_LIMIT_KEYS.some((key) => desiredLimits[key] !== undefined)
  if (!hasDesiredLimits) {
    if (tag.writeLimits !== undefined) patch.writeLimits = null
  } else if (limitsParseOk) {
    const limitsPatch: NonNullable<TagPatch['writeLimits']> = {}
    for (const key of WRITE_LIMIT_KEYS) {
      const desired = desiredLimits[key]
      const original = tag.writeLimits?.[key]
      if (desired === undefined) {
        if (original !== undefined) limitsPatch[key] = null
      } else if (original !== desired) {
        limitsPatch[key] = desired
      }
    }
    if (Object.keys(limitsPatch).length > 0) patch.writeLimits = limitsPatch
  }

  const originalRole = tag.minWriteRole ?? 'operator'
  if (form.minWriteRole !== originalRole) {
    patch.minWriteRole = form.minWriteRole === 'operator' ? null : form.minWriteRole
  }

  const parsedPermissives = form.permissives ? [...form.permissives] : []
  const originalPermissives = tag.permissives ?? []
  if (!sameIds(parsedPermissives, originalPermissives)) {
    patch.permissives = parsedPermissives.length > 0 ? parsedPermissives : null
  }

  const parsedInterlocks = formInterlocks(form)
  const originalInterlocks = tag.interlocks ?? []
  if (!sameIds(parsedInterlocks, originalInterlocks)) {
    patch.interlocks = parsedInterlocks.length > 0 ? parsedInterlocks : null
  }

  const candidate = applyTagPatch(tag, patch)
  const policyTag: WritePolicyTag = {
    ...candidate,
    dataType: form.dataType,
    access: form.access,
    deviceId: form.deviceId,
    allowWrite: form.allowWrite ? true : undefined,
    writeLimits: limitsParseOk && hasDesiredLimits ? desiredLimits : undefined,
    minWriteRole: form.minWriteRole,
    permissives: parsedPermissives.length > 0 ? parsedPermissives : undefined,
    interlocks: parsedInterlocks.length > 0 ? parsedInterlocks : undefined,
  }
  const policyIssues = validateWritePolicy(policyTag, device, context?.tags)
  for (const issue of policyIssues) {
    errors.push({ field: issue.field, message: issue.message, code: issue.code })
  }

  return { patch, errors, warnings }
}

export function formHasChanges(
  form: TagFormState,
  tag: EditableTag,
  device?: Pick<EditableDevice, 'protocol'> | null,
  context?: TagFormContext,
): boolean {
  const { patch, errors } = patchFromForm(form, tag, device, context)
  return errors.length > 0 || Object.keys(patch).length > 0
}

export interface DeviceFormState {
  id: string
  enabled: boolean
  pollIntervalMs: string
  protocol: EditableDevice['protocol']
  s7cpu: string
  s7host: string
  s7port: string
  s7rack: string
  s7slot: string
  s7timeoutMs: string
  modbusHost: string
  modbusPort: string
  modbusUnitId: string
  serialPort: string
  baudRate: string
  dataBits: '7' | '8'
  parity: 'none' | 'even' | 'odd'
  stopBits: '1' | '2'
  heartbeatTagId: string
  heartbeatTimeoutMs: string
  adsAmsNetId: string
  adsPort: string
  adsTargetHost: string
  adsTimeoutMs: string
  adsReadBatchSize: string
  adsExcludeSystemVars: boolean
}

function isModbusProtocol(protocol: EditableDevice['protocol']): boolean {
  return protocol === 'modbus-tcp' || protocol === 'modbus-rtu'
}

export function deviceFormFromDevice(device: EditableDevice): DeviceFormState {
  return {
    id: device.id,
    enabled: device.enabled,
    pollIntervalMs: text(device.pollIntervalMs),
    protocol: device.protocol,
    s7cpu: device.s7?.cpu ?? '',
    s7host: device.s7?.host ?? '',
    s7port: text(device.s7?.port),
    s7rack: text(device.s7?.rack),
    s7slot: text(device.s7?.slot),
    s7timeoutMs: text(device.s7?.timeoutMs),
    modbusHost: device.modbus?.host ?? '',
    modbusPort: text(device.modbus?.port),
    modbusUnitId: text(device.modbus?.unitId),
    serialPort: device.modbus?.serialPort ?? '',
    baudRate: text(device.modbus?.baudRate),
    dataBits: String(device.modbus?.dataBits ?? 8) as '7' | '8',
    parity: device.modbus?.parity ?? 'none',
    stopBits: String(device.modbus?.stopBits ?? 1) as '1' | '2',
    heartbeatTagId: device.protocol === 's7'
      ? (device.s7?.heartbeat?.tagId ?? '')
      : (device.modbus?.heartbeat?.tagId ?? ''),
    heartbeatTimeoutMs: device.protocol === 's7'
      ? text(device.s7?.heartbeat?.timeoutMs)
      : text(device.modbus?.heartbeat?.timeoutMs),
    adsAmsNetId: device.ads?.amsNetId ?? '',
    adsPort: device.ads ? text(device.ads.adsPort ?? 851) : '',
    adsTargetHost: device.ads?.targetHost ?? '',
    adsTimeoutMs: text(device.ads?.timeoutMs),
    adsReadBatchSize: text(device.ads?.readBatchSize),
    adsExcludeSystemVars: device.ads?.excludeSystemVars ?? true,
  }
}

export function deviceFormWithProtocol(form: DeviceFormState, protocol: EditableDevice['protocol']): DeviceFormState {
  if (protocol === form.protocol) return form
  const base: EditableDevice = {
    id: form.id,
    enabled: form.enabled,
    protocol: form.protocol,
    pollIntervalMs: Number.isFinite(Number(form.pollIntervalMs)) && form.pollIntervalMs.trim()
      ? Number(form.pollIntervalMs)
      : undefined,
  }
  if (form.protocol === 's7') {
    base.s7 = {
      cpu: form.s7cpu,
      host: form.s7host,
      rack: Number(form.s7rack) || 0,
      slot: Number(form.s7slot) || 0,
      ...(form.s7port.trim() ? { port: Number(form.s7port) } : {}),
      ...(form.s7timeoutMs.trim() ? { timeoutMs: Number(form.s7timeoutMs) } : {}),
    }
  } else if (isModbusProtocol(form.protocol)) {
    base.modbus = {
      host: form.modbusHost || undefined,
      port: Number(form.modbusPort) || undefined,
      unitId: Number(form.modbusUnitId) || undefined,
      serialPort: form.serialPort || undefined,
      baudRate: Number(form.baudRate) || undefined,
      dataBits: Number(form.dataBits) as 7 | 8,
      parity: form.parity,
      stopBits: Number(form.stopBits) as 1 | 2,
    }
  }
  const next = deviceFormFromDevice(switchDeviceProtocol(base, protocol))
  // 协议切到非 Modbus 时丢弃心跳；Modbus TCP/RTU 互切保留已填写的文本，交给用户确认后再应用。
  if (isModbusProtocol(form.protocol) && isModbusProtocol(protocol)) {
    next.heartbeatTagId = form.heartbeatTagId
    next.heartbeatTimeoutMs = form.heartbeatTimeoutMs
  }
  return next
}

export function parseAdsTestRequest(form: DeviceFormState): { request: AdsTestRequest | null; errors: FormIssue[] } {
  const errors: FormIssue[] = []
  const netId = parseAdsNetId(form.adsAmsNetId)
  if (netId.error) errors.push({ field: 'device.adsAmsNetId', message: netId.error })
  const port = parseAdsPort(form.adsPort)
  if (port.error) errors.push({ field: 'device.adsPort', message: port.error })
  const timeout = parseAdsTimeout(form.adsTimeoutMs)
  if (timeout.error) errors.push({ field: 'device.adsTimeoutMs', message: timeout.error })
  if (errors.length > 0 || !netId.value || port.value === null) return { request: null, errors }
  const request: AdsTestRequest = { amsNetId: netId.value, adsPort: port.value }
  if (timeout.value !== undefined) request.timeoutMs = timeout.value
  return { request, errors }
}

interface ParsedHeartbeat {
  heartbeat?: { tagId: string; timeoutMs: number }
  errors: FormIssue[]
}

function parseDeviceHeartbeat(form: DeviceFormState): ParsedHeartbeat {
  // 信号编号按原文区分首尾空格，仅用空白判定决定是否未选择，不能改写保存的编号。
  const tagId = form.heartbeatTagId
  const tagIdBlank = isBlankTagId(tagId)
  const timeoutText = form.heartbeatTimeoutMs.trim()
  if (tagIdBlank && !timeoutText) return { errors: [] }
  if (tagIdBlank) {
    return {
      errors: [{
        field: 'device.heartbeatTagId',
        message: '已填写心跳超时时间，但未选择 PLC 心跳变量；请选择变量，或清空两项以不启用心跳。',
      }],
    }
  }
  if (!timeoutText) {
    return {
      errors: [{
        field: 'device.heartbeatTimeoutMs',
        message: '已选择 PLC 心跳变量，请填写心跳超时时间（500–300000 毫秒整数），或选择“不启用”。',
      }],
    }
  }
  const timeout = parseInteger(timeoutText, '心跳超时时间', 500, 300000)
  if (!timeout.ok || timeout.value === null) {
    return {
      errors: [{
        field: 'device.heartbeatTimeoutMs',
        message: timeout.message ?? '心跳超时时间无效。',
      }],
    }
  }
  return { heartbeat: { tagId, timeoutMs: timeout.value }, errors: [] }
}

export function parseDeviceForm(form: DeviceFormState, deviceId?: string): { device: EditableDevice | null; errors: FormIssue[] } {
  const errors: FormIssue[] = []
  const id = (deviceId ?? form.id).trim()
  if (!id) errors.push({ field: 'device.id', message: '数据源编号不能为空。' })
  const poll = parseInteger(form.pollIntervalMs, '读取间隔', 1, 2147483647)
  if (!poll.ok) errors.push({ field: 'device.poll', message: poll.message ?? '读取间隔无效。' })
  const device: EditableDevice = {
    id,
    enabled: form.enabled,
    protocol: form.protocol,
    pollIntervalMs: poll.value ?? undefined,
  }
  if (form.protocol === 's7') {
    const cpu = form.s7cpu.trim()
    if (!cpu) errors.push({ field: 'device.s7cpu', message: '请填写 PLC 型号或 CPU 名称。' })
    else if (!isValidS7Cpu(cpu)) {
      errors.push({ field: 'device.s7cpu', message: '不支持的 S7 CPU 型号，可选 S7-1200、S7-1500、S7-300、S7-400 或 S7-200Smart。' })
    }
    const host = form.s7host.trim()
    const hostErr = s7HostError(host)
    if (hostErr) errors.push({ field: 'device.s7host', message: hostErr })
    const port = parseInteger(form.s7port, 'S7 端口', 1, 65535)
    if (!port.ok) errors.push({ field: 'device.s7port', message: port.message ?? 'S7 端口无效。' })
    const rack = parseInteger(form.s7rack, '机架号', 0, 7)
    const slot = parseInteger(form.s7slot, '槽号', 0, 31)
    if (!rack.ok) errors.push({ field: 'device.s7rack', message: rack.message ?? '机架号无效。' })
    if (!slot.ok) errors.push({ field: 'device.s7slot', message: slot.message ?? '槽号无效。' })
    const timeout = parseInteger(form.s7timeoutMs, 'S7 超时时间', 200, 30000)
    if (!timeout.ok) errors.push({ field: 'device.s7timeoutMs', message: timeout.message ?? 'S7 超时时间无效。' })
    const heartbeat = parseDeviceHeartbeat(form)
    errors.push(...heartbeat.errors)
    const s7: NonNullable<EditableDevice['s7']> = {
      cpu,
      host,
      rack: rack.value ?? 0,
      slot: slot.value ?? 0,
    }
    if (port.value !== null) s7.port = port.value
    if (timeout.value !== null) s7.timeoutMs = timeout.value
    if (heartbeat.heartbeat) s7.heartbeat = heartbeat.heartbeat
    device.s7 = s7
  } else if (form.protocol === 'modbus-tcp') {
    if (!form.modbusHost.trim()) errors.push({ field: 'device.modbusHost', message: '请填写 Modbus TCP 主机地址。' })
    const port = parseInteger(form.modbusPort, '端口', 1, 65535)
    const unit = parseInteger(form.modbusUnitId, '站号', 0, 255)
    if (!port.ok) errors.push({ field: 'device.modbusPort', message: port.message ?? '端口无效。' })
    if (!unit.ok) errors.push({ field: 'device.modbusUnitId', message: unit.message ?? '站号无效。' })
    const heartbeat = parseDeviceHeartbeat(form)
    errors.push(...heartbeat.errors)
    const modbus: NonNullable<EditableDevice['modbus']> = {
      host: form.modbusHost.trim(),
      port: port.value ?? 502,
      unitId: unit.value ?? 1,
    }
    if (heartbeat.heartbeat) modbus.heartbeat = heartbeat.heartbeat
    device.modbus = modbus
  } else if (form.protocol === 'modbus-rtu') {
    if (!form.serialPort.trim()) errors.push({ field: 'device.serialPort', message: '请填写串口名称。' })
    const baud = parseInteger(form.baudRate, '波特率', 300, 115200)
    const unit = parseInteger(form.modbusUnitId, '站号', 0, 255)
    if (!baud.ok) errors.push({ field: 'device.baudRate', message: baud.message ?? '波特率无效。' })
    if (!unit.ok) errors.push({ field: 'device.modbusUnitId', message: unit.message ?? '站号无效。' })
    const heartbeat = parseDeviceHeartbeat(form)
    errors.push(...heartbeat.errors)
    const modbus: NonNullable<EditableDevice['modbus']> = {
      serialPort: form.serialPort.trim(),
      baudRate: baud.value ?? 9600,
      unitId: unit.value ?? 1,
      dataBits: Number(form.dataBits) as 7 | 8,
      parity: form.parity,
      stopBits: Number(form.stopBits) as 1 | 2,
    }
    if (heartbeat.heartbeat) modbus.heartbeat = heartbeat.heartbeat
    device.modbus = modbus
  } else if (form.protocol === 'beckhoff-ads') {
    const netId = parseAdsNetId(form.adsAmsNetId)
    if (netId.error) errors.push({ field: 'device.adsAmsNetId', message: netId.error })
    const port = parseAdsPort(form.adsPort)
    if (port.error) errors.push({ field: 'device.adsPort', message: port.error })
    const timeout = parseAdsTimeout(form.adsTimeoutMs)
    if (timeout.error) errors.push({ field: 'device.adsTimeoutMs', message: timeout.error })
    const batch = parseInteger(form.adsReadBatchSize, '每批变量数', 1, 1000)
    if (!batch.ok) {
      errors.push({ field: 'device.adsReadBatchSize', message: '每批变量数应为 1 到 1000 之间的整数。' })
    }
    const targetHost = trimBlankText(form.adsTargetHost)
    const ads: NonNullable<EditableDevice['ads']> = {
      amsNetId: netId.value ?? trimBlankText(form.adsAmsNetId),
      adsPort: port.value ?? 851,
    }
    if (targetHost) ads.targetHost = targetHost
    if (timeout.value !== undefined) ads.timeoutMs = timeout.value
    if (batch.value !== null) ads.readBatchSize = batch.value
    if (typeof form.adsExcludeSystemVars === 'boolean') {
      ads.excludeSystemVars = form.adsExcludeSystemVars
    }
    device.ads = ads
  }
  return { device: errors.length ? null : device, errors }
}

export function newDeviceForm(protocol: EditableDevice['protocol'] = 'simulator', id = ''): DeviceFormState {
  return deviceFormFromDevice({ ...deviceDefaults(protocol, id), id })
}
