import { describe, expect, it } from 'vitest'
import {
  changedIdSet, deviceOptions, EMPTY_TAG_FILTERS, filterTags, groupOptions, hasActiveFilters,
  paginate, sortTags,
} from './tagFilters'
import { editableDevices, editableTags } from './tagFixtures'

describe('signal search, filters and sorting', () => {
  it('searches ids, names, devices, units and visible English type names', () => {
    const tags = editableTags()
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 't02.temp1' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: '压力' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'rpm' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'double' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'TwinCAT' })).toHaveLength(3)
  })

  it('filters by device, group, type, access, history, alarm and changed state', () => {
    const tags = editableTags()
    const changed = changedIdSet([tags[0]])
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, deviceId: 'sim-1' })).toHaveLength(3)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, group: 'GEN' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, dataType: 'float32' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, dataType: 'float64' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, access: 'ro' })).toHaveLength(3)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, history: 'on' })).toHaveLength(2)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, alarm: 'on' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, changedOnly: true }, changed)).toHaveLength(1)
  })

  it('sorts by visible columns and keeps id as a stable tie breaker', () => {
    const tags = editableTags()
    const byName = sortTags(tags, { key: 'name', direction: 'asc' }, editableDevices())
    expect(byName.map((tag) => tag.id)).toEqual(['GEN.Speed', 'T02.Temp1', 'T02.PressureOk'])
    const byTypeDesc = sortTags(tags, { key: 'dataType', direction: 'desc' }, editableDevices())
    expect(byTypeDesc[0].dataType).toBe('float64')
    expect(sortTags(tags, { key: 'id', direction: 'desc' }, [])[0].id).toBe('T02.Temp1')
  })

  it('lists device and group counts without changing the draft', () => {
    const tags = editableTags()
    expect(deviceOptions(editableDevices(), tags)).toEqual([
      { id: 'meter-mb-1', count: 0 },
      { id: 'plc-s7-1', count: 0 },
      { id: 'sim-1', count: 3 },
    ])
    expect(groupOptions(tags)).toEqual([
      { group: 'GEN', count: 1 },
      { group: 'HV/T02', count: 2 },
    ])
  })

  it('reports active filters and clamps pagination', () => {
    expect(hasActiveFilters(EMPTY_TAG_FILTERS)).toBe(false)
    expect(hasActiveFilters({ ...EMPTY_TAG_FILTERS, query: 'temp' })).toBe(true)
    const page = paginate([1, 2, 3, 4, 5], 9, 2)
    expect(page).toMatchObject({ page: 3, pageCount: 3, total: 5, start: 5, end: 5 })
    expect(page.items).toEqual([5])
    expect(paginate([], 2, 50)).toMatchObject({ page: 1, pageCount: 1, total: 0, start: 0, end: 0 })
  })
})
