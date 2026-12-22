import { describe, expect, it } from 'vitest'
import type { EditableDevice, EditableTag } from './tagDraft'
import { applyTagPatch, switchDeviceProtocol, toTagsJson } from './tagDraft'
import {
  deviceFormFromDevice, deviceFormWithProtocol, formHasChanges, formInterlocks, hasLiveWritePolicy, newDeviceForm,
  parseAdsTestRequest, parseDeviceForm, parseInterlockIds, patchFromForm, tagFormFromTag, validateWritePolicy,
} from './tagForm'
import { boolTag, doubleTag, modbusDevice, tempTag } from './tagFixtures'

describe('tag detail form preserves original data until explicitly applied', () => {
  it('produces an empty patch when the form is only opened', () => {
    for (const tag of [tempTag, boolTag, doubleTag]) {
      const form = tagFormFromTag(tag)
      const result = patchFromForm(form, tag)
      expect(result.errors).toEqual([])
      expect(result.patch).toEqual({})
    }
  })

  it('changing only the name leaves all nested optional fields untouched', () => {
    const form = { ...tagFormFromTag(tempTag), name: 'T02 油温（改名）' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch).toEqual({ name: 'T02 油温（改名）' })
    expect(applyTagPatch(tempTag, result.patch)).toEqual({ ...tempTag, name: 'T02 油温（改名）' })
  })

  it('checks alarm order only when both limits are set, including explicit zero', () => {
    const tag = { ...tempTag, alarm: { enabled: true, h: 80, l: -10 } }
    const form = tagFormFromTag(tag)
    const result = patchFromForm(form, tag)
    expect(result.patch).toEqual({})
    expect(result.warnings.join(' ')).not.toContain('阈值顺序')

    const zero = patchFromForm({ ...form, alarmHh: '0', alarmLl: '0' }, tag)
    expect(zero.patch.alarm).toEqual({ hh: 0, ll: 0 })
    expect(zero.warnings.join(' ')).toContain('高高限低于高限')
    expect(zero.warnings.join(' ')).toContain('低限低于低低限')
  })

  it('does not rewrite the original tag when a field is edited locally', () => {
    const form = { ...tagFormFromTag(tempTag), modbusScale: '0.01' }
    patchFromForm(form, tempTag)
    expect(tempTag.address?.modbus?.scale).toBe(0.1)
  })

  it('keeps the S7 address when the Modbus area is left empty', () => {
    const form = { ...tagFormFromTag(tempTag), modbusArea: '' as const }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address).toEqual({ modbus: null })
    expect(applyTagPatch(tempTag, result.patch).address?.s7?.spec).toBe('DB1.DBW6')
  })
})

describe('Modbus offset input', () => {
  it('stores explicit hexadecimal zero-based offsets as numbers', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '0x8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors).toEqual([])
    expect(result.patch.address?.modbus?.offset).toBe(32768)
    expect(result.warnings.join('\n')).toContain('32768')
    expect(applyTagPatch(tempTag, result.patch).address?.modbus).toMatchObject({
      area: 'inputRegister',
      offset: 32768,
      byteOrder: 'ABCD',
      scale: 0.1,
      bias: 0,
    })
  })

  it('accepts 16#8000 and shows the decimal result in warnings', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '16#8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors).toEqual([])
    expect(result.patch.address?.modbus?.offset).toBe(32768)
    expect(result.warnings.join('\n')).toContain('零基偏移')
  })

  it('rejects malformed hexadecimal and does not invent a value', () => {
    const form = { ...tagFormFromTag(tempTag), modbusOffset: '0xZZ' }
    const result = patchFromForm(form, tempTag)
    expect(result.errors.some((issue) => issue.field === 'modbusOffset')).toBe(true)
    expect(result.patch.address?.modbus?.offset).toBeUndefined()
  })

  it('requires an explicit area before an offset can be applied', () => {
    const form = { ...tagFormFromTag(tempTag), modbusArea: '' as const, modbusOffset: '0x8000' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address).toEqual({ modbus: null })
    expect(result.patch.address?.modbus).toBeNull()
  })
})

describe('register raw type', () => {
  it('sets and clears rawType without touching other Modbus or S7 fields', () => {
    const setForm = { ...tagFormFromTag(tempTag), modbusRawType: 'uint16' as const }
    const set = patchFromForm(setForm, tempTag, modbusDevice)
    expect(set.errors).toEqual([])
    expect(set.patch.address?.modbus).toEqual({ rawType: 'uint16' })
    const applied = applyTagPatch(tempTag, set.patch)
    expect(applied.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 410, byteOrder: 'ABCD', scale: 0.1, bias: 0, rawType: 'uint16',
    })
    expect(applied.address?.s7?.spec).toBe('DB1.DBW6')

    const cleared = patchFromForm({ ...tagFormFromTag(applied), modbusRawType: '' }, applied, modbusDevice)
    expect(cleared.patch.address?.modbus).toEqual({ rawType: null })
    expect(applyTagPatch(applied, cleared.patch).address?.modbus?.rawType).toBeUndefined()
  })

  it('opening a legacy tag and changing only the name never adds rawType or a byte order', () => {
    const form = { ...tagFormFromTag(tempTag), name: 'T02 油温（改名）' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch).toEqual({ name: 'T02 油温（改名）' })
    const applied = applyTagPatch(tempTag, result.patch)
    expect(applied.address?.modbus?.rawType).toBeUndefined()
    expect(applied.address?.modbus?.byteOrder).toBe('ABCD')
  })

  it('allows clearing a previously stored byte order without resurrecting it', () => {
    const form = { ...tagFormFromTag(tempTag), modbusByteOrder: '' as const }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.address?.modbus).toEqual({ byteOrder: null })
    expect(applyTagPatch(tempTag, result.patch).address?.modbus?.byteOrder).toBeUndefined()
  })

  it('blocks a rawType in a bit area and offers a clear path', () => {
    const coilWithRawType = {
      ...boolTag,
      address: { modbus: { area: 'coil' as const, offset: 33, rawType: 'uint16' as const } },
    }
    const form = tagFormFromTag(coilWithRawType)
    const blocked = patchFromForm(form, coilWithRawType)
    expect(blocked.errors).toContainEqual(expect.objectContaining({
      field: 'modbusRawType',
      message: expect.stringContaining('数字量区'),
    }))
    const cleared = patchFromForm({ ...form, modbusRawType: '' }, coilWithRawType)
    expect(cleared.errors).toEqual([])
    expect(cleared.patch.address?.modbus).toEqual({ rawType: null })
  })

  it('blocks non-bool types in a bit area with a clear reason', () => {
    const floatCoil = {
      ...tempTag,
      address: { modbus: { area: 'coil' as const, offset: 1 } },
    }
    const result = patchFromForm(tagFormFromTag(floatCoil), floatCoil)
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'dataType',
      message: expect.stringContaining('数字量区只接受 bool'),
    }))
  })

  it('warns about a bool in a register area but does not block saving', () => {
    const boolRegister = {
      ...boolTag,
      address: { modbus: { area: 'holdingRegister' as const, offset: 1, rawType: 'uint16' as const, byteOrder: 'ABCD' as const } },
    }
    const result = patchFromForm(tagFormFromTag(boolRegister), boolRegister, modbusDevice)
    expect(result.errors).toEqual([])
    expect(result.warnings.join('')).toContain('寄存器区不能直接把 bool')
  })

  it('warns when a two-register value has no confirmed byte order', () => {
    const noOrder = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'float32' as const } },
    }
    const result = patchFromForm(tagFormFromTag(noOrder), noOrder, modbusDevice)
    expect(result.errors).toEqual([])
    expect(result.warnings.join('')).toContain('字节顺序')
    expect(result.patch.address).toBeUndefined()
  })

  it('blocks a 32-bit value that crosses the last address 65535', () => {
    const over = {
      ...tempTag,
      address: { modbus: { area: 'inputRegister' as const, offset: 65535, rawType: 'uint32' as const, byteOrder: 'ABCD' as const } },
    }
    const result = patchFromForm(tagFormFromTag(over), over, modbusDevice)
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'modbusOffset',
      message: expect.stringContaining('65535'),
    }))
  })

  it('changing only the unit does not change scale, but explains the integer conversion', () => {
    const integerSource = {
      ...tempTag,
      unit: '℃',
      address: { modbus: { area: 'inputRegister' as const, offset: 410, rawType: 'uint16' as const, byteOrder: 'ABCD' as const, scale: 1, bias: 0 } },
    }
    const form = { ...tagFormFromTag(integerSource), unit: 'K' }
    const result = patchFromForm(form, integerSource, modbusDevice)
    expect(result.patch).toEqual({ unit: 'K' })
    expect(result.warnings.join('')).toContain('624')
    expect(applyTagPatch(integerSource, result.patch).address?.modbus?.scale).toBe(1)
  })
})

