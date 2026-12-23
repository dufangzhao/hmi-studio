import type { TagAddress, TagsJson } from '../../contracts'
import { rawTypeLabel } from '../modbusMapping'
import { downloadBlob } from '../download'
import { IMPORT_FIELDS } from './columns'
import type { ParsedTagSheet } from './types'
import { tagTypeLabel } from './values'

type CsvCellValue = string | number | boolean | null | undefined

const PROTECTED_TEXT_PREFIX = 'HMI文本:'
const PROTECTION_HEADER_PREFIX = 'HMI CSV v1 文本保护 · '
export const CSV_PROTECTION_HINT = '编辑导出的 CSV 时，请直接填写原数据列并保留右侧的「HMI CSV v1 文本保护」列。只有同行两格完全相同的保护文本才会还原。若要原样输入与保护格相同的文字，请清空对应保护格。旧版导出的保护单引号会作为原文读取，请从工程重新导出。'

/** CSV v1 的保护列按原始表头配对。模板和 Excel 也沿用同一套文件列名。 */
export const CSV_HEADERS = IMPORT_FIELDS.map(({ key, label }) => {
  if (key === 'id') return '信号编号'
  if (key === 'name') return '信号名称'
  return label
})

/** 按 CSV 语法处理引号、逗号和换行。 */
function csvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  const text = String(value)
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

