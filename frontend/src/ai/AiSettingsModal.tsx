import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { AiConfigUpdate, AiConfigView, AiConnectionResult, AiModelsRequest } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconCheck, IconClose, IconError, IconRefresh, IconSearch, IconSliders, IconWarning } from '../app/icons'
import './ai.css'

export interface AiSettingsModalProps {
  open: boolean
  /** 首次打开时的已脱敏配置；为 `null` 时组件自行拉取。 */
  config?: AiConfigView | null
  sessionSignal?: AbortSignal
  onClose: () => void
  onSaved?: (config: AiConfigView) => void
  onNotify?: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

interface FormState {
  baseUrl: string
  apiKey: string
  model: string
  temperature: string
  maxToolSteps: string
  timeoutSec: string
  clearApiKey: boolean
}

const EMPTY_FORM: FormState = {
  baseUrl: '', apiKey: '', model: '', temperature: '0.2',
  maxToolSteps: '8', timeoutSec: '60', clearApiKey: false,
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

function focusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((element) =>
    !element.hasAttribute('disabled') &&
    element.getAttribute('aria-hidden') !== 'true' &&
    element.getClientRects().length > 0 &&
    !element.closest('[inert]'))
}

function focusFirst(dialog: HTMLDialogElement): void {
  const first = focusableElements(dialog)[0]
  if (first) first.focus({ preventScroll: true })
  else dialog.focus({ preventScroll: true })
}

/**
 * 原生 `dialog` 的焦点循环兜底：首项反向 Tab → 末项，末项正向 Tab → 首项。
 *
 * Chrome 的模态 `dialog` 本身已经会循环焦点；这里显式处理“焦点落在 dialog 本体/外部”
 * 以及控件在保存期间被禁用后焦点丢失的情况，保证键盘操作不会落到背景。
 */
function cycleDialogTab(event: ReactKeyboardEvent<HTMLDialogElement>): void {
  if (event.key !== 'Tab') return
  const dialog = event.currentTarget
  const items = focusableElements(dialog)
  if (items.length === 0) {
    event.preventDefault()
    dialog.focus({ preventScroll: true })
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = typeof document === 'undefined' ? null : document.activeElement
  const outside = !active || active === dialog || !dialog.contains(active)
  if (event.shiftKey) {
    if (outside || active === first) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    }
    return
  }
  if (outside || active === last) {
    event.preventDefault()
    first.focus({ preventScroll: true })
  }
}

function formFromConfig(config: AiConfigView | null | undefined): FormState {
  if (!config) return EMPTY_FORM
  return {
    baseUrl: config.baseUrl ?? '',
    apiKey: '',
    model: config.model ?? '',
    temperature: String(config.temperature),
    maxToolSteps: String(config.maxToolSteps),
    timeoutSec: String(config.timeoutSec),
    clearApiKey: false,
  }
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/\S+/i.test(value)
}

/** 只比较 scheme / host / port / path：与后端 `SameEndpoint` 的判定口径一致。 */
function sameEndpoint(left: string, right: string | null): boolean {
  if (!right) return false
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.protocol === b.protocol && a.hostname.toLowerCase() === b.hostname.toLowerCase() &&
      a.port === b.port && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
  } catch {
    return left.trim().replace(/\/+$/, '') === right.trim().replace(/\/+$/, '')
  }
}

function toNumber(text: string): number | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 与后端可信状态号对应的短提示；绝不透出服务商原始错误正文。 */
export function describeAiModelsError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录。'
    if (cause.status === 403) return '当前环境或账号无权获取模型列表。'
    if (cause.status === 400) {
      return cause.code === 'INVALID_AI_REQUEST'
        ? '请求参数不正确，请检查接口地址。'
        : '接口地址或连接参数不正确。'
    }
    if (cause.status === 502) return '无法从模型服务获取列表。请检查地址和密钥，也可以手动输入模型名称。'
    if (cause.status === 504) return '获取模型列表超时，请重试。'
    return `获取模型列表失败（HTTP ${cause.status}）。`
  }
  return '获取模型列表失败，请检查网络后重试。'
}

