import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TagsJson } from '../contracts'
import { catalogFromVersion } from './tagDraft'
import { validateCatalog } from './tagValidation'

describe('existing 210-signal example catalog', () => {
  it('passes local structural validation without rewriting any optional field', () => {
    const raw = readFileSync(new URL('../../../projects/dec-12mw-demo/tags.json', import.meta.url), 'utf8')
    const tags = JSON.parse(raw) as TagsJson
    const draft = catalogFromVersion({ etag: '"baseline"', tags: { ...tags, values: {} } })
    expect(draft.tags).toHaveLength(210)
    expect(draft.devices).toHaveLength(3)
    const issues = validateCatalog(draft)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    // Baseline data may produce non-blocking warnings; saving must still be possible.
    expect(issues.every((issue) => issue.severity === 'warn')).toBe(true)
  })
})
