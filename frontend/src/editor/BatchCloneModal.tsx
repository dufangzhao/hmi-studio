import { useEffect, useMemo, useState } from 'react'
import type { ScreenJson, Size, TagDefinition } from '../contracts'
import { IconBatchClone, IconChevronDown, IconChevronUp, IconClose, IconWarning } from '../app/icons'
import { isOpenSelectTarget } from '../components/selectInteraction'
import { Tooltip } from '../components/Tooltip'
import {
  detectBatchCloneDefaults,
  formatSequenceTemplate,
  planBatchClone,
  suggestedCardCopies,
} from './batchClone'
import type { BatchCloneCopySummary, BatchCloneIssue, BatchCloneOptions, BatchClonePlan } from './batchClone'
import './batchClone.css'

export interface BatchCloneModalProps {
  screenNames?: ReadonlyMap<string, string>
  open: boolean
  screen: ScreenJson
  canvasSize: Size
  selectedNodeIds: readonly string[]
  tagsMap: ReadonlyMap<string, TagDefinition>
  onClose: () => void
  onApply: (options: BatchCloneOptions) => void
}

type BatchCloneOptionsCompat = BatchCloneOptions & { confirmSharedPopups?: boolean }
type BatchClonePlanCompat = BatchClonePlan & { sharedPopupTargets?: readonly string[] }

