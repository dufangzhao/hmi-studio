import { Tooltip } from '../components/Tooltip'
import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { TagDefinition, WidgetManifest } from '../contracts'
import { widgetManifests } from '../core/widgetRegistry'
import { IconSearch } from '../app/icons'
import { VARIABLE_DRAG_MIME } from './variableWidget'
import { VariableLibrary, readDraggedVariable } from './VariableLibrary'

export { readDraggedVariable }

const CATEGORY_ORDER = ['electrical', 'control', 'display', 'equipment', 'annotation'] as const

const CATEGORY_LABEL: Record<(typeof CATEGORY_ORDER)[number], string> = {
  electrical: '电气一次',
  control: '操作控制',
  display: '监测显示',
  equipment: '实物设备',
  annotation: '标注文字',
}

const CATEGORY_HINT: Record<(typeof CATEGORY_ORDER)[number], string> = {
  electrical: '母线、开关与电源根节点',
  control: '按钮、数值设定、档位与画面导航',
  display: '数值、趋势、时钟与状态指示',
  equipment: '实物图与叠加热区',
  annotation: '文字、分组框与静态图片',
}

export const WIDGET_DRAG_MIME = 'application/x-hmi-widget'
const DRAG_MIME = WIDGET_DRAG_MIME

/**
 * 紧凑网格使用短名称，完整名称、型号与默认尺寸保留在 `title` 与无障碍标签中。
 * 这里只影响呈现文字，不改变 Manifest、搜索匹配字段或拖拽载荷。
 */
const WIDGET_SHORT_NAME: Readonly<Record<string, string>> = {
  'breaker-qf': '断路器',
  'disconnector-qs': '隔离开关',
  'contactor-km': '接触器',
  'busbar': '母线',
  'power-source': '电源点',
  'transformer-2w': '变压器',
  'thermal-relay': '热继电器',
  'fuse': '熔断器',
  'earth-switch': '接地开关',
  'surge-arrester': '避雷器',
  'cable-head': '电缆头',
  'cable-terminal': '电缆终端头',
  'motor': '电动机',
  'generator': '发电机',
  'flow-arrow': '潮流箭头',
  'numeric-box': '数值框',
  'status-led': '状态灯',
  'status-badge': '状态徽标',
  'analog-gauge': '指针仪表',
  'equipment-image': '实物图',
  'state-equipment': '设备图',
  'text-label': '文本',
  'group-frame': '分组框',
  'image': '图片',
  'push-button': '命令按钮',
  'selector-switch': '档位选择',
  'nav-button': '画面导航',
  'numeric-input': '数值设定',
  'switch-pair': '分合闸组',
  'toggle-switch': '拨动开关',
  'trend-sparkline': '迷你趋势',
  'clock-display': '时钟',
  'synchroscope': '同期表',
  'telemetry-card': '遥测卡片',
  'telemetry-table': '遥测表格',
  'led-matrix': '灯阵面板',
  'bar-gauge': '条形柱状',
  'multi-state-text': '多态文本',
  'alarm-panel': '嵌入式报警',
  'trend-panel': '嵌入式趋势',
  'transformer-3w': '三绕组变',
  'instrument-transformer': '互感器',
  'vfd-converter': '变频器',
  'bus-junction': '母线节点',
  'torque-sensor': '扭矩转速',
  'load-switch-ql': '负荷开关',
  'relay-contact': '继电器触点',
  'ground-pe': '接地星点',
  'reactor': '电抗器',
  'capacitor': '电容器',
  'resistor': '电阻器',
  'diode-rectifier': '半导体器件',
  'battery-dc': '直流蓄电池',
}

export function widgetShortName(manifest: { id: string; name: string }): string {
  return Object.hasOwn(WIDGET_SHORT_NAME, manifest.id) ? WIDGET_SHORT_NAME[manifest.id] : manifest.name
}

export type LibraryTab = 'project' | 'widgets' | 'variables'

