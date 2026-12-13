import { describe, expect, it } from 'vitest'
import type { ScreenEdge, ScreenNode, WidgetManifest } from '../contracts'
import equipmentImage from '../widgets/equipment-image/manifest.json'
import stateEquipment from '../widgets/state-equipment/manifest.json'
import {
  addConnectionPoint,
  buildConnectionPointProps,
  connectionCounts,
  connectionPointConflictMessage,
  connectionPointRemovalGuard,
  connectionPointStatusLabel,
  connectionPointSummary,
  findPositionConflict,
  formatOffsetPercent,
  hasInvalidConnectionPoints,
  nextConnectionPointId,
  parseOffsetPercent,
  readConnectionPoints,
  removeConnectionPoint,
  suggestConnectionOffset,
  updateConnectionPoint,
  usesLegacyConnectionPoints,
} from './connectionPointEditor'
import type { ConnectionPoint } from './connectionPointEditor'

const equipmentManifest = equipmentImage as unknown as WidgetManifest
const stateManifest = stateEquipment as unknown as WidgetManifest

function nodeFor(
  widgetId: string, props: Record<string, unknown>, overrides: Partial<ScreenNode> = {},
): ScreenNode {
  return {
    id: 'eq-1', widgetId, x: 0, y: 0, width: 160, height: 120, props, tagBindings: {}, ...overrides,
  }
}

function edge(
  id: string, sourceNode: string, sourcePort: string, targetNode: string, targetPort: string,
): ScreenEdge {
  return {
    id,
    source: { nodeId: sourceNode, portId: sourcePort },
    target: { nodeId: targetNode, portId: targetPort },
    kind: 'cable',
  }
}

describe('当前有效连接点', () => {
  it('旧设备图没有 connectionPoints 时沿用 enabledPorts 默认值', () => {
    const points = readConnectionPoints(nodeFor('equipment-image', {}), equipmentManifest, [])
    expect(points).toEqual([
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'bottom', side: 'bottom', offset: 0.5 },
    ])
  })

  it('旧设备图自定义 enabledPorts 时按清单顺序保留', () => {
    const points = readConnectionPoints(
      nodeFor('equipment-image', { enabledPorts: ['left', 'top'] }), equipmentManifest, [],
    )
    expect(points).toEqual([
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'left', side: 'left', offset: 0.5 },
    ])
  })

  it('多状态设备图缺省显示清单中的四个点', () => {
    const points = readConnectionPoints(nodeFor('state-equipment', {}), stateManifest, [])
    expect(points.map(({ id, side }) => `${id}:${side}`)).toEqual([
      'top:top', 'bottom:bottom', 'left:left', 'right:right',
    ])
  })

  it('显式列表优先，保留顺序和稳定 ID，并忽略旧 enabledPorts', () => {
    const points = readConnectionPoints(nodeFor('equipment-image', {
      enabledPorts: ['top'],
      connectionPoints: [
        { id: 'p2', side: 'right', offset: 0.25 },
        { id: 'p1', side: 'top', offset: 0.75 },
      ],
    }), equipmentManifest, [])
    expect(points).toEqual([
      { id: 'p2', side: 'right', offset: 0.25 },
      { id: 'p1', side: 'top', offset: 0.75 },
    ])
  })

  it('空数组表示没有连接点', () => {
    expect(readConnectionPoints(
      nodeFor('equipment-image', { connectionPoints: [] }), equipmentManifest, [],
    )).toEqual([])
  })

  it('区分缺省、合法与无效的原始数组', () => {
    const missing = nodeFor('equipment-image', {})
    const valid = nodeFor('equipment-image', {
      connectionPoints: [{ id: 'p1', side: 'top', offset: 0.5 }],
    })
    const duplicate = nodeFor('equipment-image', {
      connectionPoints: [
        { id: 'p1', side: 'top', offset: 0.5 },
        { id: 'p2', side: 'top', offset: 0.5 },
      ],
    })
    expect(usesLegacyConnectionPoints(missing)).toBe(true)
    expect(hasInvalidConnectionPoints(missing)).toBe(false)
    expect(usesLegacyConnectionPoints(valid)).toBe(false)
    expect(hasInvalidConnectionPoints(valid)).toBe(false)
    expect(hasInvalidConnectionPoints(duplicate)).toBe(true)
    expect(readConnectionPoints(duplicate, equipmentManifest, [])).toEqual([])
  })
})

