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
  good: '正常',
  simulated: '仿真',
  bad: '坏质量',
  uncertain: '不确定',
}

/** 对象原型上的属性名不是合法业务文案；允许原样回退的函数遇到它们按未知值处理。 */
function isPrototypeKey(key: string): boolean {
  return Object.hasOwn(Object.prototype, key)
}

/** 数据质量码兜底：后端只写这四个值，未知码中文标记后保留原文便于排查。 */
export function qualityLabel(quality: string | null | undefined): string {
  if (!quality) return '—'
  if (!Object.hasOwn(QUALITY_LABEL, quality)) return `未知质量（${quality}）`
  return QUALITY_LABEL[quality as TagQuality]
}

export const ROLE_LABEL: Readonly<Record<string, string>> = {
  viewer: '只读',
  operator: '操作员',
  engineer: '工程师',
  admin: '管理员',
  anonymous: '匿名',
  system: '系统',
}

export function roleLabel(role: string | null | undefined): string {
  if (!role) return '未登录'
  // 原型链上的 `constructor` / `toString` 不是角色，必须走中文兜底，绝不返回函数。
  if (!Object.hasOwn(ROLE_LABEL, role)) return `未知角色（${role}）`
  return ROLE_LABEL[role]
}

/** 审计行角色：空角色来自匿名写入，展示占位符而不是「未登录」。 */
export function auditRoleLabel(role: string | null | undefined): string {
  if (!role) return '—'
  if (!Object.hasOwn(ROLE_LABEL, role)) return `未知角色（${role}）`
  return ROLE_LABEL[role]
}

/* ---------- 审计日志中文化 ----------
 * 映射表逐项对应 `backend/` 中真实写入审计表的取值：
 * - action：`CommandGateway`、`ProjectSession.AuditSaveAsync`、`AlarmEngine`、`SqliteUserStore`
 * - result：`WriteResult.Result` 与 `SessionAudit`
 * - code：`CommandGateway.Execute` 的拒绝码与 `Program.cs` 的审计写失败码
 * - interlockQuality：`TagRuntimeValue.Quality`（`HmiJson.IsQuality` 四值）
 * 后端新增取值时先补这里，再补 `AUDIT_*_OPTIONS` 与 `panels.test.tsx`。
 */

export const AUDIT_ACTION_LABEL: Readonly<Record<string, string>> = {
  'command.dispatch': '指令下发意图',
  'command.write': '控制写点',
  'simulator.fault': '模拟故障',
  'alarm.ack': '报警确认',
  'auth.login': '登录',
  'auth.logout': '注销',
  'project.update': '工程配置更新',
  'screen.save': '画面保存',
  'screen.create': '新建画面',
  'screen.duplicate': '复制画面',
  'screen.delete': '删除画面',
  'asset.upload': '上传素材',
  'asset.delete': '删除素材',
  'tags.save': '点表保存',
  'ai.apply': 'AI 应用',
}

/** 未知动作也要可读：中文标记后保留原键，绝不裸露点号键。 */
export function auditActionLabel(action: string | null | undefined): string {
  if (!action) return '—'
  if (!Object.hasOwn(AUDIT_ACTION_LABEL, action)) return `未知动作（${action}）`
  return AUDIT_ACTION_LABEL[action]
}

/** 审计结果 → 中文与视觉色调；未知结果原样展示，绝不隐藏。 */
export const AUDIT_RESULT_LABEL: Readonly<Record<string, string>> = {
  ok: '成功',
  dispatching: '下发中',
  blocked_interlock: '联锁拦截',
  blocked_unknown: '未知态闭锁',
  rejected_auth: '鉴权拒绝',
  rejected_stale_binding: '绑定过期',
  rejected_duplicate: '重复指令拦截',
  rejected_validation: '校验失败',
  state_unknown: '状态未知',
  driver_error: '驱动错误',
  audit_error: '审计写入失败',
}

export function auditResultLabel(result: string | null | undefined): string {
  if (!result) return '—'
  if (!Object.hasOwn(AUDIT_RESULT_LABEL, result)) return `未知结果（${result}）`
  return AUDIT_RESULT_LABEL[result]
}

export function auditResultTone(result: string): 'good' | 'warn' | 'bad' {
  if (result === 'ok') return 'good'
  if (
    result === 'dispatching'
    || result === 'blocked_interlock'
    || result === 'blocked_unknown'
    || result === 'rejected_stale_binding'
    || result === 'rejected_duplicate'
  ) return 'warn'
  return 'bad'
}

