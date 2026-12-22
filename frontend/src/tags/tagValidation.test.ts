import { describe, expect, it } from 'vitest'
import type { TagHistory } from '../contracts'
import {
  catalogFromVersion, removeTag, toTagsJson, upsertTag,
  type CatalogDraft, type EditableDevice, type EditableTag,
} from './tagDraft'
import { countIssues, hasBlockingIssue, issuesFromDiagnostics, saveSummary, validateCatalog, validateDraftScreen } from './tagValidation'
import { draftScreen, tagsVersion } from './tagFixtures'

describe('local catalog validation', () => {
  it('validates optional source metadata without turning a missing mark into a live quality error', () => {
    const catalog = catalogFromVersion(tagsVersion())
    const tag = catalog.tags[2]
    const sourceMeta = { origin: 'tmc' as const, symbolPath: 'AXIS.V', rawType: 'LREAL' }
    tag.sourceMeta = sourceMeta
    expect(validateCatalog(catalog)).toEqual([])
    tag.address = { ads: { symbolPath: 'axis.v', rawType: 'LREAL' } }
    tag.sourceMeta = { ...sourceMeta, status: 'missing', symbolVersion: 0, syncedAt: '2026-12-17T09:22:30+08:00' }
    expect(validateCatalog(catalog)).toEqual([])
    for (const invalid of [
      { origin: 'manual' }, { rawType: ' ' }, { rawType: 'REAL' }, { symbolPath: ' \u0085' },
      { symbolPath: 'other.v' }, { status: 'bad' }, { syncedAt: 'yesterday' }, { symbolVersion: -1 },
      { symbolVersion: 0x100000000 }, { rawComment: 7 },
    ]) {
      tag.sourceMeta = { ...sourceMeta, ...invalid } as typeof sourceMeta
      expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
        code: 'TAG_SOURCE_META', field: 'sourceMeta', tagId: tag.id, severity: 'error',
      }))
    }
  })

  it('passes the baseline fixture and reports no blocking errors', () => {
    const issues = validateCatalog(catalogFromVersion(tagsVersion()))
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('validates and serializes similar IDs as separate signals', () => {
    const catalog = catalogFromVersion(tagsVersion())
    const tag = catalog.tags[2]
    const ids = ['.', '..', ' 001 ', '001']
    catalog.tags = ids.map((id) => ({ ...tag, id, name: `信号「${id}」` }))
    catalog.tags = upsertTag(catalog.tags, { ...catalog.tags[2], name: '只改带空格的信号' })

    expect(hasBlockingIssue(validateCatalog(catalog))).toBe(false)
    expect(toTagsJson(catalog).tags.map(({ id, name }) => [id, name])).toEqual([
      ['.', '信号「.」'], ['..', '信号「..」'], [' 001 ', '只改带空格的信号'], ['001', '信号「001」'],
    ])

    catalog.tags.push({ ...tag, id: ' 001 ' })
    expect(validateCatalog(catalog).filter((issue) => issue.code === 'TAG_DUPLICATE')).toEqual([
      expect.objectContaining({ severity: 'error', tagId: ' 001 ' }),
    ])
  })

  it.each(['', ' \t '])('rejects blank ID %j', (id) => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0] = { ...catalog.tags[0], id }
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({ severity: 'error', code: 'TAG_ID', tagId: id }))
  })

  it('blocks duplicate ids, missing names and missing devices', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags.push({ ...catalog.tags[0] })
    catalog.tags[1] = { ...catalog.tags[1], name: '  ' }
    catalog.tags[2] = { ...catalog.tags[2], deviceId: 'missing-device' }
    const issues = validateCatalog(catalog)
    expect(issues.some((issue) => issue.code === 'TAG_DUPLICATE')).toBe(true)
    expect(issues.find(issue => issue.code === 'TAG_DUPLICATE')?.message).toContain('变量编号')
    expect(issues.some((issue) => issue.code === 'TAG_NAME')).toBe(true)
    expect(issues.some((issue) => issue.code === 'TAG_DEVICE_MISSING')).toBe(true)
    expect(hasBlockingIssue(issues)).toBe(true)
  })

  it('accepts a numeric 0x8000 offset after hex input is parsed', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].address = {
      ...catalog.tags[0].address,
      modbus: { ...catalog.tags[0].address!.modbus!, offset: 32768, area: 'holdingRegister' },
    }
    const issues = validateCatalog(catalog)
    expect(issues.some((issue) => issue.code === 'TAG_MODBUS_OFFSET')).toBe(false)
  })

  it('reports invalid offsets and missing interval configuration', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].address = { modbus: { area: 'inputRegister', offset: -1 } }
    catalog.tags[2].history = { enabled: true, mode: 'interval' } as TagHistory
    const issues = validateCatalog(catalog)
    expect(issues.some((issue) => issue.code === 'TAG_MODBUS_OFFSET')).toBe(true)
    expect(issues.some((issue) => issue.code === 'TAG_HISTORY_INTERVAL_REQUIRED')).toBe(true)
  })

  it('warns rather than silently accepting questionable but non-blocking settings', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].address = { s7: { spec: '"Motor".Speed' } }
    catalog.tags[1].access = 'ro'
    catalog.tags[1].address = { modbus: { area: 'coil', offset: 0, writeFunc: 'fc05' } }
    const issues = validateCatalog(catalog)
    expect(issues.some((issue) => issue.code === 'TAG_S7_SYMBOLIC' && issue.severity === 'warn')).toBe(true)
    expect(issues.some((issue) => issue.code === 'TAG_MODBUS_READONLY_WRITE' && issue.severity === 'warn')).toBe(true)
    expect(hasBlockingIssue(issues)).toBe(false)
  })

  it('validates register raw type and area combinations without rewriting old data', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].address = {
      modbus: { area: 'inputRegister', offset: 10, rawType: 'uint16', byteOrder: 'ABCD' },
    }
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])

    catalog.tags[0].address = {
      modbus: { area: 'coil', offset: 10, rawType: 'uint16' },
    }
    const issues = validateCatalog(catalog)
    expect(issues).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_RAW_TYPE',
    }))
    expect(issues).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_DATA_TYPE',
    }))
  })

  it('blocks a 32-bit value crossing the last Modbus address', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].address = {
      modbus: { area: 'inputRegister', offset: 65535, rawType: 'uint32', byteOrder: 'ABCD' },
    }
    const issues = validateCatalog(catalog)
    expect(issues).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'TAG_MODBUS_OFFSET',
      message: expect.stringContaining('65535'),
    }))
  })

  it('warns HMI013 with both IDs and ranges for a real overlap', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0].deviceId = 'meter-mb-1'
    catalog.tags[0].dataType = 'float32'
    catalog.tags[0].address = {
      modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' },
    }
    catalog.tags[1].deviceId = 'meter-mb-1'
    catalog.tags[1].dataType = 'uint16'
    catalog.tags[1].initialValue = 1
    catalog.tags[1].address = {
      modbus: { area: 'inputRegister', offset: 101, rawType: 'uint16', byteOrder: 'ABCD' },
    }
    const issues = validateCatalog(catalog)
    const overlap = issues.find((issue) => issue.code === 'HMI013')
    expect(overlap).toMatchObject({ severity: 'warn' })
    expect(overlap?.message).toContain('T02.Temp1')
    expect(overlap?.message).toContain('T02.PressureOk')
    expect(overlap?.message).toContain('100–101')
    expect(hasBlockingIssue(issues)).toBe(false)
  })

  it('blocks saving a draft screen that still binds a removed tag', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags = catalog.tags.filter((tag) => tag.id !== 'T02.Temp1')
    const issues = validateDraftScreen(catalog, draftScreen())
    expect(issues).toHaveLength(2)
    expect(issues[0].code).toBe('SCREEN_TAG_MISSING')
    expect(issues[0].message).toContain('主接线图')
  })

  it('still blocks deletion of a referenced ID when a similar ID remains', () => {
    const catalog = catalogFromVersion(tagsVersion())
    const [tag] = catalog.tags
    catalog.tags.push({ ...tag, id: '001' }, { ...tag, id: ' 001 ' })
    const screen = draftScreen()
    const [node] = screen.nodes
    screen.nodes = [{ ...node, tagBindings: { temp1: ' 001 ' } }]

    expect(validateDraftScreen({ ...catalog, tags: removeTag(catalog.tags, '001') }, screen)).toEqual([])
    expect(validateDraftScreen({ ...catalog, tags: removeTag(catalog.tags, ' 001 ') }, screen)).toEqual([
      expect.objectContaining({ severity: 'error', code: 'SCREEN_TAG_MISSING', tagId: ' 001 ' }),
    ])
  })

  it('converts server diagnostics and summarizes counts', () => {
    const issues = issuesFromDiagnostics([
      { severity: 'error', code: 'HMI007', message: '类型不兼容', file: 'screens/main-power.json', path: 'nodes[0]' },
      { severity: 'warn', code: 'HMI009', message: '提示', file: 'tags.json', path: '' },
    ])
    expect(issues).toHaveLength(2)
    expect(issues[0].message).toBe('类型不兼容')
    expect(issues[0].technical).toContain('nodes[0]')
    expect(countIssues(issues)).toEqual({ errors: 1, warnings: 1 })
  })

  it('保留后端诊断中的原始变量名', () => {
    const message = '「信号 A」与画面绑定类型不兼容'
    const [issue] = issuesFromDiagnostics([{ severity: 'error', code: 'HMI007', message, file: 'tags.json', path: '' }])
    expect(issue.message).toBe(message)
  })

  it('summarizes a full-catalog save instead of only the filtered rows', () => {
    const catalog = catalogFromVersion(tagsVersion())
    const summary = saveSummary(catalog, {
      addedTags: ['A'], modifiedTags: ['B'], removedTags: [], addedDevices: [], modifiedDevices: [], removedDevices: [],
    })
    expect(summary).toContain('3 个变量')
    expect(summary).toContain('2 个变量变更')
    expect(summary).toContain('新增 1')
  })
})

