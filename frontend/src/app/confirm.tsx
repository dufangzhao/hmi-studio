import { useEffect, useRef, useState } from 'react'
import { renderConfirmModal } from '../components/ConfirmModal'

export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  cancelLabel?: string
  primaryAction?: { label: string; onAction: () => void | Promise<void> }
  tone?: 'default' | 'danger'
  onConfirm: () => void
}

export function ConfirmDialog({ request, onCancel }: {
  request: ConfirmRequest
  onCancel: () => void
}) {
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const primary = request.primaryAction
  const runPrimary = async () => {
    if (!primary || running.current) return
    running.current = true
    setBusy(true)
    try {
      await primary.onAction()
    } finally {
      running.current = false
      setBusy(false)
      onCancel()
    }
  }
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !running.current) {
        event.preventDefault?.()
        event.stopPropagation?.()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  return renderConfirmModal({
    title: request.title,
    role: 'alertdialog',
    tone: request.tone === 'danger' ? 'danger' : 'warn',
    icon: 'warning',
    busy,
    splitFooter: true,
    message: request.message,
    onCancel: () => {
      if (!running.current) onCancel()
    },
    footer: (
      <>
        <button
          type="button"
          className="hmi-btn"
          disabled={busy}
          autoFocus
          onClick={() => {
            if (!running.current) onCancel()
          }}
        >
          {request.cancelLabel ?? '取消'}
        </button>
        <button
          type="button"
          disabled={busy}
          className={request.tone === 'danger'
            ? primary ? 'hmi-btn hmi-btn--danger-outline' : 'hmi-btn hmi-btn--danger'
            : primary ? 'hmi-btn' : 'hmi-btn hmi-btn--primary'}
          onClick={() => {
            if (running.current) return
            onCancel()
            request.onConfirm()
          }}
        >
          {request.confirmLabel}
        </button>
        {primary ? (
          <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy} onClick={runPrimary}>
            {primary.label}
          </button>
        ) : null}
      </>
    ),
  })
}
