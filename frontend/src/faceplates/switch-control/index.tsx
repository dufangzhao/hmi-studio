import { useEffect, useId, useRef, useState } from 'react'
import { Tooltip } from '../../components/Tooltip'
import type { CommandWriteResponse, FaceplateProps } from '../../contracts'
import { roleAllows } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { HmiApiError } from '../../services/apiClient'
import { useAuth } from '../../services/authStore'
import { useConnectionStatus } from '../../services/realtimeStore'
import { auditCodeLabel, auditResultLabel, roleLabel } from '../../panels/format'
import './faceplate.css'

type Action = 'close' | 'open'

interface Confirmation {
  action: Action
  tagId: string
  interlockTag: string | undefined
  nodeId: string
  nodeLabel: string
  screenId: string
  cmdCloseTag: string | undefined
  cmdOpenTag: string | undefined
  statusTag: string | undefined
}

interface Feedback {
  kind: 'success' | 'blocked' | 'error'
  message: string
  requestId?: string
  at: string
}

const actionText: Record<Action, string> = { close: '合闸', open: '分闸' }
const kindText: Record<string, string> = {
  'breaker-qf': '断路器 (QF)',
  'disconnector-qs': '隔离开关 (QS)',
  'contactor-km': '接触器 (KM)',
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString('en-GB', { hour12: false })
}

function changedTargetFeedback(): Feedback {
  return {
    kind: 'blocked',
    message: '节点绑定或位号已变更，已取消待确认指令，请重新核对',
    at: clock(Date.now()),
  }
}

/**
 * 工业安全两步确认弹窗。
 *
 * Step 1 选择合闸/分闸 → Step 2 明确二次确认 → 唯一受控接口 `writeCommand`。
 * 联锁生效、联锁数据不可用、通讯中断或只读时禁用下发。
 * 未登录或 `viewer` 无控制权时给出明确提示与「立即登录」入口，绝不静默禁用。
 * 操作被禁止或确认目标发生变更时撤回 Step 2。
 */
