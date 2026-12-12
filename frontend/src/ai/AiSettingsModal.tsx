import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { AiConfigUpdate, AiConfigView, AiConnectionResult } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconCheck, IconClose, IconError, IconRefresh, IconWarning } from '../app/icons'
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

/**
 * 模型配置弹窗。
 *
 * 密钥安全约定：`apiKey` 输入框永远从空白开始，`autoComplete="off"`，只在提交瞬间
 * 存在于组件内存；已存密钥仅以 `apiKeyMasked` 占位提示回显，绝不写入
 * `localStorage`、URL 或工程 JSON。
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
  const configRead = useRef<AbortController | null>(null)
  const operation = useRef<AbortController | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialFocusRef = useRef<HTMLInputElement>(null)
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
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    setSaving(false)
    setTesting(false)
    sessionSignal?.addEventListener('abort', abortRequests)
    return () => {
      sessionSignal?.removeEventListener('abort', abortRequests)
      abortRequests()
    }
  }, [abortRequests, open, sessionSignal])

  useEffect(() => {
    if (!open || sessionSignal?.aborted) return
    setTestResult(null)
    setError(null)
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

  const hasSavedKey = config?.hasApiKey === true && !form.clearApiKey
  // 换主机后后端不会向新端点复用旧密钥：必须在此显式提醒，否则用户会以为密钥仍然生效。
  const endpointChanged = Boolean(config?.baseUrl) && !sameEndpoint(form.baseUrl, config?.baseUrl ?? null)
  const keyWillBeDropped = hasSavedKey && endpointChanged && !form.apiKey.trim()

  const patch = useCallback((next: Partial<FormState>) => {
    setForm((current) => ({ ...current, ...next }))
    setTestResult(null)
  }, [])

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
      setTestResult(null)
      onSaved?.(saved)
      onNotify?.('模型配置已保存（密钥仅存于服务端 .hmi-runtime）', 'success')
    } catch (cause) {
      if (!controller.signal.aborted) setError(describeAiConfigError(cause, '保存模型配置失败'))
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setSaving(false)
      }
    }
  }, [buildUpdate, loading, onNotify, onSaved, sessionSignal])

  const validation = useMemo(() => {
    if (!form.baseUrl.trim()) return '请填写 baseUrl（OpenAI 兼容接口根地址，如 https://api.openai.com/v1）。'
    if (!/^https?:\/\//i.test(form.baseUrl.trim())) return 'baseUrl 必须以 http:// 或 https:// 开头。'
    if (!form.model.trim()) return '请填写模型名称（如 gpt-4o-mini）。'
    const maxToolSteps = toNumber(form.maxToolSteps)
    if (maxToolSteps === undefined || maxToolSteps < 1 || maxToolSteps > 12) return '工具步数上限需为 1–12 的整数。'
    const timeoutSec = toNumber(form.timeoutSec)
    if (timeoutSec === undefined || timeoutSec < 10 || timeoutSec > 180) return '超时需为 10–180 秒。'
    const temperature = toNumber(form.temperature)
    if (temperature === undefined || temperature < 0 || temperature > 2) return 'temperature 需为 0–2 之间的数值。'
    return null
  }, [form])

  if (!open) return null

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
        close()
      }}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        // 阻止遮罩按下时浏览器把焦点移出窗口，否则关闭后的焦点恢复会被覆盖。
        event.preventDefault()
        close()
      }}
      onKeyDown={cycleDialogTab}
    >
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title" id="hmi-ai-settings-title">AI 模型配置</span>
          <span className="hmi-dialog__sub">OpenAI 兼容接口 · 密钥仅存于服务端</span>
          <button type="button" className="hmi-icon-btn" aria-label="关闭模型配置" onClick={close}>
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body">
          {loading ? <p className="hmi-muted">正在读取配置…</p> : null}
          {error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}

          <label className="hmi-form__row">
            <span className="hmi-form__label">接口地址（baseUrl）</span>
            <input
              ref={initialFocusRef}
              className="hmi-input hmi-input--code"
              value={form.baseUrl}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              placeholder="https://api.openai.com/v1"
              disabled={saving}
              onChange={(event) => patch({ baseUrl: event.target.value })}
            />
          </label>

          <label className="hmi-form__row">
            <span className="hmi-form__label">
              密钥（apiKey）
              {hasSavedKey
                ? <span className="hmi-badge hmi-badge--micro hmi-ai-settings__masked">{config?.apiKeyMasked}</span>
                : null}
            </span>
            <input
              className="hmi-input"
              type="password"
              value={form.apiKey}
              autoComplete="off"
              spellCheck={false}
              placeholder={hasSavedKey ? '已保存密钥，留空表示保持不变' : 'sk-…'}
              disabled={saving || form.clearApiKey}
              onChange={(event) => patch({ apiKey: event.target.value })}
            />
          </label>

          <label className="hmi-form__check">
            <input
              type="checkbox"
              checked={form.clearApiKey}
              disabled={saving}
              onChange={(event) => patch({ clearApiKey: event.target.checked, apiKey: '' })}
            />
            <span>清除已保存密钥</span>
          </label>

          {keyWillBeDropped
            ? (
              <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                <IconWarning size={13} />
                <span>
                  接口地址已改为 {form.baseUrl.trim()}：后端<b>不会</b>把旧主机的密钥发往新端点，
                  请在此填入新密钥，否则保存后为「未配置密钥」状态。
                </span>
              </p>
            )
            : null}

          <label className="hmi-form__row">
            <span className="hmi-form__label">模型名称</span>
            <input
              className="hmi-input"
              value={form.model}
              spellCheck={false}
              autoComplete="off"
              placeholder="gpt-4o-mini"
              disabled={saving}
              onChange={(event) => patch({ model: event.target.value })}
            />
          </label>

          <div className="hmi-ai-settings__grid">
            <label className="hmi-form__row">
              <span className="hmi-form__label">temperature（0–2）</span>
              <input
                className="hmi-input hmi-input--num" inputMode="decimal" value={form.temperature}
                disabled={saving}
                onChange={(event) => patch({ temperature: event.target.value })}
              />
            </label>
            <label className="hmi-form__row">
              <span className="hmi-form__label">工具步数上限（1–12）</span>
              <input
                className="hmi-input hmi-input--num" inputMode="numeric" value={form.maxToolSteps}
                disabled={saving}
                onChange={(event) => patch({ maxToolSteps: event.target.value })}
              />
            </label>
            <label className="hmi-form__row">
              <span className="hmi-form__label">超时（10–180 秒）</span>
              <input
                className="hmi-input hmi-input--num" inputMode="numeric" value={form.timeoutSec}
                disabled={saving}
                onChange={(event) => patch({ timeoutSec: event.target.value })}
              />
            </label>
          </div>

          <p className="hmi-form__hint" id="hmi-ai-settings-hint">
            密钥保存在后端 <code>.hmi-runtime/ai-config.json</code>，不进入工程目录、不写入浏览器
            {' '}<code>localStorage</code>；接口只回显脱敏占位。所有请求由后端代理转发，浏览器不直连模型服务。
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
                  {testResult.ok ? '连通性正常' : '连通性失败'}
                </span>
                <span className="hmi-ai-settings__result-meta tabular-nums">
                  {testResult.statusCode === null ? 'HTTP —' : `HTTP ${testResult.statusCode}`}
                  {' · '}{testResult.latencyMs} ms
                  {testResult.model ? ` · ${testResult.model}` : ''}
                </span>
                <span className="hmi-ai-settings__result-text">{testResult.message}</span>
              </div>
            )
            : null}
        </div>

        <footer className="hmi-dialog__foot">
          {validation ? <span className="hmi-muted hmi-ai-settings__hint">{validation}</span> : null}
          <button
            type="button" className="hmi-btn" disabled={loading || testing || saving || Boolean(validation)}
            onClick={() => { void runTest() }}
          >
            {testing ? <><IconRefresh size={12} className="hmi-spin" /> 测试中…</> : '测试连接'}
          </button>
          <button
            type="button" className="hmi-btn hmi-btn--primary"
            disabled={loading || testing || saving || Boolean(validation)}
            onClick={() => { void save() }}
          >
            {saving ? '保存中…' : '保存配置'}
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
      return `${prefix}：配置不合法（400）。请检查 baseUrl 协议、模型名与数值范围。`
    }
    if (cause.status === 502) return `${prefix}：无法连接模型服务（502），请检查接口地址与网络。`
    if (cause.status === 504) return `${prefix}：模型服务响应超时（504）。`
    return `${prefix}（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) return `${prefix}：${cause.message}`
  return `${prefix}，请稍后重试。`
}
