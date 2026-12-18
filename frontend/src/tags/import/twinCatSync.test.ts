import { describe, expect, it } from 'vitest'
import type { AdsSymbolNode, TagDefinition, TagsJson, TwinCatSnapshot } from '../../contracts'
import { diffCatalog } from '../tagDraft'
import { draftScreen, simDevice, tempTag } from '../tagFixtures'
import { validateCatalog, validateDraftScreen } from '../tagValidation'
import { buildTwinCatSync, type SyncOptions } from './twinCatSync'

const now = '2026-12-17T11:30:00.000Z'
const later = '2026-12-17T12:10:00.000Z'
const ads = { id: 'plc', enabled: true, protocol: 'beckhoff-ads', ads: { amsNetId: 'local', adsPort: 851 } } as const

function catalog(...tags: TagDefinition[]): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: [ads, { ...ads, id: 'other', ads: { ...ads.ads, adsPort: 852 } }, simDevice],
    tags,
  }
}

function signal(symbolPath: string, id = symbolPath, deviceId: string = ads.id): TagDefinition {
  return {
    id, name: '人工名称', dataType: 'float32', access: 'ro', deviceId,
    address: { ads: { symbolPath, rawType: 'REAL' } },
    sourceMeta: { origin: 'tmc', symbolPath, rawType: 'REAL', status: 'active', syncedAt: now },
  }
}

function leaf(symbolPath: string, fields: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return {
    symbolPath, name: symbolPath.split('.').at(-1)!, rawType: 'REAL', hmiType: 'float32',
    canBind: true, hasChildren: false, isSystem: false, ...fields,
  }
}

function group(symbolPath: string, fields: Partial<AdsSymbolNode> = {}): AdsSymbolNode {
  return leaf(symbolPath, { rawType: '', hmiType: undefined, hasChildren: true, canBind: false, ...fields })
}

function tree(...nodes: AdsSymbolNode[]): TwinCatSnapshot {
  return { origin: 'tmc', complete: true, warnings: [], nodes: nodes.map(node => ({ node })) }
}

function sync(before: TagsJson, snapshot: TwinCatSnapshot, options: Partial<SyncOptions> = {}) {
  return buildTwinCatSync(before, snapshot, {
    deviceId: ads.id, selectedPaths: snapshot.nodes.filter(({ node }) => node.canBind).map(({ node }) => node.symbolPath),
    now, ...options,
  })
}

