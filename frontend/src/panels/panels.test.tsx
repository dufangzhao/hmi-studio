import { isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AlarmEvent, AuditEntry } from '../contracts'
import { Tooltip } from '../components/Tooltip'
import { findElement } from '../test/renderHooks'
import { AlarmBanner } from './AlarmBanner'
import { AlarmDrawer } from './AlarmDrawer'
import { AuditDetail, AuditDrawer, AuditRow } from './AuditDrawer'
import { LoginModal } from './LoginModal'
import {
  AUDIT_ACTION_LABEL, AUDIT_CODE_LABEL, AUDIT_RESULT_LABEL, AUDIT_RESULT_OPTIONS, auditActionLabel,
  auditActorText, auditClientText, auditCodeLabel, auditReasonText, auditResultLabel, auditRoleLabel,
  auditSourceLabel, auditSourceOf, auditValueText, qualityLabel, roleLabel,
} from './format'

const alarm = (over: Partial<AlarmEvent> = {}): AlarmEvent => ({
  id: 1, tagId: 'N1.temp', ruleType: 'hh', priority: 'critical', state: 'active_unack',
  raisedAtMs: 1_700_000_000_000, triggerValue: 99.5, message: '绕组温度超高限', threshold: 95, ...over,
})

const noop = () => {}

afterEach(() => vi.unstubAllGlobals())

function render(element: ReactElement): string {
  return renderToStaticMarkup(element)
}

/**
 * 递归收集带指定 `label`/`children` 文案的按钮，用于在 node 环境验证禁用态与回调绑定
 * （无 DOM，只能从 React 元素树断言，而不是模拟点击）。
 */
function findButtons(node: ReactNode, label: string): ReactElement<{
  disabled?: boolean
  title?: string
  onClick?: () => void
}>[] {
  const found: ReactElement<{ disabled?: boolean; title?: string; onClick?: () => void }>[] = []
  const walk = (current: ReactNode) => {
    if (Array.isArray(current)) { current.forEach(walk); return }
    if (!isValidElement<{ children?: ReactNode; label?: string }>(current)) return
    const props = current.props
    const text = typeof props.children === 'string' ? props.children : props.label
    if (text === label) {
      found.push(current as ReactElement<{ disabled?: boolean; title?: string; onClick?: () => void }>)
    }
    walk(props.children)
  }
  walk(node)
  return found
}

it('renders the login form with dev quick-account role fills', () => {
  const markup = render(
    <LoginModal
      open devQuickAccounts={['admin', 'engineer', 'operator', 'viewer']}
      hint="编辑画面需要工程师账号。" onClose={noop}
    />,
  )

  expect(markup).toContain('登录 HMI')
  expect(markup).toContain('编辑画面需要工程师账号。')
  // 4 个演示角色都以中文角色名出现，并附带可填充的用户名。
  expect(markup).toContain('管理员')
  expect(markup).toContain('工程师')
  expect(markup).toContain('操作员')
  expect(markup).toContain('只读')
  expect(markup).toContain('admin')
  expect(markup).toContain('engineer')
  expect(markup).toContain('type="password"')
  expect(markup).toContain('autoComplete="username"')
  expect(markup).toContain('HttpOnly Cookie')
})

it('hides dev quick accounts outside dev mode and renders nothing when closed', () => {
  const production = render(<LoginModal open devQuickAccounts={[]} onClose={noop} />)
  expect(production).not.toContain('开发模式演示账号')

  expect(render(<LoginModal open={false} onClose={noop} />)).toBe('')
})

it('shows the newest unacknowledged high-priority alarm with acknowledge and mute controls', () => {
  const alarms = [
    alarm({ id: 1, raisedAtMs: 10, priority: 'high' }),
    alarm({ id: 2, raisedAtMs: 20 }),
    alarm({ id: 3, raisedAtMs: 30, state: 'active_ack' }),
  ]
  const markup = render(
    <AlarmBanner
      alarms={alarms} canAck pending={false} muted={false}
      onAck={noop} onOpenAll={noop} onToggleMute={noop} onDismiss={noop}
    />,
  )

  expect(markup).toContain('绕组温度超高限')
  expect(markup).toContain('N1.temp')
  expect(markup).toContain('紧急')
  expect(markup).toContain('立即确认')
  expect(markup).toContain('查看全部')
  expect(markup).toContain('共 2 条高优先级未确认')
  expect(markup).toContain('data-priority="critical"')
  expect(markup).not.toContain('disabled')
})

