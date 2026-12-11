import type { DiagnosticItem, ScreenProposal, TagsProposal } from '../contracts'
import { canApplyScreenProposal, canApplyTagsProposal } from '../contracts'
import { IconError, IconWarning } from '../app/icons'
import './ai.css'

export interface ScreenProposalCardProps {
  proposal: ScreenProposal
  /** 当前活动画面 ID：与提案 `screenId` 不一致时硬禁用应用（跨屏提案）。 */
  activeScreenId: string | null
  /** 是否已应用到草稿（等待用户确认保存）。 */
  applied?: boolean
  /** 正在切换编辑态 / 等待画布就绪。 */
  pending?: boolean
  stale?: string
  onApply: (proposal: ScreenProposal) => void
}

export interface TagsProposalCardProps {
  proposal: TagsProposal
  applied?: boolean
  pending?: boolean
  stale?: string
  onApply: (proposal: TagsProposal) => void
}

interface DiffCounts {
  added: number
  modified: number
  removed: number
}

function diagnosticTone(severity: string): 'error' | 'warn' {
  return severity === 'error' ? 'error' : 'warn'
}

/** 诊断清单：区分 `error` 与 `warn`，全部走普通文本节点，绝不注入 HTML。 */
function Diagnostics({ items }: { items: readonly DiagnosticItem[] }) {
  if (items.length === 0) return null
  return (
    <ul className="hmi-ai-diag" aria-label="校验诊断">
      {items.map((item, index) => (
        <li key={`${item.code}-${item.path}-${index}`} className="hmi-ai-diag__row" data-tone={diagnosticTone(item.severity)}>
          <span className="hmi-ai-diag__icon" aria-hidden="true">
            {item.severity === 'error' ? <IconError size={11} /> : <IconWarning size={11} />}
          </span>
          <span className="hmi-ai-diag__code">{item.code}</span>
          <span className="hmi-ai-diag__text">{item.message}</span>
          {item.path ? <span className="hmi-ai-diag__path">{item.path}</span> : null}
        </li>
      ))}
    </ul>
  )
}

function DiffBadges({ counts, noun }: { counts: DiffCounts; noun: string }) {
  return (
    <div className="hmi-ai-diff" aria-label={`${noun}差异统计`}>
      <span className="hmi-ai-diff__pill" data-kind="added">+{counts.added} 新增</span>
      <span className="hmi-ai-diff__pill" data-kind="modified">~{counts.modified} 修改</span>
      <span className="hmi-ai-diff__pill" data-kind="removed">-{counts.removed} 删除</span>
    </div>
  )
}

interface IdListProps {
  title: string
  kind: 'added' | 'modified' | 'removed'
  ids: readonly string[]
}

function IdList({ title, kind, ids }: IdListProps) {
  if (ids.length === 0) return null
  return (
    <li className="hmi-ai-ids__group" data-kind={kind}>
      <span className="hmi-ai-ids__title">{title}（{ids.length}）</span>
      <span className="hmi-ai-ids__values">
        {ids.map((id, index) => (
          <span key={`${id}-${index}`} className="hmi-ai-ids__id">{id}</span>
        ))}
      </span>
    </li>
  )
}

/**
 * 变更明细：用原生 `<details>`/`<summary>` 折叠。
 *
 * 不引入 JS 折叠状态：原生元素自带键盘与读屏器支持，且明细始终在 DOM 中
 * （由浏览器负责隐藏），便于审计与测试核对提案范围。
 */
function IdDetails({ counts, groups }: { counts: DiffCounts; groups: IdListProps[] }) {
  const total = counts.added + counts.modified + counts.removed
  if (total === 0) return null
  return (
    <details className="hmi-ai-ids">
      <summary className="hmi-ai-ids__toggle">变更明细（{total} 项）</summary>
      <ul className="hmi-ai-ids__list">
        {groups.map((group) => <IdList key={group.kind + group.title} {...group} />)}
      </ul>
    </details>
  )
}

const APPLIED_HINT: Readonly<Record<'screen' | 'tags', string>> = {
  screen: '已应用到草稿（可 Ctrl+Z 撤销，满意后点击保存）',
  tags: '已应用到点表（已落盘并热重载）',
}

/**
 * 画面提案卡片。
 *
 * 硬禁用规则（三者任一即禁用，并给出明确原因）：
 * 1. `proposal.valid === false`；
 * 2. 诊断中存在 `error`；
 * 3. `proposal.screenId !== activeScreenId`（跨屏提案不能套用到当前画布）。
 */
