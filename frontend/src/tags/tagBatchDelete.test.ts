import { describe, expect, it } from 'vitest'
import { batchDeleteCandidate, describeBatchDeleteBlockers, findDraftScreenBlockers, findLocalBatchDeleteBlockers, findTagDependencyBlockers, mapWithConcurrency, pruneExactSelection, uniqueExactIds } from './tagBatchDelete'
import type { CatalogDraft, EditableDevice, EditableTag } from './tagDraft'
import { draftScreen } from './tagFixtures'

const sim: EditableDevice = { id: 'sim-1', protocol: 'simulator', enabled: true }
const modbus: EditableDevice = {
  id: 'meter-mb-1', protocol: 'modbus-tcp', enabled: true,
  modbus: { host: '127.0.0.1', port: 502, unitId: 1, heartbeat: { tagId: 'HB.Tick', timeoutMs: 3000 } },
}

function tag(id: string, extra: Partial<EditableTag> = {}): EditableTag {
  return { id, name: id, dataType: 'bool', access: 'ro', deviceId: 'sim-1', ...extra }
}

function catalog(tags: EditableTag[], devices: EditableDevice[] = [sim]): CatalogDraft {
  return { schemaVersion: '1.0', devices, tags }
}

describe('batch delete helpers', () => {
  it('deduplicates and matches raw ids exactly, including spaces and case', () => {
    expect(uniqueExactIds(['A', ' A ', 'A', 'a', ' A '])).toEqual(['A', ' A ', 'a'])
    const source = catalog([
      tag('A'),
      tag(' A '),
      tag('Ctrl', { access: 'rw', permissives: ['A'], interlocks: [' A '] }),
    ])
    expect(findTagDependencyBlockers(source, ['A']).map((item) => item.kind)).toEqual(['permissive'])
    expect(findTagDependencyBlockers(source, [' A ']).map((item) => item.kind)).toEqual(['interlock'])
    expect(findTagDependencyBlockers(source, ['a'])).toEqual([])
    expect(findTagDependencyBlockers(source, ['A', ' A ']).map((item) => item.kind)).toEqual(['permissive', 'interlock'])
  })

  it('protects heartbeat references and ignores references from tags that are also deleted', () => {
    const source = catalog([
      tag('HB.Tick'),
      tag('Ctrl', { access: 'rw', permissives: ['HB.Tick'] }),
    ], [sim, modbus])
    const blockers = findTagDependencyBlockers(source, ['HB.Tick'])
    expect(blockers.map((item) => item.kind)).toEqual(['permissive', 'heartbeat'])
    expect(describeBatchDeleteBlockers(blockers)).toContain('数据源 meter-mb-1 的心跳变量仍引用 HB.Tick')
    expect(findTagDependencyBlockers(source, ['HB.Tick', 'Ctrl'])).toEqual([
      expect.objectContaining({ kind: 'heartbeat', tagId: 'HB.Tick' }),
    ])
  })

  it('protects current screen draft bindings by exact raw id', () => {
    const screen = draftScreen()
    expect(findDraftScreenBlockers(screen, ['T02.Temp1']).map((item) => item.kind)).toEqual(['draft-screen'])
    expect(findDraftScreenBlockers(screen, [' T02.Temp1'])).toEqual([])
    expect(findLocalBatchDeleteBlockers(catalog([tag('T02.Temp1')]), screen, ['T02.Temp1']))
      .toEqual([expect.objectContaining({ kind: 'draft-screen' })])
  })

  it('builds a candidate without deleted tags and leaves untouched catalogs alone', () => {
    const source = catalog([tag('A'), tag('B'), tag(' A ')])
    const next = batchDeleteCandidate(source, ['A', ' A '])
    expect(next.tags.map((item) => item.id)).toEqual(['B'])
    expect(source.tags).toHaveLength(3)
    expect(batchDeleteCandidate(source, ['missing'])).toBe(source)
  })

  it('prunes selections hidden by filters and keeps unchanged references', () => {
    const selected = new Set(['A', 'B'])
    expect(pruneExactSelection(selected, new Set(['A', 'B']))).toBe(selected)
    expect([...pruneExactSelection(selected, new Set(['B']))]).toEqual(['B'])
    expect([...pruneExactSelection(selected, new Set([' A ']))]).toEqual([])
  })

  it('bounds concurrent reference requests', async () => {
    let active = 0
    let peak = 0
    const items = Array.from({ length: 12 }, (_, index) => index)
    const results = await mapWithConcurrency(items, 4, async (item) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 2))
      active -= 1
      return item * 2
    })
    expect(results).toEqual(items.map((item) => item * 2))
    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBeGreaterThan(1)
  })

  it('stops scheduling new work after a worker rejects', async () => {
    let started = 0
    await expect(mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (item) => {
      started += 1
      if (item === 1) throw new Error('boom')
      await new Promise((resolve) => setTimeout(resolve, 5))
      return item
    })).rejects.toThrow('boom')
    expect(started).toBeLessThan(6)
  })
})
