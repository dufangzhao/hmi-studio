import type {
  ImportFieldDefinition,
  ImportFieldKey,
  ParsedTagRow,
} from './types'
import { cellText } from './values'
import { isPolicyFieldKey, POLICY_COLUMN_LABELS } from './policy'

/**
 * 支持的列含义与中英文别名。顺序即界面分组顺序；西门子 PLCTags 的
 * `Name / Comment / Path / Data Type / Logical Address` 单独识别，
 * 其余通用英文表头走同一份别名。
 */
export const IMPORT_FIELDS: readonly ImportFieldDefinition[] = [
  {
    key: 'id', label: '变量编号', group: '基础信息', requiredForNew: true,
    hint: '按编号精确匹配已有变量，区分大小写；前导零按文本保留。',
    aliases: [
      '信号编号', '点位编号', '信号id', '信号标识', '编号', 'id', 'tagid', 'tag',
      'signalid', '变量编号', '变量id', '点名', '测点编号',
    ],
  },
  {
    key: 'name', label: '变量名称', group: '基础信息', requiredForNew: true,
    hint: '新增变量必填；已有变量只在单元格非空时更新。',
    aliases: [
      '变量名称', '信号名称', '点位名称', '名称', '描述', '信号描述', '说明', '注释', '备注',
      'name', 'description', 'comment', 'label', 'displayname', 'pointname',
    ],
  },
  {
    key: 'group', label: '分组', group: '基础信息',
    aliases: ['分组', '设备分组', '组', '所属分组', '组名', 'group', 'path', 'folder', '分组名称'],
  },
  {
    key: 'deviceId', label: '数据源编号', group: '基础信息', requiredForNew: true,
    hint: '请填写工程中已有的数据源编号。',
    aliases: ['数据源编号', '数据源', '所属数据源', '设备编号', '设备id', '设备', '所属设备', '设备号', 'device', 'deviceid', 'devicecode'],
  },
  {
    key: 'dataType', label: '数据类型', group: '基础信息', requiredForNew: true,
    hint: '画面数据类型。常用英文短名：bool、int16、uint16、int32、uint32、float、double、string；也接受 TwinCAT 的 BOOL/INT/UINT/DINT/UDINT/REAL/LREAL/STRING。寄存器里的类型另用「寄存器原始类型」。',
    aliases: ['数据类型', '数据格式', '类型', 'datatype', 'type', 'datatypeid'],
  },
  {
    key: 'access', label: '读写权限', group: '基础信息', requiredForNew: true,
    hint: '空白不会自动获得写权限；新增变量需明确提供或选择统一默认值。',
    aliases: [
      '读写权限', '读写方式', '访问权限', '访问方式', '权限', '读写',
      'access', 'accessmode', 'accessright', 'rw', 'readwrite',
    ],
  },
  {
    key: 'unit', label: '单位', group: '基础信息',
    aliases: ['单位', '工程单位', '量纲', 'unit', 'units'],
  },
  {
    key: 'format', label: '显示格式', group: '基础信息',
    aliases: ['显示格式', '格式', 'format', 'displayformat', 'formatter'],
  },
  {
    key: 'initialValue', label: '初始值', group: '基础信息',
    aliases: ['初始值', '初值', '默认值', '初始设置', 'initialvalue', 'initial', 'defaultvalue', 'startvalue'],
  },
  {
    key: 'initialQuality', label: '初始质量', group: '基础信息',
    aliases: ['初始质量', '数据状态', '初始状态', '质量', 'initialquality', 'quality'],
  },
  {
    key: 's7Spec', label: 'S7 地址', group: '通信地址', hint: '例如 %DB2.DBX0.0、%DB1.DBW6 或 DB1.DBS16.20。',
    aliases: ['s7地址', '西门子地址', '绝对地址', 's7spec', 's7address', 'logicaladdress', 'step7地址'],
  },
  {
    key: 's7StringLength', label: 'S7 字符串长度', group: '通信地址',
    hint: '仅 S7 STRING（DBS）使用，1–254；与地址后缀同时填写时必须一致。',
    aliases: ['s7字符串长度', 's7stringlength', 's7strlen'],
  },
  {
    key: 's7Scale', label: 'S7 比例', group: '通信地址',
    hint: '仅 S7 数值量使用，非零有限数，默认 1；工程量 = 原始值 × 比例 + 偏置。',
    aliases: ['s7比例', 's7比例系数', 's7scale'],
  },
  {
    key: 's7Bias', label: 'S7 偏置', group: '通信地址',
    hint: '仅 S7 数值量使用，有限数，默认 0；工程量 = 原始值 × 比例 + 偏置。',
    aliases: ['s7偏置', 's7bias'],
  },
  {
    key: 'modbusArea', label: 'Modbus 区域', group: '通信地址',
    hint: '支持倍福 TF6250 的区域名称：Digital inputs、Digital outputs (coils)、Input registers、Output registers（输出寄存器按保持寄存器处理）。',
    aliases: [
      'modbus区域', 'modbusareas', 'modbusarea', '区域', '寄存器区域', '寄存器类型', '功能区域', 'areas',
      'area', 'registertype', 'registerarea',
    ],
  },
  {
    key: 'modbusAddress', label: 'Modbus 地址', group: '通信地址',
    hint: '按上方明确选择的编号规则解释；零基偏移模式可用 0x8000 / 16#8000。40001 的示例见映射页。',
    aliases: [
      'modbus地址', '寄存器地址', '寄存器编号', 'modbusaddress', 'registeraddress',
      'register', 'address', 'modbus',
    ],
  },
  {
    key: 'modbusOffset', label: 'Modbus 偏移', group: '通信地址',
    hint: '从 0 起的偏移，直接采用，不做减一；支持十进制 32768 或十六进制 0x8000 / 16#8000。',
    aliases: ['modbus偏移', '偏移', '偏移量', 'offset', 'registeroffset', 'modbusoffset', '从0开始的偏移'],
  },
  {
    key: 'modbusBitOffset', label: '位偏移', group: '通信地址',
    hint: '仅保持/输入寄存器区的 bool 按位解析使用：0–15（LSB=0）；空白保留旧值，明确填写才更新。',
    aliases: ['位偏移', '寄存器位', '位号', 'bitoffset', 'modbusbitoffset', 'bit'],
  },
  {
    key: 'modbusRawType', label: '寄存器原始类型', group: '通信地址',
    hint: '仅寄存器区使用：int16、uint16、int32、uint32、float（也接受 TwinCAT 的 INT、UINT、DINT、UDINT、REAL）。留空保留旧值，写“随变量类型”才清除；不会补默认值。',
    aliases: [
      '寄存器原始类型', '原始类型', '寄存器数据类型', '寄存器里的类型', '寄存器数值类型',
      'rawtype', 'modbusrawtype', 'registerrawtype', 'rawdatatype', 'registerdatatype',
      'plcrawtype', 'plc原始类型',
    ],
  },
  {
    key: 'modbusByteOrder', label: '字节序', group: '通信地址',
    aliases: ['字节序', '字节顺序', '字节次序', 'byteorder', 'endianness', 'endian'],
  },
  {
    key: 'modbusScale', label: '比例', group: '通信地址',
    aliases: ['比例', '比例系数', '缩放', '缩放系数', '系数', 'scale', 'scaler', 'factor'],
  },
  {
    key: 'modbusBias', label: '偏置', group: '通信地址',
    aliases: ['偏置', '零点偏置', '补偿', 'bias', 'offsetbias'],
  },
  {
    key: 'modbusWriteFunc', label: '写功能码', group: '通信地址',
    aliases: ['写功能码', '写入功能码', '写功能', 'writefunc', 'writefunction', 'writefc'],
  },
  {
    key: 'alarmEnabled', label: '报警启用', group: '报警',
    aliases: ['报警启用', '启用报警', '报警开关', '报警', 'alarmenabled', 'alarm', 'alarmenable'],
  },
  {
    key: 'alarmHH', label: '高高限', group: '报警',
    aliases: ['高高限', '报警高高限', '高高限报警', 'hh', 'alarmhh', 'highhigh'],
  },
  {
    key: 'alarmH', label: '高限', group: '报警',
    aliases: ['高限', '报警高限', '高限报警', 'h', 'alarmh', 'high'],
  },
  {
    key: 'alarmL', label: '低限', group: '报警',
    aliases: ['低限', '报警低限', '低限报警', 'l', 'alarml', 'low'],
  },
  {
    key: 'alarmLL', label: '低低限', group: '报警',
    aliases: ['低低限', '报警低低限', '低低限报警', 'll', 'alarmll', 'lowlow'],
  },
  {
    key: 'alarmOnState', label: '报警状态', group: '报警',
    aliases: ['报警状态', '开关量报警值', '报警触发值', '报警时状态', 'onstate', 'alarmonstate', 'alarmstate'],
  },
  {
    key: 'alarmDeadband', label: '报警死区', group: '报警',
    aliases: ['报警死区', '报警回差', 'alarmdeadband'],
  },
  {
    key: 'alarmDelaySec', label: '报警条件持续时间（秒）', group: '报警',
    aliases: ['报警条件持续时间（秒）', '报警延时', '报警延时秒', '延时秒', '报警延迟', 'alarmdelay', 'alarmdelaysec', 'delaysec'],
  },
  {
    key: 'alarmPriority', label: '报警级别', group: '报警',
    aliases: ['报警级别', '报警等级', '优先级', 'alarmpriority', 'priority'],
  },
  {
    key: 'alarmSound', label: '报警音', group: '报警',
    aliases: ['报警音', '报警声音', '声音', 'alarmsound', 'sound'],
  },
  {
    key: 'historyEnabled', label: '历史启用', group: '历史记录',
    aliases: ['历史启用', '启用历史', '历史记录', '历史', 'historyenabled', 'history', 'historical'],
  },
  {
    key: 'historyMode', label: '历史模式', group: '历史记录',
    aliases: ['历史模式', '采样方式', '记录方式', '历史采样', 'historymode', 'samplemode'],
  },
  {
    key: 'historyIntervalSec', label: '历史周期秒', group: '历史记录',
    aliases: ['历史周期', '历史周期秒', '采样周期', '采样间隔', '历史间隔', '采样间隔秒', 'historyinterval', 'interval', 'intervalsec'],
  },
  {
    key: 'historyDeadband', label: '历史死区', group: '历史记录',
    aliases: ['历史死区', '记录死区', '历史回差', 'historydeadband'],
  },
  {
    key: 'historyRetentionDays', label: '保留天数', group: '历史记录',
    aliases: ['保留天数', '保存天数', '历史保存天数', 'retentiondays', 'retention', 'retaindays'],
  },
  {
    key: 'derived', label: '派生规则', group: '基础信息',
    hint: '派生计算规则 JSON（allTrue / anyTrue / boolMatch / intCases）；空白保留旧值。',
    aliases: ['派生规则', '派生配置', '计算规则', 'derived', 'derivedrule'],
  },
  { key: 'adsSymbolPath', label: 'ADS 变量路径', group: '通信地址', aliases: ['ADS 变量路径', 'symbolPath', 'ADS 符号路径'] },
  { key: 'adsRawType', label: 'ADS 原始类型', group: '通信地址', aliases: ['ADS 原始类型', 'adsRawType'] },
  { key: 'adsStringLength', label: 'ADS 字符串长度', group: '通信地址', aliases: ['ADS 字符串长度', 'stringLength'] },
  { key: 'adsSourceIndexGroup', label: 'ADS 源索引组', group: '通信地址', aliases: ['ADS 源索引组', 'sourceIndexGroup'] },
  { key: 'adsSourceIndexOffset', label: 'ADS 源索引偏移', group: '通信地址', aliases: ['ADS 源索引偏移', 'sourceIndexOffset'] },
  {
    key: 'minWriteRole', label: POLICY_COLUMN_LABELS.minWriteRole, group: '基础信息',
    hint: '最低操作角色：operator、engineer 或 admin；空白保持原值，不能通过导入降低已有要求。',
    aliases: ['最低操作角色', '最低写入角色', '最低角色', 'minWriteRole', 'minwriterole', 'writerole'],
  },
  {
    key: 'permissives', label: POLICY_COLUMN_LABELS.permissives, group: '基础信息',
    hint: '许可条件：JSON 字符串数组，例如 [" remote,1 ","PERM.2"]；编号原文保留，空白保持原值，不能通过导入删减旧许可。',
    aliases: ['许可条件', '许可信号', '许可点位', 'permissives', 'permissive'],
  },
  {
    key: 'interlocks', label: POLICY_COLUMN_LABELS.interlocks, group: '基础信息',
    hint: '联锁点位：JSON 字符串数组，例如 ["BLOCK.1","BLOCK.2"]；编号原文保留，空白保持原值，不能通过导入删减旧联锁。',
    aliases: ['联锁点位', '联锁信号', '联锁', 'interlocks', 'interlock'],
  },
]

