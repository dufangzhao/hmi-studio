import { inflateRawSync } from 'node:zlib'
import { buildTagCatalogXlsx } from './xlsx'
import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagsJson } from '../../contracts'
import { buildAutoMapping, resolveImportField } from './columns'
import {
  buildTagCatalogCsv,
  buildTagTemplateCsv,
  CSV_HEADERS,
  downloadTagCatalog,
  downloadTagTemplate,
  restoreTagCsvText,
} from './csv'
import { autoMapping, clone, demoCatalog } from './fixtures'
import { buildTagImportPreview } from './merge'
import type { ParsedTagRow } from './types'

/** 测试用最小 RFC 4180 解析器，只用于验证导出的回读安全。 */
function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(cell)
      cell = ''
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((line) => line.length > 1 || (line.length === 1 && line[0] !== ''))
}

function asSheet(csv: string) {
  const lines = parseCsv(csv)
  const rows: ParsedTagRow[] = lines.map((cells, index) => ({ rowNumber: index + 1, cells }))
  return { sheets: ['CSV'], sheetIndex: 0, rows, warnings: [] }
}

function roundTrip(catalog: TagsJson) {
  const csv = buildTagCatalogCsv(catalog)
  const parsed = restoreTagCsvText(asSheet(csv))
  const mapping = buildAutoMapping(parsed.rows, 0, parsed.sheets, 0)
  const preview = buildTagImportPreview({
    catalog,
    rows: parsed.rows,
    headerRowIndex: 0,
    mapping,
  })
  return { csv, preview }
}