describe('Modbus heartbeat validation', () => {
  function withHeartbeat(tagId: string, timeoutMs = 3000) {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.devices[2] = {
      ...catalog.devices[2],
      modbus: { ...catalog.devices[2].modbus!, heartbeat: { tagId, timeoutMs } },
    }
    return catalog
  }

  it('accepts a readable heartbeat tag on the same device', () => {
    const catalog = withHeartbeat('MB.Heartbeat')
    catalog.tags.push({
      ...catalog.tags[0],
      id: 'MB.Heartbeat',
      name: 'PLC 心跳',
      deviceId: 'meter-mb-1',
      access: 'ro',
    })
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('reports a deleted or blank heartbeat tag as HMI006', () => {
    const deleted = withHeartbeat('MB.Heartbeat')
    expect(validateCatalog(deleted)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI006',
      deviceId: 'meter-mb-1',
      field: 'modbus.heartbeat.tagId',
      message: expect.stringContaining('MB.Heartbeat'),
    }))
    for (const blankId of ['   ', '\t\u3000', '\u0085', '\uFEFF']) {
      const blank = withHeartbeat(blankId)
      // 即使存在同名纯空白信号，也必须拒绝作为心跳信号。
      blank.tags.push({ ...blank.tags[0], id: blankId, name: '空白编号', deviceId: 'meter-mb-1', access: 'ro' })
      expect(validateCatalog(blank)).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI006',
        deviceId: 'meter-mb-1',
        field: 'modbus.heartbeat.tagId',
      }))
    }
  })

  it('resolves heartbeat tag IDs verbatim without matching a trimmed ID', () => {
    const catalog = withHeartbeat(' pulse ')
    const template = {
      ...catalog.tags[0],
      name: '心跳',
      deviceId: 'meter-mb-1',
      access: 'ro' as const,
      address: { modbus: { area: 'holdingRegister' as const, offset: 100, rawType: 'uint16' as const, byteOrder: 'ABCD' as const } },
    }
    catalog.tags.push({ ...template, id: 'pulse' })

    // 仅有 "pulse" 时，" pulse " 不能被当作已存在。
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI006',
      deviceId: 'meter-mb-1',
      field: 'modbus.heartbeat.tagId',
      message: expect.stringContaining(' pulse '),
    }))

    catalog.tags.push({ ...template, id: ' pulse ', access: 'wo' })
    // 存在带空格信号后，权限检查落在它自己而不是 "pulse" 上。
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI008',
      deviceId: 'meter-mb-1',
      field: 'modbus.heartbeat.tagId',
      message: expect.stringContaining(' pulse '),
    }))

    catalog.tags[catalog.tags.length - 1].access = 'ro'
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])

    catalog.devices[2] = {
      ...catalog.devices[2],
      modbus: { ...catalog.devices[2].modbus!, heartbeat: { tagId: 'pulse', timeoutMs: 3000 } },
    }
    catalog.tags[catalog.tags.length - 1].access = 'wo'
    // 反向："pulse" 只匹配无空格信号，不受带空格的只写信号影响。
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('reports a cross-device heartbeat reference as HMI011', () => {
    const catalog = withHeartbeat('MB.Heartbeat')
    catalog.tags.push({
      ...catalog.tags[0],
      id: 'MB.Heartbeat',
      name: 'PLC 心跳',
      deviceId: 'sim-1',
      access: 'ro',
    })
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      deviceId: 'meter-mb-1',
      field: 'modbus.heartbeat.tagId',
      message: expect.stringContaining('必须属于数据源'),
    }))
  })

  it('reports a write-only heartbeat tag as HMI008', () => {
    const catalog = withHeartbeat('MB.Heartbeat')
    catalog.tags.push({
      ...catalog.tags[0],
      id: 'MB.Heartbeat',
      name: 'PLC 心跳',
      deviceId: 'meter-mb-1',
      access: 'wo',
    })
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI008',
      deviceId: 'meter-mb-1',
      field: 'modbus.heartbeat.tagId',
      message: expect.stringContaining('读权限'),
    }))
  })

  it('requires an integer timeout between 500 and 300000 ms', () => {
    const catalog = withHeartbeat('MB.Heartbeat')
    catalog.tags.push({
      ...catalog.tags[0],
      id: 'MB.Heartbeat',
      name: 'PLC 心跳',
      deviceId: 'meter-mb-1',
      access: 'rw',
      address: { modbus: { area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD' } },
    })
    for (const timeoutMs of [499, 300001, 3000.5, Number.NaN]) {
      catalog.devices[2] = {
        ...catalog.devices[2],
        modbus: { ...catalog.devices[2].modbus!, heartbeat: { tagId: 'MB.Heartbeat', timeoutMs } },
      }
      expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI001',
        deviceId: 'meter-mb-1',
        field: 'modbus.heartbeat.timeoutMs',
      }))
    }
    for (const timeoutMs of [500, 300000]) {
      catalog.devices[2] = {
        ...catalog.devices[2],
        modbus: { ...catalog.devices[2].modbus!, heartbeat: { tagId: 'MB.Heartbeat', timeoutMs } },
      }
      expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])
    }
  })
})