describe('initial value empty, zero and false stay distinct', () => {
  it('saves zero as a numeric value, not as cleared', () => {
    const form = { ...tagFormFromTag(tempTag), initialValue: '0' }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.initialValue).toBe(0)
  })

  it('saves false for a bool and keeps false distinct from cleared', () => {
    const falseForm = { ...tagFormFromTag(boolTag), initialValue: 'false' }
    expect(patchFromForm(falseForm, boolTag).patch.initialValue).toBe(false)
    const clearedForm = { ...tagFormFromTag(boolTag), initialValue: '', initialValueCleared: true }
    expect(patchFromForm(clearedForm, boolTag).patch.initialValue).toBeNull()
  })

  it('clears an existing numeric initial value explicitly', () => {
    const form = { ...tagFormFromTag(tempTag), initialValue: '', initialValueCleared: true }
    expect(patchFromForm(form, tempTag).patch.initialValue).toBeNull()
  })
})

describe('alarm and history edits', () => {
  it('disables alarm without deleting thresholds already stored', () => {
    const form = { ...tagFormFromTag(tempTag), alarmEnabled: false }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.alarm).toEqual({ enabled: false })
    const next = applyTagPatch(tempTag, result.patch)
    expect(next.alarm).toEqual({ ...tempTag.alarm, enabled: false })
  })

  it('removes the alarm block only through the explicit remove action', () => {
    const form = { ...tagFormFromTag(tempTag), alarmConfigured: false }
    const result = patchFromForm(form, tempTag)
    expect(result.patch.alarm).toBeNull()
    expect(applyTagPatch(tempTag, result.patch).alarm).toBeUndefined()
  })

  it('requires an interval when history is enabled in interval mode', () => {
    const form = {
      ...tagFormFromTag(doubleTag),
      historyMode: 'interval' as const,
      historyIntervalSec: '',
    }
    const result = patchFromForm(form, doubleTag)
    expect(result.errors.some((issue) => issue.field === 'history.interval')).toBe(true)
  })

  it('keeps existing history mode and interval when disabling', () => {
    const form = { ...tagFormFromTag(doubleTag), historyEnabled: false }
    const result = patchFromForm(form, doubleTag)
    expect(result.patch.history?.enabled).toBe(false)
    expect(applyTagPatch(doubleTag, result.patch).history?.intervalSec).toBe(10)
    expect(applyTagPatch(doubleTag, result.patch).history?.mode).toBe('interval')
  })
})

describe('device heartbeat form', () => {
  const heartbeatDevice: EditableDevice = {
    id: 'meter-mb-1',
    protocol: 'modbus-tcp',
    enabled: true,
    pollIntervalMs: 1000,
    modbus: {
      host: '192.168.1.20',
      port: 502,
      unitId: 1,
      heartbeat: { tagId: 'MB.Heartbeat', timeoutMs: 3000 },
    },
  }

  it('round-trips heartbeat settings and leaves legacy devices without extra JSON fields', () => {
    const form = deviceFormFromDevice(heartbeatDevice)
    expect(form.heartbeatTagId).toBe('MB.Heartbeat')
    expect(form.heartbeatTimeoutMs).toBe('3000')
    const parsed = parseDeviceForm(form, heartbeatDevice.id)
    expect(parsed.errors).toEqual([])
    expect(parsed.device?.modbus?.heartbeat).toEqual({ tagId: 'MB.Heartbeat', timeoutMs: 3000 })

    const legacy = deviceFormFromDevice(modbusDevice)
    expect(legacy.heartbeatTagId).toBe('')
    expect(legacy.heartbeatTimeoutMs).toBe('')
    const legacyParsed = parseDeviceForm(legacy, modbusDevice.id)
    expect(legacyParsed.errors).toEqual([])
    expect(legacyParsed.device?.modbus).not.toHaveProperty('heartbeat')
    const json = toTagsJson({ schemaVersion: '1.0', devices: [legacyParsed.device!], tags: [] })
    const saved = json.devices[0]
    expect(saved.protocol).toBe('modbus-tcp')
    if (saved.protocol === 'modbus-tcp') {
      expect(saved.modbus).toEqual({ host: '192.168.1.20', port: 502, unitId: 1 })
    }
    expect(JSON.stringify(json)).not.toContain('heartbeat')

    const fresh = newDeviceForm('modbus-tcp', 'new-device')
    expect(fresh.heartbeatTagId).toBe('')
    expect(fresh.heartbeatTimeoutMs).toBe('')
  })

  it('reports Chinese errors for partial or invalid heartbeat settings and clears both fields cleanly', () => {
    const base = deviceFormFromDevice(modbusDevice)
    const onlyTimeout = parseDeviceForm({ ...base, heartbeatTimeoutMs: '3000' }, modbusDevice.id)
    expect(onlyTimeout.device).toBeNull()
    expect(onlyTimeout.errors).toContainEqual(expect.objectContaining({
      field: 'device.heartbeatTagId',
      message: expect.stringContaining('未选择 PLC 心跳变量'),
    }))

    const onlyTag = parseDeviceForm({ ...base, heartbeatTagId: 'MB.Heartbeat' }, modbusDevice.id)
    expect(onlyTag.device).toBeNull()
    expect(onlyTag.errors).toContainEqual(expect.objectContaining({
      field: 'device.heartbeatTimeoutMs',
      message: expect.stringContaining('500–300000'),
    }))

    for (const [raw, message] of [
      ['499', '500–300000'],
      ['300001', '500–300000'],
      ['3000.5', '整数'],
      ['abc', '有效数字'],
    ] as const) {
      const result = parseDeviceForm(
        { ...base, heartbeatTagId: 'MB.Heartbeat', heartbeatTimeoutMs: raw },
        modbusDevice.id,
      )
      expect(result.device).toBeNull()
      expect(result.errors).toContainEqual(expect.objectContaining({
        field: 'device.heartbeatTimeoutMs',
        message: expect.stringContaining(message),
      }))
    }

    for (const raw of ['500', '300000']) {
      const result = parseDeviceForm(
        { ...base, heartbeatTagId: ' MB.Heartbeat ', heartbeatTimeoutMs: raw },
        modbusDevice.id,
      )
      expect(result.errors).toEqual([])
      expect(result.device?.modbus?.heartbeat).toEqual({ tagId: ' MB.Heartbeat ', timeoutMs: Number(raw) })
    }

    for (const blankTagId of ['   ', '\t\u3000', '\u0085', '\uFEFF']) {
      const blankTag = parseDeviceForm(
        { ...base, heartbeatTagId: blankTagId, heartbeatTimeoutMs: '3000' },
        modbusDevice.id,
      )
      expect(blankTag.device).toBeNull()
      expect(blankTag.errors).toContainEqual(expect.objectContaining({
        field: 'device.heartbeatTagId',
        message: expect.stringContaining('未选择 PLC 心跳变量'),
      }))

      const blankOnly = parseDeviceForm({ ...base, heartbeatTagId: blankTagId, heartbeatTimeoutMs: '' }, modbusDevice.id)
      expect(blankOnly.errors).toEqual([])
      expect(blankOnly.device?.modbus).not.toHaveProperty('heartbeat')
    }

    const cleared = parseDeviceForm({ ...base, heartbeatTagId: '', heartbeatTimeoutMs: '' }, modbusDevice.id)
    expect(cleared.errors).toEqual([])
    expect(cleared.device?.modbus).not.toHaveProperty('heartbeat')
  })

  it('supports heartbeat on Modbus RTU devices', () => {
    const rtu: EditableDevice = {
      id: 'rtu-1',
      protocol: 'modbus-rtu',
      enabled: true,
      pollIntervalMs: 1000,
      modbus: { serialPort: 'COM1', baudRate: 9600, unitId: 1, dataBits: 8, parity: 'none', stopBits: 1 },
    }
    const form = { ...deviceFormFromDevice(rtu), heartbeatTagId: 'RTU.Heartbeat', heartbeatTimeoutMs: '1500' }
    const parsed = parseDeviceForm(form, rtu.id)
    expect(parsed.errors).toEqual([])
    expect(parsed.device?.modbus?.heartbeat).toEqual({ tagId: 'RTU.Heartbeat', timeoutMs: 1500 })
  })

  it('clears heartbeat when switching to a non-Modbus protocol and preserves it between Modbus variants', () => {
    const form = deviceFormFromDevice(heartbeatDevice)
    const s7Form = {
      ...deviceFormWithProtocol(form, 's7'),
      s7cpu: 'S71500',
      s7host: '192.168.1.10',
      s7rack: '0',
      s7slot: '1',
    }
    expect(s7Form.heartbeatTagId).toBe('')
    expect(s7Form.heartbeatTimeoutMs).toBe('')
    const s7Parsed = parseDeviceForm(s7Form, heartbeatDevice.id)
    expect(s7Parsed.errors).toEqual([])
    expect(s7Parsed.device?.protocol).toBe('s7')
    expect(s7Parsed.device).not.toHaveProperty('modbus')

    const simulator = switchDeviceProtocol(heartbeatDevice, 'simulator')
    expect(simulator).not.toHaveProperty('modbus')

    const rtuForm = deviceFormWithProtocol(form, 'modbus-rtu')
    expect(rtuForm.heartbeatTagId).toBe('MB.Heartbeat')
    expect(rtuForm.heartbeatTimeoutMs).toBe('3000')
    expect(switchDeviceProtocol(heartbeatDevice, 'modbus-rtu').modbus?.heartbeat).toEqual({
      tagId: 'MB.Heartbeat',
      timeoutMs: 3000,
    })
  })
})

