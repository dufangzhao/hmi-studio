import { useEffect, useMemo, useRef, useState } from 'react'
import { parseAppUrlParams } from '../../app/urlParams'
import type { AlarmEvent, AlarmPriority, AlarmQuery, WidgetRenderProps } from '../../contracts'
import { isAlarmUnacknowledged, roleAllows } from '../../contracts'
import { PRIORITY_LABEL, STATE_LABEL, formatDateTime, valueText } from '../../panels/format'
import { apiClient, HmiApiError } from '../../services/apiClient'
import { authStore, useAuth } from '../../services/authStore'
import type { AuthState } from '../../services/authStore'
import { useActiveAlarms } from '../../services/realtimeStore'
import { alarmHistoryRevision, invalidateAlarmHistory, useAlarmHistoryRevision } from '../../services/alarmHistoryRevision'
import { isPublishedWorkspaceScope, parseWorkspaceLocation, readCurrentWorkspaceSearch } from '../../services/workspaceScope'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import './alarm-panel.css'

/** 发布快照、非法工作区、展示态、controlReadonly 或只读参数一律禁止报警确认；个人草稿与根工程仍严格校验操作员及以上权限。 */
function canAcknowledgeAlarms(auth: AuthState, controlReadonly?: boolean): boolean {
  if (controlReadonly) return false
  if (!auth.ready || !auth.authenticated || auth.sessionExpired) return false
  if (!roleAllows(auth.user?.role, 'operator')) return false
  const search = readCurrentWorkspaceSearch()
  const workspace = parseWorkspaceLocation(search)
  if (workspace.kind === 'invalid' || isPublishedWorkspaceScope(workspace)) return false
  const params = parseAppUrlParams(search)
  if (params.readonly || params.display) return false
  return true
}

function dispatchTraceAlarm(alarm: AlarmEvent) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new CustomEvent('hmi:trace-alarm', { detail: { alarm } }))
}

const EMPTY_ALARMS: readonly AlarmEvent[] = Object.freeze([])

