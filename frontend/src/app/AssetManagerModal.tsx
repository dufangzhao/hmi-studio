import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AssetItem } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { IconClose } from './icons'
import type { Notify } from './toast'
import './phase12.css'

export interface AssetManagerModalProps {
  open: boolean
  mode: 'manage' | 'pick'
  onClose: () => void
  onPick?: (relativePath: string) => void
  onNotify: Notify
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function AssetManagerModal({
  open,
  mode,
  onClose,
  onPick,
  onNotify,
}: AssetManagerModalProps) {
  const [assets, setAssets] = useState<readonly AssetItem[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [subdir, setSubdir] = useState('')
  const [pendingDelete, setPendingDelete] = useState<{ path: string; message: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const res = await apiClient.listAssets()
      setAssets(res.items)
    } catch (cause) {
      onNotify(`读取素材列表失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    if (!open) return
    setPendingDelete(null)
    void refresh()
  }, [open, refresh])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose, open])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return assets
    return assets.filter((a) => a.path.toLowerCase().includes(q))
  }, [assets, query])

  if (!open) return null

  async function handleUpload(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try {
      const res = await apiClient.uploadAsset(file, { folder: subdir.trim() || undefined })
      await refresh()
      onNotify(`已上传素材：${res.item.path}`, 'success')
      if (mode === 'pick' && onPick) {
        onPick(res.item.path)
        onClose()
      }
    } catch (cause) {
      onNotify(`上传失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleDelete(path: string, force = false) {
    setBusy(true)
    try {
      await apiClient.deleteAsset(path, { force })
      setPendingDelete(null)
      await refresh()
      onNotify(`已删除素材：${path}`, 'success')
    } catch (cause) {
      if (!force && cause instanceof HmiApiError && cause.status === 409) {
        setPendingDelete({
          path,
          message: cause.message || '该素材仍被画面引用。',
        })
      } else {
        onNotify(`删除素材失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (!busy && event.target === event.currentTarget) onClose()
      }}
    >
      <div className="hmi-dialog hmi-p12-modal" role="dialog" aria-modal="true" aria-label={mode === 'pick' ? '选择素材' : '素材库'}>
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">{mode === 'pick' ? '选择素材' : '素材库管理'}</span>
          <span className="hmi-dialog__sub tabular-nums">共 {assets.length} 项</span>
          <button type="button" className="hmi-icon-btn" onClick={onClose} disabled={busy} aria-label="关闭">
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body hmi-p12-modal__body">
          <div className="hmi-p12-asset-toolbar">
            <input
              className="hmi-input"
              placeholder="按路径搜索素材…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <input
              className="hmi-input tabular-nums"
              placeholder="可选子目录，如 equipment"
              value={subdir}
              onChange={(e) => setSubdir(e.target.value)}
              style={{ maxWidth: 180 }}
            />
            <input
              ref={fileInputRef}
              type="file"
              accept=".svg,.png,.jpg,.jpeg,.webp"
              hidden
              onChange={(e) => { void handleUpload(e.target.files?.[0]) }}
            />
            <button
              type="button"
              className="hmi-btn hmi-btn--primary"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              上传图片
            </button>
          </div>

          {pendingDelete && (
            <div className="hmi-alert hmi-alert--warn" role="alert">
              <div className="hmi-alert__main">
                <strong>「{pendingDelete.path}」仍被引用：</strong>
                <span>{pendingDelete.message}</span>
              </div>
              <div className="hmi-alert__actions">
                <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setPendingDelete(null)}>取消</button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--danger hmi-btn--tiny"
                  disabled={busy}
                  onClick={() => { void handleDelete(pendingDelete.path, true) }}
                >
                  强制删除
                </button>
              </div>
            </div>
          )}

          {loading && assets.length === 0 ? (
            <p className="hmi-muted">正在加载素材…</p>
          ) : filtered.length === 0 ? (
            <p className="hmi-muted">暂无匹配的素材图片（支持 SVG / PNG / JPG / WebP，最大 5MB）。</p>
          ) : (
            <div className="hmi-p12-asset-grid">
              {filtered.map((item) => (
                <div key={item.path} className="hmi-p12-asset-card">
                  <div className="hmi-p12-asset-thumb">
                    <img src={item.url} alt={item.path} loading="lazy" />
                  </div>
                  <div className="hmi-p12-asset-meta">
                    <span className="hmi-p12-asset-path tabular-nums" title={item.path}>{item.path}</span>
                    <span className="hmi-muted tabular-nums">
                      {formatBytes(item.sizeBytes)} · {item.contentType}
                    </span>
                  </div>
                  <div className="hmi-p12-asset-ops">
                    {mode === 'pick' && onPick && (
                      <button
                        type="button"
                        className="hmi-btn hmi-btn--primary hmi-btn--tiny"
                        onClick={() => {
                          onPick(item.path)
                          onClose()
                        }}
                      >
                        选用
                      </button>
                    )}
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--danger-outline hmi-btn--tiny"
                      disabled={busy}
                      onClick={() => { void handleDelete(item.path, false) }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
