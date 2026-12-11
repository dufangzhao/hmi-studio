import { afterEach, expect, it, vi } from 'vitest'
import type { TagQuality } from '../contracts'
import { buildCsv, computeTrendYBounds, downloadCsv, formatTrendTooltip } from './TrendDialog'

const series = {
  name: '断路器状态',
  unit: 'kV',
  points: [
    { tsMs: 1_700_000_000_000, value: 10.5, quality: 'good' as const },
    { tsMs: 1_700_000_001_000, value: 10.75, quality: 'simulated' as const },
  ],
}

afterEach(() => vi.unstubAllGlobals())

it('builds a UTF-8 CSV with a stable header and ISO timestamps', () => {
  const csv = buildCsv('3AH.1QF.status', series)
  const lines = csv.trimEnd().split('\n')

  expect(lines[0]).toBe('tsMs,timeIso,tagId,name,value,unit,quality')
  expect(lines[1]).toBe(
    '1700000000000,2023-11-14T22:13:20.000Z,3AH.1QF.status,断路器状态,10.5,kV,good',
  )
  expect(lines[2]).toContain(',simulated')
  expect(lines).toHaveLength(3)
})

it('quotes fields containing commas, quotes and newlines', () => {
  const csv = buildCsv('tag,with,comma', {
    name: '名称含"引号"', unit: null,
    points: [{ tsMs: 1, value: 'a,b"c', quality: 'bad' }],
  })
  expect(csv).toContain('"tag,with,comma"')
  expect(csv).toContain('"名称含""引号"""')
  expect(csv).toContain('"a,b""c"')
  // unit 为空时输出空列，不留 `null` 文本。
  expect(csv).not.toContain('null')
})

it('emits a header-only CSV when there is no data', () => {
  expect(buildCsv('t', null)).toBe('tsMs,timeIso,tagId,name,value,unit,quality\n')
})

it('neutralizes spreadsheet formulas in every text field and preserves finite negative numbers', () => {
  const csv = buildCsv('=1+1', {
    name: '+cmd',
    unit: '\t@SUM(A1)',
    points: ['=1+1', '+cmd', '@SUM(A1)', '-2+3', ' \t=1+1', '\r+cmd,"x"', -12.5].map((value) => ({
      tsMs: 0, value, quality: ' -2+3' as TagQuality,
    })),
  })
  expect(csv).toBe([
    'tsMs,timeIso,tagId,name,value,unit,quality',
    ...["'=1+1", "'+cmd", "'@SUM(A1)", "'-2+3", "' \t=1+1", `"'\r+cmd,""x"""`, '-12.5']
      .map((value) => `0,1970-01-01T00:00:00.000Z,'=1+1,'+cmd,${value},'\t@SUM(A1),' -2+3`),
    '',
  ].join('\n'))
})

it('escapes tooltip text and the quoted color attribute independently', () => {
  const html = formatTrendTooltip('stamp <svg>', {
    name: '<img src=x onerror=alert(1)> &', unit: '<b>kV</b>',
  }, { value: '<script>value</script>', quality: '<u>bad</u>' as TagQuality }, `red" onmouseover="x'`)

  expect(html).toBe('stamp &lt;svg&gt;<br/>&lt;img src=x onerror=alert(1)&gt; &amp;: ' +
    '<b>&lt;script&gt;value&lt;/script&gt; &lt;b&gt;kV&lt;/b&gt;</b>' +
    '<br/><span style="color:red&quot; onmouseover=&quot;x&#39;">质量 &lt;u&gt;bad&lt;/u&gt;</span>')
})

it('pads bounds enclosing all finite samples and HH/H/L/LL limits', () => {
  const alarm = { enabled: true, hh: 100, h: 90, l: 10, ll: 0 }
  expect(computeTrendYBounds(series.points, alarm)).toEqual({ min: -8, max: 108 })
  expect(computeTrendYBounds([
    { tsMs: 0, quality: 'good', value: -25 }, { tsMs: 1, quality: 'good', value: 125 },
    { tsMs: 2, quality: 'bad', value: NaN }, { tsMs: 3, quality: 'bad', value: '-10000' },
  ], alarm)).toEqual({ min: -37, max: 137 })
  expect(computeTrendYBounds([], { enabled: true, l: 0 })).toEqual({ min: -1, max: 1 })
  expect(computeTrendYBounds(series.points, { enabled: true, h: null, hh: Infinity })).toBeUndefined()
  expect(computeTrendYBounds(series.points, null)).toBeUndefined()
})

it('downloads through a Blob URL with a sanitized filename and revokes it', () => {
  const createObjectURL = vi.fn(() => 'blob:trend')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
  const clicks: string[] = []
  const anchor = {
    href: '', download: '', style: { display: '' },
    click: () => clicks.push(anchor.download),
    remove: vi.fn(),
  }
  vi.stubGlobal('document', {
    createElement: () => anchor,
    body: { appendChild: vi.fn() },
  })
  vi.useFakeTimers()

  downloadCsv('3AH/1QF:status', series)

  expect(createObjectURL).toHaveBeenCalledTimes(1)
  expect(anchor.download).toMatch(/^trend-3AH_1QF_status-\d+\.csv$/)
  expect(clicks).toHaveLength(1)
  expect(anchor.remove).toHaveBeenCalled()
  vi.advanceTimersByTime(1_000)
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:trend')
  vi.useRealTimers()
})