describe('连线状态', () => {
  it('同一端口的多条连线去重计数，其它节点不计入', () => {
    const counts = connectionCounts([
      edge('e1', 'eq-1', 'top', 'other', 'in'),
      edge('e2', 'other', 'out', 'eq-1', 'top'),
      edge('e3', 'eq-1', 'p1', 'other', 'in'),
      edge('e4', 'unrelated', 'top', 'another', 'in'),
      edge('e5', 'other', 'out', 'eq-1', 'in'),
    ], 'eq-1')
    expect(counts.get('top')).toBe(2)
    expect(counts.get('p1')).toBe(1)
    expect(counts.get('in')).toBe(1)
    expect(counts.get('bottom')).toBeUndefined()
  })

  it('同一条线两端都接在同一个点只算一条', () => {
    const counts = connectionCounts([{
      id: 'loop', source: { nodeId: 'eq-1', portId: 'top' }, target: { nodeId: 'eq-1', portId: 'top' },
      kind: 'cable',
    }], 'eq-1')
    expect(counts.get('top')).toBe(1)
  })

  it('汇总与状态文案', () => {
    const points: ConnectionPoint[] = [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
      { id: 'p2', side: 'bottom', offset: 0.5 },
    ]
    const counts = new Map([['top', 2], ['p2', 1]])
    expect(connectionPointSummary(points, counts)).toEqual({ total: 3, connected: 2 })
    expect(connectionPointStatusLabel(0)).toBe('未接线')
    expect(connectionPointStatusLabel(2)).toBe('已接线 · 2 条')
    expect(connectionPointRemovalGuard('top', 0)).toBeNull()
    expect(connectionPointRemovalGuard('top', 2)).toContain('2 条连线')
    expect(connectionPointRemovalGuard('top', 2)).toContain('先')
  })
})

