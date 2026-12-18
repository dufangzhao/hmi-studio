import { describe, expect, it } from 'vitest'
import type { ScreenNode, TagDataType, TagDefinition } from '../contracts'
import { getWidgetManifest, widgetDefaults, widgetManifests } from '../core/widgetRegistry'
import { bindingOptions, bindVariableToNode } from './variableBinding'
import { variableWidget } from './variableWidget'

type SlotSpec = readonly [key: string, dataTypes: readonly TagDataType[]]

const READABLE_SLOTS: Record<string, readonly SlotSpec[]> = {
  'analog-gauge': [['value', ['float32', 'float64']]],
  'breaker-qf': [['status', ['bool']]],
  'busbar': [],
  'cable-head': [['status', ['bool']]],
  'clock-display': [],
  'contactor-km': [['status', ['bool']]],
  'disconnector-qs': [['status', ['bool']]],
  'earth-switch': [['status', ['bool']]],
  'equipment-image': [['status', ['bool']], ['fault', ['bool']]],
  'flow-arrow': [['power', ['float32', 'float64']], ['status', ['bool']]],
  'fuse': [['blown', ['bool']]],
  'generator': [['status', ['bool']]],
  'group-frame': [],
  'image': [],
  'motor': [['running', ['bool']], ['fault', ['bool']]],
  'nav-button': [],
  'numeric-box': [['value', ['int16', 'uint16', 'int32', 'uint32', 'float32', 'float64']]],
  'numeric-input': [['value', ['int16', 'uint16', 'int32', 'uint32', 'float32', 'float64']]],
  'power-source': [['active', ['bool']]],
  'push-button': [['feedback', ['bool']]],
  'selector-switch': [['position', ['int16', 'uint16', 'int32']]],
  'state-equipment': [['state', ['int16', 'uint16', 'int32']], ['speed', ['float32']]],
  'status-badge': [['state', ['bool']]],
  'status-led': [['state', ['bool', 'int16', 'uint16', 'int32', 'uint32']]],
  'surge-arrester': [['status', ['bool']], ['count', ['uint16', 'uint32', 'int32', 'float32']]],
  'switch-pair': [['status', ['bool']]],
  'synchroscope': [
    ['voltageDiff', ['float32', 'float64']],
    ['frequencyDiff', ['float32', 'float64']],
    ['phaseDiff', ['float32', 'float64']],
  ],
  'text-label': [['value', ['string', 'bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64']]],
  'thermal-relay': [['tripped', ['bool']]],
  'toggle-switch': [['state', ['bool']]],
  'transformer-2w': [['status', ['bool']]],
  'trend-sparkline': [['value', ['int16', 'uint16', 'int32', 'uint32', 'float32', 'float64']]],
}

function makeTag(
  overrides: Partial<TagDefinition> & Pick<TagDefinition, 'id' | 'dataType' | 'access'>,
): TagDefinition {
  return { name: overrides.id, deviceId: 'sim', ...overrides } as TagDefinition
}

function tagMap(...list: TagDefinition[]): Map<string, TagDefinition> {
  return new Map(list.map((tag) => [tag.id, tag]))
}

function makeNode(widgetId: string, overrides: Partial<ScreenNode> = {}): ScreenNode {
  const manifest = getWidgetManifest(widgetId)
  return {
    id: 'node-1',
    widgetId,
    x: 10,
    y: 20,
    width: manifest?.defaultSize.width ?? 120,
    height: manifest?.defaultSize.height ?? 40,
    props: manifest ? widgetDefaults(manifest) : {},
    tagBindings: {},
    ...overrides,
  }
}

function propsWith(widgetId: string, props: Record<string, unknown>): Record<string, unknown> {
  return { ...widgetDefaults(getWidgetManifest(widgetId)!), ...props }
}

function badgeNeutral(tag: TagDefinition): Record<string, unknown> {
  const plan = variableWidget(tag)
  if (!plan.ok || plan.widgetId !== 'status-badge') throw new Error('expected a status-badge plan')
  return plan.props
}

