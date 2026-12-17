import type { TagsJson } from '../../contracts'
import { catalogRows, CSV_HEADERS } from './csv'

const encoder = new TextEncoder()
const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const relNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

// 只生成一个工作表。所有单元格都是文字，保留编号前导零，不让公式被执行。
function cellText(value: string) {
  return value.replace(/_x[0-9a-f]{4}_/gi, token => '_x005F_' + token.slice(1))
    .replace(/[\u0000-\u0008\u000B-\u001F]/g, char => '_x' + char.charCodeAt(0).toString(16).padStart(4, '0') + '_')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function column(index: number): string {
  const letter = String.fromCharCode(65 + index % 26)
  return index < 26 ? letter : column(Math.floor(index / 26) - 1) + letter
}

export async function buildTagCatalogXlsx(catalog: TagsJson): Promise<Blob> {
  const rows = [CSV_HEADERS, ...catalogRows(catalog)].map((row, i) => {
    const cells = row.map((value, j) => value == null || value === '' ? '' :
      `<c r="${column(j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${cellText(String(value))}</t></is></c>`)
    return `<row r="${i + 1}">${cells.join('')}</row>`
  })
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${sheetNs}" xmlns:r="${office}"><sheets><sheet name="变量" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${relNs}"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNs}"><sheetData>${rows.join('')}</sheetData></worksheet>`,
  }
  return zip(files)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value
})

// XLSX 的 ZIP 文件头和目录项。文件名固定为 ASCII，压缩由浏览器完成。
async function zip(files: Record<string, string>): Promise<Blob> {
  const parts: BlobPart[] = []
  const directory: BlobPart[] = []
  let offset = 0
  for (const [path, xml] of Object.entries(files)) {
    const name = encoder.encode(path)
    const bytes = encoder.encode(xml)
    let crc = -1
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    const data = await new Response(stream).arrayBuffer()
    const entry = new DataView(new ArrayBuffer(30))
    entry.setUint32(0, 0x04034b50, true)
    entry.setUint16(4, 20, true)
    entry.setUint16(8, 8, true)
    entry.setUint16(12, 33, true)
    entry.setUint32(14, ~crc, true)
    entry.setUint32(18, data.byteLength, true)
    entry.setUint32(22, bytes.length, true)
    entry.setUint16(26, name.length, true)
    parts.push(entry.buffer, name, data)

    const central = new DataView(new ArrayBuffer(46))
    central.setUint32(0, 0x02014b50, true)
    central.setUint16(4, 20, true)
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(entry.buffer, 4))
    central.setUint32(42, offset, true)
    directory.push(central.buffer, name)
    offset += entry.byteLength + name.length + data.byteLength
  }
  const end = new DataView(new ArrayBuffer(22))
  const index = new Blob(directory)
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, directory.length / 2, true)
  end.setUint16(10, directory.length / 2, true)
  end.setUint32(12, index.size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, index, end.buffer], { type: mime + '.sheet' })
}
