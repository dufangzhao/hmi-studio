import { useEffect } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactElement, ReactNode, Ref } from 'react'
import { IconClose, IconLock, IconSave, IconTrash, IconWarning } from '../app/icons'
import './confirmModal.css'

export type ConfirmModalTone = 'primary' | 'warn' | 'danger'
export type ConfirmModalIcon = 'warning' | 'trash' | 'save' | 'lock'

export interface ConfirmModalProps {
  title: string
  subtitle?: string
  ariaLabel?: string
  role?: 'alertdialog' | 'dialog'
  tone?: ConfirmModalTone
  icon?: ConfirmModalIcon
  size?: 'narrow' | 'medium'
  elevated?: boolean
  busy?: boolean
  message?: ReactNode
  children?: ReactNode
  footer: ReactNode
  splitFooter?: boolean
  backdropRef?: Ref<HTMLDivElement>
  onCancel?: () => void
}

function toneIcon(icon: ConfirmModalIcon | undefined, tone: ConfirmModalTone): ReactNode {
  switch (icon) {
    case 'trash': return <IconTrash size={15} />
    case 'save': return <IconSave size={15} />
    case 'lock': return <IconLock size={15} />
    case 'warning': return <IconWarning size={15} />
    default:
      return tone === 'primary' ? <IconSave size={15} /> : <IconWarning size={15} />
  }
}

/**
 * 纯渲染辅助：直接返回宿主元素树，便于在 `<dialog>` 内或已有浅层单测组件中复用同一套确认弹窗视觉与 ARIA 契约。
 */
export function renderConfirmModal({
  title,
  subtitle,
  ariaLabel,
  role = 'alertdialog',
  tone = 'warn',
  icon,
  size = 'narrow',
  elevated = false,
  busy = false,
  message,
  children,
  footer,
  splitFooter = false,
  backdropRef,
  onCancel,
}: ConfirmModalProps): ReactElement {
  const handleBackdropMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation?.()
    if (!busy && onCancel && event.target === event.currentTarget) onCancel()
  }

  return (
    <div
      ref={backdropRef}
      className={elevated ? 'hmi-confirm-backdrop hmi-confirm-backdrop--elevated' : 'hmi-confirm-backdrop'}
      role="presentation"
      onMouseDown={handleBackdropMouseDown}
    >
      <div
        className="hmi-dialog hmi-confirm-modal"
        role={role}
        aria-modal="true"
        aria-label={ariaLabel ?? title}
        data-tone={tone}
        data-size={size}
        onMouseDown={(event) => event.stopPropagation?.()}
      >
        <header className="hmi-dialog__head hmi-confirm-modal__head">
          <span className="hmi-confirm-modal__icon" aria-hidden="true">
            {toneIcon(icon, tone)}
          </span>
          <div className="hmi-confirm-modal__heading">
            <span className="hmi-confirm-modal__title">{title}</span>
            {subtitle ? <span className="hmi-confirm-modal__subtitle tabular-nums" title={subtitle}>{subtitle}</span> : null}
          </div>
          {onCancel ? (
            <button
              type="button"
              className="hmi-icon-btn"
              aria-label={`关闭${title}`}
              disabled={busy}
              onClick={onCancel}
            >
              <IconClose size={14} />
            </button>
          ) : null}
        </header>

        <div className="hmi-dialog__body hmi-confirm-modal__body">
          {message !== undefined && message !== null
            ? <p className="hmi-confirm-modal__message">{message}</p>
            : null}
          {children}
        </div>

        <footer
          className={splitFooter
            ? 'hmi-dialog__foot hmi-confirm-modal__foot hmi-confirm-modal__foot--split'
            : 'hmi-dialog__foot hmi-confirm-modal__foot'}
          aria-busy={busy || undefined}
        >
          {footer}
        </footer>
      </div>
    </div>
  )
}

/**
 * 独立确认弹窗组件：托管捕获阶段 Escape 键，确保嵌套打开时优先关闭本弹窗而不关闭外层窗口。
 */
export function ConfirmModal(props: ConfirmModalProps) {
  const { busy = false, onCancel } = props
  useEffect(() => {
    if (!onCancel || typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault?.()
      event.stopPropagation?.()
      if (!busy) onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, onCancel])

  return renderConfirmModal(props)
}
