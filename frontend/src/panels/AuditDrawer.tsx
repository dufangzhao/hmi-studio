import { Tooltip } from '../components/Tooltip'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AuditEntry, AuditQuery } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconChevron, IconClose, IconRefresh, IconSearch } from '../app/icons'
import {
  AUDIT_ACTION_OPTIONS, AUDIT_RESULT_OPTIONS, auditActionLabel, auditActorText, auditClientText,
  auditCodeLabel, auditReasonText, auditResultLabel, auditResultTone, auditRoleLabel, auditSourceLabel,
  auditSourceOf, auditValueText, formatDateTime, qualityLabel,
} from './format'
import './panels.css'

const PAGE_SIZE = 50

export interface AuditDrawerProps {
  open: boolean
  canQuery: boolean
  onClose: () => void
}

interface Filters {
  actor: string
  tagId: string
  action: string
  result: string
}

const EMPTY_FILTERS: Filters = { actor: '', tagId: '', action: '', result: '' }

/**
 * 审计日志只读查询抽屉：按操作人 / 点位 / 动作 / 结果筛选并分页。
 * 服务端 `RequireRole(Operator)`，未登录 `401`、`viewer` `403`，此处按角色提前门控。
 */
export function AuditDrawer({ open, canQuery, onClose }: AuditDrawerProps) {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS)
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS)
  const [offset, setOffset] = useState(0)
  const [items, setItems] = useState<readonly AuditEntry[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [nonce, setNonce] = useState(0)

  const query = useMemo<AuditQuery>(() => ({
    actor: applied.actor.trim() || undefined,
    tagId: applied.tagId.trim() || undefined,
    action: applied.action || undefined,
    result: applied.result || undefined,
    limit: PAGE_SIZE,
    offset,
  }), [applied, offset])

  useEffect(() => {
    if (!open || !canQuery) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void (async () => {
      try {
        const response = await apiClient.queryAudit(query)
        if (cancelled) return
        setItems(response.items)
        setTotal(response.total)
      } catch (cause) {
        if (cancelled) return
        setItems([])
        setTotal(0)
        setError(describeAuditError(cause))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [open, canQuery, query, nonce])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isOpenSelectTarget(event.target)) return
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  const applyFilters = useCallback(() => {
    setApplied(filters)
    setOffset(0)
  }, [filters])

  const reset = useCallback(() => {
    setFilters(EMPTY_FILTERS)
    setApplied(EMPTY_FILTERS)
    setOffset(0)
  }, [])

  const toggle = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  if (!open) return null

  const pageEnd = Math.min(offset + PAGE_SIZE, total)
  const canPrev = offset > 0
  const canNext = offset + PAGE_SIZE < total

  return (
    <aside className="hmi-drawer hmi-audit-drawer" aria-label="审计日志">
      <header className="hmi-drawer__head">
        <span className="hmi-drawer__title">审计日志</span>
        <span className="hmi-badge hmi-badge--micro tabular-nums">{total} 条</span>
        <button
          type="button" className="hmi-icon-btn" aria-label="刷新审计日志"
          onClick={() => setNonce((value) => value + 1)}
        >
          <IconRefresh size={13} />
        </button>
        <button type="button" className="hmi-icon-btn" aria-label="关闭审计日志" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </header>

      {!canQuery
        ? (
          <div className="hmi-drawer__list">
            <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="alert">
              审计查询需要操作员及以上账号，请先登录。
            </p>
          </div>
        )
        : (
          <>
            <div className="hmi-drawer__filters hmi-audit__filters">
              <div className="hmi-audit__grid">
                <label className="hmi-search">
                  <IconSearch size={13} />
                  <input
                    type="search" value={filters.actor} placeholder="操作人"
                    onChange={(event) => setFilters((current) => ({ ...current, actor: event.target.value }))}
                    onKeyDown={(event) => { if (event.key === 'Enter') applyFilters() }}
                  />
                </label>
                <label className="hmi-search">
                  <IconSearch size={13} />
                  <input
                    type="search" value={filters.tagId} placeholder="变量编号" aria-label="变量编号"
                    onChange={(event) => setFilters((current) => ({ ...current, tagId: event.target.value }))}
                    onKeyDown={(event) => { if (event.key === 'Enter') applyFilters() }}
                  />
                </label>
                <select
                  className="hmi-input hmi-input--select" value={filters.action}
                  aria-label="按动作筛选"
                  onChange={(event) => setFilters((current) => ({ ...current, action: event.target.value }))}
                >
                  <option value="">全部动作</option>
                  {AUDIT_ACTION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
                <select
                  className="hmi-input hmi-input--select" value={filters.result}
                  aria-label="按结果筛选"
                  onChange={(event) => setFilters((current) => ({ ...current, result: event.target.value }))}
                >
                  <option value="">全部结果</option>
                  {AUDIT_RESULT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </div>
              <div className="hmi-audit__actions">
                <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--primary" onClick={applyFilters}>
                  查询
                </button>
                <button type="button" className="hmi-btn hmi-btn--tiny" onClick={reset}>重置</button>
              </div>
            </div>

            <div className="hmi-drawer__list">
              {error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}
              {loading ? <p className="hmi-muted hmi-drawer__empty">加载中…</p> : null}
              {!loading && !error && items.length === 0
                ? <p className="hmi-muted hmi-drawer__empty">没有匹配的审计记录。</p>
                : null}
              {items.map((entry) => {
                const key = `${entry.tsMs}-${entry.requestId}`
                return (
                  <AuditRow
                    key={key} entry={entry} open={expanded.has(key)}
                    onToggle={() => toggle(key)}
                  />
                )
              })}
            </div>

            <footer className="hmi-audit-drawer__foot">
              <span className="hmi-muted tabular-nums">
                {total === 0 ? '0 / 0' : `${offset + 1}–${pageEnd} / ${total}`}
              </span>
              <button
                type="button" className="hmi-btn hmi-btn--tiny" disabled={!canPrev || loading}
                onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
              >
                上一页
              </button>
              <button
                type="button" className="hmi-btn hmi-btn--tiny" disabled={!canNext || loading}
                onClick={() => setOffset((value) => value + PAGE_SIZE)}
              >
                下一页
              </button>
            </footer>
          </>
        )}
    </aside>
  )
}

export interface AuditRowProps {
  entry: AuditEntry
  open: boolean
  onToggle: () => void
}

/** 单条审计记录：摘要行 + 可展开详情，两级都用中文标签与中文取值。 */
export function AuditRow({ entry, open, onToggle }: AuditRowProps) {
  const tone = auditResultTone(entry.result)
  return (
    <article className="hmi-audit-row" data-tone={tone}>
      <button
        type="button" className="hmi-audit-row__summary"
        aria-expanded={open}
        onClick={onToggle}
      >
        <span className="hmi-audit-row__caret" data-open={open} aria-hidden="true">
          <IconChevron size={11} />
        </span>
        <span className="hmi-audit-row__time tabular-nums">{formatDateTime(entry.tsMs)}</span>
        <span className="hmi-audit-row__actor">{auditActorText(entry.actor, entry.role)}</span>
        <span className="hmi-badge hmi-badge--micro">{auditRoleLabel(entry.role)}</span>
        <Tooltip content={entry.action}><span className="hmi-audit-row__action">{auditActionLabel(entry.action)}</span></Tooltip>
        <Tooltip content={entry.tagId}>
          <span className="hmi-audit-row__tag tabular-nums">
            {entry.tagId || '—'}
          </span>
        </Tooltip>
        <Tooltip content={entry.result}>
          <span className="hmi-audit-row__result" data-tone={tone}>
            {auditResultLabel(entry.result)}
          </span>
        </Tooltip>
      </button>
      {open ? <AuditDetail entry={entry} /> : null}
    </article>
  )
}

/** 展开详情：字段名、枚举值、布尔值与质量码全部中文化。 */
export function AuditDetail({ entry }: { entry: AuditEntry }) {
  // 只有报警确认的 old/newValue 是报警状态枚举；其余动作的值都是原始点位值。
  const valueKind = entry.action === 'alarm.ack' ? 'alarm' : 'tag'
  return (
    <div className="hmi-audit-row__detail">
      <dl className="hmi-kv">
        <dt>操作人</dt>
        <dd>{auditActorText(entry.actor, entry.role)}</dd>
        <dt>角色</dt>
        <dd>{auditRoleLabel(entry.role)}</dd>
        <dt>请求编号</dt>
        <dd className="tabular-nums hmi-audit-row__mono">{entry.requestId || '—'}</dd>
        <dt>来源地址</dt>
        <dd className="tabular-nums">{auditClientText(entry.clientIp)}</dd>
        <dt>操作来源</dt>
        <dd>{auditSourceLabel(auditSourceOf(entry.action))}</dd>
        <dt>变更前</dt>
        <dd className="hmi-audit-row__mono">{auditValueText(entry.oldValue, valueKind)}</dd>
        <dt>变更后</dt>
        <dd className="hmi-audit-row__mono">{auditValueText(entry.newValue, valueKind)}</dd>
        {entry.interlockTag
          ? (
            <>
              <dt>联锁变量</dt>
              <dd className="hmi-audit-row__mono tabular-nums">{entry.interlockTag}</dd>
              <dt>联锁值</dt>
              <dd className="hmi-audit-row__mono tabular-nums">
                {auditValueText(entry.interlockValue)}
                {entry.interlockQuality ? ` · ${qualityLabel(entry.interlockQuality)}` : ''}
              </dd>
            </>
          )
          : null}
        {entry.screenId ? (<><dt>画面</dt><dd className="hmi-audit-row__mono">{entry.screenId}</dd></>) : null}
        {entry.nodeId ? (<><dt>节点</dt><dd className="hmi-audit-row__mono">{entry.nodeId}</dd></>) : null}
        {entry.reason
          ? (
            <>
              <dt>原因</dt>
              <Tooltip content={entry.reason}>
                <dd className="hmi-audit-row__mono">
                  {auditReasonText(entry.reason, entry.code)}
                </dd>
              </Tooltip>
            </>
          )
          : null}
        {entry.code
          ? (<><dt>错误码</dt><Tooltip content={entry.code}><dd className="hmi-audit-row__mono">{auditCodeLabel(entry.code)}</dd></Tooltip></>)
          : null}
      </dl>
    </div>
  )
}

function describeAuditError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return '当前账号无权查询审计日志（403），需要操作员及以上。'
    if (cause.status === 400) return '审计查询参数不合法（400）。'
    return `读取审计日志失败（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) return `读取审计日志失败：${cause.message}`
  return '读取审计日志失败。'
}
