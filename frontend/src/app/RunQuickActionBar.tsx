import { operationRestriction } from '../core/operationMode'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type {
  CommandWriteRequest, CommandWriteResponse, ScreenJson, ScreenNode, TagDataType, TagRuntimeValue, WidgetManifest,
} from '../contracts'
import { roleAllows } from '../contracts'
import { formatTagValue, isInterlockActive, isQualityReliable } from '../core/quality'
import { getWidgetManifest, widgetDefaults } from '../core/widgetRegistry'
import { TREND_FACEPLATE_ID } from '../canvas/trendActivation'
import { auditCodeLabel, auditResultLabel, roleLabel } from '../panels/format'
import { apiClient, HmiApiError } from '../services/apiClient'
import { useAuth } from '../services/authStore'
import { positionReceipt, switchContext, SwitchPositionNotice, type PositionReceipt } from '../faceplates/SwitchPositionNotice'
import { useConnectionStatus, useTagValues } from '../services/realtimeStore'
import { ControlConditions, useControlChecks } from '../faceplates/ControlConditions'
import type { ControlCatalog } from '../contracts'
import { isPublishedWorkspaceScope, readCurrentWorkspaceLocation } from '../services/workspaceScope'
import type { ToastTone } from './toast'
import { renderConfirmModal } from '../components/ConfirmModal'
import { IconClose, IconLock, IconPulse, IconSliders, IconWarning } from './icons'
import './quickActionBar.css'

export interface RunQuickActionRequest {
  nodeId: string
  faceplateId: string | null
  clientX: number
  clientY: number
}

export interface RunQuickActionBarProps {
  controlCatalog?: ControlCatalog
  request: RunQuickActionRequest | null
  screen: ScreenJson | null
  tagTypes?: ReadonlyMap<string, TagDataType>
  readonly: boolean
  reloading?: boolean
  /** Phase 11 防过期版本凭据：点表原样 ETag 与画面修订号。 */
  expectedTagsEtag?: string | null
  expectedScreenRevision?: number | null
  /** live 工程必须携带有效版本凭据（点表 ETag 与画面修订号）才允许提交写指令。 */
  requireVersionContext?: boolean
  onClose: () => void
  onOpenFullPanel: (faceplateId: string, nodeId: string) => void
  onNotify?: (kind: ToastTone, message: string) => void
  /** 仅用于单测注入；运行时默认走 `apiClient.writeCommand`。 */
  writeCommand?: (request: CommandWriteRequest) => Promise<CommandWriteResponse>
}

type QuickMode = 'switch' | 'switch-pair' | 'toggle' | 'push' | 'selector' | 'numeric' | 'trend' | 'inspect'

interface PendingAction {
  screenId: string
  nodeId: string
  widgetId: string
  mode: QuickMode
  actionSlot: string
  tagId: string
  value: boolean | number
  actionLabel: string
  confirmPrompt: string
  tone: 'close' | 'open' | 'primary'
  nodeLabel: string
  interlockTag: string | undefined
  bindingSignature: string
  configSignature: string
  configEpoch: number
  /** 进入确认时冻结的版本、画面修订与身份快照。 */
  frozenTagsEtag: string | null
  frozenScreenRevision: number | null
  frozenAuthKey: string
  /** 本次待确认操作的幂等编号：取消或请求彻底结束后重新生成。 */
  clientCommandId: string
}

export interface QuickActionFeedback {
  position?: PositionReceipt
  kind: 'success' | 'blocked' | 'error' | 'state_unknown'
  toast: ToastTone
  message: string
  requestId?: string
  clearPending: boolean
}

interface NumericConfig {
  min: number
  max: number
  step: number
  decimals: number
  integerOnly: boolean
  float32: boolean
  issue: string | undefined
  signature: string
}

const SWITCH_WIDGET_IDS = new Set(['breaker-qf', 'disconnector-qs', 'contactor-km', 'load-switch-ql', 'earth-switch'])
const TREND_WIDGET_IDS = new Set(['numeric-box', 'trend-sparkline'])
const EMPTY_BINDINGS: Readonly<Record<string, string>> = Object.freeze({})

const INTEGER_TYPE_RANGE: Readonly<Record<string, { min: number; max: number }>> = {
  int16: { min: -32768, max: 32767 },
  uint16: { min: 0, max: 65535 },
  int32: { min: -2147483648, max: 2147483647 },
  uint32: { min: 0, max: 4294967295 },
}
const FLOAT_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>(['float32', 'float64'])
const INTEGER_TYPES: ReadonlySet<TagDataType> = new Set<TagDataType>(['int16', 'uint16', 'int32', 'uint32'])

const REASON = '快捷栏操作员手动操作'
const STALE_PENDING_MSG = '控件绑定或配置已变更，已自动取消待确认指令，请重新核对'
const STALE_FEEDBACK_MSG = '当前反馈状态已变化，目标已与当前状态一致，请重新核对'
const CONFIRM_CONTEXT_CHANGED_MSG = '点表版本、画面修订或会话状态已变化，已自动撤回待确认指令，请重新核对'
const CONFIG_NOT_READY_MSG = '点表版本或画面修订尚未就绪，等待配置就绪后再下发'
const STATE_UNKNOWN_MSG = '指令已发出但状态未知，请现场或待下一轮读数确认，禁止盲目重发'
const FLOAT32_RANGE = '设定值超出该 float 变量的可表示范围（约 ±3.4028235e38）'
const DUPLICATE_COMMAND_ID_MSG = '该指令请求已提交过，系统已拦截重复下发，请关闭确认后重新核对实时状态再操作。'
const WRITE_POLICY_REQUIRED_MSG = '该测点未满足真机写入条件（需设为读写或只写，数值须设写入上下限，Modbus 须配对应写功能码），当前保持只读保护。'
const WRITE_LIMIT_EXCEEDED_MSG = '输入数值超出该测点允许的安全写入范围（writeLimits）。'

function specificWriteCodeMessage(code: string | null | undefined): string | undefined {
  if (code === 'DUPLICATE_COMMAND_ID') return DUPLICATE_COMMAND_ID_MSG
  if (code === 'WRITE_POLICY_REQUIRED') return WRITE_POLICY_REQUIRED_MSG
  if (code === 'WRITE_LIMIT_EXCEEDED') return WRITE_LIMIT_EXCEEDED_MSG
  return undefined
}

