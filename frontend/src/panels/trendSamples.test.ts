import { describe, expect, it } from 'vitest'
import type { HistoryPoint, HistoryResponse, TagQuality } from '../contracts'
import { analysisCsv, sampleAt, summarizeSamples, validSample } from './trendSamples'

function point(tsMs: number, value: unknown, quality: TagQuality = 'good'): HistoryPoint {
  return { tsMs, value, quality }
}

function response(
  tagId: string,
  points: HistoryPoint[],
  options: { name?: string; unit?: string | null; fromMs?: number; toMs?: number } = {},
): HistoryResponse {
  return {
    tagId,
    name: options.name ?? tagId,
    unit: options.unit === undefined ? null : options.unit,
    fromMs: options.fromMs ?? 0,
    toMs: options.toMs ?? 0,
    alarm: null,
    points,
  }
}

const CSV_HEADER = '时间(UTC),变量编号,变量名称,单位,原始值,质量'

describe('validSample', () => {
  it('returns finite reliable numbers including true zero and negatives', () => {
    expect(validSample(point(1, 0, 'good'))).toBe(0)
    expect(validSample(point(1, -12.5, 'simulated'))).toBe(-12.5)
    expect(validSample(point(1, 42, 'good'))).toBe(42)
  })

  it('rejects unreliable quality and non-finite or non-number values', () => {
    const invalid = [
      point(1, 12.5, 'bad'),
      point(1, 12.5, 'uncertain'),
      point(1, 12.5, 'unknown' as TagQuality),
      point(1, false, 'good'),
      point(1, true, 'simulated'),
      point(1, null, 'good'),
      point(1, undefined, 'good'),
      point(1, '0', 'good'),
      point(1, '12.5', 'simulated'),
      point(1, Number.NaN, 'good'),
      point(1, Number.POSITIVE_INFINITY, 'good'),
      point(1, Number.NEGATIVE_INFINITY, 'simulated'),
    ]
    for (const item of invalid) expect(validSample(item)).toBeNull()
  })
})

describe('summarizeSamples', () => {
  it('returns null statistics for empty and all-invalid inputs', () => {
    expect(summarizeSamples([])).toEqual({
      valid: 0, invalid: 0, min: null, max: null, mean: null,
    })
    expect(summarizeSamples([
      point(1, 5, 'bad'),
      point(2, true, 'good'),
      point(3, false, 'simulated'),
      point(4, null, 'uncertain'),
      point(5, Number.NaN, 'good'),
      point(6, Number.POSITIVE_INFINITY, 'simulated'),
    ])).toEqual({
      valid: 0, invalid: 6, min: null, max: null, mean: null,
    })
  })

  it('keeps zero as a real statistic', () => {
    expect(summarizeSamples([point(1, 0, 'good'), point(2, 0, 'simulated')])).toEqual({
      valid: 2, invalid: 0, min: 0, max: 0, mean: 0,
    })
  })

  it('uses all reliable finite samples for counts, bounds and arithmetic mean', () => {
    const summary = summarizeSamples([
      point(1, -2, 'good'),
      point(2, 0, 'simulated'),
      point(3, 4, 'good'),
      point(4, 1000, 'bad'),
      point(5, -1000, 'uncertain'),
      point(6, true, 'good'),
      point(7, null, 'good'),
      point(8, Number.NaN, 'good'),
      point(9, '2', 'simulated'),
    ])
    expect(summary.valid).toBe(3)
    expect(summary.invalid).toBe(6)
    expect(summary.min).toBe(-2)
    expect(summary.max).toBe(4)
    expect(summary.mean).toBeCloseTo(2 / 3)
  })

  it('keeps the arithmetic mean finite when direct summation overflows', () => {
    const max = Number.MAX_VALUE
    expect(summarizeSamples([point(1, max, 'good'), point(2, max, 'simulated')])).toEqual({
      valid: 2, invalid: 0, min: max, max, mean: max,
    })
    expect(summarizeSamples([
      point(1, -max, 'good'), point(2, -max, 'simulated'),
    ]).mean).toBe(-max)
    const mixed = summarizeSamples([
      point(1, max, 'good'), point(2, max, 'good'), point(3, -max, 'good'),
    ])
    expect(Number.isFinite(mixed.mean)).toBe(true)
    expect(mixed.mean! / (max / 3)).toBeCloseTo(1)
    expect(summarizeSamples([
      point(1, max, 'good'), point(2, max, 'good'),
      point(3, -max, 'good'), point(4, -max, 'good'),
    ]).mean).toBe(0)
  })
})

