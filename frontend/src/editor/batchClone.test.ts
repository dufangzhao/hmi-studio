import { Model, Node } from '@antv/x6/es/index.js'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScreenJson, TagDefinition } from '../contracts'
import { applyScreenSnapshot } from '../canvas/applyScreenSnapshot'
import type { SnapshotGraphHost } from '../canvas/applyScreenSnapshot'
import { ScreenHistory } from '../canvas/screenHistory'
import { HMI_NODE_SHAPE, screenToX6Cells, x6ToScreenJson } from '../canvas/serialization'
import type { HmiEdgeCell, HmiNodeCell } from '../canvas/serialization'
import { widgetManifests } from '../core/widgetRegistry'
import {
  detectBatchCloneDefaults,
  formatSequenceTemplate,
  planBatchClone,
  suggestedCardCopies,
} from './batchClone'

vi.mock('@antv/x6', () => import('@antv/x6/es/index.js'))

beforeAll(() => {
  if (!Node.registry.exist(HMI_NODE_SHAPE)) {
    Node.define({ shape: HMI_NODE_SHAPE, width: 60, height: 40 })
  }
})

function makeTagsMap(tags: TagDefinition[]): Map<string, TagDefinition> {
  return new Map(tags.map((t) => [t.id, t]))
}

function turbineTags(count: number): Map<string, TagDefinition> {
  const tags: TagDefinition[] = []
  for (let i = 1; i <= count; i += 1) {
    const prefix = `WT${String(i).padStart(2, '0')}.`
    tags.push(
      { id: `${prefix}Ia`, name: `${i}# A相电流`, deviceId: 'sim-1', access: 'ro', dataType: 'float32', unit: 'A' },
      { id: `${prefix}Uab`, name: `${i}# AB电压`, deviceId: 'sim-1', access: 'ro', dataType: 'float32', unit: 'V' },
      { id: `${prefix}P`, name: `${i}# 有功功率`, deviceId: 'sim-1', access: 'ro', dataType: 'float32', unit: 'kW' },
    )
  }
  return makeTagsMap(tags)
}

function createX6Host(screen: ScreenJson) {
  const model = new Model()
  const history = new ScreenHistory(() => {})
  history.init({ model, trigger: () => undefined } as never)
  const batches: string[] = []
  model.on('batch:start', ({ name }: { name: string }) => batches.push(name))
  const host: SnapshotGraphHost = {
    model: model as never,
    batchUpdate: (name, execute) => model.batchUpdate(name as never, execute),
    getNodes: () => model.getNodes() as never,
    getEdges: () => model.getEdges() as never,
    addNode: (cell: HmiNodeCell) => model.addNode(cell as never),
    addEdge: (cell: HmiEdgeCell) => model.addEdge(cell as never),
    removeCells: (cells) => model.removeCells(cells as never),
    unselect: () => {},
  }
  const initial = screenToX6Cells(screen, widgetManifests, 'edit')
  for (const node of initial.nodes) host.addNode(node)
  for (const edge of initial.edges) host.addEdge(edge)
  history.clean()
  const exportLive = () => x6ToScreenJson(screen, {
    nodes: model.getNodes().map((n) => n.toJSON() as HmiNodeCell),
    edges: model.getEdges().map((e) => e.toJSON() as HmiEdgeCell),
  })
  return { host, model, history, batches, exportLive }
}

