import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { WidgetManifest } from '../contracts'

let root: string
const script = fileURLToPath(new URL('../../scripts/gen-widget-ref.mjs', import.meta.url))
const manifest: WidgetManifest = {
  schemaVersion: '1.0', id: 'sample', version: '1', name: '示例', category: 'display', renderKind: 'composite',
  defaultSize: { width: 100, height: 20 }, resizable: true, rotatable: false, themeTokens: [],
  propsSchema: { unit: { type: 'string', title: '单位', default: 'kV' } },
  tagSlots: {}, ports: [], topology: { role: 'none' },
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'hmi-widget-ref-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

const md = () => join(root, 'reference.md')
const bundle = () => join(root, 'bundle.json')

function run(...flags: string[]) {
  return spawnSync(process.execPath, [
    script, '--widgets-dir', join(root, 'widgets'), '--out-md', md(), '--out-bundle', bundle(), ...flags,
  ], { encoding: 'utf8' })
}

function writeManifest(directory: string, id: string) {
  const target = join(root, 'widgets', directory)
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, 'manifest.json'), JSON.stringify({ ...manifest, id }))
}

it('generates a stable, ID-ordered bundle and markdown and detects drift without writing', () => {
  writeManifest('a-directory', 'z-widget')
  writeManifest('z-directory', 'a-widget')
  expect(run().status).toBe(0)
  const before = [readFileSync(bundle(), 'utf8'), readFileSync(md(), 'utf8')]
  expect(JSON.parse(before[0]).widgets.map((widget: WidgetManifest) => widget.id)).toEqual(['a-widget', 'z-widget'])
  expect(before[1]).toContain('| unit | 单位 | string | "kV" |')
  expect(run('--check').status).toBe(0)
  expect(run().status).toBe(0)
  expect([readFileSync(bundle(), 'utf8'), readFileSync(md(), 'utf8')]).toEqual(before)
  writeManifest('z-directory', 'renamed')
  expect(run('--check').status).toBe(1)
  expect(readFileSync(md(), 'utf8')).toBe(before[1])
  expect(readFileSync(bundle(), 'utf8')).toBe(before[0])
})

it('handles an absent widget directory and checks missing output files', () => {
  expect(run('--check').status).toBe(1)
  expect(run().status).toBe(0)
  expect(readFileSync(md(), 'utf8')).toContain('共 0 个控件')
  expect(JSON.parse(readFileSync(bundle(), 'utf8'))).toEqual({ schemaVersion: '1.0', widgets: [] })
  expect(run('--check').status).toBe(0)
})