/** 错误码 → 中文成因；未知码中文标记后保留原文，避免掩盖真实驱动/网关错误。 */
export const AUDIT_CODE_LABEL: Readonly<Record<string, string>> = {
  AUTH_REQUIRED: '未登录',
  FORBIDDEN: '角色权限不足',
  INVALID_COMMAND: '指令报文不合法',
  STALE_NODE_BINDING: '控件绑定已变更',
  CLIENT_COMMAND_ID_REQUIRED: '缺少操作编号',
  DUPLICATE_COMMAND_ID: '重复操作编号',
  UNKNOWN_TAG: '变量不存在',
  AMBIGUOUS_TAG: '变量重复定义',
  READ_ONLY: '变量只读',
  CONFIRMATION_REQUIRED: '缺少二次确认',
  INVALID_VALUE: '数值类型不匹配',
  VFD_REJECTED: '仿真变频器拒绝操作',
  INVALID_DRIVE_SIMULATION: '变频器仿真配置无效',
  VFD_MANAGED: '变量由变频器仿真管理',
  WRITE_POLICY_REQUIRED: '未授权实时写入',
  PHYSICAL_ADDRESS_CONFLICT: '物理地址冲突',
  WRITE_LIMIT_EXCEEDED: '超出写入安全限幅',
  BLOCKED_INTERLOCK: '联锁条件未满足',
  PREVIOUS_WRITE_UNKNOWN: '上次写入状态未知',
  WRITE_STATE_UNKNOWN: '写入结果未知',
  READBACK_MISMATCH: '写入回读不一致',
  STALE_READBACK: '过期回读已丢弃',
  DRIVER_UNAVAILABLE: '未配置在线驱动',
  DRIVER_ERROR: '驱动写入异常',
  AUDIT_WRITE_FAILED: '审计写入失败',
}

export function auditCodeLabel(code: string | null | undefined): string {
  if (!code) return '—'
  if (!Object.hasOwn(AUDIT_CODE_LABEL, code)) return `未知错误码（${code}）`
  return AUDIT_CODE_LABEL[code]
}

/**
 * 操作来源：后端没有独立的 `source` 列，来源由 `action` 承载——
 * `ai.apply` 表示 AI 提案落盘，已知动作都是人工触发，未知动作一律「来源未记录」
 * （不再臆测为系统自动，避免把未知写入伪装成有据可查的来源）。
 */
export const AUDIT_SOURCE_LABEL: Readonly<Record<string, string>> = {
  manual: '人工操作',
  ai: 'AI 提案',
  system: '系统自动',
  simulator: '仿真数据源',
  live: '现场数据源',
  unknown: '来源未记录',
}

export function auditSourceOf(action: string | null | undefined): string {
  if (action === 'ai.apply') return 'ai'
  if (action && Object.hasOwn(AUDIT_ACTION_LABEL, action)) return 'manual'
  return 'unknown'
}

export function auditSourceLabel(source: string | null | undefined): string {
  if (!source) return '—'
  if (!Object.hasOwn(AUDIT_SOURCE_LABEL, source)) return `其他来源（${source}）`
  return AUDIT_SOURCE_LABEL[source]
}

/** 操作人：匿名写入（actor 与 role 同为 anonymous）显示「匿名」，空值统一占位符。 */
export function auditActorText(
  actor: string | null | undefined, role: string | null | undefined,
): string {
  if (actor === 'anonymous' && role === 'anonymous') return '匿名'
  if (!actor) return '—'
  return actor
}

/**
 * 原因：`reason` 既可能是操作人填写的自由文本，也可能是后端英文提示、
 * 保存动作名（`screen.save`）或报警编号（`Alarm 12`）。已知形态一律中文，
 * 未知自由文本保留原文，避免把操作人的说明改写或丢弃。
 *
 * `code` 提供错误码上下文：后端写入了英文异常但固定映射未覆盖时，
 * 用错误码给出中文定性前缀（`INVALID_COMMAND` / `DRIVER_ERROR` / `INVALID_VALUE`），
 * 既保留原文可追溯，又不让英文直接暴露给操作员。没有 `code` 的自由文本绝不加前缀。
 */
const AUDIT_REASON_TEXT: Readonly<Record<string, string>> = {
  'The control binding has changed. Reload the screen and try again.': '控件绑定已变更，请重新加载画面后重试。',
  'The target tag does not exist.': '目标变量不存在。',
  'The target tag is defined more than once.': '目标变量重复定义。',
  'The target tag is read-only.': '目标变量为只读，不允许写入。',
  'Explicit confirmation is required.': '缺少二次确认，已拒绝下发。',
  'No live driver is configured.': '未配置在线驱动，无法下发。',
  'Sign in to issue commands.': '未登录，不能下发控制指令。',
  'This role cannot issue commands.': '当前角色无权下发控制指令。',
  'Expected a JSON object.': '指令报文必须是 JSON 对象。',
}

/** 后端数据类型 → 中文类型名；未知类型保留原文，避免臆造。 */
const REASON_TYPE_LABEL: Readonly<Record<string, string>> = {
  bool: '布尔值',
  int16: '16 位整数',
  int32: '32 位整数',
  uint16: '无符号 16 位整数',
  uint32: '无符号 32 位整数',
  float32: '32 位浮点数',
  float64: '64 位浮点数',
  string: '字符串',
}

const JSON_PARSE_REASON = /^(?:The JSON value could not be converted to|The JSON value is not in a supported format|JSON deserialization for type|Could not deserialize)/

