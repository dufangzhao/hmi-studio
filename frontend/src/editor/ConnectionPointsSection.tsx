import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { ChangeEvent, KeyboardEvent } from 'react'
import type { NodePatch } from '../canvas/HmiCanvas'
import type { ScreenEdge, ScreenNode, WidgetManifest } from '../contracts'
import type { Notify } from '../app/toast'
import { IconLock, IconPlus, IconTrash, IconWarning } from '../app/icons'
import { portPosition } from '../core/connectionPoints'
import {
  CONNECTION_SIDES,
  CONNECTION_SIDE_LABELS,
  CONNECTION_SIDE_SHORT,
  addConnectionPoint,
  buildConnectionPointProps,
  connectionCounts,
  connectionPointConflictMessage,
  connectionPointRemovalGuard,
  connectionPointStatusLabel,
  connectionPointSummary,
  findPositionConflict,
  formatOffsetPercent,
  hasInvalidConnectionPoints,
  parseOffsetPercent,
  readConnectionPoints,
  removeConnectionPoint,
  updateConnectionPoint,
  usesLegacyConnectionPoints,
} from './connectionPointEditor'
import type { ConnectionPoint, ConnectionSide } from './connectionPointEditor'
import './connectionPoints.css'

export interface ConnectionPointsSectionProps {
  node: ScreenNode
  manifest: WidgetManifest
  edges: readonly ScreenEdge[]
  locked: boolean
  onUpdateNode: (patch: NodePatch) => void
  onNotify: Notify
}

/**
 * 设备图属性页的「连接点」分区。
 *
 * - 当前有效点来自 `resolveBusbarPorts()`，旧工程沿用 `enabledPorts`/清单默认值；
 * - 增删改都经 `onUpdateNode({props})` 一次写回完整 `connectionPoints` 并移除旧
 *   `enabledPorts`，由现有 X6 事务形成一个撤销步骤；
 * - 已接线点保留稳定 ID 可移动，但禁止直接删除；
 * - 锁定、非法百分比、重合位置（含相邻边角点）都在本地拦截并给出中文提示。
 */
