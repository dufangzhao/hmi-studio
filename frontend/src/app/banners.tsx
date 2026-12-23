import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ConfirmModal } from '../components/ConfirmModal'
import type { DiagnosticItem } from '../contracts'
import { IconClose, IconError, IconWarning } from './icons'
import type { ReloadHint } from './screenSync'
import type { ProjectReloadError } from './useProjectSession'

export function ScreenOverlays({ conflict, pendingReload, reloadError, saving, displayMode = false, onReload, onForce, onKeep,
  onDismissError, leading }: {
  conflict: ConflictSummary | null
  pendingReload: ReloadHint | null
  reloadError: ProjectReloadError | null
  saving: boolean
  displayMode?: boolean
  onReload: () => void
  onForce: () => void
  onKeep: () => void
  onDismissError: () => void
  /** 置顶槽位：高优先级报警浮条复用同一个 `.hmi-overlay-stack`，避免嵌套定位。 */
  leading?: ReactNode
}) {
  if (!conflict && !pendingReload && !reloadError && !leading) return null
  return (
    <div className="hmi-overlay-stack">
      {leading}
      {conflict
        ? <ConflictBar {...{ conflict, saving, onReload, onForce }} />
        : pendingReload && <PendingReloadBar revision={pendingReload.revision} {...{ saving, onReload, onKeep }} />}
      {reloadError ? <ReloadErrorBar {...reloadError} displayMode={displayMode} onDismiss={onDismissError} /> : null}
    </div>
  )
}

export function ReloadErrorBar({ file, message, diagnostics, displayMode = false, onDismiss }: {
  file: string
  message: string
  diagnostics: readonly DiagnosticItem[]
  displayMode?: boolean
  onDismiss: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  if (displayMode) {
    return (
      <div className="hmi-alert hmi-alert--error" role="alert">
        <span className="hmi-alert__icon" aria-hidden="true"><IconError size={16} /></span>
        <div className="hmi-alert__main">
          <div className="hmi-alert__line">
            <strong>画面更新失败，已保留当前有效画面继续运行</strong>
          </div>
        </div>
        <button type="button" className="hmi-icon-btn" onClick={onDismiss} aria-label="关闭提示">
          <IconClose size={14} />
        </button>
      </div>
    )
  }
  return (
    <div className="hmi-alert hmi-alert--error" role="alert">
      <span className="hmi-alert__icon" aria-hidden="true"><IconError size={16} /></span>
      <div className="hmi-alert__main">
        <div className="hmi-alert__line">
          <strong>外部文件校验失败，保留上一有效画面继续运行</strong>
          <span className="hmi-alert__file tabular-nums">{file}</span>
          {diagnostics.length > 0
            ? (
              <button type="button" className="hmi-btn hmi-btn--link" onClick={() => setExpanded((value) => !value)}>
                {expanded ? '收起详情' : `展开详情 (${diagnostics.length})`}
              </button>
            )
            : null}
        </div>
        <div className="hmi-alert__sub">{message}</div>
        {expanded
          ? (
            <ul className="hmi-alert__list">
              {diagnostics.map((item, index) => (
                <li key={`${item.code}-${index}`}>
                  <span className="tabular-nums">[{item.code}]</span>
                  {item.line !== undefined
                    ? <span className="tabular-nums">{` ${item.line}${item.column !== undefined ? `:${item.column}` : ''}`}</span>
                    : null}
                  <span>{` · ${item.message}`}</span>
                </li>
              ))}
            </ul>
          )
          : null}
      </div>
      <button type="button" className="hmi-icon-btn" onClick={onDismiss} aria-label="关闭诊断条">
        <IconClose size={14} />
      </button>
    </div>
  )
}

export function PendingReloadBar({ revision, saving, onReload, onKeep }: {
  revision: number
  saving: boolean
  onReload: () => void
  onKeep: () => void
}) {
  return (
    <div className="hmi-alert hmi-alert--warn" role="status">
      <span className="hmi-alert__icon" aria-hidden="true"><IconWarning size={16} /></span>
      <div className="hmi-alert__main">
        <div className="hmi-alert__line">
          <strong>检测到外部文件更新</strong>
          <span className="tabular-nums hmi-muted">磁盘版本 rev {revision}</span>
        </div>
        <div className="hmi-alert__sub">当前画面存在未保存编辑，已为你保留本地改动。</div>
      </div>
      <div className="hmi-alert__actions">
        <button type="button" className="hmi-btn hmi-btn--primary" disabled={saving} onClick={onReload}>重新加载磁盘版本</button>
        <button type="button" className="hmi-btn" onClick={onKeep}>继续编辑</button>
      </div>
    </div>
  )
}

export interface ConflictSummary {
  localRevision: number
  diskRevision: number | null
  localNodes: number
  localEdges: number
  diskNodes: number | null
  diskEdges: number | null
  message: string
}

export function ConflictBar({ conflict, saving, onReload, onForce }: {
  conflict: ConflictSummary
  saving: boolean
  onReload: () => void
  onForce: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const numbers = useMemo(() => ({
    local: `${conflict.localRevision}（${conflict.localNodes} 节点 / ${conflict.localEdges} 连线）`,
    disk: conflict.diskRevision === null
      ? '未知'
      : `${conflict.diskRevision}（${conflict.diskNodes ?? '?'} 节点 / ${conflict.diskEdges ?? '?'} 连线）`,
  }), [conflict])

  return (
    <div className="hmi-alert hmi-alert--conflict" role="alert">
      <span className="hmi-alert__icon" aria-hidden="true"><IconWarning size={16} /></span>
      <div className="hmi-alert__main">
        <div className="hmi-alert__line">
          <strong>画面版本冲突，已暂停保存</strong>
          <span className="hmi-muted tabular-nums">本地 rev {numbers.local} · 磁盘 rev {numbers.disk}</span>
        </div>
        <div className="hmi-alert__sub">{conflict.message}</div>
      </div>
      <div className="hmi-alert__actions">
        <button type="button" className="hmi-btn hmi-btn--primary" disabled={saving} onClick={onReload}>重新加载磁盘版本</button>
        <button type="button" className="hmi-btn hmi-btn--danger-outline" disabled={saving} onClick={() => setConfirming(true)}>
          强制覆盖保存
        </button>
      </div>
      {confirming
        ? (() => {
            const modal = (
              <ConfirmModal
                title="确认强制覆盖保存"
                ariaLabel="确认强制覆盖保存"
                role="alertdialog"
                tone="danger"
                icon="warning"
                busy={saving}
                splitFooter
                message="强制覆盖会直接用当前本地草稿替换磁盘上的最新版本，可能导致其他协作者或外部修改丢失。"
                onCancel={() => { if (!saving) setConfirming(false) }}
                footer={(
                  <>
                    <button type="button" className="hmi-btn" disabled={saving} autoFocus onClick={() => setConfirming(false)}>取消</button>
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--danger"
                      disabled={saving}
                      onClick={() => {
                        setConfirming(false)
                        onForce()
                      }}
                    >
                      确认强制覆盖
                    </button>
                  </>
                )}
              >
                <div className="hmi-confirm-modal__detail tabular-nums">
                  <div>本地草稿：rev {numbers.local}</div>
                  <div>磁盘版本：rev {numbers.disk}</div>
                </div>
              </ConfirmModal>
            )
            return typeof document !== 'undefined' && document.body ? createPortal(modal, document.body) : modal
          })()
        : null}
    </div>
  )
}