export interface WidgetLibraryProps {
  disabled?: boolean
  tags?: readonly TagDefinition[]
  /** 可选受控标签；缺省时由组件内部维护，兼容独立调用。 */
  tab?: LibraryTab
  onTabChange?: (tab: LibraryTab) => void
  /** 工程目录树内容；传入时展示「工程 / 控件 / 变量」三段切换。 */
  projectPanel?: ReactNode
  onAdd: (widgetId: string) => void
  onAddVariable?: (tagId: string) => void
  onVariableDrag?: (id: string | null) => void
}

export function WidgetLibrary({
  onAdd, onAddVariable, onVariableDrag, tags = [], disabled = false,
  tab: controlledTab, onTabChange, projectPanel,
}: WidgetLibraryProps) {
  const [internalTab, setInternalTab] = useState<LibraryTab>('widgets')
  const rawTab = controlledTab ?? internalTab
  const tab: LibraryTab = rawTab === 'project' && !projectPanel ? 'widgets' : rawTab
  const setTab = (next: LibraryTab) => {
    if (controlledTab === undefined) setInternalTab(next)
    onTabChange?.(next)
  }
  const hasProjectTab = Boolean(projectPanel)
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const buckets = new Map<string, WidgetManifest[]>()
    for (const manifest of widgetManifests.values()) {
      const searchable = `${manifest.name} ${widgetShortName(manifest)} ${manifest.id}`.toLowerCase()
      if (needle && !searchable.includes(needle)) continue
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

  const ariaLabel = tab === 'project' ? '工程目录' : tab === 'variables' ? '变量库' : '控件库'

  return (
    <aside className="hmi-library" aria-label={ariaLabel}>
      <div className="hmi-library__head">
        <div className="hmi-library__switch" data-cols={hasProjectTab ? '3' : '2'} role="group" aria-label="左侧面板切换">
          {hasProjectTab && (
            <button
              type="button"
              className="hmi-library__tab"
              data-active={tab === 'project'}
              aria-pressed={tab === 'project'}
              onClick={() => setTab('project')}
            >
              <span>工程</span>
            </button>
          )}
          <button
            type="button"
            className="hmi-library__tab"
            data-active={tab === 'widgets'}
            aria-pressed={tab === 'widgets'}
            onClick={() => setTab('widgets')}
          >
            <span>控件</span>
            <span className="hmi-library__count tabular-nums">{widgetManifests.size}</span>
          </button>
          <button
            type="button"
            className="hmi-library__tab"
            data-active={tab === 'variables'}
            aria-pressed={tab === 'variables'}
            onClick={() => setTab('variables')}
          >
            <span>变量</span>
            <span className="hmi-library__count tabular-nums">{tags.length}</span>
          </button>
        </div>
      </div>

      {tab === 'project' && projectPanel ? (
        <div className="hmi-library__project">{projectPanel}</div>
      ) : tab === 'variables' ? (
        <VariableLibrary
          tags={tags}
          disabled={disabled}
          onAddVariable={onAddVariable}
          onVariableDrag={onVariableDrag}
        />
      ) : (
        <>
          <label className="hmi-search hmi-library__search">
            <IconSearch size={13} />
            <input
              type="search"
              value={query}
              placeholder="搜索控件"
              aria-label="搜索控件"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="hmi-library__list">
            {groups.length === 0 ? <p className="hmi-muted hmi-library__empty">没有匹配的控件。</p> : null}
            {groups.map((group) => {
              const open = !collapsed.has(group.category)
              return (
                <section key={group.category} className="hmi-library__group">
                  <Tooltip content={group.hint}>
                    <button
                      type="button"
                      className="hmi-library__group-head"
                      aria-expanded={open}
                      onClick={() => toggle(group.category)}
                    >
                      <span className="hmi-library__caret" data-open={open} aria-hidden="true">▸</span>
                      <span className="hmi-section-title">{group.label}</span>
                      <span className="hmi-muted tabular-nums">{group.items.length}</span>
                    </button>
                  </Tooltip>
                  {open
                    ? (
                      <ul className="hmi-library__items">
                        {group.items.map((manifest) => (
                          <li key={manifest.id}>
                            <Tooltip content={`${manifest.name}（${manifest.id}） · ${manifest.defaultSize.width}×${manifest.defaultSize.height}`}>
                              <button
                                type="button"
                                className="hmi-library__item"
                                draggable={!disabled}
                                disabled={disabled}
                                aria-label={`${manifest.name}（${manifest.id}）`}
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
                                <span className="hmi-library__name">{widgetShortName(manifest)}</span>
                              </button>
                            </Tooltip>
                          </li>
                        ))}
                      </ul>
                    )
                    : null}
                </section>
              )
            })}
          </div>
        </>
      )}
    </aside>
  )
}

export function readDraggedWidget(dataTransfer: DataTransfer): string | null {
  if (dataTransfer.getData(VARIABLE_DRAG_MIME)) return null
  return dataTransfer.getData(DRAG_MIME) || dataTransfer.getData('text/plain') || null
}

/** 每个内置控件都有专属图标；未知自定义控件按 `category` 落到分类兜底图标。 */
export type WidgetGlyphKind =
  | 'breaker' | 'disconnector' | 'contactor' | 'busbar' | 'power-source'
  | 'numeric-box' | 'status-led' | 'equipment-image' | 'text-label'
  | 'transformer' | 'thermal-relay' | 'push-button' | 'selector-switch' | 'nav-button'
  | 'status-badge' | 'analog-gauge' | 'state-equipment'
  | 'fuse' | 'earth-switch' | 'surge-arrester' | 'cable-head' | 'cable-terminal' | 'motor' | 'generator' | 'flow-arrow'
  | 'numeric-input' | 'switch-pair' | 'toggle-switch' | 'trend-sparkline' | 'clock-display'
  | 'synchroscope' | 'group-frame' | 'image'
  | 'telemetry-card' | 'telemetry-table' | 'led-matrix' | 'bar-gauge' | 'multi-state-text'
  | 'alarm-panel' | 'trend-panel' | 'transformer-3w' | 'instrument-transformer'
  | 'vfd-converter' | 'bus-junction' | 'torque-sensor'
  | 'load-switch-ql' | 'relay-contact' | 'ground-pe'
  | 'reactor' | 'capacitor' | 'resistor' | 'diode-rectifier' | 'battery-dc'
  | 'control' | 'electrical' | 'display' | 'equipment' | 'annotation' | 'generic'

const WIDGET_GLYPH: Readonly<Record<string, WidgetGlyphKind>> = {
  'breaker-qf': 'breaker',
  'disconnector-qs': 'disconnector',
  'contactor-km': 'contactor',
  'busbar': 'busbar',
  'power-source': 'power-source',
  'numeric-box': 'numeric-box',
  'status-led': 'status-led',
  'equipment-image': 'equipment-image',
  'text-label': 'text-label',
  'transformer-2w': 'transformer',
  'thermal-relay': 'thermal-relay',
  'push-button': 'push-button',
  'selector-switch': 'selector-switch',
  'nav-button': 'nav-button',
  'status-badge': 'status-badge',
  'analog-gauge': 'analog-gauge',
  'state-equipment': 'state-equipment',
  'fuse': 'fuse',
  'earth-switch': 'earth-switch',
  'surge-arrester': 'surge-arrester',
  'cable-head': 'cable-head',
  'cable-terminal': 'cable-terminal',
  'motor': 'motor',
  'generator': 'generator',
  'flow-arrow': 'flow-arrow',
  'numeric-input': 'numeric-input',
  'switch-pair': 'switch-pair',
  'toggle-switch': 'toggle-switch',
  'trend-sparkline': 'trend-sparkline',
  'clock-display': 'clock-display',
  'synchroscope': 'synchroscope',
  'group-frame': 'group-frame',
  'image': 'image',
  'telemetry-card': 'telemetry-card',
  'telemetry-table': 'telemetry-table',
  'led-matrix': 'led-matrix',
  'bar-gauge': 'bar-gauge',
  'multi-state-text': 'multi-state-text',
  'alarm-panel': 'alarm-panel',
  'trend-panel': 'trend-panel',
  'transformer-3w': 'transformer-3w',
  'instrument-transformer': 'instrument-transformer',
  'vfd-converter': 'vfd-converter',
  'bus-junction': 'bus-junction',
  'torque-sensor': 'torque-sensor',
  'load-switch-ql': 'load-switch-ql',
  'relay-contact': 'relay-contact',
  'ground-pe': 'ground-pe',
  'reactor': 'reactor',
  'capacitor': 'capacitor',
  'resistor': 'resistor',
  'diode-rectifier': 'diode-rectifier',
  'battery-dc': 'battery-dc',
}

const CATEGORY_GLYPH: Readonly<Record<string, WidgetGlyphKind>> = {
  electrical: 'electrical',
  control: 'control',
  display: 'display',
  equipment: 'equipment',
  annotation: 'annotation',
}

/**
 * 图标只依赖控件 id 与 category：`category` 放宽为 `string`，
 * 以便自定义控件清单里的未知分类也能落到 `generic` 兜底图标。
 */
export interface WidgetGlyphSource {
  id: string
  category: string
}

export function widgetGlyphKind(manifest: WidgetGlyphSource): WidgetGlyphKind {
  // `id`/`category` 可能来自自定义清单（如 `constructor`），必须先判自有属性再取值。
  if (Object.hasOwn(WIDGET_GLYPH, manifest.id)) return WIDGET_GLYPH[manifest.id]
  if (Object.hasOwn(CATEGORY_GLYPH, manifest.category)) return CATEGORY_GLYPH[manifest.category]
  return 'generic'
}

const switchRing = <circle cx="12" cy="12" r="7.8" strokeWidth="1.25" />

const GLYPHS: Readonly<Record<WidgetGlyphKind, ReactNode>> = {
  // 断路器 QF：叉号静触点 + 明显断口动触刀。
  breaker: (
    <>
      {switchRing}
      <path d="M12 2.2v5.4M12 16.6v5.2" />
      <path d="M10 6.2l4 4M14 6.2l-4 4" />
      <path d="M12 16.6L6.6 10.2" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 隔离开关 QS：国标横杠静触点 + 明显断口刀闸。
  disconnector: (
    <>
      {switchRing}
      <path d="M12 2.2v5.6M12 16.6v5.2" />
      <path d="M8.6 7.8h6.8" />
      <path d="M12 16.6L6.6 10.2" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 接触器 KM：国标左侧半圆弧静触点 + 明显断口动触刀。
  contactor: (
    <>
      {switchRing}
      <path d="M12 2.2v5.6M12 16.6v5.2" />
      <path d="M12 5.4a2.4 2.4 0 0 0 0 4.8" />
      <path d="M12 16.6L6.6 10.2" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 母线：实心导条 + 三路下引分支。
  busbar: (
    <>
      <rect x="3" y="9.2" width="18" height="4.6" rx="1.2" fill="currentColor" stroke="none" />
      <path d="M7 13.8v5M12 13.8v5M17 13.8v5" />
    </>
  ),
  // 电源点：圆环内交流波形 + 下引线。
  'power-source': (
    <>
      <circle cx="12" cy="9.4" r="5.4" />
      <path d="M8.9 9.4q1.55-2.8 3.1 0t3.1 0" />
      <path d="M12 14.8v6.6" />
    </>
  ),
  // 数值框：读数框 + 等宽数字读数。
  'numeric-box': (
    <>
      <rect x="2.6" y="6.6" width="18.8" height="10.8" rx="2.2" />
      <text
        x="12" y="12.2" textAnchor="middle" dominantBaseline="central" fontSize="6.6"
        fontFamily="var(--hmi-font-mono)" fontWeight="700" fill="currentColor" stroke="none"
      >7.5</text>
    </>
  ),
  // 状态指示灯：灯座外圈 + 实心灯芯。
  'status-led': (
    <>
      <circle cx="12" cy="12" r="7.2" />
      <circle cx="12" cy="12" r="3.4" fill="currentColor" stroke="none" />
    </>
  ),
  // 设备实物图：图片框 + 山峦与太阳。
  'equipment-image': (
    <>
      <rect x="2.6" y="4.6" width="18.8" height="14.8" rx="2" />
      <circle cx="8" cy="9.6" r="1.7" />
      <path d="M3.6 17.2l4.6-4.8 3 3 3-3 4.4 4.6" />
    </>
  ),
  // 标注文字：三行递减文字 + 光标。
  'text-label': (
    <>
      <path d="M4 6.6h16M4 12h11.5M4 17.4h7.5" />
      <path d="M18.4 14.6v5.6" />
    </>
  ),
  // 双绕组变压器：纵向空心相交双环 + 上下引线。
  transformer: (
    <>
      <circle cx="12" cy="9.2" r="4.8" />
      <circle cx="12" cy="14.8" r="4.8" />
      <path d="M12 2.2v2.2M12 19.6v2.2" />
    </>
  ),
  // 热继电器：国标阶梯式发热元件 + 上下引线。
  'thermal-relay': (
    <>
      <path d="M12 2.2v4.6H7.6v5.2h8.8v5.2H12v4.6" />
      <circle cx="12" cy="2.2" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  // 命令按钮：圆角按钮轮廓 + 中心圆点。
  'push-button': (
    <>
      <rect x="3" y="7.4" width="18" height="9.2" rx="4.6" />
      <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
    </>
  ),
  // 档位选择：分段胶囊 + 当前档位圆点。
  'selector-switch': (
    <>
      <rect x="2.6" y="8" width="18.8" height="8" rx="4" />
      <path d="M12 8v8" />
      <circle cx="7.4" cy="12" r="1.8" fill="currentColor" stroke="none" />
    </>
  ),
  // 画面导航：画框 + 右向箭头。
  'nav-button': (
    <>
      <rect x="3" y="4.2" width="18" height="15.6" rx="2.2" />
      <path d="M7 12h8" />
      <path d="M12.2 8.8L15.4 12l-3.2 3.2" />
    </>
  ),
  // 状态徽标：胶囊 + 状态灯 + 文本占位线。
  'status-badge': (
    <>
      <rect x="2.8" y="7.2" width="18.4" height="9.6" rx="4.8" />
      <circle cx="8" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <path d="M12.2 12h5.6" />
    </>
  ),
  // 指针仪表：270° 弧 + 刻度 + 指针。
  'analog-gauge': (
    <>
      <path d="M4.2 16.6a8.4 8.4 0 1 1 15.6 0" />
      <path d="M6.4 16.2l1.4 1M12 4.2v2M17.6 16.2l-1.4 1" />
      <path d="M12 16.8l3.6-5.4" />
      <circle cx="12" cy="16.8" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  // 多状态设备图：两张叠加的图片框 + 状态点。
  'state-equipment': (
    <>
      <rect x="2.6" y="5" width="13" height="10" rx="1.8" />
      <rect x="8.4" y="9" width="13" height="10" rx="1.8" />
      <circle cx="14.6" cy="13.4" r="1.4" />
    </>
  ),
  // 熔断器：IEC 矩形熔断体 + 贯穿线 + 上下引线。
  fuse: (
    <>
      <rect x="8" y="5" width="8" height="14" rx="1.6" />
      <path d="M12 2.2V5M12 19v2.8M12 7.4v9.2" />
    </>
  ),
  // 接地开关：刀闸 + 三横线递减接地符号。
  'earth-switch': (
    <>
      <path d="M12 2.2v7.2M12 9.4l-4.2 5.4" />
      <path d="M7 17h10M8.6 20h6.8M10.2 23h3.6" />
    </>
  ),
  // 避雷器：阀片矩形 + 向下箭头 + 接地线。
  'surge-arrester': (
    <>
      <rect x="8" y="3.2" width="8" height="7.6" rx="1" />
      <path d="M12 10.8v5.4M9 13.2l3 3 3-3" />
      <path d="M7 21h10" />
    </>
  ),
  // 电缆头：终端头轮廓 + 三芯 + 接地。
  'cable-head': (
    <>
      <path d="M8 3h8v7l-2 3H10L8 10z" />
      <path d="M10 13v7.4M12 13v7.4M14 13v7.4" />
      <path d="M7 21.6h10" />
    </>
  ),
  'cable-terminal': (
    <>
      <path d="M12 2v19" strokeWidth="2" />
      <path d="M5 9.5h14L12 21z" />
    </>
  ),
  // 电动机：圆 + M + 两侧引线。
  motor: (
    <>
      <circle cx="12" cy="12" r="7" />
      <text
        x="12" y="12" textAnchor="middle" dominantBaseline="central" fontSize="7.4"
        fontFamily="var(--hmi-font-mono)" fontWeight="700" fill="currentColor" stroke="none"
      >M</text>
      <path d="M2.4 12h2.2M19.4 12h2.2" />
    </>
  ),
  // 发电机：圆 + G + 上下引线。
  generator: (
    <>
      <circle cx="12" cy="12" r="7" />
      <text
        x="12" y="12" textAnchor="middle" dominantBaseline="central" fontSize="7.4"
        fontFamily="var(--hmi-font-mono)" fontWeight="700" fill="currentColor" stroke="none"
      >G</text>
      <path d="M12 2.4v2.2M12 19.4v2.2" />
    </>
  ),
  // 潮流箭头：竖向箭头 + 两侧流线。
  'flow-arrow': (
    <>
      <path d="M12 3v14" />
      <path d="M8 13l4 4 4-4" />
      <path d="M4 7c2 0 2-2 4-2M20 7c-2 0-2-2-4-2" />
    </>
  ),
  // 数值设定：输入框 + 数字 + 步进箭头。
  'numeric-input': (
    <>
      <rect x="2.6" y="6.4" width="18.8" height="11.2" rx="2" />
      <text
        x="10.2" y="12.1" textAnchor="middle" dominantBaseline="central" fontSize="5.8"
        fontFamily="var(--hmi-font-mono)" fontWeight="700" fill="currentColor" stroke="none"
      >123</text>
      <path d="M17.2 9.4l1.6 1.6 1.6-1.6M17.2 14.8l1.6-1.6 1.6 1.6" />
    </>
  ),
  // 分合闸组：两个并排动作按钮。
  'switch-pair': (
    <>
      <rect x="2.4" y="7" width="8.6" height="10" rx="2" />
      <rect x="13" y="7" width="8.6" height="10" rx="2" />
      <path d="M5.4 12h2.6M16 12h2.6" />
    </>
  ),
  // 拨动开关：轨道 + 圆钮 + 左侧刻度线。
  'toggle-switch': (
    <>
      <rect x="2.4" y="8" width="19.2" height="8" rx="4" />
      <circle cx="16.8" cy="12" r="3" fill="currentColor" stroke="none" />
      <path d="M6.6 12h5.2" />
    </>
  ),
  // 迷你趋势：坐标轴 + 折线 + 末端点。
  'trend-sparkline': (
    <>
      <path d="M3 3.2v17.6h18" />
      <path d="M6 16.4l3.2-5.2 3 3.2 4-7 3.2 4.2" />
      <circle cx="19.4" cy="11.6" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  // 时钟：圆 + 时针分针 + 四向刻度。
  'clock-display': (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 7v5l3.2 2" />
      <path d="M12 2.2v2M21.8 12h-2M12 21.8v-2M2.2 12h2" />
    </>
  ),
  // 同期表：双圈 + 12 点同步点 + 指针。
  synchroscope: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <circle cx="12" cy="12" r="5.6" />
      <circle cx="12" cy="3.4" r="1.3" fill="currentColor" stroke="none" />
      <path d="M12 12l4-3.2" />
    </>
  ),
  // 分组框：标题条 + 边框 + 标题文字占位。
  'group-frame': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M6 6.6h5.2" />
    </>
  ),
  // 图片：画框 + 山峦/太阳 + 底部标题条。
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8" cy="8.4" r="1.4" />
      <path d="M3.6 16.4l5-5 3.2 3.2 3.8-4.6 5 5.6" />
      <path d="M6 20h12" />
    </>
  ),
  // 遥测卡片：卡片框 + 标题条 + 多行键值。
  'telemetry-card': (
    <>
      <rect x="3" y="3.6" width="18" height="16.8" rx="2" />
      <path d="M3 8.2h18M6 12h5M14.5 12h3.5M6 16h5M14.5 16h3.5" />
    </>
  ),
  // 遥测表格：外框 + 行列网格线。
  'telemetry-table': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="1.8" />
      <path d="M3 9h18M3 14.5h18M9.5 4v16M15.5 4v16" />
    </>
  ),
  // 灯阵面板：外框 + 2×2 指示灯圆点。
  'led-matrix': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8" cy="9" r="1.4" fill="currentColor" stroke="none" />
      <circle cx="16" cy="9" r="1.4" />
      <circle cx="8" cy="15" r="1.4" />
      <circle cx="16" cy="15" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  // 条形柱状：坐标轴 + 三根不等高柱条。
  'bar-gauge': (
    <>
      <path d="M3 19.5h18" />
      <rect x="4.6" y="12.5" width="3.6" height="7" rx="0.8" />
      <rect x="10.2" y="7.5" width="3.6" height="12" rx="0.8" fill="currentColor" stroke="none" />
      <rect x="15.8" y="10" width="3.6" height="9.5" rx="0.8" />
    </>
  ),
  // 多态文本：圆角标签框 + 状态点 + 文字线。
  'multi-state-text': (
    <>
      <rect x="2.6" y="6.2" width="18.8" height="11.6" rx="2.4" />
      <circle cx="7" cy="12" r="1.6" fill="currentColor" stroke="none" />
      <path d="M10.8 10.2h7.6M10.8 13.8h5.2" />
    </>
  ),
  // 嵌入式报警：列表框 + 顶部三角告警符号。
  'alarm-panel': (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M12 7.2l3.4 5.8H8.6z" />
      <path d="M6.5 16.4h11" />
    </>
  ),
  // 嵌入式趋势：画框 + 双通道折线。
  'trend-panel': (
    <>
      <rect x="2.8" y="4" width="18.4" height="16" rx="2" />
      <path d="M5.2 15.6l3.4-4.2 3.2 2.4 3.4-5.4 3.6 3.2" />
      <path d="M5.2 17.6l4.6-1.8 4 1.2 5-3.4" />
    </>
  ),
  // 三绕组变压器：三圆呈品字交叠 + 三向引线。
  'transformer-3w': (
    <>
      <circle cx="12" cy="8.4" r="4.2" />
      <circle cx="8.6" cy="14.6" r="4.2" />
      <circle cx="15.4" cy="14.6" r="4.2" />
      <path d="M12 2.2v2M5.2 17.6l-1.8 1.6M18.8 17.6l1.8 1.6" />
    </>
  ),
  // 互感器：穿心母线 + 二次铁芯线圈圆。
  'instrument-transformer': (
    <>
      <path d="M12 2.6v18.8" />
      <circle cx="12" cy="12" r="5.2" />
      <path d="M17.2 12h4.2" />
    </>
  ),
  // 变频器：矩形机箱 + 斜分线 + AC/DC 符号。
  'vfd-converter': (
    <>
      <rect x="3.4" y="4.4" width="17.2" height="15.2" rx="2" />
      <path d="M4.4 18.6L19.6 5.4" />
      <path d="M6.4 9.2q1.2-1.8 2.4 0t2.4 0M13.2 15.6h4.2" />
    </>
  ),
  // 母线节点：十字交汇母线 + 中心实心节点圆。
  'bus-junction': (
    <>
      <path d="M3 12h18M12 3v18" />
      <circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" />
    </>
  ),
  // 扭矩转速传感器：左右机械联轴轴段 + 法兰盘 + 中间传感器鼓。
  'torque-sensor': (
    <>
      <path d="M2 12h3.5M18.5 12H22" />
      <path d="M5.5 8.5v7M18.5 8.5v7" />
      <rect x="7.2" y="6.8" width="9.6" height="10.4" rx="2" />
      <text
        x="12" y="12.2" textAnchor="middle" dominantBaseline="central" fontSize="6.4"
        fontFamily="var(--hmi-font-mono)" fontWeight="700" fill="currentColor" stroke="none"
      >T</text>
    </>
  ),
  // 负荷开关 QL：实心圆点静触点 + 明显断口动触刀。
  'load-switch-ql': (
    <>
      {switchRing}
      <path d="M12 2.2v5.4M12 16.6v5.2" />
      <circle cx="12" cy="7.8" r="1.8" fill="currentColor" stroke="none" />
      <path d="M12 16.6L6.6 10.2" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 继电器触点 KA/KT：无灭弧普通常闭/常开触点。
  'relay-contact': (
    <>
      <path d="M12 2.2v5.6h3.4v2M12 16.6v5.2" />
      <path d="M12 16.6l3-9.2" />
      <circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none" />
    </>
  ),
  // 接地/星点：保护接地外圆 + 递减三横线。
  'ground-pe': (
    <>
      <path d="M12 2.4v8.2" />
      <circle cx="12" cy="13.8" r="6.8" />
      <path d="M7.6 11.4h8.8M9 14.4h6M10.6 17.2h2.8" />
    </>
  ),
  // 电抗器 L：三段半圆弧电感 + 铁芯竖线。
  reactor: (
    <>
      <path d="M11 2.2v3.6M11 18.2v3.6" />
      <path d="M11 5.8a2.1 2.1 0 0 1 0 4.2a2.1 2.1 0 0 1 0 4.2a2.1 2.1 0 0 1 0 4" />
      <path d="M16.2 5.8v12.4" />
    </>
  ),
  // 电容器 C：双平行极板 + 上下引线。
  capacitor: (
    <>
      <path d="M12 2.4v7.4M12 14.2v7.4" />
      <path d="M5.6 9.8h12.8M5.6 14.2h12.8" />
    </>
  ),
  // 电阻器 R：标准 IEC 矩形电阻框 + 上下引线。
  resistor: (
    <>
      <path d="M12 2.4v3.4M12 18.2v3.4" />
      <rect x="8.2" y="5.8" width="7.6" height="12.4" rx="1" />
    </>
  ),
  // 半导体器件 VD/VT：正向导通三角 + 阴极横杠。
  'diode-rectifier': (
    <>
      <path d="M12 2.4v4.4M12 16.4v5.2" />
      <path d="M7.4 6.8h9.2L12 16.2z" />
      <path d="M7.4 16.2h9.2" />
    </>
  ),
  // 直流蓄电池 GB：长细正极 + 短粗负极。
  'battery-dc': (
    <>
      <path d="M5.4 7.8h13.2M8.8 11.6h6.4M5.4 15.4h13.2M8.8 19.2h6.4" />
      <path d="M12 19.2v2.6" />
    </>
  ),
  // 以下为按 category 的兜底图标，供后续自定义控件复用。
  // 操作控制兜底：按钮轮廓 + 对勾，与其他分类图标可区分。
  control: (
    <>
      <rect x="3" y="4.4" width="18" height="15.2" rx="3" />
      <path d="M8.2 13.2l2.2 2.2 5-5" />
    </>
  ),
  electrical: (
    <path d="M13.2 2.6L4.6 13.4h6.2l-1 8 8.6-10.8h-6.2z" />
  ),
  display: (
    <>
      <path d="M3.4 16.6a8.6 8.6 0 1 1 17.2 0" />
      <path d="M12 16.6l4-5.2" />
      <circle cx="12" cy="16.6" r="1.4" fill="currentColor" stroke="none" />
    </>
  ),
  equipment: (
    <>
      <path d="M12 2.8l8.2 4.4v9.6L12 21.2 3.8 16.8V7.2z" />
      <path d="M3.8 7.2L12 11.6l8.2-4.4M12 11.6v9.6" />
    </>
  ),
  annotation: (
    <>
      <rect x="2.8" y="4.6" width="18.4" height="14.8" rx="2" strokeDasharray="3 2.4" />
      <path d="M8 9.2h8M12 9.2v6.4" />
    </>
  ),
  generic: (
    <>
      <rect x="3.2" y="3.2" width="17.6" height="17.6" rx="2.6" strokeDasharray="3 2.4" />
      <path d="M12 7.6v8.8M7.6 12h8.8" />
    </>
  ),
}

/** 控件库左侧图标：内联 SVG，无外链资源，颜色继承 `currentColor`。 */
export function WidgetGlyph({ manifest }: { manifest: WidgetGlyphSource }) {
  const kind = widgetGlyphKind(manifest)
  return (
    <svg
      width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
      data-glyph={kind} aria-hidden="true" focusable="false"
    >
      {GLYPHS[kind]}
    </svg>
  )
}