export function ConnectionPointsSection({
  node, manifest, edges, locked, onUpdateNode, onNotify,
}: ConnectionPointsSectionProps) {
  const titleId = useId()
  const points = useMemo(() => readConnectionPoints(node, manifest, edges), [node, manifest, edges])
  const counts = useMemo(() => connectionCounts(edges, node.id), [edges, node.id])
  const summary = connectionPointSummary(points, counts)
  const invalid = hasInvalidConnectionPoints(node)
  const legacy = usesLegacyConnectionPoints(node)

  const latest = useRef({ node, points, edges })
  latest.current = { node, points, edges }

  const inputRefs = useRef(new Map<string, HTMLInputElement>())
  const [addSide, setAddSide] = useState<ConnectionSide>('right')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number } | null>(null)
  const focusNonce = useRef(0)

  useEffect(() => {
    if (!focusRequest) return
    const input = inputRefs.current.get(focusRequest.id)
    input?.focus()
    input?.select()
  }, [focusRequest])

  function registerInput(id: string, input: HTMLInputElement | null) {
    if (input) inputRefs.current.set(id, input)
    else inputRefs.current.delete(id)
  }

  function requestFocus(id: string) {
    setActiveId(id)
    focusNonce.current += 1
    setFocusRequest({ id, nonce: focusNonce.current })
  }

  function commit(mutate: (current: readonly ConnectionPoint[]) => readonly ConnectionPoint[]) {
    const current = latest.current
    const next = mutate(current.points)
    onUpdateNode({ props: buildConnectionPointProps(current.node, next) })
  }

  function findConflict(candidate: { id: string; side: ConnectionSide; offset: number }) {
    return findPositionConflict(latest.current.points, candidate, candidate.id)
  }

  function handleAdd() {
    if (locked) return
    const current = latest.current
    const result = addConnectionPoint(current.points, addSide, current.node.id, current.edges)
    if (!result.added) {
      onNotify(result.error ?? '无法添加连接点。', 'error')
      return
    }
    commit(() => result.points)
    requestFocus(result.added.id)
    onNotify(
      `已添加连接点「${result.added.id}」（${CONNECTION_SIDE_LABELS[addSide]} ${formatOffsetPercent(result.added.offset)}%）。`,
      'success',
    )
  }

  function handleRemove(id: string) {
    if (locked) return
    const current = latest.current
    const count = connectionCounts(current.edges, current.node.id).get(id) ?? 0
    const guard = connectionPointRemovalGuard(id, count)
    if (guard) {
      onNotify(guard, 'warn')
      return
    }
    commit((pointsNow) => removeConnectionPoint(pointsNow, id))
    if (activeId === id) setActiveId(null)
    onNotify(`已删除连接点「${id}」。`, 'success', '可用 Ctrl+Z 撤销。')
  }

  function handleMove(id: string, patch: Partial<Pick<ConnectionPoint, 'side' | 'offset'>>) {
    if (locked) return
    commit((pointsNow) => updateConnectionPoint(pointsNow, id, patch))
  }

  return (
    <section className="hmi-inspector__section hmi-cp" aria-labelledby={titleId}>
      <header className="hmi-inspector__head">
        <span className="hmi-section-title" id={titleId}>连接点</span>
        <span className="hmi-muted tabular-nums" title={legacy ? '沿用原有连接点' : undefined}>
          {summary.total} 个{summary.connected > 0 ? ` · ${summary.connected} 已接线` : ''}
        </span>
      </header>

      <p className="hmi-cp__hint">
        横边从左往右，竖边从上往下。50% 为中点。
      </p>

      {locked
        ? (
          <p className="hmi-cp__notice" data-tone="locked" role="status">
            <IconLock size={13} />
            <span>节点已锁定，解锁后才能添加、移动或删除连接点。</span>
          </p>
        )
        : null}

      {invalid
        ? (
          <p className="hmi-cp__notice" data-tone="error" role="alert">
            <IconWarning size={13} />
            <span>
              当前连接点数据无效（编号重复、位置重合或越界），保存会被工程检查拒绝。
              可撤销本次修改，或重新添加连接点建立有效列表。
            </span>
          </p>
        )
        : null}

      <ConnectionPointPreview
        points={points}
        counts={counts}
        activeId={activeId}
        width={node.width}
        height={node.height}
        invalid={invalid}
      />

      {summary.connected > 0 && !locked
        ? <p className="hmi-cp__hint">已接线的点可以移动，删除前请先断开连线。</p>
        : null}
      {points.length === 0 && !invalid
        ? <p className="hmi-cp__hint">当前没有连接点。选择所在边后点击“添加连接点”。</p>
        : null}

      <div className="hmi-cp__rows">
        {points.map((point) => (
          <ConnectionPointRow
            key={point.id}
            point={point}
            count={counts.get(point.id) ?? 0}
            locked={locked}
            active={activeId === point.id}
            registerInput={registerInput}
            findConflict={findConflict}
            onMove={handleMove}
            onRemove={handleRemove}
            onFocusPoint={(id) => setActiveId(id)}
            onNotify={onNotify}
          />
        ))}
      </div>

      <div className="hmi-cp__add">
        <select
          className="hmi-input hmi-cp__side"
          value={addSide}
          disabled={locked}
          aria-label="新连接点所在边"
          onChange={(event) => setAddSide(event.target.value as ConnectionSide)}
        >
          {CONNECTION_SIDES.map((side) => (
            <option key={side} value={side}>{CONNECTION_SIDE_LABELS[side]}</option>
          ))}
        </select>
        <button
          type="button"
          className="hmi-btn hmi-btn--outline"
          disabled={locked}
          onClick={handleAdd}
        >
          <IconPlus size={14} />
          <span>添加连接点</span>
        </button>
      </div>
    </section>
  )
}