describe('Beckhoff ADS validation', () => {
  function validAds(): NonNullable<EditableDevice['ads']> {
    return {
      amsNetId: '127.0.0.1.1.1',
      adsPort: 851,
      timeoutMs: 2000,
      readBatchSize: 250,
      excludeSystemVars: true,
    }
  }

  function adsDevice(overrides: Partial<EditableDevice> = {}): EditableDevice {
    return {
      id: 'plc-ads-1',
      protocol: 'beckhoff-ads',
      enabled: false,
      pollIntervalMs: 1000,
      ads: validAds(),
      ...overrides,
    }
  }

  function deviceIssues(ads: EditableDevice['ads'], id = 'plc-ads-1') {
    const catalog = catalogFromVersion(tagsVersion())
    const device: EditableDevice = {
      id, protocol: 'beckhoff-ads', enabled: false, pollIntervalMs: 1000,
    }
    if (ads !== undefined) device.ads = ads
    catalog.devices.push(device)
    return validateCatalog(catalog).filter((issue) => issue.deviceId === id)
  }

  function adsTag(overrides: Partial<EditableTag> = {}): EditableTag {
    return {
      id: 'ADS.Temp',
      name: 'ADS 温度',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'plc-ads-1',
      address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } },
      ...overrides,
    }
  }

  function makeCatalog(tags: EditableTag[], devices: EditableDevice[] = [adsDevice()]): CatalogDraft {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.devices.push(...devices)
    catalog.tags.push(...tags)
    return catalog
  }

  it('accepts a valid beckhoff-ads device and ADS tag', () => {
    expect(deviceIssues(validAds())).toEqual([])
    expect(deviceIssues({ amsNetId: 'local', adsPort: 851 })).toEqual([])
    expect(deviceIssues({
      amsNetId: '192.168.1.30.1.1', adsPort: 65535,
      targetHost: '192.168.1.30', timeoutMs: 200, readBatchSize: 1,
    })).toEqual([])
    expect(deviceIssues({
      amsNetId: '1.0.0.0.0.1', adsPort: 1, timeoutMs: 30000, readBatchSize: 1000,
    })).toEqual([])

    const issues = validateCatalog(makeCatalog([adsTag()]))
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    expect(issues.filter((issue) => issue.code === 'HMI013')).toEqual([])
  })

  it('requires a valid amsNetId and adsPort on beckhoff-ads devices', () => {
    for (const amsNetId of [
      '', 'localhost', '127.0.0.1.1', '127.0.0.1.1.1.1', '256.0.0.0.0.0',
      '127.0.0.1.1.01', '127.0.0.1.1.1 ', 'LOCAL',
      '0.0.0.0.0.0', '255.255.255.255.255.255',
    ]) {
      expect(deviceIssues({ ...validAds(), amsNetId })).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_AMS_NET_ID',
        deviceId: 'plc-ads-1',
        field: 'ads.amsNetId',
      }))
    }
    expect(deviceIssues({ ...validAds(), amsNetId: '0.0.0.0.0.0' })).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'DEVICE_ADS_AMS_NET_ID',
      field: 'ads.amsNetId',
      message: expect.stringContaining('空 NetID'),
    }))
    expect(deviceIssues({ ...validAds(), amsNetId: '255.255.255.255.255.255' })).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'DEVICE_ADS_AMS_NET_ID',
      field: 'ads.amsNetId',
      message: expect.stringContaining('广播 NetID'),
    }))
    for (const ads of [
      { amsNetId: 'local' },
      { amsNetId: 'local', adsPort: 0 },
      { amsNetId: 'local', adsPort: 65536 },
      { amsNetId: 'local', adsPort: 851.5 },
      { amsNetId: 'local', adsPort: Number.NaN },
    ] as EditableDevice['ads'][]) {
      expect(deviceIssues(ads)).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_PORT',
        deviceId: 'plc-ads-1',
        field: 'ads.adsPort',
      }))
    }
    const missing = deviceIssues(undefined)
    expect(missing.map((issue) => issue.field)).toEqual(['ads.amsNetId', 'ads.adsPort'])
    for (const adsPort of [1, 851, 65535]) {
      expect(deviceIssues({ amsNetId: 'local', adsPort })).toEqual([])
    }
  })

  it('validates optional ADS targetHost, timeoutMs and readBatchSize', () => {
    for (const targetHost of ['', '   ', '\t', '\u0085', '\uFEFF']) {
      expect(deviceIssues({ ...validAds(), targetHost })).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_TARGET_HOST',
        field: 'ads.targetHost',
      }))
    }
    expect(deviceIssues({ ...validAds(), targetHost: 'plc-01.local' })).toEqual([])

    for (const timeoutMs of [199, 30001, 2000.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(deviceIssues({ ...validAds(), timeoutMs })).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_TIMEOUT',
        field: 'ads.timeoutMs',
      }))
    }
    for (const timeoutMs of [200, 2000, 30000]) {
      expect(deviceIssues({ ...validAds(), timeoutMs })).toEqual([])
    }

    for (const readBatchSize of [0, 1001, 1.5, Number.NaN]) {
      expect(deviceIssues({ ...validAds(), readBatchSize })).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_BATCH_SIZE',
        field: 'ads.readBatchSize',
      }))
    }
    for (const readBatchSize of [1, 250, 1000]) {
      expect(deviceIssues({ ...validAds(), readBatchSize })).toEqual([])
    }
  })

  it('requires address.ads on beckhoff-ads tags and forbids address.modbus', () => {
    for (const address of [undefined, {}, { s7: { spec: 'DB1.DBW0' } }]) {
      const issues = validateCatalog(makeCatalog([adsTag({ address })]))
      expect(issues).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI011',
        tagId: 'ADS.Temp',
        field: 'address.ads',
      }))
    }

    const conflict = validateCatalog(makeCatalog([adsTag({
      address: {
        ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' },
        modbus: { area: 'holdingRegister', offset: 0, rawType: 'float32', byteOrder: 'ABCD' },
      },
    })]))
    expect(conflict).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      tagId: 'ADS.Temp',
      field: 'address.modbus',
    }))
    expect(conflict.filter((issue) => issue.field === 'address.ads')).toEqual([])
  })

  it('validates ADS addresses even when the tag uses another protocol device', () => {
    const tag = adsTag({ id: 'SIM.Adr', deviceId: 'sim-1', address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } } })
    expect(validateCatalog(makeCatalog([tag])).filter((issue) => issue.severity === 'error')).toEqual([])
    const bad = adsTag({
      id: 'SIM.Bad', deviceId: 'sim-1',
      address: { ads: { symbolPath: 'GVL.Bad', rawType: 'LINT' } },
    })
    expect(validateCatalog(makeCatalog([bad]))).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'HMI011', tagId: 'SIM.Bad', field: 'address.ads.rawType',
    }))
  })

  it('rejects blank symbolPath, unsupported rawType and mismatched dataType as HMI011', () => {
    for (const symbolPath of ['', '   ', '\t\u3000', '\u0085']) {
      const issues = validateCatalog(makeCatalog([adsTag({
        address: { ads: { symbolPath, rawType: 'REAL' } },
      })]))
      expect(issues).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI011',
        tagId: 'ADS.Temp',
        field: 'address.ads.symbolPath',
      }))
    }
    const spacedPath = validateCatalog(makeCatalog([adsTag({
      address: { ads: { symbolPath: ' GVL.Temp ', rawType: 'REAL' } },
    })]))
    expect(spacedPath.filter((issue) => issue.field === 'address.ads.symbolPath')).toEqual([])

    for (const [rawType, pattern] of [
      ['LINT', /53 位|安全整数|精度/],
      ['ULINT', /53 位|安全整数|精度/],
      ['LWORD', /53 位|安全整数|精度/],
      ['WSTRING', /WSTRING|宽字符串/],
      ['TIME', /时间|暂不支持/],
      ['ARRAY[1..3] OF INT', /复合类型|未展开/],
      ['', /不能为空/],
    ] as const) {
      const issues = validateCatalog(makeCatalog([adsTag({
        address: { ads: { symbolPath: 'GVL.X', rawType } },
      })]))
      expect(issues).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI011',
        tagId: 'ADS.Temp',
        field: 'address.ads.rawType',
        message: expect.stringMatching(pattern),
      }))
    }

    const mismatch = validateCatalog(makeCatalog([adsTag({
      dataType: 'float64',
      address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } },
    })]))
    expect(mismatch).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      tagId: 'ADS.Temp',
      field: 'address.ads.rawType',
      message: expect.stringMatching(/REAL.*\bfloat\b.*\bdouble\b/),
    }))

    const matching = validateCatalog(makeCatalog([adsTag({
      dataType: 'float64',
      address: { ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' } },
    })]))
    expect(matching.filter((issue) => issue.field === 'address.ads.rawType')).toEqual([])
  })

  it('validates stringLength only for STRING and blocks conflicts with STRING(N)', () => {
    const stringTag = (rawType: string, stringLength?: number) => adsTag({
      dataType: 'string',
      address: {
        ads: stringLength === undefined
          ? { symbolPath: 'GVL.Name', rawType }
          : { symbolPath: 'GVL.Name', rawType, stringLength },
      },
    })

    expect(validateCatalog(makeCatalog([stringTag('STRING(64)', 64)])).filter((issue) => issue.severity === 'error')).toEqual([])
    expect(validateCatalog(makeCatalog([stringTag('STRING', 32)])).filter((issue) => issue.severity === 'error')).toEqual([])
    expect(validateCatalog(makeCatalog([stringTag('STRING')])).filter((issue) => issue.severity === 'error')).toEqual([])

    const conflict = validateCatalog(makeCatalog([stringTag('STRING(64)', 32)]))
    expect(conflict).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      tagId: 'ADS.Temp',
      field: 'address.ads.stringLength',
      message: expect.stringMatching(/冲突.*64|64.*冲突/),
    }))

    const numeric = validateCatalog(makeCatalog([adsTag({
      dataType: 'int16',
      address: { ads: { symbolPath: 'GVL.Count', rawType: 'INT', stringLength: 8 } },
    })]))
    expect(numeric).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      tagId: 'ADS.Temp',
      field: 'address.ads.stringLength',
      message: expect.stringContaining('仅可用于 STRING'),
    }))

    for (const stringLength of [0, 65536, 12.5]) {
      const issues = validateCatalog(makeCatalog([stringTag('STRING', stringLength)]))
      expect(issues).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'HMI011',
        tagId: 'ADS.Temp',
        field: 'address.ads.stringLength',
      }))
    }
  })

  it('warns HMI013 for duplicate symbols on the same device after trim and case folding', () => {
    const first = adsTag({ id: 'ADS.A', address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } } })
    const second = adsTag({ id: 'ADS.B', address: { ads: { symbolPath: ' gvl.temp ', rawType: 'REAL' } } })
    const issues = validateCatalog(makeCatalog([first, second]))
    const duplicates = issues.filter((issue) => issue.code === 'HMI013')
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toMatchObject({
      severity: 'warn',
      tagId: 'ADS.B',
      field: 'address.ads.symbolPath',
    })
    expect(duplicates[0].message).toContain('ADS.A')
    expect(duplicates[0].message).toContain('ADS.B')
    expect(duplicates[0].message).toContain('GVL.Temp')
    expect(hasBlockingIssue(issues)).toBe(false)

    const otherDeviceIssues = validateCatalog(makeCatalog([
      first,
      adsTag({
        id: 'ADS.C',
        deviceId: 'plc-ads-2',
        address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } },
      }),
    ], [adsDevice(), adsDevice({ id: 'plc-ads-2' })]))
    expect(otherDeviceIssues.filter((issue) => issue.code === 'HMI013')).toEqual([])

    const differentPath = validateCatalog(makeCatalog([
      first,
      adsTag({ id: 'ADS.D', address: { ads: { symbolPath: 'GVL.Other', rawType: 'REAL' } } }),
    ]))
    expect(differentPath.filter((issue) => issue.code === 'HMI013')).toEqual([])
  })

  it('normalizes ADS raw types and symbol paths with C#-compatible whitespace', () => {
    for (const rawType of ['\u0085REAL\u0085', '\uFEFF\u0085\uFEFFREAL']) {
      const issues = validateCatalog(makeCatalog([adsTag({
        address: { ads: { symbolPath: 'GVL.Temp', rawType } },
      })]))
      expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
    }

    expect(validateCatalog(makeCatalog([adsTag({
      dataType: 'string',
      address: { ads: { symbolPath: 'GVL.Name', rawType: '\uFEFF\u0085STRING(64)\u0085', stringLength: 64 } },
    })])).filter((issue) => issue.severity === 'error')).toEqual([])

    const first = adsTag({ id: 'ADS.A', address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } } })
    const second = adsTag({ id: 'ADS.B', address: { ads: { symbolPath: '\u0085GVL.Temp\u0085', rawType: 'REAL' } } })
    const duplicates = validateCatalog(makeCatalog([first, second])).filter((issue) => issue.code === 'HMI013')
    expect(duplicates).toHaveLength(1)
    expect(duplicates[0]).toMatchObject({
      severity: 'warn', tagId: 'ADS.B', field: 'address.ads.symbolPath',
    })
    expect(duplicates[0].message).toContain('「GVL.Temp」')

    const paddedFirst = adsTag({
      id: 'ADS.C', address: { ads: { symbolPath: '\uFEFFgvl.temp\u0085', rawType: 'REAL' } },
    })
    const paddedSecond = adsTag({
      id: 'ADS.D', address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL' } },
    })
    const reversed = validateCatalog(makeCatalog([paddedFirst, paddedSecond])).filter((issue) => issue.code === 'HMI013')
    expect(reversed).toHaveLength(1)
    expect(reversed[0]).toMatchObject({
      severity: 'warn', tagId: 'ADS.D', field: 'address.ads.symbolPath',
    })
    expect(reversed[0].message).toContain('「gvl.temp」')
    expect(reversed[0].message).not.toMatch(/[\u0085\uFEFF]/)
  })

  it('does not double-report invalid STRING(0) padded with NEL when stringLength is set', () => {
    const issues = validateCatalog(makeCatalog([adsTag({
      dataType: 'string',
      address: { ads: { symbolPath: 'GVL.Name', rawType: '\u0085STRING(0)', stringLength: 10 } },
    })]))
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([
      expect.objectContaining({
        severity: 'error', code: 'HMI011', tagId: 'ADS.Temp', field: 'address.ads.rawType',
      }),
    ])
  })

  it('validates sourceIndexGroup and sourceIndexOffset as unsigned 32-bit integers', () => {
    for (const field of ['sourceIndexGroup', 'sourceIndexOffset'] as const) {
      for (const value of [0, 4294967295]) {
        const issues = validateCatalog(makeCatalog([adsTag({
          address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL', [field]: value } },
        })]))
        expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
      }
      for (const value of [-1, 4294967296, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const issues = validateCatalog(makeCatalog([adsTag({
          address: { ads: { symbolPath: 'GVL.Temp', rawType: 'REAL', [field]: value } },
        })]))
        expect(issues).toContainEqual(expect.objectContaining({
          severity: 'error',
          code: 'HMI011',
          tagId: 'ADS.Temp',
          field: `address.ads.${field}`,
        }))
      }
    }
  })

  it('rejects ads blocks on non-ADS devices and modbus or s7 blocks on ADS devices', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.devices[0] = { ...catalog.devices[0], ads: validAds() }
    expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      deviceId: 'sim-1',
      field: 'ads',
    }))

    const withModbus = validateCatalog(makeCatalog([], [adsDevice({
      modbus: { host: '192.168.1.20', port: 502, unitId: 1 },
    })]))
    expect(withModbus).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      deviceId: 'plc-ads-1',
      field: 'modbus',
    }))

    const withS7 = validateCatalog(makeCatalog([], [adsDevice({
      s7: { cpu: 'S71500', host: '192.168.1.10', rack: 0, slot: 1 },
    })]))
    expect(withS7).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      deviceId: 'plc-ads-1',
      field: 's7',
    }))
  })

  it('requires ADS excludeSystemVars to be a boolean when present', () => {
    for (const excludeSystemVars of ['true', 1, null, {}] as unknown as boolean[]) {
      expect(deviceIssues({ ...validAds(), excludeSystemVars })).toContainEqual(expect.objectContaining({
        severity: 'error',
        code: 'DEVICE_ADS_EXCLUDE_SYSTEM_VARS',
        deviceId: 'plc-ads-1',
        field: 'ads.excludeSystemVars',
      }))
    }
    const omitting = validAds()
    delete omitting.excludeSystemVars
    for (const ads of [{ ...validAds(), excludeSystemVars: true }, { ...validAds(), excludeSystemVars: false }, omitting]) {
      expect(deviceIssues(ads)).toEqual([])
    }
  })
})

