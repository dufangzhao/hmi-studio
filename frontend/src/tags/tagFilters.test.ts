import { describe, expect, it } from 'vitest'
import {
  changedIdSet, deviceOptions, EMPTY_TAG_FILTERS, filterTags, groupOptions, hasActiveFilters,
  paginate, sortTags, tagFilterCounts,
} from './tagFilters'
import { editableDevices, editableTags } from './tagFixtures'

describe('signal search, filters and sorting', () => {
  it('searches ids, names, devices, units and visible English type names', () => {
    const tags = editableTags()
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 't02.temp1' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: '压力' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'rpm' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'double' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'FLOAT32' })).toEqual([tags[0]])
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'float64' })).toEqual([tags[2]])
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, query: 'TwinCAT' })).toHaveLength(3)
  })

  it('filters by device, group, access and changed state', () => {
    const tags = editableTags()
    const changed = changedIdSet([tags[0]])
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, deviceId: 'sim-1' })).toHaveLength(3)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, group: 'GEN' })).toHaveLength(1)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, access: 'ro' })).toHaveLength(3)
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, changedOnly: true }, changed)).toHaveLength(1)
  })

  it('历史和报警只统计明确启用的变量，同时选中时再与搜索、权限和草稿修改取交集', () => {
    const [both, unconfigured, history] = editableTags()
    const alarm = { ...unconfigured, id: 'Trip', access: 'rw' as const, alarm: { enabled: true } }
    const disabled = { ...unconfigured, id: 'Off', access: 'wo' as const,
      history: { enabled: false as const }, alarm: { enabled: false } }
    const tags = [both, unconfigured, history, alarm, disabled]
    expect(tagFilterCounts(tags)).toMatchObject({ access: { ro: 3, rw: 1, wo: 1 }, history: 2, alarm: 2 })
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, history: true })).toEqual([both, history])
    expect(filterTags(tags, { ...EMPTY_TAG_FILTERS, alarm: true })).toEqual([both, alarm])
    const enabled = { ...EMPTY_TAG_FILTERS, history: true, alarm: true }
    expect(filterTags(tags, enabled)).toEqual([both])
    expect(filterTags(tags, { ...enabled, query: '转速' })).toEqual([])
    expect(filterTags(tags, { ...enabled, access: 'rw' })).toEqual([])
    const changed = { ...enabled, changedOnly: true, query: '油温' }
    expect(filterTags(tags, changed, changedIdSet([history]))).toEqual([])
    expect(filterTags(tags, changed, changedIdSet([both]))).toEqual([both])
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
    expect(hasActiveFilters({ ...EMPTY_TAG_FILTERS, history: true })).toBe(true)
    expect(hasActiveFilters({ ...EMPTY_TAG_FILTERS, alarm: true })).toBe(true)
    const page = paginate([1, 2, 3, 4, 5], 9, 2)
    expect(page).toMatchObject({ page: 3, pageCount: 3, total: 5, start: 5, end: 5 })
    expect(page.items).toEqual([5])
    expect(paginate([], 2, 50)).toMatchObject({ page: 1, pageCount: 1, total: 0, start: 0, end: 0 })
  })
})
