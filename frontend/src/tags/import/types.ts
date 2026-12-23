import type { DataSourceMode, DeviceReadStatus, DiagnosticsReport, TagAccess, TagsJson } from '../../contracts'

/** 表格中的一个原始单元格。CSV 编号按文本保留，Excel 数值类型如实反映。 */
export type ParsedCell = string | number | boolean | null

export interface ParsedTagRow {
  /** 从 1 开始的工作表行号（CSV 为逻辑记录号）。 */
  rowNumber: number
  cells: ParsedCell[]
}

/** `POST /api/tags/import/parse` 的成功返回，只包含当前选中的工作表。 */
export interface ParsedTagSheet {
  sourceKind?: 'plcopen' | 'tcgvl'
  sheets: string[]
  sheetIndex: number
  rows: ParsedTagRow[]
  warnings: string[]
}

export type TwinCatUpdateField = 'name' | 'group' | 'dataType' | 'initialValue'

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
  | 's7StringLength'
  | 's7Scale'
  | 's7Bias'
  | 'adsSymbolPath'
  | 'adsRawType'
  | 'adsStringLength'
  | 'adsSourceIndexGroup'
  | 'adsSourceIndexOffset'
  | 'minWriteRole'
  | 'permissives'
  | 'interlocks'
  | 'modbusArea'
  | 'modbusAddress'
  | 'modbusOffset'
  | 'modbusBitOffset'
  | 'modbusRawType'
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
  | 'derived'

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
  deviceId?: string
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

/** 地址表预览的四个核对口径：匹配成功、待补地址、未匹配、冲突。 */
export interface TagImportSummary {
  /** 编号在当前草稿中匹配成功且本行没有错误的行数。 */
  matched: number
  /** 本行最终仍没有 Modbus 地址的行数。 */
  pendingAddress: number
  /** 补充地址表里当前点表没有的编号；不会据此新建信号。 */
  unmatched: number
  /** 涉及本次新增/修改行的同设备同区域重叠对数。 */
  conflicts: number
}

export interface TagImportPreview {
  rows: ImportRowResult[]
  /** 无错误时返回完整候选点表；有错误时不会交给调用方应用。 */
  catalog: TagsJson
  counts: ImportCounts
  summary: TagImportSummary
  errors: ImportIssue[]
  warnings: ImportIssue[]
  /** 映射或表头层面的阻断项（无具体行）。 */
  blockers: string[]
  applicable: boolean
}

export interface TagImportWizardProps {
  lockedDeviceId?: string
  readings?: readonly DeviceReadStatus[]
  mode?: DataSourceMode
  /** 当前完整点表草稿；向导只生成副本，不直接保存。 */
  catalog: TagsJson
  /** 保留可定位的单表错误，供选择其他工作表或变量表。 */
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
