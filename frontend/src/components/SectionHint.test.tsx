import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { themes } from '../core/themes'
import { SectionHint } from './SectionHint'

it('shows only the named information button until the section hint is requested', () => {
  const html = renderToStaticMarkup(<SectionHint label="通信地址" content="按映射表选区域。" />)
  expect(html).toContain('type="button"')
  expect(html).toContain('aria-label="通信地址说明"')
  expect(html).toContain('aria-hidden="true"')
  expect(html).not.toMatch(/按映射表选区域|role="tooltip"|title=|aria-describedby=/)
  expect(renderToStaticMarkup(<SectionHint label="通信地址" content="  " />)).toBe('')
})

it('uses the theme colors for the icon, hover and keyboard focus', () => {
  const css = readFileSync(new URL('./sectionHint.css', import.meta.url), 'utf8')
  expect(css).toContain(':focus-visible')
  for (const token of ['--hmi-text-muted', '--hmi-accent', '--hmi-accent-soft'] as const) {
    expect(css).toContain(`var(${token})`)
    for (const theme of Object.values(themes)) expect(theme[token]).toBeTruthy()
  }
})