export const IMPORT_FIELD_LABEL = Object.fromEntries(
  IMPORT_FIELDS.map((field) => [field.key, field.label]),
) as Record<ImportFieldKey, string>

export const IMPORT_FIELDS_BY_GROUP = IMPORT_FIELDS.reduce(
  (groups, field) => {
    const list = groups.get(field.group) ?? []
    list.push(field)
    groups.set(field.group, list)
    return groups
  },
  new Map<ImportFieldDefinition['group'], ImportFieldDefinition[]>(),
)

/** 表头归一化比单元格值更激进：全角转半角并去掉常见标点分隔符。 */
export function normalizeHeader(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-./\\()（）:：、，,。·]+/g, '')
}

const GENERIC_ALIAS = new Map<string, ImportFieldKey>()
const SIEMENS_ALIAS = new Map<string, ImportFieldKey>()

for (const field of IMPORT_FIELDS) {
  for (const alias of field.aliases) {
    const key = normalizeHeader(alias)
    if (!GENERIC_ALIAS.has(key)) GENERIC_ALIAS.set(key, field.key)
  }
}

// 西门子 PLCTags：Name 是符号名（适合做编号），Comment 才是说明/名称。
SIEMENS_ALIAS.set('name', 'id')
SIEMENS_ALIAS.set('comment', 'name')
SIEMENS_ALIAS.set('path', 'group')
SIEMENS_ALIAS.set('logicaladdress', 's7Spec')
SIEMENS_ALIAS.set('startvalue', 'initialValue')

