import { useMemo, useState } from 'react'
import type { ScreenEdge, ScreenNode, TagDefinition, WidgetManifest } from '../contracts'
import { computeWidgetSwap } from '../core/swapWidget'
import { resolveWidgetSlot, widgetManifests } from '../core/widgetRegistry'
import { tagTypeLabel } from '../tags/tagType'
import { IconClose, IconSearch, IconSwap } from '../app/icons'

const CATEGORY_LABEL: Record<WidgetManifest['category'], string> = {
  electrical: '电气一次',
  control: '操作控制',
  display: '监测显示',
  equipment: '实物设备',
  annotation: '标注文字',
}

interface SwapSource {
  node: ScreenNode
  current: WidgetManifest
  edges: readonly ScreenEdge[]
  tagsMap: ReadonlyMap<string, TagDefinition>
}

export interface SwapWidgetDialogProps extends SwapSource {
  onCancel: () => void
  onConfirm: (widgetId: string) => void
}

export function SwapWidgetDialog({ node, current, edges, tagsMap, onCancel, onConfirm }: SwapWidgetDialogProps) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)

  const options = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return [...widgetManifests.values()]
      .filter((manifest) => manifest.id !== current.id)
      .filter((manifest) => !needle || `${manifest.name} ${manifest.id}`.toLowerCase().includes(needle))
      .sort((left, right) => left.category.localeCompare(right.category) || left.name.localeCompare(right.name, 'zh-Hans-CN'))
  }, [current.id, query])

  const target = selected ? widgetManifests.get(selected) : undefined

  return (
    <div className="hmi-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel()
    }}>
      <div className="hmi-dialog hmi-dialog--wide" role="dialog" aria-modal="true" aria-label="替换控件">
        <header className="hmi-dialog__head">
          <span className="hmi-dialog__title">替换控件</span>
          <span className="hmi-dialog__sub">{current.name} · {current.id}</span>
          <button type="button" className="hmi-icon-btn" onClick={onCancel} aria-label="关闭">
            <IconClose size={14} />
          </button>
        </header>
        <div className="hmi-dialog__body hmi-swap">
          <div className="hmi-swap__list">
            <label className="hmi-search">
              <IconSearch size={13} />
              <input
                type="search"
                value={query}
                placeholder="搜索目标控件"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <ul className="hmi-swap__options">
              {options.map((manifest) => (
                <li key={manifest.id}>
                  <button
                    type="button"
                    className="hmi-swap__option"
                    data-active={selected === manifest.id}
                    onClick={() => setSelected(manifest.id)}
                  >
                    <span className="hmi-swap__option-name">{manifest.name}</span>
                    <span className="hmi-muted tabular-nums">{CATEGORY_LABEL[manifest.category]}</span>
                  </button>
                </li>
              ))}
              {options.length === 0 ? <li className="hmi-muted">没有匹配的控件。</li> : null}
            </ul>
          </div>
          <div className="hmi-swap__preview">
            <span className="hmi-section-title">兼容性预检</span>
            {target
              ? <SwapWidgetPreview {...{ node, current, target, tagsMap, edges }} />
              : <p className="hmi-muted">选择左侧目标控件查看兼容性预检。</p>}
          </div>
        </div>
        <footer className="hmi-dialog__foot">
          <span className="hmi-muted">替换会作为单步事务写入 Undo 栈。</span>
          <button type="button" className="hmi-btn" onClick={onCancel}>取消</button>
          <button
            type="button"
            className="hmi-btn hmi-btn--primary"
            disabled={!target}
            onClick={() => target && onConfirm(target.id)}
          >
            <IconSwap size={14} />
            <span>确认替换</span>
          </button>
        </footer>
      </div>
    </div>
  )
}

export function SwapWidgetPreview({ node, current, target, tagsMap, edges }: SwapSource & { target: WidgetManifest }) {
  const { nextNode, keptEdgeIds, droppedEdgeIds, warnings } = computeWidgetSwap(node, current, target, tagsMap, edges)
  const kept = Object.entries(nextNode.tagBindings)
  const dropped = Object.entries(node.tagBindings).filter(([slot]) => !Object.hasOwn(nextNode.tagBindings, slot))

  function explainDrop(key: string, tagId: string) {
    const slot = resolveWidgetSlot(target, key)
    const previous = resolveWidgetSlot(current, key)
    const tag = tagsMap.get(tagId)
    if (!slot) return '新控件没有对应的变量绑定项'
    if (!tag) return '点表中无此变量'
    if (previous && previous.direction !== slot.direction) return '新旧控件对该变量的读写要求不同'
    if (!slot.dataTypes.includes(tag.dataType)) return `新控件的这项绑定不支持 ${tagTypeLabel(tag.dataType)} 类型的变量`
    return slot.direction === 'read' ? '新控件需要读取该变量，但它只允许写入' : '新控件需要写入该变量，但它只允许读取'
  }

  return (
    <>
      <p className="hmi-muted">{target.name}（{target.id}）· {nextNode.width}×{nextNode.height}</p>
      <dl className="hmi-kv">
        <dt>保留的绑定</dt>
        <dd>{kept.length ? kept.map(([slot, tag]) => <div key={slot}>{slot} → {tag}</div>) : '无'}</dd>
        <dt>将丢弃的绑定</dt>
        <dd>{dropped.length ? dropped.map(([slot, tag]) => (
          <div key={slot}>{slot} → {tag}（{explainDrop(slot, tag)}）</div>
        )) : '无'}</dd>
        <dt>连线</dt>
        <dd>保留 {keptEdgeIds.length} 条 · 断开 {droppedEdgeIds.length} 条</dd>
      </dl>
      {warnings.length > 0 ? (
        <>
          <p className="hmi-form__hint">{warnings.length} 条替换警告</p>
          <ul className="hmi-swap__warnings">
            {warnings.map((warning) => <li key={warning}>{warning}</li>)}
          </ul>
        </>
      ) : null}
    </>
  )
}
