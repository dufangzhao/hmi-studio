import { useEffect, useId, useRef, useState } from 'react'
import type {
  CommandWriteResponse, FaceplateProps, TagDataType, TagRuntimeValue, WidgetManifest,
} from '../../contracts'
import { roleAllows } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { widgetDefaults } from '../../core/widgetRegistry'
import { HmiApiError } from '../../services/apiClient'
import { useAuth } from '../../services/authStore'
import { useConnectionStatus } from '../../services/realtimeStore'
import { auditCodeLabel, roleLabel } from '../../panels/format'
import './faceplate.css'

const REASON = '操作员手动操作'
const STALE_PENDING = '配置或绑定已变更，请重新核对'
const STALE_FEEDBACK = '当前反馈状态已变化，目标已不再与当前状态相反，请重新核对'
const INVALID_VALUE = 'INVALID_VALUE'
const FLOAT32_RANGE = '设定值超出该 float32 点位的可表示范围（约 ±3.4028235e38）'

type CommandMode = 'none' | 'bool' | 'select' | 'number' | 'toggle' | 'pair'
type PendingValue = boolean | number

/**
 * 待确认快照：热重载可能替换节点、绑定、档位表或数值边界，提交前必须逐项与当前值复核，
 * 任何一项变化都撤回确认，绝不让旧确认落到新配置上。
 */
interface Pending {
  screenId: string
  nodeId: string
  manifestId: string
  actionSlot: string
  cmdTag: string
  mode: CommandMode
  optionsSignature: string
  configSignature: string
  configEpoch: number
  pairSignature: string
  positionTag: string | undefined
  feedbackTag: string | undefined
  stateTag: string | undefined
  statusTag: string | undefined
  valueTag: string | undefined
  interlockTag: string | undefined
  value: PendingValue
  label: string
}

interface Feedback {
  kind: 'success' | 'blocked' | 'error'
  message: string
  requestId?: string
}

interface NumericConfig {
  min: number
  max: number
  step: number
  decimals: number
  integerOnly: boolean
  /** 实际绑定点位为 float32：只接受后端 `TryGetSingle` 能表示且有限的数值。 */
  float32: boolean
  issue: string | undefined
  signature: string
}

/**
 * 与后端 `JsonElement.TryGetSingle(...) && float.IsFinite(...)` 对齐的可表示性判断。
 * `Math.fround` 只用于回答「能否表示」，不下发它的舍入结果：确认框与请求体仍是用户
 * 输入的合法 double，避免前端改写点位应收到的数值。
 */
function float32Representable(value: number): boolean {
  return Number.isFinite(Math.fround(value))
}

function text(props: Record<string, unknown>, key: string, fallback = ''): string {
  const value = props[key]
  return typeof value === 'string' ? value : fallback
}

