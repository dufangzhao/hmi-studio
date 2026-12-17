export const TAG_TABLE_COLUMNS = [
  { key: 'id', label: '编号', group: '固定', sortable: true, width: 168, min: 52, max: 440 },
  { key: 'name', label: '名称', group: '固定', sortable: true, width: 144, min: 52, max: 400 },
  { key: 'group', label: '分组', group: '变量信息', sortable: true, width: 108, min: 60, max: 400 },
  { key: 'device', label: '所属数据源', group: '变量信息', sortable: true, width: 132, min: 92, max: 440 },
  { key: 'dataType', label: '类型', group: '变量信息', sortable: true, width: 128, min: 60, max: 320 },
  { key: 'access', label: '权限', group: '变量信息', sortable: true, width: 68, min: 56, max: 160 },
  { key: 'address', label: '地址', group: '变量信息', sortable: false, width: 208, min: 88, max: 640 },
  { key: 'unit', label: '单位', group: '变量信息', sortable: false, width: 60, min: 48, max: 200 },
  { key: 'reading', label: '实时值（只读）', group: '运行信息', sortable: false, width: 144, min: 108, max: 480 },
  { key: 'history', label: '历史', group: '运行信息', sortable: false, width: 92, min: 48, max: 240 },
  { key: 'alarm', label: '报警', group: '运行信息', sortable: false, width: 96, min: 48, max: 240 },
] as const

export type TagTableColumn = (typeof TAG_TABLE_COLUMNS)[number]
export type TagTableKey = TagTableColumn['key']
export interface TagTablePreferences {
  hidden: TagTableKey[]
  widths: Partial<Record<TagTableKey, number>>
}

const STORAGE_KEY = 'hmi.tagTable.columns.v1'
export const DEFAULT_TAG_TABLE: TagTablePreferences = { hidden: [], widths: {} }

export function columnSize(column: TagTableColumn, available: number, preferred?: number) {
  // 只限制当前显示宽度。窗口重新变宽时仍使用用户保存的宽度。
  const reserve = Math.min(212, Math.max(96, available * 0.38))
  const pinnedMax = Math.max(52, Math.floor((available - reserve) / 2))
  const fixed = column.group === '固定'
  const max = fixed && available ? Math.min(column.max, pinnedMax) : column.max
  const min = column.min
  const initial = fixed || !available ? column.width : Math.min(column.width, available - 2 * pinnedMax)
  const width = Math.min(max, Math.max(min, Math.round(preferred ?? initial)))
  return { min, max, width }
}

export function readTagTablePreferences(): TagTablePreferences {
  if (typeof window === 'undefined') return DEFAULT_TAG_TABLE
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return DEFAULT_TAG_TABLE
    const saved = JSON.parse(raw)
    const hidden: TagTableKey[] = []
    const widths: TagTablePreferences['widths'] = {}
    for (const column of TAG_TABLE_COLUMNS) {
      if (column.group !== '固定' && Array.isArray(saved?.hidden) && saved.hidden.includes(column.key)) {
        hidden.push(column.key)
      }
      const width = saved?.widths?.[column.key]
      if (Number.isFinite(width)) widths[column.key] = columnSize(column, 0, width).width
    }
    return { hidden, widths }
  } catch {
    return DEFAULT_TAG_TABLE
  }
}

export function saveTagTablePreferences(preferences: TagTablePreferences): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  } catch {
    // 浏览器禁用本地存储时，仍可在当前表格中调整布局。
  }
}
