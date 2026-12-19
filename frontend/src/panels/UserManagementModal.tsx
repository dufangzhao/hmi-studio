import { useCallback, useEffect, useMemo, useState } from 'react'
import { ConfirmModal } from '../components/ConfirmModal'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type { HmiRole, UserSummary } from '../contracts'
import { ROLE_RANK } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { apiClient } from '../services/apiClient'
import { useAuth } from '../services/authStore'
import { IconCheck, IconClose, IconRefresh, IconUser } from '../app/icons'
import { formatDateTime, roleLabel } from './format'

const ROLES: readonly HmiRole[] = ['viewer', 'operator', 'engineer', 'admin']

export interface UserManagementModalProps {
  open: boolean
  onClose: () => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

/**
 * 管理员用户管理：列出用户、新建、行内改角色 / 启停 / 重置口令。
 * 仅 `admin` 可打开（入口由 TopBar 门控），服务端同样强制 `RequireRole(Admin)`。
 */
export function UserManagementModal({ open, onClose, onNotify }: UserManagementModalProps) {
  const auth = useAuth()
  const [users, setUsers] = useState<readonly UserSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set())
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState<{ username: string; password: string; role: HmiRole }>({
    username: '', password: '', role: 'operator',
  })
  const [resetTarget, setResetTarget] = useState<UserSummary | null>(null)
  const [resetPasswordText, setResetPasswordText] = useState('')
  const [resetError, setResetError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setUsers(await apiClient.listUsers())
    } catch (cause) {
      setError(describeUserError(cause, '读取用户列表失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void reload()
    setDraft({ username: '', password: '', role: 'operator' })
    setResetTarget(null)
    setResetPasswordText('')
    setResetError(null)
  }, [open, reload])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isOpenSelectTarget(event.target)) return
        if (resetTarget) return
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose, resetTarget])

  const activeAdminCount = useMemo(
    () => users.filter((user) => user.role === 'admin' && user.isActive).length,
    [users],
  )

  if (!open) return null

  async function mutate(id: number, patch: Parameters<typeof apiClient.updateUser>[1], label: string) {
    setBusy((current) => new Set(current).add(id))
    try {
      const updated = await apiClient.updateUser(id, patch)
      setUsers((current) => current.map((user) => user.id === updated.id ? updated : user))
      onNotify(`${label}已更新`, 'success')
    } catch (cause) {
      onNotify(describeUserError(cause, `${label}更新失败`), 'error')
      // 冲突后重新拉取，保证界面与服务端一致（尤其是最后管理员计数）。
      void reload()
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
    }
  }

  async function create() {
    const username = draft.username.trim()
    if (!username || !draft.password) {
      onNotify('请填写用户名与初始口令', 'warn')
      return
    }
    setCreating(true)
    try {
      const created = await apiClient.createUser({ username, password: draft.password, role: draft.role })
      setUsers((current) => [...current, created])
      setDraft({ username: '', password: '', role: 'operator' })
      onNotify(`用户 ${created.username} 已创建`, 'success')
    } catch (cause) {
      onNotify(describeUserError(cause, '新建用户失败'), 'error')
    } finally {
      setCreating(false)
    }
  }

  function openResetPassword(user: UserSummary) {
    setResetTarget(user)
    setResetPasswordText('')
    setResetError(null)
  }

  async function submitResetPassword() {
    if (!resetTarget) return
    if (!resetPasswordText) {
      setResetError('新口令不能为空。')
      return
    }
    const target = resetTarget
    const password = resetPasswordText
    setResetTarget(null)
    setResetPasswordText('')
    setResetError(null)
    await mutate(target.id, { password }, `${target.username} 口令`)
  }

  return (
    <div
      className="hmi-modal-backdrop" role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="hmi-dialog hmi-dialog--wide" role="dialog" aria-modal="true" aria-labelledby="hmi-users-title">
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title" id="hmi-users-title">用户管理</span>
          <span className="hmi-dialog__sub">当前操作者：{auth.user?.username ?? '—'}</span>
          <button type="button" className="hmi-icon-btn" aria-label="刷新用户列表" onClick={() => void reload()}>
            <IconRefresh size={14} />
          </button>
          <button type="button" className="hmi-icon-btn" aria-label="关闭用户管理" onClick={onClose}>
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body">
          {error ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p> : null}
          {activeAdminCount <= 1
            ? (
              <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                当前仅有 {activeAdminCount} 个活跃管理员：停用或降权最后一个管理员会被服务端以
                {' '}<code>409 LAST_ACTIVE_ADMIN</code> 拒绝。
              </p>
            )
            : null}

          <table className="hmi-users">
            <thead>
              <tr>
                <th scope="col">用户名</th>
                <th scope="col">角色</th>
                <th scope="col">状态</th>
                <th scope="col">创建时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {loading && users.length === 0
                ? <tr><td colSpan={5} className="hmi-muted hmi-users__empty">加载中…</td></tr>
                : null}
              {!loading && users.length === 0
                ? <tr><td colSpan={5} className="hmi-muted hmi-users__empty">暂无用户。</td></tr>
                : null}
              {users.map((user) => {
                const disabled = busy.has(user.id)
                const isSelf = auth.user?.id === user.id
                return (
                  <tr key={user.id} data-inactive={!user.isActive}>
                    <td>
                      <span className="hmi-users__name">
                        <IconUser size={12} />
                        {user.username}
                        {isSelf ? <span className="hmi-badge hmi-badge--micro">本人</span> : null}
                      </span>
                    </td>
                    <td>
                      <select
                        className="hmi-input hmi-input--select"
                        value={user.role}
                        disabled={disabled}
                        aria-label={`${user.username} 的角色`}
                        onChange={(event) => {
                          const role = event.target.value as HmiRole
                          if (role === user.role) return
                          void mutate(user.id, { role }, `${user.username} 角色`)
                        }}
                      >
                        {ROLES.map((role) => (
                          <option key={role} value={role}>{roleLabel(role)}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className="hmi-users__state" data-active={user.isActive}>
                        {user.isActive ? <IconCheck size={12} /> : null}
                        {user.isActive ? '启用' : '停用'}
                      </span>
                    </td>
                    <td className="tabular-nums hmi-users__time">{formatDateTime(user.createdAtMs)}</td>
                    <td>
                      <div className="hmi-users__actions">
                        <button
                          type="button" className="hmi-btn hmi-btn--tiny" disabled={disabled}
                          onClick={() => void mutate(user.id, { isActive: !user.isActive },
                            `${user.username} 状态`)}
                        >
                          {user.isActive ? '停用' : '启用'}
                        </button>
                        <button
                          type="button" className="hmi-btn hmi-btn--tiny" disabled={disabled}
                          onClick={() => openResetPassword(user)}
                        >
                          重置口令
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          <section className="hmi-users__create" aria-label="新建用户">
            <h3 className="hmi-section-title">新建用户</h3>
            <div className="hmi-users__create-row">
              <label className="hmi-form__row">
                <span className="hmi-form__label">用户名</span>
                <input
                  className="hmi-input" value={draft.username} autoComplete="off" spellCheck={false}
                  disabled={creating}
                  onChange={(event) => setDraft((current) => ({ ...current, username: event.target.value }))}
                />
              </label>
              <label className="hmi-form__row">
                <span className="hmi-form__label">初始口令</span>
                <input
                  className="hmi-input" type="password" value={draft.password} autoComplete="new-password"
                  disabled={creating}
                  onChange={(event) => setDraft((current) => ({ ...current, password: event.target.value }))}
                />
              </label>
              <label className="hmi-form__row">
                <span className="hmi-form__label">角色</span>
                <select
                  className="hmi-input hmi-input--select" value={draft.role} disabled={creating}
                  onChange={(event) => setDraft((current) => ({
                    ...current, role: event.target.value as HmiRole,
                  }))}
                >
                  {ROLES.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}
                </select>
              </label>
              <button
                type="button" className="hmi-btn hmi-btn--primary hmi-users__create-btn"
                disabled={creating} onClick={() => void create()}
              >
                {creating ? '创建中…' : '新建'}
              </button>
            </div>
            <p className="hmi-form__hint">
              口令由服务端以 PBKDF2-SHA256 加盐散列存储；角色等级
              {' '}{ROLES.map((role) => `${roleLabel(role)}=${ROLE_RANK[role]}`).join(' / ')}。
            </p>
          </section>
        </div>

        <footer className="hmi-dialog__foot">
          <span className="hmi-muted tabular-nums">共 {users.length} 个账号</span>
          <button type="button" className="hmi-btn" onClick={onClose}>关闭</button>
        </footer>
      </div>
      {resetTarget ? (
        <ConfirmModal
          title="重置用户口令"
          subtitle={`目标账号：${resetTarget.username}`}
          ariaLabel="重置用户口令"
          role="alertdialog"
          tone="warn"
          icon="lock"
          busy={busy.has(resetTarget.id)}
          splitFooter
          onCancel={() => {
            if (!busy.has(resetTarget.id)) {
              setResetTarget(null)
              setResetPasswordText('')
              setResetError(null)
            }
          }}
          footer={(
            <>
              <button
                type="button"
                className="hmi-btn"
                disabled={busy.has(resetTarget.id)}
                onClick={() => {
                  setResetTarget(null)
                  setResetPasswordText('')
                  setResetError(null)
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="hmi-btn hmi-btn--primary"
                disabled={busy.has(resetTarget.id)}
                onClick={() => void submitResetPassword()}
              >
                确认重置口令
              </button>
            </>
          )}
        >
          <label className="hmi-form__row">
            <span className="hmi-form__label">新口令</span>
            <input
              className="hmi-input"
              type="password"
              aria-label="新口令"
              autoComplete="new-password"
              autoFocus
              value={resetPasswordText}
              onChange={(event) => {
                setResetPasswordText(event.target.value)
                if (resetError) setResetError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void submitResetPassword()
                }
              }}
            />
            {resetError ? <span className="hmi-form__error" role="alert">{resetError}</span> : null}
          </label>
        </ConfirmModal>
      ) : null}
    </div>
  )
}

function describeUserError(cause: unknown, prefix: string): string {
  if (cause instanceof HmiApiError) {
    if (cause.code === 'LAST_ACTIVE_ADMIN') {
      return '不能停用或降权最后一个活跃管理员（409 LAST_ACTIVE_ADMIN）。'
    }
    if (cause.code === 'USERNAME_EXISTS') return '该用户名已被占用（409 USERNAME_EXISTS）。'
    if (cause.status === 403) return '仅管理员可管理用户（403）。'
    if (cause.status === 401) return '登录已失效，请重新登录（401）。'
    if (cause.status === 400) return '用户名、口令或角色不合法（400）。'
    if (cause.status === 404) return '该用户不存在（404）。'
    return `${prefix}（HTTP ${cause.status}）`
  }
  if (cause instanceof Error) return `${prefix}：${cause.message}`
  return `${prefix}，请稍后重试。`
}