function optionTexts(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 步进自身的小数位，避免 `decimals` 只用于显示时把 0.01 步进四舍五入回原值。 */
function decimalPlaces(value: number): number {
  const text = String(value)
  const exponent = text.match(/e-(\d+)$/)
  if (exponent) return Math.min(6, Number(exponent[1]))
  const dot = text.indexOf('.')
  return dot === -1 ? 0 : Math.min(6, text.length - dot - 1)
}

function valueText(runtime: TagRuntimeValue | undefined, fallback = '----'): string {
  if (!runtime || !isQualityReliable(runtime.quality)) return fallback
  if (typeof runtime.value === 'boolean') return runtime.value ? '是' : '否'
  return String(runtime.value)
}

/**
 * 数值设定边界：显式 NaN/Infinity/倒挂区间/非正步进都是配置错误，
 * 不得静默回退默认值后继续下发。整数写点只接受整数。
 *
 * `tagType` 是在工程点表里查到的绑定点位真实类型（Manifest 只描述「接受哪些类型」，
 * 真实类型才决定整数/小数与可表示范围）。`typeKnown=false` 时保持旧 Manifest 行为；
 * 一旦提供点表但查不到该点位，按保守策略禁止数值写入。
 */
const INTEGER_TYPE_RANGE: Readonly<Record<string, { min: number; max: number }>> = {
  int16: { min: -32768, max: 32767 },
  uint16: { min: 0, max: 65535 },
  int32: { min: -2147483648, max: 2147483647 },
  uint32: { min: 0, max: 4294967295 },
}
const FLOAT_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>(['float32', 'float64'])
const INTEGER_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>(['int16', 'uint16', 'int32', 'uint32'])

function numericConfigOf(
  props: Record<string, unknown>,
  cmdSlot: WidgetManifest['tagSlots'][string] | undefined,
  tagType: TagDataType | undefined,
  typeKnown: boolean,
): NumericConfig {
  const minInput = props.min
  const maxInput = props.max
  const stepInput = props.step
  const minValid = minInput === undefined || finiteNumber(minInput) !== undefined
  const maxValid = maxInput === undefined || finiteNumber(maxInput) !== undefined
  const stepValid = stepInput === undefined || finiteNumber(stepInput) !== undefined
  const declared = tagType !== undefined ? [tagType] : cmdSlot?.dataTypes ?? []
  // 真实类型优先：Manifest 同时声明 int/float 时，只有实际点位是整数才要求整数；
  // 无点表类型时保持旧行为（声明里没有 float 才按整数处理）。
  const integerOnly = tagType !== undefined
    ? INTEGER_TYPES.has(tagType)
    : declared.length > 0 && !declared.some((type) => FLOAT_TYPES.has(type))
  const integerRange = tagType !== undefined ? INTEGER_TYPE_RANGE[tagType] : undefined
  const min = Math.max(finiteNumber(minInput) ?? 0, integerRange?.min ?? -Infinity)
  const max = Math.min(finiteNumber(maxInput) ?? 100, integerRange?.max ?? Infinity)
  const step = finiteNumber(stepInput) ?? 1
  const decimalsInput = finiteNumber(props.decimals)
  const decimals = decimalsInput === undefined ? 1 : Math.min(6, Math.max(0, Math.round(decimalsInput)))
  const typeIssue = !typeKnown
    ? undefined
    : tagType === undefined
      ? '写点位的工程点表类型缺失，禁止下发'
      : !INTEGER_TYPES.has(tagType) && !FLOAT_TYPES.has(tagType)
        ? '写点位的工程点表类型不是数值，禁止下发'
        : undefined
  const valid = minValid && maxValid && stepValid && max > min && step > 0 && typeIssue === undefined
  return {
    min, max, step, decimals, integerOnly, float32: tagType === 'float32',
    issue: typeIssue ?? (valid ? undefined : '数值范围或步进配置无效，禁止下发'),
    signature: JSON.stringify({
      min, max, step, decimals, integerOnly, unit: props.unit,
      tagType: tagType ?? null, typeKnown,
    }),
  }
}

/**
 * 命令面板：bool 命令确认 / int 档位选择 / 数值设定 / 二态切换 / 分合闸组。
 *
 * 只读写 `node.tagBindings` 与唯一受控接口 `writeCommand`：不复制 `switch-control`
 * 的联锁决策，但若控件清单声明了 `interlock` 槽位仍按同一判定禁用下发。
 * 身份未就绪、只读、通讯中断、角色不足、质量不可信与联锁生效时统一禁用所有写操作并说明原因。
 */
export default function CommandPanel({
  screenId, node, manifest, values, tagTypes, readonly, reloading = false, onClose, writeCommand,
}: FaceplateProps) {
  const props = { ...widgetDefaults(manifest), ...node.props }
  const label = text(props, 'label', manifest.name)
  const confirmText = text(props, 'confirmText', '确认执行该操作？')
  const confirmRequired = props.confirm !== false
  const options = optionTexts(props.options)
  const unit = text(props, 'unit')
  const closeText = text(props, 'closeText', '合闸')
  const openText = text(props, 'openText', '分闸')
  const onText = text(props, 'onText', '开启')
  const offText = text(props, 'offText', '关闭')

  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const dialog = useRef<HTMLElement>(null)
  const submitting = useRef(false)
  const titleId = useId()

  const auth = useAuth()
  const disconnected = useConnectionStatus() !== 'connected'
  const authPending = !auth.ready
  const canControl = roleAllows(auth.user?.role, 'operator')
  // `auth.ready === false` 时 /api/auth/me 尚未返回，身份未知必须按「不可下发」保守处理。
  const authBlocked = authPending || !canControl
  const authHint = auth.user
    ? `当前账号「${auth.user.username}」为${roleLabel(auth.user.role)}，无权下发控制指令；请使用操作员及以上账号。`
    : '请登录操作员及以上账号后执行控制。'

  const cmdSlot = manifest.tagSlots.cmd
  const cmdCloseSlot = manifest.tagSlots.cmdClose
  const cmdOpenSlot = manifest.tagSlots.cmdOpen
  const cmdKind: 'bool' | 'int' | null = cmdSlot === undefined
    ? null
    : cmdSlot.dataTypes.includes('bool') ? 'bool' : 'int'
  const pairMode = cmdSlot === undefined && (cmdCloseSlot !== undefined || cmdOpenSlot !== undefined)
  const mode: CommandMode = pairMode
    ? 'pair'
    : cmdSlot === undefined
      ? 'none'
      : cmdKind === 'bool'
        ? (manifest.tagSlots.state !== undefined ? 'toggle' : 'bool')
        : manifest.propsSchema.options === undefined ? 'number' : 'select'

  const {
    cmd: cmdTag, feedback: feedbackTag, position: positionTag, state: stateTag,
    status: statusTag, value: valueTag,
  } = node.tagBindings
  const cmdCloseTag = node.tagBindings.cmdClose
  const cmdOpenTag = node.tagBindings.cmdOpen
  const interlockTag = node.tagBindings.interlock
  const interlockBound = interlockTag !== undefined
  const interlockActive = isInterlockActive(values.interlock, interlockBound)
  const optionsSignature = JSON.stringify(options)
  const pairSignature = mode === 'pair'
    ? JSON.stringify({ cmdClose: cmdCloseTag, cmdOpen: cmdOpenTag })
    : ''
  // 真实类型只对已绑定的写点生效；未提供点表时退回 Manifest 声明（旧行为）。
  const cmdType = cmdTag !== undefined ? tagTypes?.get(cmdTag) : undefined
  const numericConfig = numericConfigOf(props, cmdSlot, cmdType, tagTypes !== undefined && cmdTag !== undefined)
  const configSignature = mode === 'number' ? numericConfig.signature : ''
  /**
   * 单调递增的数值配置代次：`A → B → A` 这种「来回改类型/边界」也必须让旧确认失效。
   * 只比较当前签名会把回到原值的改动误判成未变化，从而放行基于旧配置的确认。
   * 采用 React 的「渲染期调整 state」模式，确保 SSR/受控 hook 测试与真实宿主行为一致。
   */
  const [configEpoch, setConfigEpoch] = useState(0)
  const [seenConfigSignature, setSeenConfigSignature] = useState(configSignature)
  if (seenConfigSignature !== configSignature) {
    setSeenConfigSignature(configSignature)
    setConfigEpoch(configEpoch + 1)
  }

  // 失败关闭：已绑定的反馈点或档位点缺值、质量不可信、类型不符时禁止下发，
  // 避免在错误状态上叠加动作。int 档位是必填槽位，未绑定同样阻断。
  const feedbackBound = feedbackTag !== undefined
  const feedbackIssue = !feedbackBound
    ? undefined
    : values.feedback === undefined
      ? '反馈点位无有效运行值，禁止下发'
      : !isQualityReliable(values.feedback.quality)
        ? '反馈点位质量不可信，禁止下发'
        : typeof values.feedback.value !== 'boolean'
          ? '反馈点位取值不是布尔量，禁止下发'
          : undefined
  const positionBound = positionTag !== undefined
  const positionInteger = values.position !== undefined &&
    isQualityReliable(values.position.quality) &&
    typeof values.position.value === 'number' && Number.isInteger(values.position.value)
  const positionValid = positionInteger &&
    (values.position!.value as number) >= 0 &&
    (values.position!.value as number) < options.length
  const positionIssue = mode !== 'select'
    ? undefined
    : !positionBound
      ? '当前档位点位未绑定，禁止切换'
      : values.position === undefined
        ? '当前档位点位无有效运行值，禁止切换'
        : !isQualityReliable(values.position.quality)
          ? '当前档位点位质量不可信，禁止切换'
          : !positionInteger
            ? '当前档位点位取值不是有限整数，禁止切换'
            : !positionValid
              ? '当前档位点位取值超出有效档位范围，禁止切换'
              : undefined
  const stateBound = stateTag !== undefined
  const stateIssue = mode !== 'toggle'
    ? undefined
    : !stateBound
      ? '当前状态点位未绑定，禁止切换'
      : values.state === undefined
        ? '当前状态无有效运行值，禁止切换'
        : !isQualityReliable(values.state.quality)
          ? '当前状态质量不可信，禁止切换'
          : typeof values.state.value !== 'boolean'
            ? '当前状态取值不是布尔量，禁止切换'
            : undefined
  const statusBound = statusTag !== undefined
  const statusIssue = mode !== 'pair'
    ? undefined
    : !statusBound
      ? '状态反馈未绑定，禁止远程操作'
      : values.status === undefined
        ? '分合位反馈无有效运行值，禁止远程操作'
        : !isQualityReliable(values.status.quality)
          ? '分合位反馈质量不可信，禁止远程操作'
          : typeof values.status.value !== 'boolean'
            ? '分合位反馈取值不是布尔量，禁止远程操作'
            : undefined
  const numericValueIssue = mode !== 'number' || !valueTag
    ? undefined
    : values.value === undefined
      ? '当前值无有效运行值，禁止下发'
      : !isQualityReliable(values.value.quality)
        ? '当前值质量不可信，禁止下发'
        : typeof values.value.value !== 'number' || !Number.isFinite(values.value.value)
          ? '当前值不是有效数值，禁止下发'
          : undefined
  const modeIssue = mode === 'number'
    ? numericConfig.issue ?? numericValueIssue
    : mode === 'toggle' ? stateIssue : mode === 'pair' ? statusIssue : undefined

  const feedbackBlocked = feedbackIssue !== undefined
  const positionBlocked = positionIssue !== undefined
  const blocked = reloading || readonly || disconnected || interlockActive || authBlocked ||
    feedbackBlocked || positionBlocked || modeIssue !== undefined

  const warning = reloading
    ? '画面正在热重载，暂不可下发'
    : disconnected
      ? '实时通讯已断开，禁止远程操作'
      : interlockActive
        ? '联锁生效或联锁点不可信，禁止远程操作'
        : authPending
          ? '正在校验身份，暂不可下发'
          : !canControl
            ? authHint
            : modeIssue ?? feedbackIssue ?? positionIssue

  const positionIndex = positionValid ? values.position!.value as number : undefined
  const positionText = positionIndex !== undefined && positionIndex >= 0 && positionIndex < options.length
    ? options[positionIndex]
    : valueText(values.position)
  const stateOn = stateBound && values.state !== undefined && isQualityReliable(values.state.quality) &&
    typeof values.state.value === 'boolean' ? values.state.value : undefined
  const statusClosed = statusBound && values.status !== undefined && isQualityReliable(values.status.quality) &&
    typeof values.status.value === 'boolean' ? values.status.value : undefined
  const numericCurrent = valueTag && values.value !== undefined && isQualityReliable(values.value.quality) &&
    typeof values.value.value === 'number' && Number.isFinite(values.value.value)
    ? values.value.value
    : undefined

  /**
   * 统一的数值合法性判定：准备阶段（输入框/下一步）、提交确认和步进都读同一份规则。
   * float32 的检查必须放在工程 min/max 之后，因为 `max=1e40` 这类合法 double 配置
   * 仍可能超出单精度可表示范围；后端会在写入时才以 `INVALID_VALUE` 拒绝。
   */
  function numericIssueOf(value: number): string | undefined {
    if (!Number.isFinite(value)) return '设定值必须是有限数字'
    if (numericConfig.integerOnly && !Number.isInteger(value)) return '该写点位只接受整数'
    if (value < numericConfig.min || value > numericConfig.max) {
      return `设定值必须在 ${numericConfig.min} ~ ${numericConfig.max} 之间`
    }
    if (numericConfig.float32 && !float32Representable(value)) return FLOAT32_RANGE
    return undefined
  }

  function parseDraft(): number | undefined {
    const trimmed = draft.trim()
    if (trimmed === '') return undefined
    const parsed = Number(trimmed)
    return numericIssueOf(parsed) === undefined ? parsed : undefined
  }

  function draftIssue(): string | undefined {
    const trimmed = draft.trim()
    if (trimmed === '') return undefined
    return numericIssueOf(Number(trimmed))
  }

  function nudge(direction: -1 | 1) {
    if (blocked || busy || numericConfig.issue !== undefined) return
    const base = parseDraft() ?? numericCurrent ?? numericConfig.min
    const next = Math.min(numericConfig.max, Math.max(numericConfig.min, base + direction * numericConfig.step))
    const precision = Math.min(6, Math.max(numericConfig.decimals, decimalPlaces(numericConfig.step)))
    setDraft(String(Number(next.toFixed(precision))))
  }

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  function pendingChanged(request: Pending): boolean {
    return request.screenId !== screenId || request.nodeId !== node.id ||
      request.manifestId !== manifest.id ||
      request.actionSlot === '' || request.cmdTag !== node.tagBindings[request.actionSlot] ||
      request.mode !== mode ||
      request.optionsSignature !== optionsSignature ||
      request.configSignature !== configSignature ||
      request.configEpoch !== configEpoch ||
      request.pairSignature !== pairSignature ||
      request.positionTag !== node.tagBindings.position ||
      request.feedbackTag !== node.tagBindings.feedback ||
      request.stateTag !== node.tagBindings.state ||
      request.statusTag !== node.tagBindings.status ||
      request.valueTag !== node.tagBindings.value ||
      request.interlockTag !== node.tagBindings.interlock
  }

  /**
   * 待确认动作必须仍然「与当前可靠反馈相反」：拨动开关比对 state，分合闸组比对分合位。
   * 反馈已变成目标值（动作已完成/他人先行操作）或已不可用时，旧确认不得再下发。
   */
  function targetStillOpposite(request: Pending): boolean {
    if (request.mode === 'toggle') {
      return stateOn !== undefined && request.value !== stateOn
    }
    if (request.mode === 'pair') {
      if (statusClosed === undefined) return false
      return request.actionSlot === 'cmdClose' ? statusClosed === false : statusClosed === true
    }
    return true
  }

  function snapshot(actionSlot: string, value: PendingValue, actionLabel: string): Pending | null {
    const tag = node.tagBindings[actionSlot]
    if (tag === undefined) return null
    return {
      screenId, nodeId: node.id, manifestId: manifest.id, actionSlot, cmdTag: tag, mode,
      optionsSignature, configSignature, configEpoch, pairSignature,
      positionTag: node.tagBindings.position,
      feedbackTag: node.tagBindings.feedback,
      stateTag: node.tagBindings.state,
      statusTag: node.tagBindings.status,
      valueTag: node.tagBindings.value,
      interlockTag: node.tagBindings.interlock,
      value, label: actionLabel,
    }
  }

  const pendingStale = pending !== null && pendingChanged(pending)
  const pendingTargetStale = pending !== null && !targetStillOpposite(pending)

  /**
   * 提交瞬间的复核必须读取「最近一次渲染」的条件：事件可能由旧按钮引用派发，
   * 闭包里的状态可能已经过期。这里只缓存校验函数，不参与渲染结果。
   */
  const latest = useRef({ blocked, warning, pendingChanged, targetStillOpposite, numericIssueOf })
  latest.current = { blocked, warning, pendingChanged, targetStillOpposite, numericIssueOf }

  useEffect(() => {
    if (!pending) return
    // 身份未就绪、质量转坏、联锁动作或绑定变更时立即撤回待确认档位。
    if (blocked) {
      setPending(null)
      return
    }
    if (pendingStale) {
      setPending(null)
      setFeedback({ kind: 'blocked', message: STALE_PENDING })
      return
    }
    // 反馈已追上目标（或变得不可用）时撤回：绝不让过期动作落到已经变化的状态上。
    if (pendingTargetStale) {
      setPending(null)
      setFeedback({ kind: 'blocked', message: STALE_FEEDBACK })
    }
  }, [blocked, pending, pendingStale, pendingTargetStale])

  async function submit(request: Pending) {
    if (submitting.current) return
    const current = latest.current
    if (current.blocked) {
      setPending(null)
      setFeedback({ kind: 'blocked', message: current.warning ?? '当前状态不允许下发指令' })
      return
    }
    // 热重载可能已换掉写点、档位表或绑定：旧确认不得继续落到新配置上。
    if (current.pendingChanged(request)) {
      setPending(null)
      setFeedback({ kind: 'blocked', message: STALE_PENDING })
      return
    }
    // 点击提交的这一刻再复核一次：反馈可能已在等待确认期间变化。
    if (!current.targetStillOpposite(request)) {
      setPending(null)
      setFeedback({ kind: 'blocked', message: STALE_FEEDBACK })
      return
    }
    // 数值确认还必须按「最新」配置重新验证一次；尤其 float32 点位在等待确认期间
    // 被热重载或类型变化改写时，旧确认不得把后端已知的非有限单精度值发出去。
    if (request.mode === 'number' && typeof request.value === 'number') {
      const issue = current.numericIssueOf(request.value)
      if (issue !== undefined) {
        setPending(null)
        setFeedback({ kind: 'blocked', message: issue })
        return
      }
    }
    submitting.current = true
    setBusy(true)
    try {
      const response = await writeCommand({
        tagId: request.cmdTag,
        value: request.value,
        confirmed: true,
        screenId: request.screenId,
        nodeId: request.nodeId,
        reason: REASON,
        // 联锁绑定必须使用待确认时冻结的快照，不能读取热重载后的新绑定。
        ...(request.interlockTag !== undefined ? { interlockTag: request.interlockTag } : {}),
      })
      setFeedback(describeResponse(response, request.label))
      // 无效值确认不得保留：服务端明确拒绝后重复点“确认”只会重复失败。
      if (response.ok || isInvalidValueRejection(response)) setPending(null)
    } catch (error) {
      if (error instanceof HmiApiError && error.status === 400) {
        setPending(null)
        setFeedback({ kind: 'blocked', message: describeInvalidValue(error) })
      } else {
        setFeedback({
          kind: 'error',
          message: error instanceof HmiApiError
            ? describeHttpFailure(error.status)
            : error instanceof Error ? error.message : '指令下发失败',
        })
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function submitBool() {
    const request = snapshot('cmd', true, label)
    if (request) void submit(request)
  }

  function chooseOption(index: number, option: string) {
    if (blocked) return
    // 档位是无状态选择的写点，必须一律先进入待确认；`confirm=false` 只影响 bool 分支的确认文案。
    const request = snapshot('cmd', index, option)
    if (request) setPending(request)
  }

  function chooseTarget(value: boolean, actionLabel: string) {
    if (blocked) return
    // 与已可靠确认的当前状态相同则不再进入确认，避免重复下发同值。
    if (value === true && stateOn === true) return
    if (value === false && stateOn === false) return
    const request = snapshot('cmd', value, actionLabel)
    if (request) setPending(request)
  }

  function choosePair(actionSlot: 'cmdClose' | 'cmdOpen', actionLabel: string) {
    if (blocked) return
    // 分合位互斥：已合闸不再允许合闸，已分闸不再允许分闸。
    if (actionSlot === 'cmdClose' && statusClosed === true) return
    if (actionSlot === 'cmdOpen' && statusClosed === false) return
    const request = snapshot(actionSlot, true, actionLabel)
    if (request) setPending(request)
  }

  function chooseNumber() {
    if (blocked) return
    const parsed = parseDraft()
    if (parsed === undefined) return
    const request = snapshot('cmd', parsed, `${label} = ${parsed}${unit ? ` ${unit}` : ''}`)
    if (request) setPending(request)
  }

  const confirmPending = pending !== null && (
    <div className="hmi-command-panel__confirm">
      <p>{confirmText}</p>
      <p>
        目标写点位 <code>{pending.cmdTag}</code>，写入值
        <b>{String(pending.value)}{unit && typeof pending.value === 'number' ? ` ${unit}` : ''}</b>
      </p>
      <div className="hmi-command-panel__actions">
        <button
          type="button" className="hmi-command-panel__button hmi-command-panel__button--primary"
          disabled={blocked || busy} onClick={() => void submit(pending)}
        >
          {busy ? '下发中…' : '确认下发'}
        </button>
        <button type="button" className="hmi-command-panel__button" disabled={busy} onClick={() => setPending(null)}>
          取消
        </button>
      </div>
    </div>
  )

  return (
    <section
      className="hmi-command-panel" role="dialog" aria-modal="true" aria-labelledby={titleId}
      tabIndex={-1} ref={dialog}
    >
      <header className="hmi-command-panel__head">
        <div className="hmi-command-panel__title">
          <span className="hmi-command-panel__tag" id={titleId}>{label}</span>
          <span className="hmi-command-panel__kind">{manifest.name}</span>
        </div>
        <button type="button" className="hmi-command-panel__close" aria-label="关闭" onClick={onClose}>×</button>
      </header>

      <div className="hmi-command-panel__meta">
        {mode === 'pair'
          ? <>
              <span className="hmi-command-panel__chip" data-slot="cmdClose">
                合闸：{cmdCloseTag ?? '未绑定'}
              </span>
              <span className="hmi-command-panel__chip" data-slot="cmdOpen">
                分闸：{cmdOpenTag ?? '未绑定'}
              </span>
              <span className="hmi-command-panel__chip" data-slot="status">
                反馈：{valueText(values.status)}（{values.status?.quality ?? 'unbound'}）
              </span>
            </>
          : <span className="hmi-command-panel__chip" data-slot="cmd">{cmdTag ?? 'cmd：未绑定'}</span>}
        {feedbackTag !== undefined && (
          <span className="hmi-command-panel__chip" data-slot="feedback">
            反馈：{valueText(values.feedback)}（{values.feedback?.quality ?? 'unbound'}）
          </span>
        )}
        {positionTag !== undefined && (
          <span className="hmi-command-panel__chip" data-slot="position">
            当前档位：{positionText}
          </span>
        )}
        {stateTag !== undefined && (
          <span className="hmi-command-panel__chip" data-slot="state">
            当前状态：{valueText(values.state)}（{values.state?.quality ?? 'unbound'}）
          </span>
        )}
        {valueTag !== undefined && (
          <span className="hmi-command-panel__chip" data-slot="value">
            当前值：{valueText(values.value)}（{values.value?.quality ?? 'unbound'}）
          </span>
        )}
      </div>

      <div className="hmi-command-panel__body">
        {warning && <p className="hmi-command-panel__warning" role="alert">{warning}</p>}

        {mode === 'none'
          ? <p className="hmi-command-panel__note">未绑定指令写点位，无法下发。</p>
          : readonly
            ? <p className="hmi-command-panel__note">当前为只读会话</p>
            : mode === 'bool'
              ? <div className="hmi-command-panel__confirm">
                  {confirmRequired && <p>{confirmText}</p>}
                  <p>目标写点位 <code>{cmdTag ?? 'cmd：未绑定'}</code>，写入值 <b>true</b></p>
                  <div className="hmi-command-panel__actions">
                    <button
                      type="button" className="hmi-command-panel__button hmi-command-panel__button--primary"
                      disabled={blocked || busy || cmdTag === undefined} onClick={submitBool}
                    >
                      {busy ? '下发中…' : '执行'}
                    </button>
                    <button type="button" className="hmi-command-panel__button" disabled={busy} onClick={onClose}>
                      取消
                    </button>
                  </div>
                </div>
              : mode === 'select'
                ? pending === null
                  ? <div className="hmi-command-panel__options">
                      {options.map((option, index) => (
                        <button
                          key={`${index}-${option}`} type="button" className="hmi-command-panel__option"
                          disabled={blocked || busy || cmdTag === undefined}
                          onClick={() => chooseOption(index, option)}
                        >
                          {option}
                        </button>
                      ))}
                      {options.length === 0 && <p className="hmi-command-panel__note">未配置可写档位。</p>}
                    </div>
                  : <div className="hmi-command-panel__confirm">
                      <p>确认切换至「<b>{pending.label}</b>」？</p>
                      <p>目标写点位 <code>{pending.cmdTag}</code>，写入值 <b>{String(pending.value)}</b></p>
                      <div className="hmi-command-panel__actions">
                        <button
                          type="button" className="hmi-command-panel__button hmi-command-panel__button--primary"
                          disabled={blocked || busy} onClick={() => void submit(pending)}
                        >
                          {busy ? '下发中…' : '确认切换'}
                        </button>
                        <button
                          type="button" className="hmi-command-panel__button"
                          disabled={busy} onClick={() => setPending(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                : mode === 'number'
                  ? pending === null
                    ? <div className="hmi-command-panel__number">
                        <p className="hmi-command-panel__note">
                          范围 {numericConfig.min} ~ {numericConfig.max}{unit ? ` ${unit}` : ''}，步进 {numericConfig.step}
                          {numericConfig.integerOnly ? '，仅接受整数' : ''}
                        </p>
                        <div className="hmi-command-panel__number-row">
                          <button
                            type="button" className="hmi-command-panel__step" aria-label="减小"
                            disabled={blocked || busy || numericConfig.issue !== undefined} onClick={() => nudge(-1)}
                          >−</button>
                          <input
                            className="hmi-command-panel__number-input tabular-nums" type="number" inputMode="decimal"
                            min={numericConfig.min} max={numericConfig.max} step={numericConfig.step}
                            value={draft} disabled={blocked || busy}
                            aria-label={`${label}设定值`}
                            placeholder={`${numericConfig.min} ~ ${numericConfig.max}`}
                            onChange={(event) => setDraft(event.target.value)}
                          />
                          {unit && <span className="hmi-command-panel__unit">{unit}</span>}
                          <button
                            type="button" className="hmi-command-panel__step" aria-label="增大"
                            disabled={blocked || busy || numericConfig.issue !== undefined} onClick={() => nudge(1)}
                          >+</button>
                        </div>
                        {draftIssue() && <p className="hmi-command-panel__error" role="alert">{draftIssue()}</p>}
                        <div className="hmi-command-panel__actions">
                          <button
                            type="button" className="hmi-command-panel__button hmi-command-panel__button--primary"
                            disabled={blocked || busy || cmdTag === undefined || parseDraft() === undefined}
                            onClick={chooseNumber}
                          >
                            下一步
                          </button>
                          <button type="button" className="hmi-command-panel__button" disabled={busy} onClick={onClose}>
                            取消
                          </button>
                        </div>
                      </div>
                    : confirmPending
                  : mode === 'toggle'
                    ? pending === null
                      ? <div className="hmi-command-panel__options">
                          <button
                            type="button" className="hmi-command-panel__option"
                            disabled={blocked || busy || cmdTag === undefined || stateOn === true}
                            onClick={() => chooseTarget(true, onText)}
                          >{onText}</button>
                          <button
                            type="button" className="hmi-command-panel__option"
                            disabled={blocked || busy || cmdTag === undefined || stateOn === false}
                            onClick={() => chooseTarget(false, offText)}
                          >{offText}</button>
                        </div>
                      : confirmPending
                    : mode === 'pair'
                      ? pending === null
                        ? cmdCloseTag === undefined && cmdOpenTag === undefined
                          ? <p className="hmi-command-panel__note">未绑定合闸/分闸写点位，无法下发。</p>
                          : <div className="hmi-command-panel__options">
                              <button
                                type="button" className="hmi-command-panel__option"
                                disabled={blocked || busy || cmdCloseTag === undefined || statusClosed === true}
                                onClick={() => choosePair('cmdClose', closeText)}
                              >{closeText}</button>
                              <button
                                type="button" className="hmi-command-panel__option"
                                disabled={blocked || busy || cmdOpenTag === undefined || statusClosed === false}
                                onClick={() => choosePair('cmdOpen', openText)}
                              >{openText}</button>
                            </div>
                        : confirmPending
                      : <p className="hmi-command-panel__note">未绑定指令写点位，无法下发。</p>}

        {feedback && (
          <div className="hmi-command-panel__result" data-kind={feedback.kind} role="status">
            {feedback.message}
            {feedback.requestId && <> · <code>{feedback.requestId}</code></>}
          </div>
        )}
      </div>
    </section>
  )
}

function describeResponse(response: CommandWriteResponse, action: string): Feedback {
  if (response.ok) {
    return { kind: 'success', message: `「${action}」指令已下发`, requestId: response.requestId }
  }
  const code = response.code ? auditCodeLabel(response.code) : response.result
  const detail = response.message ? `：${response.message}` : ''
  if (isInvalidValueRejection(response)) {
    return {
      kind: 'blocked',
      message: `写入值被服务端判定无效（${INVALID_VALUE}）${detail}；已撤回该确认，请核对点位真实类型与可表示范围`,
      requestId: response.requestId,
    }
  }
  if (response.result === 'rejected_auth') {
    return { kind: 'blocked', message: `鉴权拒绝：${code}${detail}`, requestId: response.requestId }
  }
  if (response.result === 'blocked_interlock') {
    return { kind: 'blocked', message: `操作被后端联锁拦截（${code}）${detail}`, requestId: response.requestId }
  }
  if (response.result === 'rejected_stale_binding') {
    return {
      kind: 'blocked',
      message: `节点绑定已过期（${code}），请刷新画面后重试${detail}`,
      requestId: response.requestId,
    }
  }
  return { kind: 'error', message: `指令下发失败（${code}）${detail}`, requestId: response.requestId }
}

/** 服务端明确判定写入值非法：必须提示原因并撤回这条无效确认。 */
function isInvalidValueRejection(response: CommandWriteResponse): boolean {
  return !response.ok && response.result === 'rejected_validation' && response.code === INVALID_VALUE
}

function describeInvalidValue(error: HmiApiError): string {
  const message = (error.detail as { message?: unknown } | undefined)?.message
  const reason = typeof message === 'string' && message ? message : `HTTP ${error.status}`
  return `写入值被服务端判定无效：${reason}；已撤回该确认，请核对点位真实类型与可表示范围`
}

/** HTTP 401/403 需要明确区分「未登录」与「角色不足」，不能只报数字。 */
function describeHttpFailure(status: number): string {
  if (status === 401) return '未登录：请先登录操作员及以上账号后再执行操作（401）'
  if (status === 403) return '无权执行操作：当前账号角色不足，需要操作员及以上（403）'
  if (status === 409) return '指令被后端联锁或绑定校验拦截（409）'
  return `后端请求失败（HTTP ${status}）`
}
