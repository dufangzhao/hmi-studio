import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type { TagsJson } from '../contracts'
import { buildAutoMapping } from './import/columns'
import { buildTagCatalogCsv, restoreTagCsvText } from './import/csv'
import { buildTagImportPreview } from './import/merge'
import type { ParsedTagRow, ParsedTagSheet } from './import/types'
import { buildTagCatalogXlsx } from './import/xlsx'
import { applyTagPatch, deviceDefaults, formatDeviceEndpoint, type EditableDevice, type EditableTag } from './tagDraft'
import { deviceFormFromDevice, hasLiveWritePolicy, newDeviceForm, parseDeviceForm, patchFromForm, tagFormFromTag } from './tagForm'
import { validateCatalog } from './tagValidation'

const s7Device: EditableDevice = {
  id: 'plc-s7',
  protocol: 's7',
  enabled: true,
  pollIntervalMs: 500,
  s7: {
    cpu: 'S7-1500',
    host: '192.168.10.20',
    port: 102,
    rack: 0,
    slot: 1,
    timeoutMs: 3000,
    heartbeat: { tagId: 'PLC.Heartbeat', timeoutMs: 5000 },
  },
}

const s7NumericTag: EditableTag = {
  id: 'S7.Torque',
  name: '扭矩',
  deviceId: 'plc-s7',
  dataType: 'float32',
  access: 'ro',
  address: { s7: { spec: 'DB1.DBD4', scale: 0.1, bias: -2 } },
}

const s7StringTag: EditableTag = {
  id: 'S7.Recipe',
  name: '配方名',
  deviceId: 'plc-s7',
  dataType: 'string',
  access: 'ro',
  address: { s7: { spec: 'DB1.DBS16', stringLength: 20 } },
}

