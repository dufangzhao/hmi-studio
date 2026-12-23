import { Tooltip } from '../components/Tooltip'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AlarmEvent, AlarmPriority, AlarmQuery, AlarmScope, AlarmState } from '../contracts'
import { isAlarmUnacknowledged } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { alarmHistoryRevision, invalidateAlarmHistory, useAlarmHistoryRevision } from '../services/alarmHistoryRevision'
import { IconBell, IconClose, IconRefresh, IconSearch } from '../app/icons'
import { PRIORITY_LABEL, PRIORITY_ORDER, STATE_LABEL, formatDateTime, valueText } from './format'
import './panels.css'
import './alarmFilters.css'

const PRIORITY_FILTERS: readonly { value: AlarmPriority | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  ...PRIORITY_ORDER.map((priority) => ({ value: priority, label: PRIORITY_LABEL[priority] })),
]

const STATE_FILTERS: readonly { value: AlarmState | 'all'; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'active_unack', label: STATE_LABEL.active_unack },
  { value: 'active_ack', label: STATE_LABEL.active_ack },
  { value: 'returned_unack', label: STATE_LABEL.returned_unack },
  { value: 'cleared', label: STATE_LABEL.cleared },
]

const HISTORY_LIMIT = 200
const QUERY_DEBOUNCE_MS = 200
const EMPTY_ALARMS: readonly AlarmEvent[] = []

export interface AlarmDrawerProps {
  open: boolean
  /** 活动报警来自 WS 实时表；历史报警按需从 `GET /api/alarms?scope=history` 拉取。 */
  activeAlarms: readonly AlarmEvent[]
  canAck: boolean
  neutralBrand?: boolean
  onClose: () => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
  /** 确认成功后通知壳层（同步 WS 之外的即时反馈，例如浮条收起）。 */
  onAcknowledged?: (alarms: readonly AlarmEvent[]) => void
}

interface ResolvedRange {
  fromMs: number | null
  toMs: number | null
  error: string | null
}

/** 解析 `datetime-local` 的本地分钟值；空值表示未设置，非法值返回 `'invalid'`。 */
function parseLocalMinute(value: string): number | null | 'invalid' {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return 'invalid'
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const date = new Date(year, month - 1, day, hour, minute, 0, 0)
  if (
    date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
    date.getHours() !== hour || date.getMinutes() !== minute
  ) return 'invalid'
  return date.getTime()
}

function resolveRange(fromValue: string, toValue: string): ResolvedRange {
  const fromParsed = parseLocalMinute(fromValue)
  const toParsed = parseLocalMinute(toValue)
  if (fromParsed === 'invalid' || toParsed === 'invalid') {
    return { fromMs: null, toMs: null, error: '时间格式无效，请重新选择。' }
  }
  const fromMs = fromParsed
  // 截止时间按本地分钟输入，查询包含整个截止分钟（精确到毫秒）。
  const toMs = toParsed === null ? null : toParsed + 59_999
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    return { fromMs: null, toMs: null, error: '起始时间不能晚于截止时间。' }
  }
  return { fromMs, toMs, error: null }
}

function dispatchTraceAlarm(alarm: AlarmEvent) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('hmi:trace-alarm', { detail: { alarm } }))
}

/**
 * 报警中心：右侧滑出抽屉。
 *
 * 「当前活动」页签直接用 WS `alarm_snapshot` / `alarm_event` 维护的实时表，
 * 保证与顶部徽标、浮条完全一致；「历史报警」页签按需查询数据库。
 */