function newClientCommandId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (typeof uuid === 'string' && uuid.length > 0) return uuid
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

const SWITCH_KIND_LABEL: Readonly<Record<string, string>> = {
  'breaker-qf': '断路器 (QF)',
  'disconnector-qs': '隔离开关 (QS)',
  'contactor-km': '接触器 (KM)',
  'load-switch-ql': '负荷开关 (QL)',
  'earth-switch': '接地开关 (QE)',
  'switch-pair': '分合闸组',
}

function textProp(props: Record<string, unknown>, key: string, fallback = ''): string {
  const value = props[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback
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

function float32Representable(value: number): boolean {
  return Number.isFinite(Math.fround(value))
}

function decimalPlaces(value: number): number {
  const text = String(value)
  const exponent = text.match(/e-(\d+)$/)
  if (exponent) return Math.min(6, Number(exponent[1]))
  const dot = text.indexOf('.')
  return dot === -1 ? 0 : Math.min(6, text.length - dot - 1)
}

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

function resolveMode(widgetId: string): QuickMode {
  if (SWITCH_WIDGET_IDS.has(widgetId)) return 'switch'
  if (widgetId === 'switch-pair') return 'switch-pair'
  if (widgetId === 'toggle-switch') return 'toggle'
  if (widgetId === 'push-button') return 'push'
  if (widgetId === 'selector-switch') return 'selector'
  if (widgetId === 'numeric-input') return 'numeric'
  if (TREND_WIDGET_IDS.has(widgetId)) return 'trend'
  return 'inspect'
}

function resolveFullFaceplateId(
  requestFaceplateId: string | null,
  node: ScreenNode,
  manifest: WidgetManifest | undefined,
  mode: QuickMode,
  pushWriteAllowed: boolean,
): string | null {
  if (mode === 'push' && !pushWriteAllowed) return null
  if (requestFaceplateId) return requestFaceplateId
  if (node.faceplateOverride) return node.faceplateOverride
  if (manifest?.faceplate) return manifest.faceplate
  if (mode === 'switch') return 'switch-control'
  if (mode === 'switch-pair' || mode === 'toggle' || mode === 'push' || mode === 'selector' || mode === 'numeric') {
    return 'command-panel'
  }
  if (mode === 'trend' && typeof node.tagBindings.value === 'string' && node.tagBindings.value.length > 0) {
    return TREND_FACEPLATE_ID
  }
  return null
}

function requestIdOf(detail: unknown): string | undefined {
  const value = (detail as { requestId?: unknown } | undefined)?.requestId
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function detailField(detail: unknown, key: 'result' | 'code' | 'message'): string | undefined {
  const value = (detail as Record<string, unknown> | undefined)?.[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 统一解读写接口返回或异常，覆盖 `state_unknown`、401/403、409、503 与参数校验失败。 */
export function describeQuickWriteResponse(
  response: CommandWriteResponse,
  actionLabel: string,
): QuickActionFeedback {
  if (response.ok) {
    return {
      kind: 'success',
      toast: 'success',
      message: `「${actionLabel}」指令已下发`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  const specific = specificWriteCodeMessage(response.code)
  if (specific) {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: specific,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  const detail = response.message ? `：${response.message}` : ''
  const diagnostic = response.code
    ? `${auditCodeLabel(response.code)} · ${response.code}`
    : `${auditResultLabel(response.result)} · ${response.result}`

  if (response.result === 'state_unknown') {
    const codeSuffix = response.code ? `（${response.code}）` : '（state_unknown）'
    return {
      kind: 'state_unknown',
      toast: 'warn',
      message: `${STATE_UNKNOWN_MSG}${codeSuffix}${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  if (response.result === 'rejected_auth') {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: response.code === 'AUTH_REQUIRED'
        ? `未登录：请先登录操作员及以上账号后再下发控制指令（${diagnostic}）${detail}`
        : `无权下发控制指令：当前账号角色不足（${diagnostic}）${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  if (response.result === 'blocked_interlock') {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: `操作被后端联锁拦截（${diagnostic}）${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  if (response.result === 'rejected_stale_binding') {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: `节点绑定已过期，请刷新画面后重试（${diagnostic}）${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  if (response.code === 'DRIVER_UNAVAILABLE') {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: `当前现场控制未解锁或在线驱动不可用，系统处于只读保护状态（${diagnostic}）${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  if (response.result === 'rejected_validation') {
    return {
      kind: 'blocked',
      toast: 'warn',
      message: `指令校验未通过（${diagnostic}）${detail}`,
      requestId: response.requestId,
      clearPending: true,
    }
  }
  return {
    kind: 'error',
    toast: 'error',
    message: `指令下发失败（${diagnostic}）${detail}`,
    requestId: response.requestId,
    clearPending: false,
  }
}

export function describeQuickWriteError(error: unknown): QuickActionFeedback {
  if (error instanceof HmiApiError) {
    const requestId = requestIdOf(error.detail)
    const bodyResult = detailField(error.detail, 'result')
    const code = error.code ?? detailField(error.detail, 'code')
    const rawMessage = detailField(error.detail, 'message')
    const specific = specificWriteCodeMessage(code)
    if (specific) {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: specific,
        requestId,
        clearPending: true,
      }
    }
    const suffix = code ? `（${auditCodeLabel(code)} · ${code}）` : ''
    const detail = rawMessage ? `：${rawMessage}` : ''

    if (error.status === 504 || bodyResult === 'state_unknown') {
      const codeSuffix = code ? `（${code}）` : '（state_unknown）'
      return {
        kind: 'state_unknown',
        toast: 'warn',
        message: `${STATE_UNKNOWN_MSG}${codeSuffix}${detail}`,
        requestId,
        clearPending: true,
      }
    }
    if (error.status === 503 || code === 'DRIVER_UNAVAILABLE') {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: `当前现场控制未解锁或在线驱动不可用，系统处于只读保护状态（503）${suffix}${detail}`,
        requestId,
        clearPending: true,
      }
    }
    if (error.status === 401) {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: `未登录：请先登录操作员及以上账号后再下发控制指令（401）${suffix}`,
        requestId,
        clearPending: true,
      }
    }
    if (error.status === 403) {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: `无权下发控制指令：当前账号角色不足，需要操作员及以上（403）${suffix}`,
        requestId,
        clearPending: true,
      }
    }
    if (error.status === 409) {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: `指令被后端联锁或绑定校验拦截（409）${suffix}${detail}`,
        requestId,
        clearPending: true,
      }
    }
    if (error.status === 400) {
      return {
        kind: 'blocked',
        toast: 'warn',
        message: `写入值或参数被服务端判定无效（400）${suffix}${detail}`,
        requestId,
        clearPending: true,
      }
    }
    return {
      kind: 'error',
      toast: 'error',
      message: `后端请求失败（HTTP ${error.status}）${suffix}${detail}`,
      requestId,
      clearPending: false,
    }
  }
  const raw = error instanceof Error ? error.message : String(error)
  return {
    kind: 'error',
    toast: 'error',
    message: `指令下发失败：网络或服务异常（诊断：${raw}）`,
    clearPending: false,
  }
}

function clampBarCoords(clientX: number, clientY: number, panel: HTMLElement): { left: number; top: number } {
  const gap = 10
  const offset = 10
  const vw = window.innerWidth
  const vh = window.innerHeight
  const rect = panel.getBoundingClientRect()
  const width = rect.width || 312
  const height = rect.height || 220

  let left = clientX + offset
  if (left + width > vw - gap) left = clientX - width - offset
  left = Math.max(gap, Math.min(left, vw - width - gap))

  let top = clientY + offset
  if (top + height > vh - gap) top = clientY - height - offset
  top = Math.max(gap, Math.min(top, vh - height - gap))
  return { left, top }
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect
let quickBarSeq = 0

function valueBadgeText(runtime: TagRuntimeValue | undefined): string {
  if (!runtime || !isQualityReliable(runtime.quality)) return '----'
  if (typeof runtime.value === 'boolean') return runtime.value ? '是' : '否'
  return String(runtime.value)
}

/**
 * 运行态右键快捷控制栏：
 * - 就近浮现、不遮挡主工艺画面；
 * - 任何控制动作点击后绝不直接发报文，必须先在栏内切换为二次确认条，确认后再经唯一受控写接口下发；
 * - 严格同步检查连接、身份权限、只读/热重载、绑定完整性、反馈质量与联锁状态；
 * - 显式处理 `state_unknown`（禁止盲目重发）、401/403、409、503，底部保留一键切换完整控制面板。
 */
export function RunQuickActionBar({
  request, screen, tagTypes, controlCatalog, readonly, reloading = false,
  expectedTagsEtag, expectedScreenRevision, requireVersionContext = false,
  onClose, onOpenFullPanel, onNotify, writeCommand = apiClient.writeCommand,
}: RunQuickActionBarProps) {
  const node = request && screen ? screen.nodes.find((item) => item.id === request.nodeId) : undefined
  const manifest = node ? getWidgetManifest(node.widgetId) : undefined
  const values = useTagValues(node?.tagBindings ?? EMPTY_BINDINGS)
  const disconnected = useConnectionStatus() !== 'connected'
  const auth = useAuth()
  const authKey = `${auth.user?.username ?? ''}:${auth.user?.role ?? ''}:${auth.ready}:${auth.sessionVersion}:${auth.sessionExpired}`

  const barRef = useRef<HTMLDivElement>(null)
  const confirmRef = useRef<HTMLDivElement>(null)
  const submittingRef = useRef(false)
  const mountedRef = useRef(true)
  const activeKeyRef = useRef('')
  const [titleId] = useState(() => `hmi-quick-bar-title-${++quickBarSeq}`)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState('')
  const [feedback, setFeedback] = useState<QuickActionFeedback | null>(null)

  // 切换目标控件或重新打开时清空旧的待确认、草稿与反馈。
  const requestKey = request ? `${screen?.id ?? ''}:${request.nodeId}:${request.clientX}:${request.clientY}` : ''
  activeKeyRef.current = requestKey
  useEffect(() => {
    if (submittingRef.current) return
    setPending(null)
    setDraft('')
    setFeedback(null)
  }, [requestKey])

  const mode: QuickMode = node ? resolveMode(node.widgetId) : 'inspect'
  const mergedProps = node
    ? { ...(manifest ? widgetDefaults(manifest) : {}), ...node.props }
    : {}
  const pushAction = node?.widgetId === 'push-button'
    ? (mergedProps.action === undefined ? 'write' : mergedProps.action)
    : 'write'
  const pushWriteAllowed = mode !== 'push' || pushAction === 'write'
  const pushWriteValue = mergedProps.writeValue !== false
  const nodeLabel = node
    ? textProp(mergedProps, 'label', textProp(mergedProps, 'text', node.id))
    : ''
  const pushConfirmPrompt = (node ? textProp(node.props, 'confirmText') : '') || `确认触发「${nodeLabel}」指令？`
  const workspaceScope = readCurrentWorkspaceLocation()
  const restriction = node && operationRestriction(node)
  const effectiveReadonly = readonly || !!restriction || workspaceScope.kind === 'invalid' || isPublishedWorkspaceScope(workspaceScope)
  const kindLabel = node ? (SWITCH_KIND_LABEL[node.widgetId] ?? manifest?.name ?? node.widgetId) : ''
  const closeText = textProp(mergedProps, 'closeText', '合闸')
  const openText = textProp(mergedProps, 'openText', '分闸')
  const onText = textProp(mergedProps, 'onText', '开启')
  const offText = textProp(mergedProps, 'offText', '关闭')
  const unit = textProp(mergedProps, 'unit')
  const options = optionTexts(mergedProps.options)
  const decimals = finiteNumber(mergedProps.decimals) ?? 1

  const bindings = node?.tagBindings ?? EMPTY_BINDINGS
  const {
    cmd: cmdTag, cmdClose: cmdCloseTag, cmdOpen: cmdOpenTag,
    status: statusTag, state: stateTag, position: positionTag,
    feedback: feedbackTag, value: valueTag, interlock: interlockTag,
  } = bindings

  const authPending = !auth.ready
  const canControl = auth.authenticated && !auth.sessionExpired && roleAllows(auth.user?.role, 'operator')
  const authBlocked = authPending || !canControl
  const authHint = auth.user
    ? `当前账号「${auth.user.username}」为${roleLabel(auth.user.role)}，无权下发控制指令；请使用操作员及以上账号。`
    : '请登录操作员及以上账号后执行控制。'
  const hasTagsEtag = typeof expectedTagsEtag === 'string' && expectedTagsEtag.length > 0
  const hasScreenRevision = typeof expectedScreenRevision === 'number' && Number.isFinite(expectedScreenRevision)
  const versionContextMissing = requireVersionContext && (!hasTagsEtag || !hasScreenRevision)

  const interlockBound = interlockTag !== undefined
  const interlockActive = isInterlockActive(values.interlock, interlockBound)
  const interlockReason = !interlockActive
    ? undefined
    : values.interlock?.value === true && isQualityReliable(values.interlock.quality)
      ? `联锁生效：${textProp(mergedProps, 'interlockText', '禁止操作')}`
      : '联锁点通讯异常或质量不可信，禁止远程操作'

  const statusReliable = values.status !== undefined &&
    isQualityReliable(values.status.quality) &&
    typeof values.status.value === 'boolean'
  const statusClosed = statusReliable ? (values.status!.value as boolean) : undefined

  const stateBound = stateTag !== undefined
  const stateReliable = stateBound && values.state !== undefined &&
    isQualityReliable(values.state.quality) &&
    typeof values.state.value === 'boolean'
  const stateOn = stateReliable ? (values.state!.value as boolean) : undefined

  const positionBound = positionTag !== undefined
  const positionInteger = values.position !== undefined &&
    isQualityReliable(values.position.quality) &&
    typeof values.position.value === 'number' && Number.isInteger(values.position.value)
  const positionValid = positionInteger &&
    (values.position!.value as number) >= 0 &&
    (values.position!.value as number) < options.length
  const positionIndex = positionValid ? (values.position!.value as number) : undefined

  const numericCurrent = valueTag && values.value !== undefined &&
    isQualityReliable(values.value.quality) &&
    typeof values.value.value === 'number' && Number.isFinite(values.value.value)
    ? values.value.value
    : undefined

  const cmdType = cmdTag !== undefined ? tagTypes?.get(cmdTag) : undefined
  const numericConfig = numericConfigOf(
    mergedProps,
    manifest?.tagSlots.cmd,
    cmdType,
    tagTypes !== undefined && cmdTag !== undefined,
  )

  const statusIssue = mode !== 'switch-pair'
    ? undefined
    : statusTag === undefined
      ? '分合位反馈未绑定，禁止远程操作'
      : values.status === undefined
        ? '分合位反馈无有效运行值，禁止远程操作'
        : !isQualityReliable(values.status.quality)
          ? '分合位反馈质量不可信，禁止远程操作'
          : typeof values.status.value !== 'boolean'
            ? '分合位反馈取值不是布尔量，禁止远程操作'
            : undefined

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

  const feedbackIssue = mode !== 'push' || feedbackTag === undefined
    ? undefined
    : values.feedback === undefined
      ? '动作反馈无有效运行值，禁止下发'
      : !isQualityReliable(values.feedback.quality)
        ? '动作反馈质量不可信，禁止下发'
        : typeof values.feedback.value !== 'boolean'
          ? '动作反馈取值不是布尔量，禁止下发'
          : undefined

  const positionIssue = mode !== 'selector'
    ? undefined
    : !positionBound
      ? '当前档位点位未绑定，禁止切换'
      : values.position === undefined
        ? '当前档位无有效运行值，禁止切换'
        : !isQualityReliable(values.position.quality)
          ? '当前档位质量不可信，禁止切换'
          : !positionInteger
            ? '当前档位取值不是有限整数，禁止切换'
            : !positionValid
              ? '当前档位取值超出有效档位范围，禁止切换'
              : undefined

  const numericValueIssue = mode !== 'numeric' || valueTag === undefined
    ? undefined
    : values.value === undefined
      ? '当前值无有效运行值，禁止下发'
      : !isQualityReliable(values.value.quality)
        ? '当前值质量不可信，禁止下发'
        : typeof values.value.value !== 'number' || !Number.isFinite(values.value.value)
          ? '当前值不是有效数值，禁止下发'
          : undefined

  const modeIssue = mode === 'numeric'
    ? numericConfig.issue ?? numericValueIssue
    : mode === 'toggle'
      ? stateIssue
      : mode === 'switch-pair'
        ? statusIssue
        : mode === 'push'
          ? feedbackIssue
          : mode === 'selector'
            ? positionIssue
            : undefined

  const isControlMode = mode !== 'trend' && mode !== 'inspect' && !(mode === 'push' && !pushWriteAllowed)
  const policy = useControlChecks(bindings, controlCatalog, auth.user?.role)
  const policyIssue = mode === 'switch' || mode === 'switch-pair'
    ? pending?.actionSlot === 'cmdClose' ? policy.cmdClose?.reason : pending?.actionSlot === 'cmdOpen' ? policy.cmdOpen?.reason : undefined
    : policy.cmd?.reason
  const blocked = reloading || effectiveReadonly || disconnected || interlockActive || authBlocked || !!policyIssue ||
    modeIssue !== undefined || (mode === 'push' && !pushWriteAllowed) || (isControlMode && versionContextMissing)
  const warning = !isControlMode
    ? undefined
    : reloading
      ? '画面正在热重载，暂不可下发'
      : versionContextMissing
        ? CONFIG_NOT_READY_MSG
        : disconnected
          ? '实时通讯已断开，禁止远程操作'
          : interlockActive
            ? interlockReason
            : effectiveReadonly
              ? undefined
              : authPending
                ? '正在校验账号权限，暂不可下发'
                : !canControl
                  ? undefined
                  : modeIssue

  const bindingSignature = JSON.stringify({
    status: statusTag, cmd: cmdTag, cmdClose: cmdCloseTag, cmdOpen: cmdOpenTag,
    state: stateTag, position: positionTag, feedback: feedbackTag, value: valueTag, interlock: interlockTag,
  })
  const configSignature = mode === 'numeric'
    ? numericConfig.signature
    : mode === 'selector'
      ? JSON.stringify(options)
      : mode === 'push'
        ? JSON.stringify({ action: pushAction, writeValue: pushWriteValue })
        : ''

  const [configEpoch, setConfigEpoch] = useState(0)
  const [seenConfigSignature, setSeenConfigSignature] = useState(configSignature)
  if (seenConfigSignature !== configSignature) {
    setSeenConfigSignature(configSignature)
    setConfigEpoch(configEpoch + 1)
  }

  function numericIssueOf(value: number): string | undefined {
    if (!Number.isFinite(value)) return '设定值必须是有限数字'
    if (numericConfig.integerOnly && !Number.isInteger(value)) return '该写点位仅接受整数'
    if (value < numericConfig.min || value > numericConfig.max) {
      return `设定值必须在 ${numericConfig.min} ~ ${numericConfig.max} 之间`
    }
    if (numericConfig.float32 && !float32Representable(value)) return FLOAT32_RANGE
    return undefined
  }

  function parseDecimalText(raw: string): number {
    const trimmed = raw.trim()
    if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) return Number.NaN
    return Number(trimmed)
  }

  function parseDraft(): number | undefined {
    const trimmed = draft.trim()
    if (trimmed === '') return undefined
    const parsed = parseDecimalText(trimmed)
    return numericIssueOf(parsed) === undefined ? parsed : undefined
  }

  function draftIssue(): string | undefined {
    const trimmed = draft.trim()
    if (trimmed === '') return undefined
    return numericIssueOf(parseDecimalText(trimmed))
  }

  function pendingChanged(item: PendingAction): boolean {
    if (!screen || !node) return true
    return item.screenId !== screen.id ||
      item.nodeId !== node.id ||
      item.widgetId !== node.widgetId ||
      item.mode !== mode ||
      item.tagId !== node.tagBindings[item.actionSlot] ||
      item.interlockTag !== node.tagBindings.interlock ||
      item.bindingSignature !== bindingSignature ||
      item.configSignature !== configSignature ||
      item.configEpoch !== configEpoch ||
      (item.mode === 'push' && (!pushWriteAllowed || item.value !== pushWriteValue))
  }

  function pendingContextChanged(item: PendingAction): boolean {
    return (expectedTagsEtag ?? null) !== item.frozenTagsEtag ||
      (expectedScreenRevision ?? null) !== item.frozenScreenRevision ||
      authKey !== item.frozenAuthKey ||
      authPending || reloading || effectiveReadonly || disconnected
  }

  function targetStillOpposite(item: PendingAction): boolean {
    if (item.mode === 'toggle') {
      return stateOn !== undefined && item.value !== stateOn
    }
    if (item.mode === 'switch-pair') {
      if (statusClosed === undefined) return false
      return item.actionSlot === 'cmdClose' ? statusClosed === false : statusClosed === true
    }
    return true
  }

  const pendingStale = pending !== null && pendingChanged(pending)
  const pendingTargetStale = pending !== null && !targetStillOpposite(pending)
  const pendingContextStale = pending !== null && pendingContextChanged(pending)

  const latest = useRef({
    pending,
    blocked, warning, pendingChanged, targetStillOpposite, numericIssueOf,
    pendingContextChanged, versionContextMissing, pushWriteAllowed,
  })
  latest.current = {
    pending,
    blocked, warning, pendingChanged, targetStillOpposite, numericIssueOf,
    pendingContextChanged, versionContextMissing, pushWriteAllowed,
  }

  // 版本/画面修订/会话变化、通讯中断、联锁动作、热重载或目标状态已翻转时，立即撤回待确认条。
  useEffect(() => {
    if (!pending) return
    if (pendingContextStale) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: CONFIRM_CONTEXT_CHANGED_MSG, clearPending: true })
      return
    }
    if (pendingStale) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: STALE_PENDING_MSG, clearPending: true })
      return
    }
    if (blocked) {
      setPending(null)
      return
    }
    if (pendingTargetStale) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: STALE_FEEDBACK_MSG, clearPending: true })
    }
  }, [blocked, pending, pendingStale, pendingTargetStale, pendingContextStale])

  // 就近定位并做视口防溢出夹紧。
  useIsomorphicLayoutEffect(() => {
    if (!request || !node || typeof window === 'undefined') {
      setCoords(null)
      return
    }
    if (!barRef.current) return
    setCoords(clampBarCoords(request.clientX, request.clientY, barRef.current))
  }, [request, node, pending !== null, feedback !== null])

  const handleClose = useCallback(() => {
    if (submittingRef.current) return
    onClose()
  }, [onClose])

  useEffect(() => {
    if (!request || !node || typeof document === 'undefined' || typeof window === 'undefined') return
    const onPointerDown = (event: Event) => {
      if (submittingRef.current) return
      const targetNode = event.target as Node | null
      if (barRef.current?.contains(targetNode)) return
      if (confirmRef.current?.contains(targetNode)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (submittingRef.current) return
      if (pending !== null) setPending(null)
      else onClose()
    }
    const onResize = () => {
      if (barRef.current) setCoords(clampBarCoords(request.clientX, request.clientY, barRef.current))
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [request, node, pending, onClose])

  if (!request || !screen || !node) return null
  const context = switchContext(screen.id, node, authKey, expectedTagsEtag, expectedScreenRevision)

  const fullPanelId = resolveFullFaceplateId(request.faceplateId, node, manifest, mode, pushWriteAllowed)

  function enterConfirm(
    actionSlot: string,
    value: boolean | number,
    actionLabel: string,
    confirmPrompt: string,
    tone: PendingAction['tone'] = 'primary',
  ) {
    if (blocked || busy || submittingRef.current || !screen || !node) return
    if (actionSlot === 'cmdClose' && policy.cmdClose?.reason || actionSlot === 'cmdOpen' && policy.cmdOpen?.reason) return
    if (mode === 'push' && !pushWriteAllowed) return
    const tagId = node.tagBindings[actionSlot]
    if (!tagId) return
    setFeedback(null)
    setPending({
      screenId: screen.id,
      nodeId: node.id,
      widgetId: node.widgetId,
      mode,
      actionSlot,
      tagId,
      value,
      actionLabel,
      confirmPrompt,
      tone,
      nodeLabel,
      interlockTag,
      bindingSignature,
      configSignature,
      configEpoch,
      frozenTagsEtag: expectedTagsEtag ?? null,
      frozenScreenRevision: expectedScreenRevision ?? null,
      frozenAuthKey: authKey,
      clientCommandId: newClientCommandId(),
    })
  }

  function nudgeNumeric(direction: -1 | 1) {
    if (blocked || busy || numericConfig.issue !== undefined) return
    const base = parseDraft() ?? numericCurrent ?? numericConfig.min
    const next = Math.min(numericConfig.max, Math.max(numericConfig.min, base + direction * numericConfig.step))
    const precision = Math.min(6, Math.max(numericConfig.decimals, decimalPlaces(numericConfig.step)))
    setDraft(String(Number(next.toFixed(precision))))
  }

  function handleNumericNext() {
    if (blocked || busy) return
    const parsed = parseDraft()
    if (parsed === undefined) return
    const displayVal = `${parsed}${unit ? ` ${unit}` : ''}`
    enterConfirm('cmd', parsed, `设定 ${displayVal}`, `确认将 ${nodeLabel} 设定为 ${displayVal}？`, 'primary')
  }

  function handleNumericKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault()
      handleNumericNext()
    }
  }

  async function confirmAndWrite(item: PendingAction) {
    if (submittingRef.current) return
    const current = latest.current
    if (current.pending !== item) return
    if (current.pendingContextChanged(item)) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: CONFIRM_CONTEXT_CHANGED_MSG, clearPending: true })
      onNotify?.('warn', CONFIRM_CONTEXT_CHANGED_MSG)
      return
    }
    if (current.versionContextMissing) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: CONFIG_NOT_READY_MSG, clearPending: true })
      onNotify?.('warn', CONFIG_NOT_READY_MSG)
      return
    }
    if (current.pendingChanged(item) || (item.mode === 'push' && !current.pushWriteAllowed)) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: STALE_PENDING_MSG, clearPending: true })
      onNotify?.('warn', STALE_PENDING_MSG)
      return
    }
    if (current.blocked) {
      setPending(null)
      const message = current.warning ?? '当前状态不允许下发控制指令'
      setFeedback({ kind: 'blocked', toast: 'warn', message, clearPending: true })
      onNotify?.('warn', message)
      return
    }
    if (!current.targetStillOpposite(item)) {
      setPending(null)
      setFeedback({ kind: 'blocked', toast: 'warn', message: STALE_FEEDBACK_MSG, clearPending: true })
      onNotify?.('warn', STALE_FEEDBACK_MSG)
      return
    }
    if (item.mode === 'numeric' && typeof item.value === 'number') {
      const issue = current.numericIssueOf(item.value)
      if (issue !== undefined) {
        setPending(null)
        setFeedback({ kind: 'blocked', toast: 'warn', message: issue, clearPending: true })
        onNotify?.('warn', issue)
        return
      }
    }

    submittingRef.current = true
    setBusy(true)
    const sentKey = activeKeyRef.current
    try {
      const response = await writeCommand({
        tagId: item.tagId,
        value: item.value,
        confirmed: true,
        screenId: item.screenId,
        nodeId: item.nodeId,
        reason: REASON,
        ...(item.interlockTag !== undefined ? { interlockTag: item.interlockTag } : {}),
        clientCommandId: item.clientCommandId,
        ...(controlCatalog ? { expectedDataSourceMode: controlCatalog.live ? 'live' : 'simulator' } : {}),
        // 只提交进入确认时冻结的版本快照，绝不读取更新后的新版本。
        ...(item.frozenTagsEtag !== null ? { expectedTagsEtag: item.frozenTagsEtag } : {}),
        ...(item.frozenScreenRevision !== null ? { expectedScreenRevision: item.frozenScreenRevision } : {}),
      })
      const outcome = describeQuickWriteResponse(response, item.actionLabel)
      if (response.ok && node && (item.mode === 'switch' || item.mode === 'switch-pair')) {
        outcome.position = positionReceipt(context, node, item.actionSlot === 'cmdClose', values.status, response)
      }
      if (mountedRef.current && activeKeyRef.current === sentKey) {
        setFeedback(outcome)
        if (outcome.clearPending) setPending(null)
      }
      onNotify?.(outcome.toast, outcome.message)
    } catch (error) {
      const outcome = describeQuickWriteError(error)
      if (mountedRef.current && activeKeyRef.current === sentKey) {
        setFeedback(outcome)
        if (outcome.clearPending) setPending(null)
      }
      onNotify?.(outcome.toast, outcome.message)
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }

  function openFull() {
    if (!fullPanelId || busy || !node) return
    onOpenFullPanel(fullPanelId, node.id)
    onClose()
  }

  const barStyle: CSSProperties = coords
    ? { left: `${coords.left}px`, top: `${coords.top}px` }
    : { left: `${request.clientX + 10}px`, top: `${request.clientY + 10}px` }

  const showAuthBanner = isControlMode && !effectiveReadonly && auth.ready && !canControl

  const barContent = (
    <div
      ref={barRef}
      className="hmi-quick-bar"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      style={barStyle}
      onContextMenu={(event) => event.preventDefault()}
    >
      <header className="hmi-quick-bar__head">
        <div className="hmi-quick-bar__title">
          <span className="hmi-quick-bar__tag" id={titleId}>{nodeLabel}</span>
          <span className="hmi-quick-bar__kind">{(node.equipmentId && controlCatalog?.equipmentNames?.get(node.equipmentId)) || (kindLabel)}</span>
        </div>
        {(mode === 'switch' || mode === 'switch-pair') && (
          <span
            className="hmi-quick-bar__pill"
            data-state={statusClosed === undefined ? 'unknown' : statusClosed ? 'closed' : 'open'}
          >
            {statusClosed === undefined ? '? 未知' : statusClosed ? '● 已合' : '○ 已分'}
          </span>
        )}
        {mode === 'toggle' && (
          <span
            className="hmi-quick-bar__pill"
            data-state={stateOn === undefined ? 'unknown' : stateOn ? 'on' : 'off'}
          >
            {stateOn === undefined ? '? 未知' : stateOn ? `● ${onText}` : `○ ${offText}`}
          </span>
        )}
        <button
          type="button"
          className="hmi-quick-bar__close"
          aria-label="关闭快捷栏"
          disabled={busy}
          onClick={handleClose}
        >
          <IconClose size={13} />
        </button>
      </header>

      <div className="hmi-quick-bar__body">
        {isControlMode && !restriction && <ControlConditions policy={policy} close={closeText} open={openText} />}
        {showAuthBanner && (
          <div className="hmi-quick-bar__alert hmi-quick-bar__alert--auth" role="alert">
            <IconLock size={14} />
            <div className="hmi-quick-bar__alert-content">
              <strong>{authHint}</strong>
              <button
                type="button"
                className="hmi-btn hmi-btn--tiny hmi-btn--outline"
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('hmi:request-login', { detail: { hint: authHint } }))
                }}
              >
                立即登录
              </button>
            </div>
          </div>
        )}

        {warning && (
          <div className="hmi-quick-bar__alert hmi-quick-bar__alert--warn" role="alert">
            <IconWarning size={14} />
            <div className="hmi-quick-bar__alert-content">
              <strong>{warning}</strong>
              {interlockActive && interlockBound && (
                <span className="hmi-quick-bar__mono">interlock: {interlockTag}</span>
              )}
            </div>
          </div>
        )}

        {mode === 'trend' ? (
          <div className="hmi-quick-bar__trend">
            <div className="hmi-quick-bar__reading">
              <span className="hmi-quick-bar__reading-val tabular-nums">
                {formatTagValue(values.value, { unit, decimals })}
              </span>
              <span className="hmi-quick-bar__quality" data-quality={values.value?.quality ?? 'bad'}>
                {values.value?.quality ?? 'unbound'}
              </span>
            </div>
            <button
              type="button"
              className="hmi-quick-bar__btn hmi-quick-bar__btn--primary"
              disabled={!valueTag}
              onClick={() => {
                onOpenFullPanel(TREND_FACEPLATE_ID, node.id)
                onClose()
              }}
            >
              <IconPulse size={14} />
              <span>{valueTag ? '查看历史趋势' : '未绑定遥测变量'}</span>
            </button>
          </div>
        ) : mode === 'inspect' ? (
          <div className="hmi-quick-bar__inspect">
            {Object.keys(bindings).length === 0 ? (
              <p className="hmi-quick-bar__note">该控件未绑定运行变量。</p>
            ) : (
              <dl className="hmi-quick-bar__kv">
                {Object.entries(bindings).map(([slot, tagId]) => (
                  <div key={slot} className="hmi-quick-bar__kv-row">
                    <dt>{manifest?.tagSlots[slot]?.label ?? slot}</dt>
                    <dd className="tabular-nums">
                      <span>{valueBadgeText(values[slot])}</span>
                      <span className="hmi-quick-bar__mono">{tagId}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        ) : mode === 'push' && !pushWriteAllowed ? (
          <p className="hmi-quick-bar__note">
            该按钮当前配置为{pushAction === 'open-popup' ? '打开弹窗' : pushAction === 'navigate' ? '切换画面' : '非写入'}动作，不支持经快捷栏或完整控制面板执行写指令。
          </p>
        ) : effectiveReadonly ? (
          <>
            {mode === 'numeric' && <span className="hmi-quick-bar__note">当前值　<b>
              {numericCurrent === undefined ? '—' : `${numericCurrent} ${unit}`}
            </b></span>}
            {mode === 'selector' && <span className="hmi-quick-bar__note">当前档位　<b>
              {positionIndex === undefined ? '未知' : options[positionIndex]}
            </b></span>}
            {mode === 'push' && <span className="hmi-quick-bar__note">动作反馈　<b>
              {!feedbackTag ? '未绑定' : values.feedback?.id === feedbackTag && typeof values.feedback.value === 'boolean'
                ? valueBadgeText(values.feedback) : '未知'}
            </b></span>}
            <p className="hmi-quick-bar__note">{restriction ?? '当前为只读模式，仅可查看状态。'}</p>
          </>
        ) : mode === 'switch' || mode === 'switch-pair' ? (
          cmdCloseTag === undefined && cmdOpenTag === undefined ? (
            <p className="hmi-quick-bar__note">未绑定合闸 / 分闸写点位，仅可查看状态。</p>
          ) : (
            <div className="hmi-quick-bar__grid2">
              <button
                type="button"
                className="hmi-quick-bar__btn"
                data-tone="close"
                disabled={
                  blocked || busy || !!policy.cmdClose?.reason || cmdCloseTag === undefined ||
                  (mode === 'switch-pair' && statusClosed === true)
                }
                onClick={() => enterConfirm('cmdClose', true, closeText, `确认${closeText} ${nodeLabel}？`, 'close')}
              >
                {closeText}
              </button>
              <button
                type="button"
                className="hmi-quick-bar__btn"
                data-tone="open"
                disabled={
                  blocked || busy || !!policy.cmdOpen?.reason || cmdOpenTag === undefined ||
                  (mode === 'switch-pair' && statusClosed === false)
                }
                onClick={() => enterConfirm(
                  'cmdOpen',
                  cmdCloseTag !== undefined && cmdCloseTag === cmdOpenTag ? false : true,
                  openText,
                  `确认${openText} ${nodeLabel}？`,
                  'open',
                )}
              >
                {openText}
              </button>
            </div>
          )
        ) : mode === 'toggle' ? (
          cmdTag === undefined ? (
            <p className="hmi-quick-bar__note">未绑定切换指令写点位，无法操作。</p>
          ) : (
            <div className="hmi-quick-bar__grid2">
              <button
                type="button"
                className="hmi-quick-bar__btn"
                data-tone="close"
                disabled={blocked || busy || stateOn === true}
                onClick={() => enterConfirm('cmd', true, onText, `确认${onText} ${nodeLabel}？`, 'primary')}
              >
                {onText}
              </button>
              <button
                type="button"
                className="hmi-quick-bar__btn"
                data-tone="open"
                disabled={blocked || busy || stateOn === false}
                onClick={() => enterConfirm('cmd', false, offText, `确认${offText} ${nodeLabel}？`, 'open')}
              >
                {offText}
              </button>
            </div>
          )
        ) : mode === 'push' ? (
          cmdTag === undefined ? (
            <p className="hmi-quick-bar__note">未绑定操作指令写点位，无法触发。</p>
          ) : (
            <button
              type="button"
              className="hmi-quick-bar__btn hmi-quick-bar__btn--primary"
              disabled={blocked || busy}
              onClick={() => enterConfirm('cmd', pushWriteValue, nodeLabel, pushConfirmPrompt, 'primary')}
            >
              执行「{nodeLabel}」
            </button>
          )
        ) : mode === 'selector' ? (
          cmdTag === undefined || options.length === 0 ? (
            <p className="hmi-quick-bar__note">
              {cmdTag === undefined ? '未绑定档位写点位，无法切换。' : '未配置可选档位。'}
            </p>
          ) : (
            <div className="hmi-quick-bar__selector">
              <div className="hmi-quick-bar__submeta">
                当前档位：<b>{positionIndex !== undefined ? options[positionIndex] : valueBadgeText(values.position)}</b>
              </div>
              <div className="hmi-quick-bar__options">
                {options.map((option, index) => (
                  <button
                    key={`${index}-${option}`}
                    type="button"
                    className="hmi-quick-bar__btn"
                    data-current={positionIndex === index ? 'true' : undefined}
                    disabled={blocked || busy}
                    onClick={() =>
                      enterConfirm('cmd', index, `切换至「${option}」`, `确认将 ${nodeLabel} 切换至「${option}」？`, 'primary')}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          )
        ) : mode === 'numeric' ? (
          cmdTag === undefined ? (
            <p className="hmi-quick-bar__note">未绑定设定值写点位，无法下发。</p>
          ) : (
            <div className="hmi-quick-bar__numeric">
              <div className="hmi-quick-bar__submeta tabular-nums">
                <span>范围 {numericConfig.min} ~ {numericConfig.max}{unit ? ` ${unit}` : ''}</span>
                {numericCurrent !== undefined && <span>当前 {numericCurrent}{unit ? ` ${unit}` : ''}</span>}
              </div>
              <div className="hmi-quick-bar__num-row">
                <button
                  type="button"
                  className="hmi-quick-bar__step"
                  aria-label="减小"
                  disabled={blocked || busy || numericConfig.issue !== undefined}
                  onClick={() => nudgeNumeric(-1)}
                >
                  −
                </button>
                <input
                  className="hmi-quick-bar__input tabular-nums"
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${nodeLabel}设定值`}
                  placeholder={`${numericConfig.min} ~ ${numericConfig.max}`}
                  disabled={blocked || busy || numericConfig.issue !== undefined}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleNumericKeyDown}
                />
                {unit && <span className="hmi-quick-bar__unit">{unit}</span>}
                <button
                  type="button"
                  className="hmi-quick-bar__step"
                  aria-label="增大"
                  disabled={blocked || busy || numericConfig.issue !== undefined}
                  onClick={() => nudgeNumeric(1)}
                >
                  +
                </button>
                <button
                  type="button"
                  className="hmi-quick-bar__btn hmi-quick-bar__btn--primary hmi-quick-bar__send"
                  disabled={blocked || busy || parseDraft() === undefined}
                  onClick={handleNumericNext}
                >
                  下发
                </button>
              </div>
              {draftIssue() && (
                <p className="hmi-quick-bar__error" role="alert">{draftIssue()}</p>
              )}
            </div>
          )
        ) : null}

        {feedback && (!feedback.position || (feedback.position.context === context && !disconnected && !reloading && !effectiveReadonly)) && (
          <div
            className="hmi-quick-bar__result"
            data-kind={feedback.position ? 'position' : feedback.kind}
            role={feedback.kind === 'state_unknown' ? 'alert' : 'status'}
          >
            {feedback.kind === 'state_unknown' && <IconWarning size={15} className="hmi-quick-bar__result-icon" />}
            <div className="hmi-quick-bar__result-body">
              <span>{feedback.message}</span>
              {feedback.position && <SwitchPositionNotice key={feedback.requestId} receipt={feedback.position} sample={values.status} />}
              {feedback.requestId && <code className="hmi-quick-bar__mono">{feedback.requestId}</code>}
            </div>
          </div>
        )}
      </div>

      {fullPanelId && fullPanelId !== TREND_FACEPLATE_ID && (
        <footer className="hmi-quick-bar__foot">
          <button
            type="button"
            className="hmi-quick-bar__full"
            disabled={busy}
            onClick={openFull}
          >
            <IconSliders size={13} />
            <span>完整控制面板…</span>
          </button>
        </footer>
      )}
    </div>
  )

  // 所有控制写动作必经居中二次确认弹窗，绝不直接下发。
  const confirmModal = pending !== null
    ? renderConfirmModal({
        title: '控制指令二次确认',
        subtitle: kindLabel ? `${nodeLabel} · ${kindLabel}` : nodeLabel,
        ariaLabel: '二次确认',
        role: 'alertdialog',
        tone: pending.tone === 'close' ? 'danger' : 'warn',
        icon: 'warning',
        elevated: true,
        busy,
        splitFooter: true,
        backdropRef: confirmRef,
        message: pending.confirmPrompt,
        onCancel: () => { if (!busy) setPending(null) },
        children: (
          <div className="hmi-confirm-modal__detail">
            写点 <code>{pending.tagId}</code> · 值 <b className="tabular-nums">{String(pending.value)}</b>
          </div>
        ),
        footer: (
          <>
            <button
              type="button"
              className="hmi-btn"
              disabled={busy}
              autoFocus
              onClick={() => setPending(null)}
            >
              取消
            </button>
            <button
              type="button"
              className={pending.tone === 'close' ? 'hmi-btn hmi-btn--danger' : 'hmi-btn hmi-btn--primary'}
              data-tone={pending.tone}
              disabled={busy || blocked || pendingStale || pendingTargetStale || pendingContextStale}
              onClick={() => void confirmAndWrite(pending)}
            >
              {busy ? '下发中…' : '确认执行'}
            </button>
          </>
        ),
      })
    : null

  const overlay = confirmModal ? <>{barContent}{confirmModal}</> : barContent

  return typeof document !== 'undefined' && document.body
    ? createPortal(overlay, document.body)
    : overlay
}