describe('S7 device & tag draft/form/validation', () => {
  it('provides S7-1500, port 102 and timeoutMs 3000 defaults and formats non-default port', () => {
    const defaults = deviceDefaults('s7', 'plc-1')
    expect(defaults.s7).toEqual({ cpu: 'S7-1500', host: '', rack: 0, slot: 1, port: 102, timeoutMs: 3000 })
    expect(formatDeviceEndpoint(s7Device)).toBe('192.168.10.20 · CPU S7-1500 · 机架 0 / 槽 1')
    expect(formatDeviceEndpoint({ ...s7Device, s7: { ...s7Device.s7!, port: 1102 } }))
      .toBe('192.168.10.20:1102 · CPU S7-1500 · 机架 0 / 槽 1')
  })

  it('round-trips S7 device parameters including cpu, port, timeoutMs and heartbeat', () => {
    const form = deviceFormFromDevice(s7Device)
    expect(form).toMatchObject({
      s7cpu: 'S7-1500',
      s7host: '192.168.10.20',
      s7port: '102',
      s7rack: '0',
      s7slot: '1',
      s7timeoutMs: '3000',
      heartbeatTagId: 'PLC.Heartbeat',
      heartbeatTimeoutMs: '5000',
    })
    const parsed = parseDeviceForm(form, s7Device.id)
    expect(parsed.errors).toEqual([])
    expect(parsed.device?.s7).toEqual(s7Device.s7)

    const fresh = newDeviceForm('s7', 's7-200')
    expect(fresh.s7cpu).toBe('S7-1500')
    expect(fresh.s7port).toBe('102')
    expect(fresh.s7timeoutMs).toBe('3000')
  })

  it('validates S7 device port, rack, slot, timeoutMs and heartbeat bounds', () => {
    const base = deviceFormFromDevice(s7Device)
    const bad = parseDeviceForm({
      ...base,
      s7port: '70000',
      s7rack: '8',
      s7slot: '32',
      s7timeoutMs: '100',
      heartbeatTimeoutMs: '200',
    }, s7Device.id)
    expect(bad.device).toBeNull()
    expect(bad.errors.map((issue) => issue.field)).toEqual(expect.arrayContaining([
      'device.s7port', 'device.s7rack', 'device.s7slot', 'device.s7timeoutMs', 'device.heartbeatTimeoutMs',
    ]))
  })

  it('round-trips and patches S7 tag stringLength, scale and bias cleanly', () => {
    const numForm = tagFormFromTag(s7NumericTag)
    expect(numForm).toMatchObject({ s7: 'DB1.DBD4', s7Scale: '0.1', s7Bias: '-2', s7StringLength: '' })
    const noChange = patchFromForm(numForm, s7NumericTag, s7Device)
    expect(noChange.errors).toEqual([])
    expect(noChange.patch).toEqual({})

    const updated = patchFromForm({ ...numForm, s7Scale: '0.5', s7Bias: '' }, s7NumericTag, s7Device)
    expect(updated.errors).toEqual([])
    const merged = applyTagPatch(s7NumericTag, updated.patch)
    expect(merged.address?.s7).toEqual({ spec: 'DB1.DBD4', scale: 0.5 })

    const zeroScale = patchFromForm({ ...numForm, s7Scale: '0' }, s7NumericTag, s7Device)
    expect(zeroScale.errors).toContainEqual(expect.objectContaining({ field: 's7Scale' }))

    const strForm = tagFormFromTag(s7StringTag)
    expect(strForm).toMatchObject({ s7: 'DB1.DBS16', s7StringLength: '20' })
    const conflictLen = patchFromForm({ ...strForm, s7: 'DB1.DBS16.32', s7StringLength: '20' }, s7StringTag, s7Device)
    expect(conflictLen.errors).toContainEqual(expect.objectContaining({ field: 's7StringLength' }))
    const matchingLen = patchFromForm({ ...strForm, s7: 'DB1.DBS16.20', s7StringLength: '20' }, s7StringTag, s7Device)
    expect(matchingLen.errors).toEqual([])
  })

  it('validates S7 catalog devices and tags including S7 heartbeat references', () => {
    const heartbeatTag: EditableTag = {
      id: 'PLC.Heartbeat', name: 'PLC 心跳', deviceId: 'plc-s7', dataType: 'uint16', access: 'ro',
      address: { s7: { spec: 'DB1.DBW0' } },
    }
    const ok = validateCatalog({
      schemaVersion: '1.0',
      devices: [s7Device],
      tags: [heartbeatTag, s7NumericTag, s7StringTag],
    })
    expect(ok).toEqual([])

    const bad = validateCatalog({
      schemaVersion: '1.0',
      devices: [{ ...s7Device, s7: { ...s7Device.s7!, port: 0, timeoutMs: 50, heartbeat: { tagId: 'Missing.Hb', timeoutMs: 5000 } } }],
      tags: [
        { ...s7NumericTag, address: { s7: { spec: 'DB1.DBD4', scale: 0, stringLength: 10 } } },
        { ...s7StringTag, address: { s7: { spec: 'DB1.DBS16.10', stringLength: 20 } } },
      ],
    })
    expect(bad.map((issue) => issue.field)).toEqual(expect.arrayContaining([
      's7.port', 's7.timeoutMs', 's7.heartbeat.tagId', 'address.s7.scale', 'address.s7.stringLength',
    ]))
  })

  it('matches backend S7 validation parity for addresses, data types, I-area readonly, CPU and IPv4 hosts', () => {
    const validCatalog = validateCatalog({
      schemaVersion: '1.0',
      devices: [{ ...s7Device, s7: { ...s7Device.s7!, host: '127.0.0.1', heartbeat: undefined } }],
      tags: [
        { id: 'T.Bool', name: '开关', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: '%DB1.DBX0.0' } } },
        { id: 'T.Str', name: '文本', deviceId: 'plc-s7', dataType: 'string', access: 'ro', address: { s7: { spec: 'DB1.DBS16.20' } } },
      ],
    })
    expect(validCatalog).toEqual([])

    // Invalid S7 device CPU and hosts
    const baseDeviceForm = deviceFormFromDevice({ ...s7Device, s7: { ...s7Device.s7!, heartbeat: undefined } })
    expect(parseDeviceForm({ ...baseDeviceForm, s7cpu: 'S7-9999' }, 'plc-s7').errors).toContainEqual(
      expect.objectContaining({ field: 'device.s7cpu' }),
    )
    for (const badHost of ['localhost', '0.0.0.0', '255.255.255.255', '192.168.01.1', '::1']) {
      expect(parseDeviceForm({ ...baseDeviceForm, s7host: badHost }, 'plc-s7').errors, badHost).toContainEqual(
        expect.objectContaining({ field: 'device.s7host' }),
      )
      expect(validateCatalog({
        schemaVersion: '1.0',
        devices: [{ ...s7Device, s7: { ...s7Device.s7!, host: badHost, heartbeat: undefined } }],
        tags: [],
      }), badHost).toContainEqual(expect.objectContaining({ field: 's7.host' }))
    }

    // Invalid S7 tags rejected consistently by both validateCatalog and patchFromForm
    const badTags: EditableTag[] = [
      { id: 'B1', name: 'B1', deviceId: 'plc-s7', dataType: 'uint16', access: 'ro', address: { s7: { spec: 'DBW2' } } },
      { id: 'B2', name: 'B2', deviceId: 'plc-s7', dataType: 'int16', access: 'ro', address: { s7: { spec: 'DB65536.DBW0' } } },
      { id: 'B3', name: 'B3', deviceId: 'plc-s7', dataType: 'uint16', access: 'ro', address: { s7: { spec: 'DB1.DBW2097151' } } },
      { id: 'B4', name: 'B4', deviceId: 'plc-s7', dataType: 'string', access: 'ro', address: { s7: { spec: 'DB1.DBS16' } } },
      { id: 'B5', name: 'B5', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: 'DB1.DBS16.20' } } },
      { id: 'B6', name: 'B6', deviceId: 'plc-s7', dataType: 'float32', access: 'ro', address: { s7: { spec: 'MW2' } } },
      { id: 'B7', name: 'B7', deviceId: 'plc-s7', dataType: 'bool', access: 'ro' },
      { id: 'B8', name: 'B8', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: 'I1.1', scale: 2 } } },
      { id: 'B9', name: 'B9', deviceId: 'plc-s7', dataType: 'bool', access: 'rw', address: { s7: { spec: 'I0.0' } } },
    ]
    for (const tag of badTags) {
      const catIssues = validateCatalog({
        schemaVersion: '1.0',
        devices: [{ ...s7Device, s7: { ...s7Device.s7!, heartbeat: undefined } }],
        tags: [tag],
      }).filter((i) => i.severity === 'error')
      expect(catIssues.length, `validateCatalog(${tag.id})`).toBeGreaterThan(0)
      const formRes = patchFromForm(tagFormFromTag(tag), tag, s7Device)
      expect(formRes.errors.length, `patchFromForm(${tag.id})`).toBeGreaterThan(0)
    }
    expect(hasLiveWritePolicy(s7Device, badTags[8])).toBe(false)
    expect(hasLiveWritePolicy(s7Device, {
      id: 'OK.Q', deviceId: 'plc-s7', dataType: 'bool', access: 'rw', address: { s7: { spec: 'Q0.0' } },
    })).toBe(true)
  })

  it('round-trips S7 scale, bias, stringLength and DB1.DBS16.20 through CSV export and re-import into empty catalog', () => {
    const source: TagsJson = {
      schemaVersion: '1.0',
      devices: [{
        id: 'plc-s7',
        protocol: 's7',
        enabled: true,
        pollIntervalMs: 1000,
        s7: { cpu: 'S7-1200', host: '192.168.10.20', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }],
      tags: [
        {
          id: 'S7.Scaled',
          name: '缩放模拟量',
          deviceId: 'plc-s7',
          dataType: 'float32',
          access: 'ro',
          address: { s7: { spec: 'DB1.DBD8', scale: 0.1, bias: 3 } },
        },
        {
          id: 'S7.TextInline',
          name: '内联长度字符串',
          deviceId: 'plc-s7',
          dataType: 'string',
          access: 'ro',
          address: { s7: { spec: 'DB1.DBS16.20' } },
        },
        {
          id: 'S7.TextField',
          name: '独立长度字符串',
          deviceId: 'plc-s7',
          dataType: 'string',
          access: 'ro',
          address: { s7: { spec: 'DB1.DBS40', stringLength: 32 } },
        },
      ],
    }

    const csvText = buildTagCatalogCsv(source).replace(/^\uFEFF/, '')
    const lines = csvText.trimEnd().split(/\r?\n/)
    const parseLine = (line: string): string[] => {
      const cells: string[] = []
      let cur = ''
      let inQuotes = false
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]
        if (inQuotes) {
          if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1 }
          else if (ch === '"') inQuotes = false
          else cur += ch
        } else if (ch === '"') inQuotes = true
        else if (ch === ',') { cells.push(cur); cur = '' }
        else cur += ch
      }
      cells.push(cur)
      return cells
    }
    const rawSheet: ParsedTagSheet = {
      sheets: ['CSV'],
      sheetIndex: 0,
      rows: lines.map((line, index) => ({ rowNumber: index + 1, cells: parseLine(line) })),
      warnings: [],
    }
    const sheet = restoreTagCsvText(rawSheet)
    const mapping = buildAutoMapping(sheet.rows, 0, sheet.sheets, 0)
    const preview = buildTagImportPreview({
      catalog: { ...source, tags: [] },
      rows: sheet.rows,
      headerRowIndex: 0,
      mapping,
    })
    expect(preview.blockers).toEqual([])
    expect(preview.errors).toEqual([])
    expect(preview.applicable).toBe(true)
    expect(preview.catalog.tags.find((t) => t.id === 'S7.Scaled')?.address?.s7).toEqual({
      spec: 'DB1.DBD8',
      scale: 0.1,
      bias: 3,
    })
    expect(preview.catalog.tags.find((t) => t.id === 'S7.TextInline')?.address?.s7).toEqual({
      spec: 'DB1.DBS16.20',
    })
    expect(preview.catalog.tags.find((t) => t.id === 'S7.TextField')?.address?.s7).toEqual({
      spec: 'DB1.DBS40',
      stringLength: 32,
    })
  })

  it.each(['CSV', 'Excel'] as const)(
    'Xiangyang CRRC real catalog round-trips losslessly into an empty catalog via %s including all derived conflict rules (P1-7)',
    async (kind) => {
      const xiangyangPath = resolve(process.cwd(), '../projects/xiangyang-crrc/tags.json')
      const source = JSON.parse(readFileSync(xiangyangPath, 'utf8')) as TagsJson

      const parseCsvLine = (line: string): string[] => {
        const cells: string[] = []
        let cur = ''
        let inQuotes = false
        for (let i = 0; i < line.length; i++) {
          const ch = line[i]
          if (inQuotes) {
            if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1 }
            else if (ch === '"') inQuotes = false
            else cur += ch
          } else if (ch === '"') inQuotes = true
          else if (ch === ',') { cells.push(cur); cur = '' }
          else cur += ch
        }
        cells.push(cur)
        return cells
      }

      const readXlsxRows = async (blob: Blob): Promise<ParsedTagRow[]> => {
        const bytes = Buffer.from(await blob.arrayBuffer())
        let p = 0
        while (bytes.readUInt32LE(p) === 0x04034b50) {
          const size = bytes.readUInt32LE(p + 18)
          const start = p + 30 + bytes.readUInt16LE(p + 26)
          const name = bytes.toString('utf8', p + 30, start)
          p = start + size
          if (name !== 'xl/worksheets/sheet1.xml') continue
          const xml = inflateRawSync(bytes.subarray(start, p)).toString('utf8')
          return [...xml.matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)].map(([, n, content]) => {
            const cells: string[] = []
            for (const [, col, text] of content.matchAll(/<c r="([A-Z]+)\d+" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t>/g)) {
              const index = [...col].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
              cells[index - 1] = text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
            }
            return { rowNumber: Number(n), cells }
          })
        }
        throw new Error('Missing worksheet')
      }

      let rows: ParsedTagRow[]
      if (kind === 'CSV') {
        const csvText = buildTagCatalogCsv(source).replace(/^\uFEFF/, '')
        const lines = csvText.trimEnd().split(/\r?\n/)
        const rawSheet: ParsedTagSheet = {
          sheets: ['CSV'],
          sheetIndex: 0,
          rows: lines.map((line, index) => ({ rowNumber: index + 1, cells: parseCsvLine(line) })),
          warnings: [],
        }
        rows = restoreTagCsvText(rawSheet).rows
      } else {
        rows = await readXlsxRows(await buildTagCatalogXlsx(source))
      }

      const mapping = buildAutoMapping(rows, 0)
      const preview = buildTagImportPreview({
        catalog: { schemaVersion: '1.0', devices: source.devices, tags: [] },
        rows,
        headerRowIndex: 0,
        mapping,
      })

      expect(preview.blockers).toEqual([])
      expect(preview.errors).toEqual([])
      expect(preview.applicable).toBe(true)
      expect(preview.catalog.tags).toHaveLength(source.tags.length)

      for (const derivedId of [
        'S1.3DB.KM_CONFLICT',
        'R1.1GB.KM_CONFLICT',
        'S1.2DB.DC_SIDE_CONFLICT',
        'S1.2DB.DC_SIDE_NONE',
        'S1.2DB.DC_SIDE_MODE',
      ]) {
        const expected = source.tags.find((t) => t.id === derivedId)
        const imported = preview.catalog.tags.find((t) => t.id === derivedId)
        expect(imported?.derived, `${kind} ${derivedId}`).toEqual(expected?.derived)
        expect(imported?.address, `${kind} ${derivedId}`).toEqual(expected?.address)
      }
    },
  )

  it('rejects malformed or writable derived rules during CSV import', () => {
    const base: TagsJson = {
      schemaVersion: '1.0',
      devices: [{
        id: 'plc-s7',
        protocol: 's7',
        enabled: true,
        pollIntervalMs: 1000,
        s7: { cpu: 'S7-1200', host: '192.168.10.20', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }],
      tags: [],
    }
    const rows: ParsedTagRow[] = [
      { rowNumber: 1, cells: ['信号编号', '信号名称', '数据源编号', '数据类型', '读写权限', '派生规则'] },
      { rowNumber: 2, cells: ['BAD.JSON', '坏JSON', 'plc-s7', 'bool', 'ro', '{not-json'] },
      { rowNumber: 3, cells: ['BAD.RW', '可写派生', 'plc-s7', 'bool', 'rw', '{"op":"allTrue","inputs":["A","B"]}'] },
    ]
    const preview = buildTagImportPreview({
      catalog: base,
      rows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(rows, 0),
    })
    expect(preview.applicable).toBe(false)
    expect(preview.errors.some((e) => e.rowNumber === 2 && e.code === 'INVALID_DERIVED')).toBe(true)
    expect(preview.errors.some((e) => e.rowNumber === 3 && e.code === 'DERIVED_READONLY')).toBe(true)
  })

  it('blocks ignoring, remapping, or duplicating the standard 派生规则 column during import (P1-7)', () => {
    const base: TagsJson = {
      schemaVersion: '1.0',
      devices: [{
        id: 'plc-s7',
        protocol: 's7',
        enabled: true,
        pollIntervalMs: 1000,
        s7: { cpu: 'S7-1200', host: '192.168.10.20', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }],
      tags: [],
    }
    const rows: ParsedTagRow[] = [
      { rowNumber: 1, cells: ['信号编号', '信号名称', '数据源编号', '数据类型', '读写权限', 'S7 地址', '派生规则'] },
      { rowNumber: 2, cells: ['KM1', 'KM1', 'plc-s7', 'bool', 'ro', 'I0.0', ''] },
      { rowNumber: 3, cells: ['KM2', 'KM2', 'plc-s7', 'bool', 'ro', 'I0.1', ''] },
      { rowNumber: 4, cells: ['CONF', '冲突', 'plc-s7', 'bool', 'ro', 'DB1.DBX0.0', '{"op":"allTrue","inputs":["KM1","KM2"],"combineWithSource":true}'] },
    ]
    const auto = buildAutoMapping(rows, 0)

    // Unmapping 派生规则 must block
    const ignored = buildTagImportPreview({ catalog: base, rows, headerRowIndex: 0, mapping: { ...auto, 6: null } })
    expect(ignored.applicable).toBe(false)
    expect(ignored.blockers.join('\n')).toContain('派生规则')

    // Remapping 派生规则 to another field must block
    const remapped = buildTagImportPreview({ catalog: base, rows, headerRowIndex: 0, mapping: { ...auto, 6: 'unit' } })
    expect(remapped.applicable).toBe(false)
    expect(remapped.blockers.join('\n')).toContain('派生规则')

    // Prepending a duplicate empty 派生规则 column must block
    const dupRows: ParsedTagRow[] = rows.map((r, idx) => ({
      rowNumber: r.rowNumber,
      cells: [idx === 0 ? '派生规则' : '', ...r.cells],
    }))
    const dupPreview = buildTagImportPreview({
      catalog: base,
      rows: dupRows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(dupRows, 0),
    })
    expect(dupPreview.applicable).toBe(false)
    expect(dupPreview.blockers.join('\n')).toContain('派生规则')
  })

  it('matches backend parity for combineWithSource S7 address, pure ADS derived tags, intCases catch-all, derived cycles, and pollIntervalMs (P1-6)', () => {
    // 1. Clearing S7 address on combineWithSource=true tag is rejected by both form & catalog validation
    const combinedTag: EditableTag = {
      id: 'KM.CONF',
      name: '接触器冲突',
      deviceId: 'plc-s7',
      dataType: 'bool',
      access: 'ro',
      address: { s7: { spec: 'DB1.DBX0.0' } },
      derived: { op: 'allTrue', inputs: ['KM1', 'KM2'], combineWithSource: true },
    }
    const km1: EditableTag = { id: 'KM1', name: 'KM1', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: 'I0.0' } } }
    const km2: EditableTag = { id: 'KM2', name: 'KM2', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: 'I0.1' } } }
    const clearedForm = { ...tagFormFromTag(combinedTag), s7: '' }
    expect(patchFromForm(clearedForm, combinedTag, s7Device).errors.some((e) => e.field === 's7')).toBe(true)
    const noAddrCombined: EditableTag = { ...combinedTag, address: undefined }
    expect(validateCatalog({ schemaVersion: '1.0', devices: [s7Device], tags: [km1, km2, noAddrCombined] }).some((i) => i.severity === 'error')).toBe(true)

    // 2. Pure ADS derived tag without ADS address passes both form and catalog validation
    const adsDevice: EditableDevice = {
      id: 'ads-1',
      protocol: 'beckhoff-ads',
      enabled: true,
      pollIntervalMs: 1000,
      ads: { amsNetId: '127.0.0.1.1.1', adsPort: 851 },
    }
    const adsIn: EditableTag = {
      id: 'ADS.IN',
      name: '输入',
      deviceId: 'ads-1',
      dataType: 'bool',
      access: 'ro',
      address: { ads: { symbolPath: 'GVL.bIn', rawType: 'BOOL' } },
    }
    const adsDerived: EditableTag = {
      id: 'ADS.NONE',
      name: '纯派生',
      deviceId: 'ads-1',
      dataType: 'bool',
      access: 'ro',
      derived: { op: 'boolMatch', allFalse: ['ADS.IN'] },
    }
    expect(patchFromForm(tagFormFromTag(adsDerived), adsDerived, adsDevice).errors).toEqual([])
    expect(validateCatalog({ schemaVersion: '1.0', devices: [adsDevice], tags: [adsIn, adsDerived] }).filter((i) => i.severity === 'error')).toEqual([])

    // 3. intCases catch-all branch { value: 0 } passes CSV import; cyclic / overlapping / out-of-range derived rules fail
    const base: TagsJson = {
      schemaVersion: '1.0',
      devices: [{
        id: 'plc-s7',
        protocol: 's7',
        enabled: true,
        pollIntervalMs: 1000,
        s7: { cpu: 'S7-1200', host: '192.168.10.20', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }],
      tags: [],
    }
    const catchAllRows: ParsedTagRow[] = [
      { rowNumber: 1, cells: ['信号编号', '信号名称', '数据源编号', '数据类型', '读写权限', 'S7 地址', '派生规则'] },
      { rowNumber: 2, cells: ['IN1', '输入1', 'plc-s7', 'bool', 'ro', 'I0.0', ''] },
      { rowNumber: 3, cells: ['MODE', '模式', 'plc-s7', 'uint16', 'ro', '', '{"op":"intCases","cases":[{"allTrue":["IN1"],"value":1},{"value":0}]}'] },
    ]
    const catchAllPreview = buildTagImportPreview({
      catalog: base,
      rows: catchAllRows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(catchAllRows, 0),
    })
    expect(catchAllPreview.errors).toEqual([])
    expect(catchAllPreview.applicable).toBe(true)

    const badDerivedRows: ParsedTagRow[] = [
      { rowNumber: 1, cells: ['信号编号', '信号名称', '数据源编号', '数据类型', '读写权限', 'S7 地址', '派生规则'] },
      { rowNumber: 2, cells: ['CYC.A', '循环A', 'plc-s7', 'bool', 'ro', '', '{"op":"allTrue","inputs":["CYC.B"]}'] },
      { rowNumber: 3, cells: ['CYC.B', '循环B', 'plc-s7', 'bool', 'ro', '', '{"op":"allTrue","inputs":["CYC.A"]}'] },
      { rowNumber: 4, cells: ['OVERLAP', '互斥冲突', 'plc-s7', 'bool', 'ro', '', '{"op":"boolMatch","allTrue":["CYC.A"],"allFalse":["CYC.A"]}'] },
      { rowNumber: 5, cells: ['OOR', '整数越界', 'plc-s7', 'uint16', 'ro', '', '{"op":"intCases","cases":[{"value":70000}]}'] },
    ]
    const badPreview = buildTagImportPreview({
      catalog: base,
      rows: badDerivedRows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(badDerivedRows, 0),
    })
    expect(badPreview.applicable).toBe(false)
    expect(badPreview.errors.some((e) => e.rowNumber === 2)).toBe(true)
    expect(badPreview.errors.some((e) => e.rowNumber === 3)).toBe(true)
    expect(badPreview.errors.some((e) => e.rowNumber === 4)).toBe(true)
    expect(badPreview.errors.some((e) => e.rowNumber === 5)).toBe(true)

    // 4. pollIntervalMs matches tags.schema.json (minimum 1)
    expect(parseDeviceForm({ ...deviceFormFromDevice(s7Device), pollIntervalMs: '49' }).errors).toEqual([])
    expect(parseDeviceForm({ ...deviceFormFromDevice(s7Device), pollIntervalMs: '60001' }).errors).toEqual([])
    expect(parseDeviceForm({ ...deviceFormFromDevice(s7Device), pollIntervalMs: '0' }).errors.some((e) => e.field === 'device.poll')).toBe(true)

    // 5. Partial import changing only input tag A to wo rejects breaking existing derived tag Z (P1-6)
    const existingWithDerived: TagsJson = {
      schemaVersion: '1.0',
      devices: [{
        id: 'plc-s7',
        protocol: 's7',
        enabled: true,
        pollIntervalMs: 1000,
        s7: { cpu: 'S7-1200', host: '192.168.10.20', rack: 0, slot: 1, port: 102, timeoutMs: 3000 },
      }],
      tags: [
        { id: 'A', name: '输入A', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', address: { s7: { spec: 'M0.0' } } },
        { id: 'Z', name: '派生Z', deviceId: 'plc-s7', dataType: 'bool', access: 'ro', derived: { op: 'allTrue', inputs: ['A'] } },
      ],
    }
    const partialRows: ParsedTagRow[] = [
      { rowNumber: 1, cells: ['信号编号', '读写权限'] },
      { rowNumber: 2, cells: ['A', 'wo'] },
    ]
    const partialPreview = buildTagImportPreview({
      catalog: existingWithDerived,
      rows: partialRows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(partialRows, 0),
    })
    expect(partialPreview.applicable).toBe(false)
    expect(partialPreview.errors.some((e) => e.rowNumber === 2 && e.code === 'INVALID_DERIVED')).toBe(true)
  })
})