describe('位置百分比', () => {
  it('展示时最多保留两位小数', () => {
    expect(formatOffsetPercent(0)).toBe('0')
    expect(formatOffsetPercent(0.5)).toBe('50')
    expect(formatOffsetPercent(0.3333)).toBe('33.33')
    expect(formatOffsetPercent(0.0001)).toBe('0.01')
    expect(formatOffsetPercent(1)).toBe('100')
    expect(formatOffsetPercent(Number.NaN)).toBe('0')
  })

  it('未修改百分比时保留已接线点的原始精度，换边时也不重算位置', () => {
    const point: ConnectionPoint = { id: 'top', side: 'top', offset: 0.256789 }
    const display = formatOffsetPercent(point.offset)
    expect(display).toBe('25.68')
    const parsed = parseOffsetPercent(display, point.offset)
    if (!parsed.ok) throw new Error(parsed.error)
    expect(parsed.offset).toBe(point.offset)
    expect(updateConnectionPoint([point], point.id, { side: 'left', offset: parsed.offset }))
      .toEqual([{ ...point, side: 'left' }])
    expect(parseOffsetPercent('25.69', point.offset)).toEqual({ ok: true, offset: 0.2569 })
    expect(parseOffsetPercent('0', 0.000001)).toEqual({ ok: true, offset: 0.000001 })
    expect(parseOffsetPercent('100', 0.999999)).toEqual({ ok: true, offset: 0.999999 })
  })

  it('解析 0-100 的十进制输入并保留 4 位偏移精度', () => {
    expect(parseOffsetPercent('50')).toEqual({ ok: true, offset: 0.5 })
    expect(parseOffsetPercent('50.')).toEqual({ ok: true, offset: 0.5 })
    expect(parseOffsetPercent(' 33.33 ')).toEqual({ ok: true, offset: 0.3333 })
    expect(parseOffsetPercent('.5')).toEqual({ ok: true, offset: 0.005 })
    expect(parseOffsetPercent('0')).toEqual({ ok: true, offset: 0 })
    expect(parseOffsetPercent('100')).toEqual({ ok: true, offset: 1 })
    expect(parseOffsetPercent('33.335')).toEqual({ ok: true, offset: 0.3334 })
  })

  it('空值、非数字与越界都返回中文错误', () => {
    for (const value of ['', 'abc', '-1', '101', '1e2', '50%']) {
      const result = parseOffsetPercent(value)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toMatch(/0-100|数字/)
    }
  })

  it('检测同边与相邻边角点的物理重合', () => {
    const points: ConnectionPoint[] = [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'left', side: 'left', offset: 0 },
      { id: 'p9', side: 'right', offset: 0.3 },
    ]
    expect(findPositionConflict(points, { side: 'top', offset: 0.5 })?.id).toBe('top')
    expect(findPositionConflict(points, { side: 'top', offset: 0.25 })).toBeUndefined()
    expect(findPositionConflict(points, { side: 'top', offset: 0 })?.id).toBe('left')
    expect(findPositionConflict(points, { side: 'left', offset: 0 })?.id).toBe('left')
    expect(findPositionConflict(points, { side: 'right', offset: 0.3 })?.id).toBe('p9')
    expect(findPositionConflict(points, { side: 'right', offset: 0.30000000000000004 })?.id).toBe('p9')
    expect(findPositionConflict(points, { side: 'top', offset: 0.5 }, 'top')).toBeUndefined()
  })

  it('角点冲突使用明确的中文提示', () => {
    expect(connectionPointConflictMessage({ id: 'left', side: 'left', offset: 0 }))
      .toBe('该位置与连接点「left」在角点重合，请调整。')
    expect(connectionPointConflictMessage({ id: 'p2', side: 'right', offset: 0.25 }))
      .toBe('该位置与连接点「p2」（右 25%）重合，请调整。')
  })
})