function csvDocument(rows: readonly (readonly CsvCellValue[])[]): string {
  const protectionColumns = new Set<number>()
  const protectedRows = rows.map((row) => row.map((value, column) => {
    if (typeof value !== 'string' || !needsSpreadsheetProtection(value)) return null
    protectionColumns.add(column)
    return PROTECTED_TEXT_PREFIX + value
  }))
  const columns = [...protectionColumns].sort((left, right) => left - right)
  const headers = [...CSV_HEADERS, ...columns.map((column) => PROTECTION_HEADER_PREFIX + CSV_HEADERS[column])]
  const lines = [headers.map(csvCell).join(',')]
  rows.forEach((row, index) => {
    const protectedCells = protectedRows[index]
    const data = row.map((value, column) => protectedCells[column] ?? value)
    const copies = columns.map((column) => protectedCells[column])
    lines.push([...data, ...copies].map(csvCell).join(','))
  })
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

function needsSpreadsheetProtection(text: string): boolean {
  const normalized = text.normalize('NFKC')
  return text.startsWith(PROTECTED_TEXT_PREFIX)
    || /^[\s\p{Cf}=+\-@'0-9.#]|\s$/u.test(normalized)
    || /^(?:true|false)$|^[a-z]{3,9}[\s./-]+\d/i.test(normalized)
}

/** 仅用于本向导读取的 CSV。原始解析结果保持不变，普通单引号也始终保留。 */
export function restoreTagCsvText(sheet: ParsedTagSheet): ParsedTagSheet {
  const headers = sheet.rows[0]?.cells
  if (!headers) return sheet
  const pairs = new Map<number, number>()
  for (const label of [...CSV_HEADERS, '设备编号', '变量编号', '变量名称']) {
    const dataColumn = headers.indexOf(label)
    const protectionHeader = PROTECTION_HEADER_PREFIX + label
    const protectionColumn = headers.indexOf(protectionHeader)
    if (dataColumn !== -1 && dataColumn === headers.lastIndexOf(label)
      && protectionColumn !== -1 && protectionColumn === headers.lastIndexOf(protectionHeader)) {
      pairs.set(protectionColumn, dataColumn)
    }
  }
  if (!pairs.size) return sheet

  const rows = sheet.rows.map(({ rowNumber, cells }, index) => {
    const decoded = cells.slice()
    if (index > 0) {
      for (const [protectionColumn, dataColumn] of pairs) {
        const value = cells[dataColumn]
        // A newly typed or edited cell is literal unless it exactly matches its own saved copy.
        if (typeof value === 'string' && value === cells[protectionColumn] && value.startsWith(PROTECTED_TEXT_PREFIX)) {
          decoded[dataColumn] = value.slice(PROTECTED_TEXT_PREFIX.length)
        }
      }
    }
    return { rowNumber, cells: decoded.filter((_, column) => !pairs.has(column)) }
  })
  return { ...sheet, rows }
}

function modbusOf(tag: { address?: TagAddress }): NonNullable<TagAddress['modbus']> | undefined {
  return tag.address?.modbus
}

/** 完整点表配置 CSV：只含信号配置与设备编号引用，不含实时值、凭据或设备通信参数。 */
export function catalogRows(catalog: TagsJson): CsvCellValue[][] {
  const rows: CsvCellValue[][] = []
  for (const tag of catalog.tags) {
    const modbus = modbusOf(tag)
    const alarm = tag.alarm
    const history = tag.history
    rows.push([
      tag.id,
      tag.name,
      tag.group,
      tag.deviceId,
      tagTypeLabel(tag.dataType),
      tag.access,
      tag.unit,
      tag.format,
      tag.initialValue,
      tag.initialQuality,
      tag.address?.s7?.spec,
      tag.address?.s7?.stringLength,
      tag.address?.s7?.scale,
      tag.address?.s7?.bias,
      modbus?.area,
      // 地址列留空：导出从 0 起的偏移，回读不受编号规则影响。
      '',
      modbus?.offset,
      modbus?.bitOffset,
      modbus?.rawType ? rawTypeLabel(modbus.rawType) : undefined,
      modbus?.byteOrder,
      modbus?.scale,
      modbus?.bias,
      modbus?.writeFunc,
      alarm ? alarm.enabled : undefined,
      alarm?.hh,
      alarm?.h,
      alarm?.l,
      alarm?.ll,
      alarm?.onState,
      alarm?.deadband,
      alarm?.delaySec,
      alarm?.priority,
      alarm?.sound,
      history ? history.enabled : undefined,
      history?.mode,
      history?.intervalSec,
      history?.deadband,
      history?.retentionDays,
      tag.derived ? JSON.stringify(tag.derived) : '',
      tag.address?.ads?.symbolPath,
      tag.address?.ads?.rawType,
      tag.address?.ads?.stringLength,
      tag.address?.ads?.sourceIndexGroup,
      tag.address?.ads?.sourceIndexOffset,
      tag.minWriteRole,
      tag.permissives?.length ? JSON.stringify(tag.permissives) : '',
      tag.interlocks?.length ? JSON.stringify(tag.interlocks) : '',
    ])
  }
  return rows
}

export function buildTagCatalogCsv(catalog: TagsJson): string {
  return csvDocument(catalogRows(catalog))
}

/**
 * 中文 CSV 模板：三行示例覆盖开关量、带报警/历史的模拟量和 40001 地址写法。
 * 设备编号使用当前工程的首个设备，可直接导入后按需修改。
 */
export function buildTagTemplateCsv(deviceId = 'sim-1'): string {
  const rows: CsvCellValue[][] = [
    [
      '示例.1QF.status', '示例 1QF 合闸反馈', '示例/高压', deviceId, 'bool', 'ro',
      '', '', true, '', '%DB2.DBX0.0', '', '', '', 'Digital outputs (coils)', '', 0, '', '', '', '', '', '',
      true, '', '', '', '', true, 0, 1, 'high', 'bell',
      true, 'cov', '', 0.5, 30,
    ],
    [
      '示例.T02.Temp1', '示例 T02 上层油温（"A相"）', '示例/温度', deviceId, 'float', 'ro',
      '℃', '0.0', 62.4, 'good', '%DB1.DBW6', '', '', '', 'Output registers', '', 10, '', 'uint16', 'ABCD', 0.1, 0, '',
      true, 95, 85, '', '', '', 0.5, 5, 'medium', 'bell',
      true, 'interval', 10, 0.5, 180,
    ],
    [
      '001', '示例 40001 地址写法', '示例/地址', deviceId, 'float', 'ro',
      'kPa', '0.0', 0, '', '%DB1.DBW8', '', '', '', '', 40001, '', '', 'float', 'ABCD', 1, 0, '',
      false, '', '', '', '', '', '', '', '', '',
      false, '', '', '', 30,
    ],
  ]
  return csvDocument(rows.map(row => CSV_HEADERS.map((_, index) => row[index])))
}

function triggerDownload(filename: string, content: string): void {
  downloadBlob(filename, new Blob([content], { type: 'text/csv;charset=utf-8' }))
}

/** 下载并返回模板内容，便于界面提示与测试核对。 */
export function downloadTagTemplate(deviceId = 'sim-1', filename = '点表导入模板.csv'): string {
  const content = buildTagTemplateCsv(deviceId)
  triggerDownload(filename, content)
  return content
}

/** 下载并返回当前完整点表配置（可重新导入），不含实时值。 */
export function downloadTagCatalog(catalog: TagsJson, filename = '点表配置导出.csv'): string {
  const content = buildTagCatalogCsv(catalog)
  triggerDownload(filename, content)
  return content
}
