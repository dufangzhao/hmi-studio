import { describe, expect, it } from 'vitest'
import type { TagDefinition, WidgetManifest, WidgetSlot } from '../contracts'
import {
  compatibleTags, dynamicBindingKeys, dynamicSlotPatterns, isTagCompatible, slotTypesLabel,
} from './tagFilter'

const readSlot: WidgetSlot = { label: '状态', dataTypes: ['bool'], direction: 'read', required: true }
const writeSlot: WidgetSlot = { label: '合闸指令', dataTypes: ['bool'], direction: 'write', required: false }

function tag(overrides: Partial<TagDefinition> & Pick<TagDefinition, 'id' | 'dataType' | 'access'>): TagDefinition {
  return {
    name: overrides.id,
    deviceId: 'sim',
    ...overrides,
  } as TagDefinition
}

const manifest: WidgetManifest = {
  schemaVersion: '1.0',
  id: 'breaker-qf',
  version: '1.0.0',
  name: '断路器',
  category: 'electrical',
  renderKind: 'svg',
  defaultSize: { width: 56, height: 72 },
  resizable: true,
  rotatable: false,
  propsSchema: {},
  tagSlots: { status: readSlot, cmdClose: writeSlot },
  dynamicSlots: { 'temp\\d+': { label: '绕组温度', dataTypes: ['float32'], direction: 'read', required: false } },
  ports: [],
  topology: { role: 'switch', conduction: { mode: 'conditional', whenSlot: 'status', equals: true, pairs: [] } },
  themeTokens: [],
}

describe('isTagCompatible', () => {
  it('读槽位接受 ro/rw，拒绝 wo', () => {
    expect(isTagCompatible(tag({ id: 'a', dataType: 'bool', access: 'ro' }), readSlot)).toBe(true)
    expect(isTagCompatible(tag({ id: 'b', dataType: 'bool', access: 'rw' }), readSlot)).toBe(true)
    expect(isTagCompatible(tag({ id: 'c', dataType: 'bool', access: 'wo' }), readSlot)).toBe(false)
  })

  it('写槽位接受 wo/rw，拒绝 ro', () => {
    expect(isTagCompatible(tag({ id: 'a', dataType: 'bool', access: 'wo' }), writeSlot)).toBe(true)
    expect(isTagCompatible(tag({ id: 'b', dataType: 'bool', access: 'rw' }), writeSlot)).toBe(true)
    expect(isTagCompatible(tag({ id: 'c', dataType: 'bool', access: 'ro' }), writeSlot)).toBe(false)
  })

  it('数据类型不在槽位允许列表时拒绝', () => {
    expect(isTagCompatible(tag({ id: 'a', dataType: 'float32', access: 'ro' }), readSlot)).toBe(false)
    expect(isTagCompatible(tag({ id: 'b', dataType: 'string', access: 'ro' }), readSlot)).toBe(false)
  })
})

describe('compatibleTags', () => {
  it('按类型与方向过滤下拉候选', () => {
    const tags = [
      tag({ id: 'st.ro', dataType: 'bool', access: 'ro' }),
      tag({ id: 'st.wo', dataType: 'bool', access: 'wo' }),
      tag({ id: 'temp.1', dataType: 'float32', access: 'ro' }),
    ]
    expect(compatibleTags(tags, readSlot).map(({ id }) => id)).toEqual(['st.ro'])
    expect(compatibleTags(tags, writeSlot).map(({ id }) => id)).toEqual(['st.wo'])
  })

  it('按 ID、名称和分组实时搜索，并保留类型与方向限制', () => {
    const available = tag({ id: 'WT01.Status', name: '合闸反馈', group: '馈线 A', dataType: 'bool', access: 'ro' })
    const tags = [
      available,
      tag({ id: 'WT01.Command', name: '合闸指令', group: '馈线 A', dataType: 'bool', access: 'wo' }),
      tag({ id: 'WT01.Temp', name: '绕组温度', group: '馈线 A', dataType: 'float32', access: 'ro' }),
      tag({ id: 'WT02.Status', dataType: 'bool', access: 'ro' }),
    ]
    expect(compatibleTags(tags, readSlot, ' wt01 ')).toEqual([available])
    expect(compatibleTags(tags, readSlot, '反馈')).toEqual([available])
    expect(compatibleTags(tags, readSlot, '馈线 a')).toEqual([available])
    expect(compatibleTags(tags, readSlot, '不存在')).toEqual([])
  })
})

describe('dynamicBindingKeys', () => {
  it('只返回匹配动态槽位模式、且不属于固定槽位的键，并按数字自然排序', () => {
    const keys = dynamicBindingKeys(manifest, {
      status: 'st',
      cmdClose: 'cmd',
      temp10: 't10',
      temp2: 't2',
      unknown: 'x',
    })
    expect(keys).toEqual(['temp2', 'temp10'])
  })

  it('无动态绑定时返回空数组', () => {
    expect(dynamicBindingKeys(manifest, { status: 'st' })).toEqual([])
  })
})

describe('slotTypesLabel / dynamicSlotPatterns', () => {
  it('拼接允许类型并暴露动态槽位正则', () => {
    expect(slotTypesLabel(readSlot)).toBe('bool')
    const numeric: WidgetSlot = { ...readSlot, dataTypes: ['int16', 'float32', 'float64'] }
    expect(slotTypesLabel(numeric)).toBe('int16 / float / double')
    expect(numeric.dataTypes).toEqual(['int16', 'float32', 'float64'])
    expect(dynamicSlotPatterns(manifest)).toEqual(['temp\\d+'])
    expect(dynamicSlotPatterns({ ...manifest, dynamicSlots: undefined })).toEqual([])
  })
})
