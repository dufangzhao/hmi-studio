import { operationRestriction } from '../core/operationMode'
import { Suspense, lazy, useEffect, useMemo, useRef } from 'react'
import { isOpenSelectTarget } from '../components/selectInteraction'
import type { FaceplateProps, ScreenJson, ScreenNode, TagDataType, WidgetManifest } from '../contracts'
import { getFaceplate, getWidgetManifest } from '../core/widgetRegistry'
import { apiClient } from '../services/apiClient'
import { useTagValues } from '../services/realtimeStore'
import { isPublishedWorkspaceScope, readCurrentWorkspaceLocation } from '../services/workspaceScope'
import { IconClose, IconWarning } from '../app/icons'

/**
 * 趋势弹窗（含 ECharts）按需异步加载：首屏不付图表库体积，
 * 只有真正打开趋势图时才拉取该 chunk。
 */
const TrendDialog = lazy(() => import('../panels/TrendDialog').then((module) => ({
  default: module.TrendDialog,
})))

export interface OpenFaceplate {
  faceplateId: string
  nodeId: string
}

/** 趋势图不是 Faceplate 目录里的 React 组件，由 `FaceplateHost` 直接分流。 */
export const TREND_FACEPLATE_ID = 'trend-chart'

interface FaceplateHostProps {
  controlCatalog?: FaceplateProps['controlCatalog']
  open: OpenFaceplate | null
  screen: ScreenJson
  /** 当前工程点表的真实数据类型，命令弹窗据此校验数值写入。 */
  tagTypes?: ReadonlyMap<string, TagDataType>
  readonly: boolean
  /** 当前画面正在拉取热重载后的新版本，Faceplate 必须阻断旧快照提交。 */
  reloading?: boolean
  /** Phase 11 防过期版本凭据：点表原样 ETag 与画面修订号。 */
  expectedTagsEtag?: string | null
  expectedScreenRevision?: number | null
  /** live 工程必须携带有效版本凭据（点表 ETag 与画面修订号）才允许提交写指令。 */
  requireVersionContext?: boolean
  onClose: () => void
  onNotify?: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

export function FaceplateHost({
  open, screen, tagTypes, controlCatalog, readonly, reloading = false,
  expectedTagsEtag = null, expectedScreenRevision = null, requireVersionContext = false,
  onClose, onNotify,
}: FaceplateHostProps) {
  const node = open ? screen.nodes.find(({ id }) => id === open.nodeId) : undefined
  const manifest = node ? getWidgetManifest(node.widgetId) : undefined
  const tagId = node?.tagBindings.value
  const nodeId = node?.id
  const label = typeof node?.props.label === 'string' && node.props.label ? node.props.label : nodeId
  const trendTarget = useMemo(() =>
    typeof tagId === 'string' && tagId.length > 0 ? { tagId, nodeId, label } : null,
  [tagId, nodeId, label])

  const backdropRef = useRef<HTMLDivElement>(null)
  const active = Boolean(open && node && manifest && open.faceplateId !== TREND_FACEPLATE_ID)

  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (isOpenSelectTarget(event.target)) return
      if (typeof document !== 'undefined') {
        const hostEl = backdropRef.current
        if (hostEl) {
          const modals = Array.from(document.querySelectorAll(
            'dialog[open], [role="alertdialog"][aria-modal="true"], [role="dialog"][aria-modal="true"]',
          ))
          // 若当前 Faceplate 之上仍有独立顶层模态框（如登录框、确认框、趋势图），交由最上层优先关闭。
          if (modals.some((el) => !hostEl.contains(el) && !el.classList.contains('hmi-popup-dialog'))) return
        }
      }
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, onClose])

  if (!open || !node || !manifest) return null

  // Faceplate 语义以画布传入的 id 为准；`faceplateOverride` 只决定控件自身点击时打开哪个。
  const faceplateId = open.faceplateId

  // 只读嵌入态也允许查看趋势：纯读取，不下发任何控制指令，不污染顶部 UI。
  if (faceplateId === TREND_FACEPLATE_ID) {
    if (!trendTarget) return null
    return (
      <Suspense fallback={<div className="hmi-modal-backdrop" role="presentation"><p className="hmi-boot">加载趋势图…</p></div>}>
        <TrendDialog
          target={trendTarget}
          onClose={onClose}
          onNotify={onNotify}
        />
      </Suspense>
    )
  }

  const Component = getFaceplate(faceplateId)
  const workspaceScope = readCurrentWorkspaceLocation()
  const effectiveReadonly = readonly || !!operationRestriction(node) || workspaceScope.kind === 'invalid' || isPublishedWorkspaceScope(workspaceScope)

  return (
    <div ref={backdropRef} className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      {Component
        ? <FaceplateBoundary {...{
          Component, screen, node, manifest, tagTypes, controlCatalog, readonly: effectiveReadonly, reloading,
          expectedTagsEtag, expectedScreenRevision, requireVersionContext, onClose,
        }} />
        : <FallbackFaceplate faceplateId={faceplateId} node={node} manifest={manifest} onClose={onClose} />}
    </div>
  )
}

export function FaceplateBoundary(props: {
  controlCatalog?: FaceplateProps['controlCatalog']
  Component: React.ComponentType<FaceplateProps>
  screen: ScreenJson
  node: ScreenNode
  manifest: WidgetManifest
  tagTypes?: ReadonlyMap<string, TagDataType>
  readonly: boolean
  reloading: boolean
  expectedTagsEtag?: string | null
  expectedScreenRevision?: number | null
  requireVersionContext?: boolean
  onClose: () => void
}) {
  const {
    Component, screen, node, manifest, tagTypes, readonly, reloading,
    expectedTagsEtag, expectedScreenRevision, requireVersionContext, onClose,
  } = props
  const values = useTagValues(node.tagBindings)
  const live = props.controlCatalog?.live
  const writeCommand = useMemo<FaceplateProps['writeCommand']>(() => live === undefined
    ? apiClient.writeCommand
    : request => apiClient.writeCommand({ ...request, expectedDataSourceMode: live ? 'live' : 'simulator' }), [live])
  const VersionedComponent = Component as React.ComponentType<
    FaceplateProps & { requireVersionContext?: boolean }
  >
  return (
    <VersionedComponent
      screenId={screen.id}
      node={node}
      manifest={manifest}
      values={values}
      tagTypes={tagTypes}
      controlCatalog={props.controlCatalog}
      readonly={readonly}
      reloading={reloading}
      expectedTagsEtag={expectedTagsEtag}
      expectedScreenRevision={expectedScreenRevision}
      requireVersionContext={requireVersionContext === true}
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
