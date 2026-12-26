import { operationRestriction } from '../../core/operationMode'
import { useEffect, useId, useRef, useState } from 'react'
import { isOpenSelectTarget } from '../../components/selectInteraction'
import { Tooltip } from '../../components/Tooltip'
import type { CommandWriteResponse, FaceplateProps } from '../../contracts'
import { roleAllows } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { HmiApiError } from '../../services/apiClient'
import { useAuth } from '../../services/authStore'
import { useConnectionStatus } from '../../services/realtimeStore'
import { ControlConditions, useControlChecks } from '../ControlConditions'
import { positionReceipt, switchContext, SwitchPositionNotice, type PositionReceipt } from '../SwitchPositionNotice'
import { auditCodeLabel, auditResultLabel, roleLabel } from '../../panels/format'
import './faceplate.css'

type Action = 'close' | 'open'

interface Confirmation {
  action: Action
  tagId: string
  value: boolean
  interlockTag: string | undefined
  nodeId: string
  nodeLabel: string
  screenId: string
  cmdCloseTag: string | undefined
  cmdOpenTag: string | undefined
  statusTag: string | undefined
  /** 进入二次确认时冻结的版本、画面修订与身份快照。 */
  frozenTagsEtag: string | null
  frozenScreenRevision: number | null
  frozenAuthKey: string
  /** 本次待确认操作的幂等编号：取消或请求彻底结束后重新生成。 */
  clientCommandId: string
}

interface SwitchControlProps extends FaceplateProps {
  requireVersionContext?: boolean
}

interface Feedback {
  position?: PositionReceipt
  kind: 'success' | 'blocked' | 'error' | 'state_unknown'
  message: string
  requestId?: string
  at: string
}

const actionText: Record<Action, string> = { close: '合闸', open: '分闸' }
const STATE_UNKNOWN_MSG = '指令已发出但状态未知，请现场或待下一轮只读采样确认，切勿盲目重试'
const CONFIRM_CONTEXT_CHANGED_MSG = '点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对'
const CONFIG_NOT_READY_MSG = '点表版本或画面修订尚未就绪，等待配置就绪后再下发'
const DUPLICATE_COMMAND_ID_MSG = '该指令请求已提交过，系统已拦截重复下发，请关闭确认后重新核对实时状态再操作。'
const WRITE_POLICY_REQUIRED_MSG = '该测点未满足真机写入条件（需设为读写或只写，数值须设写入上下限，Modbus 须配对应写功能码），当前保持只读保护。'
const WRITE_LIMIT_EXCEEDED_MSG = '输入数值超出该测点允许的安全写入范围（writeLimits）。'

function specificWriteCodeMessage(code: string | null | undefined): string | undefined {
  if (code === 'DUPLICATE_COMMAND_ID') return DUPLICATE_COMMAND_ID_MSG
  if (code === 'WRITE_POLICY_REQUIRED') return WRITE_POLICY_REQUIRED_MSG
  if (code === 'WRITE_LIMIT_EXCEEDED') return WRITE_LIMIT_EXCEEDED_MSG
  return undefined
}

function isTerminalWriteCode(code: string | null | undefined): boolean {
  return specificWriteCodeMessage(code) !== undefined
}