describe('Beckhoff ADS device form', () => {
  const adsDevice: EditableDevice = {
    id: 'ads-plc-1',
    protocol: 'beckhoff-ads',
    enabled: true,
    pollIntervalMs: 500,
    ads: {
      amsNetId: '127.0.0.1.1.1',
      adsPort: 851,
      targetHost: '192.168.1.30',
      timeoutMs: 2000,
      readBatchSize: 250,
      excludeSystemVars: true,
    },
  }

  it('round-trips ADS parameters and fills 851 / 2000 / 250 / hidden-system defaults', () => {
    const fresh = newDeviceForm('beckhoff-ads', 'ads-new')
    expect(fresh).toMatchObject({
      protocol: 'beckhoff-ads',
      adsAmsNetId: '127.0.0.1.1.1',
      adsPort: '851',
      adsTargetHost: '',
      adsTimeoutMs: '2000',
      adsReadBatchSize: '250',
      adsExcludeSystemVars: true,
    })
    const created = parseDeviceForm(fresh, 'ads-new')
    expect(created.errors).toEqual([])
    expect(created.device).toEqual({
      id: 'ads-new',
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

    const existingForm = deviceFormFromDevice(adsDevice)
    expect(existingForm).toMatchObject({
      adsAmsNetId: '127.0.0.1.1.1',
      adsPort: '851',
      adsTargetHost: '192.168.1.30',
      adsTimeoutMs: '2000',
      adsReadBatchSize: '250',
      adsExcludeSystemVars: true,
    })
    const roundTrip = parseDeviceForm(existingForm, adsDevice.id)
    expect(roundTrip.errors).toEqual([])
    expect(roundTrip.device).toEqual(adsDevice)
    expect(switchDeviceProtocol(adsDevice, 'modbus-tcp')).not.toHaveProperty('ads')

    const switched = deviceFormWithProtocol(deviceFormFromDevice(modbusDevice), 'beckhoff-ads')
    expect(switched.adsAmsNetId).toBe('127.0.0.1.1.1')
    expect(switched.adsPort).toBe('851')
    expect(switched.adsExcludeSystemVars).toBe(true)
    const back = deviceFormWithProtocol(switched, 'modbus-tcp')
    expect(back.adsAmsNetId).toBe('')
    expect(back.adsPort).toBe('')
    expect(back.adsExcludeSystemVars).toBe(true)
  })

  it('validates AMS NetID, port, timeout and batch size consistently with the schema', () => {
    const base = deviceFormFromDevice(adsDevice)
    for (const adsAmsNetId of [
      '', '   ', 'LOCAL', '127.0.0.1.1', '127.0.0.1.1.1.1', '256.0.0.1.1.1', '01.0.0.1.1.1',
      '0.0.0.0.0.0', '255.255.255.255.255.255',
    ]) {
      const result = parseDeviceForm({ ...base, adsAmsNetId }, adsDevice.id)
      expect(result.device).toBeNull()
      expect(result.errors).toContainEqual(expect.objectContaining({ field: 'device.adsAmsNetId' }))
    }
    expect(parseDeviceForm({ ...base, adsAmsNetId: '0.0.0.0.0.0' }, adsDevice.id).errors)
      .toContainEqual(expect.objectContaining({
        field: 'device.adsAmsNetId',
        message: expect.stringContaining('空 NetID'),
      }))
    expect(parseDeviceForm({ ...base, adsAmsNetId: '255.255.255.255.255.255' }, adsDevice.id).errors)
      .toContainEqual(expect.objectContaining({
        field: 'device.adsAmsNetId',
        message: expect.stringContaining('广播 NetID'),
      }))
    for (const adsAmsNetId of [
      'local', '127.0.0.1.1.1', '192.168.1.30.1.1', '1.0.0.0.0.1', ' 127.0.0.1.1.1 ',
    ]) {
      const result = parseDeviceForm({ ...base, adsAmsNetId }, adsDevice.id)
      expect(result.errors).toEqual([])
    }
    expect(parseDeviceForm({ ...base, adsAmsNetId: ' 127.0.0.1.1.1 ' }, adsDevice.id).device?.ads?.amsNetId)
      .toBe('127.0.0.1.1.1')

    for (const adsPort of ['0', '65536', '1.5', 'abc']) {
      const result = parseDeviceForm({ ...base, adsPort }, adsDevice.id)
      expect(result.device).toBeNull()
      expect(result.errors).toContainEqual(expect.objectContaining({ field: 'device.adsPort' }))
    }
    for (const adsPort of ['1', '65535']) {
      expect(parseDeviceForm({ ...base, adsPort }, adsDevice.id).errors).toEqual([])
    }
    expect(parseDeviceForm({ ...base, adsPort: '' }, adsDevice.id).device?.ads?.adsPort).toBe(851)

    for (const adsTimeoutMs of ['199', '30001', '2000.5', 'abc']) {
      const result = parseDeviceForm({ ...base, adsTimeoutMs }, adsDevice.id)
      expect(result.device).toBeNull()
      expect(result.errors).toContainEqual(expect.objectContaining({ field: 'device.adsTimeoutMs' }))
    }
    for (const adsTimeoutMs of ['200', '30000']) {
      expect(parseDeviceForm({ ...base, adsTimeoutMs }, adsDevice.id).errors).toEqual([])
    }
    const noTimeout = parseDeviceForm({ ...base, adsTimeoutMs: '' }, adsDevice.id)
    expect(noTimeout.errors).toEqual([])
    expect(noTimeout.device?.ads).not.toHaveProperty('timeoutMs')

    for (const adsReadBatchSize of ['0', '1001', '2.5', 'abc']) {
      const result = parseDeviceForm({ ...base, adsReadBatchSize }, adsDevice.id)
      expect(result.device).toBeNull()
      expect(result.errors).toContainEqual({
        field: 'device.adsReadBatchSize', message: '每批变量数应为 1 到 1000 之间的整数。',
      })
    }
    for (const adsReadBatchSize of ['1', '1000']) {
      expect(parseDeviceForm({ ...base, adsReadBatchSize }, adsDevice.id).errors).toEqual([])
    }
    const noBatch = parseDeviceForm({ ...base, adsReadBatchSize: '' }, adsDevice.id)
    expect(noBatch.errors).toEqual([])
    expect(noBatch.device?.ads).not.toHaveProperty('readBatchSize')

    const blankHost = parseDeviceForm({ ...base, adsTargetHost: '   ' }, adsDevice.id)
    expect(blankHost.errors).toEqual([])
    expect(blankHost.device?.ads).not.toHaveProperty('targetHost')
    const spacedHost = parseDeviceForm({ ...base, adsTargetHost: ' plc-host ', adsExcludeSystemVars: false }, adsDevice.id)
    expect(spacedHost.errors).toEqual([])
    expect(spacedHost.device?.ads).toMatchObject({ targetHost: 'plc-host', excludeSystemVars: false })
  })

  it('builds ADS test requests only after net id, port and timeout validation passes', () => {
    const base = deviceFormFromDevice(adsDevice)
    expect(parseAdsTestRequest({ ...base, adsAmsNetId: 'local', adsPort: '852', adsTimeoutMs: '' }))
      .toEqual({ request: { amsNetId: 'local', adsPort: 852 }, errors: [] })
    expect(parseAdsTestRequest({ ...base, adsPort: '', adsTimeoutMs: '1500' }))
      .toEqual({ request: { amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 1500 }, errors: [] })

    const invalid = parseAdsTestRequest({ ...base, adsAmsNetId: 'bad', adsPort: '0', adsTimeoutMs: '100' })
    expect(invalid.request).toBeNull()
    expect(invalid.errors.map((issue) => issue.field)).toEqual([
      'device.adsAmsNetId', 'device.adsPort', 'device.adsTimeoutMs',
    ])
    for (const adsAmsNetId of ['0.0.0.0.0.0', '255.255.255.255.255.255']) {
      const reserved = parseAdsTestRequest({ ...base, adsAmsNetId })
      expect(reserved.request).toBeNull()
      expect(reserved.errors).toEqual([expect.objectContaining({
        field: 'device.adsAmsNetId',
        message: expect.stringMatching(adsAmsNetId === '0.0.0.0.0.0' ? /空 NetID/ : /广播 NetID/),
      })])
    }
  })
})

describe('Beckhoff ADS tag address form', () => {
  const adsDevice: EditableDevice = {
    id: 'ads-plc-1',
    protocol: 'beckhoff-ads',
    enabled: true,
    pollIntervalMs: 1000,
    ads: { amsNetId: 'local', adsPort: 851 },
  }
  const adsTag: EditableTag = {
    id: 'ADS.Temp',
    name: 'ADS 温度',
    dataType: 'float64',
    access: 'ro',
    deviceId: 'ads-plc-1',
    initialValue: 12.5,
    address: { ads: { symbolPath: 'GVL.Temperature', rawType: 'LREAL' } },
  }

  it('round-trips an untouched ADS tag without inventing a patch', () => {
    const result = patchFromForm(tagFormFromTag(adsTag), adsTag, adsDevice)
    expect(result.errors).toEqual([])
    expect(result.patch).toEqual({})
  })

  it('adds address.ads to an unaddressed ADS signal and preserves it when editing other fields', () => {
    const blank: EditableTag = { ...adsTag, address: undefined }
    const blankForm = tagFormFromTag(blank)
    const missing = patchFromForm(blankForm, blank, adsDevice)
    expect(missing.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'adsSymbolPath' }),
      expect.objectContaining({ field: 'adsRawType' }),
    ]))

    const filled = patchFromForm(
      { ...blankForm, adsSymbolPath: 'GVL.Pressure', adsRawType: 'LREAL' },
      blank,
      adsDevice,
    )
    expect(filled.errors).toEqual([])
    expect(filled.patch).toEqual({ address: { ads: { symbolPath: 'GVL.Pressure', rawType: 'LREAL' } } })

    const withAdsAndS7: EditableTag = {
      ...tempTag,
      address: {
        s7: { spec: 'DB1.DBW6' },
        ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' },
      },
    }
    const s7Result = patchFromForm(
      { ...tagFormFromTag(withAdsAndS7), s7: 'DB1.DBW8' },
      withAdsAndS7,
      modbusDevice,
    )
    expect(s7Result.errors).toEqual([])
    expect(s7Result.patch).toEqual({ address: { s7: { spec: 'DB1.DBW8' } } })
    expect(applyTagPatch(withAdsAndS7, s7Result.patch).address?.ads)
      .toEqual({ symbolPath: 'GVL.Temp', rawType: 'REAL' })
  })

  it('edits symbolPath, rawType, stringLength and diagnostic indexes without changing siblings', () => {
    const form = {
      ...tagFormFromTag(adsTag),
      adsSymbolPath: ' GVL.Pressure ',
      adsSourceIndexGroup: '4040',
      adsSourceIndexOffset: '16',
    }
    const result = patchFromForm(form, adsTag, adsDevice)
    expect(result.errors).toEqual([])
    expect(result.patch).toEqual({
      address: {
        ads: {
          symbolPath: 'GVL.Pressure',
          rawType: 'LREAL',
          sourceIndexGroup: 4040,
          sourceIndexOffset: 16,
        },
      },
    })
    const applied = applyTagPatch(adsTag, result.patch)
    expect(applied.address?.ads).toEqual({
      symbolPath: 'GVL.Pressure',
      rawType: 'LREAL',
      sourceIndexGroup: 4040,
      sourceIndexOffset: 16,
    })
  })

  it('requires non-blank symbolPath and validates rawType mapping against dataType without forcing LINT/ULINT/LWORD', () => {
    for (const adsSymbolPath of ['', '   ', '\u0085\uFEFF']) {
      const result = patchFromForm({ ...tagFormFromTag(adsTag), adsSymbolPath }, adsTag, adsDevice)
      expect(result.errors).toContainEqual(expect.objectContaining({ field: 'adsSymbolPath' }))
    }

    const mismatch = patchFromForm({ ...tagFormFromTag(adsTag), adsRawType: 'REAL' }, adsTag, adsDevice)
    expect(mismatch.errors).toContainEqual(expect.objectContaining({
      field: 'adsRawType',
      message: expect.stringMatching(/REAL.*\bfloat\b.*\bdouble\b/),
    }))
    expect(mismatch.patch.address?.ads).toBeUndefined()

    const fixedType = patchFromForm(
      { ...tagFormFromTag(adsTag), dataType: 'float32', adsRawType: 'REAL' },
      adsTag,
      adsDevice,
    )
    expect(fixedType.errors).toEqual([])
    expect(fixedType.patch).toEqual({
      dataType: 'float32',
      address: { ads: { symbolPath: 'GVL.Temperature', rawType: 'REAL' } },
    })

    for (const rawType of ['LINT', 'ULINT', 'LWORD']) {
      const result = patchFromForm(
        { ...tagFormFromTag(adsTag), adsRawType: rawType, adsSymbolPath: 'GVL.Big' },
        adsTag,
        adsDevice,
      )
      expect(result.errors).toContainEqual(expect.objectContaining({
        field: 'adsRawType',
        message: expect.stringMatching(/53 位|安全整数|精度/),
      }))
      expect(result.patch.address?.ads).toBeUndefined()
    }
  })

  it('checks STRING lengths and removes address.ads only when explicitly emptied', () => {
    const stringTag: EditableTag = {
      ...adsTag,
      dataType: 'string',
      initialValue: null,
      address: { ads: { symbolPath: 'GVL.Name', rawType: 'STRING', stringLength: 64 } },
    }
    expect(patchFromForm(tagFormFromTag(stringTag), stringTag, adsDevice)).toMatchObject({ patch: {}, errors: [] })

    const explicit = patchFromForm(
      { ...tagFormFromTag(stringTag), adsRawType: 'STRING(32)', adsStringLength: '32' },
      stringTag,
      adsDevice,
    )
    expect(explicit.errors).toEqual([])
    expect(explicit.patch.address?.ads).toEqual({ symbolPath: 'GVL.Name', rawType: 'STRING(32)', stringLength: 32 })

    const conflict = patchFromForm(
      { ...tagFormFromTag(stringTag), adsRawType: 'STRING(64)', adsStringLength: '32' },
      stringTag,
      adsDevice,
    )
    expect(conflict.errors).toContainEqual(expect.objectContaining({
      field: 'adsStringLength',
      message: expect.stringMatching(/32.*64|64.*32/),
    }))

    const numeric = patchFromForm(
      { ...tagFormFromTag(adsTag), adsStringLength: '8' },
      adsTag,
      adsDevice,
    )
    expect(numeric.errors).toContainEqual(expect.objectContaining({
      field: 'adsStringLength',
      message: expect.stringContaining('仅可用于 STRING'),
    }))

    for (const [field, value] of [
      ['adsStringLength', '0'],
      ['adsSourceIndexGroup', '-1'],
      ['adsSourceIndexGroup', '4294967296'],
      ['adsSourceIndexOffset', '1.5'],
    ] as const) {
      const result = patchFromForm({ ...tagFormFromTag(adsTag), [field]: value }, adsTag, adsDevice)
      expect(result.errors).toContainEqual(expect.objectContaining({ field }))
    }

    const removable: EditableTag = { ...doubleTag, address: { ads: { symbolPath: 'GVL.Speed', rawType: 'LREAL' } } }
    const removed = patchFromForm(
      { ...tagFormFromTag(removable), adsSymbolPath: '', adsRawType: '', adsStringLength: '', adsSourceIndexGroup: '', adsSourceIndexOffset: '' },
      removable,
      { protocol: 'simulator' },
    )
    expect(removed.errors).toEqual([])
    expect(removed.patch).toEqual({ address: { ads: null } })
  })

  it('forbids an ADS device tag from retaining address.modbus', () => {
    const withModbus = patchFromForm(
      { ...tagFormFromTag(adsTag), modbusArea: 'inputRegister', modbusOffset: '0', modbusByteOrder: 'ABCD' },
      adsTag,
      adsDevice,
    )
    expect(withModbus.errors).toContainEqual(expect.objectContaining({
      field: 'modbusArea',
      message: expect.stringMatching(/ADS.*Modbus|Modbus.*ADS/),
    }))
    expect(withModbus.patch.address?.modbus).toBeUndefined()

    const conflictingTag: EditableTag = {
      ...adsTag,
      address: {
        ads: { symbolPath: 'GVL.Temperature', rawType: 'LREAL' },
        modbus: { area: 'inputRegister', offset: 0, byteOrder: 'ABCD' },
      },
    }
    const blocked = patchFromForm({ ...tagFormFromTag(conflictingTag), name: '改名' }, conflictingTag, adsDevice)
    expect(blocked.errors).toContainEqual(expect.objectContaining({ field: 'modbusArea' }))

    const cleared = patchFromForm(
      { ...tagFormFromTag(conflictingTag), modbusArea: '', modbusOffset: '', modbusByteOrder: '' },
      conflictingTag,
      adsDevice,
    )
    expect(cleared.errors).toEqual([])
    expect(cleared.patch.address?.modbus).toBeNull()
    expect(applyTagPatch(conflictingTag, cleared.patch).address).toEqual({
      ads: { symbolPath: 'GVL.Temperature', rawType: 'LREAL' },
    })
  })
})