export function ProposalDiffCard({
  proposal, activeScreenId, applied, pending, stale, onApply,
}: ScreenProposalCardProps) {
  const errorCount = proposal.diagnostics.filter((item) => item.severity === 'error').length
  const warnCount = proposal.diagnostics.length - errorCount
  const crossScreen = Boolean(activeScreenId) && proposal.screenId !== activeScreenId
  const canApply = canApplyScreenProposal(proposal, activeScreenId)
  const disabledReason = (() => {
    if (crossScreen) {
      return `提案针对画面「${proposal.screenId}」，当前画面为「${activeScreenId}」，跨屏提案无法应用。`
    }
    if (errorCount > 0) return `存在 ${errorCount} 项校验错误，必须清零后才能应用。`
    if (!proposal.valid) return '后端校验未通过，不能应用到画布。'
    if (!activeScreenId) return '当前没有可应用的画面。'
    return stale
  })()
  const appliedHint = applied ? APPLIED_HINT.screen : null

  return (
    <section className="hmi-ai-card" data-kind="screen" aria-label="画面提案">
      <header className="hmi-ai-card__head">
        <span className="hmi-ai-card__tag">画面提案</span>
        <span className="hmi-ai-card__screen">{proposal.screenId}</span>
        <span
          className="hmi-badge hmi-badge--micro"
          data-tone={canApply ? 'good' : 'bad'}
        >
          {errorCount > 0 ? `${errorCount} error` : proposal.valid ? '0 error' : '校验未通过'}
        </span>
        {warnCount > 0 ? <span className="hmi-badge hmi-badge--micro">{warnCount} warn</span> : null}
      </header>

      <p className="hmi-ai-card__summary">{proposal.summary}</p>

      <DiffBadges noun="节点" counts={{
        added: proposal.diff.addedNodes.length,
        modified: proposal.diff.modifiedNodes.length,
        removed: proposal.diff.removedNodes.length,
      }} />
      <DiffBadges noun="连线" counts={{
        added: proposal.diff.addedEdges.length,
        modified: proposal.diff.modifiedEdges.length,
        removed: proposal.diff.removedEdges.length,
      }} />

      <IdDetails
        counts={{
          added: proposal.diff.addedNodes.length + proposal.diff.addedEdges.length,
          modified: proposal.diff.modifiedNodes.length + proposal.diff.modifiedEdges.length,
          removed: proposal.diff.removedNodes.length + proposal.diff.removedEdges.length,
        }}
        groups={[
          { title: '新增节点', kind: 'added', ids: proposal.diff.addedNodes },
          { title: '修改节点', kind: 'modified', ids: proposal.diff.modifiedNodes },
          { title: '删除节点', kind: 'removed', ids: proposal.diff.removedNodes },
          { title: '新增连线', kind: 'added', ids: proposal.diff.addedEdges },
          { title: '修改连线', kind: 'modified', ids: proposal.diff.modifiedEdges },
          { title: '删除连线', kind: 'removed', ids: proposal.diff.removedEdges },
        ]}
      />

      <Diagnostics items={proposal.diagnostics} />

      <footer className="hmi-ai-card__foot">
        {appliedHint
          ? <span className="hmi-ai-card__applied" role="status">{appliedHint}</span>
          : disabledReason
            ? <span className="hmi-ai-card__blocked" role="status">{disabledReason}</span>
            : null}
        <button
          type="button"
          className="hmi-btn hmi-btn--primary hmi-btn--tiny"
          disabled={!canApply || applied || pending || Boolean(stale)}
          title={appliedHint ?? disabledReason ?? '应用 AI 画面提案到编辑草稿'}
          onClick={() => onApply(proposal)}
        >
          {pending ? '准备画布…' : applied ? '已应用' : '应用到画布'}
        </button>
      </footer>
    </section>
  )
}

/**
 * 点表提案卡片：`valid && 0 error` 时解锁「应用到点表」。
 *
 * 应用走 `PUT /api/tags` + `If-Match` 乐观锁；`409` 冲突由调用方以 toast 呈现。
 */
export function TagsProposalDiffCard({ proposal, applied, pending, stale, onApply }: TagsProposalCardProps) {
  const errorCount = proposal.diagnostics.filter((item) => item.severity === 'error').length
  const warnCount = proposal.diagnostics.length - errorCount
  const canApply = canApplyTagsProposal(proposal)
  const disabledReason = (() => {
    if (errorCount > 0) return `存在 ${errorCount} 项校验错误，必须清零后才能写入点表。`
    if (!proposal.valid) return '后端校验未通过，不能写入点表。'
    return stale
  })()
  const appliedHint = applied ? APPLIED_HINT.tags : null

  return (
    <section className="hmi-ai-card" data-kind="tags" aria-label="点表提案">
      <header className="hmi-ai-card__head">
        <span className="hmi-ai-card__tag">点表提案</span>
        <span
          className="hmi-badge hmi-badge--micro"
          data-tone={canApply ? 'good' : 'bad'}
        >
          {errorCount > 0 ? `${errorCount} error` : proposal.valid ? '0 error' : '校验未通过'}
        </span>
        {warnCount > 0 ? <span className="hmi-badge hmi-badge--micro">{warnCount} warn</span> : null}
      </header>

      <p className="hmi-ai-card__summary">{proposal.summary}</p>

      <DiffBadges noun="点位" counts={{
        added: proposal.diff.addedTags.length,
        modified: proposal.diff.modifiedTags.length,
        removed: proposal.diff.removedTags.length,
      }} />

      <IdDetails
        counts={{
          added: proposal.diff.addedTags.length,
          modified: proposal.diff.modifiedTags.length,
          removed: proposal.diff.removedTags.length,
        }}
        groups={[
          { title: '新增点位', kind: 'added', ids: proposal.diff.addedTags },
          { title: '修改点位', kind: 'modified', ids: proposal.diff.modifiedTags },
          { title: '删除点位', kind: 'removed', ids: proposal.diff.removedTags },
        ]}
      />

      <Diagnostics items={proposal.diagnostics} />

      <footer className="hmi-ai-card__foot">
        {appliedHint
          ? <span className="hmi-ai-card__applied" role="status">{appliedHint}</span>
          : disabledReason
            ? <span className="hmi-ai-card__blocked" role="status">{disabledReason}</span>
            : null}
        <button
          type="button"
          className="hmi-btn hmi-btn--primary hmi-btn--tiny"
          disabled={!canApply || applied || pending || Boolean(stale)}
          title={appliedHint ?? disabledReason ?? '应用 AI 点表提案（带 ETag 乐观锁落盘）'}
          onClick={() => onApply(proposal)}
        >
          {pending ? '写入中…' : applied ? '已应用' : '应用到点表'}
        </button>
      </footer>
    </section>
  )
}