describe('independent metering cards', () => {
  const ids = ['IA', 'IB', 'IC', 'VBC', 'VAB', 'VCA', 'P', 'Q', 'S', 'PF']
  const units = ['A', 'A', 'A', 'V', 'V', 'V', 'kW', 'kVar', 'kVA', '']
  const catalog = () => makeTagsMap(Array.from({ length: 20 }, (_, n) =>
    ids.map((name, i): TagDefinition => ({
      id: `3D_${n + 1}KM_${name}`, name, deviceId: 'sim', access: 'ro', dataType: 'float64', unit: units[i],
    }))).flat())
  const screen: ScreenJson = {
    schemaVersion: '1.0', id: 'main', title: '监测', revision: 1, edges: [],
    canvas: { width: 1920, height: 1080, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
    nodes: [{
      id: 'source', widgetId: 'telemetry-card', x: 30, y: 40, width: 248, height: 316,
      props: { title: '1# 风机', rows: ids.map((label, i) => ({ key: 'row' + (i + 1), label, unit: units[i] })) },
      tagBindings: Object.fromEntries(ids.map((id, i) => ['row' + (i + 1), '3D_1KM_' + id])),
    }],
  }
  const defaults = detectBatchCloneDefaults(screen, ['source'], undefined, catalog())
  const opts = { ...defaults, count: 19 }

  it('preserves a fixed numeric cabinet and fills 20 × 10 distinct readings in one edit', () => {
    const tags = catalog()
    expect(defaults).toMatchObject({ sourceTagPrefix: '3D_1KM_', targetTagTemplate: '3D_{n}KM_',
      independentReadings: true, startIndex: 2, columns: 7 })
    expect(suggestedCardCopies(screen.nodes[0], defaults, tags)).toBe(19)
    const plan = planBatchClone(screen, ['source'], tags, opts)
    expect(plan.issues).toEqual([])
    expect(plan.nextScreen.nodes.map(n => n.props.title)).toEqual(Array.from({length: 20}, (_, i) => (i + 1) + '# 风机'))
    expect(plan.nextScreen.nodes.flatMap(n => Object.values(n.tagBindings))).toEqual([...tags.keys()])
    expect(plan.copies.at(-1)).toMatchObject({ row: 2, col: 5, rewrittenBindings: 10 })
    const { host, history, exportLive } = createX6Host(screen)
    applyScreenSnapshot(host, plan.nextScreen, widgetManifests)
    expect(exportLive().nodes).toHaveLength(20)
    history.undo()
    expect(exportLive().nodes).toHaveLength(1)
    history.redo()
    expect(new Set(exportLive().nodes.flatMap(n => Object.values(n.tagBindings))).size).toBe(200)
  })

  it('uses catalog siblings when the cabinet number and device number coincide', () => {
    const card = { ...screen.nodes[0], props: { title: '3# 风机' }, tagBindings: {row1: '3D_3KM_IA'} }
    const tags = catalog()
    for (const name of ids) {
      const id = '4D_3KM_' + name
      tags.set(id, { ...tags.get('3D_3KM_' + name)!, id })
    }
    const next = detectBatchCloneDefaults({ ...screen, nodes: [card] }, ['source'], undefined, tags)
    expect(next.targetTagTemplate).toBe('3D_{n}KM_')
    expect(next.startIndex).toBe(4)
    expect(suggestedCardCopies(card, next, tags)).toBe(17)
    const plan = planBatchClone({ ...screen, nodes: [card] }, ['source'], tags, next)
    expect(plan.addedNodes[0].tagBindings.row1).toBe('3D_4KM_IA')
  })

  it('updates labels inherited from the source tag and retains custom captions', () => {
    const tags = catalog()
    tags.get('3D_2KM_IA')!.name = '2# A相电流'
    tags.get('3D_2KM_IB')!.name = '2# B相电流'
    const template = structuredClone(screen)
    const rows = template.nodes[0].props.rows as Array<{ label: string }>
    rows[1].label = '手动名称'
    const plan = planBatchClone(template, ['source'], tags, { ...opts, count: 1 })
    expect((plan.addedNodes[0].props.rows as typeof rows).slice(0, 2)).toMatchObject([
      { label: '2# A相电流' }, { label: '手动名称' },
    ])
    expect(rows[0].label).toBe('IA')
  })

  it('points to incomplete devices and never silently falls back to another cabinet', () => {
    const tags = catalog()
    tags.delete('3D_2KM_PF')
    tags.delete('3D_20KM_S')
    for (const tag of [...tags.values()].slice(0,10)) {
      const id = tag.id.replace('3D_', '4D_')
      tags.set(id, { ...tag, id })
    }
    const detected = detectBatchCloneDefaults(screen, ['source'], undefined, tags)
    expect(detected.sourceTagPrefix).toBe('3D_1KM_')
    expect(suggestedCardCopies(screen.nodes[0], detected, tags)).toBe(19)
    const plan = planBatchClone(screen, ['source'], tags, opts)
    expect(plan.canApply).toBe(false)
    expect(plan.issues.map(i => i.targetTagId)).toEqual(['3D_2KM_PF', '3D_20KM_S'])
  })

  it('rejects wrong units, nonnumeric substitutions, write-only data and repeated sources', () => {
    const tags = catalog()
    tags.get('3D_9KM_S')!.unit = 'VA'
    tags.get('3D_10KM_IA')!.dataType = 'bool'
    tags.get('3D_11KM_P')!.access = 'wo'
    const plan = planBatchClone(screen, ['source'], tags, opts)
    expect(plan.canApply).toBe(false)
    expect(plan.issues.map(i => [i.seq, i.kind])).toEqual([[9, 'unit_mismatch'], [10, 'type_mismatch'], [11, 'access_mismatch']])
    const shared = planBatchClone(screen, ['source'], tags, { ...opts, independentReadings: false })
    expect(shared.canApply).toBe(false)
    expect(shared.issues).toEqual(plan.issues)
    for (const targetTagTemplate of ['3D_1KM_', '3D_2KM_']) {
      const duplicate = { ...opts, targetTagTemplate, count: 2 }
      expect(planBatchClone(screen, ['source'], tags, duplicate).canApply).toBe(false)
      const allowed = planBatchClone(screen, ['source'], tags, { ...duplicate, independentReadings: false })
      expect(allowed.canApply).toBe(true)
      expect(allowed.issues.every(issue => issue.severity === 'warn' && issue.kind === 'shared_reading')).toBe(true)
      expect(allowed.counts.warnings).toBeGreaterThan(0)
    }
    const sparse = structuredClone(screen)
    delete sparse.nodes[0].tagBindings.row10
    expect(planBatchClone(sparse, ['source'], catalog(), opts).canApply).toBe(false)
    const existing = structuredClone(screen)
    existing.nodes.push({ ...existing.nodes[0], id: 'second', tagBindings: { row1: '3D_4KM_IA' } })
    expect(planBatchClone(existing, ['source'], catalog(), opts).issues).toMatchObject([{ kind: 'shared_reading', seq: 4 }])
  })
})

describe('batchClone rules, safety validation, and single-undo X6 integration', () => {
  it('auto-detects zero-padded device prefix and title numbering, then generates 2#..20# in a 7-column grid', () => {
    const screen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'turbines',
      title: '风机电量',
      revision: 1,
      canvas: { width: 1920, height: 930, gridSize: 12, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'wt-01',
          widgetId: 'telemetry-card',
          x: 60,
          y: 32,
          width: 210,
          height: 278,
          props: { title: '1# 风机', rows: [{ key: 'row1', label: 'A相电流' }] },
          tagBindings: { row1: 'WT01.Ia', row2: 'WT01.Uab', row3: 'WT01.P' },
        },
      ],
      edges: [],
    }

    const defaults = detectBatchCloneDefaults(screen, ['wt-01'])
    expect(defaults.sourceTagPrefix).toBe('WT01.')
    expect(defaults.targetTagTemplate).toBe('WT{n}.')
    expect(defaults.tagPadWidth).toBe(2)
    expect(defaults.startIndex).toBe(2)
    expect(defaults.sourceTitleToken).toBe('1# 风机')
    expect(defaults.targetTitleTemplate).toBe('{n}# 风机')
    expect(formatSequenceTemplate('WT{n:3}.', 7, 1)).toBe('WT007.')

    const plan = planBatchClone(screen, ['wt-01'], turbineTags(20), {
      ...defaults,
      count: 19,
      columns: 7,
      gapX: 50,
      gapY: 24,
    })

    expect(plan.canApply).toBe(true)
    expect(plan.counts.errors).toBe(0)
    expect(plan.counts.outOfBounds).toBe(0)
    expect(plan.addedNodes).toHaveLength(19)
    expect(new Set(plan.nextScreen.nodes.map((n) => n.id)).size).toBe(20)

    // 验证 2#、10#、20# 的补零前缀、标题和 7/7/6 网格定位。
    const copy2 = plan.addedNodes[0]
    expect(copy2.props.title).toBe('2# 风机')
    expect(copy2.tagBindings).toEqual({ row1: 'WT02.Ia', row2: 'WT02.Uab', row3: 'WT02.P' })
    expect({ x: copy2.x, y: copy2.y }).toEqual({ x: 320, y: 32 })

    const copy8 = plan.addedNodes[6]
    expect(copy8.props.title).toBe('8# 风机')
    expect({ x: copy8.x, y: copy8.y }).toEqual({ x: 60, y: 32 + 278 + 24 })

    const copy20 = plan.addedNodes[18]
    expect(copy20.props.title).toBe('20# 风机')
    expect(copy20.tagBindings.row1).toBe('WT20.Ia')
    expect(plan.copies[18].row).toBe(2)
    expect(plan.copies[18].col).toBe(5)
  })

  it('blocks apply on missing tags, type mismatches, access mismatches, and reports canvas out-of-bounds', () => {
    const screen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'main',
      title: '主画面',
      revision: 1,
      canvas: { width: 500, height: 300, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'n1',
          widgetId: 'numeric-box',
          x: 20,
          y: 20,
          width: 200,
          height: 80,
          props: { label: '1# 电流' },
          tagBindings: { value: 'WT01.Ia' },
        },
      ],
      edges: [],
    }
    const baseOpts = {
      startIndex: 2,
      count: 2,
      step: 1,
      sourceTagPrefix: 'WT01.',
      targetTagTemplate: 'WT{n}.',
      tagPadWidth: 2,
      sourceTitleToken: '1#',
      targetTitleTemplate: '{n}#',
      titlePadWidth: 1,
      columns: 3,
      gapX: 40,
      gapY: 20,
    }

    // 缺失变量不可应用，且同时预览越界。
    const missingPlan = planBatchClone(
      screen,
      ['n1'],
      makeTagsMap([
        { id: 'WT01.Ia', name: '1#', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
        { id: 'WT02.Ia', name: '2#', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
      ]),
      baseOpts,
    )
    expect(missingPlan.canApply).toBe(false)
    expect(missingPlan.counts.missingTags).toBe(1)
    expect(missingPlan.counts.outOfBounds).toBe(1)
    expect(missingPlan.copies[1].outOfBounds).toBe(true)

    // 类型不符（bool 绑定到 numeric-box）与权限不符（wo 绑定到读槽位）均阻断应用。
    const mismatchPlan = planBatchClone(
      screen,
      ['n1'],
      makeTagsMap([
        { id: 'WT01.Ia', name: '1#', deviceId: 'sim-1', access: 'ro', dataType: 'float32' },
        { id: 'WT02.Ia', name: '2#', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
        { id: 'WT03.Ia', name: '3#', deviceId: 'sim-1', access: 'wo', dataType: 'float32' },
      ]),
      baseOpts,
    )
    expect(mismatchPlan.canApply).toBe(false)
    expect(mismatchPlan.counts.typeMismatches).toBe(1)
    expect(mismatchPlan.counts.accessMismatches).toBe(1)
  })

  it('rejects unrewritten write/interlock bindings, duplicate write targets, and read-only/disallowed write targets', () => {
    const breakerScreen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'switchgear',
      title: '开关柜',
      revision: 1,
      canvas: { width: 1200, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'qf-1',
          widgetId: 'breaker-qf',
          x: 40,
          y: 40,
          width: 60,
          height: 80,
          props: { label: '1# 断路器' },
          tagBindings: {
            status: 'BAY01.QF.status',
            cmdClose: 'BAY01.QF.cmdClose',
            cmdOpen: 'BAY01.QF.cmdOpen',
            interlock: 'BAY01.QF.interlock',
          },
        },
      ],
      edges: [],
    }
    const fullTags = makeTagsMap([
      { id: 'BAY01.QF.status', name: 's1', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY01.QF.cmdClose', name: 'c1', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'BAY01.QF.cmdOpen', name: 'o1', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'BAY01.QF.interlock', name: 'i1', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY02.QF.status', name: 's2', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY02.QF.cmdClose', name: 'c2', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'BAY02.QF.cmdOpen', name: 'o2', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'BAY02.QF.interlock', name: 'i2', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY03.QF.status', name: 's3', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY03.QF.cmdClose', name: 'c3', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'BAY03.QF.cmdOpen', name: 'o3', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: false },
      { id: 'BAY03.QF.interlock', name: 'i3', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
    ])

    // 1) 未配置前缀规则 -> 拒绝复制原设备写入与联锁目标。
    const unrewritten = planBatchClone(breakerScreen, ['qf-1'], fullTags, {
      startIndex: 2, count: 1, step: 1,
      sourceTagPrefix: '', targetTagTemplate: '', tagPadWidth: 2,
      sourceTitleToken: '1#', targetTitleTemplate: '{n}#', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 40,
    })
    expect(unrewritten.canApply).toBe(false)
    expect(unrewritten.counts.unrewrittenControls).toBe(3) // cmdClose, cmdOpen, interlock

    // 2) 目标模板缺少 {n} 导致多个副本指向同一写目标/联锁 -> 拒绝。
    const duplicateTarget = planBatchClone(breakerScreen, ['qf-1'], fullTags, {
      startIndex: 2, count: 2, step: 1,
      sourceTagPrefix: 'BAY01.', targetTagTemplate: 'BAY02.', tagPadWidth: 2,
      sourceTitleToken: '1#', targetTitleTemplate: '{n}#', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 40,
    })
    expect(duplicateTarget.canApply).toBe(false)
    expect(duplicateTarget.counts.duplicateControls).toBeGreaterThanOrEqual(3)

    // 3) 目标写入变量权限为 ro 或 allowWrite=false -> 拒绝。
    const badAccess = planBatchClone(breakerScreen, ['qf-1'], fullTags, {
      startIndex: 2, count: 2, step: 1,
      sourceTagPrefix: 'BAY01.', targetTagTemplate: 'BAY{n}.', tagPadWidth: 2,
      sourceTitleToken: '1#', targetTitleTemplate: '{n}#', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 40,
    })
    expect(badAccess.canApply).toBe(false)
    expect(badAccess.counts.accessMismatches).toBe(2)

    // 4) 正确改写到有效且可写的 BAY02.* 目标 -> 允许应用。
    const valid = planBatchClone(breakerScreen, ['qf-1'], fullTags, {
      startIndex: 2, count: 1, step: 1,
      sourceTagPrefix: 'BAY01.', targetTagTemplate: 'BAY{n}.', tagPadWidth: 2,
      sourceTitleToken: '1#', targetTitleTemplate: '{n}#', titlePadWidth: 1,
      columns: 4, gapX: 40, gapY: 40,
    })
    expect(valid.canApply).toBe(true)
    expect(valid.addedNodes[0].tagBindings).toEqual({
      status: 'BAY02.QF.status',
      cmdClose: 'BAY02.QF.cmdClose',
      cmdOpen: 'BAY02.QF.cmdOpen',
      interlock: 'BAY02.QF.interlock',
    })
  })

  it('clones grouped devices with internal edges/bends and fresh group/cell IDs, and undoes/redoes in one X6 step', () => {
    const screen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'feeders',
      title: '馈线',
      revision: 1,
      canvas: { width: 1600, height: 800, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'bus-top',
          widgetId: 'busbar',
          x: 20,
          y: 20,
          width: 800,
          height: 24,
          props: { label: '400V', portCount: 2, portOffsets: [0.1, 0.4] },
          tagBindings: {},
        },
        {
          id: 'f1-qf',
          widgetId: 'breaker-qf',
          x: 60,
          y: 100,
          width: 48,
          height: 64,
          groupId: 'grp-f1',
          props: { label: '1# 开关' },
          tagBindings: { status: 'F01.QF' },
        },
        {
          id: 'f1-ct',
          widgetId: 'instrument-transformer',
          x: 60,
          y: 220,
          width: 48,
          height: 48,
          groupId: 'grp-f1',
          props: { label: '1# 互感器', kind: 'ct' },
          tagBindings: { status: 'F01.CT' },
        },
      ],
      edges: [
        // 外部连线：母线 → 1# 开关，不应被复制。
        {
          id: 'e-ext',
          source: { nodeId: 'bus-top', portId: 'p1' },
          target: { nodeId: 'f1-qf', portId: 'top' },
          kind: 'cable',
        },
        // 内部连线：1# 开关 → 1# 互感器，含折点，必须复制并平移折点与重绑新节点 ID。
        {
          id: 'e-int',
          source: { nodeId: 'f1-qf', portId: 'bottom' },
          target: { nodeId: 'f1-ct', portId: 'top' },
          kind: 'cable',
          label: '1# 馈线',
          vertices: [{ x: 84, y: 185 }, { x: 96, y: 205 }],
        },
      ],
    }
    const tags = makeTagsMap([
      { id: 'F01.QF', name: '1QF', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'F01.CT', name: '1CT', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'F02.QF', name: '2QF', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'F02.CT', name: '2CT', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'F03.QF', name: '3QF', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
      { id: 'F03.CT', name: '3CT', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
    ])

    const runtime = createX6Host(screen)
    const beforeSnapshot = runtime.exportLive()
    const plan = planBatchClone(beforeSnapshot, ['f1-qf', 'f1-ct'], tags, {
      startIndex: 2,
      count: 2,
      step: 1,
      sourceTagPrefix: 'F01.',
      targetTagTemplate: 'F{n}.',
      tagPadWidth: 2,
      sourceTitleToken: '1#',
      targetTitleTemplate: '{n}#',
      titlePadWidth: 1,
      columns: 4,
      gapX: 100,
      gapY: 40,
    })

    expect(plan.canApply).toBe(true)
    expect(plan.templateEdgeCount).toBe(1)
    expect(plan.externalEdgeCount).toBe(1)
    expect(plan.addedNodes).toHaveLength(4)
    expect(plan.addedEdges).toHaveLength(2)

    // 每个副本拥有独立的新 groupId、新节点 ID、新边 ID 和准确平移后的折点。
    const copy1Nodes = plan.addedNodes.slice(0, 2)
    const copy2Nodes = plan.addedNodes.slice(2, 4)
    expect(copy1Nodes[0].groupId).toBeDefined()
    expect(copy1Nodes[0].groupId).toBe(copy1Nodes[1].groupId)
    expect(copy1Nodes[0].groupId).not.toBe('grp-f1')
    expect(copy2Nodes[0].groupId).not.toBe(copy1Nodes[0].groupId)
    expect(copy2Nodes[0].groupId).toBe(copy2Nodes[1].groupId)

    const copy1Edge = plan.addedEdges[0]
    expect(copy1Edge.id).not.toBe('e-int')
    expect(copy1Edge.source).toEqual({ nodeId: copy1Nodes[0].id, portId: 'bottom' })
    expect(copy1Edge.target).toEqual({ nodeId: copy1Nodes[1].id, portId: 'top' })
    expect(copy1Edge.label).toBe('2# 馈线')
    // templateWidth = 48, gapX = 100 => dx = 148, dy = 0
    expect(copy1Edge.vertices).toEqual([{ x: 84 + 148, y: 185 }, { x: 96 + 148, y: 205 }])

    // 通过真实 X6 applyScreenSnapshot 单事务应用，一次 undo 完整回退、一次 redo 完整恢复。
    applyScreenSnapshot(runtime.host, plan.nextScreen, widgetManifests)
    expect(runtime.batches).toHaveLength(1)
    const afterApply = runtime.exportLive()
    expect(afterApply.nodes).toHaveLength(7)
    expect(afterApply.edges).toHaveLength(4)

    expect(runtime.history.canUndo()).toBe(true)
    runtime.history.undo()
    const afterUndo = runtime.exportLive()
    expect(afterUndo.nodes.map((n) => n.id)).toEqual(beforeSnapshot.nodes.map((n) => n.id))
    expect(afterUndo.edges.map((e) => e.id)).toEqual(beforeSnapshot.edges.map((e) => e.id))

    expect(runtime.history.canRedo()).toBe(true)
    runtime.history.redo()
    const afterRedo = runtime.exportLive()
    expect(afterRedo.nodes).toHaveLength(7)
    expect(afterRedo.edges).toHaveLength(4)
    const redoneEdge = afterRedo.edges.find((e) => e.id === copy1Edge.id)
    expect(redoneEdge?.vertices).toEqual([{ x: 84 + 148, y: 185 }, { x: 96 + 148, y: 205 }])
  })

  it('rewrites confirmText from each node actual bindings while keeping title and prefix fallbacks', () => {
    const screen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'vfd-control',
      title: '变频器控制',
      revision: 1,
      canvas: { width: 1200, height: 700, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'start-1',
          widgetId: 'push-button',
          x: 20,
          y: 20,
          width: 96,
          height: 36,
          props: {
            label: '1# 启动',
            action: 'write',
            directConfirm: true,
            writeValue: true,
            confirm: true,
            confirmText: '确认写入 WT01_START？',
          },
          tagBindings: { cmd: 'WT01_START' },
        },
        {
          id: 'stop-1',
          widgetId: 'push-button',
          x: 140,
          y: 20,
          width: 96,
          height: 36,
          props: {
            label: '1# 停止',
            action: 'write',
            directConfirm: true,
            writeValue: false,
            confirm: true,
            confirmText: '确认 1# 写入 WT01_STOP（前缀 WT01）？',
          },
          tagBindings: { cmd: 'WT01_STOP' },
        },
      ],
      edges: [],
    }
    const tags = makeTagsMap([
      { id: 'WT01_START', name: '1#启动', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'WT02_START', name: '2#启动', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'WT03_START', name: '3#启动', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'WT01_STOP', name: '1#停止', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'WT02_STOP', name: '2#停止', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'WT03_STOP', name: '3#停止', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
    ])
    const plan = planBatchClone(screen, ['start-1', 'stop-1'], tags, {
      startIndex: 2,
      count: 2,
      step: 1,
      sourceTagPrefix: 'WT01_',
      targetTagTemplate: 'WT{n}_',
      tagPadWidth: 2,
      sourceTitleToken: '1#',
      targetTitleTemplate: '{n}#',
      titlePadWidth: 1,
      columns: 2,
      gapX: 40,
      gapY: 20,
    })

    expect(plan.canApply).toBe(true)
    expect(plan.addedNodes).toHaveLength(4)
    expect(plan.addedNodes[0].tagBindings).toEqual({ cmd: 'WT02_START' })
    expect(plan.addedNodes[0].props.label).toBe('2# 启动')
    expect(plan.addedNodes[0].props.confirmText).toBe('确认写入 WT02_START？')
    expect(plan.addedNodes[1].tagBindings).toEqual({ cmd: 'WT02_STOP' })
    expect(plan.addedNodes[1].props.label).toBe('2# 停止')
    expect(plan.addedNodes[1].props.confirmText).toBe('确认 2# 写入 WT02_STOP（前缀 WT02）？')
    expect(plan.addedNodes[2].props.confirmText).toBe('确认写入 WT03_START？')
    expect(plan.addedNodes[3].props.confirmText).toBe('确认 3# 写入 WT03_STOP（前缀 WT03）？')
  })

  it.each(['WT01_START', 'WT01.START'])('protects the complete %s in a numbered title and ignores other dotted identifiers', (source) => {
    const target = source.replace('01', '02')
    const other = `参考 PLC.${source}、${source}.ERR。`
    const screen: ScreenJson = {
      schemaVersion: '1.0', id: 'commands', revision: 1, title: '控制',
      canvas: { width: 900, height: 500, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [{
        id: 'start', widgetId: 'push-button', x: 0, y: 0, width: 160, height: 40,
        props: { label: `1# ${source}`, confirmText: `确认写入 1# ${source}？${other}` },
        tagBindings: { cmd: source },
      }],
      edges: [],
    }
    const tags = makeTagsMap([{
      id: target, name: '启动', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true,
    }])
    const plan = planBatchClone(screen, ['start'], tags, { ...detectBatchCloneDefaults(screen, ['start']), count: 1 })
    expect(plan.canApply).toBe(true)
    expect(plan.addedNodes[0].tagBindings.cmd).toBe(target)
    expect(plan.addedNodes[0].props).toMatchObject({
      label: `2# ${target}`, confirmText: `确认写入 2# ${target}？${other}`,
    })
  })

  it('replaces confirmText once without cascading or touching similar longer tag IDs', () => {
    const screen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'start-panel',
      title: '启动面板',
      revision: 1,
      canvas: { width: 800, height: 500, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'start-1',
          widgetId: 'push-button',
          x: 20,
          y: 20,
          width: 96,
          height: 36,
          props: {
            label: '启动',
            confirmText: '确认写入 WT01_START？参考 WT01_START_EXT、XWT01_START、WT01_START2 与 WT01_START。',
          },
          tagBindings: { cmd: 'WT01_START' },
        },
      ],
      edges: [],
    }
    const tags = makeTagsMap([
      { id: 'WT02_START', name: '2#启动', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
    ])
    const plan = planBatchClone(screen, ['start-1'], tags, {
      startIndex: 2,
      count: 1,
      step: 1,
      sourceTagPrefix: 'WT01_',
      targetTagTemplate: 'WT{n}_',
      tagPadWidth: 2,
      sourceTitleToken: '',
      targetTitleTemplate: '',
      titlePadWidth: 1,
      columns: 1,
      gapX: 20,
      gapY: 20,
    })

    expect(plan.canApply).toBe(true)
    expect(plan.addedNodes[0].tagBindings).toEqual({ cmd: 'WT02_START' })
    expect(plan.addedNodes[0].props.confirmText).toBe(
      '确认写入 WT02_START？参考 WT01_START_EXT、XWT01_START、WT01_START2 与 WT02_START。',
    )

    // 一次扫描替换：A1 -> AA1 后不得把新写入的 AA1 再次替换成 AAA1。
    const chainScreen: ScreenJson = {
      schemaVersion: '1.0',
      id: 'chain',
      title: '链式映射',
      revision: 1,
      canvas: { width: 400, height: 300, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
      nodes: [
        {
          id: 'btn-1',
          widgetId: 'push-button',
          x: 20,
          y: 20,
          width: 96,
          height: 36,
          props: { label: '启动', confirmText: '确认写入 A1，反馈 AA1？' },
          tagBindings: { cmd: 'A1', feedback: 'AA1' },
        },
      ],
      edges: [],
    }
    const chainTags = makeTagsMap([
      { id: 'AA1', name: 'cmd', deviceId: 'sim-1', access: 'wo', dataType: 'bool', allowWrite: true },
      { id: 'AAA1', name: 'feedback', deviceId: 'sim-1', access: 'ro', dataType: 'bool' },
    ])
    const chainPlan = planBatchClone(chainScreen, ['btn-1'], chainTags, {
      startIndex: 2,
      count: 1,
      step: 1,
      sourceTagPrefix: 'A',
      targetTagTemplate: 'AA',
      tagPadWidth: 1,
      sourceTitleToken: '',
      targetTitleTemplate: '',
      titlePadWidth: 1,
      columns: 1,
      gapX: 20,
      gapY: 20,
    })

    expect(chainPlan.canApply).toBe(true)
    expect(chainPlan.addedNodes[0].tagBindings).toEqual({ cmd: 'AA1', feedback: 'AAA1' })
    expect(chainPlan.addedNodes[0].props.confirmText).toBe('确认写入 AA1，反馈 AAA1？')
  })
})