describe('Phase 11 write policy validation', () => {
  function writeTag(overrides: Partial<EditableTag> = {}): EditableTag {
    return {
      id: 'T02.Temp1',
      name: 'T02 上层油温',
      dataType: 'float32',
      access: 'rw',
      deviceId: 'sim-1',
      allowWrite: true,
      writeLimits: { min: 0, max: 100 },
      ...overrides,
    }
  }

  it('accepts a valid numeric allowWrite policy and readable bool interlocks', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0] = writeTag({
      address: { s7: { spec: 'DB1.DBW6' } },
      interlocks: ['T02.PressureOk'],
    })
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('allows draft rw numeric tags without blocking save while still reporting invalid Modbus writeFunc', () => {
    const missingLimits = catalogFromVersion(tagsVersion())
    missingLimits.tags[0] = writeTag({ writeLimits: { min: 0 } })
    expect(validateCatalog(missingLimits).filter((issue) => issue.code === 'HMI_WRITE_POLICY')).toEqual([])

    const badFunc = catalogFromVersion(tagsVersion())
    badFunc.tags[0] = writeTag({
      deviceId: 'meter-mb-1',
      address: { modbus: { area: 'holdingRegister', offset: 1, rawType: 'uint16', writeFunc: 'fc05' } },
    })
    expect(validateCatalog(badFunc)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'TAG_MODBUS_WRITE_FUNC',
      tagId: 'T02.Temp1',
    }))
  })

  it('matches Modbus TCP writeFunc checks to area and register width via address validation', () => {
    const cases = [
      ['coil', 'bool', 'fc05', true],
      ['coil', 'bool', 'fc16', false],
      ['holdingRegister', 'uint16', 'fc06', true],
      ['holdingRegister', 'uint16', 'fc16', true],
      ['holdingRegister', 'float32', 'fc16', true],
      ['holdingRegister', 'float32', 'fc06', false],
      ['inputRegister', 'uint16', 'fc16', false],
    ] as const
    for (const [area, dataType, writeFunc, valid] of cases) {
      const tag = writeTag({
        deviceId: 'meter-mb-1',
        dataType,
        initialValue: dataType === 'bool' ? true : 1,
        writeLimits: dataType === 'bool' ? undefined : { min: 0, max: 100 },
        address: { modbus: { area, offset: 1, writeFunc } },
      })
      const catalog = catalogFromVersion(tagsVersion())
      catalog.tags[0] = tag
      const issues = validateCatalog(catalog).filter((issue) =>
        issue.code === 'TAG_MODBUS_WRITE_FUNC' || issue.code === 'TAG_MODBUS_AREA',
      )
      if (valid) expect(issues, `${area} ${dataType} ${writeFunc}`).toEqual([])
      else expect(issues.length, `${area} ${dataType} ${writeFunc}`).toBeGreaterThanOrEqual(1)
    }
  })

  it('does not require write limits when allowWrite is absent or false', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0] = { ...catalog.tags[0], access: 'rw', allowWrite: false, writeLimits: { min: 0 } }
    expect(validateCatalog(catalog).filter((issue) => issue.code === 'HMI_WRITE_POLICY')).toEqual([])
  })

  it('allows bool allowWrite without writeLimits when access permits writing', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[1] = {
      ...catalog.tags[1],
      access: 'rw',
      allowWrite: true,
      writeLimits: undefined,
      interlocks: undefined,
    }
    expect(validateCatalog(catalog).filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('reports HMI001 for non-numeric, non-finite or misordered writeLimits', () => {
    const invalid: EditableTag[] = [
      writeTag({ dataType: 'bool', initialValue: true }),
      writeTag({ writeLimits: { min: 10, max: 5 } }),
      writeTag({ writeLimits: { min: 0, step: 0 } }),
      writeTag({ writeLimits: { min: Number.NaN } }),
      writeTag({ writeLimits: {} }),
    ]
    for (const tag of invalid) {
      const catalog = catalogFromVersion(tagsVersion())
      catalog.tags[0] = tag
      expect(validateCatalog(catalog).filter((issue) => issue.tagId === tag.id && issue.code === 'HMI001'))
        .not.toEqual([])
    }
  })

  it('reports HMI006, HMI_INTERLOCK_TARGET and HMI008 for invalid interlock references', () => {
    const catalog = catalogFromVersion(tagsVersion())
    catalog.tags[0] = writeTag({
      interlocks: [' ', 'T02.Missing', 'T02.Temp1', 'T02.PressureOk', 'T02.NumericGate', 'T02.WriteGate'],
    })
    catalog.tags.push(
      {
        ...catalog.tags[0],
        id: 'T02.NumericGate',
        dataType: 'float32',
        access: 'ro',
        initialValue: 1,
        allowWrite: undefined,
        writeLimits: undefined,
        interlocks: undefined,
      },
      {
        ...catalog.tags[0],
        id: 'T02.WriteGate',
        dataType: 'bool',
        access: 'wo',
        initialValue: true,
        allowWrite: undefined,
        writeLimits: undefined,
        interlocks: undefined,
      },
    )
    const issues = validateCatalog(catalog)
    const byCode = (code: string) => issues
      .filter((issue) => issue.tagId === 'T02.Temp1' && issue.code === code)
      .map((issue) => issue.field)
    expect(byCode('HMI006')).toEqual(['interlocks.0', 'interlocks.1'])
    expect(byCode('HMI_INTERLOCK_TARGET')).toEqual(['interlocks.2'])
    expect(byCode('HMI008')).toEqual(['interlocks.4', 'interlocks.5'])
  })
})

