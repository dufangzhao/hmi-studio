import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import type { TagDefinition, TagQuality, WidgetRenderProps } from '../../contracts'
import { setTagsMapUnitsVerified } from '../../core/tagCatalogFreshness'
import LedMatrix, { readLampBit } from './index'

describe('integer fault word diagnostics', () => {
  it('selects one zero-based bit and respects the word width and signedness', () => {
    expect(readLampBit(65, 0, 'uint16')).toBe(true)
    expect(readLampBit(65, 1, 'uint16')).toBe(false)
    expect(readLampBit(65, 6, 'uint16')).toBe(true)
    expect(readLampBit(0x80000000, 31, 'uint32')).toBe(true)
    expect(readLampBit(-32768, 15, 'int16')).toBe(true)
    expect(readLampBit(-1, 31, 'int32')).toBe(true)
    for (const bit of [-1, 16, 32, 0.5, NaN]) expect(readLampBit(1, bit, 'uint16')).toBeUndefined()
    for (const raw of [-1, 65536, null, true, 0.3]) expect(readLampBit(raw, 0, 'uint16')).toBeUndefined()
    expect(readLampBit(1, 0, 'float32')).toBeUndefined()
  })

  const def: TagDefinition = { id: 'word', name: '故障字', deviceId: 'sim-1', access: 'ro', dataType: 'uint16' }
  const render = (word: number, quality: TagQuality = 'simulated', valid = true,
    bits: unknown[] = Array.from({ length: 12 }, (_, i) => i)) => {
    const tagsMap = new Map([[def.id, def]])
    setTagsMapUnitsVerified(tagsMap, valid)
    const items = bits.map((bit, i) => ({ label: '指示' + i, key: 'led' + i, bit }))
    const props: WidgetRenderProps = {
      width: 600, height: 200, nodeId: 'lamp', mode: 'run', selected: false, props: { items },
      tagBindings: Object.fromEntries(items.map(i => [i.key, 'word'])), tagsMap,
      values: Object.fromEntries(items.map(i => [i.key, { id: 'word', quality, tsMs: 1, value: word }])),
      topology: { state: 'deenergized', ports: {} }, onOpenFaceplate: () => {},
    }
    return renderToStaticMarkup(<LedMatrix {...props} />)
  }
  it('keeps empty legacy selections in whole-value mode and preserves bit zero', () => {
    const html = render(2, 'simulated', true, [null, '', '  ', undefined, 0, 1, 16])
    for (const i of [0, 1, 2, 3, 5]) expect(html).toContain(`指示${i} 亮`)
    expect(html).toContain('指示4 灭')
    expect(html).toContain('指示6 未知')
  })
  it('distinguishes simultaneous and unmapped flags', () => {
    const html = render(65)
    expect(html.match(/data-tone="alarm"/g)).toHaveLength(2)
    expect(html).toContain('指示0 亮')
    expect(html).toContain('指示6 亮')
    expect(html).not.toContain('未映射')
    expect(render(4096)).toContain('未映射')
    expect(render(0)).not.toContain('data-tone="alarm"')
  })
  it('never treats bad data or unverified tag metadata as a healthy word', () => {
    for (const html of [render(0, 'bad'), render(1, 'uncertain'), render(65, 'simulated', false)]) {
      expect(html.match(/data-tone="unknown"/g)).toHaveLength(12)
      expect(html).not.toContain('未映射')
    }
  })
})
