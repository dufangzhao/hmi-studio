import { useEffect, useId, useRef, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { HmiRole, ProjectBranding } from '../contracts'
import { getAssetUrl, HmiApiError } from '../services/apiClient'
import { authStore } from '../services/authStore'
import { IconClose, IconLock, IconUser } from '../app/icons'
import { roleLabel } from './format'

/** `dev` 模式 4 个演示账号（与后端 `AuthService.DemoUsers` 严格一致）。 */
const DEMO_CREDENTIALS: Readonly<Record<HmiRole, { username: string; password: string }>> = {
  admin: { username: 'admin', password: 'admin123' },
  engineer: { username: 'engineer', password: 'eng123' },
  operator: { username: 'operator', password: 'op123' },
  viewer: { username: 'viewer', password: 'view123' },
}

export interface LoginModalProps {
  open: boolean
  /** `dev` 模式下服务端返回的演示角色清单；为空数组则不显示快捷填充。 */
  devQuickAccounts?: readonly HmiRole[]
  /** 打开登录框的原因（如「执行控制需要操作员及以上账号」），显示为顶部提示。 */
  hint?: string | null
  branding?: ProjectBranding
  projectName?: string
  displayMode?: boolean
  onClose: () => void
  onSuccess?: (username: string) => void
}

function resolveLogoUrl(logo: string | undefined): string | null {
  const trimmed = logo?.trim()
  if (!trimmed) return null
  try {
    return getAssetUrl(trimmed)
  } catch {
    return null
  }
}

export function LoginModal({ open, devQuickAccounts = [], hint, branding, projectName, displayMode = false, onClose, onSuccess }: LoginModalProps) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const usernameId = useId()
  const passwordId = useId()
  const firstField = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setPending(false)
    const timer = setTimeout(() => firstField.current?.focus(), 0)
    return () => clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  if (!open) return null

  function fill(role: HmiRole): void {
    const credential = DEMO_CREDENTIALS[role]
    setUsername(credential.username)
    setPassword(credential.password)
    setError(null)
  }

  async function submit(event?: { preventDefault: () => void }): Promise<void> {
    event?.preventDefault()
    if (pending) return
    const name = username.trim()
    if (!name || !password) {
      setError('请输入用户名与口令。')
      return
    }
    setPending(true)
    setError(null)
    try {
      const user = await authStore.login(name, password)
      setPassword('')
      onSuccess?.(user.username)
      onClose()
    } catch (cause) {
      setError(describeLoginFailure(cause, branding?.hidePlatformBrand === true || displayMode))
    } finally {
      setPending(false)
    }
  }

  const hidePlatformBrand = branding?.hidePlatformBrand === true || displayMode
  const logoUrl = resolveLogoUrl(branding?.logo)
  const modalTitle = hidePlatformBrand
    ? (branding?.title?.trim() || projectName?.trim() || '系统登录')
    : '登录 HMI'

  return (
    <div
      className="hmi-modal-backdrop" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <form
        className="hmi-dialog hmi-dialog--narrow hmi-login" role="dialog" aria-modal="true"
        aria-labelledby="hmi-login-title" onSubmit={(event) => void submit(event)}
      >
        <header className="hmi-dialog__head">
          <div className="hmi-login__head-brand">
            {logoUrl ? (
              <span className="hmi-brand-logo-badge hmi-brand-logo-badge--compact">
                <img className="hmi-brand-logo-img" src={logoUrl} alt={modalTitle} />
              </span>
            ) : null}
            <span className="hmi-dialog__title" id="hmi-login-title">{modalTitle}</span>
          </div>
          <button type="button" className="hmi-icon-btn" aria-label="关闭登录框" onClick={onClose}>
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body">
          {hint ? <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">{hint}</p> : null}

          <div className="hmi-form__row">
            <label className="hmi-form__label" htmlFor={usernameId}>
              <span>用户名</span>
            </label>
            <div className="hmi-form__control hmi-login__field">
              <IconUser size={14} />
              <input
                id={usernameId} ref={firstField} className="hmi-input" value={username}
                autoComplete="username" spellCheck={false} disabled={pending}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
          </div>

          <div className="hmi-form__row">
            <label className="hmi-form__label" htmlFor={passwordId}>
              <span>口令</span>
            </label>
            <div className="hmi-form__control hmi-login__field">
              <IconLock size={14} />
              <input
                id={passwordId} className="hmi-input" type="password" value={password}
                autoComplete="current-password" disabled={pending}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </div>

          {error ? <p className="hmi-form__error" role="alert">{error}</p> : null}

          {devQuickAccounts.length > 0
            ? (
              <div className="hmi-login__quick">
                <p className="hmi-form__hint">
                  开发模式演示账号（点击填充后直接登录，用于快速验证各角色权限）：
                </p>
                <div className="hmi-chip-row">
                  {devQuickAccounts.map((role) => (
                    <Tooltip key={role} content={`${roleLabel(role)} · ${DEMO_CREDENTIALS[role]?.username ?? role}`}>
                      <button
                        type="button" className="hmi-chip" disabled={pending}
                        onClick={() => fill(role)}
                      >
                        {roleLabel(role)}
                        <span className="hmi-login__chip-id">
                          {DEMO_CREDENTIALS[role]?.username ?? role}
                        </span>
                      </button>
                    </Tooltip>
                  ))}
                </div>
              </div>
            )
            : null}
        </div>

        <footer className="hmi-dialog__foot">
          <span className="hmi-muted">会话通过 HttpOnly Cookie 保存，不写入浏览器存储。</span>
          <button type="button" className="hmi-btn" disabled={pending} onClick={onClose}>取消</button>
          <button type="submit" className="hmi-btn hmi-btn--primary" disabled={pending}>
            {pending ? '登录中…' : '登录'}
          </button>
        </footer>
      </form>
    </div>
  )
}

function describeLoginFailure(cause: unknown, neutralBrand = false): string {
  const clean = (text: string) => (neutralBrand
    ? text.replace(/HMI\s*API\s*请求失败/g, '服务请求失败').replace(/HMI\s*服务/g, '监控服务').replace(/\bHMI\b/g, '系统')
    : text)
  if (cause instanceof HmiApiError) {
    if (cause.status === 401) return '用户名或口令不正确。'
    if (cause.status === 403) return '该账号已被停用，请联系管理员。'
    if (cause.status === 400) return '用户名或口令格式不合法。'
    if (cause.serverMessage) return `登录失败：${clean(cause.serverMessage)}`
    return `登录失败（HTTP ${cause.status}）。`
  }
  if (cause instanceof Error) {
    return `登录失败：${clean(cause.message)}`
  }
  return '登录失败，请稍后重试。'
}
