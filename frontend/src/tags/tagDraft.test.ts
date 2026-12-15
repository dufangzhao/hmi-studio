import { describe, expect, it } from 'vitest'
import type { EditableDevice } from './tagDraft'
import {
  applyTagPatch, catalogFromVersion, copyTag, createTag, diffCatalog, hasTagId, isCatalogDirty,
  removeDevice, removeTag, suggestCopyId, switchDeviceProtocol, tagsUsingDevice, toTagsJson, upsertTag,
} from './tagDraft'
import { tempTag, tagsVersion } from './tagFixtures'

describe('draft clone and patch boundaries', () => {
  it('builds a schemaVersion 1.0 draft without runtime values', () => {
    const draft = catalogFromVersion(tagsVersion())
    expect(draft.schemaVersion).toBe('1.0')
    expect(draft.tags).toHaveLength(3)
    expect(draft.devices).toHaveLength(3)
    expect(Object.keys(toTagsJson(draft))).toEqual(['schemaVersion', 'devices', 'tags'])
    expect(isCatalogDirty(draft, catalogFromVersion(tagsVersion()))).toBe(false)
  })

  it('changes only the name while preserving unit, address, alarm and history', () => {
    const next = applyTagPatch(tempTag, { name: 'T02 油温（改名）' })
    expect(next.name).toBe('T02 油温（改名）')
    expect(next.unit).toBe('℃')
    expect(next.format).toBe('0.0')
    expect(next.address).toEqual(tempTag.address)
    expect(next.alarm).toEqual(tempTag.alarm)
    expect(next.history).toEqual(tempTag.history)
    expect(next.initialValue).toBe(62.4)
  })

  it('merges a partial Modbus change without replacing the S7 address or sibling fields', () => {
    const next = applyTagPatch(tempTag, { address: { modbus: { scale: 0.2 } } })
    expect(next.address?.modbus).toEqual({
      area: 'inputRegister', offset: 410, byteOrder: 'ABCD', scale: 0.2, bias: 0,
    })
    expect(next.address?.s7).toEqual({ spec: 'DB1.DBW6' })
  })

  it('can remove one address family while keeping the other', () => {
    const withoutS7 = applyTagPatch(tempTag, { address: { s7: null } })
    expect(withoutS7.address?.s7).toBeUndefined()
    expect(withoutS7.address?.modbus?.offset).toBe(410)
    const withoutModbus = applyTagPatch(tempTag, { address: { modbus: null } })
    expect(withoutModbus.address?.modbus).toBeUndefined()
    expect(withoutModbus.address?.s7?.spec).toBe('DB1.DBW6')
  })

  it('merges alarm thresholds and keeps unrelated alarm keys', () => {
    const next = applyTagPatch(tempTag, { alarm: { hh: 100 } })
    expect(next.alarm).toEqual({ ...tempTag.alarm, hh: 100 })
  })

  it('keeps history mode and interval when only enable toggles', () => {
    const next = applyTagPatch(tempTag, { history: { enabled: false } })
    expect(next.history?.enabled).toBe(false)
    expect(next.history?.mode).toBe('cov')
    expect(next.history?.deadband).toBe(0.5)
    expect(next.history?.retentionDays).toBe(180)
  })

  it('distinguishes zero, false, empty string and null initial values', () => {
    expect(applyTagPatch(tempTag, { initialValue: 0 }).initialValue).toBe(0)
    const bool = applyTagPatch(
      { ...tempTag, dataType: 'bool', initialValue: true },
      { initialValue: false },
    )
    expect(bool.initialValue).toBe(false)
    const text = applyTagPatch({ ...tempTag, dataType: 'string' }, { initialValue: '' })
    expect(text.initialValue).toBe('')
    const cleared = applyTagPatch(tempTag, { initialValue: null })
    expect(cleared.initialValue).toBeNull()
  })
})

describe('draft tag and device operations', () => {
  it('suggests a copy id that does not collide and appends a visible copy suffix', () => {
    const tags = catalogFromVersion(tagsVersion()).tags
    expect(suggestCopyId(tags, 'T02.Temp1')).toBe('T02.Temp1.copy')
    const existing = [...tags, createTag({ id: 'T02.Temp1.copy', deviceId: 'sim-1' })]
    expect(suggestCopyId(existing, 'T02.Temp1')).toBe('T02.Temp1.copy2')
    const copy = copyTag(tempTag, 'T02.Temp3')
    expect(copy.id).toBe('T02.Temp3')
    expect(copy.name).toContain('副本')
    expect(copy.alarm).toEqual(tempTag.alarm)
  })

  it('matches ids exactly (case sensitive) and replaces in place', () => {
    const draft = catalogFromVersion(tagsVersion())
    expect(hasTagId(draft.tags, 'T02.Temp1')).toBe(true)
    expect(hasTagId(draft.tags, 't02.temp1')).toBe(false)
    const renamed = applyTagPatch(tempTag, { name: '改名后' })
    const tags = upsertTag(draft.tags, renamed)
    expect(tags[0].name).toBe('改名后')
    expect(tags).toHaveLength(3)
    expect(removeTag(tags, 'T02.Temp1')).toHaveLength(2)
  })

  it('protects devices that are still referenced by draft tags', () => {
    const draft = catalogFromVersion(tagsVersion())
    expect(tagsUsingDevice(draft.tags, 'sim-1')).toHaveLength(3)
    expect(tagsUsingDevice(draft.tags, 'meter-mb-1')).toHaveLength(0)
    expect(removeDevice(draft.devices, 'sim-1')).toHaveLength(2)
  })

  it('computes added, modified and removed ids for the save confirmation', () => {
    const base = catalogFromVersion(tagsVersion())
    const next = {
      ...base,
      tags: [
        applyTagPatch(base.tags[0], { name: '改名' }),
        base.tags[1],
        createTag({ id: 'NEW.1', deviceId: 'sim-1' }),
      ],
      devices: base.devices.filter((device) => device.id !== 'meter-mb-1'),
    }
    const diff = diffCatalog(base, next)
    expect(diff.modifiedTags).toEqual(['T02.Temp1'])
    expect(diff.addedTags).toEqual(['NEW.1'])
    expect(diff.removedTags).toEqual(['GEN.Speed'])
    expect(diff.removedDevices).toEqual(['meter-mb-1'])
    expect(isCatalogDirty(next, base)).toBe(true)
  })

  it('serializes legacy devices without heartbeat and preserves heartbeat across Modbus protocols only', () => {
    const draft = catalogFromVersion(tagsVersion())
    expect(JSON.stringify(toTagsJson(draft))).not.toContain('heartbeat')
    const baseDevice = draft.devices[2]
    const withHeartbeat: EditableDevice = {
      ...baseDevice,
      modbus: {
        ...baseDevice.modbus,
        heartbeat: { tagId: 'MB.Heartbeat', timeoutMs: 3000 },
      },
    }
    expect(switchDeviceProtocol(withHeartbeat, 's7')).not.toHaveProperty('modbus')
    expect(switchDeviceProtocol(withHeartbeat, 'simulator')).not.toHaveProperty('modbus')
    expect(switchDeviceProtocol(withHeartbeat, 'modbus-rtu').modbus?.heartbeat).toEqual({
      tagId: 'MB.Heartbeat',
      timeoutMs: 3000,
    })
    const cleared: EditableDevice = {
      ...baseDevice,
      modbus: { host: '192.168.1.20', port: 502, unitId: 1 },
    }
    expect(JSON.stringify(toTagsJson({ ...draft, devices: [cleared], tags: [] }))).not.toContain('heartbeat')
  })
})