export interface HeaderMatchContext {
  siemensPlcTags: boolean
}

/** 根据工作表名与表头判断是否为西门子 PLCTags 导出。 */
export function detectHeaderContext(
  sheets: readonly string[],
  sheetIndex: number,
  headerCells: readonly string[],
): HeaderMatchContext {
  const sheet = normalizeHeader(sheets[sheetIndex] ?? '')
  if (sheet.includes('plctag')) return { siemensPlcTags: true }
  const headers = new Set(headerCells.map(normalizeHeader))
  const siemens = headers.has('logicaladdress') && headers.has('datatype')
    && (headers.has('path') || headers.has('comment') || headers.has('name'))
  return { siemensPlcTags: siemens }
}

export function resolveImportField(header: string, context: HeaderMatchContext): ImportFieldKey | null {
  const key = normalizeHeader(header)
  if (!key) return null
  if (context.siemensPlcTags) {
    const siemens = SIEMENS_ALIAS.get(key)
    if (siemens) return siemens
  }
  return GENERIC_ALIAS.get(key) ?? null
}

export function headersOf(rows: readonly ParsedTagRow[], headerRowIndex: number): string[] {
  const header = rows[headerRowIndex]
  if (!header) return []
  return header.cells.map((cell) => cellText(cell).trim())
}

