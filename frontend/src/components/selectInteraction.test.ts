import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { themes } from '../core/themes'
import { isOpenSelectTarget } from './selectInteraction'

class TestElement extends EventTarget {
  constructor(readonly tag: string, readonly parent?: TestElement) {
    super()
  }

  closest(tag: string): TestElement | null {
    return this.tag === tag ? this : this.parent?.closest(tag) ?? null
  }
}

function menu() {
  vi.stubGlobal('Element', TestElement)
  const select = Object.assign(new TestElement('select'), {
    multiple: false, size: 0, matches: vi.fn((selector: string) => selector === ':open'),
  })
  const option = new TestElement('option', new TestElement('optgroup', select))
  return { select, option }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('isOpenSelectTarget', () => {
  it('lets the open picker consume Esc, then lets the dialog handle the next Esc', () => {
    const { select, option } = menu()
    vi.stubGlobal('CSS', { supports: (query: string) => query === 'selector(select:open)' })
    expect(isOpenSelectTarget(option)).toBe(true)
    expect(isOpenSelectTarget(select)).toBe(true)
    select.matches.mockReturnValue(false)
    expect(isOpenSelectTarget(select)).toBe(false)
    expect(isOpenSelectTarget(option)).toBe(false)
  })

  it.each([undefined, { supports: () => false }])('uses option focus when :open is unavailable', (css) => {
    const { select, option } = menu()
    vi.stubGlobal('CSS', css)
    expect(isOpenSelectTarget(option)).toBe(true)
    expect(isOpenSelectTarget(select)).toBe(false)
    expect(isOpenSelectTarget(new TestElement('option'))).toBe(false)
    expect(select.matches).not.toHaveBeenCalled()
  })

  it('ignores list boxes, multi-selects and unrelated controls', () => {
    const { select, option } = menu()
    select.size = 2
    expect(isOpenSelectTarget(option)).toBe(false)
    select.size = 1
    select.multiple = true
    expect(isOpenSelectTarget(option)).toBe(false)
    expect(isOpenSelectTarget(new TestElement('button'))).toBe(false)
  })

  it('does not require a browser DOM', () => {
    expect(isOpenSelectTarget(null)).toBe(false)
    expect(isOpenSelectTarget(new EventTarget())).toBe(false)
  })
})

it('opts in both the single select and its menu and uses tokens available in both themes', () => {
  const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
  const rules = css.match(/@supports \(appearance: base-select\) and selector\(select::picker\(select\)\) \{[\s\S]*?\n\}/)?.[0] ?? ''
  expect(rules).toMatch(/select:not\(\[multiple\]\)[^{]*\{\s*appearance: base-select/)
  expect(rules).toMatch(/::picker\(select\)\s*\{[^}]*appearance: base-select[^}]*anchor-size\(width\)/)
  expect(rules).toMatch(/option:checked\s*\{[^}]*var\(--hmi-accent-soft\)/)
  expect(rules).toMatch(/option:focus-visible\s*\{[^}]*outline:/)
  for (const [token] of rules.matchAll(/--hmi-[\w-]+/g)) {
    for (const theme of Object.values(themes)) expect(theme).toHaveProperty(token)
  }
})
