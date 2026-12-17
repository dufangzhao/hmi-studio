import { describe, expect, it } from 'vitest'
import type { AdsPreviewResponse, AdsSymbolNode, TagDefinition, TagsJson } from '../../contracts'
import { HmiApiError } from '../../services/apiClient'
import {
  computeVirtualWindow,
  flattenAdsTree, groupSelection, readAdsGroup,
  formatAdsError,
  mergeAdsCandidatesIntoCatalog,
  normalizeAdsSymbolKey,
  toAdsPreviewSelectedSymbol,
} from './adsTree'

function node(symbolPath: string, overrides: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return {
    symbolPath,
    name: symbolPath.split('.').pop() ?? symbolPath,
    rawType: 'LREAL',
    hmiType: 'float64',
    canBind: true,
    rejectReason: null,
    hasChildren: false,
    arrayBounds: null,
    isSystem: false,
    ...overrides,
  }
}

describe('flattenAdsTree', () => {
  it('flattens 5,000 roots without recursion overhead and keeps row metadata', () => {
    const roots = Array.from({ length: 5000 }, (_, index) => node(`MAIN.Signal_${index}`))
    const rows = flattenAdsTree(roots, new Map(), new Set(), new Set(), new Map(), new Set())
    expect(rows).toHaveLength(5000)
    expect(rows[0]).toMatchObject({
      depth: 0,
      parentPath: null,
      expanded: false,
      loading: false,
      error: null,
      childrenTruncated: false,
    })
    expect(rows[4999].node.symbolPath).toBe('MAIN.Signal_4999')
  })

  it('preserves 6-level nesting, 1-based multidim array indices and qualified_only GVL paths', () => {
    const value = node('MAIN.fbAxis.Pos.Matrix[1,2].Node.Out', { rawType: 'LREAL', hmiType: 'float64' })
    const level6 = node('MAIN.fbAxis.Pos.Matrix[1,2].Node', { hasChildren: true, canBind: false, rejectReason: '未展开结构体' })
    const level5 = node('MAIN.fbAxis.Pos.Matrix[1,2]', {
      hasChildren: true, canBind: false, rejectReason: '未展开结构体', arrayBounds: '[1..3, 1..6]',
    })
    const level4 = node('MAIN.fbAxis.Pos.Matrix', {
      hasChildren: true, canBind: false, rejectReason: '未展开数组', arrayBounds: '[1..3, 1..6]',
    })
    const level3 = node('MAIN.fbAxis.Pos', { hasChildren: true, canBind: false, rejectReason: '未展开结构体' })
    const level2 = node('MAIN.fbAxis', { hasChildren: true, canBind: false, rejectReason: '未展开结构体' })
    const level1 = node('MAIN', { hasChildren: true, canBind: false, rejectReason: '未展开结构体' })
    const qualified = node('GVL_Qualified.Motor[1].{attribute \'qualified_only\'}Speed', { name: 'Motor speed' })

    const children = new Map<string, readonly AdsSymbolNode[]>([
      ['MAIN', [level2]],
      ['MAIN.fbAxis', [level3]],
      ['MAIN.fbAxis.Pos', [level4]],
      ['MAIN.fbAxis.Pos.Matrix', [level5]],
      ['MAIN.fbAxis.Pos.Matrix[1,2]', [level6]],
      ['MAIN.fbAxis.Pos.Matrix[1,2].Node', [value]],
    ])
    const expanded = new Set([
      'MAIN', 'MAIN.fbAxis', 'MAIN.fbAxis.Pos', 'MAIN.fbAxis.Pos.Matrix',
      'MAIN.fbAxis.Pos.Matrix[1,2]', 'MAIN.fbAxis.Pos.Matrix[1,2].Node',
    ])
    const rows = flattenAdsTree([level1, qualified], children, expanded, new Set(), new Map(), new Set())
    expect(rows.map((row) => [row.node.symbolPath, row.depth, row.parentPath])).toEqual([
      ['MAIN', 0, null],
      ['MAIN.fbAxis', 1, 'MAIN'],
      ['MAIN.fbAxis.Pos', 2, 'MAIN.fbAxis'],
      ['MAIN.fbAxis.Pos.Matrix', 3, 'MAIN.fbAxis.Pos'],
      ['MAIN.fbAxis.Pos.Matrix[1,2]', 4, 'MAIN.fbAxis.Pos.Matrix'],
      ['MAIN.fbAxis.Pos.Matrix[1,2].Node', 5, 'MAIN.fbAxis.Pos.Matrix[1,2]'],
      ['MAIN.fbAxis.Pos.Matrix[1,2].Node.Out', 6, 'MAIN.fbAxis.Pos.Matrix[1,2].Node'],
      ['GVL_Qualified.Motor[1].{attribute \'qualified_only\'}Speed', 0, null],
    ])
    expect(rows[3].node.arrayBounds).toBe('[1..3, 1..6]')
    expect(rows[4].node.arrayBounds).toBe('[1..3, 1..6]')
    expect(rows[6].node.canBind).toBe(true)
    expect(rows[0].expanded).toBe(true)
    expect(rows[7].expanded).toBe(false)
  })

  it('guards against cyclic children per branch with case-insensitive visited paths', () => {
    const root = node('MAIN', { hasChildren: true, canBind: false })
    const branch = node('MAIN.Branch', { hasChildren: true, canBind: false })
    const leaf = node('MAIN.Leaf')
    const backToRoot = node('main', { hasChildren: true })
    const self = node('MAIN.Branch', { hasChildren: true })
    const children = new Map<string, readonly AdsSymbolNode[]>([
      ['MAIN', [branch, leaf]],
      ['MAIN.Branch', [backToRoot, self, node('MAIN.Branch.Value')]],
    ])
    const rows = flattenAdsTree(
      [root], children, new Set(['MAIN', 'MAIN.Branch']), new Set(), new Map(), new Set(),
    )
    expect(rows.map((row) => row.node.symbolPath)).toEqual(['MAIN', 'MAIN.Branch', 'MAIN.Branch.Value', 'MAIN.Leaf'])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 1])
  })

  it('deduplicates search results that return both a parent container and its matched descendant', () => {
    const parent = node('MAIN.PoseObserver_1', { hasChildren: true, canBind: false, rejectReason: '未展开结构体' })
    const child = node('MAIN.PoseObserver_1.Stage1')
    const sibling = node('MAIN.PoseObserver_1.Stage2')
    const rows = flattenAdsTree(
      [parent, child],
      new Map([['MAIN.PoseObserver_1', [child, sibling]]]),
      new Set(['MAIN.PoseObserver_1']),
      new Set(),
      new Map(),
      new Set(),
    )
    expect(rows.map((row) => row.node.symbolPath)).toEqual([
      'MAIN.PoseObserver_1',
      'MAIN.PoseObserver_1.Stage1',
      'MAIN.PoseObserver_1.Stage2',
    ])
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 1])
    const keys = rows.map((row) => normalizeAdsSymbolKey(row.node.symbolPath))
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('carries loading, error and children-truncated flags from lookup maps', () => {
    const root = node('MAIN.Parent', { hasChildren: true, canBind: false })
    const rows = flattenAdsTree(
      [root],
      new Map(),
      new Set(['MAIN.Parent']),
      new Set(['MAIN.Parent']),
      new Map([['MAIN.Parent', 'ADS 请求超时']]),
      new Set(['MAIN.Parent']),
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      expanded: true,
      loading: true,
      error: 'ADS 请求超时',
      childrenTruncated: true,
    })
  })

  it('matches map keys case-insensitively when callers use normalized paths', () => {
    const root = node('MAIN.Parent', { hasChildren: true, canBind: false })
    const child = node('MAIN.Child')
    const rows = flattenAdsTree(
      [root],
      new Map([['main.parent', [child]]]),
      new Set(['main.parent']),
      new Set(),
      new Map(),
      new Set(),
    )
    expect(rows.map((row) => row.node.symbolPath)).toEqual(['MAIN.Parent', 'MAIN.Child'])
  })
})