describe('actual widget manifests', () => {
  it('covers all 32 manifests and their non-interlock read slot types', () => {
    expect(widgetManifests.size).toBe(32)
    expect(Object.keys(READABLE_SLOTS).sort()).toEqual([...widgetManifests.keys()].sort())
    for (const [id, manifest] of widgetManifests) {
      const actual = Object.entries(manifest.tagSlots)
        .filter(([key, slot]) => slot.direction === 'read' && key !== 'interlock')
        .map(([key, slot]) => [key, [...slot.dataTypes]] as const)
      const expected = READABLE_SLOTS[id].map(([key, types]) => [key, [...types]] as const)
      expect(actual, id).toEqual(expected)
    }
  })

  it('derives compatible read options for every manifest and tag type', () => {
    const types: TagDataType[] = ['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32', 'float64', 'string']
    for (const [id, manifest] of widgetManifests) {
      const node = makeNode(id)
      for (const dataType of types) {
        for (const access of ['ro', 'rw'] as const) {
          const tag = makeTag({ id: `${id}.${dataType}.${access}`, dataType, access })
          const options = bindingOptions(node, tag, tagMap(tag))
          const expected = READABLE_SLOTS[id]
            .filter(([, allowed]) => allowed.includes(dataType))
            .map(([key]) => key)
          expect(options.map((option) => option.key), `${id}/${dataType}/${access}`).toEqual(expected)
          for (const option of options) {
            expect(option.label, `${id}/${option.key}`).toBe(manifest.tagSlots[option.key].label)
            expect(option.currentId, `${id}/${option.key}`).toBeUndefined()
            expect(option.confirm, `${id}/${option.key}`).toBeUndefined()
            expect(option.note, `${id}/${option.key}`).toBeUndefined()
          }
        }
        const writeOnly = makeTag({ id: `${id}.${dataType}.wo`, dataType, access: 'wo' })
        expect(bindingOptions(node, writeOnly, tagMap(writeOnly)), `${id}/${dataType}/wo`).toEqual([])
      }
    }
  })

  it('binds every readable slot in the actual manifests and keeps unrelated bindings', () => {
    for (const [id, manifest] of widgetManifests) {
      for (const [key, slot] of Object.entries(manifest.tagSlots)) {
        if (slot.direction !== 'read' || key === 'interlock') continue
        const tag = makeTag({ id: `${id}.${key}.tag`, dataType: slot.dataTypes[0], access: 'ro' })
        const node = makeNode(id, { tagBindings: { keep: 'keep.tag' } })
        const next = bindVariableToNode(node, tag, key, tagMap(tag))
        expect(next, `${id}.${key}`).toBeDefined()
        expect(next!.tagBindings, `${id}.${key}`).toEqual({ keep: 'keep.tag', [key]: tag.id })
        expect(next!.id).toBe(node.id)
        expect(next!.widgetId).toBe(node.widgetId)
        expect(next!.x).toBe(node.x)
        expect(next!.y).toBe(node.y)
        expect(next!.width).toBe(node.width)
        expect(next!.height).toBe(node.height)
        expect(node.tagBindings).toEqual({ keep: 'keep.tag' })
      }
    }
  })

  it('never lists or binds write or interlock slots', () => {
    const forbidden: [string, string, TagDataType][] = [
      ['breaker-qf', 'cmdClose', 'bool'],
      ['breaker-qf', 'cmdOpen', 'bool'],
      ['breaker-qf', 'interlock', 'bool'],
      ['contactor-km', 'cmdClose', 'bool'],
      ['contactor-km', 'cmdOpen', 'bool'],
      ['contactor-km', 'interlock', 'bool'],
      ['disconnector-qs', 'cmdClose', 'bool'],
      ['disconnector-qs', 'cmdOpen', 'bool'],
      ['disconnector-qs', 'interlock', 'bool'],
      ['numeric-input', 'cmd', 'float32'],
      ['numeric-input', 'interlock', 'bool'],
      ['push-button', 'cmd', 'bool'],
      ['push-button', 'interlock', 'bool'],
      ['selector-switch', 'cmd', 'int32'],
      ['selector-switch', 'interlock', 'bool'],
      ['switch-pair', 'cmdClose', 'bool'],
      ['switch-pair', 'cmdOpen', 'bool'],
      ['switch-pair', 'interlock', 'bool'],
      ['toggle-switch', 'cmd', 'bool'],
      ['toggle-switch', 'interlock', 'bool'],
    ]
    for (const [widgetId, key, dataType] of forbidden) {
      const tag = makeTag({ id: `${widgetId}.${key}.tag`, dataType, access: 'rw' })
      const node = makeNode(widgetId)
      expect(bindingOptions(node, tag, tagMap(tag)).map((option) => option.key), `${widgetId}.${key}`)
        .not.toContain(key)
      expect(bindVariableToNode(node, tag, key, tagMap(tag)), `${widgetId}.${key}`).toBeUndefined()
    }
  })
})

