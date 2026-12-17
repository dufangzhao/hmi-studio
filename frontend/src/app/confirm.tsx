import { useEffect, useRef, useState } from 'react'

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
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !running.current) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (!running.current && event.target === event.currentTarget) onCancel()
    }}>
      <div className="hmi-dialog hmi-dialog--narrow" role="dialog" aria-modal="true" aria-label={request.title}>
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">{request.title}</span>
        </header>
        <div className="hmi-dialog__body">
          <p className="hmi-confirm__message">{request.message}</p>
        </div>
        <footer className="hmi-dialog__foot hmi-confirm__actions" aria-busy={busy}>
          <button type="button" className="hmi-btn" disabled={busy} onClick={() => {
            if (!running.current) onCancel()
          }} autoFocus>{request.cancelLabel ?? '取消'}</button>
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
          {primary && (
            <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy} onClick={runPrimary}>
              {primary.label}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}