it('disables acknowledge for viewers and renders nothing without urgent alarms', () => {
  const viewer = render(
    <AlarmBanner
      alarms={[alarm()]} canAck={false} pending={false} muted
      onAck={noop} onOpenAll={noop} onToggleMute={noop} onDismiss={noop}
    />,
  )
  expect(viewer).toContain('需要操作员及以上账号才能确认报警')
  expect(viewer).toMatch(/<button[^>]*disabled=""[^>]*>立即确认<\/button>/)

  // 只有中/低优先级或已确认报警时不出现浮条。
  expect(render(
    <AlarmBanner
      alarms={[alarm({ priority: 'medium' }), alarm({ id: 9, state: 'active_ack' })]}
      canAck pending={false} muted={false}
      onAck={noop} onOpenAll={noop} onToggleMute={noop} onDismiss={noop}
    />,
  )).toBe('')
})

it('renders the alarm center with live active rows, state labels and permission hints', () => {
  const markup = render(
    <AlarmDrawer
      open activeAlarms={[alarm(), alarm({ id: 2, state: 'returned_unack', priority: 'medium' })]}
      canAck onClose={noop} onNotify={noop}
    />,
  )

  expect(markup).toContain('报警中心')
  expect(markup).toContain('当前活动')
  expect(markup).toContain('按变量编号或消息筛选')
  expect(markup).toContain('历史报警')
  expect(markup).toContain('活动 · 未确认')
  expect(markup).toContain('已恢复 · 未确认')
  expect(markup).toContain('全部确认（2）')
  expect(markup).toContain('绕组温度超高限')
  expect(markup).toContain('99.5') // 触发值以紧凑文本回显
  expect(markup).toContain('95') // 限值
  expect(markup).not.toContain('仅可查看')
})

it('locks acknowledge controls for read-only viewers in the alarm center', () => {
  const markup = render(
    <AlarmDrawer open activeAlarms={[alarm()]} canAck={false} onClose={noop} onNotify={noop} />,
  )
  expect(markup).toContain('未登录或只读账号：仅可查看，确认操作需要操作员及以上权限。')
  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>全部确认（1）<\/button>/)
  expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>确认<\/button>/)
})

it('renders the audit drawer filters and refuses to query without permission', () => {
  const allowed = render(<AuditDrawer open canQuery onClose={noop} />)
  expect(allowed).toContain('审计日志')
  expect(allowed).toContain('按动作筛选')
  expect(allowed).toContain('按结果筛选')
  expect(allowed).toContain('全部动作')
  expect(allowed).toContain('全部结果')
  expect(allowed).toContain('控制写点')
  expect(allowed).toContain('联锁拦截')
  expect(allowed).toContain('操作人')
  expect(allowed).toContain('变量编号')
  // 枚举键只保留为筛选项的 value，绝不作为可见文案出现。
  expect(allowed).toContain('value="command.write"')
  expect(allowed).not.toContain('>command.write<')
  expect(allowed).not.toContain('>blocked_interlock<')
  expect(allowed).not.toContain('控制写点 · command.write')
  expect(allowed).not.toContain('actor')
  expect(allowed).not.toContain('tagId')

  const denied = render(<AuditDrawer open canQuery={false} onClose={noop} />)
  expect(denied).toContain('审计查询需要操作员及以上账号，请先登录。')
  expect(denied).not.toContain('按动作筛选')
})

it('renders nothing when the drawers are closed', () => {
  expect(render(<AlarmDrawer open={false} activeAlarms={[]} canAck onClose={noop} onNotify={noop} />)).toBe('')
  expect(render(<AuditDrawer open={false} canQuery onClose={noop} />)).toBe('')
})

/* ---------- 审计日志全中文化 ---------- */

const blockedEntry: AuditEntry = {
  tsMs: 1_700_000_000_000, actor: 'zhang.gong', role: 'operator', clientIp: '::1',
  action: 'command.write', tagId: 'qf1.open', requestId: 'req-1', result: 'blocked_interlock',
  oldValue: false, newValue: true, interlockTag: 'qf1.lock', interlockValue: true, interlockQuality: 'good',
  screenId: 'main-power', nodeId: 'N1', reason: "Interlock 'qf1.lock' is active or unavailable.",
  code: 'BLOCKED_INTERLOCK',
}