/** 错误码 → 中文定性前缀，仅在固定映射未命中时兜底英文异常原文。 */
const REASON_CODE_PREFIX: Readonly<Record<string, string>> = {
  INVALID_COMMAND: '指令报文不合法',
  DRIVER_ERROR: '驱动写入异常',
  INVALID_VALUE: '数值类型不匹配',
}

export function auditReasonText(
  reason: string | null | undefined, code?: string | null,
): string {
  const text = reason?.trim()
  if (!text) return '—'
  if (Object.hasOwn(AUDIT_ACTION_LABEL, text)) return AUDIT_ACTION_LABEL[text]
  if (Object.hasOwn(AUDIT_REASON_TEXT, text)) return AUDIT_REASON_TEXT[text]
  const alarm = /^Alarm (\d+)$/.exec(text)
  if (alarm) return `报警 #${alarm[1]}`
  const typed = /^Expected a non-null (\S+) value\.$/.exec(text)
  if (typed) {
    const type = Object.hasOwn(REASON_TYPE_LABEL, typed[1]) ? REASON_TYPE_LABEL[typed[1]] : typed[1]
    return `数值类型应为 ${type}，且不能为空。`
  }
  const interlock = /^Interlock '(.+)' is active or unavailable\.$/.exec(text)
  if (interlock) return `联锁变量「${interlock[1]}」已动作或不可用。`
  if (JSON_PARSE_REASON.test(text)) return `指令报文解析失败：${text}`
  if (code && Object.hasOwn(REASON_CODE_PREFIX, code)) {
    return `${REASON_CODE_PREFIX[code]}：${text}`
  }
  if (isPrototypeKey(text)) return `未知原因（${text}）`
  return text
}

/** 来源地址：空值来自未取到客户端 IP 的写入，回环地址标为「本机」。 */
export function auditClientText(clientIp: string | null | undefined): string {
  const text = clientIp?.trim()
  if (!text) return '未知来源'
  if (text === '127.0.0.1' || text === '::1' || text === 'localhost') return `本机（${text}）`
  return text
}

/**
 * 审计值：布尔与数字原样，对象走紧凑 JSON。
 *
 * 字符串的语义取决于来源：`kind === 'alarm'`（仅 `alarm.ack`）才把 `AlarmState` /
 * `AuditResult` 译成中文；点位值（`kind === 'tag'`，含 `command.write`、各类保存、
 * `ai.apply`）必须原样显示——`ok` 是点位字符串 `'ok'`，不是写入结果「成功」，
 * `constructor` / `__proto__` 也是合法点值，不能按原型键改写。
 */
export function auditValueText(value: unknown, kind: 'tag' | 'alarm' = 'tag'): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') {
    if (kind === 'alarm') {
      if (Object.hasOwn(STATE_LABEL, value)) return STATE_LABEL[value as AlarmState]
      if (Object.hasOwn(AUDIT_RESULT_LABEL, value)) return AUDIT_RESULT_LABEL[value]
      // 报警状态的合法取值只有四个；未知字符串（含原型属性名）不得返回函数或裸键。
      return `未知报警状态（${value}）`
    }
    return value
  }
  return valueText(value)
}

export const AUDIT_ACTION_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'command.dispatch', label: '指令下发意图' },
  { value: 'command.write', label: '控制写点' },
  { value: 'simulator.fault', label: '模拟故障' },
  { value: 'alarm.ack', label: '报警确认' },
  { value: 'auth.login', label: '登录' },
  { value: 'auth.logout', label: '注销' },
  { value: 'project.update', label: '工程配置更新' },
  { value: 'screen.save', label: '画面保存' },
  { value: 'screen.create', label: '新建画面' },
  { value: 'screen.duplicate', label: '复制画面' },
  { value: 'screen.delete', label: '删除画面' },
  { value: 'asset.upload', label: '上传素材' },
  { value: 'asset.delete', label: '删除素材' },
  { value: 'tags.save', label: '点表保存' },
  { value: 'ai.apply', label: 'AI 应用' },
]

export const AUDIT_RESULT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'ok', label: '成功' },
  { value: 'dispatching', label: '下发中' },
  { value: 'blocked_interlock', label: '联锁拦截' },
  { value: 'blocked_unknown', label: '未知态闭锁' },
  { value: 'rejected_auth', label: '鉴权拒绝' },
  { value: 'rejected_stale_binding', label: '绑定过期' },
  { value: 'rejected_duplicate', label: '重复指令拦截' },
  { value: 'rejected_validation', label: '校验失败' },
  { value: 'state_unknown', label: '状态未知' },
  { value: 'driver_error', label: '驱动错误' },
  // `audit_error` 是响应专用、不落库的结果（后端 `Program.cs` 只在审计写入失败的
  // HTTP 响应里返回），因此不作为筛选下拉项；`AUDIT_RESULT_LABEL.audit_error`
  // 仍保留用于展示兼容。
]

/** 审计/报警里 `oldValue` / `newValue` 可能是任意 JSON，统一转紧凑可读文本。 */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    const json = JSON.stringify(value)
    // `JSON.stringify` 对函数/符号返回 `undefined`，不能让它穿透成非字符串。
    return typeof json === 'string' ? json : String(value)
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