describe('完整点表核对', () => {
  it('adds two, rebinds one confirmed rename, marks one missing and keeps one type conflict without losing user settings', () => {
    const existing: TagDefinition = {
      ...tempTag, deviceId: ads.id, access: 'rw', initialQuality: 'uncertain',
      address: { s7: { spec: 'DB1.DBW6' }, ads: { symbolPath: 'MAIN.Temp', rawType: 'REAL', sourceIndexGroup: 7 } },
      sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Temp', rawType: 'REAL', rawComment: '旧注释' },
    }
    const absent = signal('MAIN.Old', 'old')
    const conflict = signal('MAIN.Flow', 'flow')
    const untouched = signal('MAIN.Keep', 'keep')
    const before = catalog(existing, absent, conflict, untouched)
    const original = structuredClone(before)
    const snapshot = tree(
      leaf('MAIN.TempNew', { comment: '  温度（新）  ', sourceIndexOffset: 0 }),
      leaf('MAIN.Valve', { rawType: 'BIT', hmiType: 'bool' }),
      leaf('MAIN.Flags', { rawType: 'WORD', hmiType: 'uint16', isBitString: true }),
      leaf('MAIN.Flow', { rawType: 'LREAL', hmiType: 'float64' }),
      leaf('MAIN.Keep'),
    )
    const preview = sync(before, snapshot)
    expect(preview.rows).toContainEqual(expect.objectContaining({
      tagId: existing.id, status: 'missing', changed: false, suggestedPaths: ['MAIN.TempNew'],
    }))
    expect(preview.catalog.tags[0]).toEqual(existing)
    expect(preview.catalog.tags[1]).toEqual(absent)
    expect(preview.catalog.tags.find(tag => tag.id === 'MAIN.TempNew')?.access).toBe('ro')
    const result = sync(before, snapshot, {
      renames: [{ tagId: existing.id, symbolPath: 'main.tempnew' }],
      markMissingIds: [absent.id], defaultGroup: ' 水冷系统 ',
    })
    expect(result.errors).toEqual([])
    expect(result.rows.map(row => row.status).sort()).toEqual(['conflict', 'missing', 'new', 'new', 'renamed', 'unchanged'])
    expect(result.rows.find(row => row.status === 'conflict')).toMatchObject({
      tagId: conflict.id, changed: false, oldRawType: 'REAL', rawType: 'LREAL', reason: expect.stringContaining('类型'),
    })
    expect(result.rows.find(row => row.status === 'renamed')).toMatchObject({
      tagId: existing.id, changed: true, oldPath: 'MAIN.Temp', symbolPath: 'MAIN.TempNew',
    })
    const [renamed, missing, retained, same, valve, flags] = result.catalog.tags
    expect(renamed).toStrictEqual({
      ...existing, address: {
        s7: existing.address!.s7, ads: { symbolPath: 'MAIN.TempNew', rawType: 'REAL', sourceIndexOffset: 0 },
      },
      sourceMeta: {
        origin: 'tmc', symbolPath: 'MAIN.TempNew', rawType: 'REAL', status: 'active',
        rawComment: '  温度（新）  ', syncedAt: now,
      },
    })
    expect(missing).toStrictEqual({ ...absent, sourceMeta: { ...absent.sourceMeta, status: 'missing' } })
    expect(retained).toStrictEqual(conflict)
    expect(same).toStrictEqual(untouched)
    expect(valve).toMatchObject({ access: 'ro', dataType: 'bool', group: '水冷系统', address: { ads: { rawType: 'BIT' } } })
    expect(flags).toMatchObject({ access: 'ro', dataType: 'uint16', sourceMeta: { rawType: 'WORD' } })
    expect(diffCatalog(before, result.catalog)).toMatchObject({
      addedTags: ['MAIN.Valve', 'MAIN.Flags'], modifiedTags: [existing.id, absent.id], removedTags: [], modifiedDevices: [],
    })
    expect(validateCatalog(result.catalog)).toEqual([])
    expect(validateDraftScreen(result.catalog, draftScreen())).toEqual([])
    expect(before).toStrictEqual(original)
    const repeat = sync(result.catalog, snapshot, { now: later, markMissingIds: [absent.id] })
    expect(repeat.errors).toEqual([])
    expect(repeat.rows.every(row => !row.changed)).toBe(true)
    expect(repeat.catalog).toBe(result.catalog)
    const restored = sync(result.catalog, tree(leaf('MAIN.Old')), { now: later })
    expect(restored.catalog.tags[1].sourceMeta).toMatchObject({ status: 'active', syncedAt: later })
  })

  it('matches the full path and device, never the tag id, last segment or display name', () => {
    const other = signal('GVL.Speed', 'GVL.Speed', 'other')
    const current = signal('A.Speed', 'same-name')
    const before = catalog(other, current)
    const result = sync(before, tree(leaf('GVL.Speed'), leaf('B.Speed'), leaf('A.Speed')), {
      selectedPaths: [' gvl.speed ', 'B.SPEED'],
    })
    expect(result.errors).toEqual([])
    expect(result.catalog.tags.map(tag => tag.id)).toEqual(['GVL.Speed', 'same-name', 'plc.GVL.Speed', 'B.Speed'])
    expect(result.catalog.tags.slice(0, 2)).toStrictEqual(before.tags)
    expect(result.rows.map(row => row.status)).toEqual(['new', 'new'])
    expect(result.catalog.tags[2].address?.ads?.symbolPath).toBe('GVL.Speed')
  })

  it('uses the full tree to check presence but never updates or creates an unselected leaf', () => {
    const before = catalog(signal('AA.Temp'), signal('BB.Temp'))
    const snapshot = tree(leaf('AA.Temp', { comment: '忽略' }), leaf('BB.Temp'), leaf('CC.Temp'))
    const result = sync(before, snapshot, { selectedPaths: ['BB.Temp'], now: later })
    expect(result.catalog).toBe(before)
    expect(result.rows).toMatchObject([{ tagId: 'BB.Temp', status: 'unchanged', changed: false }])
    const invalid = sync(before, snapshot, { selectedPaths: ['CC.Temp'], markMissingIds: ['AA.Temp'] })
    expect(invalid.errors.length).toBeGreaterThan(0)
    expect(invalid.catalog).toBe(before)
  })

  it('records changes to comments, case and enclosing multi-dimensional array bounds with no renumbering', () => {
    const path = 'Main.A[-1,2].B[1]'
    const before = catalog({
      ...signal(path, 'stable'),
      sourceMeta: {
        origin: 'tmc', rawType: 'REAL', symbolPath: path, rawComment: '旧', arrayBounds: '[-1..0,2..2][1..1]',
      },
    })
    const snapshot: TwinCatSnapshot = {
      ...tree(), plcProject: 'Demo', nodes: [
        { node: group('MAIN.A', { arrayBounds: '[-1..-1,2..2]', childCount: 1 }) },
        { parentPath: 'MAIN.A', node: group('MAIN.A[-1,2]') },
        { parentPath: 'MAIN.A[-1,2]', node: group('MAIN.A[-1,2].B', { arrayBounds: '[1..2]' }) },
        { parentPath: 'MAIN.A[-1,2].B', node: leaf('MAIN.A[-1,2].B[1]', { comment: '新' }) },
        { parentPath: 'MAIN.A[-1,2].B', node: leaf('MAIN.A[-1,2].B[2]') },
      ],
    }
    const result = sync(before, snapshot, { selectedPaths: [path] })
    expect(result.errors).toEqual([])
    expect(result.catalog.tags).toHaveLength(1)
    expect(result.catalog.tags[0]).toMatchObject({
      id: 'stable', name: '人工名称', address: { ads: { symbolPath: 'MAIN.A[-1,2].B[1]' } },
      sourceMeta: {
        arrayBounds: '[-1..-1,2..2][1..2]', rawComment: '新', symbolPath: 'MAIN.A[-1,2].B[1]', plcProject: 'Demo',
      },
    })
    for (const text of ['注释', '路径', '数组', '[-1..0,2..2]', '[1..2]']) expect(result.rows[0].reason).toContain(text)
  })
})