describe('受控写入策略表单', () => {
  const simDevice = { protocol: 'simulator' as const }
  const rwNumeric: EditableTag = {
    ...tempTag,
    access: 'rw',
    allowWrite: true,
    writeLimits: { min: 0, max: 100, step: 0.5 },
    interlocks: ['T02.PressureOk'],
  }
  const extraGate: EditableTag = {
    ...boolTag,
    id: 'T02.BlockOk',
    name: '闭锁正常',
    access: 'ro',
  }

  it('reads and patches allowWrite, writeLimits and interlocks without touching unrelated fields', () => {
    const form = tagFormFromTag(rwNumeric)
    expect(form).toMatchObject({
      allowWrite: true,
      writeLimitMin: '0',
      writeLimitMax: '100',
      writeLimitStep: '0.5',
      interlocksText: 'T02.PressureOk',
    })
    expect(patchFromForm(form, rwNumeric, simDevice, { tags: [rwNumeric, boolTag] })).toMatchObject({
      patch: {},
      errors: [],
    })

    const updated = patchFromForm({
      ...form,
      writeLimitMin: '-5',
      writeLimitMax: '250.5',
      writeLimitStep: '',
      interlocksText: 'T02.PressureOk, T02.BlockOk\nT02.BlockOk',
    }, rwNumeric, simDevice, { tags: [rwNumeric, boolTag, extraGate] })
    expect(updated.errors).toEqual([])
    expect(updated.patch).toEqual({
      writeLimits: { min: -5, max: 250.5, step: null },
      interlocks: ['T02.PressureOk', 'T02.BlockOk'],
    })
    const applied = applyTagPatch(rwNumeric, updated.patch)
    expect(applied.writeLimits).toEqual({ min: -5, max: 250.5 })
    expect(applied.interlocks).toEqual(['T02.PressureOk', 'T02.BlockOk'])

    const cleared = patchFromForm({
      ...form,
      allowWrite: false,
      writeLimitMin: '',
      writeLimitMax: '',
      writeLimitStep: '',
      interlocksText: ' , \n ',
    }, rwNumeric, simDevice, { tags: [rwNumeric, boolTag] })
    expect(cleared.errors).toEqual([])
    expect(cleared.patch).toEqual({ allowWrite: null, writeLimits: null, interlocks: null })
    const clearedTag = applyTagPatch(rwNumeric, cleared.patch)
    expect(clearedTag).not.toHaveProperty('allowWrite')
    expect(clearedTag).not.toHaveProperty('writeLimits')
    expect(clearedTag).not.toHaveProperty('interlocks')
  })

  it('parses comma and newline separated interlocks in order without blank entries or duplicates', () => {
    expect(parseInterlockIds(' T02.PressureOk , T02.BlockOk\nT02.PressureOk,\n\n')).toEqual([
      'T02.PressureOk', 'T02.BlockOk',
    ])
    expect(parseInterlockIds(' \n , \u0085 ')).toEqual([])
  })

  it('evaluates hasLiveWritePolicy by access and numeric min/max without requiring allowWrite', () => {
    const ro = { ...tempTag, access: 'ro' as const, writeLimits: { min: 0, max: 100 } }
    expect(hasLiveWritePolicy(simDevice, ro)).toBe(false)

    const rwWithLimits = { ...tempTag, access: 'rw' as const, writeLimits: { min: 0, max: 100 } }
    expect(hasLiveWritePolicy(simDevice, rwWithLimits)).toBe(true)
    expect(hasLiveWritePolicy(simDevice, { ...rwWithLimits, allowWrite: false })).toBe(true)

    expect(hasLiveWritePolicy(simDevice, { ...tempTag, access: 'rw' as const })).toBe(false)
    expect(hasLiveWritePolicy(simDevice, { ...tempTag, access: 'rw' as const, writeLimits: { min: 0 } })).toBe(false)
    expect(hasLiveWritePolicy(simDevice, { ...boolTag, access: 'rw' as const })).toBe(true)
  })

  it('validates writeLimits ordering, step, finiteness and numeric-only types', () => {
    const rw = { ...tempTag, access: 'rw' as const }
    const reversed = patchFromForm({
      ...tagFormFromTag(rw),
      writeLimitMin: '10',
      writeLimitMax: '5',
    }, rw, simDevice)
    expect(reversed.errors).toContainEqual(expect.objectContaining({
      field: 'writeLimits.min',
      code: 'HMI001',
      message: expect.stringContaining('最小值不得大于最大值'),
    }))

    const zeroStep = patchFromForm({
      ...tagFormFromTag(rw),
      writeLimitMax: '100',
      writeLimitStep: '0',
    }, rw, simDevice)
    expect(zeroStep.errors).toContainEqual(expect.objectContaining({
      field: 'writeLimits.step',
      code: 'HMI001',
      message: expect.stringContaining('步长必须为正数'),
    }))

    const invalidNumber = patchFromForm({ ...tagFormFromTag(rw), writeLimitMin: 'abc' }, rw, simDevice)
    expect(invalidNumber.errors).toContainEqual(expect.objectContaining({
      field: 'writeLimits.min',
      message: expect.stringContaining('有效数字'),
    }))

    const boolWithLimits: EditableTag = {
      ...boolTag,
      access: 'rw',
      writeLimits: { min: 0, max: 1 },
    }
    expect(patchFromForm(tagFormFromTag(boolWithLimits), boolWithLimits, simDevice).errors)
      .toContainEqual(expect.objectContaining({
        field: 'writeLimits',
        code: 'HMI001',
        message: expect.stringContaining('仅数值信号'),
      }))
  })

  it('matches Modbus TCP writeFunc checks to area and register width', () => {
    const policyFor = (
      area: 'coil' | 'holdingRegister' | 'inputRegister',
      dataType: 'bool' | 'uint16' | 'float32',
      writeFunc: 'fc05' | 'fc06' | 'fc16' | undefined,
    ) => {
      const tag: EditableTag = {
        ...tempTag,
        id: 'MB.Write',
        deviceId: modbusDevice.id,
        access: 'rw',
        dataType,
        initialValue: dataType === 'bool' ? true : 1,
        address: { modbus: { area, offset: 1, writeFunc } },
        writeLimits: dataType === 'bool' ? undefined : { min: 0, max: 100 },
      }
      return hasLiveWritePolicy(modbusDevice, tag)
    }

    expect(policyFor('coil', 'bool', 'fc05')).toBe(true)
    expect(policyFor('holdingRegister', 'uint16', 'fc06')).toBe(true)
    expect(policyFor('holdingRegister', 'uint16', 'fc16')).toBe(true)
    expect(policyFor('holdingRegister', 'float32', 'fc16')).toBe(true)

    for (const [area, dataType, writeFunc] of [
      ['coil', 'bool', 'fc16'],
      ['coil', 'bool', undefined],
      ['holdingRegister', 'float32', 'fc06'],
      ['holdingRegister', 'uint16', undefined],
      ['inputRegister', 'uint16', 'fc16'],
    ] as const) {
      expect(policyFor(area, dataType, writeFunc)).toBe(false)
    }
  })

  it('validates interlock existence, self reference and readable bool gates in form context', () => {
    const target: EditableTag = { ...rwNumeric, interlocks: undefined }
    const readableBool: EditableTag = { ...boolTag, id: 'T02.GateOk', access: 'ro' }
    const writeOnlyBool: EditableTag = { ...boolTag, id: 'T02.GateWo', access: 'wo' }
    const numericGate: EditableTag = { ...doubleTag, id: 'T02.GateNum' }
    const tags = [target, readableBool, writeOnlyBool, numericGate]
    const base = { ...tagFormFromTag(target), interlocksText: 'T02.GateOk, T02.GateOk\n' }

    const ok = patchFromForm(base, target, simDevice, { tags })
    expect(ok.errors).toEqual([])
    expect(ok.patch).toEqual({ interlocks: ['T02.GateOk'] })

    const self = patchFromForm({ ...base, interlocksText: 'T02.Temp1' }, target, simDevice, { tags })
    expect(self.errors).toContainEqual(expect.objectContaining({
      field: 'interlocks.0',
      code: 'HMI_INTERLOCK_TARGET',
    }))
    expect(formHasChanges({ ...base, interlocksText: 'T02.Temp1' }, target, simDevice, { tags })).toBe(true)

    const missing = patchFromForm({ ...base, interlocksText: 'T02.Missing' }, target, simDevice, { tags })
    expect(missing.errors).toContainEqual(expect.objectContaining({
      field: 'interlocks.0',
      code: 'HMI006',
    }))

    for (const id of ['T02.GateWo', 'T02.GateNum']) {
      const invalid = patchFromForm({ ...base, interlocksText: id }, target, simDevice, { tags })
      expect(invalid.errors).toContainEqual(expect.objectContaining({
        field: 'interlocks.0',
        code: 'HMI008',
      }))
    }

    const blank = patchFromForm({ ...base, interlocksText: ' \n , ' }, target, simDevice, { tags })
    expect(blank.errors).toEqual([])
    expect(blank.patch).toEqual({})
  })
})