describe('Modbus 寄存器按位解析校验', () => {
  function bitCatalog(): CatalogDraft {
    return {
      schemaVersion: '1.0',
      devices: [{
        id: 'mb-1', protocol: 'modbus-tcp', enabled: true,
        modbus: { host: '127.0.0.1', port: 502, unitId: 1 },
      }],
      tags: [],
    }
  }

  function bitTag(
    id: string,
    bitOffset: number,
    over: Partial<EditableTag> = {},
  ): EditableTag {
    return {
      id,
      name: id,
      dataType: 'bool',
      access: 'ro',
      deviceId: 'mb-1',
      initialValue: false,
      address: {
        modbus: {
          area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset,
        },
      },
      ...over,
    }
  }

  it('allows multiple bits in one register and keeps clean catalogs issue-free', () => {
    const catalog = bitCatalog()
    catalog.tags = [
      bitTag('B0', 0),
      bitTag('B15', 15),
      bitTag('B7', 7),
    ]
    expect(validateCatalog(catalog)).toEqual([])
  })

  it('warns when the same register bit is reused, naming the bit', () => {
    const catalog = bitCatalog()
    catalog.tags = [bitTag('A', 3), bitTag('B', 3)]
    const issues = validateCatalog(catalog)
    expect(issues).toContainEqual(expect.objectContaining({
      severity: 'warn',
      code: 'HMI013',
      tagId: 'B',
      field: 'address.modbus.bitOffset',
      message: expect.stringContaining('在 100.bit3 位重复'),
    }))
    expect(hasBlockingIssue(issues)).toBe(false)
  })

  it('warns when a word-exclusive tag covers register bit tags', () => {
    const catalog = bitCatalog()
    catalog.tags = [
      {
        id: 'Word', name: '状态字', dataType: 'uint16', access: 'ro', deviceId: 'mb-1',
        initialValue: 0,
        address: {
          modbus: {
            area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          },
        },
      },
      bitTag('B3', 3),
      bitTag('B4', 4),
    ]
    const issues = validateCatalog(catalog)
    const overlaps = issues.filter((issue) => issue.code === 'HMI013')
    expect(overlaps).toHaveLength(2)
    for (const overlap of overlaps) {
      expect(overlap.message).toContain('Word')
      expect(overlap.message).toContain('寄存器第')
      expect(overlap.severity).toBe('warn')
    }
    expect(overlaps.map((issue) => issue.tagId).sort()).toEqual(['B3', 'B4'])
  })

  it('reports invalid bitOffset and register bit field constraints as errors', () => {
    const invalidRange = bitCatalog()
    invalidRange.tags = [bitTag('BAD.RANGE', 16)]
    expect(validateCatalog(invalidRange)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'TAG_MODBUS_BIT_OFFSET',
      tagId: 'BAD.RANGE',
      field: 'address.modbus.bitOffset',
    }))

    const bitArea = bitCatalog()
    bitArea.tags = [{
      ...bitTag('BAD.COIL', 3),
      address: { modbus: { area: 'coil', offset: 5, bitOffset: 3 } },
    }]
    expect(validateCatalog(bitArea)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'TAG_MODBUS_BIT_OFFSET',
      tagId: 'BAD.COIL',
      field: 'address.modbus.bitOffset',
    }))

    const nonBool = bitCatalog()
    nonBool.tags = [bitTag('BAD.TYPE', 3, { dataType: 'float32', initialValue: 1 })]
    expect(validateCatalog(nonBool)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'TAG_MODBUS_DATA_TYPE',
      tagId: 'BAD.TYPE',
      field: 'address.modbus.dataType',
    }))

    const rawType = bitCatalog()
    rawType.tags = [bitTag('BAD.RAW', 3, {
      address: {
        modbus: {
          area: 'holdingRegister', offset: 100, rawType: 'int32', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 3,
        },
      },
    })]
    expect(validateCatalog(rawType)).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_RAW_TYPE', tagId: 'BAD.RAW',
    }))

    const scaleBias = bitCatalog()
    scaleBias.tags = [bitTag('BAD.SCALE', 3, {
      address: {
        modbus: {
          area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 2, bias: 1, bitOffset: 3,
        },
      },
    })]
    const scaleIssues = validateCatalog(scaleBias)
    expect(scaleIssues).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_SCALE', tagId: 'BAD.SCALE',
    }))
    expect(scaleIssues).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_BIAS', tagId: 'BAD.SCALE',
    }))

    const writeFunc = bitCatalog()
    writeFunc.tags = [bitTag('BAD.WRITE', 3, {
      access: 'rw',
      address: {
        modbus: {
          area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, writeFunc: 'fc06', bitOffset: 3,
        },
      },
    })]
    expect(validateCatalog(writeFunc)).toContainEqual(expect.objectContaining({
      severity: 'error', code: 'TAG_MODBUS_WRITE_FUNC', tagId: 'BAD.WRITE',
    }))
  })

  it('blocks wo access and allowWrite on register bit signals', () => {
    const wo = bitCatalog()
    wo.tags = [bitTag('BIT.WO', 3, { access: 'wo' })]
    expect(validateCatalog(wo)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      tagId: 'BIT.WO',
      field: 'access',
      message: expect.stringContaining('只写'),
    }))

    const rwBit = bitCatalog()
    rwBit.tags = [bitTag('BIT.WRITE', 3, { access: 'rw' })]
    expect(validateCatalog(rwBit)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI_WRITE_POLICY',
      tagId: 'BIT.WRITE',
      field: 'access',
      message: expect.stringContaining('禁止设为可写权限'),
    }))
  })
})