function ConnectionPointPreview({ points, counts, activeId, width, height, invalid }: {
  points: readonly ConnectionPoint[]
  counts: ReadonlyMap<string, number>
  activeId: string | null
  width: number
  height: number
  invalid: boolean
}) {
  const ratio = width > 0 && height > 0 ? width / height : 1
  const bounded = Math.min(2.4, Math.max(0.55, ratio))
  const maxWidth = 168
  const maxHeight = 138
  let frameWidth = maxWidth
  let frameHeight = maxWidth / bounded
  if (frameHeight > maxHeight) {
    frameHeight = maxHeight
    frameWidth = maxHeight * bounded
  }

  return (
    <div className="hmi-cp__preview" aria-hidden="true">
      <div className="hmi-cp__stage">
        <div
          className="hmi-cp__frame"
          style={{ width: `${Math.round(frameWidth)}px`, height: `${Math.round(frameHeight)}px` }}
        >
          {points.length === 0
            ? <span className="hmi-cp__empty">{invalid ? '连接点数据无效' : '无连接点'}</span>
            : null}
          {points.map((point) => {
            const position = portPosition(point)
            const connected = (counts.get(point.id) ?? 0) > 0
            return (
              <span
                key={point.id}
                className="hmi-cp__dot"
                data-connected={connected}
                data-active={activeId === point.id}
                style={{ left: `${position.x * 100}%`, top: `${position.y * 100}%` }}
                title={`${point.id} · ${CONNECTION_SIDE_LABELS[point.side]} ${formatOffsetPercent(point.offset)}%${connected ? ' · 已接线' : ' · 未接线'}`}
              >
                {point.id}
              </span>
            )
          })}
        </div>
      </div>
      <div className="hmi-cp__legend">
        <span className="hmi-cp__legend-item" data-connected="true">
          <span className="hmi-cp__legend-swatch" />
          已接线
        </span>
        <span className="hmi-cp__legend-item">
          <span className="hmi-cp__legend-swatch" />
          未接线
        </span>
      </div>
    </div>
  )
}

interface ConnectionPointRowProps {
  point: ConnectionPoint
  count: number
  locked: boolean
  active: boolean
  registerInput: (id: string, input: HTMLInputElement | null) => void
  findConflict: (candidate: { id: string; side: ConnectionSide; offset: number }) => ConnectionPoint | undefined
  onMove: (id: string, patch: Partial<Pick<ConnectionPoint, 'side' | 'offset'>>) => void
  onRemove: (id: string) => void
  onFocusPoint: (id: string) => void
  onNotify: Notify
}

