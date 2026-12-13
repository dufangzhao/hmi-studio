import { describe, expect, it } from 'vitest'
import {
  describeReferenceSource, isTagInUse, mergeTagReferences, referencesByScreen, screenReferencesForTag,
} from './tagRefs'
import { draftScreen } from './tagFixtures'

describe('screen references for tag editing and deletion', () => {
  it('finds every node slot bound to the tag in the unsaved screen draft', () => {
    const refs = screenReferencesForTag(draftScreen(), 'T02.Temp1')
    expect(refs).toHaveLength(2)
    expect(refs.map((ref) => ref.slotKey)).toEqual(['value', 'state'])
    expect(refs[0]).toMatchObject({ screenId: 'main-power', nodeId: 'n-t02', source: 'draft' })
    expect(refs[0].label).toBe('T02 油温')
  })

  it('ignores other tags and missing screens', () => {
    expect(screenReferencesForTag(draftScreen(), 'GEN.Speed')).toEqual([])
    expect(screenReferencesForTag(undefined, 'T02.Temp1')).toEqual([])
  })

  it('merges disk refs with current draft refs and marks the current screen source', () => {
    const merged = mergeTagReferences(
      {
        tagId: 'T02.Temp1',
        nodeRefs: [{
          screenId: 'main-power', screenTitle: '主接线图', nodeId: 'n-t02',
          widgetId: 'numeric-box', label: 'T02 油温', slotKey: 'value',
        }],
        alarmConfigured: false,
        alarmEnabled: false,
      },
      screenReferencesForTag(draftScreen(), 'T02.Temp1'),
    )
    expect(merged).toHaveLength(2)
    expect(merged.find((ref) => ref.slotKey === 'value')?.source).toBe('draft')
    expect(merged.find((ref) => ref.slotKey === 'state')).toMatchObject({
      screenTitle: '主接线图', widgetId: 'status-badge', source: 'draft',
    })
  })

  it('blocks deletion when either disk or draft still uses the tag', () => {
    expect(isTagInUse(null, [])).toBe(false)
    expect(isTagInUse({ tagId: 'x', nodeRefs: [], alarmConfigured: false, alarmEnabled: false }, [])).toBe(false)
    expect(isTagInUse(null, screenReferencesForTag(draftScreen(), 'T02.Temp1'))).toBe(true)
    expect(isTagInUse({
      tagId: 'x',
      nodeRefs: [{
        screenId: 's', screenTitle: '画面', nodeId: 'n', widgetId: 'w', label: 'l', slotKey: 'value',
      }],
      alarmConfigured: false,
      alarmEnabled: false,
    }, [])).toBe(true)
  })

  it('groups references by screen and labels the source in Chinese', () => {
    const groups = referencesByScreen(screenReferencesForTag(draftScreen(), 'T02.Temp1'))
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(2)
    expect(describeReferenceSource('draft')).toBe('当前画面（未保存）')
    expect(describeReferenceSource('disk')).toBe('磁盘画面')
  })
})