export default function AlarmPanel({ props, mode, controlReadonly }: WidgetRenderProps) {
  const title = text(props, 'title', '实时报警记录')
  const defaultScope = oneOf(props, 'scope', ['active', 'all'] as const, 'active')
  const defaultPriority = oneOf(props, 'priorityFilter', ['all', 'critical', 'high', 'medium', 'low'] as const, 'all')
  const rawGroupFilter = text(props, 'groupFilter').trim()
  const groupFilter = rawGroupFilter.toLowerCase()
  const maxRows = Math.max(5, Math.min(200, Math.round(numberValue(props, 'maxRows', 50))))
  const showAckActions = booleanValue(props, 'showAckActions', true)
  const compact = booleanValue(props, 'compact', true)

  const [scope, setScope] = useState<'active' | 'all'>(defaultScope)
  const [priority, setPriority] = useState<AlarmPriority | 'all'>(defaultPriority)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [historyState, setHistoryState] = useState<{ key: string; rows: readonly AlarmEvent[] } | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [queryError, setQueryError] = useState<{ key: string; message: string } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [ackingAll, setAckingAll] = useState(false)
  const historyReqSeqRef = useRef(0)
  const historyQueryKeyRef = useRef('')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      historyReqSeqRef.current += 1
    }
  }, [])

  const activeAlarms = useActiveAlarms()
  const auth = useAuth()
  const canAck = canAcknowledgeAlarms(auth, controlReadonly)
  const revision = useAlarmHistoryRevision()
  const historyQueryKey = `${priority}|${rawGroupFilter}|${maxRows}|${refreshNonce}|${revision}`
  historyQueryKeyRef.current = historyQueryKey

  useEffect(() => {
    setScope(defaultScope)
  }, [defaultScope])

  useEffect(() => {
    setPriority(defaultPriority)
  }, [defaultPriority])

  useEffect(() => {
    if (mode !== 'run' || scope !== 'all') {
      historyReqSeqRef.current += 1
      setHistoryLoading(false)
      setQueryError(null)
      // 离开历史页签或编辑态时不保留旧查询结果，避免切回时误显示。
      setHistoryState(null)
      return
    }
    let cancelled = false
    const seq = ++historyReqSeqRef.current
    const key = historyQueryKey
    const isCurrent = () => !cancelled && mountedRef.current &&
      historyReqSeqRef.current === seq && historyQueryKeyRef.current === key && revision === alarmHistoryRevision()
    setHistoryLoading(true)
    setQueryError(null)
    setActionError(null)
    const query: AlarmQuery = {
      scope: 'history',
      limit: maxRows,
      ...(priority !== 'all' ? { priority } : {}),
      ...(rawGroupFilter ? { groupFilter: rawGroupFilter } : {}),
    }
    apiClient.listAlarms(query)
      .then((res) => {
        if (isCurrent()) setHistoryState({ key, rows: res.alarms })
      })
      .catch((cause) => {
        if (isCurrent()) {
          setHistoryState(null)
          setQueryError({ key, message: describeAlarmPanelError(cause, '读取历史报警失败') })
        }
      })
      .finally(() => {
        if (isCurrent()) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
      historyReqSeqRef.current += 1
    }
  }, [mode, scope, priority, rawGroupFilter, maxRows, historyQueryKey])

  const activeQueryError = scope === 'all' && queryError?.key === historyQueryKey ? queryError.message : null
  const historyRows = scope === 'all' && historyState && historyState.key === historyQueryKey &&
    !historyLoading && activeQueryError === null
    ? historyState.rows
    : EMPTY_ALARMS
  const historyPending = scope === 'all' && activeQueryError === null &&
    (historyLoading || historyState?.key !== historyQueryKey)

  const rows = useMemo(() => {
    const source = scope === 'active' ? activeAlarms : historyRows
    return source
      .filter((item) => {
        if (priority !== 'all' && item.priority !== priority) return false
        return !groupFilter || item.tagId.toLowerCase().includes(groupFilter) ||
          (item.message ?? '').toLowerCase().includes(groupFilter)
      })
      .slice(0, maxRows)
  }, [scope, activeAlarms, historyRows, priority, groupFilter, maxRows])

  const unackCount = useMemo(
    () => activeAlarms.filter((item) => isAlarmUnacknowledged(item)).length,
    [activeAlarms],
  )
  const visibleUnackIds = useMemo(
    () => scope === 'active' ? rows.filter((item) => isAlarmUnacknowledged(item)).map((item) => item.id) : [],
    [rows, scope],
  )
  const hasHiddenUnacked = useMemo(() => {
    const visible = new Set(visibleUnackIds)
    return activeAlarms.some((item) => isAlarmUnacknowledged(item) && !visible.has(item.id))
  }, [activeAlarms, visibleUnackIds])
  const batchLabel = hasHiddenUnacked
    ? `确认本页（${visibleUnackIds.length}）`
    : `全部确认 (${unackCount})`

  async function handleAck(id: number) {
    if (!canAck || !canAcknowledgeAlarms(authStore.getState(), controlReadonly) || ackingAll || busyId !== null) return
    setBusyId(id)
    setActionError(null)
    try {
      await apiClient.ackAlarm(id)
      invalidateAlarmHistory()
    } catch (cause) {
      if (mountedRef.current) setActionError(describeAlarmPanelError(cause, '确认报警失败'))
    } finally {
      if (mountedRef.current) setBusyId(null)
    }
  }

  async function handleAckAll() {
    if (!canAck || !canAcknowledgeAlarms(authStore.getState(), controlReadonly) || ackingAll || busyId !== null) return
    const ids = visibleUnackIds
    if (ids.length === 0) return
    setAckingAll(true)
    setActionError(null)
    try {
      await apiClient.ackSelectedAlarms(ids)
      invalidateAlarmHistory()
    } catch (cause) {
      if (mountedRef.current) setActionError(describeAlarmPanelError(cause, '批量确认失败'))
    } finally {
      if (mountedRef.current) setAckingAll(false)
    }
  }

  if (mode === 'edit') {
    return (
      <div className="hmi-widget hmi-alarm-panel" data-compact={compact}>
        <div className="hmi-alarm-panel-bar">
          <span className="hmi-alarm-panel-title">{title}（编辑态预览）</span>
          <span className="hmi-alarm-panel-mono">范围: {scope === 'active' ? '当前活动' : '全部历史'}</span>
        </div>
        <div className="hmi-alarm-panel-body">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>优先级</th>
                <th>变量</th>
                <th>报警描述</th>
                <th>触发值</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="hmi-alarm-panel-mono">2026-12-19 12:00:00</td>
                <td><span className="hmi-alarm-panel-badge" data-priority="high">高</span></td>
                <td className="hmi-alarm-panel-mono">T01.WindingTemp</td>
                <td>绕组温度越上限（预览示例）</td>
                <td className="hmi-alarm-panel-mono">95.2</td>
                <td>活动 · 未确认</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  return (
    <div className="hmi-widget hmi-alarm-panel" data-compact={compact}>
      <div className="hmi-alarm-panel-bar">
        <span className="hmi-alarm-panel-title">{title}（{rows.length}）</span>
        <div className="hmi-alarm-panel-tools">
          <button
            type="button"
            className="hmi-alarm-panel-btn"
            data-active={scope === 'active'}
            onClick={() => { setActionError(null); setScope('active') }}
          >当前活动</button>
          <button
            type="button"
            className="hmi-alarm-panel-btn"
            data-active={scope === 'all'}
            onClick={() => { setActionError(null); setScope('all') }}
          >历史记录</button>
          {(['all', 'critical', 'high', 'medium', 'low'] as const).map((p) => (
            <button
              key={p}
              type="button"
              className="hmi-alarm-panel-btn"
              data-active={priority === p}
              onClick={() => { setActionError(null); setPriority(p) }}
            >
              {p === 'all' ? '全部' : PRIORITY_LABEL[p]}
            </button>
          ))}
          {scope === 'all' && (
            <button
              type="button"
              className="hmi-alarm-panel-btn"
              disabled={historyPending}
              onClick={() => { setActionError(null); setRefreshNonce((value) => value + 1) }}
            >
              刷新
            </button>
          )}
          {showAckActions && canAck && scope === 'active' && unackCount > 0 && (
            <button
              type="button"
              className="hmi-alarm-panel-btn"
              disabled={ackingAll || busyId !== null || visibleUnackIds.length === 0}
              onClick={handleAckAll}
            >
              {ackingAll ? '确认中…' : batchLabel}
            </button>
          )}
        </div>
      </div>
      <div className="hmi-alarm-panel-body">
        {actionError && <div className="hmi-alarm-panel-error" role="alert">{actionError}</div>}
        {activeQueryError && <div className="hmi-alarm-panel-error" role="alert">{activeQueryError}</div>}
        {historyPending ? (
          <div className="hmi-alarm-panel-empty">正在加载历史报警…</div>
        ) : rows.length === 0 ? (
          <div className="hmi-alarm-panel-empty">暂无符合条件的报警记录</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>发生时间</th>
                <th>级别</th>
                <th>点位</th>
                <th>描述</th>
                <th>数值</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((alarm) => (
                <tr key={alarm.id}>
                  <td className="hmi-alarm-panel-mono">{formatDateTime(alarm.raisedAtMs)}</td>
                  <td>
                    <span className="hmi-alarm-panel-badge" data-priority={alarm.priority}>
                      {PRIORITY_LABEL[alarm.priority]}
                    </span>
                  </td>
                  <td className="hmi-alarm-panel-mono" title={alarm.tagId}>{alarm.tagId}</td>
                  <td>{alarm.message}</td>
                  <td className="hmi-alarm-panel-mono">{valueText(alarm.triggerValue)}</td>
                  <td>{STATE_LABEL[alarm.state]}</td>
                  <td>
                    <div className="hmi-alarm-panel-actions">
                      {showAckActions && canAck && (
                        isAlarmUnacknowledged(alarm) ? (
                          <button
                            type="button"
                            className="hmi-alarm-panel-btn"
                            disabled={busyId === alarm.id || ackingAll}
                            onClick={() => handleAck(alarm.id)}
                          >
                            {busyId === alarm.id ? '…' : '确认'}
                          </button>
                        ) : <span className="hmi-alarm-panel-status">已确认</span>
                      )}
                      <button
                        type="button"
                        className="hmi-alarm-panel-btn"
                        onClick={() => dispatchTraceAlarm(alarm)}
                      >
                        追溯
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

function isNeutralBrandContext(): boolean {
  const search = readCurrentWorkspaceSearch()
  if (parseAppUrlParams(search).display) return true
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    return document.querySelector('[data-neutral-brand="true"]') !== null
  }
  return false
}

function describeAlarmPanelError(cause: unknown, prefix: string): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）'
    if (cause.status === 403) return '当前账号无权确认报警，需要操作员及以上权限（403）'
    return `${prefix}（HTTP ${cause.status}）`
  }
  if (cause instanceof Error) {
    const raw = cause.message
    const message = isNeutralBrandContext()
      ? raw.replace(/HMI\s*API\s*请求失败/g, '服务请求失败').replace(/HMI\s*服务/g, '监控服务').replace(/\bHMI\b/g, '系统')
      : raw
    return `${prefix}：${message}`
  }
  return prefix
}