describe('Modbus 寄存器按位解析表单', () => {
  const bitTag: EditableTag = {
    ...boolTag,
    id: 'MB.Bit3',
    name: '状态字 bit3',
    deviceId: modbusDevice.id,
    access: 'ro',
    address: {
      modbus: {
        area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD',
        scale: 1, bias: 0, bitOffset: 3,
      },
    },
  }
  const holdingBit: EditableTag = {
    ...bitTag,
    id: 'MB.HoldingBit3',
    address: {
      modbus: { ...bitTag.address!.modbus!, area: 'holdingRegister', offset: 100 },
    },
  }
  const registerBool: EditableTag = {
    ...bitTag,
    id: 'MB.RegisterBool',
    address: {
      modbus: {
        area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD', scale: 1, bias: 0,
      },
    },
  }

  it('reads and patches bitOffset, including zero and explicit clear', () => {
    const form = tagFormFromTag(bitTag)
    expect(form.modbusBitOffset).toBe('3')
    expect(patchFromForm(form, bitTag, modbusDevice)).toMatchObject({ patch: {}, errors: [], warnings: [] })

    const zeroTag: EditableTag = {
      ...bitTag,
      address: { modbus: { ...bitTag.address!.modbus!, bitOffset: 0 } },
    }
    expect(tagFormFromTag(zeroTag).modbusBitOffset).toBe('0')
    expect(patchFromForm(tagFormFromTag(zeroTag), zeroTag, modbusDevice)).toMatchObject({
      patch: {}, errors: [], warnings: [],
    })

    const cleared = patchFromForm({ ...form, modbusBitOffset: '' }, bitTag, modbusDevice)
    expect(cleared.errors).toEqual([])
    expect(cleared.patch).toEqual({ address: { modbus: { bitOffset: null } } })
    expect(applyTagPatch(bitTag, cleared.patch).address?.modbus?.bitOffset).toBeUndefined()
    expect(applyTagPatch(bitTag, cleared.patch).address?.modbus?.offset).toBe(32768)
  })

  it('sets a new bitOffset on a register bool without triggering the old bool warning', () => {
    const form = { ...tagFormFromTag(registerBool), modbusBitOffset: '7' }
    const result = patchFromForm(form, registerBool, modbusDevice)
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])
    expect(result.patch).toEqual({ address: { modbus: { bitOffset: 7 } } })
    expect(applyTagPatch(registerBool, result.patch).address?.modbus).toMatchObject({
      area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
      scale: 1, bias: 0, bitOffset: 7,
    })

    const zero = patchFromForm({ ...tagFormFromTag(registerBool), modbusBitOffset: '0' }, registerBool, modbusDevice)
    expect(zero.errors).toEqual([])
    expect(zero.patch).toEqual({ address: { modbus: { bitOffset: 0 } } })
  })

  it.each(['16', '-1', '1.5', 'abc'])('rejects invalid bitOffset %j', (value) => {
    const result = patchFromForm(
      { ...tagFormFromTag(registerBool), modbusBitOffset: value },
      registerBool,
      modbusDevice,
    )
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'modbusBitOffset',
      message: expect.stringContaining('Modbus 位偏移'),
    }))
    expect(result.patch.address?.modbus?.bitOffset).toBeUndefined()
  })

  it('blocks bitOffset on bit areas and non-bool types', () => {
    const coil = patchFromForm({ ...tagFormFromTag(boolTag), modbusBitOffset: '3' }, boolTag, modbusDevice)
    expect(coil.errors).toContainEqual(expect.objectContaining({
      field: 'modbusBitOffset',
      message: expect.stringContaining('保持寄存器或输入寄存器'),
    }))

    const floatBit: EditableTag = {
      ...tempTag,
      id: 'MB.FloatBit',
      deviceId: modbusDevice.id,
      address: {
        modbus: {
          area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 3,
        },
      },
    }
    const nonBool = patchFromForm(tagFormFromTag(floatBit), floatBit, modbusDevice)
    expect(nonBool.errors).toContainEqual(expect.objectContaining({
      field: 'dataType',
      message: expect.stringContaining('bool'),
    }))
  })

  it('blocks 32-bit rawType, non-identity scale/bias and writeFunc on bit signals', () => {
    const rawType = patchFromForm(
      { ...tagFormFromTag(holdingBit), modbusRawType: 'int32' },
      holdingBit,
      modbusDevice,
    )
    expect(rawType.errors).toContainEqual(expect.objectContaining({
      field: 'modbusRawType',
      message: expect.stringContaining('int16 或 uint16'),
    }))

    const scale = patchFromForm({ ...tagFormFromTag(bitTag), modbusScale: '2' }, bitTag, modbusDevice)
    expect(scale.errors).toContainEqual(expect.objectContaining({
      field: 'modbusScale', message: expect.stringContaining('比例必须为 1'),
    }))
    const bias = patchFromForm({ ...tagFormFromTag(bitTag), modbusBias: '1' }, bitTag, modbusDevice)
    expect(bias.errors).toContainEqual(expect.objectContaining({
      field: 'modbusBias', message: expect.stringContaining('偏置必须为 0'),
    }))

    const writeFunc = patchFromForm(
      { ...tagFormFromTag(holdingBit), modbusWriteFunc: 'fc06' },
      holdingBit,
      modbusDevice,
    )
    expect(writeFunc.errors).toContainEqual(expect.objectContaining({
      field: 'modbusWriteFunc',
      message: expect.stringContaining('禁止配置写功能码'),
    }))
  })

  it('rejects wo and rw access on bit signals even without a device', () => {
    const woTag: EditableTag = { ...bitTag, access: 'wo' }
    const wo = patchFromForm(tagFormFromTag(woTag), woTag, modbusDevice)
    expect(wo.errors).toContainEqual(expect.objectContaining({
      field: 'access',
      code: 'HMI011',
      message: expect.stringContaining('只写'),
    }))

    const rwBitTag: EditableTag = { ...bitTag, access: 'rw' }
    for (const device of [modbusDevice, undefined]) {
      const result = patchFromForm(tagFormFromTag(rwBitTag), rwBitTag, device)
      expect(result.errors).toContainEqual(expect.objectContaining({
        field: 'access',
        code: 'HMI_WRITE_POLICY',
        message: expect.stringContaining('禁止设为可写权限'),
      }))
    }
    expect(hasLiveWritePolicy(modbusDevice, rwBitTag)).toBe(false)
  })
})