export default function SwitchControl({
  screenId, node, manifest, values, readonly, onClose, writeCommand,
}: FaceplateProps) {
  const [step, setStep] = useState<Confirmation | null>(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const disconnected = useConnectionStatus() !== 'connected'
  const auth = useAuth()

  // 服务端权威角色决定能否下发：未登录（401）或 `viewer`（403）一律不给操作入口。
  // `auth.ready === false` 表示 `/api/auth/me` 尚未返回，此时**不**提前锁死按钮：
  // 未知身份不等于无权，真正的拦截由后端 401/403 兜底并在下方明确回显。
  const canControl = roleAllows(auth.user?.role, 'operator')
  const authBlocked = auth.ready && !canControl
  const authHint = auth.user
    ? `当前账号「${auth.user.username}」为${roleLabel(auth.user.role)}，无权下发控制指令；请使用操作员及以上账号。`
    : '请登录操作员及以上账号后执行控制。'

  const nodeLabel = label(node)
  const { cmdClose, cmdOpen, interlock: interlockTag, status: statusTag } = node.tagBindings
  const status = values.status
  const reliable = status !== undefined && isQualityReliable(status.quality)
  const closed = reliable ? status.value === true : undefined
  const interlockBound = interlockTag !== undefined
  const interlockActive = isInterlockActive(values.interlock, interlockBound)
  const blocked = disconnected || interlockActive || readonly || authBlocked
  const warning = disconnected
    ? '实时通讯已断开，禁止远程操作'
    : interlockActive ? warningTitle(interlockBound, values.interlock) : undefined
  const confirmationChanged = step !== null && (
    step.screenId !== screenId || step.nodeId !== node.id || step.nodeLabel !== nodeLabel ||
    step.cmdCloseTag !== cmdClose || step.cmdOpenTag !== cmdOpen ||
    step.interlockTag !== interlockTag || step.statusTag !== statusTag
  )

  useEffect(() => {
    if (!step) return
    if (confirmationChanged) setFeedback(changedTargetFeedback())
    if (confirmationChanged || blocked) setStep(null)
  }, [step, confirmationChanged, blocked])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  function startConfirmation(action: Action, tagId: string | undefined) {
    if (blocked || pending || tagId === undefined) return
    setStep({
      action, tagId, interlockTag, nodeId: node.id, nodeLabel, screenId,
      cmdCloseTag: cmdClose, cmdOpenTag: cmdOpen, statusTag,
    })
  }

  async function submit() {
    if (!step || pending) return
    const actionSlot = step.action === 'close' ? 'cmdClose' : 'cmdOpen'
    if (confirmationChanged ||
      node.tagBindings[actionSlot] !== step.tagId || node.tagBindings.interlock !== step.interlockTag) {
      setStep(null)
      setFeedback(changedTargetFeedback())
      return
    }
    if (blocked) return
    setPending(true)
    try {
      const response = await writeCommand({
        tagId: step.tagId,
        value: true,
        confirmed: true,
        screenId: step.screenId,
        nodeId: step.nodeId,
        interlockTag: step.interlockTag,
      })
      setFeedback(describe(response, step.action))
      if (response.ok) setStep(null)
    } catch (error) {
      const failure = describeFailure(error)
      setFeedback({
        kind: 'error',
        message: failure.message,
        requestId: failure.requestId,
        at: clock(Date.now()),
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      className="hmi-faceplate-backdrop" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div
        className="hmi-faceplate" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        ref={dialog}
      >
        <header className="hmi-faceplate-header">
          <div className="hmi-faceplate-title">
            <span className="hmi-faceplate-tag" id={titleId}>{nodeLabel}</span>
            <span className="hmi-faceplate-kind">{kindText[manifest.id] ?? manifest.name}</span>
          </div>
          <button type="button" className="hmi-faceplate-close" aria-label="关闭" onClick={onClose}>×</button>
        </header>

        <div className="hmi-faceplate-status">
          <span className="hmi-faceplate-pill" data-state={closed === undefined ? 'unknown' : closed ? 'closed' : 'open'}>
            {closed === undefined ? '? 状态未知' : closed ? '● 已合闸' : '○ 已分闸'}
          </span>
          <span className="hmi-faceplate-quality" data-quality={status?.quality ?? 'bad'}>
            {status?.quality ?? 'unbound'}
          </span>
          <span className="hmi-faceplate-tagid" title={statusTag}>
            {statusTag ?? 'status: —'}
          </span>
        </div>

        <div className="hmi-faceplate-body">
          {authBlocked && !readonly
            ? (
              <div className="hmi-faceplate-warning hmi-faceplate-warning--auth" role="alert">
                <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
                  <rect x="4.5" y="8" width="9" height="6.5" rx="1" fill="none" stroke="currentColor" strokeWidth={1.6} />
                  <path d="M6.8 8V6.2a2.2 2.2 0 0 1 4.4 0V8" fill="none" stroke="currentColor" strokeWidth={1.6} />
                </svg>
                <div>
                  <strong>{authHint}</strong>
                  <button
                    type="button" className="hmi-btn hmi-btn--tiny hmi-faceplate-login"
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent('hmi:request-login', { detail: { hint: authHint } }))
                    }}
                  >
                    立即登录
                  </button>
                </div>
              </div>
            )
            : null}

          {warning && <div className="hmi-faceplate-warning" role="alert">
            <svg width={18} height={18} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
              <circle cx={9} cy={9} r={7.5} fill="none" stroke="currentColor" strokeWidth={1.6} />
              <line x1={3.7} y1={14.3} x2={14.3} y2={3.7} stroke="currentColor" strokeWidth={1.6} />
            </svg>
            <div>
              <strong>{warning}</strong>
              {interlockBound && <span>interlock: {interlockTag}</span>}
            </div>
          </div>}

          {readonly
            ? <p className="hmi-faceplate-note">当前为只读模式，仅可查看状态。</p>
            : authBlocked
              ? <p className="hmi-faceplate-note">控制指令已锁定：登录操作员及以上账号后自动解锁。</p>
              : step === null
                ? <div className="hmi-faceplate-actions">
                    <ActionButton
                      tone="close" label="合闸" disabled={blocked || pending || cmdClose === undefined}
                      title={disabledReason(warning, cmdClose, '合闸')}
                      onClick={() => startConfirmation('close', cmdClose)}
                    />
                    <ActionButton
                      tone="open" label="分闸" disabled={blocked || pending || cmdOpen === undefined}
                      title={disabledReason(warning, cmdOpen, '分闸')}
                      onClick={() => startConfirmation('open', cmdOpen)}
                    />
                  </div>
                : <div className="hmi-faceplate-confirm">
                    <p>
                      请二次确认：对 <b>[{step.nodeLabel}]</b> 下发【{actionText[step.action]}】控制指令？
                    </p>
                    <p>目标写点位 <code>{step.tagId}</code></p>
                    <div className="hmi-faceplate-actions">
                      <button
                        type="button" className="hmi-faceplate-button hmi-faceplate-submit"
                        data-tone={step.action} disabled={blocked || confirmationChanged || pending} onClick={() => void submit()}
                      >
                        {pending ? '指令下发中…' : `确认执行${actionText[step.action]}`}
                      </button>
                      <button
                        type="button" className="hmi-faceplate-button" disabled={pending}
                        onClick={() => setStep(null)}
                      >
                        取消
                      </button>
                    </div>
                  </div>}

          {feedback && <div className="hmi-faceplate-result" data-kind={feedback.kind} role="status">
            {feedback.message}
            {feedback.requestId && <> · <code>{feedback.requestId}</code></>}
            <br />
            <code>{feedback.at}</code>
          </div>}
        </div>
      </div>
    </div>
  )
}

function ActionButton({ tone, label: text, disabled, title, onClick }: {
  tone: Action
  label: string
  disabled: boolean
  title: string
  onClick: () => void
}) {
  return <Tooltip content={title}>
    <button
      type="button" className="hmi-faceplate-button" data-tone={tone}
      disabled={disabled} aria-description={title} onClick={onClick}
    >
      {text}
    </button>
  </Tooltip>
}

function label(node: FaceplateProps['node']): string {
  const value = node.props.label
  return typeof value === 'string' && value ? value : node.id
}

function disabledReason(warning: string | undefined, tagId: string | undefined, action: string): string {
  if (warning) return warning
  if (tagId === undefined) return `未绑定${action}写点位`
  return `下发${action}指令`
}

function warningTitle(interlockBound: boolean, interlock: FaceplateProps['values'][string]): string {
  if (!interlockBound) return '联锁点未绑定，禁止远程操作'
  if (interlock?.value === true && isQualityReliable(interlock.quality)) return '联锁生效：禁止并网'
  return '联锁点通讯异常，禁止远程操作'
}

function describe(response: CommandWriteResponse, action: Action): Feedback {
  const at = clock(Date.now())
  if (response.ok) {
    return { kind: 'success', message: `${actionText[action]}指令已下发`, requestId: response.requestId, at }
  }
  const detail = response.message ? `：${response.message}` : ''
  // 统一「中文主文案（中文码名 · 原始码）」：原始码与后端 message 只作诊断后缀，
  // 主文案不得直接拼接英文原因。
  const diagnostic = response.code
    ? `${auditCodeLabel(response.code)} · ${response.code}`
    : `${auditResultLabel(response.result)} · ${response.result}`
  // `rejected_auth`：未登录（AUTH_REQUIRED）或角色不足（FORBIDDEN），文案必须让操作员一眼看懂该做什么。
  if (response.result === 'rejected_auth') {
    return {
      kind: 'blocked',
      message: response.code === 'AUTH_REQUIRED'
        ? `未登录：请先登录操作员及以上账号后再下发控制指令（${diagnostic}）${detail}`
        : `无权下发控制指令：当前账号角色不足（${diagnostic}），需要操作员及以上${detail}`,
      requestId: response.requestId,
      at,
    }
  }
  if (response.result === 'blocked_interlock') {
    return {
      kind: 'blocked',
      message: `操作被后端联锁拦截（${diagnostic}）${detail}`,
      requestId: response.requestId,
      at,
    }
  }
  if (response.result === 'rejected_stale_binding') {
    return {
      kind: 'blocked',
      message: `节点绑定已过期，请刷新画面后重试（${diagnostic}）${detail}`,
      requestId: response.requestId,
      at,
    }
  }
  return {
    kind: 'error',
    message: `指令下发失败（${diagnostic}）${detail}`,
    requestId: response.requestId,
    at,
  }
}

/** HTTP 401/403 需要明确区分「未登录」与「角色不足」，不能只报数字。 */
function describeHttpFailure(status: number): string {
  if (status === 401) return '未登录：请先登录操作员及以上账号后再下发控制指令（401）'
  if (status === 403) return '无权下发控制指令：当前账号角色不足，需要操作员及以上（403）'
  if (status === 409) return '指令被后端联锁或绑定校验拦截（409）'
  return `后端请求失败（HTTP ${status}）`
}

/**
 * 失败反馈统一「中文主文案 + 原始诊断」。
 *
 * 网络/未知异常（如 `TypeError('Failed to fetch')`）不得把英文原文当主文案；
 * `HmiApiError` 若响应体带 `code`/`requestId`，保留中文化码名、原码与请求号。
 */
function describeFailure(error: unknown): { message: string; requestId?: string } {
  if (error instanceof HmiApiError) {
    const code = error.code
    const requestId = requestIdOf(error.detail)
    const diagnostic = code ? `（${auditCodeLabel(code)} · ${code}）` : ''
    return { message: `${describeHttpFailure(error.status)}${diagnostic}`, requestId }
  }
  const raw = error instanceof Error ? error.message : String(error)
  return { message: `指令下发失败：网络或服务异常（诊断：${raw}）` }
}

function requestIdOf(detail: unknown): string | undefined {
  const value = (detail as { requestId?: unknown } | undefined)?.requestId
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
