import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TagsJson } from '../contracts'
import { catalogFromVersion } from './tagDraft'
import { validateCatalog } from './tagValidation'

describe('existing 210-signal example catalog', () => {
  it('passes local structural validation without rewriting any optional field', () => {
    const raw = readFileSync(new URL('../../../docs/examples/legacy-210-tags.json', import.meta.url), 'utf8')
    const tags = JSON.parse(raw) as TagsJson
    const draft = catalogFromVersion({ etag: '"baseline"', tags: { ...tags, values: {} } })
    expect(draft.tags).toHaveLength(210)
    expect(draft.devices).toHaveLength(3)
    const issues = validateCatalog(draft)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    // Baseline data may produce non-blocking warnings; saving must still be possible.
    expect(issues.every((issue) => issue.severity === 'warn')).toBe(true)
    // 420–425 的旧预留没有 rawType：不得被猜成两个字而互相重叠。
    expect(issues.some((issue) => issue.code === 'HMI013')).toBe(false)
    const legacyWinding = draft.tags.filter((tag) => /^GEN\.WindingTemp[1-6]$/.test(tag.id))
    expect(legacyWinding).toHaveLength(6)
    for (const tag of legacyWinding) {
      expect(tag.address?.modbus?.rawType).toBeUndefined()
      expect(tag.address?.modbus?.offset).toBeGreaterThanOrEqual(420)
      expect(tag.address?.modbus?.offset).toBeLessThanOrEqual(425)
    }
  })
})
