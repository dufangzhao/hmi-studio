import { useEffect, useMemo, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { DiagnosticItem, DiagnosticsReport } from '../contracts'
import { apiClient } from '../services/apiClient'
import { IconClose, IconRefresh, IconWarning } from './icons'

interface DiagnosticsDialogProps {
  open: boolean
  report: DiagnosticsReport | null
  loading: boolean
  onRefresh: () => void
  onClose: () => void
}

function location(item: DiagnosticItem): string {
  const parts = [item.file]
  if (item.path) parts.push(item.path)
  if (item.line !== undefined) parts.push(`行 ${item.line}${item.column !== undefined ? `:${item.column}` : ''}`)
  return parts.filter(Boolean).join(' · ')
}

export function DiagnosticsDialog({ open, report, loading, onRefresh, onClose }: DiagnosticsDialogProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <div className="hmi-dialog hmi-dialog--wide" role="dialog" aria-modal="true" aria-label="工程诊断">
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">工程诊断</span>
          <span className="hmi-dialog__count tabular-nums">
            {report ? `${report.errorCount} 错误 / ${report.warningCount} 警告` : '尚未加载'}
          </span>
          <Tooltip content="刷新诊断">
            <button type="button" className="hmi-icon-btn" onClick={onRefresh} aria-label="刷新诊断">
              <IconRefresh size={14} />
            </button>
          </Tooltip>
          <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="关闭诊断">
            <IconClose size={14} />
          </button>
        </header>
        <div className="hmi-dialog__body">
          {loading && !report ? <p className="hmi-muted">正在读取诊断…</p> : null}
          {report && report.diagnostics.length === 0
            ? <p className="hmi-muted">工程校验通过，无诊断项。</p>
            : null}
          {report && report.diagnostics.length > 0
            ? (
              <ul className="hmi-diagnostics">
                {report.diagnostics.map((item, index) => (
                  <li key={`${item.code}-${item.file}-${index}`} className="hmi-diagnostics__row" data-severity={item.severity}>
                    <span className="hmi-diagnostics__code tabular-nums">[{item.code}]</span>
                    <span className="hmi-diagnostics__message">{item.message}</span>
                    <span className="hmi-diagnostics__where tabular-nums">{location(item)}</span>
                  </li>
                ))}
              </ul>
            )
            : null}
        </div>
        <footer className="hmi-dialog__foot">
          <span className="hmi-muted">
            <IconWarning size={13} /> 保存前请先清除 error 级诊断。
          </span>
          <button type="button" className="hmi-btn" onClick={onClose}>关闭</button>
        </footer>
      </div>
    </div>
  )
}

export function useDiagnostics() {
  const [report, setReport] = useState<DiagnosticsReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)

  const refresh = useMemo(() => async () => {
    setLoading(true)
    try {
      setReport(await apiClient.getDiagnostics())
    } catch {
      setReport(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const show = useMemo(() => () => {
    setOpen(true)
    void refresh()
  }, [refresh])

  const close = useMemo(() => () => setOpen(false), [])

  return { report, loading, open, refresh, show, close }
}
