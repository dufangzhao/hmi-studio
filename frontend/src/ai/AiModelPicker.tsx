import { Tooltip } from '../components/Tooltip'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { AiConfigView } from '../contracts'
import { HmiApiError, apiClient } from '../services/apiClient'
import { IconCheck, IconChevronDown, IconError, IconSearch } from '../app/icons'

export interface AiModelPickerProps {
  config: AiConfigView | null
  configLoading?: boolean
  /** 本次对话临时选择的模型；null 表示沿用配置中的默认模型。 */
  value: string | null
  onChange: (model: string | null) => void
  onOpenSettings: () => void
  disabled?: boolean
  /** 模型设置弹窗打开时冻结选择器，避免两层弹层互相抢焦点。 */
  settingsOpen?: boolean
}

/**
 * 对话输入框底部的模型选择器。
 *
 * 只按需查询模型列表，且只把当前有效 `baseUrl` 与超时秒数交给后端；
 * 密钥由后端按同端点规则复用，前端绝不回传掩码值。选择结果只影响本对话
 * 后续请求，不保存共享默认配置，也不会触发发送。
 */
export function AiModelPicker({
  config, configLoading = false, value, onChange, onOpenSettings, disabled = false, settingsOpen = false,
}: AiModelPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [models, setModels] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef<AbortController | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const configured = config?.configured === true && Boolean(config.baseUrl)
  const defaultModel = config?.model?.trim() || null
  const activeModel = value ?? defaultModel
  const buttonLabel = configLoading
    ? '读取模型…'
    : configured
      ? activeModel ?? '选择模型'
      : '配置模型'

  const close = useCallback((restoreFocus = true) => {
    requestRef.current?.abort()
    requestRef.current = null
    setOpen(false)
    setLoading(false)
    setQuery('')
    if (restoreFocus) buttonRef.current?.focus({ preventScroll: true })
  }, [])

  // 配置更新（地址、密钥保存、默认模型）后旧列表与在途查询一律失效。
  useEffect(() => {
    requestRef.current?.abort()
    requestRef.current = null
    setModels(null)
    setError(null)
    setLoading(false)
    setOpen(false)
    setQuery('')
  }, [config?.baseUrl, config?.configured, config?.model, settingsOpen])

  useEffect(() => {
    if (!disabled && !settingsOpen) return
    close(false)
  }, [close, disabled, settingsOpen])

  useEffect(() => () => {
    requestRef.current?.abort()
    requestRef.current = null
  }, [])

  // 点击选择器外部只收起菜单，不影响输入框里的文字与附件。
  useEffect(() => {
    if (!open) return
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [close, open])

  useEffect(() => {
    if (!open) return
    searchRef.current?.focus({ preventScroll: true })
  }, [open])

  const fetchModels = useCallback(async () => {
    const baseUrl = config?.baseUrl?.trim()
    if (!baseUrl || requestRef.current) return
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    setError(null)
    try {
      const view = await apiClient.listAiModels({
        baseUrl,
        ...(config?.timeoutSec ? { timeoutSec: config.timeoutSec } : {}),
      }, controller.signal)
      if (controller.signal.aborted) return
      setModels(Array.from(new Set(view.models.map((name) => name.trim()).filter(Boolean))))
    } catch (cause) {
      if (controller.signal.aborted) return
      setModels(null)
      setError(describeModelListError(cause))
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null
        setLoading(false)
      }
    }
  }, [config?.baseUrl, config?.timeoutSec])

  const openMenu = useCallback(() => {
    if (disabled || settingsOpen || configLoading) return
    if (!configured) {
      onOpenSettings()
      return
    }
    if (open) {
      close()
      return
    }
    setOpen(true)
    setQuery('')
    if (models === null && !loading && !error) void fetchModels()
  }, [configLoading, configured, disabled, error, fetchModels, loading, models, onOpenSettings, open, close, settingsOpen])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = models ?? []
    return needle ? list.filter((name) => name.toLowerCase().includes(needle)) : list
  }, [models, query])

  const choose = useCallback((name: string | null) => {
    onChange(name)
    close()
  }, [close, onChange])

  const focusOption = useCallback((index: number) => {
    // 用当前 DOM 而不是缓存 ref：搜索过滤后默认项可能已卸载，索引会变化。
    const options = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    options[Math.max(0, index)]?.focus()
  }, [])

  const moveOptionFocus = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>, delta: number) => {
    const options = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    const index = options.indexOf(event.currentTarget)
    const next = options[index + delta]
    if (!next) return
    event.preventDefault()
    next.focus()
  }, [])

  const onMenuKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    // Esc 只收起模型菜单，不关闭设置、不清空输入、也不触发发送。
    event.preventDefault()
    event.stopPropagation()
    close()
  }, [close])

  const selectFromSearch = useCallback(() => {
    if (filtered.length === 0) return
    const exact = filtered.find((name) => name === query.trim())
    choose(exact ?? filtered[0])
  }, [choose, filtered, query])

  return (
    <div
      className="hmi-ai-model"
      ref={rootRef}
      onKeyDown={onMenuKeyDown}
      onBlur={(event) => {
        if (!rootRef.current?.contains(event.relatedTarget as Node | null)) close(false)
      }}
    >
      <Tooltip content={`${activeModel ?? buttonLabel}${configured ? '' : '（点击打开模型设置）'}`}>
        <button
          ref={buttonRef}
          type="button"
          className="hmi-ai__model-trigger"
          aria-label={`选择模型，当前 ${buttonLabel}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled || settingsOpen || configLoading}
          onClick={openMenu}
        >
          <span className="hmi-ai__model-name">{buttonLabel}</span>
          <IconChevronDown size={12} className="hmi-ai__model-chevron" />
        </button>
      </Tooltip>

      {open
        ? (
          <div className="hmi-ai-model__panel" role="dialog" aria-label="选择本次对话的模型">
            <div className="hmi-ai-model__search">
              <IconSearch size={12} />
              <input
                ref={searchRef}
                className="hmi-input"
                type="search"
                value={query}
                autoComplete="off"
                spellCheck={false}
                aria-label="搜索模型"
                placeholder="搜索模型"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent?.isComposing || event.keyCode === 229) return
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    focusOption(0)
                  } else if (event.key === 'Enter') {
                    event.preventDefault()
                    selectFromSearch()
                  }
                }}
              />
            </div>

            {loading
              ? <p className="hmi-ai-model__status" role="status">正在获取模型列表…</p>
              : null}

            {!loading && error
              ? (
                <div className="hmi-ai-model__error" role="alert">
                  <IconError size={13} />
                  <span>{error}</span>
                  <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => { void fetchModels() }}>
                    重试
                  </button>
                </div>
              )
              : null}

            {!loading && !error && models !== null
              ? (
                <>
                  <ul className="hmi-ai-model__list" role="listbox" aria-label="模型选项">
                    {query.trim() === ''
                      ? (
                        <li role="none">
                          <button
                            type="button"
                            role="option"
                            aria-selected={value === null}
                            className="hmi-ai-model__option"
                            onClick={() => choose(null)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                choose(null)
                              } else if (event.key === 'ArrowDown') moveOptionFocus(event, 1)
                              else if (event.key === 'ArrowUp') moveOptionFocus(event, -1)
                            }}
                          >
                            <span className="hmi-ai-model__option-main">
                              <span className="hmi-ai-model__option-name">默认模型</span>
                              {defaultModel
                                ? <Tooltip content={defaultModel}><span className="hmi-ai-model__option-sub">{defaultModel}</span></Tooltip>
                                : <span className="hmi-ai-model__option-sub">沿用模型设置</span>}
                            </span>
                            {value === null ? <IconCheck size={12} /> : null}
                          </button>
                        </li>
                      )
                      : null}
                    {filtered.map((name) => (
                      <li key={name} role="none">
                        <Tooltip content={name}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={value === name}
                            className="hmi-ai-model__option"
                            aria-label={name}
                            onClick={() => choose(name)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                choose(name)
                              } else if (event.key === 'ArrowDown') moveOptionFocus(event, 1)
                              else if (event.key === 'ArrowUp') moveOptionFocus(event, -1)
                            }}
                          >
                            <span className="hmi-ai-model__option-main">
                              <span className="hmi-ai-model__option-name">{name}</span>
                            </span>
                            {value === name ? <IconCheck size={12} /> : null}
                          </button>
                        </Tooltip>
                      </li>
                    ))}
                  </ul>
                  {query.trim() !== '' && filtered.length === 0
                    ? <p className="hmi-ai-model__status">没有匹配的模型。</p>
                    : null}
                  {query.trim() === '' && models.length === 0
                    ? <p className="hmi-ai-model__status">当前接口没有返回可用模型，可进入模型设置手动填写。</p>
                    : null}
                </>
              )
              : null}

            <div className="hmi-ai-model__foot">
              <button
                type="button"
                className="hmi-btn hmi-btn--link"
                onClick={() => { close(false); onOpenSettings() }}
              >
                进入模型设置
              </button>
            </div>
          </div>
        )
        : null}
    </div>
  )
}

/** 与设置弹窗同一套可信状态码映射，绝不展示服务商原始错误正文或密钥。 */
function describeModelListError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '登录已失效，请重新登录。'
    if (cause.status === 403) return '当前环境或账号无权获取模型列表。'
    if (cause.status === 400) {
      return cause.code === 'INVALID_AI_REQUEST'
        ? '请求参数不正确，请检查接口地址。'
        : '接口地址或连接参数不正确。'
    }
    if (cause.status === 502) return '无法从模型服务获取列表，请检查地址和密钥后重试。'
    if (cause.status === 504) return '获取模型列表超时，请重试。'
    return `获取模型列表失败（HTTP ${cause.status}）。`
  }
  return '获取模型列表失败，请检查网络后重试。'
}
