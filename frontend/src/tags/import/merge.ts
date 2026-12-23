import type {
  DeviceDefinition,
  ModbusRawType,
  TagAccess,
  TagAddress,
  TagAlarm,
  TagDataType,
  TagDefinition,
  TagHistory,
  TagQuality,
  TagsJson,
} from '../../contracts'
import {
  describeModbusOverlap, findModbusOverlaps, isBitArea, isModbusDevice, isRegisterArea, modbusAddressProblems,
  modbusOccupancy, rawTypeLabel, registerWidth,
} from '../modbusMapping'
import { parseS7Address } from '../tagAddress'
import { adsTypeMismatchMessage, mapAdsRawTypeToHmi, tagTypeLabel } from '../tagType'
import { canonicalJson, sameTagSource } from '../tagDraft'
import { ADS_READ_LABEL } from './adsTree'
import { resolveImportField, buildMappingIssues, buildPolicyMappingBlockers, columnLabel, IMPORT_FIELD_LABEL, headersOf } from './columns'
import {
  isPolicySuperset,
  parsePolicyIds,
  parseWriteRole,
  policyOverlapId,
  samePolicyIds,
  writeRoleRank,
  type WriteRole,
} from './policy'
import type {
  ImportChange,
  ImportFieldKey,
  ImportIssue,
  ImportRowResult,
  ParsedTagRow,
  TagImportDefaults,
  TagImportPreview,
  TagImportSummary,
} from './types'
import {
  cellText,
  checkS7Spec,
  describeModbusMode,
  formatValue,
  initialValueMatchesType,
  isEmptyCell,
  normalizeAccess,
  normalizeByteOrder,
  normalizeDataType,
  normalizeModbusArea,
  normalizePriority,
  normalizeQuality,
  normalizeRawType,
  normalizeWriteFunc,
  parseBooleanText,
  parseDerivedRuleText,
  parseInitialValue,
  parseIntegerText,
  parseModbusAddress,
  parseNumberText,
  parseZeroBasedOffset,
  token,
  validateDerivedCatalog,
} from './values'

type ModbusArea = NonNullable<TagAddress['modbus']>['area']

interface WorkingAddress {
  ads?: TagAddress['ads']
  s7?: {
    spec?: string
    stringLength?: number
    scale?: number
    bias?: number
  }
  modbus?: {
    area?: ModbusArea
    offset?: number
    rawType?: ModbusRawType
    byteOrder?: 'ABCD' | 'BADC' | 'CDAB' | 'DCBA'
    scale?: number
    bias?: number
    writeFunc?: 'fc05' | 'fc06' | 'fc16'
    bitOffset?: number
  }
}

interface WorkingAlarm {
  enabled?: boolean
  hh?: number | null
  h?: number | null
  l?: number | null
  ll?: number | null
  onState?: boolean | null
  deadband?: number
  delaySec?: number
  priority?: NonNullable<TagAlarm['priority']>
  sound?: string
}

interface WorkingHistory {
  enabled?: boolean
  mode?: 'interval' | 'cov'
  intervalSec?: number
  deadband?: number
  retentionDays?: number
}

interface WorkingTag {
  id: string
  name?: string
  group?: string
  dataType?: TagDataType
  access?: TagAccess
  deviceId?: string
  unit?: string
  format?: string
  initialValue?: boolean | number | string | null
  initialQuality?: TagQuality
  address?: WorkingAddress
  derived?: TagDefinition['derived']
  alarm?: WorkingAlarm
  history?: WorkingHistory
  minWriteRole?: WriteRole
  permissives?: string[]
  interlocks?: string[]
}

export interface TagImportPreviewInput {
  lockedDeviceId?: string
  catalog: TagsJson
  rows: readonly ParsedTagRow[]
  headerRowIndex: number
  mapping: Readonly<Record<number, ImportFieldKey | null>>
  defaults?: TagImportDefaults
  twinCat?: { preserveExisting: ReadonlySet<ImportFieldKey> }
}

const ALARM_TEXT_FIELDS: ImportFieldKey[] = [
  'alarmEnabled', 'alarmHH', 'alarmH', 'alarmL', 'alarmLL', 'alarmOnState',
  'alarmDeadband', 'alarmDelaySec', 'alarmPriority', 'alarmSound',
]

const HISTORY_TEXT_FIELDS: ImportFieldKey[] = [
  'historyEnabled', 'historyMode', 'historyIntervalSec', 'historyDeadband', 'historyRetentionDays',
]

const MODBUS_PROPERTY_FIELDS: ImportFieldKey[] = [
  'modbusByteOrder', 'modbusScale', 'modbusBias', 'modbusWriteFunc',
]

/**
 * 以完整当前草稿为基础，按信号编号（区分大小写）逐字段合并导入行。
 * 新增、修改、未变化和错误分别标记；有任一错误时 `applicable` 为 false，
 * 调用方不得应用候选。
 */
