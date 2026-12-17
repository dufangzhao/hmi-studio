import { ButtonTitleTooltips, Tooltip } from '../components/Tooltip'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ClipboardEvent as ReactClipboardEvent, Dispatch, DragEvent as ReactDragEvent,
  KeyboardEvent as ReactKeyboardEvent, SetStateAction,
} from 'react'
import type {
  AiChatMessage, AiChatRequest, AiChatResponse, AiConfigView, ScreenProposal, ScreenJson, TagsProposal, ToolCallTrace,
} from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import {
  IconArrowUp, IconCheck, IconClose, IconError, IconFile, IconLayers, IconLock, IconPick, IconPlus, IconRefresh, IconSliders,
  IconSparkle, IconStop, IconWarning,
} from '../app/icons'
import { AiModelPicker } from './AiModelPicker'
import {
  AI_ATTACHMENT_ACCEPT, attachmentMediaType, attachmentName, formatFileSize, isImageAttachment, readAttachmentFile,
  toChatAttachments, toTurnAttachments, validateAttachment,
} from './attachments'
import type { AiPendingAttachment, AiTurnAttachment } from './attachments'
import { ProposalDiffCard, TagsProposalDiffCard } from './ProposalDiffCard'
import {
  isScreenProposalStale, screenBaselineSignature, STALE_SCREEN_PROPOSAL, STALE_TAGS_PROPOSAL, tagsProposalIfMatch,
} from './proposalBaseline'
import type { ScreenProposalBaseline } from './proposalBaseline'
import './ai.css'

export type AiApplyState = 'idle' | 'pending' | 'applied' | 'stale' | { signature: string }

/** 编辑态AI 引用的显示信息。请求只传 ID 和实时草稿。 */
export interface AiSelectedNode {
  id: string
  name: string
  widgetName?: string | null
  screenId?: string | null
  widgetId?: string | null
  /** 草稿里的原始标签，名称已按 label → text → 控件名回退。 */
  label?: string | null
  locked?: boolean
  slots?: readonly AiSelectedSlot[]
}

/** 上下文条展开详情：槽位名称 + 实际绑定点位；未绑定点位保留 null。 */
export interface AiSelectedSlot {
  slot: string
  label: string
  tagId: string | null
}

export interface AiChatTurn {
  id: string
  question: string
  /** 本轮已发送的附件摘要；只有名称/类型/大小/缩略图，绝不重放二进制。 */
  attachments?: readonly AiTurnAttachment[]
  screenBaseline: ScreenProposalBaseline
  answer: AiChatResponse | null
  error: string | null
}

export interface AiSidebarProps {
  /** 运行态为右侧停靠抽屉；编辑态在 `EditorShell` 右侧显示。 */
  variant: 'drawer' | 'panel'
  sessionSignal?: AbortSignal
  config: AiConfigView | null
  configLoading?: boolean
  /** 当前活动画面 ID；对话与提案同屏校验都以它为准。 */
  activeScreenId: string | null
  /** 仅包含通过「选择元素」明确指定的引用，按选择顺序排列。 */
  selectedNodes?: readonly AiSelectedNode[]
  onRemoveSelectedNode?: (nodeId: string) => void
  onClearSelectedNodes?: () => void
  picking?: boolean
  onTogglePick?: () => void
  readRequestScreen: () => { screen: ScreenJson; etag: string | null } | null
  currentBaseline: ScreenProposalBaseline | null
  tagsEtag: string | null
  turns: readonly AiChatTurn[]
  setTurns: Dispatch<SetStateAction<readonly AiChatTurn[]>>
  applyStates?: Readonly<Record<string, AiApplyState>>
  onClose?: () => void
  onOpenSettings: () => void
  onApplyScreen: (proposal: ScreenProposal, baseline: ScreenProposalBaseline, key: string) => void
  onApplyTags: (proposal: TagsProposal, key: string) => void
  onNotify?: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
  /** 权限收紧时由壳层置位，立即中止在途请求并清空待应用状态。 */
  disabled?: boolean
  /**
   * 模型设置模态是否打开：只冻结新的发送入口，不中止在途对话、不清空历史。
   * 与 `disabled` 分离，避免把“打开设置”误当成登出。
   */
  settingsOpen?: boolean
  /**
   * 编辑态面板未发送文字的受控值：由壳层按「编辑会话 + 画面」持有。
   * 切到属性页会卸载本组件，草稿仍在壳层，回来时原样恢复（含换行与空格）。
   * 运行态抽屉不传，继续使用组件内 state，绝不携带编辑态文字。
   */
  draft?: string
  /** 与 `draft` 成对的草稿变更回调；仅编辑态面板生效。 */
  onDraftChange?: (value: string) => void
  /**
   * 待发送附件：编辑态由壳层按「编辑会话 + 画面」持有，切属性页返回后仍在；
   * 运行态抽屉也可由壳层统一管理，避免关闭/重开时跨上下文携带旧文件。
   * 不传时退化为组件内 state（独立预览与单测）。
   */
  attachments?: readonly AiPendingAttachment[]
  onAttachmentsChange?: (next: readonly AiPendingAttachment[]) => void
  /**
   * 本次对话的临时模型选择；null 表示沿用配置中的默认模型。
   * 只影响后续 `/api/ai/chat` 请求，不保存共享设置。
   */
  selectedModel?: string | null
  onSelectedModelChange?: (model: string | null) => void
}

