import { useEffect, useMemo } from 'react'
import type { FaceplateProps, ScreenJson, ScreenNode, WidgetManifest } from '../contracts'
import { getFaceplate, getWidgetManifest } from '../core/widgetRegistry'
import { apiClient } from '../services/apiClient'
import { useTagValues } from '../services/realtimeStore'
import { IconClose, IconWarning } from './icons'

export interface OpenFaceplate {
  faceplateId: string
  nodeId: string
}

interface FaceplateHostProps {
  open: OpenFaceplate | null
  screen: ScreenJson
  readonly: boolean
  onClose: () => void
}

export function FaceplateHost({ open, screen, readonly, onClose }: FaceplateHostProps) {
  const node = open ? screen.nodes.find(({ id }) => id === open.nodeId) : undefined
  const manifest = node ? getWidgetManifest(node.widgetId) : undefined

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open || !node || !manifest) return null
  // Faceplate 语义以画布传入的 id 为准；`faceplateOverride` 只决定控件自身点击时打开哪个。
  const faceplateId = open.faceplateId
  const Component = getFaceplate(faceplateId)

  return (
    <div className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      {Component
        ? <FaceplateBoundary {...{ Component, screen, node, manifest, readonly, onClose }} />
        : <FallbackFaceplate faceplateId={faceplateId} node={node} manifest={manifest} onClose={onClose} />}
    </div>
  )
}

function FaceplateBoundary(props: {
  Component: React.ComponentType<FaceplateProps>
  screen: ScreenJson
  node: ScreenNode
  manifest: WidgetManifest
  readonly: boolean
  onClose: () => void
}) {
  const { Component, screen, node, manifest, readonly, onClose } = props
  const values = useTagValues(node.tagBindings)
  const writeCommand = useMemo(() => apiClient.writeCommand, [])
  return (
    <Component
      screenId={screen.id}
      node={node}
      manifest={manifest}
      values={values}
      readonly={readonly}
      onClose={onClose}
      writeCommand={writeCommand}
    />
  )
}

/** 未注册 Faceplate 时的安全回退：不崩溃、不误下发，仅展示实时绑定值。 */
function FallbackFaceplate({ faceplateId, node, manifest, onClose }: {
  faceplateId: string
  node: ScreenNode
  manifest: WidgetManifest
  onClose: () => void
}) {
  const values = useTagValues(node.tagBindings)
  return (
    <div className="hmi-dialog" role="dialog" aria-modal="true" aria-label="Faceplate 不可用">
      <header className="hmi-dialog__head">
        <span className="hmi-dialog__title">{node.id}</span>
        <span className="hmi-dialog__sub">{manifest.name}</span>
        <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="关闭">
          <IconClose size={14} />
        </button>
      </header>
      <div className="hmi-dialog__body">
        <p className="hmi-alert hmi-alert--warn hmi-alert--inline">
          <IconWarning size={15} />
          <span>未注册 Faceplate「{faceplateId}」，已切换为只读状态回退视图。</span>
        </p>
        <dl className="hmi-kv">
          <dt>控件</dt><dd>{manifest.id}</dd>
          <dt>Faceplate</dt><dd className="tabular-nums">{faceplateId}</dd>
          {Object.entries(node.tagBindings).map(([slot, tagId]) => (
            <span key={slot} className="hmi-kv__pair">
              <dt>{manifest.tagSlots[slot]?.label ?? slot}</dt>
              <dd className="tabular-nums">
                {tagId} · {values[slot] ? String(values[slot]?.value) : '----'}
                {values[slot] ? ` (${values[slot]?.quality})` : ''}
              </dd>
            </span>
          ))}
        </dl>
      </div>
      <footer className="hmi-dialog__foot">
        <span className="hmi-muted">控制指令已禁用，请在工程中补齐该 Faceplate 后重试。</span>
        <button type="button" className="hmi-btn" onClick={onClose}>关闭</button>
      </footer>
    </div>
  )
}