describe('保留原始类型和设备身份', () => {
  it('keeps WORD distinct from UINT, BIT from BOOL and different STRING capacities even if HMI types agree', () => {
    const first = tree(
      leaf('x', { rawType: 'WORD', hmiType: 'uint16' }), leaf('y', { rawType: 'BIT', hmiType: 'bool' }),
      leaf('z', { rawType: 'STRING(64)', hmiType: 'string', stringLength: 64 }),
      leaf('u', { rawType: 'UINT', hmiType: 'uint16' }),
    )
    const before = sync(catalog(), first).catalog
    expect(before.tags.map(tag => tag.address?.ads?.rawType)).toEqual(['WORD', 'BIT', 'STRING(64)', 'UINT'])
    expect(before.tags[2].address?.ads?.stringLength).toBe(64)
    const changed = tree(
      leaf('x', { rawType: 'UINT', hmiType: 'uint16' }), leaf('y', { rawType: 'BOOL', hmiType: 'bool' }),
      leaf('z', { rawType: 'STRING', hmiType: 'string', stringLength: 80 }),
      leaf('u', { rawType: 'WORD', hmiType: 'uint16' }),
      leaf('big', { rawType: 'ULINT', canBind: false, hmiType: null, rejectReason: '精度不足' }), leaf('new'),
    )
    const result = sync(before, changed, { selectedPaths: ['x', 'y', 'z', 'u', 'big', 'new'] })
    expect(result.errors).toEqual([])
    expect(result.rows.map(row => row.status)).toEqual(['conflict', 'conflict', 'conflict', 'conflict', 'unsupported', 'new'])
    expect(result.rows[4].reason).toBe('精度不足')
    expect(result.catalog.tags).toHaveLength(5)
    expect(result.catalog.tags.slice(0, 4)).toStrictEqual(before.tags)
  })

  it('imports to the simulator without ADS addresses and migrates only explicitly chosen, compatible variables', () => {
    const snapshot = tree(
      leaf('GVL.Msg', { rawType: 'STRING', hmiType: 'string', stringLength: 31 }),
      leaf('GVL.Run', { rawType: 'BIT', hmiType: 'bool' }),
    )
    const simulator = sync(catalog(), snapshot, { deviceId: simDevice.id })
    expect(simulator.errors).toEqual([])
    const before = simulator.catalog
    expect(before.tags[0]).not.toHaveProperty('address')
    expect(before.tags[0].sourceMeta?.rawType).toBe('STRING(31)')
    expect(sync(before, snapshot, { deviceId: simDevice.id, now: later }).catalog).toBe(before)
    before.tags[0].id = 'stable'
    before.tags[0].name = '操作信息'
    before.tags[0].history = { enabled: true, mode: 'cov' }
    const online = { ...snapshot, origin: 'ads-online' as const, symbolVersion: 0 }
    const options = { selectedPaths: ['GVL.Msg'], previousDeviceId: simDevice.id }
    const result = sync(before, online, options)
    expect(result.errors).toEqual([])
    expect(result.catalog.tags).toHaveLength(2)
    expect(result.catalog.tags[0]).toMatchObject({
      id: 'stable', name: '操作信息', deviceId: ads.id, history: { enabled: true, mode: 'cov' },
      address: { ads: { symbolPath: 'GVL.Msg', rawType: 'STRING', stringLength: 31 } },
      sourceMeta: { origin: 'ads-online', symbolVersion: 0, rawType: 'STRING(31)' },
    })
    expect(result.catalog.tags[1]).toEqual(before.tags[1])
    expect(validateCatalog(result.catalog)).toEqual([])
    const separate = sync(before, online, { selectedPaths: ['GVL.Msg'] })
    expect(separate.catalog.tags).toHaveLength(3)
    expect(separate.catalog.tags[0]).toStrictEqual(before.tags[0])
    const collision = sync(separate.catalog, online, options)
    expect(collision.errors.join('')).toContain('目标设备')
    expect(collision.catalog).toBe(separate.catalog)
    expect(sync(before, online, { deviceId: simDevice.id }).errors.length).toBeGreaterThan(0)
  })

  it('allows adoption of a legacy ADS address, keeps other address fields and does not add missing defaults', () => {
    const existing = signal('MAIN.Speed', 'keep')
    delete existing.sourceMeta
    existing.address!.ads!.sourceIndexGroup = 0
    const snapshot = tree(leaf('MAIN.Speed', { sourceIndexOffset: 0 }))
    const result = sync(catalog(existing), snapshot, { now: undefined })
    expect(result.catalog.tags[0].address?.ads).toStrictEqual({
      symbolPath: 'MAIN.Speed', rawType: 'REAL', sourceIndexOffset: 0, sourceIndexGroup: 0,
    })
    expect(result.catalog.tags[0].sourceMeta).toStrictEqual({
      origin: 'tmc', symbolPath: 'MAIN.Speed', rawType: 'REAL', status: 'active',
    })
    expect(sync(result.catalog, snapshot, { now: later }).catalog).toBe(result.catalog)
  })

  it('keeps earlier project, comment and array evidence when the online tree omits them, never on a new path', () => {
    const symbolPath = 'GVL.A[1]'
    const original = sync(catalog(), {
      ...tree(leaf(symbolPath, { arrayBounds: '[1..3]', comment: '  原注释  ' })), plcProject: 'Demo',
    }).catalog
    const online = { ...tree(leaf(symbolPath)), origin: 'ads-online' as const, symbolVersion: 2 }
    const result = sync(original, online, { now: later })
    expect(result.catalog.tags[0].sourceMeta).toStrictEqual({
      origin: 'ads-online', symbolPath, rawType: 'REAL', plcProject: 'Demo', rawComment: '  原注释  ',
      arrayBounds: '[1..3]', status: 'active', syncedAt: later, symbolVersion: 2,
    })
    expect(sync(result.catalog, online).catalog).toBe(result.catalog)
    const renamed = sync(original, { ...online, nodes: tree(leaf('GVL.B')).nodes }, {
      renames: [{ tagId: symbolPath, symbolPath: 'GVL.B' }],
    })
    expect(renamed.catalog.tags[0].sourceMeta).toStrictEqual({
      origin: 'ads-online', symbolPath: 'GVL.B', rawType: 'REAL', status: 'active', syncedAt: now, symbolVersion: 2,
    })
  })
})

