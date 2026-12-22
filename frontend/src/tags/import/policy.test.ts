import { describe, expect, it } from 'vitest'
import { parsePolicyIds, parseWriteRole, policyOverlapId, writeRoleRank } from './policy'

describe('策略列解析', () => {
  it('最低操作角色只接受 operator、engineer、admin，并保持高低顺序', () => {
    expect(parseWriteRole(' operator ')).toEqual({ ok: true, value: 'operator' })
    expect(parseWriteRole('Engineer')).toEqual({ ok: true, value: 'engineer' })
    expect(parseWriteRole('admin')).toEqual({ ok: true, value: 'admin' })
    expect(writeRoleRank('operator')).toBeLessThan(writeRoleRank('engineer'))
    expect(writeRoleRank('engineer')).toBeLessThan(writeRoleRank('admin'))
    for (const bad of ['viewer', 'guest', '', 'admin;operator']) {
      const parsed = parseWriteRole(bad)
      expect(parsed.ok).toBe(false)
      if (!parsed.ok) expect(parsed.message).toContain('operator、engineer 或 admin')
    }
  })

  it('许可/联锁列解析 JSON 字符串数组，编号原文（含逗号空格）不裁剪不拆解', () => {
    const parsed = parsePolicyIds('[" remote,1 ","Gate, 2"]', '许可条件')
    expect(parsed).toEqual({ ok: true, value: [' remote,1 ', 'Gate, 2'] })
    expect(parsePolicyIds('[]', '联锁点位')).toEqual({ ok: true, value: [] })
    expect(policyOverlapId([' remote,1 '], ['remote,1'])).toBeUndefined()
    expect(policyOverlapId(['A, B'], ['A, B'])).toBe('A, B')
  })

  it.each([
    ['[A]', '不是有效的 JSON 字符串数组'],
    ['{"a":1}', '不是数组'],
    ['"A"', '不是数组'],
    ['["A", 1]', '不是字符串'],
    ['["A", null]', '不是字符串'],
    ['[""]', '空白编号'],
    ['["   "]', '空白编号'],
    ['["\u0085\uFEFF"]', '空白编号'],
    ['["A","A"]', '重复'],
    ['["A, B","A, B"]', '重复'],
  ])('非法内容 %s 明确阻断', (raw, text) => {
    const parsed = parsePolicyIds(raw, '许可条件')
    expect(parsed.ok).toBe(false)
    if (!parsed.ok) expect(parsed.message).toContain(text)
  })
})
