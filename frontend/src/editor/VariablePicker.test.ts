import { it, expect } from 'vitest'
import type { TagDefinition } from '../contracts'
import { filterVariables } from './VariablePicker'

it('searches a compatible slot by multiple terms, preserving exact identifiers and order', () => {
  const first: TagDefinition = { id: ' Temp,1 ', name: '油温', deviceId: 'SIM-2', group: '主变', unit: '℃', dataType: 'float32', access: 'ro' }
  const tags: TagDefinition[] = [first, { ...first, id: 'Temp,1', deviceId: 'sim-1' }]
  expect(filterVariables(tags, ' 主变  ℃ ')).toEqual(tags)
  expect(filterVariables(tags, 'sim-2 油温 Temp')).toEqual([first])
  expect(filterVariables(tags, 'temp,1').map(t => t.id)).toEqual([' Temp,1 ', 'Temp,1'])
  expect(filterVariables(tags, '不可用')).toEqual([])
  expect(filterVariables(tags, ' ')).toBe(tags)
})
