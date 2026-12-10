import { useMemo, useState } from 'react'
import type { WidgetManifest } from '../contracts'
import { widgetManifests } from '../core/widgetRegistry'
import { IconSearch } from '../app/icons'

const CATEGORY_ORDER = ['electrical', 'display', 'equipment', 'annotation'] as const

const CATEGORY_LABEL: Record<(typeof CATEGORY_ORDER)[number], string> = {
  electrical: '电气一次',
  display: '监测显示',
  equipment: '实物设备',
  annotation: '标注文字',
}

const CATEGORY_HINT: Record<(typeof CATEGORY_ORDER)[number], string> = {
  electrical: '母线、开关与电源根节点',
  display: '数值、状态灯等遥测遥信',
  equipment: '实物图与叠加热区',
  annotation: '自由文字与分区标注',
}

const DRAG_MIME = 'application/x-hmi-widget'

export interface WidgetLibraryProps {
  onAdd: (widgetId: string) => void
}

export function WidgetLibrary({ onAdd }: WidgetLibraryProps) {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const buckets = new Map<string, WidgetManifest[]>()
    for (const manifest of widgetManifests.values()) {
      if (needle && !`${manifest.name} ${manifest.id}`.toLowerCase().includes(needle)) continue
      const bucket = buckets.get(manifest.category) ?? []
      bucket.push(manifest)
      buckets.set(manifest.category, bucket)
    }
    return CATEGORY_ORDER.flatMap((category) => {
      const items = buckets.get(category)
      if (!items?.length) return []
      items.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
      return [{ category, label: CATEGORY_LABEL[category], hint: CATEGORY_HINT[category], items }]
    })
  }, [query])

  function toggle(category: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(category)) next.delete(category)
      else next.add(category)
      return next
    })
  }

  return (
    <aside className="hmi-library" aria-label="控件库">
      <div className="hmi-library__head">
        <span className="hmi-panel-title">控件库</span>
        <span className="hmi-muted tabular-nums">{widgetManifests.size}</span>
      </div>
      <label className="hmi-search hmi-library__search">
        <IconSearch size={13} />
        <input
          type="search"
          value={query}
          placeholder="搜索控件"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="hmi-library__list">
        {groups.length === 0 ? <p className="hmi-muted hmi-library__empty">没有匹配的控件。</p> : null}
        {groups.map((group) => {
          const open = !collapsed.has(group.category)
          return (
            <section key={group.category} className="hmi-library__group">
              <button
                type="button"
                className="hmi-library__group-head"
                aria-expanded={open}
                title={group.hint}
                onClick={() => toggle(group.category)}
              >
                <span className="hmi-library__caret" data-open={open} aria-hidden="true">▸</span>
                <span className="hmi-section-title">{group.label}</span>
                <span className="hmi-muted tabular-nums">{group.items.length}</span>
              </button>
              {open
                ? (
                  <ul className="hmi-library__items">
                    {group.items.map((manifest) => (
                      <li key={manifest.id}>
                        <button
                          type="button"
                          className="hmi-library__item"
                          draggable
                          title={`${manifest.name}（${manifest.id}） · ${manifest.defaultSize.width}×${manifest.defaultSize.height}`}
                          onClick={() => onAdd(manifest.id)}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(DRAG_MIME, manifest.id)
                            event.dataTransfer.setData('text/plain', manifest.id)
                            event.dataTransfer.effectAllowed = 'copy'
                          }}
                        >
                          <span className="hmi-library__glyph" aria-hidden="true">
                            <WidgetGlyph manifest={manifest} />
                          </span>
                          <span className="hmi-library__name">{manifest.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
                : null}
            </section>
          )
        })}
      </div>
    </aside>
  )
}

export function readDraggedWidget(dataTransfer: DataTransfer): string | null {
  return dataTransfer.getData(DRAG_MIME) || dataTransfer.getData('text/plain') || null
}

/** 用控件默认尺寸比例绘制迷你线框，避免为每个控件单独维护图标资源。 */
function WidgetGlyph({ manifest }: { manifest: WidgetManifest }) {
  const { width, height } = manifest.defaultSize
  const ratio = width / height
  const boxWidth = ratio >= 1 ? 24 : Math.max(8, Math.round(24 * ratio))
  const boxHeight = ratio >= 1 ? Math.max(8, Math.round(24 / ratio)) : 24
  const dashed = manifest.category === 'annotation'
  return (
    <svg width={26} height={26} viewBox="0 0 26 26" aria-hidden="true">
      <rect
        x={(26 - boxWidth) / 2}
        y={(26 - boxHeight) / 2}
        width={boxWidth}
        height={boxHeight}
        rx={2}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeDasharray={dashed ? '3 2' : undefined}
      />
    </svg>
  )
}
