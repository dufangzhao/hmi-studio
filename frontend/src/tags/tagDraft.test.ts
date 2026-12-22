import { describe, expect, it } from 'vitest'
import type { EditableDevice, EditableTag } from './tagDraft'
import {
  applyTagPatch, catalogFromVersion, copyTag, createTag, deleteDeviceCandidate, deviceDefaults, diffCatalog,
  formatDeviceEndpoint, hasTagId, isBlankTagId, isCatalogDirty, planDeviceDelete, protocolLabel, removeDevice,
  removeTag, removeTags, suggestCopyId, switchDeviceProtocol, tagsUsingDevice, toTagsJson, trimBlankText, upsertTag,
} from './tagDraft'
import { doubleTag, tempTag, tagsVersion } from './tagFixtures'

describe('draft clone and patch boundaries', () => {
  it('keeps TwinCAT evidence through user edits, draft serialization and reloading', () => {
    const version = tagsVersion()
    const sourceMeta = {
      origin: 'tmc' as const, symbolPath: 'MAIN.Axis[1].Speed', rawType: 'LREAL', rawComment: '  转速  ',
      arrayBounds: '[1..3]', syncedAt: '2026-12-17T18:00:00Z', status: 'missing' as const,
    }
    version.tags.tags[2] = { ...doubleTag, sourceMeta }
    const draft = catalogFromVersion(version)
    draft.tags[2] = applyTagPatch(draft.tags[2], { name: '机组A', unit: 'r/min', history: { intervalSec: 20 } })
    expect(draft.tags[2].sourceMeta).not.toBe(sourceMeta)
    const saved = toTagsJson(draft)
    expect(saved.tags[2].sourceMeta).toStrictEqual(sourceMeta)
    expect(saved.tags[0]).not.toHaveProperty('sourceMeta')
    expect(diffCatalog(catalogFromVersion(version), draft).modifiedTags).toEqual([doubleTag.id])
    expect(catalogFromVersion({ ...version, tags: { ...saved, values: {} } })).toStrictEqual(draft)
  })

  it('drops old provenance only when copied or manually given another source or type', () => {
    const ads = { symbolPath: 'MAIN.Word', rawType: 'WORD' }
    const sourceMeta = { ...ads, origin: 'ads-online' as const, symbolVersion: 0 }
    const original = { ...createTag({ id: 'A', deviceId: 'ads', dataType: 'uint16' }), address: { ads }, sourceMeta }
    expect(copyTag(original, 'B')).not.toHaveProperty('sourceMeta')
    expect(applyTagPatch(original, { deviceId: 'other' })).not.toHaveProperty('sourceMeta')
    expect(applyTagPatch(original, { address: null })).not.toHaveProperty('sourceMeta')
    expect(applyTagPatch(original, { dataType: 'bool' })).not.toHaveProperty('sourceMeta')
    for (const replacement of [null, { ...ads, rawType: 'UINT' }, { ...ads, symbolPath: 'Other.Word' }]) {
      expect(applyTagPatch(original, { address: { ads: replacement } })).not.toHaveProperty('sourceMeta')
    }
    const same = { ...ads, symbolPath: 'main.word', sourceIndexOffset: 12 }
    expect(applyTagPatch(original, { address: { ads: same } }).sourceMeta).toStrictEqual(sourceMeta)
    expect(original.sourceMeta).toEqual(sourceMeta)
  })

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

  it('sets, updates and clears Modbus bitOffset without touching sibling address fields', () => {
    const withBit = applyTagPatch(tempTag, { address: { modbus: { bitOffset: 3 } } })
    expect(withBit.address?.modbus).toEqual({
      area: 'inputRegister', offset: 410, byteOrder: 'ABCD', scale: 0.1, bias: 0, bitOffset: 3,
    })
    expect(withBit.address?.s7).toEqual({ spec: 'DB1.DBW6' })

    const updated = applyTagPatch(withBit, { address: { modbus: { bitOffset: 15 } } })
    expect(updated.address?.modbus?.bitOffset).toBe(15)
    expect(updated.address?.modbus?.scale).toBe(0.1)

    const zero = applyTagPatch(withBit, { address: { modbus: { bitOffset: 0 } } })
    expect(zero.address?.modbus?.bitOffset).toBe(0)
    expect(Object.hasOwn(zero.address!.modbus!, 'bitOffset')).toBe(true)

    const cleared = applyTagPatch(zero, { address: { modbus: { bitOffset: null } } })
    expect(cleared.address?.modbus?.bitOffset).toBeUndefined()
    expect(Object.hasOwn(cleared.address!.modbus!, 'bitOffset')).toBe(false)
    expect(cleared.address?.modbus?.offset).toBe(410)
    expect(cleared.address?.modbus?.byteOrder).toBe('ABCD')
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
  it('仅未命名的新条目使用默认名称“新变量”', () => {
    const input = { id: '001', deviceId: 'sim-1' }
    expect(createTag(input).name).toBe('新变量')
    expect(createTag({ ...input, name: '新信号' }).name).toBe('新信号')
  })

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

describe('shared blank trimming', () => {
  it('strips ECMAScript whitespace plus C# NEL and BOM at both ends', () => {
    expect(trimBlankText('\u0085REAL\u0085')).toBe('REAL')
    expect(trimBlankText('\uFEFF\u0085\uFEFFREAL')).toBe('REAL')
    expect(trimBlankText(' \t\u3000\u0085\uFEFF local \uFEFF\u0085 ')).toBe('local')
    expect(trimBlankText('\u0085\uFEFF \u3000')).toBe('')
    expect(isBlankTagId('\u0085\uFEFF')).toBe(true)
    expect(isBlankTagId('\u0085GVL.Temp\u0085')).toBe(false)
  })
})

describe('Beckhoff ADS device drafts', () => {
  it('labels and seeds beckhoff-ads devices with ADS defaults', () => {
    expect(protocolLabel('beckhoff-ads')).toBe('倍福 ADS')
    expect(protocolLabel('modbus-tcp')).toBe('Modbus TCP')
    expect(deviceDefaults('beckhoff-ads', 'ads-1')).toEqual({
      id: 'ads-1',
      protocol: 'beckhoff-ads',
      enabled: false,
      pollIntervalMs: 1000,
      ads: {
        amsNetId: '127.0.0.1.1.1',
        adsPort: 851,
        timeoutMs: 2000,
        readBatchSize: 250,
        excludeSystemVars: true,
      },
    })
  })

  it('fills ADS defaults when switching to beckhoff-ads and drops unrelated protocol blocks', () => {
    const modbusWithHeartbeat: EditableDevice = {
      id: 'dev-1',
      protocol: 'modbus-tcp',
      enabled: true,
      pollIntervalMs: 1500,
      modbus: {
        host: '192.168.1.20', port: 502, unitId: 1,
        heartbeat: { tagId: 'MB.Heartbeat', timeoutMs: 3000 },
      },
    }
    const ads = switchDeviceProtocol(modbusWithHeartbeat, 'beckhoff-ads')
    expect(ads).toEqual({
      id: 'dev-1',
      protocol: 'beckhoff-ads',
      enabled: true,
      pollIntervalMs: 1500,
      ads: {
        amsNetId: '127.0.0.1.1.1',
        adsPort: 851,
        timeoutMs: 2000,
        readBatchSize: 250,
        excludeSystemVars: true,
      },
    })
    expect(ads).not.toHaveProperty('modbus')
    expect(ads).not.toHaveProperty('s7')

    const modbus = switchDeviceProtocol(ads, 'modbus-tcp')
    expect(modbus).not.toHaveProperty('ads')
    expect(modbus).toEqual({
      id: 'dev-1',
      protocol: 'modbus-tcp',
      enabled: true,
      pollIntervalMs: 1500,
      modbus: { host: '', port: 502, unitId: 1 },
    })
    for (const protocol of ['s7', 'simulator'] as const) {
      const switched: EditableDevice = switchDeviceProtocol(ads, protocol)
      expect(switched).not.toHaveProperty('ads')
    }
  })

  it('formats ADS endpoints with the optional target host', () => {
    const device = deviceDefaults('beckhoff-ads', 'ads-1')
    expect(formatDeviceEndpoint(device)).toBe('127.0.0.1.1.1:851')
    expect(formatDeviceEndpoint({
      ...device,
      ads: { ...device.ads, targetHost: '192.168.1.30' },
    })).toBe('127.0.0.1.1.1:851 (192.168.1.30)')
    expect(formatDeviceEndpoint({
      ...device,
      ads: { ...device.ads, amsNetId: 'local', adsPort: 852, targetHost: 'plc-host' },
    })).toBe('local:852 (plc-host)')
    expect(formatDeviceEndpoint({ id: 'ads-2', protocol: 'beckhoff-ads', enabled: false })).toBe('未填写 ADS 参数')
  })

  it('trims NEL and BOM around ADS endpoint fields', () => {
    const device = deviceDefaults('beckhoff-ads', 'ads-1')
    expect(formatDeviceEndpoint({
      ...device,
      ads: { ...device.ads, amsNetId: '\u0085local\u0085', targetHost: '\uFEFFplc-host\u0085' },
    })).toBe('local:851 (plc-host)')
    expect(formatDeviceEndpoint({
      ...device,
      ads: { ...device.ads, amsNetId: '\uFEFF\u0085', targetHost: '\u0085\uFEFF' },
    })).toBe('未填写 AMS NetID:851')
  })

  it('preserves an ADS-only address when a field patch removes another address family', () => {
    const adsOnly = {
      ...tempTag,
      dataType: 'float64' as const,
      initialValue: 1.5,
      address: {
        s7: { spec: 'DB1.DBD0' },
        ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' },
      },
    }
    const withoutS7 = applyTagPatch(adsOnly, { address: { s7: null } })
    expect(withoutS7.address?.s7).toBeUndefined()
    expect(withoutS7.address?.ads).toEqual({ symbolPath: 'GVL.Temp', rawType: 'LREAL' })
  })

  it('sets, replaces, preserves and deletes address.ads without disturbing S7 or Modbus', () => {
    const draft = applyTagPatch(tempTag, {
      address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL', sourceIndexGroup: 0 } },
    })
    expect(draft.address).toEqual({
      ...tempTag.address,
      ads: { symbolPath: 'GVL.Temp', rawType: 'REAL', sourceIndexGroup: 0 },
    })

    const updated = applyTagPatch(draft, {
      address: { ads: { symbolPath: 'GVL.Name', rawType: 'STRING(32)', stringLength: 32 } },
    })
    expect(updated.address?.ads).toEqual({ symbolPath: 'GVL.Name', rawType: 'STRING(32)', stringLength: 32 })
    expect(updated.address?.s7).toEqual(tempTag.address?.s7)
    expect(updated.address?.modbus).toEqual(tempTag.address?.modbus)

    const preserved = applyTagPatch(draft, { address: { modbus: { scale: 0.25 } } })
    expect(preserved.address?.ads).toEqual({ symbolPath: 'GVL.Temp', rawType: 'REAL', sourceIndexGroup: 0 })
    expect(preserved.address?.modbus?.scale).toBe(0.25)

    const removed = applyTagPatch(draft, { address: { ads: null } })
    expect(removed.address?.ads).toBeUndefined()
    expect(removed.address?.s7).toEqual(tempTag.address?.s7)
    expect(removed.address?.modbus).toEqual(tempTag.address?.modbus)

    const adsOnly = { ...doubleTag, address: { ads: { symbolPath: 'GEN.Speed', rawType: 'LREAL' } } }
    expect(applyTagPatch(adsOnly, { address: { ads: null } }).address).toBeUndefined()
    const created = applyTagPatch(doubleTag, { address: { ads: { symbolPath: 'GEN.Speed', rawType: 'LREAL' } } })
    expect(created.address).toEqual({ ads: { symbolPath: 'GEN.Speed', rawType: 'LREAL' } })
  })
})

describe('Phase 11 write policy draft fields', () => {
  const authorized = {
    ...tempTag,
    access: 'rw' as const,
    allowWrite: true,
    writeLimits: { min: 0, max: 80, step: 0.5 },
    interlocks: ['T02.PressureOk'],
  }

  it('deep merges allowWrite, writeLimits and interlocks and clears them with explicit null', () => {
    const patched = applyTagPatch(authorized, { writeLimits: { max: 100, step: null } })
    expect(patched.allowWrite).toBe(true)
    expect(patched.writeLimits).toEqual({ min: 0, max: 100 })
    expect(patched.interlocks).toEqual(['T02.PressureOk'])
    expect(authorized.writeLimits).toEqual({ min: 0, max: 80, step: 0.5 })
    expect(patched).not.toBe(authorized)

    const clearedLimits = applyTagPatch(patched, { writeLimits: { min: null, max: null } })
    expect(clearedLimits).not.toHaveProperty('writeLimits')

    const clearedAll = applyTagPatch(clearedLimits, {
      allowWrite: null,
      interlocks: null,
      writeLimits: { step: null },
    })
    expect(clearedAll).not.toHaveProperty('allowWrite')
    expect(clearedAll).not.toHaveProperty('interlocks')
    expect(clearedAll).not.toHaveProperty('writeLimits')
  })

  it('drops writeLimits when the patch removes its last remaining key and adds new ones cleanly', () => {
    const cleared = applyTagPatch({ ...doubleTag, writeLimits: { min: 0 } }, { writeLimits: { min: null } })
    expect(cleared).not.toHaveProperty('writeLimits')
    const added = applyTagPatch(doubleTag, { writeLimits: { min: 0, max: 50 } })
    expect(added.writeLimits).toEqual({ min: 0, max: 50 })
  })

  it('clears allowWrite when copying a tag so copies never inherit live write authorization', () => {
    const copy = copyTag(authorized, ' T02.TempCopy ')
    expect(copy.id).toBe('T02.TempCopy')
    expect(copy).not.toHaveProperty('allowWrite')
    expect(copy.writeLimits).toEqual({ min: 0, max: 80, step: 0.5 })
    expect(copy.interlocks).toEqual(['T02.PressureOk'])
    expect(authorized.allowWrite).toBe(true)
  })
})

describe('受控写入角色与许可条件草稿', () => {
  const restricted: EditableTag = {
    ...tempTag,
    access: 'rw',
    allowWrite: true,
    writeLimits: { min: 0, max: 100 },
    minWriteRole: 'admin',
    permissives: [' T02.Ok ', 'T02.A,B; C'],
    interlocks: [' T02.PressureOk '],
  }

  it('sets, preserves and clears minWriteRole and permissives without touching siblings', () => {
    const renamed = applyTagPatch(restricted, { name: '改名' })
    expect(renamed).toMatchObject({
      name: '改名',
      minWriteRole: 'admin',
      permissives: [' T02.Ok ', 'T02.A,B; C'],
      interlocks: [' T02.PressureOk '],
      writeLimits: { min: 0, max: 100 },
    })
    expect(renamed.permissives).not.toBe(restricted.permissives)
    expect(restricted.permissives).toEqual([' T02.Ok ', 'T02.A,B; C'])

    const updated = applyTagPatch(restricted, {
      minWriteRole: 'engineer',
      permissives: [' T02.Ok ', 'T02.New;Gate'],
    })
    expect(updated.minWriteRole).toBe('engineer')
    expect(updated.permissives).toEqual([' T02.Ok ', 'T02.New;Gate'])
    expect(updated.interlocks).toEqual([' T02.PressureOk '])
    expect(restricted.minWriteRole).toBe('admin')

    const cleared = applyTagPatch(updated, { minWriteRole: null, permissives: null })
    expect(cleared).not.toHaveProperty('minWriteRole')
    expect(cleared).not.toHaveProperty('permissives')
    expect(cleared.interlocks).toEqual([' T02.PressureOk '])
    expect(cleared.writeLimits).toEqual({ min: 0, max: 100 })
  })

  it('retains restricted role, permissives and exact IDs when copying, while new tags start without policy', () => {
    const copy = copyTag(restricted, ' T02.TempCopy ')
    expect(copy.id).toBe('T02.TempCopy')
    expect(copy.minWriteRole).toBe('admin')
    expect(copy.permissives).toEqual([' T02.Ok ', 'T02.A,B; C'])
    expect(copy.interlocks).toEqual([' T02.PressureOk '])
    expect(copy.writeLimits).toEqual({ min: 0, max: 100 })
    expect(copy).not.toHaveProperty('allowWrite')

    const created = createTag({ id: 'NEW.Ro', deviceId: 'sim-1' })
    expect(created.access).toBe('ro')
    expect(created).not.toHaveProperty('allowWrite')
    expect(created).not.toHaveProperty('writeLimits')
    expect(created).not.toHaveProperty('minWriteRole')
    expect(created).not.toHaveProperty('permissives')
    expect(created).not.toHaveProperty('interlocks')
  })

  it('serializes exact IDs and counts policy changes as draft modifications', () => {
    const base = catalogFromVersion(tagsVersion())
    const next = catalogFromVersion(tagsVersion())
    next.tags[0] = applyTagPatch(base.tags[0], {
      minWriteRole: 'engineer',
      permissives: [' T02.PressureOk '],
      interlocks: ['GEN.Speed,1'],
    })
    expect(diffCatalog(base, next).modifiedTags).toEqual([base.tags[0].id])
    expect(isCatalogDirty(next, base)).toBe(true)
    const saved = toTagsJson(next)
    expect(saved.tags[0]).toMatchObject({
      minWriteRole: 'engineer',
      permissives: [' T02.PressureOk '],
      interlocks: ['GEN.Speed,1'],
    })
    expect(JSON.stringify(saved)).toContain('" T02.PressureOk "')
    const restored = catalogFromVersion({ etag: '"x"', tags: { ...saved, values: {} } })
    expect(restored.tags[0]).toEqual(next.tags[0])
  })
})

describe('批量删除与数据源删除计划', () => {
  it('removes tags by exact raw id only', () => {
    const tags = [
      { ...tempTag, id: 'A' },
      { ...tempTag, id: ' A ' },
      { ...tempTag, id: 'a' },
    ] as EditableTag[]
    expect(removeTags(tags, ['A']).map((tag) => tag.id)).toEqual([' A ', 'a'])
    expect(removeTags(tags, [' A ', 'a']).map((tag) => tag.id)).toEqual(['A'])
    expect(removeTags(tags, []).map((tag) => tag.id)).toEqual(['A', ' A ', 'a'])
    expect(tags).toHaveLength(3)
  })

  it('plans device deletion from the saved base and draft without mutating either', () => {
    const base = catalogFromVersion(tagsVersion())
    base.tags.push(
      { ...tempTag, id: 'MB.Deleted', name: '草稿已删', deviceId: 'meter-mb-1' },
      { ...tempTag, id: 'MB.Keep', name: '仍在草稿', deviceId: 'meter-mb-1' },
      { ...tempTag, id: 'MB.Rebound', name: '未保存改绑', deviceId: 'meter-mb-1' },
    )
    const draft = structuredClone(base)
    draft.tags = draft.tags
      .filter((tag) => tag.id !== 'MB.Deleted')
      .map((tag) => tag.id === 'MB.Rebound' ? { ...tag, deviceId: 'sim-1' } : tag)
    const plan = planDeviceDelete(base, draft, 'meter-mb-1')
    expect(plan.removedTagIds).toEqual(['MB.Deleted'])
    expect(plan.draftTagIds).toEqual(['MB.Keep'])
    expect(plan.reboundTagIds).toEqual(['MB.Rebound'])

    const candidate = deleteDeviceCandidate(base, 'meter-mb-1', plan.removedTagIds)
    expect(candidate.devices.map((device) => device.id)).toEqual(['sim-1', 'plc-s7-1'])
    expect(candidate.tags.some((tag) => tag.id === 'MB.Deleted')).toBe(false)
    expect(candidate.tags.find((tag) => tag.id === 'MB.Keep')).toEqual(base.tags.find((tag) => tag.id === 'MB.Keep'))
    expect(candidate.tags.find((tag) => tag.id === 'MB.Rebound')).toEqual(base.tags.find((tag) => tag.id === 'MB.Rebound'))
    expect(base.devices.some((device) => device.id === 'meter-mb-1')).toBe(true)
    expect(base.tags.some((tag) => tag.id === 'MB.Deleted')).toBe(true)
  })

  it('only removes explicitly deleted tags that belong to the target device', () => {
    const base = catalogFromVersion(tagsVersion())
    base.tags.push(
      { ...tempTag, id: 'MB.Deleted', deviceId: 'meter-mb-1' },
      { ...tempTag, id: 'OTHER.Deleted', deviceId: 'sim-1' },
    )
    const candidate = deleteDeviceCandidate(base, 'meter-mb-1', ['MB.Deleted', 'OTHER.Deleted'])
    expect(candidate.devices.map((device) => device.id)).toEqual(['sim-1', 'plc-s7-1'])
    expect(candidate.tags.some((tag) => tag.id === 'MB.Deleted')).toBe(false)
    expect(candidate.tags.some((tag) => tag.id === 'OTHER.Deleted')).toBe(true)
  })

  it('reports draft-added tags on the target device and allows an empty device plan', () => {
    const base = catalogFromVersion(tagsVersion())
    const draft = structuredClone(base)
    draft.tags.push({ ...tempTag, id: 'MB.NewDraft', deviceId: 'meter-mb-1' })
    expect(planDeviceDelete(base, draft, 'meter-mb-1')).toEqual({
      removedTagIds: [], draftTagIds: ['MB.NewDraft'], reboundTagIds: [],
    })
    expect(planDeviceDelete(base, base, 'plc-s7-1')).toEqual({
      removedTagIds: [], draftTagIds: [], reboundTagIds: [],
    })
  })
})
