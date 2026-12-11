import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type {
  AiChatMessage, AiChatResponse, AiConfigView, ScreenProposal, ScreenJson, TagsProposal, ToolCallTrace,
} from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconCheck, IconClose, IconError, IconRefresh, IconSliders, IconWarning } from '../app/icons'
import { ProposalDiffCard, TagsProposalDiffCard } from './ProposalDiffCard'
import {
  isScreenProposalStale, screenBaselineSignature, STALE_SCREEN_PROPOSAL, STALE_TAGS_PROPOSAL, tagsProposalIfMatch,
} from './proposalBaseline'
import type { ScreenProposalBaseline } from './proposalBaseline'
import './ai.css'

export type AiApplyState = 'idle' | 'pending' | 'applied' | 'stale' | { signature: string }

export interface AiChatTurn {
  id: string
  question: string
  screenBaseline: ScreenProposalBaseline
  answer: AiChatResponse | null
  error: string | null
}

export interface AiSidebarProps {
  /** 运行态为右侧停靠抽屉；编辑态由 `EditorShell` 的分段 Tab 承载。 */
  variant: 'drawer' | 'panel'
  sessionSignal?: AbortSignal
  config: AiConfigView | null
  configLoading?: boolean
  /** 当前活动画面 ID；对话与提案同屏校验都以它为准。 */
  activeScreenId: string | null
  /** 编辑态附带选中节点；运行态不传。 */
  selectedNodeId?: string | null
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
}

const QUICK_PROMPTS: readonly string[] = [
  '给 3AH 母线新增电流数值框',
  '检查当前画面诊断错误',
  '把选中的断路器接到 2AH 母线',
  '为当前画面补充一段操作说明文本',
]

const TITLE = 'AI 助手'

function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 右侧内嵌 AI 对话侧栏。
 *
 * - `variant='drawer'`：运行态右侧 `380px` 停靠抽屉（`z-index: 35`，与其它抽屉互斥）。
 * - `variant='panel'`：编辑态右侧栏「AI 助手」Tab 内容，宽度随 `EditorShell` 分段切换。
 *
 * 安全约定：助手回复与工具摘要一律以 React 文本节点渲染，禁止 `dangerouslySetInnerHTML`；
 * 发送时编辑态才附带 `currentDraftScreen`，运行态绝不外发本地草稿。
 */
