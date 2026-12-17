import { Tooltip } from '../components/Tooltip'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AlarmEvent, AlarmPriority, AlarmScope } from '../contracts'
import { isAlarmUnacknowledged } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconBell, IconClose, IconRefresh, IconSearch } from '../app/icons'
import { PRIORITY_LABEL, PRIORITY_ORDER, STATE_LABEL, formatDateTime, valueText } from './format'
import './panels.css'

const PRIORITY_FILTERS: readonly { value: AlarmPriority | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  ...PRIORITY_ORDER.map((priority) => ({ value: priority, label: PRIORITY_LABEL[priority] })),
]

export interface AlarmDrawerProps {
  open: boolean
  /** 活动报警来自 WS 实时表；历史报警按需从 `GET /api/alarms?scope=history` 拉取。 */
  activeAlarms: readonly AlarmEvent[]
  canAck: boolean
  onClose: () => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
  /** 确认成功后通知壳层（同步 WS 之外的即时反馈，例如浮条收起）。 */
  onAcknowledged?: (alarms: readonly AlarmEvent[]) => void
}

/**
 * 报警中心：右侧滑出抽屉。
 *
 * 「当前活动」页签直接用 WS `alarm_snapshot` / `alarm_event` 维护的实时表，
 * 保证与顶部徽标、浮条完全一致；「历史报警」页签按需查询数据库。
 */