function parseIntOr(raw: string, fallback: number): number {
  if (raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isInteger(value) ? value : fallback
}

function parseFiniteOr(raw: string, fallback: number): number {
  if (raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) ? value : fallback
}

function optionsSignature(options: BatchCloneOptions): string {
  return [
    options.startIndex,
    options.count,
    options.step,
    options.sourceTagPrefix,
    options.targetTagTemplate,
    options.tagPadWidth,
    options.sourceTitleToken,
    options.targetTitleTemplate,
    options.titlePadWidth,
    options.columns,
    options.gapX,
    options.gapY,
    options.groupEachCopy === true ? 1 : 0,
    options.independentReadings === true ? 1 : 0,
  ].join('\u0000')
}

function sampleSequence(
  template: string,
  startIndex: number,
  count: number,
  step: number,
  padWidth: number,
): string {
  if (!template || count < 1 || !Number.isInteger(startIndex) || !Number.isInteger(step) || step < 1) return ''
  const seqs = count <= 3
    ? Array.from({ length: count }, (_, idx) => startIndex + idx * step)
    : [startIndex, startIndex + (count - 1) * step]
  const formatted = seqs.map((seq) => formatSequenceTemplate(template, seq, padWidth))
  return count <= 3 ? formatted.join('、') : formatted.join(' … ')
}

function minimapBounds(
  canvasSize: Size,
  templateBounds: { x: number; y: number; width: number; height: number },
  copies: readonly BatchCloneCopySummary[],
) {
  const cw = Math.max(1, canvasSize.width)
  const ch = Math.max(1, canvasSize.height)
  let minX = Math.min(0, templateBounds.x)
  let minY = Math.min(0, templateBounds.y)
  let maxX = Math.max(cw, templateBounds.x + templateBounds.width)
  let maxY = Math.max(ch, templateBounds.y + templateBounds.height)

  for (const copy of copies) {
    minX = Math.min(minX, copy.bounds.x)
    minY = Math.min(minY, copy.bounds.y)
    maxX = Math.max(maxX, copy.bounds.x + copy.bounds.width)
    maxY = Math.max(maxY, copy.bounds.y + copy.bounds.height)
  }

  const spanW = Math.max(1, maxX - minX)
  const spanH = Math.max(1, maxY - minY)
  const padX = Math.max(24, spanW * 0.04)
  const padY = Math.max(24, spanH * 0.05)

  return {
    viewBox: `${minX - padX} ${minY - padY} ${spanW + padX * 2} ${spanH + padY * 2}`,
    totalW: spanW + padX * 2,
    totalH: spanH + padY * 2,
    canvasW: cw,
    canvasH: ch,
  }
}

function copyStatusTone(copy: BatchCloneCopySummary): 'error' | 'warn' | 'good' {
  if (copy.errorCount > 0) return 'error'
  if (copy.outOfBounds) return 'warn'
  return 'good'
}

interface SummarizedIssueGroup {
  key: string
  text: string
}

function summarizeIssueGroup(seq: number | undefined, kind: BatchCloneIssue['kind'], items: readonly BatchCloneIssue[]): string {
  const first = items[0]
  if (seq === undefined) return first.message
  const count = items.length
  const sampleTag = first.targetTagId || first.sourceTagId || ''
  const tagHint = sampleTag ? (count > 1 ? `（${sampleTag} 等）` : `（${sampleTag}）`) : ''
  switch (kind) {
    case 'missing_tag':
      return `第 ${seq} 台缺 ${count} 个变量${tagHint}`
    case 'shared_reading':
      return `第 ${seq} 台有 ${count} 个重复读数${tagHint}`
    case 'unit_mismatch':
      return `第 ${seq} 台有 ${count} 处单位不符${tagHint}`
    case 'type_mismatch':
      return `第 ${seq} 台有 ${count} 处类型不符${tagHint}`
    case 'access_mismatch':
      return `第 ${seq} 台有 ${count} 处权限不符${tagHint}`
    case 'unrewritten_control':
      return `第 ${seq} 台有 ${count} 处控制/联锁未改写${tagHint}`
    case 'duplicate_control_target':
      return `第 ${seq} 台有 ${count} 处控制/联锁目标重复${tagHint}`
    case 'unknown_slot':
      return `第 ${seq} 台有 ${count} 处未知槽位`
    default:
      return first.message
  }
}

function summarizeBlockingIssues(issues: readonly BatchCloneIssue[]): SummarizedIssueGroup[] {
  const buckets = new Map<string, { seq: number | undefined; kind: BatchCloneIssue['kind']; items: BatchCloneIssue[] }>()
  for (const issue of issues) {
    const key = issue.seq === undefined ? `global:${issue.kind}:${issue.message}` : `${issue.seq}:${issue.kind}`
    const existing = buckets.get(key)
    if (existing) existing.items.push(issue)
    else buckets.set(key, { seq: issue.seq, kind: issue.kind, items: [issue] })
  }
  return Array.from(buckets.entries()).map(([key, bucket]) => ({
    key,
    text: summarizeIssueGroup(bucket.seq, bucket.kind, bucket.items),
  }))
}

export function BatchCloneModal({
  screenNames,
  open,
  screen,
  canvasSize,
  selectedNodeIds,
  tagsMap,
  onClose,
  onApply,
}: BatchCloneModalProps) {
  const selectionKey = `${screen.id}:${selectedNodeIds.join(',')}`
  const [options, setOptions] = useState<BatchCloneOptions>(() =>
    detectBatchCloneDefaults(screen, selectedNodeIds, undefined, tagsMap),
  )
  const [confirmedScopeKey, setConfirmedScopeKey] = useState<string | null>(null)
  const [rulesExpanded, setRulesExpanded] = useState(false)
  const [detailsExpanded, setDetailsExpanded] = useState(false)
  const [rawIssuesExpanded, setRawIssuesExpanded] = useState(false)
  const [rawWarningsExpanded, setRawWarningsExpanded] = useState(false)
  const [activeCopyIndex, setActiveCopyIndex] = useState<number | null>(null)

  useEffect(() => {
    if (!open) {
      setConfirmedScopeKey(null)
      return
    }
    setOptions(detectBatchCloneDefaults(screen, selectedNodeIds, undefined, tagsMap))
    setConfirmedScopeKey(null)
    setRulesExpanded(false)
    setDetailsExpanded(false)
    setRawIssuesExpanded(false)
    setRawWarningsExpanded(false)
    setActiveCopyIndex(null)
    // 仅在打开或模板选区变化时重置默认规则与展开态，保留用户编辑中的参数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectionKey])

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isOpenSelectTarget(event.target)) return
      if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, open])

  const confirmKey = `${selectionKey}\u0000${optionsSignature(options)}`
  const popupConfirmed = confirmedScopeKey === confirmKey
  const effectiveOptions = useMemo<BatchCloneOptionsCompat>(() => (
    popupConfirmed ? { ...options, confirmSharedPopups: true } : options
  ), [options, popupConfirmed])

  const plan = useMemo(
    () => (open ? planBatchClone(screen, selectedNodeIds, tagsMap, effectiveOptions, { canvasSize }) as BatchClonePlanCompat : null),
    [canvasSize, effectiveOptions, open, screen, selectedNodeIds, tagsMap],
  )

  if (!open || !plan) return null

  const blockingIssues = plan.issues.filter((issue) => issue.severity === 'error')
  const summarizedIssues = summarizeBlockingIssues(blockingIssues)
  const warningIssues = plan.issues.filter((issue) => issue.severity === 'warn')
  const sharedReadings = warningIssues.filter(issue => issue.kind === 'shared_reading').length
  const sharedPopupTargets = Array.isArray(plan.sharedPopupTargets)
    ? plan.sharedPopupTargets.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : []
  const needsPopupConfirm = sharedPopupTargets.length > 0 && !popupConfirmed
  const canApply = plan.canApply && !needsPopupConfirm
  const card = plan.templateNodeCount === 1
    ? screen.nodes.find(n => n.id === selectedNodeIds[0] && n.widgetId === 'telemetry-card')
    : undefined
  const suggested = card ? suggestedCardCopies(card, options, tagsMap) : 0
  const bindingCount = plan.copies.reduce((sum, copy) => sum + copy.rewrittenBindings, 0)
  const showRules = rulesExpanded

  const tagPreview = options.sourceTagPrefix
    ? sampleSequence(options.targetTagTemplate, options.startIndex, options.count, options.step, options.tagPadWidth)
    : ''
  const titlePreview = options.sourceTitleToken
    ? sampleSequence(options.targetTitleTemplate, options.startIndex, options.count, options.step, options.titlePadWidth)
    : ''

  const update = <K extends keyof BatchCloneOptions>(key: K, value: BatchCloneOptions[K]) => {
    setConfirmedScopeKey(null)
    setOptions((current) => ({ ...current, [key]: value }))
  }

  const mapBox = minimapBounds(canvasSize, plan.templateBounds, plan.copies)
  const inspectedCopy = activeCopyIndex !== null
    ? plan.copies.find((copy) => copy.copyIndex === activeCopyIndex) ?? null
    : null
  const inspectedSummary = inspectedCopy
    ? summarizeBlockingIssues(plan.issues.filter((issue) => issue.copyIndex === inspectedCopy.copyIndex && issue.severity === 'error'))
    : []
  const inspectedWarning = inspectedCopy
    ? plan.issues.find((issue) => issue.copyIndex === inspectedCopy.copyIndex && issue.severity === 'warn')
    : undefined
  const labelFontSize = Math.max(10, Math.min(plan.templateBounds.width, plan.templateBounds.height) * 0.23)
  const showTileLabels = plan.copies.length <= 36 && plan.templateBounds.width >= 36 && plan.templateBounds.height >= 24
  const sourceLabel = plan.templateBounds.width >= 54 ? '原件' : '原'

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="hmi-dialog hmi-bclone-modal"
        role="dialog"
        aria-modal="true"
        aria-label="批量复制设备模板"
      >
        <header className="hmi-dialog__head">
          <div className="hmi-bclone__head-title">
            <span className="hmi-bclone__head-icon" aria-hidden="true">
              <IconBatchClone size={16} />
            </span>
            <span className="hmi-dialog__title">批量复制设备模板</span>
            <span className="hmi-dialog__sub tabular-nums">
              {plan.templateNodeCount} 控件
              {plan.templateEdgeCount > 0 ? ` · ${plan.templateEdgeCount} 连线` : ''}
              {` · ${Math.round(plan.templateBounds.width)}×${Math.round(plan.templateBounds.height)}`}
            </span>
          </div>
          <Tooltip content="关闭（Esc）">
            <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="关闭">
              <IconClose size={14} />
            </button>
          </Tooltip>
        </header>

        <div className="hmi-dialog__body hmi-bclone__body">
          <div className="hmi-bclone__primary">
            <section className="hmi-bclone__section hmi-bclone__controls" aria-label="编号与网格排列">
              <div className="hmi-bclone__section-head">
                <h3 className="hmi-section-title">阵列参数</h3>
                {suggested > 0 && suggested !== options.count && (
                  <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--outline"
                    title="按点表中连续的设备编号填写副本数量" onClick={() => update('count', suggested)}>
                    按点表填入 {suggested} 台
                  </button>
                )}
                <span className="hmi-badge tabular-nums">
                  +{plan.addedNodes.length} 控件{plan.addedEdges.length > 0 ? ` / ${plan.addedEdges.length} 连线` : ''}
                </span>
              </div>

              <div className="hmi-bclone__fields2">
                <label className="hmi-form__row">
                  <span className="hmi-form__label">副本数量</span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="副本数量"
                    value={options.count}
                    onChange={(event) => update('count', parseIntOr(event.target.value, 1))}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">每行列数</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="每行列数"
                    value={options.columns}
                    onChange={(event) => update('columns', parseIntOr(event.target.value, 1))}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">水平间距 (px)</span>
                  <input
                    type="number"
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="水平间距"
                    value={options.gapX}
                    onChange={(event) => update('gapX', parseFiniteOr(event.target.value, 0))}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">垂直间距 (px)</span>
                  <input
                    type="number"
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="垂直间距"
                    value={options.gapY}
                    onChange={(event) => update('gapY', parseFiniteOr(event.target.value, 0))}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">起始序号</span>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="起始序号"
                    value={options.startIndex}
                    onChange={(event) => update('startIndex', parseIntOr(event.target.value, 0))}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">序号步长</span>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    step={1}
                    className="hmi-input hmi-input--num tabular-nums"
                    aria-label="序号步长"
                    value={options.step}
                    onChange={(event) => update('step', parseIntOr(event.target.value, 1))}
                  />
                </label>
              </div>

              {card && (
                <label className="hmi-bclone__check" title="检查每行的变量、类型和单位，避免不同设备共用读数">
                  <input type="checkbox" aria-label="每台独立绑定" checked={!!options.independentReadings}
                    onChange={event => update('independentReadings', event.target.checked)} />
                  <span>每台独立绑定</span>
                  <span className="hmi-muted tabular-nums">更新 {bindingCount} 个绑定</span>
                </label>
              )}
              {plan.templateNodeCount >= 2 && !plan.templateAlreadyGrouped && (
                <label className="hmi-bclone__check">
                  <input
                    type="checkbox"
                    checked={options.groupEachCopy === true}
                    onChange={(event) => update('groupEachCopy', event.target.checked)}
                  />
                  <span>每个副本自动编为独立组合</span>
                </label>
              )}

              <div className="hmi-bclone__detected">
                <div className="hmi-bclone__detected-chips">
                  <span className="hmi-bclone__chip tabular-nums">
                    <strong>变量</strong>
                    <span>
                      {options.sourceTagPrefix
                        ? `${options.sourceTagPrefix} → ${tagPreview || options.targetTagTemplate}`
                        : '未检测到前缀'}
                    </span>
                  </span>
                  <span className="hmi-bclone__chip">
                    <strong>标题</strong>
                    <span>
                      {options.sourceTitleToken
                        ? `${options.sourceTitleToken} → ${titlePreview || options.targetTitleTemplate}`
                        : '保持原样'}
                    </span>
                  </span>
                </div>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-bclone__toggle"
                  aria-expanded={showRules}
                  onClick={() => setRulesExpanded((prev) => !prev)}
                >
                  <span>规则设置</span>
                  {showRules ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                </button>
              </div>
            </section>

            <section className="hmi-bclone__section hmi-bclone__preview-card" aria-label="动态阵列缩略图">
              <div className="hmi-bclone__section-head">
                <h3 className="hmi-section-title">排布示意</h3>
                <div className="hmi-bclone__legend">
                  <span className="hmi-bclone__legend-item" data-kind="source"><i aria-hidden="true" />原件</span>
                  <span className="hmi-bclone__legend-item" data-kind="good"><i aria-hidden="true" />副本</span>
                  {plan.counts.outOfBounds > 0 && (
                    <span className="hmi-bclone__legend-item" data-kind="warn"><i aria-hidden="true" />越界</span>
                  )}
                  {plan.counts.errors > 0 && (
                    <span className="hmi-bclone__legend-item" data-kind="error"><i aria-hidden="true" />需修改</span>
                  )}
                </div>
              </div>

              <div className="hmi-bclone__minimap-stage">
                <svg
                  className="hmi-bclone__minimap"
                  viewBox={mapBox.viewBox}
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label={`画布 ${mapBox.canvasW}×${mapBox.canvasH}，原件与 ${plan.copies.length} 组副本排布示意`}
                >
                  <rect
                    className="hmi-bclone__map-canvas"
                    x={0}
                    y={0}
                    width={mapBox.canvasW}
                    height={mapBox.canvasH}
                    rx={Math.max(4, Math.min(mapBox.canvasW, mapBox.canvasH) * 0.01)}
                  />
                  <g className="hmi-bclone__map-source" data-kind="source">
                    <rect
                      x={plan.templateBounds.x}
                      y={plan.templateBounds.y}
                      width={Math.max(2, plan.templateBounds.width)}
                      height={Math.max(2, plan.templateBounds.height)}
                      rx={Math.max(2, Math.min(plan.templateBounds.width, plan.templateBounds.height) * 0.06)}
                    />
                    {showTileLabels && (
                      <text
                        x={plan.templateBounds.x + plan.templateBounds.width / 2}
                        y={plan.templateBounds.y + plan.templateBounds.height / 2}
                        fontSize={labelFontSize}
                        textAnchor="middle"
                        dominantBaseline="central"
                      >
                        {sourceLabel}
                      </text>
                    )}
                  </g>
                  {plan.copies.map((copy) => {
                    const tone = copyStatusTone(copy)
                    const selected = activeCopyIndex === copy.copyIndex
                    return (
                      <g
                        key={copy.copyIndex}
                        className="hmi-bclone__map-copy"
                        data-tone={tone}
                        data-selected={selected || undefined}
                        tabIndex={0}
                        role="button"
                        aria-label={`副本 #${copy.seq} ${copy.titleSample}，行 ${copy.row + 1} 列 ${copy.col + 1}，${
                          tone === 'error' ? `需修改（${copy.errorCount} 项）` : tone === 'warn' ? '超出画布' : '就绪'
                        }`}
                        onMouseEnter={() => setActiveCopyIndex(copy.copyIndex)}
                        onFocus={() => setActiveCopyIndex(copy.copyIndex)}
                        onClick={() => setActiveCopyIndex(copy.copyIndex)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setActiveCopyIndex(copy.copyIndex)
                          }
                        }}
                      >
                        <rect
                          x={copy.bounds.x}
                          y={copy.bounds.y}
                          width={Math.max(2, copy.bounds.width)}
                          height={Math.max(2, copy.bounds.height)}
                          rx={Math.max(2, Math.min(copy.bounds.width, copy.bounds.height) * 0.06)}
                        />
                        {showTileLabels && (
                          <text
                            x={copy.bounds.x + copy.bounds.width / 2}
                            y={copy.bounds.y + copy.bounds.height / 2}
                            fontSize={labelFontSize}
                            textAnchor="middle"
                            dominantBaseline="central"
                          >
                            #{copy.seq}
                          </text>
                        )}
                      </g>
                    )
                  })}
                </svg>
                <span className="hmi-bclone__map-size tabular-nums">
                  {mapBox.canvasW}×{mapBox.canvasH}
                </span>
              </div>

              <div className="hmi-bclone__map-inspect tabular-nums" aria-live="polite">
                {inspectedCopy ? (
                  <>
                    <span className="hmi-bclone__pill" data-tone={copyStatusTone(inspectedCopy)}>
                      #{inspectedCopy.seq}
                    </span>
                    <span className="hmi-bclone__inspect-title">{inspectedCopy.titleSample}</span>
                    {inspectedCopy.tagPrefix && (
                      <code className="hmi-bclone__mono">{inspectedCopy.tagPrefix}</code>
                    )}
                    <span className="hmi-muted">
                      R{inspectedCopy.row + 1}·C{inspectedCopy.col + 1} ({Math.round(inspectedCopy.bounds.x)}, {Math.round(inspectedCopy.bounds.y)})
                    </span>
                    {inspectedSummary[0] ? (
                      <span className="hmi-bclone__inspect-issue">{inspectedSummary.map((item) => item.text).join('；')}</span>
                    ) : inspectedWarning ? (
                      <span className="hmi-bclone__inspect-warn">{inspectedWarning.message}</span>
                    ) : null}
                  </>
                ) : (
                  <span className="hmi-muted">
                    悬停或点击示意块查看位置与状态
                  </span>
                )}
              </div>
            </section>
          </div>

          {showRules && (
            <section className="hmi-bclone__section" aria-label="变量前缀与标题规则">
              <div className="hmi-bclone__section-head">
                <h3 className="hmi-section-title">变量前缀与标题编号</h3>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-btn--tiny"
                  onClick={() => setRulesExpanded(false)}
                >
                  收起
                </button>
              </div>
              <div className="hmi-bclone__rule-row">
                <label className="hmi-form__row">
                  <span className="hmi-form__label">源变量前缀</span>
                  <input
                    className="hmi-input tabular-nums"
                    aria-label="源变量前缀"
                    placeholder="如 WT01."
                    value={options.sourceTagPrefix}
                    onChange={(event) => update('sourceTagPrefix', event.target.value)}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">目标前缀模板（{'{n}'} / {'{n:2}'}）</span>
                  <input
                    className="hmi-input tabular-nums"
                    aria-label="目标前缀模板"
                    placeholder="如 WT{n}."
                    value={options.targetTagTemplate}
                    onChange={(event) => update('targetTagTemplate', event.target.value)}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">补零位数</span>
                  <select
                    className="hmi-input"
                    aria-label="变量数字补零位数"
                    value={options.tagPadWidth}
                    onChange={(event) => update('tagPadWidth', Number(event.target.value))}
                  >
                    <option value={1}>不补零</option>
                    <option value={2}>2 位（02）</option>
                    <option value={3}>3 位（002）</option>
                    <option value={4}>4 位（0002）</option>
                  </select>
                </label>
              </div>
              <div className="hmi-bclone__rule-row">
                <label className="hmi-form__row">
                  <span className="hmi-form__label">源标题文本</span>
                  <input
                    className="hmi-input"
                    aria-label="源标题文本"
                    placeholder="如 1# 风机 或 1#"
                    value={options.sourceTitleToken}
                    onChange={(event) => update('sourceTitleToken', event.target.value)}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">目标标题模板</span>
                  <input
                    className="hmi-input"
                    aria-label="目标标题模板"
                    placeholder="如 {n}# 风机 或 {n}#"
                    value={options.targetTitleTemplate}
                    onChange={(event) => update('targetTitleTemplate', event.target.value)}
                  />
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">标题补零</span>
                  <select
                    className="hmi-input"
                    aria-label="标题数字补零位数"
                    value={options.titlePadWidth}
                    onChange={(event) => update('titlePadWidth', Number(event.target.value))}
                  >
                    <option value={1}>不补零</option>
                    <option value={2}>2 位</option>
                    <option value={3}>3 位</option>
                  </select>
                </label>
              </div>
            </section>
          )}

          {(plan.templateHasControlBindings || plan.externalEdgeCount > 0 || sharedPopupTargets.length > 0) && (
            <div className="hmi-bclone__notices">
              {plan.templateHasControlBindings && (
                <div className="hmi-bclone__notice hmi-bclone__notice--warn">
                  <IconWarning size={13} />
                  <span>模板含写入或联锁绑定：所有控制与联锁目标须改写为有效且独立的新变量，否则阻断应用。</span>
                </div>
              )}
              {sharedPopupTargets.length > 0 && (
                <div className="hmi-bclone__popup-guard" role="alert">
                  <div className="hmi-bclone__popup-guard-head">
                    <IconWarning size={14} />
                    <strong>以下原业务弹窗不会被自动复制，新副本将继续打开同一弹窗：</strong>
                  </div>
                  <div className="hmi-bclone__popup-list" aria-label="共用弹窗列表">
                    {sharedPopupTargets.map((popupId) => (
                      <code key={popupId} className="hmi-badge hmi-bclone__popup-id tabular-nums">{screenNames?.get(popupId) ?? popupId}</code>
                    ))}
                  </div>
                  <label className="hmi-bclone__check hmi-bclone__popup-check">
                    <input
                      type="checkbox"
                      aria-label="确认共用上述弹窗"
                      checked={popupConfirmed}
                      onChange={(event) => setConfirmedScopeKey(event.target.checked ? confirmKey : null)}
                    />
                    <span>确认共用上述弹窗</span>
                  </label>
                </div>
              )}
              {plan.externalEdgeCount > 0 && (
                <div className="hmi-bclone__notice hmi-bclone__notice--info">
                  <span>选区外连线 {plan.externalEdgeCount} 条不参与复制，仅保留模板内部连线。</span>
                </div>
              )}
            </div>
          )}

          <section className="hmi-bclone__section hmi-bclone__status-card" aria-label="校验结果与副本预览">
            <div className="hmi-bclone__summary-head">
              <div className="hmi-bclone__pills tabular-nums">
                {plan.counts.missingTags > 0 && (
                  <span className="hmi-bclone__pill" data-tone="error">缺失变量 {plan.counts.missingTags}</span>
                )}
                {plan.counts.typeMismatches > 0 && (
                  <span className="hmi-bclone__pill" data-tone="error">类型不符 {plan.counts.typeMismatches}</span>
                )}
                {plan.counts.accessMismatches > 0 && (
                  <span className="hmi-bclone__pill" data-tone="error">权限不符 {plan.counts.accessMismatches}</span>
                )}
                {(plan.counts.unrewrittenControls + plan.counts.duplicateControls) > 0 && (
                  <span className="hmi-bclone__pill" data-tone="error">
                    写入/联锁拦截 {plan.counts.unrewrittenControls + plan.counts.duplicateControls}
                  </span>
                )}
                {needsPopupConfirm && (
                  <span className="hmi-bclone__pill" data-tone="warn">待确认共用弹窗 ({sharedPopupTargets.length})</span>
                )}
                {plan.counts.outOfBounds > 0 && (
                  <span className="hmi-bclone__pill" data-tone="warn">画布越界 {plan.counts.outOfBounds}</span>
                )}
                {plan.counts.errors === 0 && plan.counts.warnings === 0 && !needsPopupConfirm && (
                  <span className="hmi-bclone__pill" data-tone="good">校验全部通过</span>
                )}
              </div>

              {plan.copies.length > 0 && (
                <button
                  type="button"
                  className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-bclone__toggle"
                  aria-expanded={detailsExpanded}
                  onClick={() => setDetailsExpanded((prev) => !prev)}
                >
                  <span className="tabular-nums">逐台明细 ({plan.copies.length})</span>
                  {detailsExpanded ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                </button>
              )}
            </div>

            {blockingIssues.length > 0 && (
              <div className="hmi-bclone__issues hmi-bclone__issues--error" role="alert">
                <div className="hmi-bclone__issues-head">
                  <span className="hmi-bclone__issues-summary">
                    {summarizedIssues.slice(0, 4).map((item) => item.text).join('；')}
                    {summarizedIssues.length > 4 ? `；另 ${summarizedIssues.length - 4} 项需修改` : ''}
                  </span>
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-bclone__toggle"
                    aria-expanded={rawIssuesExpanded}
                    onClick={() => setRawIssuesExpanded((prev) => !prev)}
                  >
                    <span className="tabular-nums">原始明细 ({blockingIssues.length})</span>
                    {rawIssuesExpanded ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                  </button>
                </div>
                {rawIssuesExpanded && (
                  <ul>
                    {blockingIssues.map((issue, idx) => (
                      <li key={idx}>{issue.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {warningIssues.length > 0 && (
              <div className="hmi-bclone__issues hmi-bclone__issues--warn" role="status">
                <div className="hmi-bclone__issues-head">
                  <span>
                    {[
                      plan.counts.outOfBounds > 0 && `${plan.counts.outOfBounds} 组超出当前画布（${canvasSize.width}×${canvasSize.height}）`,
                      sharedReadings > 0 && `${sharedReadings} 处共用读数`,
                      plan.counts.unrewrittenBindings > 0 && '副本沿用原变量',
                    ].filter(Boolean).join(' · ')}
                  </span>
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-bclone__toggle"
                    aria-expanded={rawWarningsExpanded}
                    onClick={() => setRawWarningsExpanded((prev) => !prev)}
                  >
                    <span>提示明细</span>
                    {rawWarningsExpanded ? <IconChevronUp size={12} /> : <IconChevronDown size={12} />}
                  </button>
                </div>
                {rawWarningsExpanded && (
                  <ul>
                    {warningIssues.map((issue, idx) => (
                      <li key={idx}>{issue.message}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {detailsExpanded && plan.copies.length > 0 && (
              <div className="hmi-bclone__table-wrap">
                <table className="hmi-bclone__table">
                  <thead>
                    <tr>
                      <th>序号</th>
                      <th>标题</th>
                      <th>变量前缀</th>
                      <th>网格</th>
                      <th>坐标</th>
                      <th>重绑</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {plan.copies.slice(0, 30).map((copy) => (
                      <tr
                        key={copy.copyIndex}
                        data-invalid={copy.errorCount > 0 || undefined}
                        data-selected={activeCopyIndex === copy.copyIndex || undefined}
                        onClick={() => setActiveCopyIndex(copy.copyIndex)}
                      >
                        <td>#{copy.seq}</td>
                        <td>{copy.titleSample}</td>
                        <td className="hmi-bclone__mono">{copy.tagPrefix || '—'}</td>
                        <td>R{copy.row + 1}, C{copy.col + 1}</td>
                        <td>{Math.round(copy.bounds.x)}, {Math.round(copy.bounds.y)}</td>
                        <td>{copy.rewrittenBindings}</td>
                        <td>
                          {copy.errorCount > 0 ? (
                            <span className="hmi-bclone__pill" data-tone="error">需修改 ({copy.errorCount})</span>
                          ) : copy.outOfBounds ? (
                            <span className="hmi-bclone__pill" data-tone="warn">越界</span>
                          ) : (
                            <span className="hmi-bclone__pill" data-tone="good">就绪</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {plan.copies.length > 30 && (
                  <p className="hmi-muted hmi-bclone__more">
                    仅展示前 30 组明细，共将生成 {plan.copies.length} 组副本。
                  </p>
                )}
              </div>
            )}
          </section>
        </div>

        <footer className="hmi-dialog__foot hmi-bclone__foot">
          <span className="hmi-muted">单步可撤销（Ctrl+Z），不自动保存</span>
          <div className="hmi-bclone__foot-ops">
            <button type="button" className="hmi-btn" onClick={onClose}>取消</button>
            <button
              type="button"
              className="hmi-btn hmi-btn--primary"
              disabled={!canApply}
              onClick={() => {
                if (canApply) onApply(effectiveOptions)
              }}
            >
              确认批量复制（{plan.copies.length} 组）
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
