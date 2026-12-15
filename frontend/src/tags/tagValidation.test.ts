import { describe, expect, it } from 'vitest'
import type { TagHistory } from '../contracts'
import { catalogFromVersion, removeTag, toTagsJson, upsertTag } from './tagDraft'
import { countIssues, hasBlockingIssue, issuesFromDiagnostics, saveSummary, validateCatalog, validateDraftScreen } from './tagValidation'
import { draftScreen, tagsVersion } from './tagFixtures'

describe('local catalog validation', () => {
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
    expect(issues[0].message).toContain('nodes[0]')
    expect(countIssues(issues)).toEqual({ errors: 1, warnings: 1 })
  })

  it('summarizes a full-catalog save instead of only the filtered rows', () => {
    const catalog = catalogFromVersion(tagsVersion())
    const summary = saveSummary(catalog, {
      addedTags: ['A'], modifiedTags: ['B'], removedTags: [], addedDevices: [], modifiedDevices: [], removedDevices: [],
    })
    expect(summary).toContain('3 条信号')
    expect(summary).toContain('2 条信号变更')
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
    const template = { ...catalog.tags[0], name: '心跳', deviceId: 'meter-mb-1', access: 'ro' as const }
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
      message: expect.stringContaining('必须属于设备'),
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