describe('computeVirtualWindow', () => {
  it('renders only viewport + overscan rows at top, middle and bottom of 5,000 rows', () => {
    const total = 5000
    const rowHeight = 32
    const viewport = 360
    const top = computeVirtualWindow(total, 0, viewport, rowHeight)
    expect(top).toEqual({ startIndex: 0, endIndex: 20, offsetTop: 0, totalHeight: 160000 })

    const middle = computeVirtualWindow(total, 8000, viewport, rowHeight)
    expect(middle.startIndex).toBe(242)
    expect(middle.endIndex).toBe(270)
    expect(middle.offsetTop).toBe(242 * rowHeight)
    expect(middle.totalHeight).toBe(160000)

    const bottom = computeVirtualWindow(total, 160000 - viewport, viewport, rowHeight)
    expect(bottom.startIndex).toBe(4980)
    expect(bottom.endIndex).toBe(5000)
    expect(bottom.offsetTop).toBe(4980 * rowHeight)
    expect(bottom.totalHeight).toBe(160000)

    for (const window of [top, middle, bottom]) {
      const rendered = window.endIndex - window.startIndex
      expect(rendered).toBeGreaterThanOrEqual(12)
      expect(rendered).toBeLessThanOrEqual(40)
    }
  })

  it('clamps negative and oversized scroll offsets and supports a custom overscan', () => {
    expect(computeVirtualWindow(5000, -400, 360, 32).startIndex).toBe(0)
    expect(computeVirtualWindow(5000, -400, 360, 32).endIndex).toBe(20)
    const beyond = computeVirtualWindow(5000, 999999, 360, 32)
    expect(beyond.endIndex).toBe(5000)
    expect(beyond.startIndex).toBe(4980)

    const custom = computeVirtualWindow(1000, 3200, 320, 32, 2)
    expect(custom.startIndex).toBe(98)
    expect(custom.endIndex).toBe(112)
    expect(custom.startIndex * 32).toBe(custom.offsetTop)
  })

  it('returns an empty window for empty or non-positive inputs', () => {
    expect(computeVirtualWindow(0, 0, 360, 32)).toEqual({ startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 })
    expect(computeVirtualWindow(10, 0, 360, 0)).toEqual({ startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 })
    expect(computeVirtualWindow(10, 0, 360, 32, 8)).toMatchObject({ startIndex: 0, endIndex: 10 })
  })
})