export function buildTagImportPreview(input: TagImportPreviewInput): TagImportPreview {
  const { catalog, rows, headerRowIndex, mapping, lockedDeviceId, twinCat } = input
  const defaults = lockedDeviceId ? { ...input.defaults, deviceId: lockedDeviceId } : input.defaults ?? {}
  const header = rows[headerRowIndex]
  const headers = headersOf(rows, headerRowIndex)
  const blockers = [
    ...buildMappingIssues(headers, mapping),
    ...buildPolicyMappingBlockers(rows, headerRowIndex, mapping),
  ]
  const ownerColumns = headers.flatMap((label, index) =>
    resolveImportField(label, { siemensPlcTags: false }) === 'deviceId' ? [index] : [])
  if (!header) blockers.push('请选择有效的表头行。')
  const dataRows = header ? rows.slice(headerRowIndex + 1) : []
  if (header && dataRows.length === 0) {
    blockers.push('所选表头行之后没有数据行；请调整表头行或工作表。')
  }

  const columns = new Map<ImportFieldKey, number>()
  for (const [columnText, key] of Object.entries(mapping)) {
    if (!key || IMPORT_FIELD_LABEL[key] === undefined) continue
    const column = Number(columnText)
    if (!columns.has(key)) columns.set(key, column)
  }

  const devices = new Map(catalog.devices.map((device) => [device.id, device]))
  const tags = new Map(catalog.tags.map((tag) => [tag.id, tag]))
  const results: ImportRowResult[] = []
  const firstRows = new Map<string, ImportRowResult>()
  const committed = new Map<string, { added: boolean; before?: TagDefinition }>()
  const newTags: WorkingTag[] = []
  const updates = new Map<string, TagDefinition>()

  const columnName = (field: ImportFieldKey): string => {
    const column = columns.get(field)
    if (column === undefined) return '—'
    // TwinCAT 的表头由解析服务生成，CSV 和 Excel 则保留用户原表头以便定位。
    return twinCat ? IMPORT_FIELD_LABEL[field] : columnLabel(headers, column)
  }

  if (columns.has('id')) {
    for (const row of dataRows) {
      if (rowIsBlank(row, columns)) continue
      const outcome = processRow(row)
      results.push(outcome.result)
      if (!outcome.tag) continue

      const id = outcome.result.id
      if (!id) continue
      const first = firstRows.get(id)
      if (first && first !== outcome.result) {
        const message = `变量编号「${id}」与第 ${first.rowNumber} 行重复；整批不会应用，请删除或改正重复行。`
        outcome.result.errors.push({
          code: 'DUPLICATE_ID',
          severity: 'error',
          message,
          rowNumber: outcome.result.rowNumber,
          column: columnName('id'),
          field: 'id',
        })
        outcome.result.status = 'error'
        if (!first.errors.some((issue) => issue.code === 'DUPLICATE_ID')) {
          first.errors.push({
            code: 'DUPLICATE_ID',
            severity: 'error',
            message: `变量编号「${id}」与第 ${outcome.result.rowNumber} 行重复；整批不会应用，请删除或改正重复行。`,
            rowNumber: first.rowNumber,
            column: columnName('id'),
            field: 'id',
          })
        }
        first.status = 'error'
        revertCommit(id)
        continue
      }
      if (!first) firstRows.set(id, outcome.result)

      if (outcome.result.errors.length > 0) continue
      const existing = tags.get(id)
      if (!existing) {
        outcome.result.status = 'added'
        newTags.push(outcome.tag)
        committed.set(id, { added: true })
      } else if (outcome.result.changes.length > 0) {
        outcome.result.status = 'modified'
        const committedTag = commitTag(outcome.tag, existing, devices.get(existing.deviceId))
        updates.set(id, committedTag.tag)
        for (const warning of committedTag.warnings) {
          outcome.result.warnings.push({
            code: warning.code,
            severity: 'warn',
            message: warning.message,
            rowNumber: outcome.result.rowNumber,
            column: '—',
          })
        }
        committed.set(id, { added: false, before: existing })
      } else {
        outcome.result.status = 'unchanged'
      }
    }
  }

  const outTags = catalog.tags.map((tag) => {
    const update = updates.get(tag.id)
    return update ? structuredClone(update) : structuredClone(tag)
  })
  for (const tag of newTags) outTags.push(commitTag(tag).tag)
  const outCatalog: TagsJson = {
    schemaVersion: '1.0',
    devices: structuredClone(catalog.devices),
    tags: outTags,
  }

  const rowById = new Map<string, ImportRowResult>()
  for (const row of results) if (row.id) rowById.set(row.id, row)

  const baselineDerivedIssues = new Set(
    validateDerivedCatalog(catalog.tags).map((issue) => `${issue.tagId}\u0000${issue.message}`),
  )
  for (const derivedIssue of validateDerivedCatalog(outCatalog.tags)) {
    const row = rowById.get(derivedIssue.tagId)
    if (row) {
      if (row.errors.some((issue) => issue.message === derivedIssue.message)) continue
      row.errors.push({
        code: derivedIssue.field === 'access' ? 'DERIVED_READONLY' : 'INVALID_DERIVED',
        severity: 'error',
        message: derivedIssue.message,
        rowNumber: row.rowNumber,
        column: derivedIssue.field === 'access' ? columnName('access') : columnName('derived'),
        field: derivedIssue.field === 'access' ? 'access' : 'derived',
      })
      row.status = 'error'
      continue
    }
    const inputRow = derivedIssue.inputTagId ? rowById.get(derivedIssue.inputTagId) : undefined
    if (inputRow) {
      if (inputRow.errors.some((issue) => issue.message === derivedIssue.message)) continue
      inputRow.errors.push({
        code: 'INVALID_DERIVED',
        severity: 'error',
        message: derivedIssue.message,
        rowNumber: inputRow.rowNumber,
        column: columnName('access'),
        field: 'access',
      })
      inputRow.status = 'error'
      continue
    }
    if (!baselineDerivedIssues.has(`${derivedIssue.tagId}\u0000${derivedIssue.message}`) &&
        !blockers.includes(derivedIssue.message)) {
      blockers.push(derivedIssue.message)
    }
  }

  // 重导无变化的行也须报告仍存在的冲突。与本次文件无关的信号不列入预览。
  let conflicts = 0
  for (const overlap of findModbusOverlaps(outCatalog.tags, outCatalog.devices)) {
    const firstRow = rowById.get(overlap.firstId)
    const secondRow = rowById.get(overlap.secondId)
    if (!firstRow && !secondRow) continue
    conflicts += 1
    const sourceOf = (row: ImportRowResult | undefined) => row ? `源表第 ${row.rowNumber} 行` : '现有变量'
    const message = describeModbusOverlap(overlap, (id) => sourceOf(rowById.get(id)))
    for (const row of [firstRow, secondRow]) {
      if (!row) continue
      if (row.warnings.some((issue) => issue.code === 'MODBUS_OVERLAP' && issue.message === message)) continue
      row.warnings.push({
        code: 'MODBUS_OVERLAP',
        severity: 'warn',
        message,
        rowNumber: row.rowNumber,
        column: '通信地址',
        field: 'modbusOffset',
      })
    }
  }

  const errors = results.flatMap((row) => row.errors)
  const warnings = results.flatMap((row) => row.warnings)
  const counts = {
    added: results.filter((row) => row.status === 'added').length,
    modified: results.filter((row) => row.status === 'modified').length,
    unchanged: results.filter((row) => row.status === 'unchanged').length,
    errors: results.filter((row) => row.errors.length > 0).length,
    warnings: warnings.length,
  }
  const outputById = new Map(outTags.map(tag => [tag.id, tag]))
  const summary: TagImportSummary = {
    matched: results.filter((row) => row.id !== null && tags.has(row.id) && row.errors.length === 0).length,
    pendingAddress: results.filter((row) => {
      if (!row.id || row.errors.length > 0) return false
      const tag = outputById.get(row.id)
      if (!tag) return false
      if (tag.derived && !tag.derived.combineWithSource) return false
      switch (devices.get(tag.deviceId)?.protocol) {
        case 'beckhoff-ads': return !tag.address?.ads
        case 's7': return !tag.address?.s7
        default: return !tag.address?.modbus
      }
    }).length,
    unmatched: results.filter((row) => row.errors.some((issue) => issue.code === 'UNMATCHED_ID')).length,
    conflicts,
  }

  return {
    rows: results,
    catalog: outCatalog,
    counts,
    summary,
    errors,
    warnings,
    blockers,
    applicable: errors.length === 0 && blockers.length === 0,
  }

  function processRow(row: ParsedTagRow): { result: ImportRowResult; tag?: WorkingTag } {
    const result: ImportRowResult = {
      rowNumber: row.rowNumber,
      id: null,
      status: 'error',
      changes: [],
      errors: [],
      warnings: [],
    }

    const source = (field: ImportFieldKey): string | undefined => {
      if (existing && twinCat?.preserveExisting.has(field)) return undefined
      const column = columns.get(field)
      if (column === undefined) return undefined
      const cell = row.cells[column]
      if (isEmptyCell(cell)) return undefined
      return cellText(cell)
    }

    function addIssue(
      severity: 'error' | 'warn',
      code: string,
      message: string,
      field?: ImportFieldKey,
    ): void {
      const issue: ImportIssue = {
        code,
        severity,
        message,
        rowNumber: row.rowNumber,
        column: field ? columnName(field) : '—',
      }
      if (field) issue.field = field
      if (severity === 'error') result.errors.push(issue)
      else result.warnings.push(issue)
    }

    function pushChange(
      field: ImportFieldKey,
      before: unknown,
      after: unknown,
      detail?: string,
    ): void {
      const change: ImportChange = {
        field,
        label: IMPORT_FIELD_LABEL[field],
        before: formatValue(before),
        after: formatValue(after),
      }
      if (detail) change.detail = detail
      result.changes.push(change)
    }

    const idColumn = columns.get('id')
    if (idColumn === undefined) {
      addIssue('error', 'MISSING_ID_MAPPING', '未映射「变量编号」列，无法匹配变量。')
      return { result }
    }
    const idCell = row.cells[idColumn]
    const id = cellText(idCell)
    if (!id) {
      addIssue('error', 'MISSING_ID', '本行缺少变量编号；新变量和更新都必须有编号。', 'id')
      return { result }
    }
    if (typeof idCell === 'boolean') {
      addIssue('error', 'INVALID_ID', '变量编号不能是布尔值。', 'id')
      return { result }
    }
    result.id = id
    if (typeof idCell === 'number') {
      addIssue(
        'warn',
        'ID_NUMERIC',
        `变量编号「${id}」在表格中是数字类型，前导零可能已被表格软件去掉；请核对是否应使用文本格式。`,
        'id',
      )
    }

    const existing = tags.get(id)
    result.deviceId = source('deviceId') ?? existing?.deviceId ?? defaults.deviceId ?? undefined
    if (lockedDeviceId) {
      // 即使用户忽略了原始归属列，单源导入也不能挪用其他来源的变量。
      const owners = [existing?.deviceId, source('deviceId'),
        ...ownerColumns.map(column => isEmptyCell(row.cells[column]) ? undefined : cellText(row.cells[column]))]
      const foreign = owners.find(owner => owner && owner !== lockedDeviceId)
      if (foreign) {
        result.deviceId = foreign
        addIssue('error', 'SOURCE_CONFLICT',
          `「${id}」属于其他数据源「${foreign}」。请改用「全部变量」批量导入，或仅保留「${lockedDeviceId}」的行。`, 'deviceId')
        return { result }
      }
    }
    // 补充地址表（没有数据类型列）不得用默认字段给未匹配编号新建信号。
    // 完整点表仍按既有规则新增。
    if (!existing && !columns.has('dataType')) {
      addIssue(
        'error',
        'UNMATCHED_ID',
        `当前点表没有编号「${id}」；这张表没有数据类型列，按补充地址表处理，不会自动新建变量。`
        + '请先在点表中建立变量，或改用包含名称、类型、权限、数据源的完整点表。',
        'id',
      )
      return { result }
    }
    const tag: WorkingTag = existing
      ? structuredClone(existing) as unknown as WorkingTag
      : { id }

    // 数据类型优先解析，后续初始值与地址检查都依赖它。
    const dataTypeRaw = source('dataType')
    if (dataTypeRaw !== undefined) {
      const parsed = normalizeDataType(dataTypeRaw)
      if (!parsed.ok) addIssue('error', 'INVALID_DATA_TYPE', parsed.message, 'dataType')
      else {
        if (existing && existing.dataType !== parsed.value) {
          addIssue(
            'error',
            'DATA_TYPE_CHANGED',
            `类型冲突：原变量为 ${tagTypeLabel(existing.dataType)}，文件为 ${tagTypeLabel(parsed.value)}。请核对类型，原变量未修改。`,
            'dataType',
          )
        }
        if (tag.dataType !== parsed.value) {
          pushChange('dataType', existing ? tagTypeLabel(existing.dataType) : undefined, tagTypeLabel(parsed.value))
          tag.dataType = parsed.value
        }
      }
    }

    applyText('name', 'name')
    applyText('group', 'group')
    applyText('unit', 'unit')
    applyText('format', 'format')

    const accessRaw = source('access')
    if (accessRaw !== undefined) {
      const parsed = normalizeAccess(accessRaw)
      if (!parsed.ok) addIssue('error', 'INVALID_ACCESS', parsed.message, 'access')
      else if (tag.access !== parsed.value) {
        pushChange('access', existing?.access, parsed.value)
        tag.access = parsed.value
      }
    }

    applyWritePolicy()

    const deviceRaw = source('deviceId')
    if (deviceRaw !== undefined) {
      if (!devices.has(deviceRaw)) {
        addIssue(
          'error',
          'UNKNOWN_DEVICE',
          `数据源编号「${deviceRaw}」不在当前工程数据源清单中；请先在数据源视图建立数据源。`,
          'deviceId',
        )
      } else if (existing && existing.deviceId !== deviceRaw) {
        addIssue('error', 'SOURCE_CONFLICT',
          `编号「${id}」已属于「${existing.deviceId}」，与文件中的「${deviceRaw}」不一致。请核对数据源编号。`, 'deviceId')
      } else if (tag.deviceId !== deviceRaw) {
        pushChange('deviceId', existing?.deviceId, deviceRaw)
        tag.deviceId = deviceRaw
      }
    }

    const qualityRaw = source('initialQuality')
    if (qualityRaw !== undefined) {
      const parsed = normalizeQuality(qualityRaw)
      if (!parsed.ok) addIssue('error', 'INVALID_INITIAL_QUALITY', parsed.message, 'initialQuality')
      else if (tag.initialQuality !== parsed.value) {
        pushChange('initialQuality', existing?.initialQuality, parsed.value)
        tag.initialQuality = parsed.value
      }
    }

    const initialRaw = source('initialValue')
    if (initialRaw !== undefined) {
      const incomingType = twinCat && existing && dataTypeRaw === undefined
        ? normalizeDataType(cellText(row.cells[columns.get('dataType') ?? -1]))
        : undefined
      if (incomingType?.ok && incomingType.value !== tag.dataType) {
        addIssue('error', 'INITIAL_VALUE_TYPE_MISMATCH',
          '文件中的数据类型与保留的类型不同。请同时保留原初始值，或使用文件中的数据类型。', 'initialValue')
      } else if (!tag.dataType) {
        addIssue(
          'error',
          'INITIAL_VALUE_NEEDS_TYPE',
          '提供了初始值但无法确定数据类型；请先映射或填写「数据类型」。',
          'initialValue',
        )
      } else {
        const parsed = parseInitialValue(initialRaw, tag.dataType)
        if (!parsed.ok) addIssue('error', 'INVALID_INITIAL_VALUE', parsed.message, 'initialValue')
        else if (!Object.is(existing?.initialValue, parsed.value)) {
          pushChange('initialValue', existing?.initialValue, parsed.value)
          tag.initialValue = parsed.value
        }
      }
    }

    if (existing && tag.dataType && !initialValueMatchesType(tag.initialValue, tag.dataType)) {
      addIssue(
        'error',
        'INITIAL_VALUE_TYPE_MISMATCH',
        `初始值 ${formatValue(tag.initialValue)} 与数据类型 ${tagTypeLabel(tag.dataType)} 不兼容；请同时修改初始值或保持原类型。`,
        'initialValue',
      )
    }

    // 统一默认值只补新增信号的必填项；已有信号的空白单元格保持原值。
    if (!existing) {
      if (twinCat && !tag.name) {
        tag.name = id.slice(id.lastIndexOf('.') + 1)
        pushChange('name', undefined, tag.name, '文件没有说明，建议使用变量名')
      }
      const defaultAccess = twinCat ? 'ro' : defaults.access
      if (tag.access === undefined && defaultAccess) {
        tag.access = defaultAccess
        pushChange('access', undefined, defaultAccess)
      }
      if (tag.deviceId === undefined && defaults.deviceId) {
        if (!devices.has(defaults.deviceId)) {
          addIssue(
            'error',
            'DEFAULT_DEVICE_UNKNOWN',
            `统一默认数据源「${defaults.deviceId}」不在当前工程数据源清单中。`,
            'deviceId',
          )
        } else {
          tag.deviceId = defaults.deviceId
          pushChange('deviceId', undefined, defaults.deviceId)
        }
      }
    }

    let address: WorkingAddress | undefined
    let addressTouched = false
    const ensureAddress = (): WorkingAddress => {
      if (!address) address = structuredClone(tag.address ?? {}) as WorkingAddress
      return address
    }

    const derivedRaw = source('derived')
    if (derivedRaw !== undefined) {
      const parsedDerived = parseDerivedRuleText(derivedRaw, tag.dataType)
      if (!parsedDerived.ok) {
        addIssue('error', 'INVALID_DERIVED', parsedDerived.message, 'derived')
      } else {
        if (canonicalJson(existing?.derived ?? null) !== canonicalJson(parsedDerived.value)) {
          pushChange(
            'derived',
            existing?.derived ? JSON.stringify(existing.derived) : undefined,
            JSON.stringify(parsedDerived.value),
          )
        }
        tag.derived = parsedDerived.value
      }
    }
    const effectiveDerived = tag.derived ?? existing?.derived
    const effectiveAccessPreAddress = tag.access ?? existing?.access
    if (effectiveDerived && effectiveAccessPreAddress && effectiveAccessPreAddress !== 'ro') {
      addIssue('error', 'DERIVED_READONLY', '派生变量只能设为只读（ro）。', 'access')
    }

    const effectiveDeviceIdForS7 = tag.deviceId ?? existing?.deviceId
    const effectiveDeviceForS7 = effectiveDeviceIdForS7 ? devices.get(effectiveDeviceIdForS7) : undefined
    const isS7Device = effectiveDeviceForS7?.protocol === 's7'
    const prevS7 = existing?.address?.s7
    const s7Raw = source('s7Spec')
    const s7LenRaw = source('s7StringLength')
    const s7ScaleRaw = source('s7Scale')
    const s7BiasRaw = source('s7Bias')
    const hasS7Input = s7Raw !== undefined || s7LenRaw !== undefined || s7ScaleRaw !== undefined || s7BiasRaw !== undefined
    if (hasS7Input || (isS7Device && prevS7) || isS7Device) {
      let s7FieldError = false
      const nextS7: NonNullable<WorkingAddress['s7']> = prevS7 ? { ...prevS7 } : {}
      const effectiveSpec = s7Raw ?? prevS7?.spec
      if (s7Raw !== undefined) nextS7.spec = s7Raw

      if (s7LenRaw !== undefined) {
        const parsedLen = parseIntegerText(s7LenRaw)
        if (!parsedLen.ok || parsedLen.value < 1 || parsedLen.value > 254) {
          addIssue('error', 'INVALID_S7_STRING_LENGTH', 'S7 字符串长度需为 1–254 之间的整数。', 's7StringLength')
          s7FieldError = true
        } else {
          nextS7.stringLength = parsedLen.value
        }
      }
      if (s7ScaleRaw !== undefined) {
        const parsedScale = parseNumberText(s7ScaleRaw)
        if (!parsedScale.ok || parsedScale.value === 0) {
          addIssue('error', 'INVALID_S7_SCALE', 'S7 比例必须为非零有限数字。', 's7Scale')
          s7FieldError = true
        } else {
          nextS7.scale = parsedScale.value
        }
      }
      if (s7BiasRaw !== undefined) {
        const parsedBias = parseNumberText(s7BiasRaw)
        if (!parsedBias.ok) {
          addIssue('error', 'INVALID_S7_BIAS', 'S7 偏置必须为有限数字。', 's7Bias')
          s7FieldError = true
        } else {
          nextS7.bias = parsedBias.value
        }
      }

      if (!s7FieldError) {
        if (!effectiveSpec) {
          if (hasS7Input) {
            addIssue('error', 'S7_INCOMPLETE', '配置 S7 字符串长度、比例或偏置前需填写 S7 地址。', 's7Spec')
          } else if (isS7Device && (!effectiveDerived || effectiveDerived.combineWithSource === true)) {
            addIssue('error', 'S7_INCOMPLETE', '属于西门子 S7 数据源的变量缺少 S7 地址。', 's7Spec')
          }
        } else {
          const check = checkS7Spec(effectiveSpec, tag.dataType ?? 'string', {
            stringLength: nextS7.stringLength,
            scale: nextS7.scale,
            bias: nextS7.bias,
            strictS7Device: isS7Device,
          })
          if (check.error) {
            addIssue('error', 'INVALID_S7_ADDRESS', check.error, 's7Spec')
          } else {
            if (check.warning) addIssue('warn', 'S7_ADDRESS_UNVERIFIED', check.warning, 's7Spec')
            if (isS7Device && tag.dataType) {
              const parsed = parseS7Address({
                spec: effectiveSpec,
                ...(nextS7.stringLength !== undefined ? { stringLength: nextS7.stringLength } : {}),
                ...(nextS7.scale !== undefined ? { scale: nextS7.scale } : {}),
                ...(nextS7.bias !== undefined ? { bias: nextS7.bias } : {}),
              }, tag.dataType)
              if (parsed.ok && parsed.mapping.area === 'I' && ((tag.access ?? existing?.access) === 'rw' || (tag.access ?? existing?.access) === 'wo')) {
                addIssue('error', 'S7_INPUT_READONLY', 'S7 过程输入区（I）只能读取，不能设为读写或只写。', 'access')
              }
            }
            if (!isS7Device && nextS7.stringLength !== undefined && tag.dataType && tag.dataType !== 'string') {
              addIssue('error', 'INVALID_S7_STRING_LENGTH', 'S7 字符串长度仅可用于字符串（string）类型。', 's7StringLength')
            }
            if (!isS7Device && (tag.dataType === 'bool' || tag.dataType === 'string') &&
                ((nextS7.scale !== undefined && nextS7.scale !== 1) || (nextS7.bias !== undefined && nextS7.bias !== 0))) {
              addIssue('error', 'INVALID_S7_SCALE', '布尔和字符串信号只能使用默认比例（1）和偏置（0）。', 's7Scale')
            }
            let changed = false
            if (prevS7?.spec !== nextS7.spec) {
              pushChange('s7Spec', prevS7?.spec, nextS7.spec)
              changed = true
            }
            if (prevS7?.stringLength !== nextS7.stringLength) {
              pushChange('s7StringLength', prevS7?.stringLength, nextS7.stringLength)
              changed = true
            }
            if (prevS7?.scale !== nextS7.scale) {
              pushChange('s7Scale', prevS7?.scale, nextS7.scale)
              changed = true
            }
            if (prevS7?.bias !== nextS7.bias) {
              pushChange('s7Bias', prevS7?.bias, nextS7.bias)
              changed = true
            }
            if (changed) {
              ensureAddress().s7 = nextS7
              addressTouched = true
            }
          }
        }
      }
    }

    const prevAds = existing?.address?.ads
    const symbolPath = source('adsSymbolPath') ?? prevAds?.symbolPath
    const rawType = source('adsRawType') ?? prevAds?.rawType
    const ads = { ...prevAds, symbolPath, rawType }
    for (const [field, key] of [
      ['adsStringLength', 'stringLength'], ['adsSourceIndexGroup', 'sourceIndexGroup'],
      ['adsSourceIndexOffset', 'sourceIndexOffset'],
    ] as const) {
      const raw = source(field)
      if (raw === undefined) continue
      const number = parseIntegerText(raw)
      const length = key === 'stringLength'
      if (!number.ok || number.value < (length ? 1 : 0) || number.value > (length ? 65535 : 4294967295)) {
        addIssue('error', 'INVALID_ADS_NUMBER', '请核对 ADS 长度或索引范围。', field)
      } else if (ads[key] !== number.value) {
        pushChange(field, ads[key], number.value)
        ads[key] = number.value
      }
    }
    if (symbolPath || rawType || ads.stringLength != null || ads.sourceIndexGroup != null || ads.sourceIndexOffset != null) {
      if (!symbolPath || !rawType) {
        addIssue('error', 'ADS_INCOMPLETE', '请同时填写 ADS 变量路径和原始类型。', 'adsSymbolPath')
      } else {
        const mapped = mapAdsRawTypeToHmi(rawType)
        if (!mapped.ok || mapped.dataType !== tag.dataType) {
          const message = mapped.ok && tag.dataType
            ? adsTypeMismatchMessage(mapped, tag.dataType)
            : 'ADS 原始类型与变量类型冲突，请核对。'
          addIssue('error', 'ADS_TYPE_CONFLICT', message, 'adsRawType')
        }
        if (symbolPath !== prevAds?.symbolPath) pushChange('adsSymbolPath', prevAds?.symbolPath, symbolPath)
        if (rawType !== prevAds?.rawType) pushChange('adsRawType', prevAds?.rawType, rawType)
        ensureAddress().ads = { ...ads, symbolPath, rawType }
        addressTouched = true
      }
    } else if (
      tag.deviceId &&
      devices.get(tag.deviceId)?.protocol === 'beckhoff-ads' &&
      (!effectiveDerived || effectiveDerived.combineWithSource === true)
    ) {
      addIssue('error', 'ADS_INCOMPLETE', `缺少 ADS 地址，请补充变量路径和原始类型，或改用「${ADS_READ_LABEL}」。`, 'adsSymbolPath')
    }

    applyModbus()

    const effectiveModbus = address?.modbus ?? tag.address?.modbus ?? existing?.address?.modbus
    const effectiveAccess = tag.access ?? existing?.access
    const effectiveDeviceId = tag.deviceId ?? existing?.deviceId
    const effectiveDevice = effectiveDeviceId ? devices.get(effectiveDeviceId) : undefined
    if (isModbusDevice(effectiveDevice) && effectiveModbus?.area
      && (effectiveModbus.area === 'discreteInput' || effectiveModbus.area === 'inputRegister')
      && (effectiveAccess === 'rw' || effectiveAccess === 'wo')
      && !result.errors.some((issue) => issue.field === 'modbusArea')) {
      addIssue(
        'error',
        'MODBUS_AREA',
        '离散输入和输入寄存器为 Modbus 只读区，读写或只写变量请改用线圈或保持寄存器，或将权限改为只读。',
        'modbusArea',
      )
    }
    if (effectiveModbus?.bitOffset !== undefined && effectiveAccess === 'wo') {
      addIssue(
        'error',
        'HMI011',
        '寄存器按位解析（bitOffset）不支持只写（wo）点位，请改为只读（ro）或清除位偏移。',
        'modbusBitOffset',
      )
    }

    if (addressTouched && address) {
      if (address.modbus && (address.modbus.area === undefined || address.modbus.offset === undefined)) {
        addIssue(
          'error',
          'MODBUS_INCOMPLETE',
          'Modbus 地址必须同时包含区域和从 0 起的偏移，当前配置不完整。',
          address.modbus.offset === undefined ? 'modbusOffset' : 'modbusArea',
        )
      } else if (!address.s7 && !address.modbus && !address.ads) {
        addIssue('error', 'ADDRESS_EMPTY', '地址配置为空，请填写与数据源协议匹配的地址。', 's7Spec')
      } else {
        tag.address = address as TagAddress
      }
    }

    applyAlarm()
    applyHistory()

    if (twinCat && !effectiveDerived && !tag.address?.modbus && !tag.address?.s7 && !tag.address?.ads) {
      addIssue('warn', 'ADDRESS_NOT_PROVIDED', '待补地址。变量文件未提供通信地址。')
    }

    if (!existing) {
      if (!tag.name) {
        addIssue('error', 'MISSING_NAME', '新增变量缺少名称；请映射「变量名称」或填写该单元格。', 'name')
      }
      if (!tag.dataType) {
        addIssue('error', 'MISSING_DATA_TYPE', '新增变量缺少数据类型。', 'dataType')
      }
      if (!tag.access) {
        addIssue(
          'error',
          'MISSING_ACCESS',
          '新增变量缺少读写权限；请映射该列或在上方明确选择统一默认值（不会自动授予写权限）。',
          'access',
        )
      }
      if (!tag.deviceId) {
        addIssue(
          'error',
          'MISSING_DEVICE',
          '新增变量缺少数据源编号；请映射该列或在上方明确选择统一默认数据源。',
          'deviceId',
        )
      }
    }

    return result.errors.length > 0 ? { result } : { result, tag }

    function applyText(field: ImportFieldKey, key: 'name' | 'group' | 'unit' | 'format'): void {
      const value = source(field)
      if (value === undefined) return
      const before = existing?.[key]
      if (before === value && tag[key] === value) return
      if (tag[key] !== value) {
        pushChange(field, before, value)
        tag[key] = value
      }
    }

    function applyModbus(): void {
      const areaRaw = source('modbusArea')
      const addressRaw = source('modbusAddress')
      const offsetRaw = source('modbusOffset')
      const bitOffsetRaw = source('modbusBitOffset')
      const rawTypeRaw = source('modbusRawType')
      const propertyValues = new Map<ImportFieldKey, string>()
      for (const field of MODBUS_PROPERTY_FIELDS) {
        const value = source(field)
        if (value !== undefined) propertyValues.set(field, value)
      }
      if (areaRaw === undefined && addressRaw === undefined && offsetRaw === undefined
        && bitOffsetRaw === undefined && rawTypeRaw === undefined && propertyValues.size === 0) {
        return
      }

      const existingModbus = existing?.address?.modbus
      let offset: number | undefined
      let derivedArea: ModbusArea | undefined
      let area: ModbusArea | undefined
      let detail: string | undefined
      let blocked = false
      let rawTypeProvided = false
      let rawTypeValue: ModbusRawType | undefined
      let rawTypeClear = false
      let bitOffsetProvided = false
      let bitOffsetValue: number | undefined

      if (rawTypeRaw !== undefined) {
        rawTypeProvided = true
        const parsed = normalizeRawType(rawTypeRaw)
        if (!parsed.ok) {
          addIssue('error', 'INVALID_MODBUS_RAW_TYPE', parsed.message, 'modbusRawType')
          blocked = true
        } else if (parsed.value === null) {
          rawTypeClear = true
        } else {
          rawTypeValue = parsed.value
        }
      }

      if (bitOffsetRaw !== undefined) {
        const parsed = parseIntegerText(bitOffsetRaw)
        if (!parsed.ok || parsed.value < 0 || parsed.value > 15) {
          addIssue(
            'error',
            'INVALID_MODBUS_BIT_OFFSET',
            `寄存器位偏移「${bitOffsetRaw}」无效；须为 0–15 之间的整数（LSB=0）。`,
            'modbusBitOffset',
          )
          blocked = true
        } else {
          bitOffsetProvided = true
          bitOffsetValue = parsed.value
        }
      }

      if (addressRaw !== undefined) {
        if (!defaults.modbusMode) {
          addIssue(
            'error',
            'MODBUS_MODE_REQUIRED',
            `检测到 Modbus 地址「${addressRaw}」，但未选择编号方式；请在上方明确选择（例如 40001 → 保持寄存器偏移 0），不会自动换算。`,
            'modbusAddress',
          )
          blocked = true
        } else {
          const parsed = parseModbusAddress(addressRaw, defaults.modbusMode)
          if (!parsed.ok) {
            addIssue('error', 'INVALID_MODBUS_ADDRESS', parsed.message, 'modbusAddress')
            blocked = true
          } else {
            offset = parsed.value.offset
            derivedArea = parsed.value.area
            detail = `原文 ${addressRaw} · ${describeModbusMode(defaults.modbusMode)} → 偏移 ${offset}`
          }
        }
      }

      if (offsetRaw !== undefined) {
        const parsed = parseZeroBasedOffset(offsetRaw)
        if (!parsed.ok) {
          addIssue('error', 'INVALID_MODBUS_OFFSET', parsed.message, 'modbusOffset')
          blocked = true
        } else if (offset !== undefined && offset !== parsed.value) {
          addIssue(
            'error',
            'MODBUS_ADDRESS_CONFLICT',
            `地址列解释为偏移 ${offset}，偏移列却是 ${parsed.value}；两者不一致，整行不会应用。`,
            'modbusOffset',
          )
          blocked = true
        } else {
          offset = parsed.value
          if (!detail) detail = `原文 ${offsetRaw} · 从 0 起的偏移 ${offset}`
        }
      }

      if (areaRaw !== undefined) {
        const parsed = normalizeModbusArea(areaRaw)
        if (!parsed.ok) {
          addIssue('error', 'INVALID_MODBUS_AREA', parsed.message, 'modbusArea')
          blocked = true
        } else {
          area = parsed.value
        }
      }
      if (derivedArea !== undefined) {
        if (area !== undefined && area !== derivedArea) {
          addIssue(
            'error',
            'MODBUS_AREA_CONFLICT',
            `区域列是「${area}」，但地址按所选编号规则属于「${derivedArea}」；请改正其一。`,
            'modbusArea',
          )
          blocked = true
        } else {
          area = derivedArea
        }
      }
      if (area === undefined) area = existingModbus?.area ?? defaults.modbusArea ?? undefined

      if (!blocked && rawTypeProvided && !rawTypeClear && area !== undefined && isBitArea(area)) {
        addIssue(
          'error',
          'INVALID_MODBUS_RAW_TYPE',
          '数字量区不能设置寄存器原始类型；请把该格留空/写“随变量类型”，或改用寄存器区。',
          'modbusRawType',
        )
        blocked = true
      }
      if (!blocked && bitOffsetProvided && area !== undefined && isBitArea(area)) {
        addIssue(
          'error',
          'INVALID_MODBUS_BIT_OFFSET',
          '数字量区按位寻址，不能设置寄存器位偏移；请把该格留空或改用保持寄存器/输入寄存器。',
          'modbusBitOffset',
        )
        blocked = true
      }

      if (!blocked && offset !== undefined) {
        if (area === undefined) {
          addIssue(
            'error',
            'MODBUS_AREA_REQUIRED',
            '无法确定 Modbus 区域；请映射「Modbus 区域」或在上方明确选择统一默认区域。',
            'modbusArea',
          )
          blocked = true
        } else {
          const next = ensureAddress()
          const modbus = next.modbus ? { ...next.modbus } : {}
          if (modbus.area !== area) {
            pushChange('modbusArea', existingModbus?.area, area)
            modbus.area = area
          }
          if (modbus.offset !== offset) {
            pushChange('modbusOffset', existingModbus?.offset, offset, detail)
            modbus.offset = offset
          }
          next.modbus = modbus as NonNullable<WorkingAddress['modbus']>
          addressTouched = true
        }
      } else if (!blocked && areaRaw !== undefined) {
        if (!existingModbus) {
          addIssue(
            'error',
            'MODBUS_OFFSET_REQUIRED',
            '新变量只提供了 Modbus 区域，缺少地址或偏移；无法建立不完整地址。',
            'modbusOffset',
          )
          blocked = true
        } else if (area !== undefined && area !== existingModbus.area) {
          const next = ensureAddress()
          next.modbus = { ...(next.modbus ?? existingModbus), area }
          addressTouched = true
          pushChange('modbusArea', existingModbus.area, area)
        }
      }

      const hasModbus = Boolean(address?.modbus ?? existingModbus)
      if (!blocked && rawTypeProvided && !hasModbus) {
        addIssue(
          'error',
          'MODBUS_INCOMPLETE',
          '提供了寄存器原始类型，但没有可用的 Modbus 地址与区域；请同时提供区域和从 0 起的偏移。',
          'modbusRawType',
        )
        blocked = true
      }
      if (!blocked && bitOffsetProvided && !hasModbus) {
        addIssue(
          'error',
          'MODBUS_INCOMPLETE',
          '提供了寄存器位偏移，但没有可用的 Modbus 地址与区域；请同时提供区域和从 0 起的偏移。',
          'modbusBitOffset',
        )
        blocked = true
      }
      if (!blocked && (rawTypeProvided || bitOffsetProvided || propertyValues.size > 0)) {
        if (!hasModbus) {
          addIssue(
            'error',
            'MODBUS_INCOMPLETE',
            '提供了 Modbus 字节序/比例/偏置/写功能码，但没有可用的 Modbus 地址与区域。',
            propertyValues.keys().next().value,
          )
          return
        }
        const next = ensureAddress()
        const modbus = next.modbus ? { ...next.modbus } : { ...(existingModbus ?? {}) }
        if (rawTypeProvided) {
          if (rawTypeClear) {
            if (modbus.rawType !== undefined) {
              pushChange('modbusRawType', rawTypeLabel(modbus.rawType), '随变量类型')
              delete modbus.rawType
              addressTouched = true
            }
          } else if (rawTypeValue !== undefined && modbus.rawType !== rawTypeValue) {
            pushChange(
              'modbusRawType',
              modbus.rawType ? rawTypeLabel(modbus.rawType) : undefined,
              rawTypeLabel(rawTypeValue),
            )
            modbus.rawType = rawTypeValue
            addressTouched = true
          }
        }
        if (bitOffsetProvided && bitOffsetValue !== undefined && modbus.bitOffset !== bitOffsetValue) {
          pushChange('modbusBitOffset', existingModbus?.bitOffset, bitOffsetValue)
          modbus.bitOffset = bitOffsetValue
          addressTouched = true
        }
        for (const [field, text] of propertyValues) {
          if (field === 'modbusByteOrder') {
            const parsed = normalizeByteOrder(text)
            if (!parsed.ok) addIssue('error', 'INVALID_BYTE_ORDER', parsed.message, field)
            else if (modbus.byteOrder !== parsed.value) {
              pushChange(field, existingModbus?.byteOrder, parsed.value)
              modbus.byteOrder = parsed.value
              addressTouched = true
            }
          } else if (field === 'modbusScale') {
            const parsed = parseNumberText(text)
            if (!parsed.ok) addIssue('error', 'INVALID_MODBUS_SCALE', parsed.message, field)
            else if (parsed.value === 0) {
              addIssue('error', 'INVALID_MODBUS_SCALE', 'Modbus 比例不能为 0。', field)
            } else if (modbus.scale !== parsed.value) {
              pushChange(field, existingModbus?.scale, parsed.value)
              modbus.scale = parsed.value
              addressTouched = true
            }
          } else if (field === 'modbusBias') {
            const parsed = parseNumberText(text)
            if (!parsed.ok) addIssue('error', 'INVALID_MODBUS_BIAS', parsed.message, field)
            else if (modbus.bias !== parsed.value) {
              pushChange(field, existingModbus?.bias, parsed.value)
              modbus.bias = parsed.value
              addressTouched = true
            }
          } else if (field === 'modbusWriteFunc') {
            const parsed = normalizeWriteFunc(text)
            if (!parsed.ok) addIssue('error', 'INVALID_WRITE_FUNC', parsed.message, field)
            else if (modbus.writeFunc !== parsed.value) {
              pushChange(field, existingModbus?.writeFunc, parsed.value)
              modbus.writeFunc = parsed.value
              addressTouched = true
            }
          }
        }
        if (addressTouched) next.modbus = modbus
      }

      // 区域切到位区时，已有 rawType 与 bitOffset 必须清除；文件明确提供的情况已在上面拦截。
      if (!blocked && area !== undefined && isBitArea(area)) {
        const next = ensureAddress()
        const modbus = next.modbus ? { ...next.modbus } : { ...(existingModbus ?? {}) }
        if (modbus.rawType !== undefined) {
          pushChange(
            'modbusRawType',
            rawTypeLabel(modbus.rawType),
            '随变量类型',
            '数字量区不配置寄存器原始类型，已随区域切换清除',
          )
          delete modbus.rawType
          addressTouched = true
          next.modbus = modbus
        }
        if (modbus.bitOffset !== undefined) {
          pushChange(
            'modbusBitOffset',
            modbus.bitOffset,
            undefined,
            '数字量区按位寻址，已随区域切换清除寄存器位偏移',
          )
          delete modbus.bitOffset
          addressTouched = true
          next.modbus = modbus
        }
      }

      const effectiveModbus = address?.modbus ?? existingModbus
      const addressAffected = addressTouched || dataTypeRaw !== undefined || deviceRaw !== undefined || accessRaw !== undefined
      if (!blocked && effectiveModbus && addressAffected
        && effectiveModbus.area !== undefined && effectiveModbus.offset !== undefined) {
        const effectiveType = tag.dataType ?? existing?.dataType
        const effectiveDeviceId = tag.deviceId ?? existing?.deviceId
        const effectiveDevice = effectiveDeviceId ? devices.get(effectiveDeviceId) : undefined
        if (effectiveType && effectiveDeviceId) {
          const occupancy = modbusOccupancy(
            effectiveModbus as NonNullable<TagAddress['modbus']>,
            effectiveType,
            effectiveDevice,
          )
          for (const change of result.changes) {
            if (change.field !== 'modbusArea' && change.field !== 'modbusOffset'
              && change.field !== 'modbusBitOffset' && change.field !== 'modbusRawType') {
              continue
            }
            const suffix = `占用 ${occupancy.rangeText}`
            if (change.detail?.includes(suffix)) continue
            change.detail = change.detail ? `${change.detail} · ${suffix}` : suffix
          }
          const importFieldByProblem: Record<string, ImportFieldKey> = {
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
          const codeByProblem: Record<string, string> = {
            area: 'MODBUS_AREA',
            offset: 'MODBUS_OFFSET',
            rawType: 'MODBUS_RAW_TYPE',
            byteOrder: 'MODBUS_BYTE_ORDER',
            scale: 'MODBUS_SCALE',
            bias: 'MODBUS_BIAS',
            writeFunc: 'MODBUS_WRITE_FUNC',
            bitOffset: 'MODBUS_BIT_OFFSET',
            dataType: 'MODBUS_DATA_TYPE',
          }
          for (const problem of modbusAddressProblems({
            address: effectiveModbus as NonNullable<TagAddress['modbus']>,
            dataType: effectiveType,
            access: tag.access ?? existing?.access,
            device: effectiveDevice,
          })) {
            const field = importFieldByProblem[problem.field]
            if (!field) continue
            const already = result.errors.some((issue) => issue.field === field)
            if (problem.severity === 'error') {
              if (!already) {
                addIssue('error', codeByProblem[problem.field] ?? 'MODBUS_ADDRESS', problem.message, field)
              }
            } else if (!result.warnings.some((issue) => issue.message === problem.message)) {
              addIssue('warn', `MODBUS_ADVICE_${problem.field.toUpperCase()}`, problem.message, field)
            }
          }
        }
      }
    }

    function applyAlarm(): void {
      const involved = ALARM_TEXT_FIELDS.some((field) => source(field) !== undefined)
      if (!involved) return
      let alarm: WorkingAlarm = existing?.alarm ? { ...existing.alarm } : {}
      let touched = false

      const setAlarm = <K extends keyof WorkingAlarm>(field: ImportFieldKey, key: K, value: WorkingAlarm[K]) => {
        if (Object.is(alarm[key], value)) return
        pushChange(field, existing?.alarm?.[key], value)
        alarm = { ...alarm, [key]: value }
        touched = true
      }

      const enabledRaw = source('alarmEnabled')
      if (enabledRaw !== undefined) {
        const parsed = parseBooleanText(enabledRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_ALARM_ENABLED', parsed.message, 'alarmEnabled')
        else setAlarm('alarmEnabled', 'enabled', parsed.value)
      }
      for (const [field, key] of [
        ['alarmHH', 'hh'], ['alarmH', 'h'], ['alarmL', 'l'], ['alarmLL', 'll'],
      ] as const) {
        const raw = source(field)
        if (raw === undefined) continue
        const parsed = parseNumberText(raw)
        if (!parsed.ok) addIssue('error', `INVALID_${field.toUpperCase()}`, parsed.message, field)
        else setAlarm(field, key, parsed.value)
      }
      const onStateRaw = source('alarmOnState')
      if (onStateRaw !== undefined) {
        const parsed = parseBooleanText(onStateRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_ALARM_ON_STATE', parsed.message, 'alarmOnState')
        else setAlarm('alarmOnState', 'onState', parsed.value)
      }
      for (const [field, key, label] of [
        ['alarmDeadband', 'deadband', '报警死区'],
        ['alarmDelaySec', 'delaySec', '报警条件持续时间（秒）'],
      ] as const) {
        const raw = source(field)
        if (raw === undefined) continue
        const parsed = parseNumberText(raw)
        if (!parsed.ok) addIssue('error', `INVALID_${field.toUpperCase()}`, parsed.message, field)
        else if (parsed.value < 0) {
          addIssue('error', `INVALID_${field.toUpperCase()}`, `${label}不能为负数。`, field)
        } else setAlarm(field, key, parsed.value)
      }
      const priorityRaw = source('alarmPriority')
      if (priorityRaw !== undefined) {
        const parsed = normalizePriority(priorityRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_ALARM_PRIORITY', parsed.message, 'alarmPriority')
        else setAlarm('alarmPriority', 'priority', parsed.value)
      }
      const soundRaw = source('alarmSound')
      if (soundRaw !== undefined) setAlarm('alarmSound', 'sound', soundRaw)

      if (touched) {
        if (alarm.enabled === undefined) {
          addIssue(
            'error',
            'ALARM_ENABLED_REQUIRED',
            '提供了报警配置，但缺少「报警启用」开关；请明确填写 是/否。',
            'alarmEnabled',
          )
        } else {
          tag.alarm = alarm as TagAlarm
          if (alarm.enabled) {
            const hh = alarm.hh
            const h = alarm.h
            const l = alarm.l
            const ll = alarm.ll
            if ((hh !== null && hh !== undefined && h !== null && h !== undefined && hh < h)
              || (h !== null && h !== undefined && l !== null && l !== undefined && h < l)
              || (l !== null && l !== undefined && ll !== null && ll !== undefined && l < ll)) {
              addIssue(
                'warn',
                'ALARM_ORDER',
                '报警阈值顺序应为 高高限 ≥ 高限 ≥ 低限 ≥ 低低限；请核对配置。',
                'alarmHH',
              )
            }
            if (alarm.hh == null && alarm.h == null && alarm.l == null && alarm.ll == null
              && alarm.onState == null) {
              addIssue(
                'warn',
                'ALARM_WITHOUT_TRIGGER',
                '报警已启用，但没有阈值或开关量触发状态；该报警不会触发。',
                'alarmEnabled',
              )
            }
          }
        }
      }
    }

    function applyHistory(): void {
      const involved = HISTORY_TEXT_FIELDS.some((field) => source(field) !== undefined)
      if (!involved) return
      let history: WorkingHistory = existing?.history ? { ...existing.history } : {}
      let touched = false

      const setHistory = <K extends keyof WorkingHistory>(
        field: ImportFieldKey,
        key: K,
        value: WorkingHistory[K],
      ) => {
        if (Object.is(history[key], value)) return
        pushChange(field, existing?.history?.[key], value)
        history = { ...history, [key]: value }
        touched = true
      }

      const enabledRaw = source('historyEnabled')
      if (enabledRaw !== undefined) {
        const parsed = parseBooleanText(enabledRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_HISTORY_ENABLED', parsed.message, 'historyEnabled')
        else setHistory('historyEnabled', 'enabled', parsed.value)
      }
      const modeRaw = source('historyMode')
      if (modeRaw !== undefined) {
        const mode = token(modeRaw)
        if (mode === 'cov' || mode === '变化' || mode === '变化采样' || mode === '按变化') {
          setHistory('historyMode', 'mode', 'cov')
        } else if (mode === 'interval' || mode === '定时' || mode === '周期' || mode === '按周期' || mode === '定时采样') {
          setHistory('historyMode', 'mode', 'interval')
        } else {
          addIssue('error', 'INVALID_HISTORY_MODE', `历史模式「${modeRaw}」无法识别；可用 cov（变化采样）或 interval（定时采样）。`, 'historyMode')
        }
      }
      const intervalRaw = source('historyIntervalSec')
      if (intervalRaw !== undefined) {
        const parsed = parseNumberText(intervalRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_HISTORY_INTERVAL', parsed.message, 'historyIntervalSec')
        else if (parsed.value <= 0) addIssue('error', 'INVALID_HISTORY_INTERVAL', '历史周期必须大于 0 秒。', 'historyIntervalSec')
        else setHistory('historyIntervalSec', 'intervalSec', parsed.value)
      }
      const deadbandRaw = source('historyDeadband')
      if (deadbandRaw !== undefined) {
        const parsed = parseNumberText(deadbandRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_HISTORY_DEADBAND', parsed.message, 'historyDeadband')
        else if (parsed.value < 0) addIssue('error', 'INVALID_HISTORY_DEADBAND', '历史死区不能为负数。', 'historyDeadband')
        else setHistory('historyDeadband', 'deadband', parsed.value)
      }
      const retentionRaw = source('historyRetentionDays')
      if (retentionRaw !== undefined) {
        const parsed = parseIntegerText(retentionRaw)
        if (!parsed.ok) addIssue('error', 'INVALID_HISTORY_RETENTION', parsed.message, 'historyRetentionDays')
        else if (parsed.value < 1) addIssue('error', 'INVALID_HISTORY_RETENTION', '保留天数必须是不小于 1 的整数。', 'historyRetentionDays')
        else setHistory('historyRetentionDays', 'retentionDays', parsed.value)
      }

      if (!touched) return
      if (history.enabled === undefined) {
        addIssue(
          'error',
          'HISTORY_ENABLED_REQUIRED',
          '提供了历史记录配置，但缺少「历史启用」开关；请明确填写 是/否。',
          'historyEnabled',
        )
        return
      }
      if (history.enabled) {
        if (!history.mode) {
          addIssue(
            'error',
            'HISTORY_MODE_REQUIRED',
            '历史记录已启用，但缺少采样方式；请填写 cov（变化采样）或 interval（定时采样）。',
            'historyMode',
          )
        } else if (history.mode === 'interval' && (!history.intervalSec || history.intervalSec <= 0)) {
          addIssue(
            'error',
            'HISTORY_INTERVAL_REQUIRED',
            '定时历史记录需要大于 0 的采样周期。',
            'historyIntervalSec',
          )
        }
      }
      if (result.errors.length === 0) tag.history = history as TagHistory
    }

    function applyWritePolicy(): void {
      const roleRaw = source('minWriteRole')
      if (roleRaw !== undefined) {
        const parsed = parseWriteRole(roleRaw)
        if (!parsed.ok) {
          addIssue('error', 'INVALID_MIN_WRITE_ROLE', parsed.message, 'minWriteRole')
        } else if (!existing) {
          tag.minWriteRole = parsed.value
          pushChange('minWriteRole', undefined, parsed.value)
        } else {
          const current = existing.minWriteRole ?? 'operator'
          const next = parsed.value
          if (writeRoleRank(next) < writeRoleRank(current)) {
            addIssue(
              'error',
              'MIN_WRITE_ROLE_DOWNGRADE',
              `不能通过导入把「${id}」的最低操作角色从 ${current} 降低到 ${next}；`
              + '如确需调整，请到变量属性中人工核对并修改。',
              'minWriteRole',
            )
          } else if (writeRoleRank(next) > writeRoleRank(current)) {
            tag.minWriteRole = next
            pushChange('minWriteRole', existing.minWriteRole ?? 'operator', next)
          } else if (existing.minWriteRole !== undefined) {
            // 相同且原本显式保存时保持字段；原缺省 operator 不因显式写回 operator 变成“修改”。
            tag.minWriteRole = next
          }
        }
      }

      const permissivesRaw = source('permissives')
      const interlocksRaw = source('interlocks')
      let incomingPermissives: string[] | undefined
      let incomingInterlocks: string[] | undefined
      if (permissivesRaw !== undefined) {
        const parsed = parsePolicyIds(permissivesRaw, IMPORT_FIELD_LABEL.permissives)
        if (!parsed.ok) addIssue('error', 'INVALID_PERMISSIVES', parsed.message, 'permissives')
        else incomingPermissives = parsed.value
      }
      if (interlocksRaw !== undefined) {
        const parsed = parsePolicyIds(interlocksRaw, IMPORT_FIELD_LABEL.interlocks)
        if (!parsed.ok) addIssue('error', 'INVALID_INTERLOCKS', parsed.message, 'interlocks')
        else incomingInterlocks = parsed.value
      }
      applyConditionList('permissives', incomingPermissives)
      applyConditionList('interlocks', incomingInterlocks)

      const overlap = policyOverlapId(tag.permissives, tag.interlocks)
      if (overlap !== undefined) {
        addIssue(
          'error',
          'POLICY_CONDITION_CONFLICT',
          `编号 ${JSON.stringify(overlap)} 不能同时作为许可条件和联锁点位；请到变量属性中人工核对并修正。`,
          'permissives',
        )
      }
    }

    function applyConditionList(field: 'permissives' | 'interlocks', incoming: string[] | undefined): void {
      if (incoming === undefined) return
      const label = IMPORT_FIELD_LABEL[field]
      if (!existing) {
        if (incoming.length > 0) {
          tag[field] = incoming
          pushChange(field, undefined, incoming)
        }
        return
      }
      const before = existing[field]
      const previous = before ?? []
      if (!isPolicySuperset(incoming, previous)) {
        addIssue(
          'error',
          field === 'permissives' ? 'PERMISSIVES_REMOVAL_BLOCKED' : 'INTERLOCKS_REMOVAL_BLOCKED',
          `不能通过导入删减「${id}」已有的${label}；表格中的${label}必须包含原有全部编号。`
          + '如确需调整，请到变量属性中人工核对并修改。',
          field,
        )
        return
      }
      if (before !== undefined && samePolicyIds(incoming, previous)) return
      if (incoming.length === 0) return
      tag[field] = incoming
      pushChange(field, before, incoming)
    }
  }

  function revertCommit(id: string): void {
    const record = committed.get(id)
    if (!record) return
    if (record.added) {
      const index = newTags.findIndex((tag) => tag.id === id)
      if (index >= 0) newTags.splice(index, 1)
    } else if (record.before) {
      updates.delete(id)
    }
    committed.delete(id)
  }
}

function rowIsBlank(row: ParsedTagRow, columns: ReadonlyMap<ImportFieldKey, number>): boolean {
  for (const [field, column] of columns) {
    const cell = row.cells[column]
    if (field === 'id' ? cellText(cell) !== '' : !isEmptyCell(cell)) return false
  }
  return true
}

type WriteLimits = NonNullable<TagDefinition['writeLimits']>

export interface ImportWritePolicyWarning {
  code: 'WRITE_LIMITS_CLEARED' | 'WRITE_POLICY_REVOKED'
  message: string
}

export interface ImportWritePolicyResult {
  allowWrite?: boolean
  writeLimits?: WriteLimits
  interlocks?: string[]
  warnings: ImportWritePolicyWarning[]
}

function validWriteLimits(limits: TagDefinition['writeLimits']): limits is WriteLimits {
  if (!limits || typeof limits !== 'object') return false
  const keys = ['min', 'max', 'step'] as const
  if (!keys.some((key) => limits[key] !== undefined)) return false
  for (const key of keys) {
    const value = limits[key]
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) return false
  }
  if (limits.min !== undefined && limits.max !== undefined && limits.min > limits.max) return false
  if (limits.step !== undefined && !(limits.step > 0)) return false
  return true
}

/** 与后端 `Diagnostics.HasLiveWritePolicy` 一致的授权条件，避免合并结果违反 HMI_WRITE_POLICY。 */
function hasLiveWritePolicy(
  dataType: TagDataType,
  access: TagAccess,
  address: TagAddress | undefined,
  limits: TagDefinition['writeLimits'],
  device?: Pick<DeviceDefinition, 'protocol'> | null,
  derived?: TagDefinition['derived'],
): boolean {
  if (derived) return false
  if (access !== 'rw' && access !== 'wo') return false
  // 含寄存器位偏移的信号共享同一寄存器字，禁止写入以避免读-改-写竞争。
  if (address?.modbus?.bitOffset !== undefined) return false
  if (dataType !== 'bool' && dataType !== 'string') {
    if (!validWriteLimits(limits) || limits.min === undefined || limits.max === undefined) return false
  }
  if (device?.protocol === 's7') {
    const s7 = address?.s7
    if (!s7) return false
    const parsed = parseS7Address(s7, dataType)
    return parsed.ok && parsed.mapping.area !== 'I'
  }
  if (device?.protocol !== 'modbus-tcp') return true
  const modbus = address?.modbus
  if (!modbus) return false
  if (modbus.area === 'coil') return modbus.writeFunc === 'fc05'
  if (modbus.area === 'holdingRegister') {
    const width = registerWidth(modbus.rawType ?? dataType)
    if (modbus.writeFunc === 'fc06') return width === 1
    if (modbus.writeFunc === 'fc16') return width > 0
  }
  return false
}

/**
 * 重导既有测点时核对写入安全策略：
 * - 普通元数据变更完整深拷贝保留 allowWrite / writeLimits / interlocks；
 * - 物理地址、数据源、数据类型变更或改为只读时撤销 allowWrite 并告警；
 * - 非数值类型或只读测点不保留失效/违反 HMI001 的 writeLimits。
 */
export function reconcileImportedWritePolicy(
  existing: TagDefinition,
  committed: TagDefinition,
  device?: Pick<DeviceDefinition, 'protocol'> | null,
): ImportWritePolicyResult {
  const warnings: ImportWritePolicyWarning[] = []
  const policy: ImportWritePolicyResult = { warnings }

  const addressChanged = canonicalJson(existing.address ?? null) !== canonicalJson(committed.address ?? null)
  const deviceChanged = existing.deviceId !== committed.deviceId
  const dataTypeChanged = existing.dataType !== committed.dataType
  const accessBecameRo = existing.access !== 'ro' && committed.access === 'ro'
  const controlChanged = addressChanged || deviceChanged || dataTypeChanged || accessBecameRo

  if (Array.isArray(committed.interlocks)) {
    policy.interlocks = structuredClone(committed.interlocks)
  } else if (Array.isArray(existing.interlocks)) {
    policy.interlocks = structuredClone(existing.interlocks)
  }

  const numeric = committed.dataType !== 'bool' && committed.dataType !== 'string'
  const readOnly = committed.access === 'ro'

  if (existing.writeLimits !== undefined) {
    if (!numeric) {
      warnings.push({
        code: 'WRITE_LIMITS_CLEARED',
        message: `变量「${committed.id}」的数据类型 ${tagTypeLabel(committed.dataType)} 不支持数值写入范围，`
          + '已自动清除原 writeLimits，请核对后重新配置。',
      })
    } else if (readOnly) {
      warnings.push({
        code: 'WRITE_LIMITS_CLEARED',
        message: `变量「${committed.id}」已设为只读权限，不再适用数值写入范围，`
          + '已自动清除原 writeLimits，请核对后重新配置。',
      })
    } else if (!validWriteLimits(existing.writeLimits)) {
      warnings.push({
        code: 'WRITE_LIMITS_CLEARED',
        message: `变量「${committed.id}」的原写入范围 writeLimits 无效，已自动清除，请核对后重新配置。`,
      })
    } else {
      policy.writeLimits = structuredClone(existing.writeLimits)
    }
  }

  if (existing.allowWrite === true) {
    const reasons: string[] = []
    if (addressChanged) reasons.push('物理地址')
    if (deviceChanged) reasons.push('数据源')
    if (dataTypeChanged) reasons.push('数据类型')
    if (accessBecameRo) reasons.push('读写权限（只读）')
    const livePolicyOk = hasLiveWritePolicy(
      committed.dataType, committed.access, committed.address, policy.writeLimits, device, committed.derived,
    )
    if (controlChanged || readOnly || !livePolicyOk) {
      const cause = controlChanged
        ? `的${reasons.join('/')}已变更`
        : readOnly
          ? '当前为只读测点，不允许保留真机写入授权'
          : '原真机写入授权 allowWrite 不满足当前写入策略'
      warnings.push({
        code: 'WRITE_POLICY_REVOKED',
        message: `变量「${committed.id}」${cause}，已自动清除遗留的 allowWrite 标记，请核对读写权限与写入策略。`,
      })
    } else {
      policy.allowWrite = true
    }
  } else if (existing.allowWrite === false) {
    policy.allowWrite = false
  }

  return policy
}

function commitTag(
  tag: WorkingTag,
  existing?: TagDefinition,
  device?: Pick<DeviceDefinition, 'protocol'> | null,
): { tag: TagDefinition; warnings: ImportWritePolicyWarning[] } {
  const output: Record<string, unknown> = {
    id: tag.id,
    name: tag.name,
    dataType: tag.dataType,
    access: tag.access,
    deviceId: tag.deviceId,
  }
  for (const key of [
    'group', 'unit', 'format', 'initialValue', 'initialQuality', 'address', 'derived', 'alarm', 'history',
    'minWriteRole', 'permissives', 'interlocks',
  ] as const) {
    if (tag[key] !== undefined) output[key] = tag[key]
  }
  const committed = output as unknown as TagDefinition
  let warnings: ImportWritePolicyWarning[] = []
  if (existing) {
    const policy = reconcileImportedWritePolicy(existing, committed, device)
    warnings = policy.warnings
    if (policy.allowWrite !== undefined) committed.allowWrite = policy.allowWrite
    if (policy.writeLimits !== undefined) committed.writeLimits = policy.writeLimits
    if (policy.interlocks !== undefined) committed.interlocks = policy.interlocks
    if (committed.permissives === undefined && existing.permissives !== undefined) {
      committed.permissives = structuredClone(existing.permissives)
    }
    if (committed.minWriteRole === undefined && existing.minWriteRole !== undefined) {
      committed.minWriteRole = existing.minWriteRole
    }
  }
  if (existing?.sourceMeta && sameTagSource(existing, committed)) {
    committed.sourceMeta = structuredClone(existing.sourceMeta)
  }
  return { tag: committed, warnings }
}