describe('增删改连接点', () => {
  it('新编号取最小空闲正整数，并避开仍被连线引用的标识', () => {
    expect(nextConnectionPointId([{ id: 'top', side: 'top', offset: 0.5 }], [], 'eq-1')).toBe('p1')
    expect(nextConnectionPointId([
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p2', side: 'right', offset: 0.25 },
    ], [], 'eq-1')).toBe('p1')
    expect(nextConnectionPointId([
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
      { id: 'p3', side: 'bottom', offset: 0.5 },
    ], [], 'eq-1')).toBe('p2')
    expect(nextConnectionPointId(
      [{ id: 'top', side: 'top', offset: 0.5 }], [edge('e1', 'eq-1', 'p1', 'other', 'in')], 'eq-1',
    )).toBe('p2')
    expect(nextConnectionPointId(
      [{ id: 'p2', side: 'top', offset: 0.5 }], [edge('e1', 'eq-1', 'p1', 'other', 'in')], 'eq-1',
    )).toBe('p3')
    expect(nextConnectionPointId(
      [{ id: 'top', side: 'top', offset: 0.5 }], [edge('e1', 'other', 'p1', 'other', 'in')], 'eq-1',
    )).toBe('p1')
  })

  it('删除中间点后不重排其它编号，新点复用最小空号', () => {
    const points: ConnectionPoint[] = [
      { id: 'p1', side: 'top', offset: 0.25 },
      { id: 'p2', side: 'top', offset: 0.5 },
      { id: 'p3', side: 'top', offset: 0.75 },
    ]
    const remaining = removeConnectionPoint(points, 'p2')
    expect(remaining.map(({ id }) => id)).toEqual(['p1', 'p3'])
    expect(nextConnectionPointId(remaining, [], 'eq-1')).toBe('p2')
  })

  it('同一边可添加多个点，自动避开已有位置', () => {
    const first = addConnectionPoint([], 'right', 'eq-1', [])
    expect(first.added).toMatchObject({ id: 'p1', side: 'right', offset: 0.5 })
    const second = addConnectionPoint(first.points, 'right', 'eq-1', [])
    expect(second.added).toMatchObject({ id: 'p2', side: 'right', offset: 0.25 })
    const third = addConnectionPoint(second.points, 'right', 'eq-1', [])
    expect(third.added).toMatchObject({ id: 'p3', side: 'right', offset: 0.75 })
    for (const point of third.points) {
      expect(findPositionConflict(third.points, point, point.id)).toBeUndefined()
    }
  })

  it('添加时避开相邻边的角点', () => {
    const existing: ConnectionPoint[] = [{ id: 'top', side: 'top', offset: 0 }]
    const result = addConnectionPoint(existing, 'left', 'eq-1', [])
    expect(result.added?.offset).toBe(0.5)
  })

  it('同一边没有空位时拒绝添加并给出中文提示', () => {
    const full: ConnectionPoint[] = []
    for (let index = 1; index <= 99; index += 1) {
      full.push({ id: `p${index}`, side: 'right', offset: index / 100 })
    }
    full.push({ id: 'p100', side: 'right', offset: 0 })
    full.push({ id: 'p101', side: 'right', offset: 1 })
    expect(suggestConnectionOffset('right', full)).toBeUndefined()
    const result = addConnectionPoint(full, 'right', 'eq-1', [])
    expect(result.added).toBeUndefined()
    expect(result.error).toContain('已没有可用空位')
    expect(result.points).toHaveLength(full.length)
  })

  it('修改已接线的点只换位置，ID 与其它点保持不变', () => {
    const points: ConnectionPoint[] = [
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'right', offset: 0.25 },
    ]
    const moved = updateConnectionPoint(points, 'p1', { side: 'left', offset: 0.8 })
    expect(moved).toEqual([
      { id: 'top', side: 'top', offset: 0.5 },
      { id: 'p1', side: 'left', offset: 0.8 },
    ])
    expect(points[1]).toEqual({ id: 'p1', side: 'right', offset: 0.25 })
  })
})

describe('写回 props', () => {
  it('一次写完整列表、删除旧 enabledPorts 并保留其它属性', () => {
    const node = nodeFor('equipment-image', {
      label: '1#主变',
      src: 'devices/main-transformer.png',
      overlays: [{ slot: 'temp1', x: 0.2, y: 0.3 }],
      topologyRole: 'terminal',
      enabledPorts: ['top', 'bottom'],
      connectionPoints: [{ id: 'top', side: 'top', offset: 0.5 }],
    })
    const props = buildConnectionPointProps(node, [
      { id: 'top', side: 'top', offset: 0.25 },
      { id: 'p1', side: 'right', offset: 0.75 },
    ])
    expect(props.enabledPorts).toBeUndefined()
    expect(props.connectionPoints).toEqual([
      { id: 'top', side: 'top', offset: 0.25 },
      { id: 'p1', side: 'right', offset: 0.75 },
    ])
    expect(props.label).toBe('1#主变')
    expect(props.src).toBe('devices/main-transformer.png')
    expect(props.overlays).toEqual([{ slot: 'temp1', x: 0.2, y: 0.3 }])
    expect(props.topologyRole).toBe('terminal')
    expect(JSON.stringify(props.connectionPoints)).not.toContain('electrical')
    // 输入对象不被就地修改。
    expect(node.props.connectionPoints).toEqual([{ id: 'top', side: 'top', offset: 0.5 }])
    expect(node.props.enabledPorts).toEqual(['top', 'bottom'])
  })

  it('删除最后一个点写入空数组，而不是移除属性', () => {
    const props = buildConnectionPointProps(nodeFor('state-equipment', { enabledPorts: ['top'] }), [])
    expect(props.connectionPoints).toEqual([])
    expect(Object.hasOwn(props, 'connectionPoints')).toBe(true)
    expect(Object.hasOwn(props, 'enabledPorts')).toBe(false)
  })
})