const TITLE = 'AI 助手'

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 右侧内嵌 AI 对话侧栏。
 *
 * - `variant='drawer'`：运行态右侧 `380px` 停靠抽屉（`z-index: 35`，与其它抽屉互斥）。
 * - `variant='panel'`：编辑态右侧栏AI 助手，占满 `EditorShell` 分配的 384px 栏位。
 *
 * 安全约定：助手回复与工具摘要一律以 React 文本节点渲染，禁止 `dangerouslySetInnerHTML`；
 * 发送时编辑态才附带 `currentDraftScreen` 与选中节点，运行态绝不外发本地草稿或编辑选择，
 * 也绝不显示编辑态遗留的上下文条。
 */
export function AiSidebar({
  variant, sessionSignal, config, configLoading = false, activeScreenId, selectedNodes = [],
  onRemoveSelectedNode, onClearSelectedNodes, picking = false, onTogglePick,
  readRequestScreen, currentBaseline, tagsEtag, turns, setTurns,
  applyStates = {}, onClose, onOpenSettings, onApplyScreen, onApplyTags, onNotify, disabled = false,
  settingsOpen = false, draft, onDraftChange,
  attachments: attachmentsProp, onAttachmentsChange, selectedModel: selectedModelProp, onSelectedModelChange,
}: AiSidebarProps) {
  const [localInput, setLocalInput] = useState('')
  /**
   * 编辑态面板改为受控：文字由壳层持有，关闭助手后回来不丢。
   * 运行态抽屉保持原组件内 state，底部输入不会继承编辑态草稿。
   */
  const controlled = variant === 'panel' && typeof draft === 'string' && onDraftChange !== undefined
  const input = controlled ? draft : localInput
  const updateInput = useCallback((next: string) => {
    if (controlled) onDraftChange?.(next)
    else setLocalInput(next)
  }, [controlled, onDraftChange])
  const [localAttachments, setLocalAttachments] = useState<readonly AiPendingAttachment[]>([])
  const pendingAttachments = attachmentsProp ?? localAttachments
  const updateAttachments = onAttachmentsChange ?? setLocalAttachments
  const [localModel, setLocalModel] = useState<string | null>(null)
  const selectedModel = selectedModelProp !== undefined ? selectedModelProp : localModel
  const updateSelectedModel = onSelectedModelChange ?? setLocalModel
  const [sending, setSending] = useState(false)
  const [reading, setReading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  // 异步读取/合并时始终以最新 props 为准，避免旧闭包把已移除或已发送文件“复活”。
  const attachmentsRef = useRef<readonly AiPendingAttachment[]>(pendingAttachments)
  attachmentsRef.current = pendingAttachments
  const commitAttachments = useCallback((next: readonly AiPendingAttachment[]) => {
    attachmentsRef.current = next
    updateAttachments(next)
  }, [updateAttachments])
  const selectedModelRef = useRef<string | null>(selectedModel)
  selectedModelRef.current = selectedModel
  const readingRef = useRef(false)
  const readingToken = useRef(0)
  const attachmentEpoch = useRef(0)
  const removedAttachmentIds = useRef(new Set<string>())
  const mountedRef = useRef(true)
  const composingRef = useRef(false)
  const compositionEndAt = useRef(0)
  // 异步读取完成时用渲染期最新上下文复核，避免切屏/换会话的瞬间把旧文件带过去。
  const contextRef = useRef(`${variant}:${activeScreenId}`)
  contextRef.current = `${variant}:${activeScreenId}`
  // 发送入口用 ref 读取最新锁状态：旧事件闭包（同一 tick 内、重渲染前）也不能绕开设置模态。
  const settingsOpenRef = useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen

  const configuredModel = config?.model?.trim() || null
  const activeModel = selectedModel ?? configuredModel
  const modelReady = config?.configured === true && Boolean(config.baseUrl) && Boolean(activeModel)

  // 权限收紧 / 卸载：立即中止在途请求，避免把已失去权限的会话继续留在屏幕上。
  useEffect(() => {
    if (!disabled) return
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
    updateInput('')
    setTurns([])
    attachmentEpoch.current += 1
    readingToken.current += 1
    readingRef.current = false
    removedAttachmentIds.current.clear()
    setReading(false)
    commitAttachments([])
    updateSelectedModel(null)
  }, [commitAttachments, disabled, setTurns, updateInput, updateSelectedModel])

  useEffect(() => {
    const abortRequest = () => {
      const controller = abortRef.current
      abortRef.current = null
      controller?.abort()
      // 会话撤销后，仍在读取的文件与列表请求都不得在回来时复活。
      attachmentEpoch.current += 1
      readingToken.current += 1
      readingRef.current = false
    }
    sessionSignal?.addEventListener('abort', abortRequest)
    return () => {
      sessionSignal?.removeEventListener('abort', abortRequest)
      abortRequest()
    }
  }, [sessionSignal])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      attachmentEpoch.current += 1
      readingToken.current += 1
      readingRef.current = false
    }
  }, [])

  // 运行抽屉在切画面时可以保持打开，未发文字与附件都只属于原画面。
  // 受控状态由壳层按作用域清理；未受控的独立实例在这里自行清空。
  useEffect(() => {
    attachmentEpoch.current += 1
    readingToken.current += 1
    readingRef.current = false
    removedAttachmentIds.current.clear()
    setReading(false)
    setDragging(false)
    setLocalInput('')
    if (attachmentsProp === undefined) setLocalAttachments([])
    if (selectedModelProp === undefined) setLocalModel(null)
    // 仅在上下文切换时清理，附件数组的普通增删不触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variant, activeScreenId])

  // 输入框随内容自然增高，超过上限后改为内部滚动；清空后自动回落。
  useEffect(() => {
    const node = inputRef.current
    if (!node) return
    node.style.height = 'auto'
    const limit = 148
    const nextHeight = Math.min(node.scrollHeight || 24, limit)
    node.style.height = `${nextHeight}px`
    node.style.overflowY = (node.scrollHeight || 0) > limit ? 'auto' : 'hidden'
  }, [input])

  useEffect(() => {
    const node = scroller.current
    if (node) node.scrollTop = node.scrollHeight
  }, [turns, sending])

  const history = useMemo<AiChatMessage[]>(() => {
    const messages: AiChatMessage[] = []
    for (const turn of turns) {
      // 历史只带原文与文件名，不重复上传旧附件二进制；纯附件轮次也不会变成空白消息。
      const parts: string[] = []
      if (turn.question.trim()) parts.push(turn.question)
      const names = turn.attachments?.map((file) => file.name) ?? []
      if (names.length > 0) parts.push(`附件：${names.join('、')}`)
      if (parts.length > 0) messages.push({ role: 'user', content: parts.join('\n') })
      if (turn.answer?.reply) messages.push({ role: 'assistant', content: turn.answer.reply })
    }
    return messages
  }, [turns])

  const send = useCallback(async (question: string) => {
    const text = question.trim()
    const snapshot = attachmentsRef.current.filter((file) => !removedAttachmentIds.current.has(file.id))
    // 设置模态打开只拦截“新发送”，在途请求的取消与生命周期保持不变。
    if (settingsOpenRef.current || abortRef.current || disabled || sessionSignal?.aborted) return
    if (text.length === 0 && snapshot.length === 0) return
    if (readingRef.current) {
      onNotify?.('附件正在读取，请稍候再发送。', 'warn')
      return
    }
    if (!modelReady) {
      onNotify?.('请先在「设置」中配置模型接口。', 'warn')
      onOpenSettings()
      return
    }
    const source = readRequestScreen()
    if (!source || source.screen.id !== activeScreenId) {
      onNotify?.('当前没有活动画面，无法发起 AI 对话。', 'warn')
      return
    }
    // 只带仍属于此刻草稿的节点：切屏、删除或 AI 应用后，旧标识不再冒充当前目标。
    const ids: string[] = []
    if (variant === 'panel' && selectedNodes.length) {
      const counts = new Map<string, number>()
      for (const { id } of source.screen.nodes) counts.set(id, (counts.get(id) ?? 0) + 1)
      for (const node of selectedNodes) {
        if ((node.screenId != null && node.screenId !== source.screen.id) || counts.get(node.id) !== 1) {
          onNotify?.('指定的元素已不在当前草稿或编号重复，请重新选择后再发送。', 'warn')
          return
        }
        ids.push(node.id)
      }
    }
    const outgoing = toChatAttachments(snapshot)
    const turn: AiChatTurn = {
      id: newId('turn'), question: text,
      ...(snapshot.length > 0 ? { attachments: toTurnAttachments(snapshot) } : {}),
      answer: null, error: null,
      screenBaseline: { signature: screenBaselineSignature(source.screen), etag: source.etag },
    }
    setTurns((current) => [...current, turn])
    // 成功发送后清空同一份草稿与附件，重新打开助手时不再恢复。
    updateInput('')
    attachmentEpoch.current += 1
    readingToken.current += 1
    readingRef.current = false
    removedAttachmentIds.current.clear()
    setReading(false)
    commitAttachments([])
    setSending(true)
    const controller = new AbortController()
    abortRef.current = controller
    const model = selectedModelRef.current?.trim()
    const request: AiChatRequest = {
      messages: [...history, { role: 'user', content: text }],
      screenId: source.screen.id,
      ...(variant === 'panel'
        ? { selectedNodeId: ids.length === 1 ? ids[0] : null, selectedNodeIds: ids, currentDraftScreen: source.screen }
        : {}),
      ...(model ? { model } : {}),
      ...(outgoing.length > 0 ? { attachments: outgoing } : {}),
    }
    try {
      const answer = await apiClient.chatWithAi(request, controller.signal)
      if (!controller.signal.aborted) {
        setTurns((current) => current.map((item) => item.id === turn.id ? { ...item, answer } : item))
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      const message = describeChatError(cause, outgoing.length > 0)
      setTurns((current) => current.map((item) => item.id === turn.id ? { ...item, error: message } : item))
      onNotify?.(message, 'error')
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setSending(false)
      }
    }
  }, [activeScreenId, commitAttachments, disabled, history, modelReady, onNotify, onOpenSettings,
    readRequestScreen, selectedNodes, sessionSignal, setTurns, updateInput, variant])

  /** 顺序读取本批文件；中途清空/切屏后旧结果直接丢弃，不把已移除文件加回来。 */
  const addFiles = useCallback(async (files: readonly File[]) => {
    if (disabled || settingsOpenRef.current || sessionSignal?.aborted) return
    const candidates = Array.from(files)
    if (candidates.length === 0) return
    if (readingRef.current) {
      onNotify?.('上一批附件仍在读取，请稍候。', 'warn')
      return
    }
    const epoch = attachmentEpoch.current
    const token = readingToken.current + 1
    const context = contextRef.current
    readingToken.current = token
    readingRef.current = true
    setReading(true)
    const working = [...attachmentsRef.current]
    const accepted: AiPendingAttachment[] = []
    let firstError: string | null = null
    try {
      for (const file of candidates) {
        if (sessionSignal?.aborted || contextRef.current !== context) return
        const check = validateAttachment(file, working)
        if (!check.ok) {
          firstError ??= check.message ?? '附件不符合要求。'
          continue
        }
        try {
          const pending = await readAttachmentFile(file)
          if (!mountedRef.current || sessionSignal?.aborted || contextRef.current !== context ||
            epoch !== attachmentEpoch.current || token !== readingToken.current) return
          // 读取期间用户可能已移除文件；仍按当下列表复核一次总量与数量。
          const recheck = validateAttachment({ name: pending.name, size: pending.size }, working)
          if (!recheck.ok) {
            firstError ??= recheck.message ?? '附件不符合要求。'
            continue
          }
          working.push(pending)
          accepted.push(pending)
        } catch {
          firstError ??= `读取“${file.name || '附件'}”失败，请重试。`
        }
      }
    } finally {
      if (token === readingToken.current) {
        readingRef.current = false
        if (mountedRef.current) setReading(false)
      }
    }
    if (!mountedRef.current || sessionSignal?.aborted || contextRef.current !== context ||
      epoch !== attachmentEpoch.current || token !== readingToken.current) return
    if (accepted.length > 0) {
      const latest = attachmentsRef.current.filter((file) => !removedAttachmentIds.current.has(file.id))
      commitAttachments([...latest, ...accepted])
      removedAttachmentIds.current.clear()
    }
    if (firstError) onNotify?.(firstError, 'error')
  }, [commitAttachments, disabled, onNotify, sessionSignal])

  const removeAttachment = useCallback((id: string) => {
    removedAttachmentIds.current.add(id)
    const next = attachmentsRef.current.filter((file) => file.id !== id)
    commitAttachments(next)
  }, [commitAttachments])

  const handlePaste = useCallback((event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const supported = Array.from(event.clipboardData?.files ?? []).filter((file) =>
      file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp')
    if (supported.length === 0) return
    // 剪贴板里只有截图时才接管粘贴；普通文字粘贴保持浏览器默认行为。
    event.preventDefault()
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const named = supported.map((file, index) => new File(
      [file],
      attachmentName('', file.type, index).replace('粘贴的图片', `截图-${stamp}`),
      { type: file.type },
    ))
    void addFiles(named)
  }, [addFiles])

  const handleDrop = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    if (disabled || settingsOpenRef.current) return
    void addFiles(Array.from(event.dataTransfer?.files ?? []))
  }, [addFiles, disabled])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    // Ctrl / Meta / Alt 组合保留默认行为，绝不当作发送；Shift+Enter 由浏览器插入换行。
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const native = event.nativeEvent
    if (composingRef.current || native?.isComposing || native?.keyCode === 229 || event.keyCode === 229) return
    // Safari 在合成结束后偶尔仍派发一次 Enter：短暂窗口内不发送，避免选词就发。
    if (Date.now() - compositionEndAt.current < 50) return
    event.preventDefault()
    if (event.repeat) return
    if (settingsOpenRef.current) return
    void send(input)
  }, [input, send])

  const cancel = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
    setTurns((current) => current.map((turn, index) =>
      index === current.length - 1 && !turn.answer && !turn.error ? { ...turn, error: '已取消本次请求。' } : turn))
  }, [setTurns])

  const clear = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
    updateInput('')
    setTurns([])
    attachmentEpoch.current += 1
    readingToken.current += 1
    readingRef.current = false
    removedAttachmentIds.current.clear()
    setReading(false)
    commitAttachments([])
    updateSelectedModel(null)
  }, [commitAttachments, setTurns, updateInput, updateSelectedModel])

  const statusLabel = useMemo(() => {
    if (configLoading) return '读取模型状态…'
    if (!config || !config.configured || !config.baseUrl) return '未配置模型'
    if (!activeModel) return '未指定模型'
    // 模型名只在输入框底部显示一次；顶栏只报告就绪状态，避免窄侧栏重复占位。
    return '已就绪'
  }, [activeModel, config, configLoading])

  const statusTone = modelReady ? 'good' : 'warn'

  return (
    <aside
      className="hmi-ai"
      data-variant={variant}
      aria-label={TITLE}
      aria-disabled={disabled || undefined}
    >
      <header className="hmi-ai__head">
        <span className="hmi-ai__spark" aria-hidden="true"><IconSparkle size={15} /></span>
        <span className="hmi-ai__title">{TITLE}</span>
        <Tooltip content={modelReady ? '模型已就绪，打开模型设置' : '点击配置 OpenAI 兼容模型'}>
          <button
            type="button"
            className="hmi-ai__status"
            data-tone={statusTone}
            aria-label={`模型状态：${statusLabel}`}
            onClick={onOpenSettings}
          >
            <span className="hmi-ai__status-dot" aria-hidden="true" />
            <span className="hmi-ai__status-text">{statusLabel}</span>
          </button>
        </Tooltip>
        <Tooltip content="模型设置">
          <button
            type="button" className="hmi-icon-btn" aria-label="模型设置"
            data-ai-settings-trigger onClick={onOpenSettings}
          >
            <IconSliders size={14} />
          </button>
        </Tooltip>
        <Tooltip content="清空对话">
          <button
            type="button" className="hmi-icon-btn" aria-label="清空对话"
            disabled={!turns.length && !input && !sending && !reading && !pendingAttachments.length && !selectedModel} onClick={clear}
          >
            <IconRefresh size={14} />
          </button>
        </Tooltip>
        {onClose
          ? (
            <Tooltip content="关闭 AI 助手">
              <button type="button" className="hmi-icon-btn" aria-label="关闭 AI 助手" onClick={onClose}>
                <IconClose size={14} />
              </button>
            </Tooltip>
          )
          : null}
      </header>

      {!modelReady && !configLoading
        ? (
          <div className="hmi-ai__notice" role="status">
            <IconWarning size={13} />
            <span>
              {config?.configured && config.baseUrl
                ? '选择模型后即可发起对话。'
                : '配置模型接口后即可发起对话。'}
            </span>
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={onOpenSettings}>
              {config?.configured && config.baseUrl ? '模型设置' : '立即配置'}
            </button>
          </div>
        )
        : null}

      <div className="hmi-ai__stream" ref={scroller} aria-live="polite" aria-busy={sending || undefined}>
        {turns.map((turn) => {
          const screenKey = `${turn.id}:screen`
          const tagsKey = `${turn.id}:tags`
          const screenState = applyStates[screenKey]
          const screenProposal = turn.answer?.screenProposal
          const tagsProposal = turn.answer?.tagsProposal
          return (
            <article key={turn.id} className="hmi-ai__turn">
              <div className="hmi-ai__msg hmi-ai__msg--user">
                <div className="hmi-ai__user-stack">
                  {turn.attachments && turn.attachments.length > 0
                    ? (
                      <ul className="hmi-ai__sent-files" aria-label="已发送的附件">
                        {turn.attachments.map((file, index) => (
                          <Tooltip key={`${file.name}-${index}`} content={file.name}>
                            <li
                              className="hmi-ai__sent-file"
                              data-kind={isImageAttachment(file.mediaType) ? 'image' : 'file'}
                            >
                              {file.previewUrl
                                ? <img className="hmi-ai__sent-thumb" src={file.previewUrl} alt="" />
                                : <span className="hmi-ai__sent-icon" aria-hidden="true"><IconFile size={11} /></span>}
                              <span className="hmi-ai__sent-name">{file.name}</span>
                            </li>
                          </Tooltip>
                        ))}
                      </ul>
                    )
                    : null}
                  {turn.question
                    ? <div className="hmi-ai__bubble hmi-ai__bubble--user">{turn.question}</div>
                    : null}
                </div>
              </div>
              {turn.error
                ? (
                  <div className="hmi-ai__msg hmi-ai__msg--assistant">
                    <span className="hmi-ai__avatar hmi-ai__avatar--alert" aria-hidden="true">
                      <IconWarning size={12} />
                    </span>
                    <div className="hmi-ai__bubble hmi-ai__bubble--error" role="alert">{turn.error}</div>
                  </div>
                )
                : null}
              {turn.answer
                ? (
                  <div className="hmi-ai__msg hmi-ai__msg--assistant">
                    <span className="hmi-ai__avatar" aria-hidden="true"><IconSparkle size={12} /></span>
                    <div className="hmi-ai__msg-body">
                      <div className="hmi-ai__bubble hmi-ai__bubble--assistant">{turn.answer.reply}</div>
                      <ToolCalls traces={turn.answer.toolCalls} />
                      {(screenProposal || tagsProposal) && (
                        <ButtonTitleTooltips>
                          {screenProposal
                            ? (
                              <ProposalDiffCard
                                proposal={screenProposal}
                                activeScreenId={activeScreenId}
                                applied={typeof screenState === 'object' && screenState.signature === currentBaseline?.signature}
                                pending={screenState === 'pending'}
                                stale={disabled || !currentBaseline ||
                                  isScreenProposalStale(screenProposal, turn.screenBaseline, currentBaseline) ? STALE_SCREEN_PROPOSAL : undefined}
                                onApply={(proposal) => onApplyScreen(proposal, turn.screenBaseline, screenKey)}
                              />
                            )
                            : null}
                          {tagsProposal
                            ? (
                              <TagsProposalDiffCard
                                proposal={tagsProposal}
                                applied={applyStates[tagsKey] === 'applied'}
                                pending={applyStates[tagsKey] === 'pending'}
                                stale={disabled || applyStates[tagsKey] === 'stale' || !tagsProposalIfMatch(tagsProposal, tagsEtag)
                                  ? STALE_TAGS_PROPOSAL : undefined}
                                onApply={(proposal) => onApplyTags(proposal, tagsKey)}
                              />
                            )
                            : null}
                        </ButtonTitleTooltips>
                      )}
                    </div>
                  </div>
                )
                : null}
            </article>
          )
        })}

        {sending
          ? (
            <div className="hmi-ai__pending" role="status">
              <span className="hmi-ai__spinner" aria-hidden="true" />
              正在生成草案…
            </div>
          )
          : null}
      </div>

      <footer className="hmi-ai__composer">
        <div
          className="hmi-ai__composer-card"
          data-dragging={dragging ? 'true' : undefined}
          onDragOver={(event) => {
            if (disabled || settingsOpenRef.current) return
            if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
            setDragging(false)
          }}
          onDrop={handleDrop}
        >
          <input
            ref={fileInputRef}
            className="hmi-ai__file-input"
            type="file"
            multiple
            accept={AI_ATTACHMENT_ACCEPT}
            tabIndex={-1}
            aria-hidden="true"
            disabled={disabled || settingsOpen || reading}
            onChange={(event) => {
              const files = Array.from(event.target.files ?? [])
              // 允许再次选择同名文件：清空 value 后 change 事件才会重新触发。
              event.target.value = ''
              void addFiles(files)
            }}
          />

          {variant === 'panel' && (
            <section className="hmi-ai__context" aria-label="指定给 AI 的元素">
              {selectedNodes.length === 0
                ? <span className="hmi-ai__context-empty">点击下方“选择元素”，再到画布上点选要让 AI 处理的元素。</span>
                : (
                  <div className="hmi-ai__context-head">
                    <IconLayers size={13} />
                    <span aria-live="polite">已指定 {selectedNodes.length} 个元素</span>
                    {selectedNodes.length > 1 && onClearSelectedNodes && (
                      <button type="button" className="hmi-btn hmi-btn--link" onClick={onClearSelectedNodes}>清空</button>
                    )}
                  </div>
                )}
              {selectedNodes.map((context, index) => {
                const bindingCount = context.slots?.filter(({ tagId }) => tagId).length ?? 0
                return (
                  <div key={context.id} className="hmi-ai__context-chip">
                    <details className="hmi-ai__context-details">
                      <summary className="hmi-ai__context-summary" aria-label={`查看元素详情 ${context.name}（${context.id}）`}>
                        <span className="hmi-ai__context-index">{index + 1}</span>
                        <span className="hmi-ai__context-name">{context.name}</span>
                        <code className="hmi-ai__context-id">{context.id}</code>
                        {context.locked && <span aria-label="锁定"><IconLock size={11} /></span>}
                      </summary>
                      <dl className="hmi-ai__context-grid">
                        <dt>画面编号</dt>
                        <dd><code>{context.screenId ?? '—'}</code></dd>
                        <dt>元素编号</dt>
                        <dd><code>{context.id}</code></dd>
                        <dt>控件类型</dt>
                        <dd>
                          <code>{context.widgetId ?? '—'}</code>
                          {context.widgetName ? <span className="hmi-ai__context-sub">{context.widgetName}</span> : null}
                        </dd>
                        <dt>名称</dt>
                        <Tooltip content={context.label ?? context.name}><dd>{context.label || context.name}</dd></Tooltip>
                        <dt>关联变量</dt>
                        <dd>
                          {bindingCount > 0 && <span className="hmi-ai__context-count">{`${bindingCount} 项变量绑定`}</span>}
                          {context.slots && context.slots.length > 0
                            ? (
                              <ul className="hmi-ai__context-slots">
                                {context.slots.map((slot) => (
                                  <li key={slot.slot} className="hmi-ai__context-slot" data-bound={slot.tagId ? 'true' : 'false'}>
                                    <Tooltip content={slot.slot}><span className="hmi-ai__context-slot-name">{slot.label}</span></Tooltip>
                                    <Tooltip content={slot.tagId ?? '未绑定变量'}><code className="hmi-ai__context-tag">{slot.tagId ?? '未绑定变量'}</code></Tooltip>
                                  </li>
                                ))}
                              </ul>
                            )
                            : <span className="hmi-ai__context-empty-slot">未绑定变量</span>}
                        </dd>
                      </dl>
                    </details>
                    {onRemoveSelectedNode && (
                      <Tooltip content="移除引用">
                        <button type="button" className="hmi-icon-btn hmi-ai__context-remove"
                          aria-label={`移除元素 ${context.id}`} onClick={() => onRemoveSelectedNode(context.id)}>
                          <IconClose size={12} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                )
              })}
            </section>
          )}

          {pendingAttachments.length > 0
            ? (
              <ul className="hmi-ai__attachments" aria-label="待发送附件">
                {pendingAttachments.map((file) => (
                  <li
                    key={file.id}
                    className="hmi-ai__attachment"
                    data-kind={isImageAttachment(file.mediaType) ? 'image' : 'file'}
                  >
                    {file.previewUrl
                      ? <img className="hmi-ai__attachment-thumb" src={file.previewUrl} alt="" />
                      : (
                        <span className="hmi-ai__attachment-icon" aria-hidden="true">
                          <IconFile size={13} />
                        </span>
                      )}
                    <Tooltip content={file.name}><span className="hmi-ai__attachment-name">{file.name}</span></Tooltip>
                    <span className="hmi-ai__attachment-size">{formatFileSize(file.size)}</span>
                    <Tooltip content="移除附件">
                      <button
                        type="button"
                        className="hmi-icon-btn hmi-ai__attachment-remove"
                        aria-label={`移除附件 ${file.name}`}
                        onClick={() => removeAttachment(file.id)}
                      >
                        <IconClose size={11} />
                      </button>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            )
            : null}

          {reading
            ? <p className="hmi-ai__attachment-status" role="status">正在读取附件…</p>
            : null}

          <textarea
            ref={inputRef}
            className="hmi-ai__input"
            value={input}
            rows={1}
            placeholder="描述你想做的修改…"
            aria-label="给 AI 助手发消息"
            disabled={disabled || settingsOpen}
            onChange={(event) => updateInput(event.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => {
              composingRef.current = false
              compositionEndAt.current = Date.now()
            }}
          />

          <div className="hmi-ai__actions">
            <Tooltip content="添加附件">
              <button
                type="button"
                className="hmi-ai__tool"
                aria-label="添加附件"
                disabled={disabled || settingsOpen || reading}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconPlus size={16} />
              </button>
            </Tooltip>
            {variant === 'panel' && onTogglePick && (
              <Tooltip content={picking ? '再次点击或按 Esc 结束选择' : '在画布上选择一个或多个元素'}>
                <button
                  type="button"
                  className="hmi-ai__pick"
                  aria-label="选择元素"
                  aria-pressed={picking}
                  disabled={disabled || settingsOpen}
                  onClick={onTogglePick}
                >
                  <IconPick size={14} />
                  选择元素
                </button>
              </Tooltip>
            )}
            <AiModelPicker
              config={config}
              configLoading={configLoading}
              value={selectedModel}
              onChange={updateSelectedModel}
              onOpenSettings={onOpenSettings}
              disabled={disabled}
              settingsOpen={settingsOpen}
            />
            <span className="hmi-ai__actions-spacer" aria-hidden="true" />
            {sending
              ? (
                <Tooltip content="停止生成">
                  <button
                    type="button"
                    className="hmi-ai__send hmi-ai__send--stop"
                    aria-label="停止生成"
                    onClick={cancel}
                  >
                    <IconStop size={15} />
                  </button>
                </Tooltip>
              )
              : (
                <Tooltip content={settingsOpen ? '模型设置窗口打开中，关闭后可发送'
                    : !modelReady ? '请先配置模型'
                      : reading ? '附件正在读取，请稍候' : '发送'}>
                  <button
                    type="button"
                    className="hmi-ai__send"
                    aria-label="发送"
                    disabled={disabled || settingsOpen || reading || !modelReady ||
                      (input.trim().length === 0 && pendingAttachments.length === 0)}
                    onClick={() => { void send(input) }}
                  >
                    <IconArrowUp size={16} />
                  </button>
                </Tooltip>
              )}
          </div>
        </div>
      </footer>
    </aside>
  )
}

/**
 * 工具调用轨迹：原生 `<details>` 折叠。
 *
 * 明细始终在 DOM 中（浏览器负责隐藏），既便于读屏器与测试核对，
 * 也避免为折叠状态额外引入组件内 state。成功/失败直接来自每次调用的 `ok`。
 */
function ToolCalls({ traces }: { traces: readonly ToolCallTrace[] }) {
  if (traces.length === 0) return null
  const failed = traces.filter((trace) => !trace.ok).length
  return (
    <details className="hmi-ai-tools">
      <summary className="hmi-ai-tools__toggle">
        <span className="hmi-ai-tools__count">
          工具调用 {traces.length} 次
          {failed > 0
            ? <span className="hmi-badge hmi-badge--micro" data-tone="bad">{failed} 失败</span>
            : <span className="hmi-badge hmi-badge--micro" data-tone="good">全部成功</span>}
        </span>
        <span className="hmi-muted">明细</span>
      </summary>
      <ul className="hmi-ai-tools__list">
        {traces.map((trace, index) => (
          <li key={`${trace.name}-${index}`} className="hmi-ai-tools__row" data-ok={trace.ok}>
            <span className="hmi-ai-tools__icon" aria-hidden="true">
              {trace.ok ? <IconCheck size={11} /> : <IconError size={11} />}
            </span>
            <span className="hmi-ai-tools__name">{trace.name}</span>
            <span className="hmi-ai-tools__summary">{trace.summary}</span>
            <span className="hmi-ai-tools__state">{trace.ok ? '成功' : '失败'}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function describeChatError(cause: unknown, hasAttachments: boolean): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return 'AI 助手仅在 dev 模式下对工程师/管理员开放（403）。'
    if (cause.status === 400) {
      const detail = cause.detail as { message?: unknown } | undefined
      if (hasAttachments && typeof detail?.message === 'string' && detail.message.startsWith('attachments')) {
        return '附件无法读取，请检查文件格式和大小。文本文件请使用 UTF-8 编码。'
      }
      return typeof detail?.message === 'string' ? `请求不合法：${detail.message}` : '请求参数不合法（400）。'
    }
    if (hasAttachments && cause.status === 502) return '模型服务未能处理这条消息，请确认所选模型支持此类附件，或更换模型后重试。'
    if (cause.status === 502) return '模型服务不可用（502），请检查接口地址与密钥。'
    if (cause.status === 504) return '模型服务响应超时（504），可缩小修改范围后重试。'
    return `AI 对话失败（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) return `AI 对话失败：${cause.message}`
  return 'AI 对话失败，请稍后重试。'
}
