import { useEffect, useState } from 'react'
import type { CommandWriteResponse, ScreenNode, TagRuntimeValue } from '../contracts'
import { isQualityReliable } from '../core/quality'

export function switchContext(
  screenId: string, node: ScreenNode, auth: string, etag?: string | null, revision?: number | null,
) {
  const { status, cmdOpen, cmdClose, interlock } = node.tagBindings
  return JSON.stringify([screenId, node.id, node.widgetId, auth, etag, revision,
    status, cmdOpen, cmdClose, interlock, node.props.simulationFeedback])
}

export function positionReceipt(
  context: string, node: ScreenNode, closed: boolean, before: TagRuntimeValue | undefined,
  reply: CommandWriteResponse,
) {
  const { status, cmdOpen, cmdClose } = node.tagBindings
  return {
    context, closed, before, acceptedAt: reply.tsMs, simulated: reply.quality === 'simulated',
    status: status !== cmdOpen && status !== cmdClose ? status : undefined,
  }
}

export type PositionReceipt = ReturnType<typeof positionReceipt>

// The command acknowledgment and the position sample travel over separate channels.
// The sample can arrive first. Never treat the command tag itself as independent feedback.
export function positionSummary(
  receipt: PositionReceipt, sample: TagRuntimeValue | undefined, overdue: boolean,
) {
  if (!receipt.status) return { kind: 'unknown', text: '无独立位置反馈' }
  if (!sample || sample.id !== receipt.status || !isQualityReliable(sample.quality) ||
      typeof sample.value !== 'boolean' || !Number.isFinite(sample.tsMs)) {
    return { kind: 'unknown', text: '位置反馈未知' }
  }
  const { closed, before, acceptedAt, simulated } = receipt
  const newSample = acceptedAt != null && sample.tsMs >= acceptedAt &&
    (!before || sample.tsMs > before.tsMs || (sample.tsMs === before.tsMs && sample.value !== before.value))
  if (sample.value === closed && newSample) {
    const source = simulated || sample.quality === 'simulated' ? '仿真反馈' : '位置反馈'
    if (overdue) return { kind: 'late', text: `${source}迟到，当前为${closed ? '合闸' : '分闸'}，请核对位置` }
    return { kind: 'matched', text: source + (closed ? '为合闸' : '为分闸') }
  }
  if (overdue && newSample) {
    return { kind: 'timeout', text: `当前反馈为${sample.value ? '合闸' : '分闸'}，请核对位置` }
  }
  const target = closed ? '合闸' : '分闸'
  return overdue
    ? { kind: 'timeout', text: `未收到新的${target}反馈，请核对位置` }
    : { kind: 'waiting', text: `等待${target}反馈` }
}

/** Mount once per requestId. The timer only changes the prompt. It never sends a command. */
export function SwitchPositionNotice({ receipt, sample }: {
  receipt: PositionReceipt
  sample?: TagRuntimeValue
}) {
  const [outcome, setOutcome] = useState<'pending' | 'observed' | 'overdue'>('pending')
  const { kind, text } = positionSummary(receipt, sample, outcome === 'overdue')
  const matched = kind === 'matched'
  useEffect(() => {
    if (outcome !== 'pending') return
    if (matched) {
      setOutcome('observed')
      return
    }
    const timer = setTimeout(() => setOutcome('overdue'), 5000)
    return () => clearTimeout(timer)
  }, [matched, outcome])
  if (outcome === 'observed' && kind === 'waiting') {
    return <strong data-position-feedback="changed" style={{ display: 'block', color: 'var(--hmi-alarm-warn)' }}>位置反馈已变化，请重新核对</strong>
  }
  const color = kind === 'matched' ? 'var(--hmi-good)' :
    kind === 'waiting' ? 'var(--hmi-text-muted)' : 'var(--hmi-alarm-warn)'
  return <strong data-position-feedback={kind} style={{ display: 'block', color }}>{text}</strong>
}