function ConnectionPointRow({
  point, count, locked, active, registerInput, findConflict, onMove, onRemove, onFocusPoint, onNotify,
}: ConnectionPointRowProps) {
  // 文本草稿与已落盘的 offset 分开：输入过程中父级重渲染不会把光标位置或数字弹回。
  const [text, setText] = useState(() => formatOffsetPercent(point.offset))
  const [error, setError] = useState<string | null>(null)
  const errorId = useId()

  useEffect(() => {
    setText(formatOffsetPercent(point.offset))
  }, [point.offset])

  useEffect(() => {
    setError(null)
  }, [point.side])

  const connected = count > 0
  const removeGuard = connectionPointRemovalGuard(point.id, count)

  function resolveDraft(): { ok: true; offset: number } | { ok: false; message: string } {
    const parsed = parseOffsetPercent(text, point.offset)
    if (!parsed.ok) return { ok: false, message: parsed.error }
    const conflict = findConflict({ id: point.id, side: point.side, offset: parsed.offset })
    if (conflict) return { ok: false, message: connectionPointConflictMessage(conflict) }
    return { ok: true, offset: parsed.offset }
  }

  function applyDraft(notifyOnError: boolean): boolean {
    if (locked) {
      setText(formatOffsetPercent(point.offset))
      setError(null)
      return false
    }
    const result = resolveDraft()
    if (!result.ok) {
      setError(result.message)
      if (notifyOnError) onNotify(`位置未保存：${result.message}`, 'warn')
      return false
    }
    setError(null)
    if (result.offset !== point.offset) onMove(point.id, { offset: result.offset })
    else setText(formatOffsetPercent(point.offset))
    return true
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const value = event.target.value
    setText(value)
    if (value.trim() === '') {
      setError(null)
      return
    }
    const parsed = parseOffsetPercent(value, point.offset)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    const conflict = findConflict({ id: point.id, side: point.side, offset: parsed.offset })
    setError(conflict ? connectionPointConflictMessage(conflict) : null)
  }

  function handleBlur() {
    if (applyDraft(true)) return
    // 失焦后不保留非法草稿：回到已保存值，提示已在 toast 中说明。
    setText(formatOffsetPercent(point.offset))
    setError(null)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault()
      applyDraft(false)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setText(formatOffsetPercent(point.offset))
      setError(null)
    }
  }

  function handleSideChange(event: ChangeEvent<HTMLSelectElement>) {
    const side = event.target.value as ConnectionSide
    if (side === point.side) return
    const parsed = parseOffsetPercent(text, point.offset)
    if (!parsed.ok) {
      setError(parsed.error)
      onNotify(`无法切换所在边：${parsed.error}`, 'warn')
      return
    }
    const conflict = findConflict({ id: point.id, side, offset: parsed.offset })
    if (conflict) {
      const message = connectionPointConflictMessage(conflict)
      setError(message)
      onNotify(`无法切换到${CONNECTION_SIDE_LABELS[side]}：${message}`, 'warn')
      return
    }
    setError(null)
    setText(formatOffsetPercent(parsed.offset))
    onMove(point.id, { side, offset: parsed.offset })
  }

  return (
    <div className="hmi-cp__row" data-connected={connected} data-active={active}>
      <div className="hmi-cp__row-head">
        <span className="hmi-cp__badge" title={`连接点 ID ${point.id}`}>{point.id}</span>
        <span className="hmi-cp__status" data-connected={connected}>
          {connectionPointStatusLabel(count)}
        </span>
        <span className="hmi-cp__row-pos tabular-nums">
          {CONNECTION_SIDE_SHORT[point.side]} {formatOffsetPercent(point.offset)}%
        </span>
      </div>

      <div className="hmi-cp__controls">
        <select
          className="hmi-input hmi-cp__side"
          value={point.side}
          disabled={locked}
          aria-label={`连接点 ${point.id} 所在边`}
          onChange={handleSideChange}
        >
          {CONNECTION_SIDES.map((side) => (
            <option key={side} value={side}>{CONNECTION_SIDE_LABELS[side]}</option>
          ))}
        </select>
        <span className="hmi-cp__offset-wrap">
          <input
            ref={(element) => registerInput(point.id, element)}
            className="hmi-input hmi-cp__offset tabular-nums"
            type="text"
            inputMode="decimal"
            value={text}
            disabled={locked}
            aria-label={`连接点 ${point.id} 的位置百分比`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onFocus={() => onFocusPoint(point.id)}
            onChange={handleChange}
            onBlur={handleBlur}
            onKeyDown={handleKeyDown}
          />
          <span className="hmi-cp__percent">%</span>
        </span>
        <Tooltip content={locked ? '节点已锁定，请先解锁' : removeGuard ?? `删除连接点 ${point.id}`}>
          <button
            type="button"
            className="hmi-cp__remove"
            aria-label={`删除连接点 ${point.id}`}
            aria-disabled={locked || connected ? true : undefined}
            disabled={locked}
            aria-description={removeGuard ?? undefined}
            onClick={() => onRemove(point.id)}
          >
            <IconTrash size={13} />
          </button>
        </Tooltip>
      </div>

      {error ? <p id={errorId} className="hmi-cp__error" role="status">{error}</p> : null}
    </div>
  )
}