describe('toAdsPreviewSelectedSymbol', () => {
  it('projects exactly the 7 backend fields and strips display-only fields', () => {
    const source: AdsSymbolNode = {
      symbolPath: 'MAIN.Speed',
      name: '主轴转速',
      rawType: 'LREAL',
      hmiType: 'float64',
      canBind: true,
      rejectReason: null,
      hasChildren: false,
      arrayBounds: '[1..3, 1..6]',
      isSystem: false,
      isBitString: true,
      stringLength: null,
      comment: '主轴转速（rpm）',
      sourceIndexGroup: 0,
      sourceIndexOffset: 16,
      childCount: 3,
      truncated: true,
    }
    const projected = toAdsPreviewSelectedSymbol(source)
    expect(projected).toEqual({
      symbolPath: 'MAIN.Speed',
      name: '主轴转速',
      rawType: 'LREAL',
      comment: '主轴转速（rpm）',
      sourceIndexGroup: 0,
      sourceIndexOffset: 16,
    })
    expect(Object.keys(projected).sort()).toEqual([
      'comment', 'name', 'rawType', 'sourceIndexGroup', 'sourceIndexOffset', 'symbolPath',
    ])
    for (const forbidden of ['hmiType', 'canBind', 'hasChildren', 'arrayBounds', 'isSystem',
      'isBitString', 'rejectReason', 'childCount', 'truncated', 'stringLength']) {
      expect(projected).not.toHaveProperty(forbidden)
    }
  })

  it('omits null/blank optional fields and keeps numeric zero and stringLength', () => {
    const minimal = toAdsPreviewSelectedSymbol({
      symbolPath: 'MAIN.Text',
      name: '   ',
      rawType: 'STRING(64)',
      hmiType: 'string',
      canBind: true,
      rejectReason: null,
      hasChildren: false,
      arrayBounds: null,
      isSystem: false,
      stringLength: 64,
      comment: null,
      sourceIndexGroup: null,
      sourceIndexOffset: null,
    })
    expect(minimal).toEqual({
      symbolPath: 'MAIN.Text',
      rawType: 'STRING(64)',
      stringLength: 64,
    })
    expect(Object.keys(minimal).sort()).toEqual(['rawType', 'stringLength', 'symbolPath'])
  })
})

