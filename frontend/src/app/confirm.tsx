import { useEffect } from 'react'

export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  tone?: 'default' | 'danger'
  onConfirm: () => void
}

export function ConfirmDialog({ request, onCancel }: {
  request: ConfirmRequest
  onCancel: () => void
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <div className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel()
    }}>
      <div className="hmi-dialog hmi-dialog--narrow" role="dialog" aria-modal="true" aria-label={request.title}>
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">{request.title}</span>
        </header>
        <div className="hmi-dialog__body">
          <p className="hmi-confirm__message">{request.message}</p>
        </div>
        <footer className="hmi-dialog__foot">
          <button type="button" className="hmi-btn" onClick={onCancel} autoFocus>取消</button>
          <button
            type="button"
            className={request.tone === 'danger' ? 'hmi-btn hmi-btn--danger' : 'hmi-btn hmi-btn--primary'}
            onClick={() => {
              onCancel()
              request.onConfirm()
            }}
          >
            {request.confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  )
}