/** 自动匹配表头；同一个字段只采用最左侧的一列，其余留给用户手动指定。 */
export function buildAutoMapping(
  rows: readonly ParsedTagRow[],
  headerRowIndex: number,
  sheets: readonly string[] = [],
  sheetIndex = 0,
): Record<number, ImportFieldKey | null> {
  const headers = headersOf(rows, headerRowIndex)
  const context = detectHeaderContext(sheets, sheetIndex, headers)
  const used = new Set<ImportFieldKey>()
  const mapping: Record<number, ImportFieldKey | null> = {}
  headers.forEach((header, column) => {
    const key = resolveImportField(header, context)
    if (key && !used.has(key)) {
      mapping[column] = key
      used.add(key)
    } else {
      mapping[column] = null
    }
  })
  return mapping
}

export function columnLabel(headers: readonly string[], column: number): string {
  const header = headers[column]?.trim()
  return header ? header : `第 ${column + 1} 列`
}

/** 映射层面的阻断项；不指向具体数据行。 */
export function buildMappingIssues(
  headers: readonly string[],
  mapping: Readonly<Record<number, ImportFieldKey | null>>,
): string[] {
  const issues: string[] = []
  const byField = new Map<ImportFieldKey, number[]>()
  for (const [columnText, key] of Object.entries(mapping)) {
    if (!key) continue
    const column = Number(columnText)
    const columns = byField.get(key) ?? []
    columns.push(column)
    byField.set(key, columns)
  }
  for (const [key, columns] of byField) {
    if (columns.length > 1) {
      const labels = columns.map((column) => `第 ${column + 1} 列「${columnLabel(headers, column)}」`).join('、')
      issues.push(`「${IMPORT_FIELD_LABEL[key]}」被 ${labels} 重复映射，请改为忽略其中一列。`)
    }
  }
  if (!byField.has('id')) {
    issues.push('缺少「变量编号」映射：请把表中唯一的编号列指给「变量编号」。')
  }
  return issues
}