describe('Phase 12 写入角色与许可条件校验', () => {
  function restrictedCatalog(): CatalogDraft {
    const catalog = catalogFromVersion(tagsVersion())
    // 停用数据源不会自动解除许可条件或联锁绑定。
    catalog.devices[0] = { ...catalog.devices[0], enabled: false }
    catalog.tags[0] = {
      ...catalog.tags[0],
      access: 'rw',
      allowWrite: true,
      writeLimits: { min: 0, max: 100 },
      minWriteRole: 'engineer',
      permissives: [' T02.PressureOk ', 'T02.Permit2'],
      interlocks: ['T02.Gate'],
    }
    catalog.tags.push(
      { ...catalog.tags[1], id: ' T02.PressureOk ', name: '带空格许可', access: 'ro' },
      { ...catalog.tags[1], id: 'T02.Permit2', name: '第二许可', access: 'ro' },
      { ...catalog.tags[1], id: 'T02.Gate', name: '联锁正常', access: 'ro' },
    )
    return catalog
  }

  it('accepts minWriteRole and exact read-only bool permissives even on a disabled source', () => {
    const catalog = restrictedCatalog()
    const issues = validateCatalog(catalog)
    expect(issues.filter((issue) => issue.severity === 'error')).toEqual([])
  })

  it('rejects invalid minWriteRole and self, missing, non-ro-bool or overlapping permissives', () => {
    const invalidRole = restrictedCatalog()
    invalidRole.tags[0].minWriteRole = 'guest' as never
    expect(validateCatalog(invalidRole)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI_WRITE_POLICY',
      tagId: 'T02.Temp1',
      field: 'minWriteRole',
    }))

    const self = restrictedCatalog()
    self.tags[0].permissives = ['T02.Temp1']
    expect(validateCatalog(self)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI_PERMISSIVE_TARGET',
      tagId: 'T02.Temp1',
      field: 'permissives.0',
    }))

    for (const [permissives, code] of [
      [['T02.Missing'], 'HMI006'],
      [['   '], 'HMI006'],
      [['GEN.Speed'], 'HMI008'],
    ] as const) {
      const catalog = restrictedCatalog()
      catalog.tags[0].permissives = [...permissives]
      expect(validateCatalog(catalog)).toContainEqual(expect.objectContaining({
        severity: 'error',
        code,
        tagId: 'T02.Temp1',
        field: 'permissives.0',
      }))
    }

    const exactMissing = restrictedCatalog()
    exactMissing.tags = exactMissing.tags.filter((tag) => tag.id !== ' T02.PressureOk ')
    exactMissing.tags[0].permissives = [' T02.PressureOk ']
    expect(validateCatalog(exactMissing)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI006',
      tagId: 'T02.Temp1',
      field: 'permissives.0',
      message: expect.stringContaining(' T02.PressureOk '),
    }))

    const rwBool = restrictedCatalog()
    rwBool.tags.find((tag) => tag.id === 'T02.Permit2')!.access = 'rw'
    expect(validateCatalog(rwBool)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI008',
      tagId: 'T02.Temp1',
      field: 'permissives.1',
      message: expect.stringContaining('只读布尔'),
    }))

    const overlap = restrictedCatalog()
    overlap.tags[0].interlocks = ['T02.Permit2']
    expect(validateCatalog(overlap)).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI_WRITE_POLICY_CONFLICT',
      tagId: 'T02.Temp1',
      field: 'permissives.1',
    }))
  })
})
