import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagsJson } from '../../contracts'
import { catalogFromVersion } from '../tagDraft'
import { validateCatalog } from '../tagValidation'
import { buildAutoMapping } from './columns'
import { buildTagImportPreview } from './merge'
import type { ParsedTagRow, ParsedTagSheet } from './types'

function readProject(): TagsJson {
  const raw = readFileSync(new URL('../../../../docs/examples/legacy-210-tags.json', import.meta.url), 'utf8')
  return JSON.parse(raw) as TagsJson
}

function readExampleCsv(): ParsedTagSheet {
  const raw = readFileSync(new URL('../../../../docs/examples/倍福-Modbus-模拟点表.csv', import.meta.url), 'utf8')
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '')
  const rows: ParsedTagRow[] = lines.map((line, index) => ({
    rowNumber: index + 1,
    cells: line.split(',').map((cell) => cell.trim()),
  }))
  return { sheets: ['倍福-Modbus-模拟点表'], sheetIndex: 0, rows, warnings: [] }
}

/** 第一次只导入 TwinCAT 变量，第二次再用第五阶段模拟表按完整编号补地址。 */
function twinCatTags(): TagDefinition[] {
  return [
    {
      id: 'BCDEMO.Run', name: '模拟风机运行', group: 'BCDEMO', dataType: 'bool',
      access: 'ro', deviceId: 'sim-1', initialValue: false,
    },
    {
      id: 'BCDEMO.Temp', name: '模拟温度', group: 'BCDEMO', dataType: 'float32',
      access: 'ro', deviceId: 'sim-1', unit: '℃', initialValue: 25,
    },
    {
      id: 'BCDEMO.Speed', name: '模拟转速', group: 'BCDEMO', dataType: 'uint16',
      access: 'ro', deviceId: 'sim-1', unit: 'rpm', initialValue: 1500,
    },
    {
      id: 'BCDEMO.Count', name: '模拟累计件数', group: 'BCDEMO', dataType: 'uint32',
      access: 'ro', deviceId: 'sim-1', unit: '件', initialValue: 123456,
    },
  ]
}

describe('原 210 点表补倍福地址表', () => {
  it('保持原有 210 条不变，按编号补 4 条地址，并区分同偏移跨区域', () => {
    const project = readProject()
    expect(project.tags).toHaveLength(210)
    const withVariables: TagsJson = { ...project, tags: [...project.tags, ...twinCatTags()] }
    const parsed = readExampleCsv()
    const preview = buildTagImportPreview({
      catalog: withVariables,
      rows: parsed.rows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(parsed.rows, 0, parsed.sheets, 0),
      defaults: { modbusMode: 'offset' },
    })

    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ added: 0, modified: 4, errors: 0 })
    expect(preview.summary).toMatchObject({ matched: 4, pendingAddress: 0, unmatched: 0, conflicts: 0 })
    expect(preview.catalog.tags).toHaveLength(214)
    expect(preview.catalog.tags.slice(0, 210)).toEqual(project.tags)

    const run = preview.catalog.tags.find((tag) => tag.id === 'BCDEMO.Run')!
    const temp = preview.catalog.tags.find((tag) => tag.id === 'BCDEMO.Temp')!
    const speed = preview.catalog.tags.find((tag) => tag.id === 'BCDEMO.Speed')!
    const count = preview.catalog.tags.find((tag) => tag.id === 'BCDEMO.Count')!
    expect(run.address?.modbus).toEqual({ area: 'discreteInput', offset: 32768 })
    expect(temp.address?.modbus).toEqual({ area: 'inputRegister', offset: 32768, byteOrder: 'ABCD' })
    expect(speed.address?.modbus).toEqual({ area: 'inputRegister', offset: 32770, byteOrder: 'ABCD' })
    expect(count.address?.modbus).toEqual({ area: 'inputRegister', offset: 32771, byteOrder: 'ABCD' })
    // 同一个 32768 分别落在离散输入和输入寄存器，不是冲突。
    expect(run.address?.modbus?.offset).toBe(temp.address?.modbus?.offset)
    expect(run.address?.modbus?.area).not.toBe(temp.address?.modbus?.area)

    const draft = catalogFromVersion({ etag: '"project-regression"', tags: { ...preview.catalog, values: {} } })
    const issues = validateCatalog(draft)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(issues.some((issue) => issue.code === 'HMI013')).toBe(false)
  })

  it('重复导入同一张地址表为 4 条无变化，不重写 rawType 或其它协议', () => {
    const project = readProject()
    const firstCatalog: TagsJson = { ...project, tags: [...project.tags, ...twinCatTags()] }
    const parsed = readExampleCsv()
    const mapping = buildAutoMapping(parsed.rows, 0, parsed.sheets, 0)
    const first = buildTagImportPreview({
      catalog: firstCatalog, rows: parsed.rows, headerRowIndex: 0, mapping,
    })
    const second = buildTagImportPreview({
      catalog: first.catalog, rows: parsed.rows, headerRowIndex: 0, mapping,
    })
    expect(second.counts).toMatchObject({ added: 0, modified: 0, unchanged: 4, errors: 0 })
    expect(second.catalog.tags).toHaveLength(214)
    for (const tag of second.catalog.tags) {
      expect(tag.address?.modbus?.rawType).toBeUndefined()
    }
  })
})