export function AlarmDrawer(props: AlarmDrawerProps) {
  const { open, activeAlarms, canAck, onClose, onNotify, onAcknowledged } = props
  const [scope, setScope] = useState<AlarmScope>('active')
  const [priority, setPriority] = useState<AlarmPriority | 'all'>('all')
  const [query, setQuery] = useState('')
  const [history, setHistory] = useState<readonly AlarmEvent[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set())
  const [ackingAll, setAckingAll] = useState(false)
  const [nonce, setNonce] = useState(0)

  const reloadHistory = useCallback(() => setNonce((value) => value + 1), [])

  useEffect(() => {
    if (!open || scope !== 'history') return
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const response = await apiClient.listAlarms({ scope: 'history', limit: 200 })
        if (!cancelled) setHistory(response.alarms)
      } catch (cause) {
        if (!cancelled) {
          setHistory([])
          setError(describeAlarmError(cause, '读取历史报警失败'))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [open, scope, nonce])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  const source = scope === 'active' ? activeAlarms : history

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return source.filter((alarm) => {
      if (priority !== 'all' && alarm.priority !== priority) return false
      if (!needle) return true
      return alarm.tagId.toLowerCase().includes(needle) ||
        (alarm.message ?? '').toLowerCase().includes(needle)
    })
  }, [source, priority, query])

  const unackCount = useMemo(
    () => activeAlarms.filter(isAlarmUnacknowledged).length,
    [activeAlarms],
  )

  if (!open) return null

  async function ack(alarm: AlarmEvent) {
    setBusy((current) => new Set(current).add(alarm.id))
    try {
      const result = await apiClient.ackAlarm(alarm.id)
      onAcknowledged?.([result.alarm])
      onNotify(`已确认报警 ${alarm.tagId}`, 'success')
    } catch (cause) {
      onNotify(describeAlarmError(cause, '确认报警失败'), 'error')
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(alarm.id)
        return next
      })
    }
  }

  async function ackAll() {
    setAckingAll(true)
    try {
      const result = await apiClient.ackAllAlarms()
      onAcknowledged?.(result.alarms)
      onNotify(`已批量确认 ${result.count} 条报警`, 'success')
    } catch (cause) {
      onNotify(describeAlarmError(cause, '批量确认失败'), 'error')
    } finally {
      setAckingAll(false)
    }
  }

  return (
    <aside className="hmi-drawer hmi-alarm-drawer" aria-label="报警中心">
      <header className="hmi-drawer__head">
        <span className="hmi-drawer__title">报警中心</span>
        <span className="hmi-badge hmi-badge--micro tabular-nums" data-tone={unackCount > 0 ? 'bad' : undefined}>
          {unackCount} 未确认
        </span>
        <button
          type="button" className="hmi-icon-btn" aria-label="刷新"
          onClick={() => { if (scope === 'history') reloadHistory() }}
        >
          <IconRefresh size={13} />
        </button>
        <button type="button" className="hmi-icon-btn" aria-label="关闭报警中心" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>

      <div className="hmi-alarm-drawer__tabs" role="tablist" aria-label="报警范围">
        <button
          type="button" role="tab" className="hmi-tab" data-active={scope === 'active'}
          aria-selected={scope === 'active'} onClick={() => setScope('active')}
        >
          当前活动
        </button>
        <button
          type="button" role="tab" className="hmi-tab" data-active={scope === 'history'}
          aria-selected={scope === 'history'} onClick={() => setScope('history')}
        >
          历史报警
        </button>
      </div>

      <div className="hmi-drawer__filters">
        <label className="hmi-search">
          <IconSearch size={13} />
          <input
            type="search" value={query} placeholder="按变量编号或消息筛选" aria-label="按变量编号或消息筛选"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="hmi-chip-row" role="group" aria-label="按级别筛选">
          {PRIORITY_FILTERS.map((option) => (
            <button
              key={option.value} type="button" className="hmi-chip"
              data-active={priority === option.value}
              data-priority={option.value === 'all' ? undefined : option.value}
              onClick={() => setPriority(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {scope === 'active' && rows.length > 0
          ? (
            <Tooltip content={canAck ? '确认当前全部未确认报警' : '需要操作员及以上账号才能确认报警'}>
              <button
                type="button" className="hmi-btn hmi-btn--tiny hmi-btn--block"
                disabled={!canAck || ackingAll || unackCount === 0}
                onClick={() => void ackAll()}
              >
                {ackingAll ? '确认中…' : `全部确认（${unackCount}）`}
              </button>
            </Tooltip>
          )
          : null}
        {!canAck
          ? <p className="hmi-form__hint">未登录或只读账号：仅可查看，确认操作需要操作员及以上权限。</p>
          : null}
      </div>

      <div className="hmi-drawer__list">
        {error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}
        {loading ? <p className="hmi-muted hmi-drawer__empty">加载中…</p> : null}
        {!loading && !error && rows.length === 0
          ? (
            <p className="hmi-muted hmi-drawer__empty">
              {scope === 'active' ? '当前没有活动报警。' : '没有匹配的历史报警。'}
            </p>
          )
          : null}
        {rows.map((alarm) => {
          const ackable = scope === 'active' && isAlarmUnacknowledged(alarm)
          return (
            <article key={alarm.id} className="hmi-alarm-row" data-priority={alarm.priority}>
              <header className="hmi-alarm-row__head">
                <span className="hmi-alarm-row__badge" data-priority={alarm.priority}>
                  {PRIORITY_LABEL[alarm.priority] ?? alarm.priority}
                </span>
                <Tooltip content={alarm.tagId}><span className="hmi-alarm-row__tag tabular-nums">{alarm.tagId}</span></Tooltip>
                <span className="hmi-alarm-row__state" data-state={alarm.state}>
                  {STATE_LABEL[alarm.state] ?? alarm.state}
                </span>
              </header>
              <p className="hmi-alarm-row__message">
                {alarm.message ?? `${alarm.ruleType} 触发`}
              </p>
              <dl className="hmi-alarm-row__meta">
                <dt>触发</dt>
                <dd className="tabular-nums">{formatDateTime(alarm.raisedAtMs)}</dd>
                <dt>触发值</dt>
                <dd className="tabular-nums">{valueText(alarm.triggerValue)}</dd>
                {alarm.threshold !== null && alarm.threshold !== undefined
                  ? (<><dt>限值</dt><dd className="tabular-nums">{alarm.threshold}</dd></>)
                  : null}
                {alarm.ackedAtMs
                  ? (<><dt>确认</dt><dd className="tabular-nums">{formatDateTime(alarm.ackedAtMs)} · {alarm.ackedBy ?? '—'}</dd></>)
                  : null}
                {alarm.returnedAtMs
                  ? (<><dt>恢复</dt><dd className="tabular-nums">{formatDateTime(alarm.returnedAtMs)}</dd></>)
                  : null}
              </dl>
              {ackable
                ? (
                  <div className="hmi-alarm-row__actions">
                    <Tooltip content={canAck ? '确认该报警' : '需要操作员及以上账号'}>
                      <button
                        type="button" className="hmi-btn hmi-btn--tiny hmi-btn--primary"
                        disabled={!canAck || busy.has(alarm.id)}
                        onClick={() => void ack(alarm)}
                      >
                        {busy.has(alarm.id) ? '确认中…' : '确认'}
                      </button>
                    </Tooltip>
                  </div>
                )
                : null}
            </article>
          )
        })}
      </div>

      <footer className="hmi-alarm-drawer__foot">
        <IconBell size={12} />
        <span className="hmi-muted tabular-nums">
          {scope === 'active' ? `${rows.length} 条活动报警` : `${rows.length} 条历史记录`}
        </span>
      </footer>
    </aside>
  )
}

function describeAlarmError(cause: unknown, prefix: string): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return '当前账号无权确认报警（403），需要操作员及以上。'
    if (cause.status === 404) return '报警记录不存在或已被清理（404）。'
    return `${prefix}（HTTP ${cause.status}）`
  }
  if (cause instanceof Error) return `${prefix}：${cause.message}`
  return `${prefix}，请稍后重试。`
}