export function AiSidebar({
  variant, sessionSignal, config, configLoading = false, activeScreenId, selectedNodeId, readRequestScreen,
  currentBaseline, tagsEtag, turns, setTurns,
  applyStates = {}, onClose, onOpenSettings, onApplyScreen, onApplyTags, onNotify, disabled = false,
}: AiSidebarProps) {
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const modelReady = config?.configured === true && Boolean(config.baseUrl) && Boolean(config.model)

  // 权限收紧 / 卸载：立即中止在途请求，避免把已失去权限的会话继续留在屏幕上。
  useEffect(() => {
    if (!disabled) return
    abortRef.current?.abort()
    abortRef.current = null
    setSending(false)
    setInput('')
    setTurns([])
  }, [disabled, setTurns])

  useEffect(() => {
    const abortRequest = () => {
      const controller = abortRef.current
      abortRef.current = null
      controller?.abort()
    }
    sessionSignal?.addEventListener('abort', abortRequest)
    return () => {
      sessionSignal?.removeEventListener('abort', abortRequest)
      abortRequest()
    }
  }, [sessionSignal])

  useEffect(() => {
    const node = scroller.current
    if (node) node.scrollTop = node.scrollHeight
  }, [turns, sending])

  const history = useMemo<AiChatMessage[]>(() => {
    const messages: AiChatMessage[] = []
    for (const turn of turns) {
      messages.push({ role: 'user', content: turn.question })
      if (turn.answer?.reply) messages.push({ role: 'assistant', content: turn.answer.reply })
    }
    return messages
  }, [turns])

  const send = useCallback(async (question: string) => {
    const text = question.trim()
    if (!text || abortRef.current || disabled || sessionSignal?.aborted) return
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
    const turn: AiChatTurn = {
      id: newId('turn'), question: text, answer: null, error: null,
      screenBaseline: { signature: screenBaselineSignature(source.screen), etag: source.etag },
    }
    setTurns((current) => [...current, turn])
    setInput('')
    setSending(true)
    const controller = new AbortController()
    abortRef.current = controller
    try {
      const answer = await apiClient.chatWithAi({
        messages: [...history, { role: 'user', content: text }],
        screenId: source.screen.id,
        ...(variant === 'panel'
          ? { selectedNodeId: selectedNodeId ?? null, currentDraftScreen: source.screen }
          : {}),
      }, controller.signal)
      if (!controller.signal.aborted) {
        setTurns((current) => current.map((item) => item.id === turn.id ? { ...item, answer } : item))
      }
    } catch (cause) {
      if (controller.signal.aborted) return
      const message = describeChatError(cause)
      setTurns((current) => current.map((item) => item.id === turn.id ? { ...item, error: message } : item))
      onNotify?.(message, 'error')
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setSending(false)
      }
    }
  }, [activeScreenId, disabled, history, modelReady, onNotify, onOpenSettings, readRequestScreen,
    selectedNodeId, sessionSignal, setTurns, variant])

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
    setTurns([])
  }, [setTurns])

  const statusLabel = useMemo(() => {
    if (configLoading) return '读取模型状态…'
    if (!config) return '未配置模型'
    if (!config.configured) return '未配置模型'
    return config.model ?? '未指定模型'
  }, [config, configLoading])

  const statusTone = modelReady ? 'good' : 'warn'

  return (
    <aside
      className="hmi-ai"
      data-variant={variant}
      aria-label={TITLE}
      aria-disabled={disabled || undefined}
    >
      <header className="hmi-ai__head">
        <span className="hmi-ai__title">{TITLE}</span>
        <button
          type="button"
          className="hmi-ai__status"
          data-tone={statusTone}
          title={modelReady ? `当前模型：${config?.model ?? ''}` : '点击配置 OpenAI 兼容模型'}
          onClick={onOpenSettings}
        >
          <span className="hmi-ai__status-dot" aria-hidden="true" />
          <span className="hmi-ai__status-text">{statusLabel}</span>
        </button>
        <button type="button" className="hmi-icon-btn" aria-label="模型设置" title="模型设置" onClick={onOpenSettings}>
          <IconSliders size={14} />
        </button>
        <button
          type="button" className="hmi-icon-btn" aria-label="清空对话" title="清空对话"
          disabled={turns.length === 0 && !sending} onClick={clear}
        >
          <IconRefresh size={14} />
        </button>
        {variant === 'drawer' && onClose
          ? (
            <button type="button" className="hmi-icon-btn" aria-label="关闭 AI 助手" title="关闭 AI 助手" onClick={onClose}>
              <IconClose size={14} />
            </button>
          )
          : null}
      </header>

      {!modelReady && !configLoading
        ? (
          <div className="hmi-ai__notice" role="status">
            <IconWarning size={13} />
            <span>配置模型接口后即可发起对话。</span>
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={onOpenSettings}>立即配置</button>
          </div>
        )
        : null}

      <div className="hmi-ai__stream" ref={scroller} aria-live="polite">
        {turns.length === 0 && !sending
          ? (
            <div className="hmi-ai__empty">
              <p className="hmi-ai__empty-title">用自然语言描述要画的电气图</p>
              <p className="hmi-muted">
                AI 只生成草案与 Diff 提案：应用到画布前不会写盘，应用后可一次 Ctrl+Z 完整撤销。
              </p>
            </div>
          )
          : null}

        {turns.map((turn) => {
          const screenKey = `${turn.id}:screen`
          const tagsKey = `${turn.id}:tags`
          const screenState = applyStates[screenKey]
          const screenProposal = turn.answer?.screenProposal
          const tagsProposal = turn.answer?.tagsProposal
          return (
            <article key={turn.id} className="hmi-ai__turn">
              <div className="hmi-ai__bubble hmi-ai__bubble--user">{turn.question}</div>
              {turn.error
                ? <div className="hmi-ai__bubble hmi-ai__bubble--error" role="alert">{turn.error}</div>
                : null}
              {turn.answer
                ? (
                  <>
                    <div className="hmi-ai__bubble hmi-ai__bubble--assistant">{turn.answer.reply}</div>
                    <ToolCalls traces={turn.answer.toolCalls} />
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
                  </>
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
        <div className="hmi-ai__chips">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="hmi-chip"
              disabled={sending || disabled || !modelReady}
              onClick={() => { void send(prompt) }}
            >
              {prompt}
            </button>
          ))}
        </div>
        <textarea
          ref={inputRef}
          className="hmi-input hmi-input--code hmi-ai__input"
          value={input}
          rows={3}
          placeholder="描述要新增或调整的电气内容，Ctrl+Enter 发送"
          disabled={disabled}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              void send(input)
            }
          }}
        />
        <div className="hmi-ai__actions">
          <span className="hmi-muted hmi-ai__hint">Ctrl+Enter 发送</span>
          {sending
            ? (
              <button type="button" className="hmi-btn hmi-btn--danger-outline hmi-btn--tiny" onClick={cancel}>
                取消
              </button>
            )
            : (
              <button
                type="button" className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                disabled={disabled || !input.trim() || !modelReady}
                onClick={() => { void send(input) }}
              >
                发送
              </button>
            )}
        </div>
      </footer>
    </aside>
  )
}

/**
 * 工具调用轨迹：原生 `<details>` 折叠。
 *
 * 明细始终在 DOM 中（浏览器负责隐藏），既便于读屏器与测试核对，
 * 也避免为折叠状态额外引入组件内 state。
 */
function ToolCalls({ traces }: { traces: readonly ToolCallTrace[] }) {
  if (traces.length === 0) return null
  const failed = traces.filter((trace) => !trace.ok).length
  return (
    <details className="hmi-ai-tools">
      <summary className="hmi-ai-tools__toggle">
        <span className="hmi-ai-tools__count">
          工具调用 {traces.length} 次
          {failed > 0 ? <span className="hmi-badge hmi-badge--micro" data-tone="bad">{failed} 失败</span> : null}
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
          </li>
        ))}
      </ul>
    </details>
  )
}

function describeChatError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 403) return 'AI 助手仅在 dev 模式下对工程师/管理员开放（403）。'
    if (cause.status === 400) {
      const detail = cause.detail as { message?: unknown } | undefined
      return typeof detail?.message === 'string' ? `请求不合法：${detail.message}` : '请求参数不合法（400）。'
    }
    if (cause.status === 502) return '模型服务不可用（502），请检查接口地址与密钥。'
    if (cause.status === 504) return '模型服务响应超时（504），可缩小修改范围后重试。'
    return `AI 对话失败（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) return `AI 对话失败：${cause.message}`
  return 'AI 对话失败，请稍后重试。'
}