function existingTag(overrides: Partial<TagDefinition> = {}): TagDefinition {
  return {
    id: 'PLC.Temp',
    name: '上层油温',
    group: 'HV/T02',
    dataType: 'float64',
    access: 'ro',
    deviceId: 'ads-1',
    unit: '℃',
    format: '0.0',
    initialValue: 62.4,
    initialQuality: 'good',
    address: {
      s7: { spec: 'DB1.DBW6' },
      ads: { symbolPath: 'MAIN.Temp', rawType: 'LREAL' },
    },
    alarm: {
      enabled: true, hh: 95, h: 85, l: null, ll: null, onState: null,
      deadband: 0.5, delaySec: 5, priority: 'medium', sound: 'bell',
    },
    history: { enabled: true, mode: 'cov', deadband: 0.5, retentionDays: 180 },
    ...overrides,
  } as TagDefinition
}

function catalogFixture(): TagsJson {
  const conflict: TagDefinition = {
    id: 'PLC.Conflicted',
    name: '原整数测点',
    dataType: 'int16',
    access: 'ro',
    deviceId: 'ads-1',
    unit: 'A',
    address: { ads: { symbolPath: 'MAIN.Conflicted', rawType: 'INT' } },
  }
  return {
    schemaVersion: '1.0',
    devices: [{
      id: 'ads-1', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
      ads: { amsNetId: '127.0.0.1.1.1', adsPort: 851 },
    }],
    tags: [existingTag(), conflict],
  }
}