function extendedCatalog(): TagsJson {
  const catalog = clone(demoCatalog)
  const extra: TagDefinition[] = [
    {
      id: '001', name: '引号","逗号"\n换行', dataType: 'string', access: 'rw', deviceId: 'mb-1',
      unit: '℃', format: '0.0', initialValue: '=1+1',
      address: {
        s7: { spec: '%DB1.DBW8' },
        modbus: { area: 'holdingRegister', offset: 32768, byteOrder: 'BADC', scale: 2.5, bias: -1, writeFunc: 'fc06' },
      },
      alarm: {
        enabled: false, hh: null, h: null, l: null, ll: null, onState: null,
        deadband: 0, delaySec: 0, priority: 'low', sound: 'beep',
      },
      history: { enabled: false, retentionDays: 30 },
    },
    {
      id: 'DBL.1', name: '双精度', dataType: 'float64', access: 'ro', deviceId: 'sim-1',
      initialValue: -5.5, address: { modbus: { area: 'inputRegister', offset: 9, byteOrder: 'CDAB' } },
      history: { enabled: true, mode: 'interval', intervalSec: 10, deadband: 0.1, retentionDays: 90 },
    },
    {
      id: 'INT.1', name: '整数', dataType: 'int32', access: 'ro', deviceId: 'sim-1',
      initialValue: -1, address: { modbus: { area: 'inputRegister', offset: 11, byteOrder: 'DCBA' } },
    },
    {
      id: 'RAW.1', name: '整数温度', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
      initialValue: 62.4,
      address: {
        modbus: { area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD', scale: 0.1, bias: 0 },
      },
    },
    {
      id: 'RAW.2', name: '直接浮点温度', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
      initialValue: 62.4,
      address: {
        modbus: { area: 'inputRegister', offset: 110, rawType: 'float32', byteOrder: 'CDAB', scale: 1, bias: 0 },
      },
    },
    {
      id: 'BIT.3', name: '状态字第 3 位', dataType: 'bool', access: 'ro', deviceId: 'mb-1',
      initialValue: false,
      address: {
        modbus: {
          area: 'holdingRegister', offset: 400, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 3,
        },
      },
    },
  ]
  catalog.tags = [...catalog.tags, ...extra]
  return catalog
}

describe('中文 CSV 模板', () => {
  it('带 BOM、中文表头、英文短类型与 40001 示例，并可被表格软件安全识别', () => {
    const csv = buildTagTemplateCsv('sim-1')
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('\r\n')
    const [header, ...dataLines] = parseCsv(csv)
    expect(header.slice(0, CSV_HEADERS.length)).toEqual(CSV_HEADERS)
    expect(header).toContain('HMI CSV v1 文本保护 · 信号编号')
    expect(dataLines).toHaveLength(3)
    for (const line of dataLines) expect(line).toHaveLength(header.length)
    expect(header.slice(0, 8)).toEqual([
      '信号编号', '信号名称', '分组', '数据源编号', '数据类型', '读写权限', '单位', '显示格式',
    ])
    expect(csv).toContain('信号编号,信号名称')
    expect(csv).toContain(",float,")
    expect(csv).toContain(',40001,')
    expect(csv).toContain('HMI文本:001')
    expect(csv).toContain('""A相""')
    expect(csv).not.toContain('float32')
    expect(csv).not.toContain('float64')
    expect(header).toContain('寄存器原始类型')
    expect(header.indexOf('位偏移')).toBe(header.indexOf('Modbus 偏移') + 1)
    expect(csv).toContain(',uint16,')
    expect(csv).toContain(',40001,,,float,ABCD,1,0,')
  })

  it('下载函数返回模板内容且不依赖 DOM', () => {
    const csv = downloadTagTemplate('mb-1')
    expect(csv).toContain('mb-1')
    expect(csv).toContain('Output registers')
  })

  it('模板本身可被完整识别并导入，覆盖全部中文表头与倍福区域名', () => {
    const parsed = restoreTagCsvText(asSheet(buildTagTemplateCsv('sim-1')))
    const mapping = buildAutoMapping(parsed.rows, 0, parsed.sheets, 0)
    expect(Object.values(mapping).filter(Boolean)).toHaveLength(CSV_HEADERS.length)
    const preview = buildTagImportPreview({
      catalog: demoCatalog,
      rows: parsed.rows,
      headerRowIndex: 0,
      mapping,
      defaults: { modbusMode: 'modbus-area' },
    })
    expect(preview.blockers).toEqual([])
    expect(preview.errors).toEqual([])
    expect(preview.warnings).toEqual([])
    expect(preview.counts.added).toBe(3)
    expect(preview.catalog.tags.find((tag) => tag.id === '001')?.address?.modbus?.offset).toBe(0)
    expect(preview.catalog.tags.find((tag) => tag.id === '示例.T02.Temp1')?.address?.modbus?.rawType).toBe('uint16')
    expect(preview.catalog.tags.find((tag) => tag.id === '001')?.address?.modbus?.rawType).toBe('float32')
  })
})

describe('当前点表全量导出', () => {
  it('导出英文短类型、设备编号引用与全部配置，不含实时值和设备通信参数', () => {
    const catalog = extendedCatalog()
    const csv = buildTagCatalogCsv(catalog)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain(',float,')
    expect(csv).toContain(',double,')
    expect(csv).toContain(',string,')
    expect(csv).toContain(',int32,')
    expect(csv).toContain('BADC')
    expect(csv).toContain('CDAB')
    expect(csv).toContain('DCBA')
    expect(csv).toContain(',32768,')
    expect(csv).not.toContain('0x8000')
    expect(csv).not.toContain('127.0.0.1')
    expect(csv).not.toContain('987.654')
  })

  it('公式、引号、换行、逗号与前导零回读安全', () => {
    const catalog = extendedCatalog()
    const csv = buildTagCatalogCsv(catalog)
    expect(csv).toContain('HMI文本:001')
    expect(csv).toContain('HMI文本:=1+1')
    expect(csv).toContain('"引号"",""逗号""')
    const { preview } = roundTrip(catalog)
    expect(preview.blockers).toEqual([])
    expect(preview.errors).toEqual([])
    expect(preview.counts.added).toBe(0)
    expect(preview.counts.modified).toBe(0)
    expect(preview.counts.unchanged).toBe(catalog.tags.length)
    expect(preview.catalog.tags).toEqual(catalog.tags)
    expect(preview.catalog.tags.find((tag) => tag.id === '001')?.initialValue).toBe('=1+1')
  })

  it('可逆保存公式、数字、日期、字面保护记号和原始空格，重导出结果稳定', () => {
    const texts = [
      '001', "'001", '００１', '2026-01-02', 'Jan 2', '=1+1', '+cmd', '@text', '-1',
      '＝1+1', '\t=1+1', '\n=1+1', ' =1+1 ', 'false', '#N/A', 'HMI文本:001',
    ]
    const catalog: TagsJson = {
      ...demoCatalog,
      tags: texts.map((value) => ({
        id: value, name: value, group: value, initialValue: value,
        dataType: 'string', access: 'ro', deviceId: 'sim-1',
      })),
    }
    const { csv, preview } = roundTrip(catalog)
    for (const row of parseCsv(csv).slice(1)) {
      for (const column of [0, 1, 2, 8]) expect(row[column]).toMatch(/^HMI文本:/)
      expect(row.some((value) => /^[\s=+@\-']/.test(value))).toBe(false)
    }
    expect(preview.counts).toMatchObject({ added: 0, modified: 0, unchanged: texts.length, errors: 0 })
    expect(preview.catalog).toEqual(catalog)
    expect(buildTagCatalogCsv(preview.catalog)).toBe(csv)
  })

  it('复制模板后可覆盖保护行、填新行和清空字段，只还原完全匹配的同行保护格', () => {
    const raw = asSheet(buildTagTemplateCsv())
    const row = raw.rows.at(-1)!
    const literals = ["'001", 'HMI文本:另一个编号', '002']
    row.cells[0] = literals[0]       // 覆盖已有保护值，保留右侧旧副本。
    row.cells[1] = '  用户新名称  '
    row.cells[8] = null               // 初始值留空。
    raw.rows.push(
      { rowNumber: 5, cells: [literals[1], '字面值', '', 'sim-1', 'bool', 'ro', '', '', false] },
      { rowNumber: 6, cells: [literals[2], '偏移零', '', 'sim-1', 'float', 'ro', '', '', 0] },
    )
    const parsed = restoreTagCsvText(raw)
    const preview = buildTagImportPreview({
      catalog: demoCatalog, rows: parsed.rows, headerRowIndex: 0,
      mapping: buildAutoMapping(parsed.rows, 0), defaults: { modbusMode: 'modbus-area' },
    })
    expect(preview.errors).toEqual([])
    expect(preview.counts.added).toBe(5)
    expect(preview.catalog.tags.find((tag) => tag.id === literals[0])).toMatchObject({ name: '  用户新名称  ' })
    expect(preview.catalog.tags.find((tag) => tag.id === literals[0])?.initialValue).toBeUndefined()
    expect(preview.catalog.tags.find((tag) => tag.id === literals[1])?.initialValue).toBe(false)
    expect(preview.catalog.tags.find((tag) => tag.id === literals[2])?.initialValue).toBe(0)
    expect(raw.rows[2].cells[7]).toBe('HMI文本:0.0')
    expect(parsed.rows[2].cells[7]).toBe('0.0')

    row.cells[0] = 'HMI文本:001'
    const protectionColumn = raw.rows[0].cells.indexOf('HMI CSV v1 文本保护 · 信号编号')
    row.cells[protectionColumn] = null
    expect(restoreTagCsvText(raw).rows[3].cells[0]).toBe('HMI文本:001')
  })

  it.each([
    ['信号编号', '信号名称'],
    ['信号编号', '变量名称'],
    ['变量编号', '信号名称'],
    ['变量编号', '变量名称'],
  ])('%s、%s 与各自保护列配对，重导保留用户文字与原有配置', (idHeader, nameHeader) => {
    const catalog = clone(demoCatalog)
    catalog.tags[0] = { ...catalog.tags[0], id: '001', name: '=信号A' }
    const raw = asSheet(
      `${idHeader},${nameHeader},HMI CSV v1 文本保护 · ${idHeader},HMI CSV v1 文本保护 · ${nameHeader}\r\n`
      + 'HMI文本:001,HMI文本:=信号A,HMI文本:001,HMI文本:=信号A',
    )
    const { rows } = restoreTagCsvText(raw)
    expect(rows[1].cells).toEqual(['001', '=信号A'])
    const preview = buildTagImportPreview({ catalog, rows, headerRowIndex: 0, mapping: buildAutoMapping(rows, 0) })
    expect(preview.errors).toEqual([])
    expect(preview.counts.unchanged).toBe(1)
    expect(preview.catalog).toEqual(catalog)
  })

  it('普通 CSV 中同样的保护字样仍是原文，受保护 CSV 用还原后的真编号查重', () => {
    const ordinary = asSheet('信号编号,信号名称,备注\r\nHMI文本:001,点,HMI文本:001')
    expect(restoreTagCsvText(ordinary)).toBe(ordinary)

    const catalog = extendedCatalog()
    const raw = asSheet(buildTagCatalogCsv(catalog))
    const original = raw.rows.find((row) => row.cells[0] === 'HMI文本:001')!
    const duplicate = original.cells.slice(0, CSV_HEADERS.length)
    duplicate[0] = '001' // 用户输入相同的真实编号，新行没有保护格。
    raw.rows.push({ rowNumber: raw.rows.length + 1, cells: duplicate })
    const parsed = restoreTagCsvText(raw)
    const preview = buildTagImportPreview({ catalog, rows: parsed.rows, headerRowIndex: 0, mapping: buildAutoMapping(parsed.rows, 0) })
    expect(preview.applicable).toBe(false)
    expect(preview.rows.filter((row) => row.id === '001').map((row) => row.status)).toEqual(['error', 'error'])
  })

  it('四种字节序与大小写混合经导出再导入保持不变', () => {
    const catalog = extendedCatalog()
    const { preview } = roundTrip(catalog)
    expect(preview.applicable).toBe(true)
    const orders = preview.catalog.tags
      .map((tag) => tag.address?.modbus?.byteOrder)
      .filter(Boolean)
    expect(orders).toEqual(expect.arrayContaining(['ABCD', 'BADC', 'CDAB', 'DCBA']))
  })

  it('寄存器原始类型导出为 float/uint16，回读保持同一套解码方式', () => {
    const catalog = extendedCatalog()
    const { csv, preview } = roundTrip(catalog)
    expect(preview.applicable).toBe(true)
    expect(preview.counts.unchanged).toBe(catalog.tags.length)
    expect(preview.catalog.tags.find((tag) => tag.id === 'RAW.1')?.address?.modbus).toMatchObject({
      rawType: 'uint16', scale: 0.1, byteOrder: 'ABCD',
    })
    expect(preview.catalog.tags.find((tag) => tag.id === 'RAW.2')?.address?.modbus).toMatchObject({
      rawType: 'float32', scale: 1, byteOrder: 'CDAB',
    })
    expect(preview.catalog.tags.find((tag) => tag.id === 'T02.Temp1')?.address?.modbus?.rawType).toBeUndefined()

    const rows = parseCsv(csv)
    const rawColumn = rows[0].indexOf('寄存器原始类型')
    expect(rawColumn).toBeGreaterThan(0)
    expect(rows.find((row) => row[0].endsWith('RAW.1'))?.[rawColumn]).toBe('uint16')
    expect(rows.find((row) => row[0].endsWith('RAW.2'))?.[rawColumn]).toBe('float')
    expect(rows.find((row) => row[0].endsWith('T02.Temp1'))?.[rawColumn]).toBe('')
  })

  it('旧表没有寄存器原始类型列时保留已有值，不补默认值', () => {
    const catalog = extendedCatalog()
    const csv = buildTagCatalogCsv(catalog)
    const rows = parseCsv(csv)
    const rawColumn = rows[0].indexOf('寄存器原始类型')
    const sheet = {
      sheets: ['CSV'],
      sheetIndex: 0,
      rows: rows.map((cells, index) => ({
        rowNumber: index + 1,
        cells: cells.filter((_, column) => column !== rawColumn),
      })),
      warnings: [],
    }
    const parsed = restoreTagCsvText(sheet)
    const preview = buildTagImportPreview({
      catalog,
      rows: parsed.rows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(parsed.rows, 0, parsed.sheets, 0),
    })
    expect(preview.errors).toEqual([])
    expect(preview.counts.unchanged).toBe(catalog.tags.length)
    expect(preview.catalog.tags.find((tag) => tag.id === 'RAW.1')?.address?.modbus?.rawType).toBe('uint16')
    expect(preview.catalog.tags.find((tag) => tag.id === 'RAW.2')?.address?.modbus?.rawType).toBe('float32')
  })

  it('位偏移表头别名与 0/15 往返保持一致', () => {
    for (const alias of ['位偏移', '寄存器位', '位号', 'bitOffset', 'Modbus Bit Offset', 'BIT']) {
      expect(resolveImportField(alias, { siemensPlcTags: false })).toBe('modbusBitOffset')
    }
    const catalog = clone(demoCatalog)
    catalog.tags.push(
      {
        id: 'BIT.0', name: '位 0', dataType: 'bool', access: 'ro', deviceId: 'mb-1', initialValue: false,
        address: {
          modbus: {
            area: 'inputRegister', offset: 500, rawType: 'uint16', byteOrder: 'ABCD',
            scale: 1, bias: 0, bitOffset: 0,
          },
        },
      },
      {
        id: 'BIT.15', name: '位 15', dataType: 'bool', access: 'ro', deviceId: 'mb-1', initialValue: true,
        address: {
          modbus: {
            area: 'inputRegister', offset: 500, rawType: 'uint16', byteOrder: 'ABCD',
            scale: 1, bias: 0, bitOffset: 15,
          },
        },
      },
    )
    const { csv, preview } = roundTrip(catalog)
    expect(preview.applicable).toBe(true)
    expect(preview.errors).toEqual([])
    expect(preview.warnings.filter((item) => item.code === 'MODBUS_OVERLAP')).toEqual([])
    expect(preview.counts).toMatchObject({
      added: 0, modified: 0, unchanged: catalog.tags.length, errors: 0,
    })
    expect(preview.catalog.tags).toEqual(catalog.tags)
    const rows = parseCsv(csv)
    const bitColumn = rows[0].indexOf('位偏移')
    expect(bitColumn).toBeGreaterThan(0)
    expect(rows.find((row) => row[0].endsWith('BIT.0'))?.[bitColumn]).toBe('0')
    expect(rows.find((row) => row[0].endsWith('BIT.15'))?.[bitColumn]).toBe('15')
    expect(buildTagCatalogCsv(preview.catalog)).toBe(csv)
  })

  it('导出只引用设备编号，不写入设备清单', () => {
    const { csv, preview } = roundTrip(demoCatalog)
    const [header] = parseCsv(csv)
    expect(header).not.toContain('设备地址')
    expect(preview.counts.unchanged).toBe(demoCatalog.tags.length)
    for (const device of demoCatalog.devices) {
      if (device.protocol === 'modbus-tcp') {
        expect(csv).not.toContain(device.modbus.host)
        expect(csv).not.toContain(String(device.modbus.port))
      }
    }
  })

  it('下载当前点表返回完整内容', () => {
    const content = downloadTagCatalog(demoCatalog)
    expect(content).toContain('T02.Temp1')
    expect(content).toContain('T02 上层油温')
    expect(autoMapping(asSheet(content).rows, '点表')).toBeDefined()
  })
})

// 从实际下载字节中读取测试工作表，不使用导出端的行构造函数。
async function readExcelRows(blob: Blob): Promise<ParsedTagRow[]> {
  const bytes = Buffer.from(await blob.arrayBuffer())
  let p = 0
  while (bytes.readUInt32LE(p) === 0x04034b50) {
    const size = bytes.readUInt32LE(p + 18)
    const start = p + 30 + bytes.readUInt16LE(p + 26)
    const name = bytes.toString('utf8', p + 30, start)
    p = start + size
    if (name !== 'xl/worksheets/sheet1.xml') continue
    const xml = inflateRawSync(bytes.subarray(start, p)).toString()
    return [...xml.matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)].map(([, n, content]) => {
      const cells: string[] = []
      for (const [, column, text] of content.matchAll(/<c r="([A-Z]+)\d+" t="inlineStr"><is><t xml:space="preserve">([^<]*)<\/t>/g)) {
        const index = [...column].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0)
        cells[index - 1] = text
      }
      return { rowNumber: Number(n), cells }
    })
  }
  throw new Error('找不到工作表')
}

it.each(['CSV', 'Excel'])('%s 两台 PLC 同表导出后回读，保留归属、通信地址、名称、单位、报警和历史', async kind => {
  const catalog: TagsJson = {
    schemaVersion: '1.0',
    devices: [
      { id: '001', enabled: true, protocol: 'beckhoff-ads', ads: { amsNetId: 'local', adsPort: 851 } },
      { id: 'cooling', enabled: false, protocol: 'modbus-tcp', modbus: { host: '127.0.0.1', port: 502, unitId: 1 } },
    ],
    tags: [
      { ...demoCatalog.tags[0], id: 'trial.Temp', deviceId: '001', address: {
        ads: { symbolPath: 'HmiTrial.Temp', rawType: 'REAL', sourceIndexGroup: 0, sourceIndexOffset: 42 },
      } },
      { ...demoCatalog.tags[0], id: 'cooling.Temp', name: '冷却温度', deviceId: 'cooling',
        address: { modbus: { area: 'inputRegister', offset: 8, rawType: 'float32', byteOrder: 'ABCD' } } },
      { ...demoCatalog.tags[0], id: 'cooling.Bit3', name: '冷却状态位3', deviceId: 'cooling',
        dataType: 'bool', access: 'ro', initialValue: false,
        address: {
          modbus: {
            area: 'inputRegister', offset: 12, rawType: 'uint16', byteOrder: 'ABCD',
            scale: 1, bias: 0, bitOffset: 3,
          },
        } },
    ],
  }
  const rows = kind === 'CSV' ? restoreTagCsvText(asSheet(buildTagCatalogCsv(catalog))).rows
    : await readExcelRows(await buildTagCatalogXlsx(catalog))
  const mapping = buildAutoMapping(rows, 0)
  const column = rows[0].cells.indexOf('数据源编号')
  expect(mapping[column]).toBe('deviceId')
  expect(rows.slice(1).map(row => row.cells[column])).toEqual(['001', 'cooling', 'cooling'])
  const preview = buildTagImportPreview({ catalog, rows, headerRowIndex: 0, mapping })
  expect(preview.errors).toEqual([])
  expect(preview.counts.unchanged).toBe(3)
  expect(preview.catalog).toEqual(catalog)
  const fresh = buildTagImportPreview({ catalog: { ...catalog, tags: [] }, rows, headerRowIndex: 0, mapping })
  expect(fresh.errors).toEqual([])
  expect(fresh.catalog.tags.map(tag => [tag.deviceId, tag.address])).toEqual(catalog.tags.map(tag => [tag.deviceId, tag.address]))
})

function policyCatalog(): TagsJson {
  return {
    schemaVersion: '1.0',
    devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
    tags: [
      { id: ' remote,1 ', name: '远方许可', dataType: 'bool', access: 'ro', deviceId: 'sim-1', initialValue: false },
      { id: 'Gate, 2', name: '第二许可', dataType: 'bool', access: 'ro', deviceId: 'sim-1', initialValue: false },
      { id: 'BLOCK.1', name: '联锁一', dataType: 'bool', access: 'ro', deviceId: 'sim-1', initialValue: false },
      {
        id: 'CMD.1', name: '合闸命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1', initialValue: false,
        minWriteRole: 'admin',
        permissives: [' remote,1 ', 'Gate, 2'],
        interlocks: ['BLOCK.1'],
      },
      { id: 'CMD.2', name: '无附加限制命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1', initialValue: false },
    ],
  }
}

describe('策略附加列导出与全新仿真工程恢复', () => {
  it('旧 CSV 列顺序不变，新增最低操作角色、许可条件、联锁点位放在末尾', () => {
    const headers = CSV_HEADERS
    expect(headers.slice(-3)).toEqual(['最低操作角色', '许可条件', '联锁点位'])
    expect(headers.slice(-8, -3)).toEqual([
      'ADS 变量路径', 'ADS 原始类型', 'ADS 字符串长度', 'ADS 源索引组', 'ADS 源索引偏移',
    ])
    const rows = parseCsv(buildTagCatalogCsv(policyCatalog()))
    expect(rows[0].slice(0, headers.length)).toEqual(headers)
    expect(rows[0].slice(headers.length).every((label) => label.startsWith('HMI CSV v1 文本保护 · '))).toBe(true)
  })

  it('最低操作角色与 JSON 字符串数组导出；空数组与空白角色不导出', () => {
    const catalog = policyCatalog()
    catalog.tags.push({
      id: 'CMD.EMPTY', name: '空策略数组', dataType: 'bool', access: 'rw', deviceId: 'sim-1',
      permissives: [], interlocks: [],
    })
    const rows = parseCsv(buildTagCatalogCsv(catalog))
    const roleColumn = rows[0].indexOf('最低操作角色')
    const permissivesColumn = rows[0].indexOf('许可条件')
    const interlocksColumn = rows[0].indexOf('联锁点位')
    const cmd = rows.find((row) => row[0] === 'HMI文本:CMD.1') ?? rows.find((row) => row[0] === 'CMD.1')
    const empty = rows.find((row) => row[0] === 'CMD.EMPTY')
    expect(rows[0][roleColumn]).toBe('最低操作角色')
    expect(cmd?.[roleColumn]).toBe('admin')
    expect(cmd?.[permissivesColumn]).toBe('[" remote,1 ","Gate, 2"]')
    expect(cmd?.[interlocksColumn]).toBe('["BLOCK.1"]')
    expect(empty?.[roleColumn]).toBe('')
    expect(empty?.[permissivesColumn]).toBe('')
    expect(empty?.[interlocksColumn]).toBe('')
  })

  it.each(['CSV', 'Excel'])('%s 完整文件在空白仿真工程恢复三类限制，逗号空格编号不改写', async kind => {
    const catalog = policyCatalog()
    const rows = kind === 'CSV' ? restoreTagCsvText(asSheet(buildTagCatalogCsv(catalog))).rows
      : await readExcelRows(await buildTagCatalogXlsx(catalog))
    expect(rows[0].cells).toEqual(CSV_HEADERS)
    const mapping = buildAutoMapping(rows, 0)
    const fresh = buildTagImportPreview({
      catalog: { ...catalog, tags: [] }, rows, headerRowIndex: 0, mapping,
    })
    expect(fresh.blockers).toEqual([])
    expect(fresh.errors).toEqual([])
    expect(fresh.warnings).toEqual([])
    expect(fresh.applicable).toBe(true)
    expect(fresh.counts.added).toBe(catalog.tags.length)
    expect(fresh.catalog).toEqual(catalog)
    const command = fresh.catalog.tags.find((tag) => tag.id === 'CMD.1')
    expect(command).toMatchObject({
      minWriteRole: 'admin',
      permissives: [' remote,1 ', 'Gate, 2'],
      interlocks: ['BLOCK.1'],
    })
    expect(fresh.catalog.tags.find((tag) => tag.id === ' remote,1 ')?.name).toBe('远方许可')
    const plain = fresh.catalog.tags.find((tag) => tag.id === 'CMD.2')
    expect(plain).not.toHaveProperty('minWriteRole')
    expect(plain).not.toHaveProperty('permissives')
    expect(plain).not.toHaveProperty('interlocks')
  })

  it('旧点表没有策略列时，重导保留已有角色、许可和联锁', () => {
    const catalog = policyCatalog()
    const rows = parseCsv(buildTagCatalogCsv(catalog))
    const policyLabels = new Set(['最低操作角色', '许可条件', '联锁点位'])
    const drop = new Set(rows[0].flatMap((label, index) => policyLabels.has(label) ? [index] : []))
    const cut = rows.map((cells) => cells.filter((_, index) => !drop.has(index)))
    const sheet = {
      sheets: ['CSV'],
      sheetIndex: 0,
      rows: cut.map((cells, index) => ({ rowNumber: index + 1, cells })),
      warnings: [],
    }
    const parsed = restoreTagCsvText(sheet)
    expect(parsed.rows[0].cells).not.toContain('许可条件')
    const preview = buildTagImportPreview({
      catalog,
      rows: parsed.rows,
      headerRowIndex: 0,
      mapping: buildAutoMapping(parsed.rows, 0, parsed.sheets, 0),
    })
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({
      added: 0, modified: 0, unchanged: catalog.tags.length, errors: 0,
    })
    const command = preview.catalog.tags.find((tag) => tag.id === 'CMD.1')
    expect(command).toMatchObject({
      minWriteRole: 'admin',
      permissives: [' remote,1 ', 'Gate, 2'],
      interlocks: ['BLOCK.1'],
    })
  })

  it('文件存在标准策略列但取消映射或映射到其他字段时整批阻断', () => {
    const catalog = policyCatalog()
    const rows = restoreTagCsvText(asSheet(buildTagCatalogCsv(catalog))).rows
    const auto = buildAutoMapping(rows, 0)
    const freshCatalog: TagsJson = { ...catalog, tags: [] }
    const column = (label: string) => rows[0].cells.indexOf(label)

    const ignored = { ...auto }
    for (const label of ['最低操作角色', '许可条件', '联锁点位']) ignored[column(label)] = null
    const ignoredPreview = buildTagImportPreview({
      catalog: freshCatalog, rows, headerRowIndex: 0, mapping: ignored,
    })
    expect(ignoredPreview.applicable).toBe(false)
    const blockerText = ignoredPreview.blockers.join('\n')
    for (const label of ['最低操作角色', '许可条件', '联锁点位']) {
      expect(blockerText).toContain(`标准「${label}」列`)
    }
    expect(blockerText).toContain('当前被忽略')

    const wrong = { ...auto, [column('许可条件')]: 'unit' as const }
    const wrongPreview = buildTagImportPreview({
      catalog: freshCatalog, rows, headerRowIndex: 0, mapping: wrong,
    })
    expect(wrongPreview.applicable).toBe(false)
    expect(wrongPreview.blockers.join('\n')).toContain('当前映射为「单位」')
  })
})
