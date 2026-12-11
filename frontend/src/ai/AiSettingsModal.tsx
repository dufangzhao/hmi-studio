import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, close])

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
    <div
      className="hmi-modal-backdrop" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <div
        className="hmi-dialog hmi-ai-settings" role="dialog" aria-modal="true"
        aria-labelledby="hmi-ai-settings-title"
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
              className="hmi-input hmi-input--code"
              value={form.baseUrl}
              spellCheck={false}
              autoComplete="off"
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

          <p className="hmi-form__hint">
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
      </div>
    </div>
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
