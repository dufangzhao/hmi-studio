import { afterEach, expect, it, vi } from 'vitest'
import type { AlarmEvent } from '../contracts'
import { apiClient } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { TrendDialog, type TrendDialogProps } from './TrendDialog'
import { AlarmTrace } from './AlarmTrace'

vi.mock('react', async () => (await import('../test/renderHooks')).mockReactHooks(await vi.importActual('react')))
afterEach(() => {
  realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 0, payload: { alarms: [] } })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('does not expose old details or a downloadable chart while retrying a failed status change', async () => {
  vi.stubGlobal('window', new EventTarget())
  const renderer = createHookRenderer()
  const alarm: AlarmEvent = { id: 41, tagId: ' X ', raisedAtMs: 100, ruleType: 'h', priority: 'medium',
    state: 'active_unack', triggerValue: 82, threshold: 80, message: '油温高' }
  const acked = { ...alarm, state: 'active_ack' as const, ackedAtMs: 500 }
  let release!: (value: { alarms: AlarmEvent[] }) => void
  vi.spyOn(apiClient, 'listAlarms').mockResolvedValueOnce({ alarms: [alarm] })
    .mockRejectedValueOnce(new Error('offline')).mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
  const render = () => renderer.render(() => AlarmTrace({ alarm, onClose: vi.fn() }))
  const dialog = () => findElement<TrendDialogProps>(render(), el => el.type === TrendDialog)?.props
  try {
    render()
    await new Promise(resolve => setImmediate(resolve))
    expect(dialog()?.event).toEqual(alarm)
    dialog()?.onSelectRange?.('event')
    realtimeStore.applyFrame({ type: 'alarm_snapshot', tsMs: 501, payload: { alarms: [acked] } })
    expect(dialog()).toBeUndefined()
    await new Promise(resolve => setImmediate(resolve))
    findElement<{ onClick: () => void }>(render(), el => el.props.children === '重试')!.props.onClick()
    expect(dialog()).toBeUndefined()
    release({ alarms: [acked] })
    await new Promise(resolve => setImmediate(resolve))
    expect(dialog()).toMatchObject({ event: acked, selectedRange: 'event' })
  } finally { renderer.unmount() }
})
