import { entryConditions } from '../core/entryConditions'
import { expect, it } from 'vitest'
import type { TagDefinition, TagRuntimeValue } from '../contracts'
import { checkCommand, controlCatalog } from './ControlConditions'

const remote = ' 许可,1 '
const tags: TagDefinition[] = [
  { id: 'close', name: '合闸', deviceId: 'sim', access: 'wo', dataType: 'bool',
    minWriteRole: 'engineer', permissives: [remote, 'ready'], interlocks: ['fault', 'service'] },
  ...[remote, 'ready', 'fault', 'service'].map((id): TagDefinition =>
    ({ id, name: id, deviceId: 'sim', access: 'ro', dataType: 'bool' })),
]
const catalog = controlCatalog(new Map(tags.map(t => [t.id, t])), tags,
  [{ id: 'sim', enabled: true, protocol: 'simulator' }], false)
function sample(id: string): TagRuntimeValue {
  return { id, value: id === 'ready' || id === remote, quality: 'simulated', tsMs: 1 }
}

it('keeps exact IDs, checks both polarities and lists all failed conditions', () => {
  expect(checkCommand('close', catalog, 'engineer', sample, true).reason).toBeUndefined()
  expect(checkCommand('close', catalog, 'operator', sample, true).reason).toContain('工程师')
  const conditions = checkCommand('close', catalog, 'admin', id =>
    ({ ...sample(id), value: !sample(id).value }), true)
  expect(conditions.checks.filter(c => c.state === 'blocked').map(c => c.id)).toEqual([remote, 'ready', 'fault', 'service'])
})

it('blocks commands protected on another screen even if their own tag has no policy', () => {
  const tags: TagDefinition[] = [
    { id: 'remote', name: '其他画面闭锁', dataType: 'bool', access: 'ro', deviceId: 'sim' },
    { id: 'action', name: '切换', dataType: 'bool', access: 'wo', deviceId: 'sim' },
  ]
  const project = controlCatalog(new Map(tags.map(t => [t.id, t])), tags, catalog.devices, false, { action: ['remote'] })
  expect(checkCommand('action', project, 'operator', sample, true).reason).toBeUndefined()
  expect(checkCommand('action', project, 'operator', id => ({ ...sample(id), value: true }), true).reason)
    .toContain('其他画面闭锁')
  expect(checkCommand('action', { ...project, verified: false }, 'admin', sample, true).reason).toContain('未核验')
})

it('identifies same-name conditions from different controls in both the list and the blocking reason', () => {
  const extra: TagDefinition = { id: 'other.fault', name: 'fault', deviceId: 'sim', access: 'ro', dataType: 'bool' }
  const all = [...tags, extra]
  const project = controlCatalog(new Map(all.map(t => [t.id, t])), all, catalog.devices, false, { close: [extra.id] })
  const status = checkCommand('close', project, 'engineer', id =>
    id === extra.id ? { ...sample(id), value: true } : sample(id), true)
  expect(status.reason).toBe('fault（other.fault） · 已闭锁')
  expect(status.checks.map(c => c.label)).toEqual(['最低权限', remote, 'ready', 'fault', 'service', 'fault（other.fault）'])
})

it('blocks missing, stale, invalid, unverified or disabled signals and simulated samples on a live host', () => {
  for (const broken of [undefined, { id: '许可,1' }, { value: null }, { value: 1 }, { quality: 'uncertain' }, { quality: 'bad' }] as const) {
    expect(checkCommand('close', catalog, 'admin', id => id === remote ?
      broken && { ...sample(id), ...broken } : sample(id), true).reason).toContain('未知')
  }
  expect(checkCommand('close', catalog, 'admin', sample, false).reason).toContain('未核验')
  expect(checkCommand('close', { ...catalog, devices: [] }, 'admin', sample, true).reason).toBeDefined()
  expect(checkCommand('close', { ...catalog, live: true }, 'admin', sample, true).reason).toContain('未知')
})


it('applies local gates only to the calling control while retaining global conditions', () => {
  const check = (bindings: Record<string,string>, state = sample) =>
    checkCommand('close', catalog, 'engineer', state, true, entryConditions(bindings))
  const stop = { entryBlock2: remote }
  const consent = { entryPermit1: 'fault', entryPermit8: 'ready' }
  expect(check(stop).reason).toContain('本控件')
  expect(check(consent).reason).toContain('未许可')
  expect(check({}).reason).toBeUndefined()
  expect(check({entryBlock1:'other'}).reason).toContain('信号未知')
  expect(check({}, id => id === 'ready' ? {...sample(id), value:false} : sample(id)).reason).toContain('未许可')
  expect(check({entryPermit1:'ready'}, id => id === 'ready' ? {...sample(id), quality:'bad'} : sample(id)).reason).toContain('信号未知')
})

it('requires a simulator source for a local block in a simulated project', () => {
  const mixed = { ...catalog, devices: [{ id:'sim', enabled:true, protocol:'modbus-tcp' as const,
    modbus:{host:'localhost',port:502,unitId:1} }] }
  const result = checkCommand('close', mixed, 'engineer', sample, true, entryConditions({ entryBlock1: 'fault' }))
  expect(result.checks.find(c => c.id === 'fault')?.state).toBe('unknown')
})
