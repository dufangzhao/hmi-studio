import type { TagDefinition } from '../../contracts'
import type { ParsedValue } from './values'
import type { ImportFieldKey } from './types'

/** 与契约、后端 Diagnostics 一致的最低操作角色及高低顺序。 */
export type WriteRole = NonNullable<TagDefinition['minWriteRole']>
export type PolicyFieldKey = Extract<ImportFieldKey, 'minWriteRole' | 'permissives' | 'interlocks'>

export const POLICY_FIELD_KEYS: readonly PolicyFieldKey[] = ['minWriteRole', 'permissives', 'interlocks']
export const POLICY_COLUMN_LABELS: Record<PolicyFieldKey, string> = {
  minWriteRole: '最低操作角色',
  permissives: '许可条件',
  interlocks: '联锁点位',
}

const ROLE_RANK: Record<WriteRole, number> = { operator: 0, engineer: 1, admin: 2 }

export function isPolicyFieldKey(key: ImportFieldKey | null | undefined): key is PolicyFieldKey {
  return key === 'minWriteRole' || key === 'permissives' || key === 'interlocks'
}

export function parseWriteRole(raw: string): ParsedValue<WriteRole> {
  const value = raw.trim().toLowerCase()
  if (value === 'operator' || value === 'engineer' || value === 'admin') return { ok: true, value }
  return {
    ok: false,
    message: `最低操作角色「${raw}」无效；只能是 operator、engineer 或 admin。`,
  }
}

export function writeRoleRank(role: WriteRole): number {
  return ROLE_RANK[role]
}

/** 与后端 IsBlankTagId 一致：仅由空白字符组成（含 `\u0085` 与 `\uFEFF`）即空白编号。 */
export function isBlankTagId(value: string): boolean {
  return !/[^\s\u0085\uFEFF]/.test(value)
}

/** 表格中的许可/联锁列存 JSON 字符串数组；编号原文保留，不做 trim 或按分隔符拆解。 */
export function parsePolicyIds(raw: string, label: string): ParsedValue<string[]> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      message: `${label}不是有效的 JSON 字符串数组；请填写例如 ["编号1","编号2"]，不会按逗号或空格拆解编号。`,
    }
  }
  if (!Array.isArray(parsed)) {
    return {
      ok: false,
      message: `${label}必须是 JSON 字符串数组（例如 ["编号1"]），当前不是数组。`,
    }
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < parsed.length; index += 1) {
    const item: unknown = parsed[index]
    if (typeof item !== 'string') {
      return {
        ok: false,
        message: `${label}第 ${index + 1} 项不是字符串；每个编号都必须写成带引号的文本。`,
      }
    }
    if (isBlankTagId(item)) {
      return {
        ok: false,
        message: `${label}第 ${index + 1} 项是空白编号；每个编号都必须填写。`,
      }
    }
    if (seen.has(item)) {
      return {
        ok: false,
        message: `${label}中编号 ${JSON.stringify(item)} 重复；请只保留一项。`,
      }
    }
    seen.add(item)
    ids.push(item)
  }
  return { ok: true, value: ids }
}

export function samePolicyIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** 表格只能补充原有限制；已有编号一个都不能少。 */
export function isPolicySuperset(next: readonly string[], previous: readonly string[] | undefined): boolean {
  if (!previous?.length) return true
  const present = new Set(next)
  return previous.every((id) => present.has(id))
}

export function policyOverlapId(
  permissives: readonly string[] | undefined,
  interlocks: readonly string[] | undefined,
): string | undefined {
  if (!permissives?.length || !interlocks?.length) return undefined
  const blocked = new Set(interlocks)
  return permissives.find((id) => blocked.has(id))
}
