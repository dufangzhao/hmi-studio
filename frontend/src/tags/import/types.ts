import type { DiagnosticsReport, TagAccess, TagsJson } from '../../contracts'

/** 表格中的一个原始单元格。CSV 编号按文本保留，Excel 数值类型如实反映。 */
export type ParsedCell = string | number | boolean | null

export interface ParsedTagRow {
  /** 从 1 开始的工作表行号（CSV 为逻辑记录号）。 */
  rowNumber: number
  cells: ParsedCell[]
}

/** `POST /api/tags/import/parse` 的成功返回，只包含当前选中的工作表。 */
export interface ParsedTagSheet {
  sheets: string[]
  sheetIndex: number
  rows: ParsedTagRow[]
  warnings: string[]
}

/** 可被 CSV/Excel 表头映射的点表字段。 */
export type ImportFieldKey =
  | 'id'
  | 'name'
  | 'group'
  | 'deviceId'
  | 'dataType'
  | 'access'
  | 'unit'
  | 'format'
  | 'initialValue'
  | 'initialQuality'
  | 's7Spec'
  | 'modbusArea'
  | 'modbusAddress'
  | 'modbusOffset'
  | 'modbusByteOrder'
  | 'modbusScale'
  | 'modbusBias'
  | 'modbusWriteFunc'
  | 'alarmEnabled'
  | 'alarmHH'
  | 'alarmH'
  | 'alarmL'
  | 'alarmLL'
  | 'alarmOnState'
  | 'alarmDeadband'
  | 'alarmDelaySec'
  | 'alarmPriority'
  | 'alarmSound'
  | 'historyEnabled'
  | 'historyMode'
  | 'historyIntervalSec'
  | 'historyDeadband'
  | 'historyRetentionDays'

export type ImportFieldGroup = '基础信息' | '通信地址' | '报警' | '历史记录'

export interface ImportFieldDefinition {
  key: ImportFieldKey
  label: string
  group: ImportFieldGroup
  hint?: string
  /** 新增信号必须由该列或明确默认值提供。 */
  requiredForNew?: boolean
  aliases: readonly string[]
}

/** Modbus 地址列的解释方式。必须由用户明确选择，前端不会猜测。 */
export type ModbusNumberingMode = 'offset' | 'modbus-area' | 'modbus-1-based'

export interface TagImportDefaults {
  /** 仅用于新增信号或缺失的必填字段；已有信号的空白单元格保持原值。 */
  deviceId?: string | null
  access?: TagAccess | null
  /** 新增信号的 Modbus 区域缺省值；不会覆盖文件中明确的区域。 */
  modbusArea?: 'coil' | 'discreteInput' | 'holdingRegister' | 'inputRegister' | null
  /** 地址列的编号规则，仅在映射了 Modbus 地址列时需要。 */
  modbusMode?: ModbusNumberingMode | null
}

export type ImportRowStatus = 'added' | 'modified' | 'unchanged' | 'error'

export interface ImportIssue {
  code: string
  severity: 'error' | 'warn'
  message: string
  /** 源工作表行号，不是数组下标。 */
  rowNumber: number
  /** 源列表头；无表头时显示“第 N 列”。 */
  column: string
  field?: ImportFieldKey
}

export interface ImportChange {
  field: ImportFieldKey
  label: string
  before: string
  after: string
  /** 例如 Modbus 地址的解释过程。 */
  detail?: string
}

export interface ImportRowResult {
  rowNumber: number
  id: string | null
  status: ImportRowStatus
  changes: ImportChange[]
  errors: ImportIssue[]
  warnings: ImportIssue[]
}

export interface ImportCounts {
  added: number
  modified: number
  unchanged: number
  errors: number
  warnings: number
}

export interface TagImportPreview {
  rows: ImportRowResult[]
  /** 无错误时返回完整候选点表；有错误时不会交给调用方应用。 */
  catalog: TagsJson
  counts: ImportCounts
  errors: ImportIssue[]
  warnings: ImportIssue[]
  /** 映射或表头层面的阻断项（无具体行）。 */
  blockers: string[]
  applicable: boolean
}

export interface TagImportWizardProps {
  /** 当前完整点表草稿；向导只生成副本，不直接保存。 */
  catalog: TagsJson
  /** Excel 单元格错误保留 HTTP 400 的 HmiApiError.detail（code、message、sheets、sheetIndex），供选择其他工作表。 */
  parseFile: (
    file: File,
    sheetIndex: number,
    encoding: 'auto' | 'utf-8' | 'gb18030',
    signal: AbortSignal,
  ) => Promise<ParsedTagSheet>
  validate: (catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>
  /** 仅在本地合并无错误且服务端校验通过时调用，返回完整候选草稿。 */
  onApply: (catalog: TagsJson) => void
  onCancel: () => void
}