describe('binding filtering and preservation', () => {
  it('rejects locked nodes, missing widget types, unknown keys, write-only and string tags', () => {
    const temp = makeTag({ id: 'T01.Temp', name: '温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const locked = makeNode('numeric-box', { locked: true })
    expect(bindingOptions(locked, temp, tagMap(temp))).toEqual([])
    expect(bindVariableToNode(locked, temp, 'value', tagMap(temp))).toBeUndefined()

    const ghost = makeNode('not-a-widget')
    expect(bindingOptions(ghost, temp, tagMap(temp))).toEqual([])
    expect(bindVariableToNode(ghost, temp, 'value', tagMap(temp))).toBeUndefined()

    const node = makeNode('numeric-box')
    expect(bindVariableToNode(node, temp, 'missing', tagMap(temp))).toBeUndefined()
    const writeOnly = makeTag({ id: 'cmd', dataType: 'float32', access: 'wo' })
    expect(bindingOptions(node, writeOnly, tagMap(writeOnly))).toEqual([])
    expect(bindVariableToNode(node, writeOnly, 'value', tagMap(writeOnly))).toBeUndefined()
    const text = makeTag({ id: 'label', dataType: 'string', access: 'ro' })
    expect(bindingOptions(node, text, tagMap(text))).toEqual([])
    expect(bindVariableToNode(node, text, 'value', tagMap(text))).toBeUndefined()
    const incompatible = makeTag({ id: 'flag', dataType: 'bool', access: 'ro' })
    expect(bindingOptions(node, incompatible, tagMap(incompatible))).toEqual([])
    expect(bindVariableToNode(node, incompatible, 'value', tagMap(incompatible))).toBeUndefined()
  })

  it('rejects unregistered tags and mismatched tag ids from the saved catalog', () => {
    const temp = makeTag({ id: 'T01.Temp', name: '温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const node = makeNode('numeric-box')
    expect(bindingOptions(node, temp, new Map())).toEqual([])
    expect(bindVariableToNode(node, temp, 'value', new Map())).toBeUndefined()

    const wrongId = makeTag({ id: 'other.id', name: '温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const mismatched = new Map([[temp.id, wrongId]])
    expect(bindingOptions(node, temp, mismatched)).toEqual([])
    expect(bindVariableToNode(node, temp, 'value', mismatched)).toBeUndefined()
  })

  it('keeps write and interlock bindings, node properties and geometry intact', () => {
    const node = makeNode('breaker-qf', {
      id: 'qf-1',
      x: 100,
      y: 200,
      width: 56,
      height: 72,
      rotation: 90,
      zIndex: 7,
      groupId: 'group-a',
      faceplateOverride: 'switch-control',
      props: propsWith('breaker-qf', { label: '1QF', interlockText: '禁止并网' }),
      tagBindings: {
        status: 'old.status',
        cmdClose: 'cmd.close',
        cmdOpen: 'cmd.open',
        interlock: 'old.interlock',
      },
    })
    const snapshot = structuredClone(node)
    const tag = makeTag({ id: 'new.status', name: '新状态', dataType: 'bool', access: 'ro' })
    const tags = tagMap(tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'status', label: '合闸反馈', currentId: 'old.status' },
    ])
    const next = bindVariableToNode(node, tag, 'status', tags)!
    expect(next).not.toBe(node)
    expect(next.props).not.toBe(node.props)
    expect(next.tagBindings).not.toBe(node.tagBindings)
    expect(next).toEqual({
      ...node,
      props: { ...node.props },
      tagBindings: {
        status: 'new.status',
        cmdClose: 'cmd.close',
        cmdOpen: 'cmd.open',
        interlock: 'old.interlock',
      },
    })
    expect(node).toEqual(snapshot)
  })

  it('leaves display props of non-convention widgets unchanged', () => {
    const tag = makeTag({ id: 'T01.Temp', name: 'T01 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const tags = tagMap(tag)
    const input = makeNode('numeric-input', {
      props: propsWith('numeric-input', { label: '功率设定', unit: 'MW' }),
      tagBindings: { cmd: 'cmd.write', interlock: 'interlock.tag' },
    })
    expect(bindingOptions(input, tag, tags)).toEqual([{ key: 'value', label: '当前值' }])
    const next = bindVariableToNode(input, tag, 'value', tags)!
    expect(next.props).toEqual(input.props)
    expect(next.tagBindings).toEqual({ cmd: 'cmd.write', interlock: 'interlock.tag', value: tag.id })

    const arrow = makeNode('flow-arrow', {
      props: propsWith('flow-arrow', { label: '', unit: 'MW' }),
    })
    const arrowNext = bindVariableToNode(arrow, tag, 'power', tags)!
    expect(arrowNext.props).toEqual(arrow.props)
    expect(arrowNext.tagBindings).toEqual({ power: tag.id })
  })
})

describe('equipment-image dynamic slots', () => {
  const manifest = getWidgetManifest('equipment-image')!

  function equipmentNode(): ScreenNode {
    return makeNode('equipment-image', {
      props: {
        ...widgetDefaults(manifest),
        connectionPoints: [{ id: 'top', side: 'top', offset: 0.25 }],
        overlays: [
          { kind: 'value', slot: 'temp1', x: 0.2, y: 0.2, unit: '℃', decimals: 1 },
          { kind: 'value', slot: 'temp2', x: 0.4, y: 0.2, unit: '℃', decimals: 1 },
          { kind: 'value', slot: 'temp1', x: 0.5, y: 0.2 },
          { kind: 'value', slot: 'temp9', x: 0.6, y: 0.2 },
          { kind: 'led', slot: 'led1', x: 0.7, y: 0.2, label: '故障' },
          { kind: 'led', slot: 'led2', x: 0.8, y: 0.2, label: '运行' },
          { kind: 'value', slot: '', x: 0.9, y: 0.2 },
          null,
        ],
      },
      tagBindings: {
        fault: 'old.fault',
        temp1: 'old.temp1',
        temp3: 'old.temp3',
        led1: 'old.led1',
        unknown: 'old.unknown',
      },
    })
  }

  it('lists only bound or configured numeric overlay slots once with numbered labels', () => {
    const node = equipmentNode()
    const tag = makeTag({ id: 'T03.Temp', name: 'T03 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    expect(bindingOptions(node, tag, tagMap(tag))).toEqual([
      { key: 'temp1', label: '温度测点（temp1）', currentId: 'old.temp1' },
      { key: 'temp2', label: '温度测点（temp2）' },
      { key: 'temp3', label: '温度测点（temp3）', currentId: 'old.temp3' },
    ])
  })

  it('keeps static and configured boolean slots while excluding unknown or mismatched keys', () => {
    const node = equipmentNode()
    const tag = makeTag({ id: 'T03.Run', name: 'T03 运行', dataType: 'bool', access: 'ro' })
    expect(bindingOptions(node, tag, tagMap(tag))).toEqual([
      { key: 'status', label: '运行状态' },
      { key: 'fault', label: '故障', currentId: 'old.fault' },
      { key: 'led1', label: '状态灯（led1）', currentId: 'old.led1' },
      { key: 'led2', label: '状态灯（led2）' },
    ])
  })

  it('binds configured or bound dynamic slots and refuses unconfigured or mismatched keys', () => {
    const node = equipmentNode()
    const snapshot = structuredClone(node)
    const temp = makeTag({ id: 'T03.Temp', name: 'T03 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const next = bindVariableToNode(node, temp, 'temp2', tagMap(temp))!
    expect(next.tagBindings).toEqual({ ...node.tagBindings, temp2: 'T03.Temp' })
    expect(next.props).toEqual(node.props)
    expect(next.props.overlays).toEqual(node.props.overlays)
    expect(next.props.connectionPoints).toEqual(node.props.connectionPoints)
    expect(next).not.toBe(node)
    expect(next.props).not.toBe(node.props)
    expect(next.tagBindings).not.toBe(node.tagBindings)
    expect(node).toEqual(snapshot)

    const led = makeTag({ id: 'T03.Run', name: 'T03 运行', dataType: 'bool', access: 'ro' })
    expect(bindVariableToNode(node, led, 'led2', tagMap(led))!.tagBindings.led2).toBe('T03.Run')
    expect(bindVariableToNode(node, temp, 'temp4', tagMap(temp))).toBeUndefined()
    expect(bindVariableToNode(node, temp, 'temp9', tagMap(temp))).toBeUndefined()
    expect(bindVariableToNode(node, temp, 'unknown', tagMap(temp))).toBeUndefined()
    expect(bindVariableToNode(node, temp, 'status', tagMap(temp))).toBeUndefined()
    expect(bindVariableToNode(node, temp, 'led1', tagMap(temp))).toBeUndefined()
    expect(bindVariableToNode(node, temp, 'interlock', tagMap(temp))).toBeUndefined()
  })

  it('does not expose overlays for widgets without dynamic slot patterns', () => {
    const node = makeNode('state-equipment', {
      props: propsWith('state-equipment', {
        overlays: [{ kind: 'value', slot: 'temp1', x: 0.5, y: 0.5 }],
      }),
      tagBindings: { temp1: 'old.temp1' },
    })
    const tag = makeTag({ id: 'T03.Temp', name: 'T03 油温', dataType: 'float32', access: 'ro' })
    expect(bindingOptions(node, tag, tagMap(tag)).map((option) => option.key)).toEqual(['speed'])
    expect(bindVariableToNode(node, tag, 'temp1', tagMap(tag))).toBeUndefined()
  })
})

describe('repeat bindings', () => {
  it('returns the original node and marks the current option without confirmation', () => {
    const tag = makeTag({ id: 'T01.Temp1', name: 'T01 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const node = makeNode('numeric-box', {
      props: propsWith('numeric-box', { label: '自定义标题', unit: 'kV' }),
      tagBindings: { value: tag.id },
    })
    const snapshot = structuredClone(node)
    expect(bindingOptions(node, tag, tagMap(tag))).toEqual([
      { key: 'value', label: '遥测值', currentId: tag.id },
    ])
    expect(bindVariableToNode(node, tag, 'value', tagMap(tag))).toBe(node)
    expect(node).toEqual(snapshot)
  })

  it('keeps duplicate options visible among multiple candidates while other slots remain bindable', () => {
    const tag = makeTag({ id: 'T01.Run', name: 'T01 运行', dataType: 'bool', access: 'ro' })
    const node = makeNode('equipment-image', {
      props: propsWith('equipment-image', {
        overlays: [{ kind: 'led', slot: 'led1', x: 0.5, y: 0.5 }],
      }),
      tagBindings: { fault: tag.id, led1: tag.id },
    })
    expect(bindingOptions(node, tag, tagMap(tag))).toEqual([
      { key: 'status', label: '运行状态' },
      { key: 'fault', label: '故障', currentId: tag.id },
      { key: 'led1', label: '状态灯（led1）', currentId: tag.id },
    ])
    expect(bindVariableToNode(node, tag, 'fault', tagMap(tag))).toBe(node)
    expect(bindVariableToNode(node, tag, 'led1', tagMap(tag))).toBe(node)
    const next = bindVariableToNode(node, tag, 'status', tagMap(tag))!
    expect(next.tagBindings).toEqual({ status: tag.id, fault: tag.id, led1: tag.id })
  })
})

const NUMERIC_WIDGETS = [
  { id: 'numeric-box', slotLabel: '遥测值', placeholderLabel: '', placeholderUnit: '' },
  { id: 'trend-sparkline', slotLabel: '趋势遥测', placeholderLabel: '有功功率', placeholderUnit: 'MW' },
  { id: 'analog-gauge', slotLabel: '遥测值', placeholderLabel: '转速', placeholderUnit: 'rpm' },
] as const

describe.each(NUMERIC_WIDGETS)('$id value display follow rules', ({ id, slotLabel, placeholderLabel, placeholderUnit }) => {
  it('follows a temperature tag instead of keeping placeholder label or unit', () => {
    const manifest = getWidgetManifest(id)!
    const node = makeNode(id, { props: widgetDefaults(manifest) })
    expect(node.props.label).toBe(placeholderLabel)
    expect(node.props.unit).toBe(placeholderUnit)
    const tag = makeTag({ id: 'T01.Temp', name: 'T01 上层油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const tags = tagMap(tag)
    expect(bindingOptions(node, tag, tags)).toEqual([{ key: 'value', label: slotLabel }])
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('T01 上层油温')
    expect(next.props.unit).toBe('℃')
    const { label: _label, unit: _unit, ...restNext } = next.props
    const { label: _oldLabel, unit: _oldUnit, ...restOld } = node.props
    expect(restNext).toEqual(restOld)
  })

  it('clears the placeholder unit when the new tag has no unit', () => {
    const manifest = getWidgetManifest(id)!
    const node = makeNode(id, {
      props: widgetDefaults(manifest),
      tagBindings: { value: 'old.temp' },
    })
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'T02.Temp', name: 'T02 绕组温度', dataType: 'float32', access: 'ro' })
    const tags = tagMap(oldTag, tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'value', label: slotLabel, currentId: oldTag.id },
    ])
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('T02 绕组温度')
    expect(next.props.unit).toBe('')
  })

  it('uses manifest defaults as placeholders when props are absent', () => {
    const node = makeNode(id, { props: {} })
    const tag = makeTag({ id: 'T03.Temp', name: 'T03 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const next = bindVariableToNode(node, tag, 'value', tagMap(tag))!
    expect(next.props).toEqual({ label: 'T03 油温', unit: '℃' })
  })

  it('follows a new variable when label and unit still match the old variable', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.press', name: '新压力', dataType: 'float32', access: 'ro', unit: 'MPa' })
    const node = makeNode(id, {
      props: propsWith(id, { label: oldTag.name, unit: oldTag.unit }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'value', label: slotLabel, currentId: oldTag.id },
    ])
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('新压力')
    expect(next.props.unit).toBe('MPa')
  })

  it('keeps a custom title on replacement and reminds the user to check it', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.press', name: '新压力', dataType: 'float32', access: 'ro', unit: 'MPa' })
    const node = makeNode(id, {
      props: propsWith(id, { label: '手工标题', unit: '℃' }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    const [option] = bindingOptions(node, tag, tags)
    expect(option).toMatchObject({ key: 'value', label: slotLabel, currentId: oldTag.id })
    expect(option.confirm).toBeUndefined()
    expect(option.note).toContain('手工标题')
    expect(option.note).toMatch(/核对/)
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('手工标题')
    expect(next.props.unit).toBe('MPa')
  })

  it('requires confirmation for a custom non-empty unit conflict and states old and new units', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.temp', name: '新温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const node = makeNode(id, {
      props: propsWith(id, { label: '', unit: 'kV' }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    const [option] = bindingOptions(node, tag, tags)
    expect(option).toMatchObject({ key: 'value', label: slotLabel, currentId: oldTag.id, confirm: true })
    expect(option.note).toContain('kV')
    expect(option.note).toContain('℃')
    expect(option.note).toMatch(/不做数值换算/)
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('新温度')
    expect(next.props.unit).toBe('℃')
  })

  it('requires confirmation before clearing a custom unit when the new tag has no unit', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.value', name: '新运行值', dataType: 'float32', access: 'ro' })
    const node = makeNode(id, {
      props: propsWith(id, { label: '', unit: 'kV' }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    const [option] = bindingOptions(node, tag, tags)
    expect(option.confirm).toBe(true)
    expect(option.note).toContain('kV')
    expect(option.note).toMatch(/清空/)
    expect(option.note).toMatch(/不做数值换算/)
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.unit).toBe('')
    expect(next.props.label).toBe('新运行值')
  })

  it('does not require confirmation when the custom unit already equals the new unit', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.press', name: '新压力', dataType: 'float32', access: 'ro', unit: 'MPa' })
    const node = makeNode(id, {
      props: propsWith(id, { label: '', unit: 'MPa' }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'value', label: slotLabel, currentId: oldTag.id },
    ])
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.unit).toBe('MPa')
  })

  it('combines unit confirmation and retained custom title notes when replacing', () => {
    const oldTag = makeTag({ id: 'old.temp', name: '旧温度', dataType: 'float32', access: 'ro', unit: '℃' })
    const tag = makeTag({ id: 'new.press', name: '新压力', dataType: 'float32', access: 'ro', unit: 'MPa' })
    const node = makeNode(id, {
      props: propsWith(id, { label: '手工标题', unit: 'kV' }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    const [option] = bindingOptions(node, tag, tags)
    expect(option.confirm).toBe(true)
    expect(option.note).toContain('kV')
    expect(option.note).toContain('MPa')
    expect(option.note).toMatch(/不做数值换算/)
    expect(option.note).toContain('手工标题')
    expect(option.note).toMatch(/核对/)
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('手工标题')
    expect(next.props.unit).toBe('MPa')
  })

  it('follows the old unit even when non-empty before the replacement', () => {
    const oldTag = makeTag({ id: 'old.press', name: '旧压力', dataType: 'float32', access: 'ro', unit: 'kPa' })
    const tag = makeTag({ id: 'new.press', name: '新压力', dataType: 'float32', access: 'ro', unit: 'MPa' })
    const node = makeNode(id, {
      props: propsWith(id, { label: oldTag.name, unit: oldTag.unit }),
      tagBindings: { value: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'value', label: slotLabel, currentId: oldTag.id },
    ])
    const next = bindVariableToNode(node, tag, 'value', tags)!
    expect(next.props.label).toBe('新压力')
    expect(next.props.unit).toBe('MPa')
  })
})

describe('display property scope', () => {
  it('only updates allowed display props and preserves geometry, ranges, ports and other bindings', () => {
    const manifest = getWidgetManifest('analog-gauge')!
    const node = makeNode('analog-gauge', {
      id: 'gauge-1',
      x: 50,
      y: 60,
      width: 168,
      height: 168,
      rotation: 15,
      zIndex: 9,
      groupId: 'g-1',
      faceplateOverride: 'custom-faceplate',
      props: {
        ...widgetDefaults(manifest),
        label: '转速',
        unit: 'rpm',
        min: 5,
        max: 100,
        decimals: 2,
        majorTicks: 8,
        zones: [{ from: 5, to: 50, color: 'good' }],
      },
      tagBindings: { keep: 'other.tag' },
    })
    const snapshot = structuredClone(node)
    const tag = makeTag({ id: 'T01.Temp', name: 'T01 油温', dataType: 'float32', access: 'ro', unit: '℃' })
    const next = bindVariableToNode(node, tag, 'value', tagMap(tag))!
    expect(next).not.toBe(node)
    expect(next.props).not.toBe(node.props)
    expect(next.tagBindings).not.toBe(node.tagBindings)
    expect(next).toMatchObject({
      id: 'gauge-1',
      widgetId: 'analog-gauge',
      x: 50,
      y: 60,
      width: 168,
      height: 168,
      rotation: 15,
      zIndex: 9,
      groupId: 'g-1',
      faceplateOverride: 'custom-faceplate',
    })
    expect(next.props).toMatchObject({
      label: 'T01 油温',
      unit: '℃',
      min: 5,
      max: 100,
      decimals: 2,
      majorTicks: 8,
      zones: [{ from: 5, to: 50, color: 'good' }],
    })
    expect(next.tagBindings).toEqual({ keep: 'other.tag', value: 'T01.Temp' })
    expect(node).toEqual(snapshot)
  })
})

describe('status-badge neutral copy rules', () => {
  const tag = makeTag({ id: 'T01.Run', name: 'T01 运行', dataType: 'bool', access: 'ro' })

  it('replaces factory grid-connection copy and colors with neutral copy from variableWidget', () => {
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', { blink: true, showIcon: false }),
    })
    expect(node.props.onText).toBe('允许并网')
    expect(node.props.offText).toBe('禁止并网')
    expect(node.props.onTone).toBe('good')
    expect(node.props.offTone).toBe('alarm')
    const next = bindVariableToNode(node, tag, 'state', tagMap(tag))!
    const neutral = badgeNeutral(tag)
    expect(next.props.onText).toBe(neutral.onText)
    expect(next.props.offText).toBe(neutral.offText)
    expect(next.props.onTone).toBe(neutral.onTone)
    expect(next.props.offTone).toBe(neutral.offTone)
    expect(next.props.onTone).toBe('accent')
    expect(next.props.offTone).toBe('accent')
    expect(next.props.blink).toBe(true)
    expect(next.props.showIcon).toBe(false)
    expect(next.tagBindings).toEqual({ state: tag.id })
  })

  it('treats missing props as factory copy', () => {
    const node = makeNode('status-badge', { props: {} })
    const next = bindVariableToNode(node, tag, 'state', tagMap(tag))!
    const neutral = badgeNeutral(tag)
    expect(next.props).toEqual({
      onText: neutral.onText,
      offText: neutral.offText,
      onTone: neutral.onTone,
      offTone: neutral.offTone,
    })
  })

  it('replaces a previous automatic copy using the old variable name', () => {
    const oldTag = makeTag({ id: 'old.run', name: '旧运行', dataType: 'bool', access: 'ro' })
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', {
        onText: `${oldTag.name} · 是`,
        offText: `${oldTag.name} · 否`,
        onTone: 'accent',
        offTone: 'accent',
        blink: true,
      }),
      tagBindings: { state: oldTag.id },
    })
    const tags = tagMap(oldTag, tag)
    expect(bindingOptions(node, tag, tags)).toEqual([
      { key: 'state', label: '状态', currentId: oldTag.id },
    ])
    const next = bindVariableToNode(node, tag, 'state', tags)!
    const neutral = badgeNeutral(tag)
    expect(next.props).toMatchObject({
      onText: neutral.onText,
      offText: neutral.offText,
      onTone: 'accent',
      offTone: 'accent',
      blink: true,
    })
  })

  it('preserves custom copy in automatic format when it differs from the known old variable name', () => {
    const oldTag = makeTag({ id: 'old.run', name: '旧运行', dataType: 'bool', access: 'ro' })
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', {
        onText: '自定义名称 · 是',
        offText: '自定义名称 · 否',
        onTone: 'good',
        offTone: 'alarm',
      }),
      tagBindings: { state: oldTag.id },
    })
    const next = bindVariableToNode(node, tag, 'state', tagMap(oldTag, tag))!
    expect(next.props).toEqual(node.props)
    expect(next.tagBindings).toEqual({ state: tag.id })
  })

  it('preserves custom copy and appearance', () => {
    const oldTag = makeTag({ id: 'old.run', name: '旧运行', dataType: 'bool', access: 'ro' })
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', {
        onText: '运行中',
        offText: '已停止',
        onTone: 'good',
        offTone: 'alarm',
        blink: true,
      }),
      tagBindings: { state: oldTag.id },
    })
    const next = bindVariableToNode(node, tag, 'state', tagMap(oldTag, tag))!
    expect(next.props).toEqual(node.props)
    expect(next.tagBindings).toEqual({ state: tag.id })
  })

  it('updates only automatic halves and keeps customized halves', () => {
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', {
        onText: '运行中',
        offText: '禁止并网',
        onTone: 'warn',
        offTone: 'alarm',
      }),
    })
    const next = bindVariableToNode(node, tag, 'state', tagMap(tag))!
    const neutral = badgeNeutral(tag)
    expect(next.props.onText).toBe('运行中')
    expect(next.props.onTone).toBe('warn')
    expect(next.props.offText).toBe(neutral.offText)
    expect(next.props.offTone).toBe('accent')
  })

  it('preserves a customized tone even when the factory copy is updated', () => {
    const node = makeNode('status-badge', {
      props: propsWith('status-badge', { onTone: 'warn', offTone: 'alarm' }),
    })
    const next = bindVariableToNode(node, tag, 'state', tagMap(tag))!
    const neutral = badgeNeutral(tag)
    expect(next.props.onText).toBe(neutral.onText)
    expect(next.props.offText).toBe(neutral.offText)
    expect(next.props.onTone).toBe('warn')
    expect(next.props.offTone).toBe('accent')
  })
})