describe('audit localization', () => {
  it('maps every audit action and result written by the backend', () => {
    // 键集必须与 backend 写入的枚举完全一致：少一项就会漏翻，多一项就是臆造。
    expect(Object.keys(AUDIT_ACTION_LABEL)).toEqual([
      'command.dispatch', 'command.write', 'simulator.fault', 'alarm.ack', 'auth.login', 'auth.logout',
      'project.update', 'screen.save', 'screen.create', 'screen.duplicate', 'screen.delete',
      'asset.upload', 'asset.delete', 'tags.save', 'ai.apply',
    ])
    expect(Object.values(AUDIT_ACTION_LABEL)).toEqual([
      '指令下发意图', '控制写点', '模拟故障', '报警确认', '登录', '注销',
      '工程配置更新', '画面保存', '新建画面', '复制画面', '删除画面',
      '上传素材', '删除素材', '点表保存', 'AI 应用',
    ])
    expect(Object.keys(AUDIT_RESULT_LABEL)).toEqual([
      'ok', 'dispatching', 'blocked_interlock', 'blocked_unknown', 'rejected_auth',
      'rejected_stale_binding', 'rejected_duplicate', 'rejected_validation', 'state_unknown',
      'driver_error', 'audit_error',
    ])
    expect(Object.values(AUDIT_RESULT_LABEL)).toEqual([
      '成功', '下发中', '联锁拦截', '未知态闭锁', '鉴权拒绝', '绑定过期', '重复指令拦截', '校验失败',
      '状态未知', '驱动错误', '审计写入失败',
    ])
    for (const [key, label] of Object.entries(AUDIT_ACTION_LABEL)) {
      expect(auditActionLabel(key)).toBe(label)
    }
    for (const [key, label] of Object.entries(AUDIT_RESULT_LABEL)) {
      expect(auditResultLabel(key)).toBe(label)
    }
  })

  it('maps every backend rejection code and quality code', () => {
    expect(Object.keys(AUDIT_CODE_LABEL)).toEqual([
      'AUTH_REQUIRED', 'FORBIDDEN', 'INVALID_COMMAND', 'STALE_NODE_BINDING',
      'CLIENT_COMMAND_ID_REQUIRED', 'DUPLICATE_COMMAND_ID', 'UNKNOWN_TAG',
      'AMBIGUOUS_TAG', 'READ_ONLY', 'CONFIRMATION_REQUIRED', 'INVALID_VALUE',
      'VFD_REJECTED', 'INVALID_DRIVE_SIMULATION', 'VFD_MANAGED',
      'WRITE_POLICY_REQUIRED', 'PHYSICAL_ADDRESS_CONFLICT', 'WRITE_LIMIT_EXCEEDED',
      'BLOCKED_INTERLOCK', 'PREVIOUS_WRITE_UNKNOWN', 'WRITE_STATE_UNKNOWN',
      'READBACK_MISMATCH', 'STALE_READBACK', 'DRIVER_UNAVAILABLE', 'DRIVER_ERROR',
      'AUDIT_WRITE_FAILED',
    ])
    for (const [key, label] of Object.entries(AUDIT_CODE_LABEL)) {
      expect(auditCodeLabel(key)).toBe(label)
    }
    expect(qualityLabel('good')).toBe('正常')
    expect(qualityLabel('simulated')).toBe('仿真')
    expect(qualityLabel('bad')).toBe('坏质量')
    expect(qualityLabel('uncertain')).toBe('不确定')
    expect(qualityLabel(null)).toBe('—')
  })

  it('never leaves an unknown enum bare', () => {
    expect(auditActionLabel('report.export')).toBe('未知动作（report.export）')
    expect(auditResultLabel('timed_out')).toBe('未知结果（timed_out）')
    expect(auditCodeLabel('GATEWAY_TIMEOUT')).toBe('未知错误码（GATEWAY_TIMEOUT）')
    expect(qualityLabel('stale')).toBe('未知质量（stale）')
    expect(auditRoleLabel('auditor')).toBe('未知角色（auditor）')
    expect(auditActionLabel('')).toBe('—')
    expect(auditActionLabel(null)).toBe('—')
  })

  it('translates reasons, values, roles, sources and client addresses', () => {
    // reason 的三种真实形态：保存动作名、报警编号、后端英文提示。
    expect(auditReasonText('screen.save')).toBe('画面保存')
    expect(auditReasonText('Alarm 12')).toBe('报警 #12')
    expect(auditReasonText('The target tag is read-only.')).toBe('目标变量为只读，不允许写入。')
    expect(auditReasonText('Expected a non-null float64 value.')).toBe('数值类型应为 64 位浮点数，且不能为空。')
    expect(auditReasonText("Interlock 'qf1.lock' is active or unavailable."))
      .toBe('联锁变量「qf1.lock」已动作或不可用。')
    // 操作人手填的原因原样保留，不能被改写或丢弃。
    expect(auditReasonText('检修后复归')).toBe('检修后复归')
    expect(auditReasonText(null)).toBe('—')

    expect(auditValueText(true)).toBe('是')
    expect(auditValueText(false)).toBe('否')
    // 字符串点值必须原样显示，只有 alarm.ack 的报警状态才翻译。
    expect(auditValueText('active_unack')).toBe('active_unack')
    expect(auditValueText('active_unack', 'alarm')).toBe('活动 · 未确认')
    expect(auditValueText('ok')).toBe('ok')
    expect(auditValueText('ok', 'alarm')).toBe('成功')
    expect(auditValueText(12.5)).toBe('12.5')
    expect(auditValueText({ a: 1 })).toBe('{"a":1}')
    expect(auditValueText(null)).toBe('—')

    expect(auditRoleLabel('operator')).toBe('操作员')
    expect(auditRoleLabel('anonymous')).toBe('匿名')
    expect(auditRoleLabel('')).toBe('—')

    expect(auditClientText('')).toBe('未知来源')
    expect(auditClientText('::1')).toBe('本机（::1）')
    expect(auditClientText('10.2.3.4')).toBe('10.2.3.4')

    expect(auditSourceOf('ai.apply')).toBe('ai')
    expect(auditSourceOf('command.write')).toBe('manual')
    expect(auditSourceOf('report.export')).toBe('unknown')
    expect(auditSourceLabel('ai')).toBe('AI 提案')
    expect(auditSourceLabel('simulator')).toBe('仿真数据源')
    expect(auditSourceLabel('unknown')).toBe('来源未记录')
    expect(auditSourceLabel('report.export')).toBe('其他来源（report.export）')
  })

  it('renders the expanded detail with Chinese field labels and Chinese values', () => {
    const markup = render(<AuditDetail entry={blockedEntry} />)

    for (const label of [
      '操作人', '角色', '请求编号', '来源地址', '操作来源', '变更前', '变更后',
      '联锁变量', '联锁值', '画面', '节点', '原因', '错误码',
    ]) {
      expect(markup).toContain(`<dt>${label}</dt>`)
    }
    // 英文技术字段名一律不得作为标签出现。
    for (const field of [
      'requestId', 'clientIp', 'oldValue', 'newValue', 'interlockTag', 'interlockValue', 'screenId', 'nodeId',
      '<dt>actor</dt>', '<dt>role</dt>', '<dt>reason</dt>', '<dt>code</dt>',
    ]) {
      expect(markup).not.toContain(field)
    }

    expect(markup).toContain('zhang.gong')
    expect(markup).toContain('<dd>操作员</dd>')
    expect(markup).toContain('req-1')
    expect(markup).toContain('本机（::1）')
    expect(markup).toContain('人工操作')
    expect(markup).toContain('<dd class="hmi-audit-row__mono">否</dd>') // 变更前布尔值
    expect(markup).toContain('<dd class="hmi-audit-row__mono tabular-nums">是 · 正常</dd>') // 联锁值 + 质量
    expect(markup).toContain('main-power')
    expect(markup).toContain('N1')
    expect(markup).toContain('联锁变量「qf1.lock」已动作或不可用。')
    expect(markup).toContain('联锁条件未满足')
    // 原始错误码只在悬停时展示。
    expect(markup).not.toContain('>BLOCKED_INTERLOCK<')
    expect(findElement(AuditDetail({ entry: blockedEntry }), (node) =>
      node.type === Tooltip && node.props.content === 'BLOCKED_INTERLOCK')).toBeDefined()
  })

  it('renders the summary row in Chinese and keeps raw keys only as tooltips', () => {
    const open = render(<AuditRow entry={blockedEntry} open onToggle={noop} />)
    expect(open).toContain('控制写点')
    expect(open).toContain('联锁拦截')
    expect(open).toContain('操作员')
    expect(open).toContain('zhang.gong')
    expect(open).toContain('qf1.open')
    const row = AuditRow({ entry: blockedEntry, open: true, onToggle: noop })
    for (const content of ['command.write', 'blocked_interlock']) {
      expect(findElement(row, (node) => node.type === Tooltip && node.props.content === content)).toBeDefined()
    }
    expect(open).not.toContain('title=')
    expect(open).not.toContain('>command.write<')
    expect(open).not.toContain('>blocked_interlock<')
    expect(open).not.toContain('>operator<')
    expect(open).toContain('请求编号')

    expect(render(<AuditRow entry={blockedEntry} open={false} onToggle={noop} />)).not.toContain('请求编号')
  })

  it('labels AI-applied saves as AI 提案 and hides empty optional fields', () => {
    const aiEntry: AuditEntry = {
      ...blockedEntry, action: 'ai.apply', reason: 'screen.save', interlockTag: null,
      interlockValue: null, interlockQuality: null, code: null,
    }
    const markup = render(<AuditRow entry={aiEntry} open onToggle={noop} />)
    expect(markup).toContain('AI 应用')
    expect(markup).toContain('AI 提案')
    expect(markup).toContain('画面保存') // reason 里的动作名同样翻译
    expect(markup).not.toContain('联锁变量')
    expect(markup).not.toContain('错误码')
  })
})

