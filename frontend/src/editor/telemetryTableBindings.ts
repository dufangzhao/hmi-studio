const CELL_SLOT_RE = /^cell_r([1-9]|1[0-9]|20)_c([1-9]|1[0-2])$/

export interface TableCellCoord {
  /** 1-based row index (1..20) */
  row: number
  /** 1-based column index (1..12) */
  col: number
}

export function tableCellSlotKey(rowIndex: number, colIndex: number): string {
  return `cell_r${rowIndex + 1}_c${colIndex + 1}`
}

export function parseTableCellSlot(slotKey: string): TableCellCoord | null {
  const match = CELL_SLOT_RE.exec(slotKey)
  if (!match) return null
  return { row: Number(match[1]), col: Number(match[2]) }
}

/**
 * 删除遥测表第 `removedIndex`（0-based）行或列时，同步清除被删行列的单元格绑定，
 * 并将后续行列的 `cell_r{r}_c{c}` 槽位编号向前平移 1 位，保留其他非单元格键不变。
 */
export function remapTableCellBindingsOnDelete(
  bindings: Readonly<Record<string, string>>,
  axis: 'rows' | 'columns',
  removedIndex: number,
): Record<string, string> {
  const removed = removedIndex + 1
  const next: Record<string, string> = {}
  for (const [key, tagId] of Object.entries(bindings)) {
    const coord = parseTableCellSlot(key)
    if (!coord) {
      next[key] = tagId
      continue
    }
    if (axis === 'rows') {
      if (coord.row === removed) continue
      const row = coord.row > removed ? coord.row - 1 : coord.row
      next[`cell_r${row}_c${coord.col}`] = tagId
    } else {
      if (coord.col === removed) continue
      const col = coord.col > removed ? coord.col - 1 : coord.col
      next[`cell_r${coord.row}_c${col}`] = tagId
    }
  }
  return next
}

/**
 * 交换遥测表 `fromIndex` 与 `toIndex`（0-based）行或列时，同步互换对应单元格槽位绑定。
 */
export function remapTableCellBindingsOnMove(
  bindings: Readonly<Record<string, string>>,
  axis: 'rows' | 'columns',
  fromIndex: number,
  toIndex: number,
): Record<string, string> {
  if (fromIndex === toIndex) return { ...bindings }
  const from = fromIndex + 1
  const to = toIndex + 1
  const next: Record<string, string> = {}
  for (const [key, tagId] of Object.entries(bindings)) {
    const coord = parseTableCellSlot(key)
    if (!coord) {
      next[key] = tagId
      continue
    }
    if (axis === 'rows') {
      const row = coord.row === from ? to : coord.row === to ? from : coord.row
      next[`cell_r${row}_c${coord.col}`] = tagId
    } else {
      const col = coord.col === from ? to : coord.col === to ? from : coord.col
      next[`cell_r${coord.row}_c${col}`] = tagId
    }
  }
  return next
}

export function normalizeTableRows(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => {
    if (typeof item === 'string') return [{ label: item }]
    if (item && typeof item === 'object' && !Array.isArray(item)) return [item as Record<string, unknown>]
    return []
  })
}

export function normalizeTableColumns(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
}