function newClientCommandId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string' && uuid.length > 0) return uuid
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function detailCodeOf(error: HmiApiError): string | undefined {
  const detail = error.detail as { code?: unknown } | undefined
  return error.code ?? (typeof detail?.code === 'string' ? detail.code : undefined)
}
const kindText: Record<string, string> = {
  'breaker-qf': '断路器 (QF)',
  'disconnector-qs': '隔离开关 (QS)',
  'contactor-km': '接触器 (KM)',
  'load-switch-ql': '负荷开关 (QL)',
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

function contextChangedFeedback(): Feedback {
  return { kind: 'blocked', message: CONFIRM_CONTEXT_CHANGED_MSG, at: clock(Date.now()) }
}

function configNotReadyFeedback(): Feedback {
  return { kind: 'blocked', message: CONFIG_NOT_READY_MSG, at: clock(Date.now()) }
}

function authKeyOf(auth: ReturnType<typeof useAuth>): string {
  return `${auth.user?.username ?? ''}:${auth.user?.role ?? ''}:${auth.ready}:${auth.sessionVersion}:${auth.sessionExpired}`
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
  screenId, node, manifest, values, controlCatalog, readonly: pageReadonly, reloading = false, requireVersionContext = false,
  expectedTagsEtag, expectedScreenRevision,
  onClose, writeCommand,
}: SwitchControlProps) {
  const [step, setStep] = useState<Confirmation | null>(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const submitting = useRef(false)
  const titleId = useId()
  const disconnected = useConnectionStatus() !== 'connected'
  const restriction = operationRestriction(node)
  const readonly = pageReadonly || !!restriction
  const auth = useAuth()
  const authKey = authKeyOf(auth)
  const authPending = !auth.ready
  const canControl = auth.authenticated && !auth.sessionExpired && roleAllows(auth.user?.role, 'operator')
  // 身份未就绪与无权限均保守阻断；身份就绪且有角色时再展示无权引导。
  const authBlocked = authPending || !canControl
  const authHint = auth.user
    ? `当前账号「${auth.user.username}」为${roleLabel(auth.user.role)}，无权下发控制指令；请使用操作员及以上账号。`
    : '请登录操作员及以上账号后执行控制。'

  const hasTagsEtag = typeof expectedTagsEtag === 'string' && expectedTagsEtag.length > 0
  const hasScreenRevision = typeof expectedScreenRevision === 'number' && Number.isFinite(expectedScreenRevision)
  const versionContextMissing = requireVersionContext && (!hasTagsEtag || !hasScreenRevision)

  const nodeLabel = label(node)
  const context = switchContext(screenId, node, authKey, expectedTagsEtag, expectedScreenRevision)
  const { cmdClose, cmdOpen, interlock: interlockTag, status: statusTag } = node.tagBindings
  // 同一个布尔点同时绑定合闸与分闸时按单点位语义：合闸写 true、分闸写 false；双点位保持各自写 true。
  const singleCoil = cmdClose !== undefined && cmdOpen !== undefined && cmdClose === cmdOpen
  const status = values.status
  // 只有质量可信且取值严格为布尔量才允许判为已合闸/已分闸；null 或非布尔一律未知。
  const reliable = status !== undefined && isQualityReliable(status.quality) && typeof status.value === 'boolean'
  const closed = reliable ? (status.value as boolean) : undefined
  const interlockBound = interlockTag !== undefined
  const interlockActive = isInterlockActive(values.interlock, interlockBound)
  const policy = useControlChecks(node.tagBindings, controlCatalog, auth.user?.role)
  const closeReason = policy.cmdClose?.reason
  const openReason = policy.cmdOpen?.reason
  const actionBlocked = step?.action === 'close' ? !!closeReason : step?.action === 'open' && !!openReason
  const blocked = disconnected || reloading || interlockActive || readonly || authBlocked || versionContextMissing || actionBlocked
  const warning = reloading
    ? '画面正在热重载，暂不可下发'
    : versionContextMissing
      ? CONFIG_NOT_READY_MSG
      : disconnected
        ? '实时通讯已断开，禁止远程操作'
        : interlockActive
          ? warningTitle(interlockBound, values.interlock, node.props.interlockText)
          : authPending
            ? '正在校验身份，暂不可下发'
            : undefined
  const confirmationChanged = step !== null && (
    step.screenId !== screenId || step.nodeId !== node.id || step.nodeLabel !== nodeLabel ||
    step.cmdCloseTag !== cmdClose || step.cmdOpenTag !== cmdOpen ||
    step.interlockTag !== interlockTag || step.statusTag !== statusTag
  )
  const confirmationContextChanged = step !== null && (
    (expectedTagsEtag ?? null) !== step.frozenTagsEtag ||
    (expectedScreenRevision ?? null) !== step.frozenScreenRevision ||
    authKey !== step.frozenAuthKey ||
    authPending || reloading || readonly || disconnected
  )

  /**
   * 提交瞬间的复核必须读取「最近一次渲染」的条件：事件可能由旧按钮引用派发，
   * 闭包里的状态可能已经过期。只缓存校验状态，不参与渲染结果。
   */
  const latestRef = useRef({
    step,
    blocked, reloading, authReady: auth.ready, versionContextMissing,
    confirmationContextChanged, confirmationChanged,
    node, cmdCloseTag: cmdClose, cmdOpenTag: cmdOpen, interlockTag, nodeLabel,
    screenId, authKey, expectedTagsEtag, expectedScreenRevision,
  })
  latestRef.current = {
    step,
    blocked, reloading, authReady: auth.ready, versionContextMissing,
    confirmationContextChanged, confirmationChanged,
    node, cmdCloseTag: cmdClose, cmdOpenTag: cmdOpen, interlockTag, nodeLabel,
    screenId, authKey, expectedTagsEtag, expectedScreenRevision,
  }

  useEffect(() => {
    if (!step) return
    if (confirmationContextChanged) {
      setFeedback(contextChangedFeedback())
      setStep(null)
      return
    }
    if (confirmationChanged) setFeedback(changedTargetFeedback())
    if (confirmationChanged || blocked) setStep(null)
  }, [step, confirmationContextChanged, confirmationChanged, blocked])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (isOpenSelectTarget(event.target)) return
      if (typeof document !== 'undefined') {
        const self = dialog.current
        if (self) {
          const modals = Array.from(document.querySelectorAll(
            'dialog[open], [role="alertdialog"][aria-modal="true"], [role="dialog"][aria-modal="true"]',
          ))
          // 若开关面板之上已弹出登录框/确认框/趋势图等顶层模态窗，让最上层先关。
          if (modals.some((el) => el !== self && !self.contains(el) && !el.classList.contains('hmi-popup-dialog'))) return
        }
      }
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  function startConfirmation(action: Action, tagId: string | undefined) {
    if (action === 'close' ? closeReason : openReason) return
    if (blocked || pending || submitting.current || tagId === undefined) return
    setFeedback(null)
    const value = action === 'open' && singleCoil ? false : true
    setStep({
      action, tagId, value, interlockTag, nodeId: node.id, nodeLabel, screenId,
      cmdCloseTag: cmdClose, cmdOpenTag: cmdOpen, statusTag,
      frozenTagsEtag: expectedTagsEtag ?? null,
      frozenScreenRevision: expectedScreenRevision ?? null,
      frozenAuthKey: authKey,
      clientCommandId: newClientCommandId(),
    })
  }

  async function submit() {
    if (!step || pending || submitting.current) return
    const current = latestRef.current
    if (current.step !== step) return
    if (current.confirmationContextChanged || current.versionContextMissing) {
      setStep(null)
      setFeedback(current.versionContextMissing ? configNotReadyFeedback() : contextChangedFeedback())
      return
    }
    if (current.blocked || current.reloading || !current.authReady) {
      setStep(null)
      return
    }
    const actionSlot = step.action === 'close' ? 'cmdClose' : 'cmdOpen'
    if (current.confirmationChanged ||
      current.node.tagBindings[actionSlot] !== step.tagId ||
      current.node.tagBindings.interlock !== step.interlockTag) {
      setStep(null)
      setFeedback(changedTargetFeedback())
      return
    }
    submitting.current = true
    setPending(true)
    try {
      const response = await writeCommand({
        tagId: step.tagId,
        value: step.value,
        confirmed: true,
        screenId: step.screenId,
        nodeId: step.nodeId,
        interlockTag: step.interlockTag,
        // 只提交进入确认时冻结的版本与幂等编号，绝不读取更新后的新版本。
        clientCommandId: step.clientCommandId,
        ...(step.frozenTagsEtag !== null ? { expectedTagsEtag: step.frozenTagsEtag } : {}),
        ...(step.frozenScreenRevision !== null ? { expectedScreenRevision: step.frozenScreenRevision } : {}),
      })
      const outcome = describe(response, step.action)
      if (response.ok) outcome.position = positionReceipt(context, node, step.action === 'close', status, response)
      setFeedback(outcome)
      if (response.ok || outcome.kind === 'state_unknown' || isTerminalWriteCode(response.code) ||
        response.result === 'blocked_interlock' || response.result === 'rejected_auth' ||
        response.result === 'rejected_stale_binding') setStep(null)
    } catch (error) {
      const failure = describeFailure(error)
      setFeedback({
        kind: failure.kind,
        message: failure.message,
        requestId: failure.requestId,
        at: clock(Date.now()),
      })
      if (failure.clearStep || error instanceof HmiApiError && [401, 403, 409].includes(error.status)) setStep(null)
    } finally {
      submitting.current = false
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
            <span className="hmi-faceplate-kind">{(node.equipmentId && controlCatalog?.equipmentNames?.get(node.equipmentId)) || (kindText[manifest.id] ?? manifest.name)}</span>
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
          {auth.ready && !canControl && !readonly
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

          {!restriction && <ControlConditions policy={policy} />}
          {readonly
            ? <p className="hmi-faceplate-note">{restriction ?? '当前为只读模式，仅可查看状态。'}</p>
            : auth.ready && !canControl
              ? <p className="hmi-faceplate-note">控制指令已锁定：登录操作员及以上账号后自动解锁。</p>
              : step === null
                ? <div className="hmi-faceplate-actions">
                    <ActionButton
                      tone="close" label="合闸" disabled={blocked || pending || !!closeReason || cmdClose === undefined}
                      title={disabledReason(warning ?? closeReason, cmdClose, '合闸')}
                      onClick={() => startConfirmation('close', cmdClose)}
                    />
                    <ActionButton
                      tone="open" label="分闸" disabled={blocked || pending || !!openReason || cmdOpen === undefined}
                      title={disabledReason(warning ?? openReason, cmdOpen, '分闸')}
                      onClick={() => startConfirmation('open', cmdOpen)}
                    />
                  </div>
                : <div className="hmi-faceplate-confirm">
                    <p>
                      请二次确认：对 <b>[{step.nodeLabel}]</b> 下发【{actionText[step.action]}】控制指令？
                    </p>
                    <p>目标写点位 <code>{step.tagId}</code> · 写入值 <b>{String(step.value)}</b></p>
                    <div className="hmi-faceplate-actions">
                      <button
                        type="button" className="hmi-faceplate-button hmi-faceplate-submit"
                        data-tone={step.action}
                        disabled={blocked || confirmationChanged || confirmationContextChanged || pending}
                        onClick={() => void submit()}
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

          {feedback && (!feedback.position || (feedback.position.context === context && !disconnected && !reloading && !readonly)) && (
            <div
              className="hmi-faceplate-result"
              data-kind={feedback.position ? 'position' : feedback.kind}
              role={feedback.kind === 'state_unknown' ? 'alert' : 'status'}
            >
              {feedback.message}
              {feedback.position && <SwitchPositionNotice key={feedback.requestId} receipt={feedback.position} sample={status} />}
              {feedback.requestId && <> · <code>{feedback.requestId}</code></>}
              <br />
              <code>{feedback.at}</code>
            </div>
          )}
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

function warningTitle(interlockBound: boolean, interlock: FaceplateProps['values'][string], label: unknown): string {
  if (!interlockBound) return '联锁点未绑定，禁止远程操作'
  if (interlock?.value === true && isQualityReliable(interlock.quality)) {
    return '联锁生效：' + (typeof label === 'string' && label.trim() ? label : '禁止并网')
  }
  return '联锁点通讯异常，禁止远程操作'
}

function describe(response: CommandWriteResponse, action: Action): Feedback {
  const at = clock(Date.now())
  if (response.ok) {
    return { kind: 'success', message: `${actionText[action]}指令已下发`, requestId: response.requestId, at }
  }
  const specific = specificWriteCodeMessage(response.code)
  if (specific) {
    return { kind: 'blocked', message: specific, requestId: response.requestId, at }
  }
  const detail = response.message ? `：${response.message}` : ''
  // 统一「中文主文案（中文码名 · 原始码）」：原始码与后端 message 只作诊断后缀，
  // 主文案不得直接拼接英文原因。
  const diagnostic = response.code
    ? `${auditCodeLabel(response.code)} · ${response.code}`
    : `${auditResultLabel(response.result)} · ${response.result}`
  if (response.result === 'state_unknown') {
    const codeSuffix = response.code ? `（${response.code}）` : '（state_unknown）'
    return {
      kind: 'state_unknown',
      message: `${STATE_UNKNOWN_MSG}${codeSuffix}${detail}`,
      requestId: response.requestId,
      at,
    }
  }
  // `rejected_auth`：未登录（AUTH_REQUIRED）或角色不足（FORBIDDEN），文案必须让操作员一眼看懂该做什么。
  if (response.result === 'rejected_auth') {
    return {
      kind: 'blocked',
      message: response.code === 'AUTH_REQUIRED'
        ? `未登录：请先登录操作员及以上账号后再下发控制指令（${diagnostic}）${detail}`
        : `无权下发控制指令：当前账号角色不足（${diagnostic}）${detail}`,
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
function describeFailure(error: unknown): {
  kind: Feedback['kind']; message: string; requestId?: string; clearStep: boolean
} {
  if (error instanceof HmiApiError) {
    const code = detailCodeOf(error)
    const requestId = requestIdOf(error.detail)
    const specific = specificWriteCodeMessage(code)
    if (specific) return { kind: 'blocked', message: specific, requestId, clearStep: true }
    const body = error.detail as { result?: unknown; message?: unknown } | undefined
    const bodyResult = typeof body?.result === 'string' ? body.result : undefined
    const bodyMessage = typeof body?.message === 'string' && body.message ? `：${body.message}` : ''
    if (error.status === 504 || bodyResult === 'state_unknown') {
      const codeSuffix = code ? `（${code}）` : '（state_unknown）'
      return {
        kind: 'state_unknown',
        message: `${STATE_UNKNOWN_MSG}${codeSuffix}${bodyMessage}`,
        requestId,
        clearStep: true,
      }
    }
    const diagnostic = code ? `（${auditCodeLabel(code)} · ${code}）` : ''
    return {
      kind: 'error',
      message: `${describeHttpFailure(error.status)}${diagnostic}${bodyMessage}`,
      requestId,
      clearStep: false,
    }
  }
  const raw = error instanceof Error ? error.message : String(error)
  return {
    kind: 'error',
    message: `指令下发失败：网络或服务异常（诊断：${raw}）`,
    clearStep: false,
  }
}

function requestIdOf(detail: unknown): string | undefined {
  const value = (detail as { requestId?: unknown } | undefined)?.requestId
  return typeof value === 'string' && value.length > 0 ? value : undefined
}