export function AlarmDrawer(props: AlarmDrawerProps) {
  const { open, activeAlarms, canAck, neutralBrand = false, onClose, onNotify, onAcknowledged } = props
  const [scope, setScope] = useState<AlarmScope>('active')
  const [priority, setPriority] = useState<AlarmPriority | 'all'>('all')
  const [stateFilter, setStateFilter] = useState<AlarmState | 'all'>('all')
  const [fromInput, setFromInput] = useState('')
  const [toInput, setToInput] = useState('')
  const [query, setQuery] = useState('')
  const [historyState, setHistoryState] = useState<{ key: string; alarms: readonly AlarmEvent[] } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<{ key: string; message: string } | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set())
  const [ackingAll, setAckingAll] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const historyReqSeqRef = useRef(0)
  const trimmedQuery = query.trim()
  const revision = useAlarmHistoryRevision()
  const historyKey = `${priority}|${stateFilter}|${fromInput}|${toInput}|${trimmedQuery}|${nonce}|${revision}`
  const range = resolveRange(fromInput, toInput)
  const rangeError = scope === 'history' ? range.error : null

  const reloadHistory = useCallback(() => setNonce((value) => value + 1), [])

  const clearHistoryFilters = useCallback(() => {
    setQuery('')
    setDebouncedQuery('')
    setPriority('all')
    setStateFilter('all')
    setFromInput('')
    setToInput('')
  }, [])

  useEffect(() => {
    if (trimmedQuery === debouncedQuery) return
    const timer = setTimeout(() => setDebouncedQuery(trimmedQuery), QUERY_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [trimmedQuery, debouncedQuery])

  useEffect(() => {
    if (!open || scope !== 'history') {
      historyReqSeqRef.current += 1
      setLoading(false)
      setError(null)
      // 离开历史页签时不保留旧查询结果，避免切回时误显示。
      setHistoryState(null)
      return
    }
    if (range.error) {
      // 非法时间范围不发起查询，同时作废之前仍在途的响应。
      historyReqSeqRef.current += 1
      setLoading(false)
      setError(null)
      return
    }
    const seq = ++historyReqSeqRef.current
    const requestKey = `${priority}|${stateFilter}|${fromInput}|${toInput}|${debouncedQuery}|${nonce}|${revision}`
    let cancelled = false
    const current = () => !cancelled && historyReqSeqRef.current === seq && revision === alarmHistoryRevision()
    setLoading(true)
    setError(null)
    const request: AlarmQuery = {
      scope: 'history',
      limit: HISTORY_LIMIT,
      ...(priority !== 'all' ? { priority } : {}),
      ...(stateFilter !== 'all' ? { state: stateFilter } : {}),
      ...(range.fromMs !== null ? { fromMs: range.fromMs } : {}),
      ...(range.toMs !== null ? { toMs: range.toMs } : {}),
      ...(debouncedQuery ? { groupFilter: debouncedQuery } : {}),
    }
    void (async () => {
      try {
        const response = await apiClient.listAlarms(request)
        if (current()) {
          setHistoryState({ key: requestKey, alarms: response.alarms })
        }
      } catch (cause) {
        if (current()) {
          setHistoryState(null)
          // 输入又撤销时可能不会发起新查询。保留本次错误，由下方的条件匹配决定是否显示。
          setError({ key: requestKey, message: describeAlarmError(cause, '读取历史报警失败', neutralBrand) })
        }
      } finally {
        if (current()) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [open, scope, priority, stateFilter, debouncedQuery, fromInput, toInput, nonce, revision, range.fromMs, range.toMs, range.error, neutralBrand])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (isOpenSelectTarget(event.target)) return
      if (typeof document !== 'undefined') {
        const selector = 'dialog[open], [role="alertdialog"][aria-modal="true"], [role="dialog"][aria-modal="true"], .hmi-ai-model__panel'
        const hasModal = (typeof document.querySelectorAll === 'function' &&
          document.querySelectorAll(selector).length > 0) ||
          (typeof document.querySelector === 'function' && document.querySelector(selector) !== null)
        // 更上层模态框（确认、趋势、登录等）优先消费 Escape，不关闭报警抽屉。
        if (hasModal) return
      }
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  const requestError = scope === 'history' && error?.key === historyKey ? error.message : null
  const historyError = rangeError ?? requestError
  const historyLoading = scope === 'history' && !rangeError &&
    (loading || (historyState?.key !== historyKey && requestError === null))
  const historyAlarms = scope === 'history' && !rangeError && !historyLoading && historyError === null &&
    historyState?.key === historyKey
    ? historyState.alarms
    : EMPTY_ALARMS
  const source = scope === 'active' ? activeAlarms : historyAlarms

  const rows = useMemo(() => {
    const needle = trimmedQuery.toLowerCase()
    return source.filter((alarm) => {
      if (priority !== 'all' && alarm.priority !== priority) return false
      if (scope === 'history') {
        if (stateFilter !== 'all' && alarm.state !== stateFilter) return false
        if (range.fromMs !== null && alarm.raisedAtMs < range.fromMs) return false
        if (range.toMs !== null && alarm.raisedAtMs > range.toMs) return false
      }
      if (!needle) return true
      return alarm.tagId.toLowerCase().includes(needle) ||
        (alarm.message ?? '').toLowerCase().includes(needle)
    })
  }, [source, scope, priority, stateFilter, range.fromMs, range.toMs, trimmedQuery])

  const unackCount = useMemo(
    () => activeAlarms.filter(isAlarmUnacknowledged).length,
    [activeAlarms],
  )
  const visibleUnackIds = useMemo(
    () => scope === 'active' ? rows.filter(isAlarmUnacknowledged).map((alarm) => alarm.id) : [],
    [rows, scope],
  )
  const hasHiddenUnacked = useMemo(() => {
    const visible = new Set(visibleUnackIds)
    return activeAlarms.some((alarm) => isAlarmUnacknowledged(alarm) && !visible.has(alarm.id))
  }, [activeAlarms, visibleUnackIds])

  if (!open) return null

  async function ack(alarm: AlarmEvent) {
    if (!canAck || ackingAll || busy.has(alarm.id)) return
    setBusy((current) => new Set(current).add(alarm.id))
    try {
      const result = await apiClient.ackAlarm(alarm.id)
      invalidateAlarmHistory()
      onAcknowledged?.([result.alarm])
      onNotify(`已确认报警 ${alarm.tagId}`, 'success')
    } catch (cause) {
      onNotify(describeAlarmError(cause, '确认报警失败', neutralBrand), 'error')
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(alarm.id)
        return next
      })
    }
  }

  async function ackAll() {
    if (!canAck || ackingAll || busy.size > 0) return
    const ids = visibleUnackIds
    if (ids.length === 0 || ids.length > 1000) return
    setAckingAll(true)
    try {
      const result = await apiClient.ackSelectedAlarms(ids)
      invalidateAlarmHistory()
      onAcknowledged?.(result.alarms)
      onNotify(`已批量确认 ${result.count} 条报警`, 'success')
    } catch (cause) {
      onNotify(describeAlarmError(cause, '批量确认失败', neutralBrand), 'error')
    } finally {
      setAckingAll(false)
    }
  }

  const batchLabel = hasHiddenUnacked
    ? `确认本页（${visibleUnackIds.length}）`
    : `全部确认（${unackCount}）`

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
        {scope === 'history'
          ? (
            <div className="hmi-alarm-filters">
              <div className="hmi-alarm-filters__row">
                <span className="hmi-alarm-filters__label">报警状态</span>
                <div className="hmi-chip-row" role="group" aria-label="报警状态">
                  {STATE_FILTERS.map((option) => (
                    <button
                      key={option.value} type="button" className="hmi-chip"
                      data-active={stateFilter === option.value}
                      data-state={option.value === 'all' ? undefined : option.value}
                      onClick={() => setStateFilter(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="hmi-alarm-filters__times">
                <label className="hmi-alarm-filters__time">
                  <span className="hmi-alarm-filters__label">起始</span>
                  <input
                    type="datetime-local" step={60} value={fromInput} aria-label="发生起始时间"
                    onChange={(event) => setFromInput(event.target.value)}
                  />
                </label>
                <label className="hmi-alarm-filters__time">
                  <span className="hmi-alarm-filters__label">截止</span>
                  <input
                    type="datetime-local" step={60} value={toInput} aria-label="发生截止时间"
                    onChange={(event) => setToInput(event.target.value)}
                  />
                </label>
                <button
                  type="button" className="hmi-btn hmi-btn--tiny hmi-alarm-filters__clear"
                  aria-label="清空筛选" onClick={clearHistoryFilters}
                >
                  清空
                </button>
              </div>
            </div>
          )
          : null}
        {scope === 'active' && rows.length > 0
          ? (
            <Tooltip content={canAck ? (hasHiddenUnacked ? '确认当前列表中的未确认报警' : '确认当前全部未确认报警') : '需要操作员及以上账号才能确认报警'}>
              <button
                type="button" className="hmi-btn hmi-btn--tiny hmi-btn--block"
                disabled={!canAck || ackingAll || busy.size > 0 || visibleUnackIds.length === 0 || visibleUnackIds.length > 1000}
                onClick={() => void ackAll()}
              >
                {visibleUnackIds.length > 1000 ? '请先筛选至 1000 条以内' : ackingAll ? '确认中…' : batchLabel}
              </button>
            </Tooltip>
          )
          : null}
        {!canAck
          ? <p className="hmi-form__hint">未登录或只读账号：仅可查看，确认操作需要操作员及以上权限。</p>
          : null}
      </div>

      <div className="hmi-drawer__list">
        {historyError ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{historyError}</p> : null}
        {historyLoading ? <p className="hmi-muted hmi-drawer__empty">加载中…</p> : null}
        {!historyLoading && !historyError && rows.length === 0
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
              <div className="hmi-alarm-row__actions">
                <button
                  type="button" className="hmi-btn hmi-btn--tiny"
                  onClick={() => dispatchTraceAlarm(alarm)}
                >
                  追溯
                </button>
                {ackable
                  ? (
                    <Tooltip content={canAck ? '确认该报警' : '需要操作员及以上账号'}>
                      <button
                        type="button" className="hmi-btn hmi-btn--tiny hmi-btn--primary"
                        disabled={!canAck || ackingAll || busy.has(alarm.id)}
                        onClick={() => void ack(alarm)}
                      >
                        {busy.has(alarm.id) ? '确认中…' : '确认'}
                      </button>
                    </Tooltip>
                  )
                  : null}
              </div>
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

function describeAlarmError(cause: unknown, prefix: string, neutralBrand = false): string {
  const clean = (text: string) => (neutralBrand
    ? text.replace(/HMI\s*API\s*请求失败/g, '服务请求失败').replace(/HMI\s*服务/g, '监控服务').replace(/\bHMI\b/g, '系统')
    : text)
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return '当前账号无权确认报警（403），需要操作员及以上。'
    if (cause.status === 404) return '报警记录不存在或已被清理（404）。'
    return `${prefix}（HTTP ${cause.status}）`
  }
  if (cause instanceof Error) return `${prefix}：${clean(cause.message)}`
  return `${prefix}，请稍后重试。`
}
