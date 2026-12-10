import { useEffect, useId, useRef, useState } from 'react'
import type { CommandWriteResponse, FaceplateProps } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { HmiApiError } from '../../services/apiClient'
import { useConnectionStatus } from '../../services/realtimeStore'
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

  const nodeLabel = label(node)
  const { cmdClose, cmdOpen, interlock: interlockTag, status: statusTag } = node.tagBindings
  const status = values.status
  const reliable = status !== undefined && isQualityReliable(status.quality)
  const closed = reliable ? status.value === true : undefined
  const interlockBound = interlockTag !== undefined
  const interlockActive = isInterlockActive(values.interlock, interlockBound)
  const blocked = disconnected || interlockActive || readonly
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
      setFeedback({
        kind: 'error',
        message: error instanceof HmiApiError
          ? `后端请求失败（HTTP ${error.status}）`
          : error instanceof Error ? error.message : '指令下发失败',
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
  return <button
    type="button" className="hmi-faceplate-button" data-tone={tone}
    disabled={disabled} title={title} onClick={onClick}
  >
    {text}
  </button>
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
  return {
    kind: response.result === 'blocked_interlock' || response.result === 'rejected_stale_binding' ? 'blocked' : 'error',
    message: response.result === 'blocked_interlock'
      ? `操作被后端联锁拦截${detail}`
      : response.result === 'rejected_stale_binding'
        ? `节点绑定已过期，请刷新画面后重试${detail}`
        : `指令下发失败（${response.code ?? response.result}）${detail}`,
    requestId: response.requestId,
    at,
  }
}
