import { Tooltip } from '../components/Tooltip'
import type {
  DiagnosticItem, ScreenEdge, ScreenNode, ScreenProposal, TagsProposal, TagDefinition,
} from '../contracts'
import { canApplyScreenProposal, canApplyTagsProposal } from '../contracts'
import { IconError, IconWarning } from '../app/icons'
import { formatAdsTypeDisplay } from '../tags/tagType'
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

type DiffKind = 'added' | 'modified' | 'removed'

interface DiffLine {
  id: string
  kind: DiffKind
  /** 只在提案自身数据能确定时展示（控件类型/位号、连线端点、点表名称/类型），绝不补造字段值。 */
  detail?: string
}

interface DiffGroup {
  title: string
  kind: DiffKind
  lines: readonly DiffLine[]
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

/** 节点自身可读的位号 / 文本；字段细节只来自提案返回的最终画面，不推测旧值。 */
function nodeDetail(node: ScreenNode | undefined): string | undefined {
  if (!node) return undefined
  const label = typeof node.props.label === 'string' ? node.props.label.trim() : ''
  const text = typeof node.props.text === 'string' ? node.props.text.trim() : ''
  return [node.widgetId, label || text].filter(Boolean).join(' · ') || undefined
}

function edgeDetail(edge: ScreenEdge | undefined): string | undefined {
  if (!edge) return undefined
  return `${edge.source.nodeId}.${edge.source.portId} → ${edge.target.nodeId}.${edge.target.portId} · ${edge.kind}`
}

function tagDetail(tag: TagDefinition | undefined): string | undefined {
  if (!tag) return undefined
  return [tag.name, formatAdsTypeDisplay(tag.dataType, tag.address?.ads?.rawType), tag.unit].filter(Boolean).join(' · ') || undefined
}

const KIND_LABEL: Readonly<Record<DiffKind, string>> = {
  added: '新增',
  modified: '修改',
  removed: '删除',
}

const KIND_SIGN: Readonly<Record<DiffKind, string>> = {
  added: '+',
  modified: '~',
  removed: '-',
}

function DiffLines({ lines }: { lines: readonly DiffLine[] }) {
  return (
    <ul className="hmi-ai-diff__lines">
      {lines.map((line) => (
        <li key={line.id} className="hmi-ai-diff__line" data-kind={line.kind}>
          <span className="hmi-ai-diff__sign" aria-label={KIND_LABEL[line.kind]}>{KIND_SIGN[line.kind]}</span>
          <code className="hmi-ai-diff__id">{line.id}</code>
          {line.detail
            ? <span className="hmi-ai-diff__detail">{line.detail}</span>
            : null}
        </li>
      ))}
    </ul>
  )
}

function IdGroup({ group }: { group: DiffGroup }) {
  if (group.lines.length === 0) return null
  return (
    <li className="hmi-ai-ids__group" data-kind={group.kind}>
      <span className="hmi-ai-ids__title">{group.title}（{group.lines.length}）</span>
      <DiffLines lines={group.lines} />
    </li>
  )
}

/**
 * 逐行变更明细：用原生 `<details>`/`<summary>` 折叠，默认展开以直接核对实际 ID。
 *
 * 每行只展示 Diff 数组里真实存在的节点/连线/点位 ID；类型由所属分组给出。
 * 不引入 JS 折叠状态：原生元素自带键盘与读屏器支持。
 */
function IdDetails({ groups }: { groups: readonly DiffGroup[] }) {
  const total = groups.reduce((sum, group) => sum + group.lines.length, 0)
  if (total === 0) return null
  return (
    <details className="hmi-ai-ids" open>
      <summary className="hmi-ai-ids__toggle">变更明细（{total} 项）</summary>
      <ul className="hmi-ai-ids__list">
        {groups.map((group) => <IdGroup key={group.title} group={group} />)}
      </ul>
    </details>
  )
}

function nodeLines(nodes: readonly string[], kind: DiffKind, screenNodes: readonly ScreenNode[]): DiffLine[] {
  return nodes.map((id) => ({
    id,
    kind,
    // 被删除的节点不在提案的最终画面里，只在能查到可信数据时展示细节。
    detail: kind === 'removed' ? undefined : nodeDetail(screenNodes.find((node) => node.id === id)),
  }))
}

function edgeLines(edges: readonly string[], kind: DiffKind, screenEdges: readonly ScreenEdge[]): DiffLine[] {
  return edges.map((id) => ({
    id,
    kind,
    detail: kind === 'removed' ? undefined : edgeDetail(screenEdges.find((edge) => edge.id === id)),
  }))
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
        groups={[
          {
            title: '新增节点', kind: 'added',
            lines: nodeLines(proposal.diff.addedNodes, 'added', proposal.screen.nodes),
          },
          {
            title: '修改节点', kind: 'modified',
            lines: nodeLines(proposal.diff.modifiedNodes, 'modified', proposal.screen.nodes),
          },
          { title: '删除节点', kind: 'removed', lines: nodeLines(proposal.diff.removedNodes, 'removed', []) },
          {
            title: '新增连线', kind: 'added',
            lines: edgeLines(proposal.diff.addedEdges, 'added', proposal.screen.edges),
          },
          {
            title: '修改连线', kind: 'modified',
            lines: edgeLines(proposal.diff.modifiedEdges, 'modified', proposal.screen.edges),
          },
          { title: '删除连线', kind: 'removed', lines: edgeLines(proposal.diff.removedEdges, 'removed', []) },
        ]}
      />

      <Diagnostics items={proposal.diagnostics} />

      <footer className="hmi-ai-card__foot">
        {appliedHint
          ? <span className="hmi-ai-card__applied" role="status">{appliedHint}</span>
          : disabledReason
            ? <span className="hmi-ai-card__blocked" role="status">{disabledReason}</span>
            : null}
        <Tooltip content={appliedHint ?? disabledReason ?? '应用 AI 画面提案到编辑草稿'}>
          <button
            type="button"
            className="hmi-btn hmi-btn--primary hmi-btn--tiny"
            disabled={!canApply || applied || pending || Boolean(stale)}
            onClick={() => onApply(proposal)}
          >
            {pending ? '准备画布…' : applied ? '已应用' : '应用到画布'}
          </button>
        </Tooltip>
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
  const tagLines = (ids: readonly string[], kind: DiffKind): DiffLine[] => ids.map((id) => ({
    id,
    kind,
    detail: kind === 'removed'
      ? undefined
      : tagDetail(proposal.tagsCatalog.tags.find((tag) => tag.id === id)),
  }))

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

      <DiffBadges noun="变量" counts={{
        added: proposal.diff.addedTags.length,
        modified: proposal.diff.modifiedTags.length,
        removed: proposal.diff.removedTags.length,
      }} />

      <IdDetails
        groups={[
          { title: '新增变量', kind: 'added', lines: tagLines(proposal.diff.addedTags, 'added') },
          { title: '修改变量', kind: 'modified', lines: tagLines(proposal.diff.modifiedTags, 'modified') },
          { title: '删除变量', kind: 'removed', lines: tagLines(proposal.diff.removedTags, 'removed') },
        ]}
      />

      <Diagnostics items={proposal.diagnostics} />

      <footer className="hmi-ai-card__foot">
        {appliedHint
          ? <span className="hmi-ai-card__applied" role="status">{appliedHint}</span>
          : disabledReason
            ? <span className="hmi-ai-card__blocked" role="status">{disabledReason}</span>
            : null}
        <Tooltip content={appliedHint ?? disabledReason ?? '核对版本后保存 AI 点表提案'}>
          <button
            type="button"
            className="hmi-btn hmi-btn--primary hmi-btn--tiny"
            disabled={!canApply || applied || pending || Boolean(stale)}
            onClick={() => onApply(proposal)}
          >
            {pending ? '写入中…' : applied ? '已应用' : '应用到点表'}
          </button>
        </Tooltip>
      </footer>
    </section>
  )
}
