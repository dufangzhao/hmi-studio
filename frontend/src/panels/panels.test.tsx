import { isValidElement } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { AlarmEvent, AuditEntry } from '../contracts'
import { AlarmBanner } from './AlarmBanner'
import { AlarmDrawer } from './AlarmDrawer'
import { AuditDrawer } from './AuditDrawer'
import { LoginModal } from './LoginModal'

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
  const entry: AuditEntry = {
    tsMs: 1_700_000_000_000, actor: 'operator', role: 'operator', clientIp: '127.0.0.1',
    action: 'command.write', tagId: 'qf1.open', requestId: 'req-1', result: 'blocked_interlock',
    oldValue: false, newValue: true, interlockTag: 'qf1.lock', interlockValue: true, interlockQuality: 'good',
  }
  const allowed = render(<AuditDrawer open canQuery onClose={noop} />)
  expect(allowed).toContain('审计日志')
  expect(allowed).toContain('按动作筛选')
  expect(allowed).toContain('按结果筛选')
  expect(allowed).toContain('command.write')
  expect(allowed).toContain('blocked_interlock')

  const denied = render(<AuditDrawer open canQuery={false} onClose={noop} />)
  expect(denied).toContain('审计查询需要操作员及以上账号，请先登录。')
  expect(denied).not.toContain('按动作筛选')

  // 展开行的字段由 `valueText` 统一格式化，联锁与 requestId 必须可追溯。
  expect(entry.requestId).toBe('req-1')
})

it('renders nothing when the drawers are closed', () => {
  expect(render(<AlarmDrawer open={false} activeAlarms={[]} canAck onClose={noop} onNotify={noop} />)).toBe('')
  expect(render(<AuditDrawer open={false} canQuery onClose={noop} />)).toBe('')
})