describe('mergeAdsCandidatesIntoCatalog', () => {
  it('preserves manual attributes on existing tags, appends new tags and never mutates input', () => {
    const catalog = catalogFixture()
    const snapshot = structuredClone(catalog)
    const preview: AdsPreviewResponse = {
      deviceId: 'ads-1',
      summary: { total: 4, createCount: 1, preservedCount: 1, conflictCount: 1, unsupportedCount: 1 },
      items: [],
      candidateTags: [
        {
          ...existingTag(),
          name: '不应覆盖的中文名称',
          unit: 'K',
          format: '0.000',
          initialValue: 1,
          address: {
            ads: {
              symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 1, sourceIndexOffset: 16,
            },
          },
        } as TagDefinition,
        {
          id: 'PLC.New',
          name: '新温度测点',
          dataType: 'float32',
          access: 'ro',
          deviceId: 'ads-1',
          address: { ads: { symbolPath: 'MAIN.NewTemp', rawType: 'REAL' } },
        } as TagDefinition,
        {
          id: 'PLC.New',
          name: '重复候选',
          dataType: 'float32',
          access: 'ro',
          deviceId: 'ads-1',
          address: { ads: { symbolPath: 'MAIN.Duplicate', rawType: 'REAL' } },
        } as TagDefinition,
        {
          id: 'PLC.Conflicted',
          name: '被强转的新名字',
          dataType: 'float32',
          access: 'rw',
          deviceId: 'ads-1',
          address: { ads: { symbolPath: 'MAIN.Conflicted', rawType: 'REAL' } },
        } as TagDefinition,
      ],
    }

    const merged = mergeAdsCandidatesIntoCatalog(catalog, preview)
    // 输入对象保持完全不变；devices 原样保留。
    expect(catalog).toEqual(snapshot)
    expect(merged).not.toBe(catalog)
    expect(merged.devices).toEqual(snapshot.devices)
    expect(merged.devices).not.toBe(catalog.devices)

    expect(merged.tags.map((tag) => tag.id)).toEqual(['PLC.Temp', 'PLC.Conflicted', 'PLC.New'])
    const updated = merged.tags[0]
    expect(updated).toMatchObject({
      id: 'PLC.Temp',
      name: '上层油温',
      group: 'HV/T02',
      dataType: 'float64',
      access: 'ro',
      unit: '℃',
      format: '0.0',
      initialValue: 62.4,
      initialQuality: 'good',
      alarm: snapshot.tags[0].alarm,
      history: snapshot.tags[0].history,
    })
    expect(updated.address).toEqual({
      s7: { spec: 'DB1.DBW6' },
      ads: {
        symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 1, sourceIndexOffset: 16,
      },
    })
    // 类型冲突测点拒绝静默强转，原测点属性与地址保持不变。
    expect(merged.tags[1]).toEqual(snapshot.tags[1])
    // 重复的新候选只追加一次。
    expect(merged.tags.filter((tag) => tag.id === 'PLC.New')).toHaveLength(1)
    expect(merged.tags[2]).toMatchObject({ id: 'PLC.New', name: '新温度测点', dataType: 'float32' })
  })

  it('keeps manual edits intact across a second import without touching devices', () => {
    const catalog = catalogFixture()
    const firstPreview: AdsPreviewResponse = {
      deviceId: 'ads-1',
      summary: { total: 1, createCount: 0, preservedCount: 1, conflictCount: 0, unsupportedCount: 0 },
      items: [],
      candidateTags: [{
        ...existingTag(),
        address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 1 } },
      } as TagDefinition],
    }
    const first = mergeAdsCandidatesIntoCatalog(catalog, firstPreview)
    // 工程师随后手工调整名称/单位/报警/历史。
    first.tags[0] = {
      ...first.tags[0],
      name: '手工命名的主变油温',
      unit: 'K',
      format: '0.000',
      alarm: { enabled: true, h: 75, l: 5, deadband: 0.2, delaySec: 3, priority: 'high' },
      history: { enabled: true, mode: 'interval', intervalSec: 30, retentionDays: 365 },
    }
    const secondPreview: AdsPreviewResponse = {
      deviceId: 'ads-1',
      summary: { total: 1, createCount: 0, preservedCount: 1, conflictCount: 0, unsupportedCount: 0 },
      items: [],
      candidateTags: [{
        ...existingTag(),
        name: '再次导出的旧名字',
        address: { ads: { symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 2 } },
      } as TagDefinition],
    }
    const second = mergeAdsCandidatesIntoCatalog(first, secondPreview)
    expect(second.devices).toEqual(catalog.devices)
    expect(second.tags[0]).toMatchObject({
      id: 'PLC.Temp',
      name: '手工命名的主变油温',
      group: 'HV/T02',
      unit: 'K',
      format: '0.000',
      initialValue: 62.4,
      alarm: first.tags[0].alarm,
      history: first.tags[0].history,
    })
    expect(second.tags[0].address?.ads).toEqual({
      symbolPath: 'MAIN.Temp', rawType: 'LREAL', sourceIndexGroup: 2,
    })
    expect(first.tags[0].address?.ads?.sourceIndexGroup).toBe(1)
  })

  it('skips any candidate whose id collides with a different dataType', () => {
    const catalog = catalogFixture()
    const preview: AdsPreviewResponse = {
      deviceId: 'ads-1',
      summary: { total: 1, createCount: 0, preservedCount: 0, conflictCount: 1, unsupportedCount: 0 },
      items: [],
      candidateTags: [{
        id: 'PLC.Conflicted',
        name: '强转候选',
        dataType: 'bool',
        access: 'rw',
        deviceId: 'ads-1',
        address: { ads: { symbolPath: 'MAIN.Other', rawType: 'BOOL' } },
      } as TagDefinition],
    }
    const merged = mergeAdsCandidatesIntoCatalog(catalog, preview)
    expect(merged.tags[1]).toEqual(catalog.tags[1])
    expect(merged.tags[1].dataType).toBe('int16')
    expect(merged.tags[1].address?.ads?.symbolPath).toBe('MAIN.Conflicted')
  })

  it('accepts an empty candidate list without changing the catalog', () => {
    const catalog = catalogFixture()
    const merged = mergeAdsCandidatesIntoCatalog(catalog, {
      deviceId: 'ads-1',
      summary: { total: 0, createCount: 0, preservedCount: 0, conflictCount: 0, unsupportedCount: 0 },
      items: [],
      candidateTags: [],
    })
    expect(merged).toEqual(catalog)
    expect(merged).not.toBe(catalog)
  })
})

