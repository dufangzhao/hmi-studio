import type { AlarmPriority, AlarmState, TagQuality } from '../contracts'

/** 统一时间格式：`YYYY-MM-DD HH:MM:SS`，本地时区，等宽数字友好。 */
export function formatDateTime(tsMs: number | null | undefined): string {
  if (tsMs === null || tsMs === undefined || !Number.isFinite(tsMs)) return '—'
  const date = new Date(tsMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function formatClock(tsMs: number | null | undefined): string {
  if (tsMs === null || tsMs === undefined || !Number.isFinite(tsMs)) return '—'
  const date = new Date(tsMs)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export const PRIORITY_LABEL: Readonly<Record<AlarmPriority, string>> = {
  critical: '紧急',
  high: '高',
  medium: '中',
  low: '低',
}

export const PRIORITY_ORDER: readonly AlarmPriority[] = ['critical', 'high', 'medium', 'low']

export const STATE_LABEL: Readonly<Record<AlarmState, string>> = {
  active_unack: '活动 · 未确认',
  active_ack: '活动 · 已确认',
  returned_unack: '已恢复 · 未确认',
  cleared: '已清除',
}

export const QUALITY_LABEL: Readonly<Record<TagQuality, string>> = {
  good: 'good',
  simulated: 'simulated',
  bad: 'bad',
  uncertain: 'uncertain',
}

export const ROLE_LABEL: Readonly<Record<string, string>> = {
  viewer: '只读',
  operator: '操作员',
  engineer: '工程师',
  admin: '管理员',
}

export function roleLabel(role: string | null | undefined): string {
  if (!role) return '未登录'
  return ROLE_LABEL[role] ?? role
}

/** 审计结果 → 中文与视觉色调；未知结果原样展示，绝不隐藏。 */
export const AUDIT_RESULT_LABEL: Readonly<Record<string, string>> = {
  ok: '成功',
  blocked_interlock: '联锁拦截',
  rejected_auth: '鉴权拒绝',
  rejected_stale_binding: '绑定过期',
  rejected_validation: '校验失败',
  driver_error: '驱动错误',
  audit_error: '审计失败',
}

export function auditResultTone(result: string): 'good' | 'warn' | 'bad' {
  if (result === 'ok') return 'good'
  if (result === 'blocked_interlock' || result === 'rejected_stale_binding') return 'warn'
  return 'bad'
}

export const AUDIT_ACTION_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'command.write', label: '控制写点' },
  { value: 'alarm.ack', label: '报警确认' },
  { value: 'auth.login', label: '登录' },
  { value: 'auth.logout', label: '注销' },
  { value: 'screen.save', label: '画面保存' },
  { value: 'tags.save', label: '点表保存' },
  { value: 'ai.apply', label: 'AI 应用' },
]

export const AUDIT_RESULT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'ok', label: '成功' },
  { value: 'blocked_interlock', label: '联锁拦截' },
  { value: 'rejected_auth', label: '鉴权拒绝' },
  { value: 'rejected_stale_binding', label: '绑定过期' },
  { value: 'rejected_validation', label: '校验失败' },
]

/** 审计/报警里 `oldValue` / `newValue` 可能是任意 JSON，统一转紧凑可读文本。 */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 时间窗预设：毫秒长度 + 中文标签，供趋势弹窗分段按钮使用。 */
export const TREND_WINDOWS = [
  { id: '15m', label: '15 分钟', spanMs: 15 * 60_000 },
  { id: '1h', label: '1 小时', spanMs: 60 * 60_000 },
  { id: '6h', label: '6 小时', spanMs: 6 * 60 * 60_000 },
  { id: '24h', label: '24 小时', spanMs: 24 * 60 * 60_000 },
  { id: '7d', label: '7 天', spanMs: 7 * 24 * 60 * 60_000 },
] as const

export type TrendWindowId = (typeof TREND_WINDOWS)[number]['id']

export function trendWindow(id: TrendWindowId) {
  return TREND_WINDOWS.find((window) => window.id === id) ?? TREND_WINDOWS[1]
}