describe('受控写入角色与许可条件表单', () => {
  const simDevice = { protocol: 'simulator' as const }
  const roBool: EditableTag = { ...boolTag, id: ' T02.Ok ', name: '带空格允许信号', access: 'ro' }
  const roBoolSpecial: EditableTag = { ...boolTag, id: 'T02.A,B; C', name: '逗号分号信号', access: 'ro' }
  const roBoolPlain: EditableTag = { ...boolTag, id: 'T02.Ok', name: '普通允许' }
  const roGate: EditableTag = { ...boolTag, id: ' T02.Gate ', name: '带空格联锁', access: 'ro' }
  const rwBool: EditableTag = { ...boolTag, id: 'T02.RwBool', name: '读写布尔', access: 'rw' }
  const woBool: EditableTag = { ...boolTag, id: 'T02.WoBool', name: '只写布尔', access: 'wo' }
  const roNumeric: EditableTag = { ...doubleTag, id: 'T02.RoNum', name: '只读数值', access: 'ro' }
  const writable: EditableTag = {
    ...tempTag,
    access: 'rw',
    allowWrite: true,
    writeLimits: { min: 0, max: 100 },
    minWriteRole: 'admin',
    permissives: [' T02.Ok ', 'T02.A,B; C'],
    interlocks: [' T02.Gate '],
  }
  const clean: EditableTag = { ...tempTag, access: 'rw', writeLimits: { min: 0, max: 100 } }

  it('defaults minWriteRole to operator and round-trips exact role and permissive arrays untouched', () => {
    const cleanForm = tagFormFromTag(clean)
    expect(cleanForm).toMatchObject({
      minWriteRole: 'operator',
      permissives: [],
      interlocks: [],
      interlocksText: '',
    })
    expect(patchFromForm(cleanForm, clean, simDevice)).toMatchObject({ patch: {}, errors: [] })

    const form = tagFormFromTag(writable)
    expect(form).toMatchObject({
      minWriteRole: 'admin',
      permissives: [' T02.Ok ', 'T02.A,B; C'],
      interlocks: [' T02.Gate '],
      interlocksText: ' T02.Gate ',
    })
    const context = { tags: [writable, roBool, roBoolSpecial, roBoolPlain, roGate, rwBool, woBool, roNumeric] }
    expect(patchFromForm(form, writable, simDevice, context)).toMatchObject({ patch: {}, errors: [] })
    expect(formHasChanges(form, writable, simDevice, context)).toBe(false)

    const renamed = patchFromForm({ ...form, name: '改名' }, writable, simDevice, context)
    expect(renamed.errors).toEqual([])
    expect(renamed.patch).toEqual({ name: '改名' })
    expect(applyTagPatch(writable, renamed.patch)).toMatchObject({
      minWriteRole: 'admin',
      permissives: [' T02.Ok ', 'T02.A,B; C'],
      interlocks: [' T02.Gate '],
    })
  })

  it('patches role changes, restores default with null and leaves explicit operator untouched', () => {
    const engineer = patchFromForm(
      { ...tagFormFromTag(clean), minWriteRole: 'engineer' },
      clean,
      simDevice,
      { tags: [clean] },
    )
    expect(engineer.errors).toEqual([])
    expect(engineer.patch).toEqual({ minWriteRole: 'engineer' })
    expect(formHasChanges({ ...tagFormFromTag(clean), minWriteRole: 'admin' }, clean, simDevice)).toBe(true)

    const applied = applyTagPatch(clean, engineer.patch)
    const downgraded = patchFromForm(
      { ...tagFormFromTag(applied), minWriteRole: 'operator' },
      applied,
      simDevice,
      { tags: [applied] },
    )
    expect(downgraded.errors).toEqual([])
    expect(downgraded.patch).toEqual({ minWriteRole: null })
    expect(applyTagPatch(applied, downgraded.patch)).not.toHaveProperty('minWriteRole')

    const explicitOperator: EditableTag = { ...clean, minWriteRole: 'operator' }
    expect(patchFromForm(tagFormFromTag(explicitOperator), explicitOperator, simDevice))
      .toMatchObject({ patch: {}, errors: [] })
  })

  it('adds, updates and clears permissives with exact IDs and detects changes', () => {
    const tags = [clean, roBool, roBoolSpecial]
    const form = tagFormFromTag(clean)
    const added = patchFromForm(
      { ...form, permissives: [' T02.Ok ', 'T02.A,B; C'] },
      clean,
      simDevice,
      { tags },
    )
    expect(added.errors).toEqual([])
    expect(added.patch).toEqual({ permissives: [' T02.Ok ', 'T02.A,B; C'] })
    expect(formHasChanges({ ...form, permissives: [' T02.Ok '] }, clean, simDevice, { tags })).toBe(true)

    const applied = applyTagPatch(clean, added.patch)
    expect(applied.permissives).toEqual([' T02.Ok ', 'T02.A,B; C'])
    expect(patchFromForm(tagFormFromTag(applied), applied, simDevice, { tags }))
      .toMatchObject({ patch: {}, errors: [] })
    const removedOne = patchFromForm(
      { ...tagFormFromTag(applied), permissives: ['T02.A,B; C'] },
      applied,
      simDevice,
      { tags },
    )
    expect(removedOne.patch).toEqual({ permissives: ['T02.A,B; C'] })
    const cleared = patchFromForm({ ...tagFormFromTag(applied), permissives: [] }, applied, simDevice, { tags })
    expect(cleared.patch).toEqual({ permissives: null })
  })

  it('clears all write policy restrictions together without leaving role or permissives behind', () => {
    const cleared = patchFromForm({
      ...tagFormFromTag(writable),
      allowWrite: false,
      writeLimitMin: '',
      writeLimitMax: '',
      writeLimitStep: '',
      minWriteRole: 'operator',
      permissives: [],
      interlocks: [],
      interlocksText: '',
    }, writable, simDevice, { tags: [writable, roBool, roBoolSpecial, roGate] })
    expect(cleared.errors).toEqual([])
    expect(cleared.patch).toEqual({
      allowWrite: null,
      writeLimits: null,
      minWriteRole: null,
      permissives: null,
      interlocks: null,
    })
    const next = applyTagPatch(writable, cleared.patch)
    for (const key of ['allowWrite', 'writeLimits', 'minWriteRole', 'permissives', 'interlocks'] as const) {
      expect(next).not.toHaveProperty(key)
    }
  })

  it('keeps exact interlock arrays for whitespace/comma/semicolon IDs unless the text is manually edited', () => {
    const tricky: EditableTag = {
      ...clean,
      interlocks: [' T02.A,B; C ', ' T02.Next '],
    }
    const trickyGates: EditableTag[] = [' T02.A,B; C ', ' T02.Next ', ' T02.New '].map((id) => ({
      ...boolTag, id, name: `联锁 ${id}`, access: 'ro' as const,
    }))
    const context = { tags: [tricky, ...trickyGates] }
    const form = tagFormFromTag(tricky)
    expect(form.interlocks).toEqual([' T02.A,B; C ', ' T02.Next '])
    expect(form.interlocksText).toBe(' T02.A,B; C ,  T02.Next ')
    expect(formInterlocks(form)).toEqual([' T02.A,B; C ', ' T02.Next '])
    expect(patchFromForm({ ...form, name: '改名' }, tricky, simDevice, context).patch)
      .toEqual({ name: '改名' })

    const added = patchFromForm({
      ...form,
      interlocks: [...form.interlocks, ' T02.New '],
      interlocksText: [...form.interlocks, ' T02.New '].join(', '),
    }, tricky, simDevice, context)
    expect(added.errors).toEqual([])
    expect(added.patch).toEqual({ interlocks: [' T02.A,B; C ', ' T02.Next ', ' T02.New '] })

    const manual = patchFromForm({ ...form, interlocksText: ' T02.A , T02.B; T02.A ' }, tricky, simDevice, context)
    expect(manual.patch).toEqual({ interlocks: ['T02.A', 'T02.B'] })
    const blank = patchFromForm({ ...form, interlocksText: ' , \n ' }, tricky, simDevice, context)
    expect(blank.patch).toEqual({ interlocks: null })
  })

  it('rejects itself, missing, non-ro bool permissives and overlap with interlocks while keeping interlock semantics', () => {
    const context = { tags: [clean, roBool, roBoolPlain, rwBool, woBool, roNumeric] }
    const validate = (permissives: string[], interlocks?: string[], minWriteRole?: 'operator' | 'engineer' | 'admin') =>
      validateWritePolicy({ ...clean, permissives, interlocks, minWriteRole }, simDevice, context.tags)

    expect(validate([' T02.Ok ', 'T02.Ok'])).toEqual([])
    expect(validate([' T02.Ok '], ['T02.RwBool'])).toEqual([])

    const self = validate(['T02.Temp1'])
    expect(self).toContainEqual(expect.objectContaining({
      field: 'permissives.0', code: 'HMI_PERMISSIVE_TARGET',
    }))

    for (const id of ['T02.Missing', ' ', '\u0085']) {
      expect(validate([id])).toContainEqual(expect.objectContaining({
        field: 'permissives.0', code: 'HMI006', message: expect.stringContaining('许可条件'),
      }))
    }
    for (const id of ['T02.RwBool', 'T02.WoBool', 'T02.RoNum']) {
      expect(validate([id])).toContainEqual(expect.objectContaining({
        field: 'permissives.0', code: 'HMI008', message: expect.stringContaining('只读布尔'),
      }))
    }
    expect(validate(['T02.Ok'], ['T02.Ok'])).toContainEqual(expect.objectContaining({
      field: 'permissives.0',
      code: 'HMI_WRITE_POLICY_CONFLICT',
      message: expect.stringContaining('不能同时作为联锁点位和许可条件'),
    }))

    // 编号精确匹配，不能把带空格的编号去空格后当作另一个点位。
    expect(validate([' T02.Ok '], undefined, 'engineer')).toEqual([])
    expect(validate(['T02.Ok '], undefined)).toContainEqual(expect.objectContaining({
      field: 'permissives.0', code: 'HMI006',
    }))
    expect(validate([' T02.Ok '])).toEqual([])
    expect(validateWritePolicy({ ...clean, permissives: [], minWriteRole: 'guest' as never }, simDevice, context.tags))
      .toContainEqual(expect.objectContaining({ field: 'minWriteRole', code: 'HMI_WRITE_POLICY' }))
  })

  it('surfaces validation errors through patchFromForm/hasChanges instead of silently accepting bad permissives', () => {
    const target: EditableTag = { ...clean, interlocks: [' T02.Ok '] }
    const result = patchFromForm(
      { ...tagFormFromTag(target), permissives: [' T02.Ok '] },
      target,
      simDevice,
      { tags: [target, roBool, roBoolPlain] },
    )
    expect(result.errors).toContainEqual(expect.objectContaining({
      field: 'permissives.0',
      code: 'HMI_WRITE_POLICY_CONFLICT',
    }))
    expect(formHasChanges({ ...tagFormFromTag(target), permissives: ['T02.Missing'] }, target, simDevice, {
      tags: [target, roBool],
    })).toBe(true)
  })
})
