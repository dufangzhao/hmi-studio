import { afterEach, expect, it, vi } from 'vitest'
import type { ScreenNode, TagRuntimeValue } from '../contracts'
import { createHookRenderer } from '../test/renderHooks'
import { positionReceipt, positionSummary, switchContext, SwitchPositionNotice } from './SwitchPositionNotice'

vi.mock('react', async (original) => (await import('../test/renderHooks')).mockReactHooks(await original()))

const node: ScreenNode = {
  id: 'qf', widgetId: 'breaker-qf', x: 10, y: 10, width: 60, height: 80, props: {},
  tagBindings: { cmdOpen: 'Trip', cmdClose: 'Close', status: 'Position', interlock: 'Block' },
}
const sample = (value: boolean, tsMs: number): TagRuntimeValue => ({ id: 'Position', value, tsMs, quality: 'simulated' })
const context = switchContext('main', node, 'engineer', 'tags', 2)
const reply = { ok: true, result: 'ok', requestId: 'req-01', quality: 'simulated', tsMs: 100 } as const
const receipt = positionReceipt(context, node, true, sample(false, 10), reply)

afterEach(() => vi.useRealTimers())

it('shows the five-second wait, never treats an old value as new and accepts late feedback', () => {
  vi.useFakeTimers()
  const renderer = createHookRenderer()
  const read = (value: TagRuntimeValue) => renderer.render(() =>
    SwitchPositionNotice({ receipt, sample: value })).props['data-position-feedback']
  expect(read(sample(false, 10))).toBe('waiting')
  vi.advanceTimersByTime(4999)
  expect(read(sample(true, 99))).toBe('waiting')
  vi.advanceTimersByTime(1)
  expect(read(sample(false, 10))).toBe('timeout')
  expect(read(sample(true, 6000))).toBe('late')
  expect(positionSummary(receipt, sample(true, 6000), true).text).toContain('迟到，当前为合闸')
  expect(read({ ...sample(true, 6100), quality: 'bad' })).toBe('unknown')
  renderer.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not turn a prompt response into a late one as time passes', () => {
  vi.useFakeTimers()
  const renderer = createHookRenderer()
  const read = (value: TagRuntimeValue) => renderer.render(() =>
    SwitchPositionNotice({ receipt, sample: value })).props['data-position-feedback']
  expect(read(sample(false, 10))).toBe('waiting')
  vi.advanceTimersByTime(500)
  expect(read(sample(true, 600))).toBe('matched')
  vi.advanceTimersByTime(6000)
  expect(read(sample(true, 6610))).toBe('matched')
  expect(read(sample(false, 6620))).toBe('changed')
  renderer.unmount()
})

it('uses the independent position even if it arrives before the command reply', () => {
  expect(positionSummary(receipt, sample(true, 100), false)).toMatchObject({ kind: 'matched', text: '仿真反馈为合闸' })
  const old = sample(true, 100)
  expect(positionSummary(positionReceipt(context, node, true, old, reply), old, false).kind).toBe('waiting')
  const noFeedback = { ...node, tagBindings: { ...node.tagBindings, status: 'Close' } }
  expect(positionSummary(positionReceipt(context, noFeedback, true, undefined, reply),
    { ...sample(true, 120), id: 'Close' }, false).kind).toBe('unknown')
  for (const invalid of [undefined, { ...old, quality: 'uncertain' as const }, { ...old, value: 1 },
    { ...old, id: 'other' }]) {
    expect(positionSummary(receipt, invalid, false).kind).toBe('unknown')
  }
})

it('separates the same switch across sign-in, configuration, screen and binding changes', () => {
  expect(switchContext('popup', node, 'engineer', 'tags', 2)).not.toBe(context)
  expect(switchContext('main', node, 'engineer', 'new-tags', 2)).not.toBe(context)
  expect(switchContext('main', node, 'engineer', 'tags', 3)).not.toBe(context)
  expect(switchContext('main', node, 'other', 'tags', 2)).not.toBe(context)
  expect(switchContext('main', { ...node, tagBindings: { ...node.tagBindings, status: 'new' } },
    'engineer', 'tags', 2)).not.toBe(context)
})
