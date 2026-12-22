import { describe, expect, it } from 'vitest'
import type { TagDefinition } from '../contracts'
import {
  buildTelemetryCardGroupFill,
  groupTelemetryCardTags,
  hasTelemetryCardCustomRows,
  hasTelemetryCardRowBindings,
  nextTelemetryCardRowNumber,
  replaceTelemetryCardRowBindings,
  telemetryCardDecimalsFromFormat,
  type TelemetryCardGroup,
} from './telemetryCardGroups'

function tag(
  overrides: Partial<TagDefinition> & Pick<TagDefinition, 'id' | 'dataType' | 'access' | 'deviceId'>,
): TagDefinition {
  return { name: overrides.id, ...overrides } as TagDefinition
}

describe('telemetryCardGroups', () => {
  it('groups only readable numeric tags with non-empty group, preserving tag order and exact deviceId + group', () => {
    const tags: TagDefinition[] = [
      tag({ id: 'A.1', name: 'A1', dataType: 'float32', access: 'ro', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'B.1', name: 'B1', dataType: 'bool', access: 'ro', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'A.2', name: 'A2', dataType: 'int16', access: 'rw', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'C.1', name: 'C1', dataType: 'float32', access: 'wo', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'D.1', name: 'D1', dataType: 'float64', access: 'ro', deviceId: 'd2', group: 'G1' }),
      tag({ id: 'E.1', name: 'E1', dataType: 'uint16', access: 'ro', deviceId: 'd1', group: 'G2' }),
      tag({ id: 'F.1', name: 'F1', dataType: 'float32', access: 'ro', deviceId: 'd1' }),
      tag({ id: 'G.1', name: 'G1', dataType: 'float32', access: 'ro', deviceId: 'd1', group: '   ' }),
      tag({ id: 'H.1', name: 'H1', dataType: 'string', access: 'ro', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'A.3', name: 'A3', dataType: 'uint32', access: 'ro', deviceId: 'd1', group: 'G1' }),
      tag({ id: 'A.4', name: 'A4', dataType: 'int32', access: 'rw', deviceId: 'd1', group: 'G1' }),
    ]
    const groups = groupTelemetryCardTags(tags)
    expect(groups.map((group) => ({
      deviceId: group.deviceId,
      group: group.group,
      ids: group.tags.map((item) => item.id),
    }))).toEqual([
      { deviceId: 'd1', group: 'G1', ids: ['A.1', 'A.2', 'A.3', 'A.4'] },
      { deviceId: 'd2', group: 'G1', ids: ['D.1'] },
      { deviceId: 'd1', group: 'G2', ids: ['E.1'] },
    ])
    expect(new Set(groups.map((group) => group.key)).size).toBe(3)

    const spaced = groupTelemetryCardTags([
      tag({ id: 'S.1', dataType: 'float32', access: 'ro', deviceId: 'd', group: 'G' }),
      tag({ id: 'S.2', dataType: 'float32', access: 'ro', deviceId: 'd', group: 'G ' }),
    ])
    expect(spaced.map((group) => group.group)).toEqual(['G', 'G '])
    expect(groupTelemetryCardTags([])).toEqual([])
  })

  it.each([
    ['0', 0],
    ['0.0', 1],
    ['0.00', 2],
    ['0.000', 3],
    ['0.000000', 6],
    ['0.0000000', 6],
    ['F0', 0],
    ['F2', 2],
    ['F6', 6],
    ['F7', 6],
    ['F999', 6],
    ['f3', 3],
    ['N2', 2],
    ['n4', 4],
    ['N0', 0],
    [undefined, 1],
    ['', 1],
    ['#,##0.00', 1],
    ['0.0 kW', 1],
    ['F', 1],
    ['0.', 1],
  ] as [string | undefined, number][])('extracts decimals from format %s as %i', (format, expected) => {
    expect(telemetryCardDecimalsFromFormat(format)).toBe(expected)
  })

  it('caps oversized precision formats at 6 decimals', () => {
    expect(telemetryCardDecimalsFromFormat(`0.${'0'.repeat(100)}`)).toBe(6)
    expect(telemetryCardDecimalsFromFormat(`F${'9'.repeat(400)}`)).toBe(6)
  })

  it('builds rows and row bindings in tag order without trimming IDs or units', () => {
    const group = groupTelemetryCardTags([
      tag({ id: ' 1#.Ia ', name: 'A相电流', dataType: 'float32', access: 'ro', unit: 'A', deviceId: 'sim', group: 'G', format: '0.00' }),
      tag({ id: '1#.Ib', name: 'B相电流', dataType: 'float32', access: 'rw', deviceId: 'sim', group: 'G', format: 'F2' }),
      tag({ id: '1#.Uab', name: '', dataType: 'int32', access: 'ro', unit: '', deviceId: 'sim', group: 'G', format: '0' }),
      tag({ id: '1#.P', name: '有功功率', dataType: 'float64', access: 'ro', unit: 'kW', deviceId: 'sim', group: 'G', format: 'N3' }),
    ])[0]
    expect(group).toBeDefined()
    expect(buildTelemetryCardGroupFill(group)).toEqual({
      ok: true,
      rows: [
        { key: 'row1', label: 'A相电流', unit: 'A', decimals: 2, format: 'decimal', valueTone: 'auto' },
        { key: 'row2', label: 'B相电流', unit: '', decimals: 2, format: 'decimal', valueTone: 'auto' },
        { key: 'row3', label: '', unit: '', decimals: 0, format: 'decimal', valueTone: 'auto' },
        { key: 'row4', label: '有功功率', unit: 'kW', decimals: 3, format: 'decimal', valueTone: 'auto' },
      ],
      bindings: {
        row1: ' 1#.Ia ',
        row2: '1#.Ib',
        row3: '1#.Uab',
        row4: '1#.P',
      },
    })
  })

  it('allows exactly 32 tags and rejects more than 32, duplicate IDs, or empty groups without truncation', () => {
    const makeGroup = (count: number, prefix: string): TelemetryCardGroup => {
      const tags = Array.from({ length: count }, (_, index) => tag({
        id: `${prefix}.${index + 1}`,
        name: `测点 ${index + 1}`,
        dataType: 'float32',
        access: 'ro',
        deviceId: 'sim',
        group: 'G',
      }))
      return groupTelemetryCardTags(tags)[0]
    }

    const maxGroup = makeGroup(32, 'MAX')
    const maxResult = buildTelemetryCardGroupFill(maxGroup)
    expect(maxResult.ok).toBe(true)
    if (maxResult.ok) {
      expect(maxResult.rows).toHaveLength(32)
      expect(maxResult.bindings.row32).toBe('MAX.32')
      expect(maxResult.rows[31]).toMatchObject({ key: 'row32', label: '测点 32' })
    }

    const tooMany = buildTelemetryCardGroupFill(makeGroup(33, 'BIG'))
    expect(tooMany.ok).toBe(false)
    if (!tooMany.ok) {
      expect(tooMany.code).toBe('too_many')
      expect(tooMany.message).toContain('33')
      expect(tooMany.message).toContain('32')
    }

    const duplicateGroup = groupTelemetryCardTags([
      tag({ id: 'DUP.1', name: '重复一', dataType: 'float32', access: 'ro', deviceId: 'sim', group: 'D' }),
      tag({ id: 'DUP.1', name: '重复二', dataType: 'float32', access: 'rw', deviceId: 'sim', group: 'D' }),
    ])[0]
    const duplicate = buildTelemetryCardGroupFill(duplicateGroup)
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) {
      expect(duplicate.code).toBe('duplicate_ids')
      expect(duplicate.message).toContain('DUP.1')
    }

    const spacedIds = buildTelemetryCardGroupFill(groupTelemetryCardTags([
      tag({ id: 'A', name: '无空格', dataType: 'float32', access: 'ro', deviceId: 'sim', group: 'S' }),
      tag({ id: ' A ', name: '有空格', dataType: 'float32', access: 'ro', deviceId: 'sim', group: 'S' }),
    ])[0])
    expect(spacedIds).toMatchObject({
      ok: true,
      bindings: { row1: 'A', row2: ' A ' },
    })

    const empty = buildTelemetryCardGroupFill({ key: 'k', deviceId: 'sim', group: '空', tags: [] })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.code).toBe('empty')
  })

  it('replaces only row1..row32 bindings and preserves all other keys', () => {
    expect(replaceTelemetryCardRowBindings(
      {
        row1: 'OLD.1',
        row2: 'OLD.2',
        row32: 'OLD.32',
        row33: 'KEEP.33',
        row0: 'KEEP.0',
        extra: 'KEEP.EXTRA',
      },
      { row1: 'NEW.1', row2: 'NEW.2' },
    )).toEqual({
      row33: 'KEEP.33',
      row0: 'KEEP.0',
      extra: 'KEEP.EXTRA',
      row1: 'NEW.1',
      row2: 'NEW.2',
    })
  })

  it('detects existing row bindings and custom rows for replacement wording', () => {
    expect(hasTelemetryCardRowBindings({})).toBe(false)
    expect(hasTelemetryCardRowBindings({ row1: '' })).toBe(false)
    expect(hasTelemetryCardRowBindings({ row33: 'T', extra: 'T' })).toBe(false)
    expect(hasTelemetryCardRowBindings({ row1: 'T' })).toBe(true)
    expect(hasTelemetryCardRowBindings({ row32: 'T' })).toBe(true)

    const defaults = [
      { key: 'row1', label: '电流', unit: 'A', decimals: 1, format: 'decimal', valueTone: 'good' },
      { key: 'row2', label: '电压', unit: 'V', decimals: 1, format: 'decimal', valueTone: 'auto' },
    ]
    expect(hasTelemetryCardCustomRows([], defaults)).toBe(false)
    expect(hasTelemetryCardCustomRows(defaults.map((row) => ({ ...row })), defaults)).toBe(false)
    expect(hasTelemetryCardCustomRows([
      { valueTone: 'good', format: 'decimal', decimals: 1, unit: 'A', label: '电流', key: 'row1' },
      defaults[1],
    ], defaults)).toBe(false)
    expect(hasTelemetryCardCustomRows([
      { ...defaults[0], warnHigh: undefined },
      defaults[1],
    ], defaults)).toBe(false)
    expect(hasTelemetryCardCustomRows([
      { ...defaults[0], label: '自定义' },
      defaults[1],
    ], defaults)).toBe(true)
    expect(hasTelemetryCardCustomRows([defaults[0]], defaults)).toBe(true)
    expect(hasTelemetryCardCustomRows([
      { ...defaults[0], warnHigh: 10 },
      defaults[1],
    ], defaults)).toBe(true)
  })

  it('allocates the lowest free row number in original order without touching bound slots', () => {
    const row = (key: string) => ({ key })
    expect(nextTelemetryCardRowNumber([])).toBe(1)
    expect(nextTelemetryCardRowNumber([row('row1'), row('row2')])).toBe(3)
    expect(nextTelemetryCardRowNumber([row('row1'), row('row3')])).toBe(2)
    expect(nextTelemetryCardRowNumber([{ key: '' }])).toBe(2)
    expect(nextTelemetryCardRowNumber([{ key: ' row1 ' }])).toBe(2)

    const rows2to32 = Array.from({ length: 31 }, (_, index) => row(`row${index + 2}`))
    expect(nextTelemetryCardRowNumber(rows2to32)).toBe(1)
    expect(nextTelemetryCardRowNumber(rows2to32, { extra: 'KEEP' })).toBe(1)
    expect(nextTelemetryCardRowNumber(rows2to32, { row1: '' })).toBe(1)
    expect(nextTelemetryCardRowNumber(rows2to32, { row1: 'BOUND' })).toBeUndefined()
    expect(nextTelemetryCardRowNumber([row('row2')], { row1: 'BOUND' })).toBe(3)
    expect(nextTelemetryCardRowNumber(Array.from({ length: 32 }, (_, index) => row(`row${index + 1}`)))).toBeUndefined()
  })
})
