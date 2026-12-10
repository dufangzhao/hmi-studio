import type { ConnectionStatus } from '../services/wsClient'

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connected: '已连接',
  connecting: '连接中…',
  reconnecting: '重连中…',
  disconnected: '已断开',
}

export interface EmbedStatusDotProps {
  status: ConnectionStatus
  reloadError: { file: string; message: string } | null
  pendingReload: { revision: number } | null
}

/**
 * 嵌入态状态收敛点（`ui-spec.md` §6.6）：
 * 不弹出顶部诊断条破坏宿主排版，只保留右上角 8px 指示点，悬停显示 tooltip。
 */
export function EmbedStatusDot({ status, reloadError, pendingReload }: EmbedStatusDotProps) {
  const tone = reloadError ? 'bad' : pendingReload ? 'warn' : status === 'connected' ? 'good' : 'unknown'
  const title = reloadError
    ? `外部文件校验失败（保留上一有效画面）：${reloadError.file} · ${reloadError.message}`
    : pendingReload
      ? `检测到外部更新 rev ${pendingReload.revision}，本地存在未保存编辑`
      : `WebSocket ${STATUS_TEXT[status]}`
  return (
    <span className="hmi-embed-dot" data-tone={tone} title={title} role="status" aria-label={title} />
  )
}