/**
 * 导出的标准 CSV/XLSX 含最低操作角色、许可条件、联锁点位及派生规则列。若这些列存在却没有
 * 映射到对应字段（被忽略、改映射到别的字段或存在重复同名列），导入会静默丢失保护/冲突计算设置，整批阻断。
 */
export function buildPolicyMappingBlockers(
  rows: readonly ParsedTagRow[],
  headerRowIndex: number,
  mapping: Readonly<Record<number, ImportFieldKey | null>>,
  sheets: readonly string[] = [],
  sheetIndex = 0,
): string[] {
  const headers = headersOf(rows, headerRowIndex)
  const context = detectHeaderContext(sheets, sheetIndex, headers)
  const issues: string[] = []
  headers.forEach((header, column) => {
    const expected = resolveImportField(header, context)
    if (!expected) return
    const isPolicy = isPolicyFieldKey(expected)
    const isDerived = expected === 'derived'
    if (!isPolicy && !isDerived) return
    if ((mapping[column] ?? null) === expected) return
    const current = mapping[column] ?? null
    const mapped = current
      ? `当前映射为「${IMPORT_FIELD_LABEL[current]}」`
      : '当前被忽略'
    const label = isPolicy ? POLICY_COLUMN_LABELS[expected] : IMPORT_FIELD_LABEL.derived
    issues.push(
      `第 ${column + 1} 列「${columnLabel(headers, column)}」是标准「${label}」列，但${mapped}；`
      + `请把它映射为「${label}」，否则不会导入已有${isDerived ? '派生规则' : '保护设置'}。`,
    )
  })
  return issues
}

/**
 * 安全提示：软件中的“可写/可访问”标志不是 HMI 写权限，不自动映射；
 * 通用「地址」列按 Modbus 处理时明确提示。
 */
export function buildMappingWarnings(
  headers: readonly string[],
  mapping: Readonly<Record<number, ImportFieldKey | null>>,
  context: HeaderMatchContext,
): string[] {
  const warnings: string[] = []
  const ignored = headers
    .map((header, column) => ({ header, column, key: mapping[column] ?? null }))
    .filter(({ header, key }) => header.trim() && !key)
  for (const { header, column } of ignored) {
    const normalized = normalizeHeader(header)
    if (/access|accessible|writ|enable|可写|可访问|写入允许|读写使能/.test(normalized)) {
      warnings.push(
        `第 ${column + 1} 列「${header}」看起来是软件中的可写标志，已保持忽略；HMI 读写权限不会据此授予。`,
      )
    }
  }
  if (!context.siemensPlcTags) {
    const modbusAddress = Object.entries(mapping).find(([, key]) => key === 'modbusAddress')
    if (modbusAddress) {
      const column = Number(modbusAddress[0])
      const normalized = normalizeHeader(headers[column] ?? '')
      if (normalized === 'address' || normalized === '地址') {
        warnings.push(
          `通用「${headers[column]}」列已按 Modbus 地址解释；若原表是 S7 地址，请手动改为「S7 地址」。`,
        )
      }
    }
  }
  return warnings
}