/* ---------- Gate G-P3-1 回归（WP-3A 修复项） ---------- */

describe('gate G-P3-1 regressions', () => {
  // 后端 `tag.DataType` 的完整取值域，中文类型名必须逐项对应。
  const typeCases: ReadonlyArray<[string, string]> = [
    ['bool', '布尔值'],
    ['int16', '16 位整数'],
    ['int32', '32 位整数'],
    ['uint16', '无符号 16 位整数'],
    ['uint32', '无符号 32 位整数'],
    ['float32', '32 位浮点数'],
    ['float64', '64 位浮点数'],
    ['string', '字符串'],
  ]

  it('P1-1 keeps string tag values literal and translates only alarm values', () => {
    expect(auditValueText('ok')).toBe('ok')
    expect(auditValueText('active_ack')).toBe('active_ack')
    expect(auditValueText('ok', 'alarm')).toBe('成功')
    expect(auditValueText('active_ack', 'alarm')).toBe('活动 · 已确认')
    expect(auditValueText(true)).toBe('是')
    expect(auditValueText(false)).toBe('否')

    const writeEntry: AuditEntry = {
      ...blockedEntry, oldValue: 'ok', newValue: 'active_ack', interlockTag: null,
      interlockValue: null, interlockQuality: null, reason: null, code: null,
    }
    const writeMarkup = render(<AuditDetail entry={writeEntry} />)
    expect(writeMarkup).toContain('>ok<')
    expect(writeMarkup).toContain('>active_ack<')
    expect(writeMarkup).not.toContain('成功')
    expect(writeMarkup).not.toContain('活动 · 已确认')

    const ackEntry: AuditEntry = {
      ...blockedEntry, action: 'alarm.ack', oldValue: 'active_unack', newValue: 'active_ack',
      interlockTag: null, interlockValue: null, interlockQuality: null, reason: 'Alarm 12', code: null,
    }
    const ackMarkup = render(<AuditDetail entry={ackEntry} />)
    expect(ackMarkup).toContain('活动 · 未确认')
    expect(ackMarkup).toContain('活动 · 已确认')
    expect(ackMarkup).toContain('报警 #12')
  })

  it('P1-2 localizes the known backend reason shapes with Chinese type names', () => {
    expect(auditReasonText('Expected a JSON object.')).toBe('指令报文必须是 JSON 对象。')
    for (const [type, label] of typeCases) {
      expect(auditReasonText(`Expected a non-null ${type} value.`))
        .toBe(`数值类型应为 ${label}，且不能为空。`)
      expect(auditReasonText(`Expected a non-null ${type} value.`, 'INVALID_VALUE'))
        .toBe(`数值类型应为 ${label}，且不能为空。`)
    }
  })

  it('P1-2 classifies unmatched backend reasons by error code and preserves operator text', () => {
    const driver = 'Access to the path tags.json is denied.'
    expect(auditReasonText(driver, 'DRIVER_ERROR')).toBe(`驱动写入异常：${driver}`)
    expect(auditReasonText('Unexpected serialization fault', 'INVALID_COMMAND'))
      .toBe('指令报文不合法：Unexpected serialization fault')
    expect(auditReasonText('Unexpected serialization fault', 'INVALID_VALUE'))
      .toBe('数值类型不匹配：Unexpected serialization fault')
    expect(auditReasonText('Unexpected serialization fault', 'AUDIT_WRITE_FAILED'))
      .toBe('Unexpected serialization fault')
    const json = 'The JSON value could not be converted to Hmi.Runtime.WriteCommand.'
    expect(auditReasonText(json, 'INVALID_COMMAND')).toBe(`指令报文解析失败：${json}`)
    // 无错误码的自由文本必须原样保留，不得加前缀。
    expect(auditReasonText('检修后复归')).toBe('检修后复归')
    expect(auditReasonText('检修后复归', null)).toBe('检修后复归')
  })

  it('P1-2 exposes the raw reason in the detail tooltip', () => {
    const raw = 'The JSON value could not be converted to System.Boolean.'
    const entry: AuditEntry = { ...blockedEntry, reason: raw, code: 'INVALID_COMMAND' }
    const markup = render(<AuditDetail entry={entry} />)
    expect(findElement(AuditDetail({ entry }), (node) => node.type === Tooltip && node.props.content === raw)).toBeDefined()
    expect(markup).toContain('指令报文解析失败')
    expect(markup).not.toContain('>The JSON value could not be converted')
  })

  it('P1-3 never resolves label lookups through the object prototype', () => {
    const keys = ['constructor', '__proto__', 'toString']
    const lookups: ReadonlyArray<[string, (key: string) => string]> = [
      ['roleLabel', (key) => roleLabel(key)],
      ['auditRoleLabel', (key) => auditRoleLabel(key)],
      ['auditActionLabel', (key) => auditActionLabel(key)],
      ['auditResultLabel', (key) => auditResultLabel(key)],
      ['auditCodeLabel', (key) => auditCodeLabel(key)],
      ['qualityLabel', (key) => qualityLabel(key)],
      ['auditSourceLabel', (key) => auditSourceLabel(key)],
      ['auditReasonText', (key) => auditReasonText(key)],
      ['auditValueText/alarm', (key) => auditValueText(key, 'alarm')],
    ]
    for (const [name, lookup] of lookups) {
      for (const key of keys) {
        const text = lookup(key)
        expect(typeof text, `${name}(${key})`).toBe('string')
        expect(text, `${name}(${key})`).not.toBe(key)
        expect(/[\u4e00-\u9fff]/.test(text), `${name}(${key}) => ${text}`).toBe(true)
      }
    }
    // 点位值是合法字符串时原样显示，`constructor`/`__proto__` 不能被当成原型键改写。
    for (const key of keys) expect(auditValueText(key), `auditValueText/tag(${key})`).toBe(key)
    // 非原型属性的未知角色同样中文兜底，不裸露原始角色名。
    expect(roleLabel('auditor')).toBe('未知角色（auditor）')
    expect(roleLabel('')).toBe('未登录')
  })

  it('P2-1 reports unknown sources as unrecorded and normalizes anonymous actors', () => {
    expect(auditSourceOf('report.export')).toBe('unknown')
    expect(auditSourceLabel(auditSourceOf('report.export'))).toBe('来源未记录')
    expect(auditSourceOf('ai.apply')).toBe('ai')
    expect(auditSourceOf('screen.save')).toBe('manual')

    expect(auditActorText('anonymous', 'anonymous')).toBe('匿名')
    expect(auditActorText('zhang.gong', 'operator')).toBe('zhang.gong')
    expect(auditActorText('anonymous', 'operator')).toBe('anonymous')
    expect(auditActorText('', 'anonymous')).toBe('—')
    expect(auditActorText(null, null)).toBe('—')

    const anon: AuditEntry = { ...blockedEntry, actor: 'anonymous', role: 'anonymous' }
    expect(render(<AuditRow entry={anon} open={false} onToggle={noop} />))
      .toContain('<span class="hmi-audit-row__actor">匿名</span>')
    expect(render(<AuditDetail entry={anon} />)).toContain('<dd>匿名</dd>')

    const unknownSource: AuditEntry = { ...blockedEntry, action: 'report.export' }
    expect(render(<AuditDetail entry={unknownSource} />)).toContain('来源未记录')
  })

  it('P2-2 keeps audit_error out of the result filter but displayable', () => {
    expect(AUDIT_RESULT_OPTIONS.map((option) => option.value)).not.toContain('audit_error')
    expect(AUDIT_RESULT_LABEL.audit_error).toBe('审计写入失败')
    expect(auditResultLabel('audit_error')).toBe('审计写入失败')

    const markup = render(<AuditDrawer open canQuery onClose={noop} />)
    expect(markup).not.toContain('value="audit_error"')
    // 筛选仍提交原始枚举值，AuditQuery 契约不变。
    expect(markup).toContain('value="blocked_interlock"')
    expect(markup).toContain('value="command.write"')
  })
})