describe('sampleAt', () => {
  const points = [
    point(100, 1, 'good'),
    point(200, Number.NaN, 'bad'),
    point(300, 3, 'uncertain'),
  ]

  it('returns undefined for empty input and times before the first sample', () => {
    expect(sampleAt([], 100)).toBeUndefined()
    expect(sampleAt(points, -100)).toBeUndefined()
    expect(sampleAt(points, 99)).toBeUndefined()
    expect(sampleAt(points, Number.NaN)).toBeUndefined()
  })

  it('returns the last sample not later than the target time at exact and between times', () => {
    expect(sampleAt(points, 100)).toBe(points[0])
    expect(sampleAt(points, 150)).toBe(points[0])
    expect(sampleAt(points, 200)).toBe(points[1])
    expect(sampleAt(points, 250)).toBe(points[1])
    expect(sampleAt(points, 300)).toBe(points[2])
    expect(sampleAt(points, 1000)).toBe(points[2])
  })

  it('does not skip bad quality and never backfills a future sample', () => {
    expect(sampleAt(points, 200)?.quality).toBe('bad')
    expect(sampleAt(points, 250)?.quality).toBe('bad')
    expect(sampleAt(points, 50)).toBeUndefined()
  })

  it('returns the last tied record in ascending input', () => {
    const tied = [
      point(100, 1, 'good'),
      point(100, 2, 'bad'),
      point(200, 3, 'good'),
    ]
    expect(sampleAt(tied, 100)).toBe(tied[1])
    expect(sampleAt(tied, 199)).toBe(tied[1])
  })
})

describe('analysisCsv', () => {
  it('escapes the formula marker injectively, including literal quotes in identifiers', () => {
    const ids = ['=TAG.2', "'=TAG.2", "''=TAG.2", "’=TAG.2", '＝TAG.2']
    const csv = analysisCsv(ids.map(id => response(id, [point(1, 0, 'good')])))
    const encoded = csv.trim().split('\r\n').slice(1).map(record => record.split(',')[1])
    expect(new Set(encoded).size).toBe(ids.length)
    expect(encoded.map(id => id.replace(/^'/, ''))).toEqual(ids)
  })

  it('counts small readings between cancelling large readings', () => {
    expect(summarizeSamples([1e16, 1, -1e16].map((n, i) => point(i, n, 'good'))).mean).toBe(1 / 3)
  })
  it('writes BOM and CRLF, sorts all time axes globally and orders ties by input series', () => {
    const first = response('Z.TAG', [
      point(3000, 30, 'good'),
      point(1000, 10, 'good'),
    ], { name: '末尾曲线', unit: 'kV', fromMs: 1000, toMs: 3000 })
    const second = response('A.TAG', [
      point(1000, 20, 'simulated'),
      point(2000, 25, 'bad'),
    ], { name: '前部曲线', unit: null, fromMs: 500, toMs: 5000 })
    const firstBefore = first.points.map((item) => ({ ...item }))
    const secondBefore = second.points.map((item) => ({ ...item }))

    const csv = analysisCsv([first, second])

    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toBe([
      `\uFEFF${CSV_HEADER}`,
      '1970-01-01T00:00:01.000Z,Z.TAG,末尾曲线,kV,10,good',
      '1970-01-01T00:00:01.000Z,A.TAG,前部曲线,,20,simulated',
      '1970-01-01T00:00:02.000Z,A.TAG,前部曲线,,25,bad',
      '1970-01-01T00:00:03.000Z,Z.TAG,末尾曲线,kV,30,good',
      '',
    ].join('\r\n'))
    expect(first.points).toEqual(firstBefore)
    expect(second.points).toEqual(secondBefore)
  })

  it('escapes CSV text, protects formulas and preserves raw values, quality and missing cells', () => {
    const main = response(' TAG.A,1 ', [
      point(1000, 0, 'good'),
      point(2000, null, 'uncertain'),
      point(3000, -12.5, 'bad'),
      point(4000, true, 'simulated'),
      point(5000, false, 'bad'),
      point(6000, '=1+1', 'good'),
      point(7000, ' -2+3', 'bad'),
      point(8000, '-2+3', 'good'),
      point(9000, 'a,b"c\nline', 'uncertain'),
    ], {
      name: '=名称,"A"\n下一行',
      unit: '@kV',
    })
    const second = response('=TAG.2', [
      point(1500, 42, 'good'),
    ], { name: '第二条', unit: null })

    const csv = analysisCsv([second, main])
    const lines = csv.slice(1).split('\r\n')

    expect(lines[0]).toBe(CSV_HEADER)
    expect(lines.at(-1)).toBe('')
    expect(lines).toHaveLength(12)
    expect(lines.slice(1, 11)).toEqual([
      '1970-01-01T00:00:01.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,0,good',
      '1970-01-01T00:00:01.500Z,\'=TAG.2,第二条,,42,good',
      '1970-01-01T00:00:02.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,,uncertain',
      '1970-01-01T00:00:03.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,-12.5,bad',
      '1970-01-01T00:00:04.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,true,simulated',
      '1970-01-01T00:00:05.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,false,bad',
      '1970-01-01T00:00:06.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,\'=1+1,good',
      '1970-01-01T00:00:07.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,\' -2+3,bad',
      '1970-01-01T00:00:08.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,\'-2+3,good',
      '1970-01-01T00:00:09.000Z," TAG.A,1 ","\'=名称,""A""\n下一行",\'@kV,"a,b""c\nline",uncertain',
    ])
  })

  it('returns only the BOM header and CRLF when there are no samples', () => {
    expect(analysisCsv([])).toBe(`\uFEFF${CSV_HEADER}\r\n`)
    expect(analysisCsv([response('EMPTY', [], { name: '空曲线' })])).toBe(`\uFEFF${CSV_HEADER}\r\n`)
  })
})