describe('formatAdsError', () => {
  it('explains HMI_ADS_TARGETS whitelist guidance for 403 ADS_TARGET_NOT_ALLOWED', () => {
    const text = formatAdsError(new HmiApiError(403, {
      code: 'ADS_TARGET_NOT_ALLOWED',
      message: '尚未授权任何 ADS 目标（请配置环境变量 HMI_ADS_TARGETS）。',
    }))
    expect(text).toContain('ADS_TARGET_NOT_ALLOWED')
    expect(text).toContain('HMI_ADS_TARGETS')
    expect(text).toContain('尚未授权任何 ADS 目标')
  })

  it('formats structured ADS errors, TypeError and generic errors clearly', () => {
    expect(formatAdsError(new HmiApiError(400, {
      code: 'INVALID_ADS_TARGET',
      message: '请提供有效的 ADS AMS NetID（local 或 6 段格式）与端口（1–65535）。',
    }))).toBe('INVALID_ADS_TARGET：请提供有效的 ADS AMS NetID（local 或 6 段格式）与端口（1–65535）。')
    expect(formatAdsError(new HmiApiError(403, { code: 'FORBIDDEN', message: '权限不足' })))
      .toBe('FORBIDDEN：权限不足')
    expect(formatAdsError(new HmiApiError(403, undefined))).toBe('HMI API 请求失败（403）')
    expect(formatAdsError(new TypeError('Failed to fetch'))).toContain('无法连接 HMI 服务')
    expect(formatAdsError(new Error('boom'))).toBe('boom')
    expect(formatAdsError('oops')).toBe('oops')
  })
})

describe('normalizeAdsSymbolKey', () => {
  it('trims and lowercases symbol paths for case-insensitive matching', () => {
    expect(normalizeAdsSymbolKey(' MAIN.Temp ')).toBe('main.temp')
    expect(normalizeAdsSymbolKey('main.temp')).toBe('main.temp')
  })
})

describe('批量读取分组', () => {
  const root = node('MAIN', { hasChildren: true, canBind: false })
  const branch = node('MAIN.Samples', { hasChildren: true, canBind: false })
  it('复用已展开分支，跳过不支持项，避免递归循环', async () => {
    const paths: string[] = []
    const result = await readAdsGroup(root, new Map([['MAIN', [branch]]]), new Set(), async path => {
      paths.push(path)
      return { nodes: [node('MAIN.Samples[1]'), root, node('MAIN.Samples[2]', { canBind: false })], truncated: false }
    }, new AbortController().signal)
    expect(paths).toEqual(['MAIN.Samples'])
    expect([...result.leaves.keys()]).toEqual(['main.samples[1]'])
    expect(groupSelection(root, result.loaded, new Set(), result.leaves)).toEqual({ checked: true, mixed: false })
    expect(groupSelection(root, result.loaded, new Set(['MAIN.Samples']), result.leaves).mixed).toBe(true)
  })

  it('截断时整组不加入，不能误报为已全选', async () => {
    await expect(readAdsGroup(root, new Map(), new Set(), async () => ({
      nodes: [node('MAIN.A')], truncated: true,
    }), new AbortController().signal)).rejects.toThrow('未全选')
  })
})