/** 连接测试只回显状态与延迟；失败说明按状态码归纳，不展示服务商原文。 */
export function describeAiConnectionFailure(result: AiConnectionResult): string {
  if (result.statusCode === null) return '无法连接模型服务。'
  if (result.statusCode === 401 || result.statusCode === 403) return '密钥或权限被拒绝。'
  if (result.statusCode === 404) return '接口地址或模型不存在。'
  if (result.statusCode >= 500) return '模型服务暂时不可用。'
  return '模型服务拒绝了这次测试。'
}

/**
 * 模型设置弹窗。
 *
 * 密钥安全约定：`apiKey` 输入框永远从空白开始，`autoComplete="off"`，只在提交瞬间
 * 存在于组件内存；已存密钥仅以 `apiKeyMasked` 占位提示回显，绝不写入
 * `localStorage`、URL 或工程 JSON。
 *
 * 模型列表只存在于本次窗口：点击“获取模型列表”才请求，改地址/密钥、移除或撤销
 * 密钥、关闭、重开和会话撤销都会中止或丢弃过期响应。
 */
export function AiSettingsModal({
  open, config: initialConfig = null, sessionSignal, onClose, onSaved, onNotify,
}: AiSettingsModalProps) {
  const [config, setConfig] = useState<AiConfigView | null>(initialConfig)
  const [form, setForm] = useState<FormState>(() => formFromConfig(initialConfig))
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<AiConnectionResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [replacingKey, setReplacingKey] = useState(false)
  const [models, setModels] = useState<string[] | null>(null)
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const configRead = useRef<AbortController | null>(null)
  const operation = useRef<AbortController | null>(null)
  const modelsOperation = useRef<AbortController | null>(null)
  const modelsEpoch = useRef(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialFocusRef = useRef<HTMLInputElement>(null)
  const keyInputRef = useRef<HTMLInputElement>(null)
  const modelInputRef = useRef<HTMLInputElement>(null)
  const modelSearchRef = useRef<HTMLInputElement>(null)
  const modelListRef = useRef<HTMLUListElement>(null)
  const focusBeforeOpen = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  const closing = useRef(false)

  // 在首次 `open` 渲染时（DOM 提交与 autoFocus 之前）记录打开按钮：
  // 此时焦点仍在触发按钮上，之后 `showModal()` 会把焦点移入窗口。
  if (open && !wasOpen.current && typeof document !== 'undefined') {
    const active = document.activeElement
    focusBeforeOpen.current = active && active !== document.body &&
      typeof (active as HTMLElement).focus === 'function' ? active as HTMLElement : null
  }
  wasOpen.current = open

  const abortRequests = useCallback(() => {
    configRead.current?.abort()
    configRead.current = null
    operation.current?.abort()
    operation.current = null
    modelsOperation.current?.abort()
    modelsOperation.current = null
  }, [])

  // 只丢弃列表状态，不做焦点操作：地址/密钥每次键入都会调用它。
  const clearModels = useCallback(() => {
    modelsEpoch.current += 1
    modelsOperation.current?.abort()
    modelsOperation.current = null
    setModels(null)
    setModelsLoading(false)
    setModelsError(null)
    setModelsOpen(false)
    setModelQuery('')
  }, [])

  const onSessionAbort = useCallback(() => {
    abortRequests()
    clearModels()
    setSaving(false)
    setTesting(false)
  }, [abortRequests, clearModels])

  useLayoutEffect(() => {
    if (!open) return
    setSaving(false)
    setTesting(false)
    setReplacingKey(false)
    clearModels()
    sessionSignal?.addEventListener('abort', onSessionAbort)
    return () => {
      sessionSignal?.removeEventListener('abort', onSessionAbort)
      abortRequests()
    }
  }, [abortRequests, clearModels, onSessionAbort, open, sessionSignal])

  useEffect(() => {
    if (!open || sessionSignal?.aborted) return
    setTestResult(null)
    setError(null)
    setAdvancedOpen(false)
    setForm(formFromConfig(initialConfig))
    setConfig(initialConfig)
    setLoading(!initialConfig)
    if (initialConfig) return
    const controller = new AbortController()
    configRead.current = controller
    void apiClient.getAiConfig(controller.signal).then((view) => {
      if (controller.signal.aborted) return
      setConfig(view)
      setForm(formFromConfig(view))
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setError(describeAiConfigError(cause, '读取模型配置失败'))
    }).finally(() => {
      if (controller.signal.aborted) return
      configRead.current = null
      setLoading(false)
    })
    return () => { controller.abort() }
  }, [open, initialConfig, sessionSignal])

  const close = useCallback(() => {
    abortRequests()
    onClose()
  }, [abortRequests, onClose])

  // 原生模态：`showModal()` 把窗口放进 top layer，键盘焦点与指针都无法落到背景；
  // 关闭时优先回到打开按钮，按钮已卸载则退到仍可用的设置入口（不再误发聊天）。
  useLayoutEffect(() => {
    if (!open) return
    const dialog = dialogRef.current
    if (!dialog) return
    closing.current = false
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal()
    } else {
      // 旧浏览器安全回退：至少保持遮罩与手动焦点循环，不阻断配置保存。
      dialog.setAttribute('open', '')
    }
    const initial = initialFocusRef.current
    if (initial && !initial.disabled) initial.focus({ preventScroll: true })
    else focusFirst(dialog)
    return () => {
      closing.current = true
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      }
      if (typeof document === 'undefined') return
      const target = focusBeforeOpen.current
      focusBeforeOpen.current = null
      if (target?.isConnected && !dialog.contains(target) && !target.hasAttribute('disabled') &&
        !target.closest('[inert]')) {
        target.focus({ preventScroll: true })
        return
      }
      const fallback = document.querySelector<HTMLElement>('[data-ai-settings-trigger]:not([disabled])')
      if (fallback?.isConnected) fallback.focus({ preventScroll: true })
    }
  }, [open])

  // 任何把焦点移到 dialog 之外的 `focus()` 都立即拉回窗口内（含脚本触发的旧事件）。
  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onFocusIn = (event: FocusEvent) => {
      if (closing.current) return
      const dialog = dialogRef.current
      if (!dialog?.open) return
      const target = event.target as Node | null
      if (target && (target === dialog || dialog.contains(target))) return
      focusFirst(dialog)
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => document.removeEventListener('focusin', onFocusIn, true)
  }, [open])

  // 保存/读取导致当前控件被禁用时，浏览器会把焦点退回 body；重新落到窗口内。
  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const dialog = dialogRef.current
    if (!dialog?.open || closing.current) return
    const active = document.activeElement as HTMLElement | null
    const inside = Boolean(active && active !== dialog && dialog.contains(active) &&
      !active.hasAttribute('disabled'))
    if (!inside) focusFirst(dialog)
  }, [loading, open, saving, testing])

  // 进入“更换密钥”后把焦点送到密钥输入框；取消更换时不做任何清空掩码的动作。
  useEffect(() => {
    if (open && replacingKey) keyInputRef.current?.focus({ preventScroll: true })
  }, [open, replacingKey])

  // 列表拿到结果后把焦点送到搜索框，键盘用户可直接筛选。
  useEffect(() => {
    if (open && modelsOpen && models !== null && !modelsError) {
      modelSearchRef.current?.focus({ preventScroll: true })
    }
  }, [models, modelsError, modelsOpen, open])

  const hasSavedKey = config?.hasApiKey === true
  const keyPendingRemoval = hasSavedKey && form.clearApiKey
  const keyBeingReplaced = hasSavedKey && replacingKey && !form.clearApiKey
  const showKeyInput = !hasSavedKey || keyBeingReplaced || Boolean(form.apiKey)
  // 换主机后后端不会向新端点复用旧密钥：必须在此显式提醒，否则用户会以为密钥仍然生效。
  const endpointChanged = Boolean(config?.baseUrl) && !sameEndpoint(form.baseUrl, config?.baseUrl ?? null)
  const keyWillBeDropped = hasSavedKey && !form.clearApiKey && endpointChanged && !form.apiKey.trim()

  const patch = useCallback((next: Partial<FormState>) => {
    if (testing) {
      operation.current?.abort()
      operation.current = null
      setTesting(false)
    }
    setForm((current) => ({ ...current, ...next }))
    setTestResult(null)
    setError(null)
  }, [testing])

  const buildUpdate = useCallback((): AiConfigUpdate => {
    const update: AiConfigUpdate = {}
    const baseUrl = form.baseUrl.trim()
    if (baseUrl) update.baseUrl = baseUrl
    const apiKey = form.apiKey.trim()
    if (apiKey) update.apiKey = apiKey
    if (form.clearApiKey) update.clearApiKey = true
    const model = form.model.trim()
    if (model) update.model = model
    const temperature = toNumber(form.temperature)
    if (temperature !== undefined) update.temperature = temperature
    const maxToolSteps = toNumber(form.maxToolSteps)
    if (maxToolSteps !== undefined) update.maxToolSteps = maxToolSteps
    const timeoutSec = toNumber(form.timeoutSec)
    if (timeoutSec !== undefined) update.timeoutSec = timeoutSec
    return update
  }, [form])

  const buildModelsRequest = useCallback((): AiModelsRequest => {
    const request_: AiModelsRequest = { baseUrl: form.baseUrl.trim() }
    // 留空不发明文也不发明掩码：服务端对同端点自动复用已保存密钥。
    const apiKey = form.apiKey.trim()
    if (apiKey) request_.apiKey = apiKey
    if (form.clearApiKey) request_.clearApiKey = true
    const timeoutSec = toNumber(form.timeoutSec)
    // 高级项正在输入或越界时不把无效值发出去：让后端沿用已保存/默认等待时间。
    if (timeoutSec !== undefined && Number.isInteger(timeoutSec) && timeoutSec >= 10 && timeoutSec <= 180) {
      request_.timeoutSec = timeoutSec
    }
    return request_
  }, [form])

  const fetchModels = useCallback(async () => {
    if (modelsOperation.current || modelsLoading || saving || loading || sessionSignal?.aborted) return
    const baseUrl = form.baseUrl.trim()
    if (!baseUrl) {
      setModelsError('请先填写接口地址。')
      setModelsOpen(true)
      return
    }
    if (!isHttpUrl(baseUrl)) {
      setModelsError('接口地址需以 http:// 或 https:// 开头。')
      setModelsOpen(true)
      return
    }
    const controller = new AbortController()
    modelsOperation.current = controller
    const epoch = modelsEpoch.current + 1
    modelsEpoch.current = epoch
    setModels(null)
    setModelsError(null)
    setModelsLoading(true)
    setModelsOpen(true)
    setModelQuery('')
    try {
      const view = await apiClient.listAiModels(buildModelsRequest(), controller.signal)
      if (controller.signal.aborted || epoch !== modelsEpoch.current) return
      const unique = Array.from(new Set(view.models.map((name) => name.trim()).filter(Boolean)))
      setModels(unique)
    } catch (cause) {
      if (!controller.signal.aborted && epoch === modelsEpoch.current) {
        setModelsError(describeAiModelsError(cause))
      }
    } finally {
      if (modelsOperation.current === controller) modelsOperation.current = null
      if (epoch === modelsEpoch.current) setModelsLoading(false)
    }
  }, [buildModelsRequest, form.baseUrl, loading, modelsLoading, saving, sessionSignal])

  const selectModel = useCallback((name: string) => {
    patch({ model: name })
    setModelsOpen(false)
    setModelQuery('')
    modelInputRef.current?.focus({ preventScroll: true })
  }, [patch])

  const closeModelList = useCallback(() => {
    clearModels()
    modelInputRef.current?.focus({ preventScroll: true })
  }, [clearModels])

  const filteredModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase()
    const list = models ?? []
    // 当前模型已填值不参与过滤：刚获取的其它模型必须保持可见。
    return query ? list.filter((name) => name.toLowerCase().includes(query)) : list
  }, [modelQuery, models])

  const focusOption = useCallback((index: number) => {
    const options = modelListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')
    options?.[index]?.focus()
  }, [])

  const moveOptionFocus = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>, delta: number) => {
    const options = Array.from(modelListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    const index = options.indexOf(event.currentTarget)
    const next = options[index + delta]
    if (!next) return
    event.preventDefault()
    next.focus()
  }, [])

  const runTest = useCallback(async () => {
    if (operation.current || loading || sessionSignal?.aborted) return
    const controller = new AbortController()
    operation.current = controller
    setTesting(true)
    setError(null)
    setTestResult(null)
    try {
      const result = await apiClient.testAiConnection(buildUpdate(), controller.signal)
      if (!controller.signal.aborted) setTestResult(result)
    } catch (cause) {
      if (!controller.signal.aborted) setError(describeAiConfigError(cause, '连通性测试失败'))
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setTesting(false)
      }
    }
  }, [buildUpdate, loading, sessionSignal])

  const save = useCallback(async () => {
    if (operation.current || loading || sessionSignal?.aborted) return
    const controller = new AbortController()
    operation.current = controller
    setSaving(true)
    setError(null)
    try {
      const saved = await apiClient.saveAiConfig(buildUpdate(), controller.signal)
      if (controller.signal.aborted) return
      setConfig(saved)
      setForm(formFromConfig(saved))
      setReplacingKey(false)
      setTestResult(null)
      // 保存后凭据可能已变：中止在途的列表请求并清空旧列表。
      clearModels()
      onSaved?.(saved)
      onNotify?.('模型设置已保存', 'success')
    } catch (cause) {
      if (!controller.signal.aborted) setError(describeAiConfigError(cause, '保存模型配置失败'))
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setSaving(false)
      }
    }
  }, [buildUpdate, clearModels, loading, onNotify, onSaved, sessionSignal])

  const validation = useMemo(() => {
    if (!form.baseUrl.trim()) return '请填写接口地址。'
    if (!isHttpUrl(form.baseUrl.trim())) return '接口地址需以 http:// 或 https:// 开头。'
    if (!form.model.trim()) return '请填写模型。'
    const maxToolSteps = toNumber(form.maxToolSteps)
    if (maxToolSteps === undefined || !Number.isInteger(maxToolSteps) || maxToolSteps < 1 || maxToolSteps > 12) {
      return '工具调用次数请填 1 到 12 之间的整数。'
    }
    const timeoutSec = toNumber(form.timeoutSec)
    if (timeoutSec === undefined || !Number.isInteger(timeoutSec) || timeoutSec < 10 || timeoutSec > 180) {
      return '等待秒数请填 10 到 180 之间的整数。'
    }
    const temperature = toNumber(form.temperature)
    if (temperature === undefined || temperature < 0 || temperature > 2) return '回答随机性需在 0–2 之间。'
    return null
  }, [form])

  const listValidation = useMemo(() => {
    const baseUrl = form.baseUrl.trim()
    if (!baseUrl) return '请先填写接口地址。'
    if (!isHttpUrl(baseUrl)) return '接口地址需以 http:// 或 https:// 开头。'
    return null
  }, [form.baseUrl])

  if (!open) return null

  const busy = saving || loading

  return (
    <dialog
      ref={dialogRef}
      className="hmi-dialog hmi-ai-settings"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hmi-ai-settings-title"
      aria-describedby="hmi-ai-settings-hint"
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (modelsOpen) {
          closeModelList()
          return
        }
        close()
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        // 阻止遮罩按下时浏览器把焦点移出窗口，否则关闭后的焦点恢复会被覆盖。
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => {
        // Esc 先收起模型列表，再关闭窗口；避免一次按键同时丢焦点与丢窗口。
        if (event.key === 'Escape' && modelsOpen) {
          event.preventDefault()
          event.stopPropagation()
          closeModelList()
          return
        }
        cycleDialogTab(event)
      }}
    >
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title" id="hmi-ai-settings-title">模型设置</span>
          <button type="button" className="hmi-icon-btn" aria-label="关闭模型设置" onClick={close}>
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body">
          {loading ? <p className="hmi-muted">正在读取配置…</p> : null}
          {error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}

          <div className="hmi-form__row">
            <label className="hmi-form__label" htmlFor="hmi-ai-base-url">接口地址</label>
            <input
              ref={initialFocusRef}
              id="hmi-ai-base-url"
              className="hmi-input hmi-input--code"
              value={form.baseUrl}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              placeholder="https://api.openai.com/v1"
              disabled={busy}
              onChange={(event) => {
                patch({ baseUrl: event.target.value })
                clearModels()
              }}
            />
          </div>

          <div className="hmi-form__row">
            <span className="hmi-form__label">
              API 密钥
              <span className="hmi-ai-settings__optional">可选</span>
            </span>
            {showKeyInput
              ? (
                <div className="hmi-ai-settings__key-field">
                  <input
                    ref={keyInputRef}
                    id="hmi-ai-api-key"
                    className="hmi-input"
                    type="password"
                    value={form.apiKey}
                    aria-label="API 密钥"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={hasSavedKey && !endpointChanged ? '输入新密钥，留空则保留原密钥' : '输入 API 密钥'}
                    disabled={busy}
                    onChange={(event) => {
                      patch({ apiKey: event.target.value, clearApiKey: false })
                      clearModels()
                    }}
                  />
                  {hasSavedKey
                    ? (
                      <button
                        type="button"
                        className="hmi-ai-settings__key-action"
                        disabled={busy}
                        onClick={() => {
                          setReplacingKey(false)
                          patch({ apiKey: '' })
                          clearModels()
                        }}
                      >
                        取消更换
                      </button>
                    )
                    : null}
                </div>
              )
              : keyPendingRemoval
                ? (
                  <div className="hmi-ai-settings__key-saved" data-tone="warn">
                    <span className="hmi-ai-settings__key-state">保存后将移除已保存密钥</span>
                    <button
                      type="button"
                      className="hmi-ai-settings__key-action"
                      disabled={busy}
                      onClick={() => {
                        patch({ clearApiKey: false })
                        clearModels()
                      }}
                    >
                      撤销
                    </button>
                  </div>
                )
                : (
                  <div className="hmi-ai-settings__key-saved">
                    <span className="hmi-badge hmi-badge--micro hmi-ai-settings__masked">
                      已保存 {config?.apiKeyMasked ?? ''}
                    </span>
                    <button
                      type="button"
                      className="hmi-ai-settings__key-action"
                      disabled={busy}
                      onClick={() => {
                        setReplacingKey(true)
                        patch({ apiKey: '', clearApiKey: false })
                      }}
                    >
                      更换
                    </button>
                    <button
                      type="button"
                      className="hmi-ai-settings__key-action"
                      disabled={busy}
                      onClick={() => {
                        setReplacingKey(false)
                        patch({ clearApiKey: true, apiKey: '' })
                        clearModels()
                      }}
                    >
                      移除
                    </button>
                  </div>
                )}
          </div>

          {keyWillBeDropped
            ? (
              <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                <IconWarning size={13} />
                <span>接口地址已更换，原密钥不会用于新地址。如果新服务需要密钥，请填写新密钥。</span>
              </p>
            )
            : null}

          <div className="hmi-form__row">
            <label className="hmi-form__label" htmlFor="hmi-ai-model">模型</label>
            <div className="hmi-ai-settings__model-row">
              <input
                ref={modelInputRef}
                id="hmi-ai-model"
                className="hmi-input"
                value={form.model}
                spellCheck={false}
                autoComplete="off"
                placeholder="例如 gpt-4o-mini"
                disabled={busy}
                onChange={(event) => patch({ model: event.target.value })}
              />
              <button
                type="button"
                className="hmi-btn hmi-ai-settings__fetch"
                disabled={busy || modelsLoading || Boolean(listValidation)}
                aria-expanded={modelsOpen}
                aria-controls="hmi-ai-model-panel"
                onClick={() => { void fetchModels() }}
              >
                {modelsLoading
                  ? <><IconRefresh size={12} className="hmi-spin" /> 获取中…</>
                  : '获取模型列表'}
              </button>
            </div>
          </div>

          {modelsOpen
            ? (
              <section
                className="hmi-ai-settings__models"
                id="hmi-ai-model-panel"
                aria-label="模型列表"
              >
                <div className="hmi-ai-settings__models-head">
                  <span>选择模型</span>
                  {models !== null && !modelsLoading && !modelsError
                    ? <span className="tabular-nums">共 {models.length} 个</span>
                    : null}
                  <button
                    type="button"
                    className="hmi-ai-settings__key-action"
                    onClick={closeModelList}
                  >
                    收起
                  </button>
                </div>

                {modelsLoading ? <p className="hmi-ai-settings__models-status" role="status">正在获取模型列表…</p> : null}

                {modelsError
                  ? (
                    <div className="hmi-ai-settings__models-error" role="alert">
                      <IconError size={13} />
                      <span>{modelsError}</span>
                      <button
                        type="button"
                        className="hmi-btn hmi-btn--tiny"
                        disabled={modelsLoading}
                        onClick={() => { void fetchModels() }}
                      >
                        重试
                      </button>
                    </div>
                  )
                  : null}

                {models !== null && !modelsLoading && !modelsError
                  ? (
                    <>
                      <div className="hmi-ai-settings__search">
                        <IconSearch size={12} />
                        <input
                          ref={modelSearchRef}
                          className="hmi-input"
                          type="search"
                          value={modelQuery}
                          autoComplete="off"
                          spellCheck={false}
                          aria-label="搜索模型"
                          placeholder="搜索模型"
                          onChange={(event) => setModelQuery(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'ArrowDown') {
                              event.preventDefault()
                              focusOption(0)
                            }
                          }}
                        />
                      </div>
                      {models.length === 0
                        ? <p className="hmi-ai-settings__models-status">未获取到模型，可直接输入模型名称。</p>
                        : filteredModels.length === 0
                          ? <p className="hmi-ai-settings__models-status">没有匹配的模型。</p>
                          : (
                            <ul className="hmi-ai-settings__model-list" role="listbox" aria-label="模型选项" ref={modelListRef}>
                              {filteredModels.map((name) => (
                                <li key={name} role="none">
                                  <Tooltip content={name}>
                                    <button
                                      type="button"
                                      role="option"
                                      aria-selected={form.model.trim() === name}
                                      className="hmi-ai-settings__model-option"
                                      onClick={() => selectModel(name)}
                                      onKeyDown={(event) => {
                                        if (event.key === 'ArrowDown') moveOptionFocus(event, 1)
                                        else if (event.key === 'ArrowUp') moveOptionFocus(event, -1)
                                      }}
                                    >
                                      <span className="hmi-ai-settings__model-option-name">{name}</span>
                                      {form.model.trim() === name ? <IconCheck size={12} /> : null}
                                    </button>
                                  </Tooltip>
                                </li>
                              ))}
                            </ul>
                          )}
                    </>
                  )
                  : null}
              </section>
            )
            : null}

          <div className="hmi-ai-settings__advanced">
            <button
              type="button"
              className="hmi-ai-settings__advanced-toggle"
              aria-expanded={advancedOpen}
              aria-controls="hmi-ai-advanced-panel"
              onClick={() => setAdvancedOpen((value) => !value)}
            >
              <IconSliders size={12} />
              <span>高级设置</span>
              <span className="hmi-ai-settings__chevron" data-open={advancedOpen} aria-hidden="true" />
            </button>
            {advancedOpen
              ? (
                <div className="hmi-ai-settings__advanced-panel" id="hmi-ai-advanced-panel">
                  <label className="hmi-form__row" htmlFor="hmi-ai-temperature">
                    <span className="hmi-form__label">回答随机性<span className="hmi-ai-settings__range">0–2</span></span>
                    <input
                      id="hmi-ai-temperature"
                      className="hmi-input hmi-input--num" inputMode="decimal" value={form.temperature}
                      disabled={busy}
                      onChange={(event) => patch({ temperature: event.target.value })}
                    />
                  </label>
                  <label className="hmi-form__row" htmlFor="hmi-ai-max-steps">
                    <span className="hmi-form__label">最多调用工具次数<span className="hmi-ai-settings__range">1–12</span></span>
                    <input
                      id="hmi-ai-max-steps"
                      className="hmi-input hmi-input--num" inputMode="numeric" value={form.maxToolSteps}
                      disabled={busy}
                      onChange={(event) => patch({ maxToolSteps: event.target.value })}
                    />
                  </label>
                  <label className="hmi-form__row" htmlFor="hmi-ai-timeout">
                    <span className="hmi-form__label">等待时间（秒）<span className="hmi-ai-settings__range">10–180</span></span>
                    <input
                      id="hmi-ai-timeout"
                      className="hmi-input hmi-input--num" inputMode="numeric" value={form.timeoutSec}
                      disabled={busy}
                      onChange={(event) => patch({ timeoutSec: event.target.value })}
                    />
                  </label>
                </div>
              )
              : null}
          </div>

          <p className="hmi-ai-settings__sr-only" id="hmi-ai-settings-hint">
            API 密钥仅保存在服务端，不写入浏览器；模型列表查询不会保存配置。
          </p>

          {testResult
            ? (
              <div
                className="hmi-ai-settings__result"
                data-ok={testResult.ok}
                role="status"
                aria-label="连通性测试结果"
              >
                <span className="hmi-ai-settings__result-head">
                  {testResult.ok ? <IconCheck size={13} /> : <IconError size={13} />}
                  {testResult.ok ? '连接正常' : '连接失败'}
                </span>
                <span className="hmi-ai-settings__result-meta tabular-nums">
                  {testResult.statusCode === null ? 'HTTP —' : `HTTP ${testResult.statusCode}`}
                  {' · '}{testResult.latencyMs} ms
                  {testResult.model ? ` · ${testResult.model}` : ''}
                </span>
                <span className="hmi-ai-settings__result-text">
                  {testResult.ok ? '模型服务可用。' : describeAiConnectionFailure(testResult)}
                </span>
              </div>
            )
            : null}
        </div>

        <footer className="hmi-dialog__foot">
          {validation ? <span className="hmi-muted hmi-ai-settings__hint">{validation}</span> : null}
          <button
            type="button" className="hmi-btn" disabled={busy || testing || Boolean(validation)}
            onClick={() => { void runTest() }}
          >
            {testing ? <><IconRefresh size={12} className="hmi-spin" /> 测试中…</> : '测试连接'}
          </button>
          <button
            type="button" className="hmi-btn hmi-btn--primary"
            disabled={busy || testing || Boolean(validation)}
            onClick={() => { void save() }}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </footer>
    </dialog>
  )
}

export function describeAiConfigError(cause: unknown, prefix: string): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return `${prefix}：登录已失效，请重新登录（401）。`
    if (cause.status === 403) {
      return `${prefix}：AI 助手仅在 dev 模式下对工程师/管理员开放（403）。`
    }
    if (cause.status === 400) {
      return `${prefix}：配置不合法（400）。请检查接口地址、模型名与数值范围。`
    }
    if (cause.status === 502) return `${prefix}：无法连接模型服务（502），请检查接口地址与网络。`
    if (cause.status === 504) return `${prefix}：模型服务响应超时（504）。`
    return `${prefix}（HTTP ${cause.status}）。`
  }
  if (cause instanceof DOMException && cause.name === 'AbortError') return `${prefix}：已取消。`
  return `${prefix}：网络异常，请稍后重试。`
}