describe('防止误判和错误重绑', () => {
  const before = catalog(signal('MAIN.A', 'a'), signal('MAIN.B', 'b'))
  const rename = { tagId: 'a', symbolPath: 'MAIN.New' }
  const snapshot = tree(leaf('MAIN.New'), leaf('MAIN.Other'))

  it('does not conclude absence from partial, empty, truncated, unverified or irrelevant snapshots', () => {
    const inputs: TwinCatSnapshot[] = [
      tree(), { ...snapshot, complete: false }, { ...snapshot, warnings: ['仅有部分变量'] },
      { ...snapshot, origin: 'source' }, { ...snapshot, origin: 'xml' }, { ...snapshot, origin: 'ads-online' },
      { ...snapshot, origin: 'ads-online', symbolVersion: -1 },
      tree(leaf('MAIN.New', { isSystem: true })), tree(leaf('MAIN.New', { truncated: true })),
      tree(leaf('MAIN.New', { canBind: false, hmiType: undefined, rawType: 'LINT' })),
      tree(group('MAIN'), leaf('MAIN.New')),
      { ...snapshot, nodes: [{ parentPath: 'MAIN', node: leaf('MAIN.New') }] },
      { ...snapshot, nodes: [
        { node: group('MAIN', { childCount: 7 }) }, { parentPath: 'MAIN', node: leaf('MAIN.New') },
      ] },
      { ...snapshot, nodes: [
        { node: group('MAIN', { arrayBounds: '[1..2,-1..1]' }) }, { parentPath: 'MAIN', node: leaf('MAIN[1,-1]') },
      ] },
    ]
    for (const partial of inputs) {
      const result = sync(before, partial)
      expect(result.rows.filter(row => row.status === 'unknown').map(row => row.tagId)).toEqual(['a', 'b'])
      expect(result.rows.some(row => row.status === 'missing')).toBe(false)
      expect(result.catalog.tags.slice(0, 2)).toStrictEqual(before.tags)
      for (const options of [{ renames: [rename] }, { markMissingIds: ['a'] }]) {
        const invalid = sync(before, partial, options)
        expect(invalid.errors.length).toBeGreaterThan(0)
        expect(invalid.catalog).toBe(before)
      }
    }
    const different = catalog({ ...signal('MAIN.A'), sourceMeta: {
      origin: 'tmc', rawType: 'REAL', symbolPath: 'MAIN.A', plcProject: 'Test',
    } })
    expect(sync(different, { ...snapshot, plcProject: 'Live' }).rows.at(-1)?.status).toBe('unknown')
  })

  it('permits selected additions on an incomplete source without inferring a deletion', () => {
    const partial = { ...snapshot, origin: 'source' as const, complete: false, warnings: ['未发布'] }
    const result = sync(before, partial, { selectedPaths: ['MAIN.New'] })
    expect(result.errors).toEqual([])
    expect(result.catalog.tags.map(tag => tag.id)).toEqual(['a', 'b', 'MAIN.New'])
    expect(result.rows.map(row => row.status)).toEqual(['new', 'unknown', 'unknown'])
  })

  it('does not classify an unsupported or newly grouped existing path as missing', () => {
    const input = tree(
      group('MAIN.A', { childCount: 1 }),
      leaf('MAIN.A.x'),
      leaf('MAIN.B', { rawType: 'WSTRING', hmiType: null, canBind: false, rejectReason: '不支持宽字符串' }),
    )
    input.nodes[1].parentPath = 'MAIN.A'
    const result = sync(before, input)
    expect(result.rows.map(row => row.status)).toEqual(['new', 'unsupported', 'unsupported'])
    expect(result.catalog.tags.slice(0, 2)).toEqual(before.tags)
    expect(sync(before, input, { markMissingIds: ['a'] }).catalog).toBe(before)
  })

  it('blocks a selected group or a node with contradictory leaf and type information', () => {
    for (const input of [
      tree(group('MAIN')), tree(leaf('MAIN', { childCount: 3 })),
      tree(leaf('MAIN', { rawType: 'WORD', hmiType: 'bool' })),
      tree(leaf('MAIN', { rawType: 'STRING(32)', hmiType: 'string', stringLength: 8 })),
      { ...snapshot, nodes: [{ node: leaf('MAIN') }, { parentPath: 'MAIN', node: leaf('MAIN.A') }] },
    ]) {
      const rejected = sync(before, input, { selectedPaths: ['MAIN'] })
      expect(rejected.errors.length).toBeGreaterThan(0)
      expect(rejected.rows.some(row => row.changed)).toBe(false)
      expect(rejected.catalog).toBe(before)
    }
  })

  it('rejects duplicate, stale, cross-device, unselected and conflicting choices as a whole', () => {
    const invalid: Partial<SyncOptions>[] = [
      { renames: [rename], selectedPaths: ['MAIN.Other'] },
      { renames: [rename, { ...rename, tagId: 'b' }] },
      { renames: [rename, { ...rename, symbolPath: 'MAIN.Other' }] },
      { renames: [rename], markMissingIds: ['a'] },
      { renames: [{ tagId: 'missing-id', symbolPath: 'MAIN.New' }] },
      { markMissingIds: ['a', 'a'] }, { markMissingIds: ['missing-id'] },
      { selectedPaths: ['MAIN.New', 'main.new'] }, { selectedPaths: ['MAIN.New', 'absent'] },
      { previousDeviceId: 'other' }, { previousDeviceId: 'missing' }, { deviceId: 'unknown' },
    ]
    for (const options of invalid) {
      const result = sync(before, snapshot, options)
      expect(result.errors.length).toBeGreaterThan(0)
      expect(result.catalog).toBe(before)
    }
    const tampered = [
      tree(leaf('main.a'), leaf('MAIN.New')), tree(leaf('MAIN.New'), leaf('main.new')),
      tree(leaf('MAIN.New', { hmiType: 'float64', rawType: 'LREAL' })),
      tree(leaf('MAIN.New', { hmiType: 'float64' })), tree(leaf('MAIN.New', { stringLength: 8 })),
      tree(leaf('MAIN.New', { hmiType: 'string', rawType: 'STRING(64)', stringLength: 32 })),
    ]
    for (const input of tampered) {
      const result = sync(before, input, { renames: [rename] })
      expect(result.errors.length).toBeGreaterThan(0)
      expect(result.catalog).toBe(before)
    }
    const bound = tree(leaf('MAIN.B'), leaf('MAIN.Other'))
    const collision = sync(before, bound, { renames: [{ ...rename, symbolPath: 'MAIN.B' }] })
    expect(collision.errors.length).toBeGreaterThan(0)
    expect(collision.catalog).toBe(before)
    for (const extra of [signal('main.a', 'duplicate'), signal('other', 'a')]) {
      const duplicate = catalog(...before.tags, extra)
      expect(sync(duplicate, snapshot).catalog).toBe(duplicate)
    }
  })

  it('bounds same-type suggestions even with thousands of removed and added paths', () => {
    const old = catalog(...Array.from({ length: 3000 }, (_, i) => signal(`Unit${i}.old`)))
    const large = tree(...Array.from({ length: 3000 }, (_, i) => leaf(`Unit${i}.new`)))
    const result = sync(old, large)
    expect(result.errors).toEqual([])
    expect(result.catalog.tags).toHaveLength(6000)
    expect(result.rows.at(-1)?.suggestedPaths?.[0]).toBe('Unit2999.new')
    expect(result.rows.every(row => (row.suggestedPaths?.length ?? 0) <= 5)).toBe(true)
  })
})
