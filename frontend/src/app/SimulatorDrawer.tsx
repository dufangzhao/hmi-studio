import { useMemo, useState } from 'react'
import { Tooltip } from '../components/Tooltip'
import type { ControlCatalog, TagDefinition, TagQuality, TagRuntimeValue } from '../contracts'
import { apiClient } from '../services/apiClient'
import { formatTagValue } from '../core/quality'
import { formatAdsTypeDisplay } from '../tags/tagType'
import { IconClose, IconSearch } from './icons'
import '../panels/panels.css'

const QUALITY_OPTIONS: { quality: TagQuality; label: string; hint: string }[] = [
  { quality: 'good', label: '好', hint: 'good 质量：正常显示并参与拓扑着色' },
  { quality: 'simulated', label: '仿', hint: 'simulated 质量：正常显示，视同可信仿真值' },
  { quality: 'bad', label: '断', hint: 'bad 质量：数值显示 ----，拓扑保守转 unknown' },
  { quality: 'uncertain', label: '疑', hint: 'uncertain 质量：同 bad 的保守表现' },
]

interface SimulatorDrawerProps {
  controlCatalog?: ControlCatalog
  tags: readonly TagDefinition[]
  values: Readonly<Record<string, TagRuntimeValue | undefined>>
  drift: boolean
  driftCount?: number
  onOpenDevice?: (id: string) => void
  driftPending: boolean
  onDriftChange: (enabled: boolean) => void
  onClose: () => void
  onNotify: (message: string, tone?: 'info' | 'success' | 'warn' | 'error') => void
}

export function SimulatorDrawer({ tags, values, drift, driftCount, driftPending, onDriftChange, onClose, onNotify, controlCatalog, onOpenDevice }: SimulatorDrawerProps) {
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<string>('__all__')
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())

  const groups = useMemo(() => {
    const found = new Set<string>()
    for (const tag of tags) if (tag.group) found.add(tag.group)
    return [...found].sort((left, right) => left.localeCompare(right))
  }, [tags])

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return tags.filter((tag) => {
      if (group !== '__all__' && tag.group !== group) return false
      if (!needle) return true
      return tag.id.toLowerCase().includes(needle) || tag.name.toLowerCase().includes(needle)
    })
  }, [tags, group, query])
  const paused = controlCatalog?.devices.filter(device => !device.enabled &&
    rows.some(t => t.deviceId === device.id)) ?? []

  async function push(tag: TagDefinition, patch: { value?: TagDefinition['initialValue']; quality?: TagQuality }) {
    setBusy((current) => new Set(current).add(tag.id))
    try {
      const value = await apiClient.setSimulatorTag({ tagId: tag.id, ...patch })
      onNotify(`${tag.name} 已写入 ${formatTagValue(value, { unit: tag.unit })}（${value.quality}）`, 'success')
    } catch (cause) {
      onNotify(`仿真写入失败：${cause instanceof Error ? cause.message : String(cause)}`, 'error')
    } finally {
      setBusy((current) => {
        const next = new Set(current)
        next.delete(tag.id)
        return next
      })
    }
  }

  return (
    <aside className="hmi-drawer" aria-label="仿真变量面板">
      <header className="hmi-drawer__head">
        <span className="hmi-drawer__title">仿真变量</span>
        <span className="hmi-muted tabular-nums">{rows.length}/{tags.length}</span>
        <button type="button" className="hmi-icon-btn" onClick={onClose} aria-label="收起仿真面板">
          <IconClose size={14} />
        </button>
      </header>

      <div className="hmi-drift">
        <span className="hmi-drift__label">
          <strong>模拟遥测微波动</strong>
          <span>{drift && driftCount !== undefined ? `${driftCount} 个变量参与 · ` : ''}只读数值按初值 ±1.5% 波动</span>
        </span>
        <Tooltip content={drift ? '关闭演示微波动' : '开启演示微波动以生成动态曲线'}>
          <button
            type="button"
            className="hmi-switch hmi-switch--compact hmi-drift__toggle"
            data-on={drift}
            disabled={driftPending}
            aria-pressed={drift}
            onClick={() => onDriftChange(!drift)}
          >
            <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
            <span className="hmi-sim-row__state tabular-nums">
              {driftPending ? '切换中…' : drift ? 'ON' : 'OFF'}
            </span>
          </button>
        </Tooltip>
      </div>

      {paused.map(d => <div key={d.id} className="hmi-drift hmi-drift--paused">
        <span>{d.id} 已暂停采集，读数不会波动</span>
        {onOpenDevice && <button type="button" className="hmi-btn hmi-btn--tiny"
          title="打开数据源设置，选择恢复采集" onClick={() => onOpenDevice(d.id)}>管理数据源</button>}
      </div>)}
      {drift && driftCount === 0 && !paused.length && <div className="hmi-drift hmi-drift--paused" role="status">
        暂无可波动的测点。请检查数值初值、读写权限和信号质量。
      </div>}
      <div className="hmi-drawer__filters">
        <label className="hmi-search">
          <IconSearch size={13} />
          <input
            type="search"
            value={query}
            aria-label="搜索仿真变量"
            placeholder="搜索变量名称或编号"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="hmi-chip-row" role="group" aria-label="按分组过滤">
          <button
            type="button"
            className="hmi-chip"
            data-active={group === '__all__'}
            onClick={() => setGroup('__all__')}
          >
            全部
          </button>
          {groups.map((item) => (
            <button
              key={item}
              type="button"
              className="hmi-chip"
              data-active={group === item}
              onClick={() => setGroup(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="hmi-drawer__list">
        {rows.length === 0 ? <p className="hmi-muted hmi-drawer__empty">没有匹配的变量。</p> : null}
        {rows.map((tag) => {
          const runtime = values[tag.id]
          const protectedCommand = tag.access !== 'ro' && !!(tag.minWriteRole || tag.permissives?.length || tag.interlocks?.length ||
            controlCatalog?.screenBlocks.has(tag.id) || controlCatalog?.entryProtectedCommands?.has(tag.id) || controlCatalog?.verified === false)
          const disabled = busy.has(tag.id) || protectedCommand
          return (
            <div key={tag.id} className="hmi-sim-row" data-quality={runtime?.quality ?? 'bad'}>
              <div className="hmi-sim-row__head">
                <span className="hmi-sim-row__name" title={tag.name}>{tag.name}</span>
                {protectedCommand && <span className="hmi-badge">请从画面操作</span>}
                <span className="hmi-badge hmi-badge--micro">{formatAdsTypeDisplay(tag.dataType, tag.address?.ads?.rawType)}</span>
              </div>
              <div className="hmi-sim-row__id tabular-nums" title={tag.id}>{tag.id}</div>
              <div className="hmi-sim-row__controls">
                {tag.dataType === 'bool'
                  ? (
                    <Tooltip content="切换布尔值">
                      <button
                        type="button"
                        className="hmi-switch"
                        data-on={runtime?.value === true}
                        disabled={disabled}
                        aria-pressed={runtime?.value === true}
                        onClick={() => void push(tag, { value: runtime?.value !== true })}
                      >
                        <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
                        <span className="hmi-sim-row__state tabular-nums">
                          {runtime?.value === true ? 'TRUE' : 'FALSE'}
                        </span>
                      </button>
                    </Tooltip>
                  )
                  : tag.dataType === 'string'
                    ? (
                      <NumericEntry
                        key={`${tag.id}-${runtime?.value}`}
                        initial={typeof runtime?.value === 'string' ? runtime.value : ''}
                        unit={tag.unit}
                        disabled={disabled}
                        onSubmit={(text) => void push(tag, { value: text })}
                      />
                    )
                    : (
                      <NumericEntry
                        key={`${tag.id}-${runtime?.value}`}
                        initial={typeof runtime?.value === 'number' ? String(runtime.value) : ''}
                        unit={tag.unit}
                        disabled={disabled}
                        onSubmit={(text) => {
                          const parsed = Number(text)
                          if (!Number.isFinite(parsed)) {
                            onNotify('请输入合法数值', 'warn')
                            return
                          }
                          void push(tag, { value: parsed })
                        }}
                      />
                    )}
                <span className="hmi-sim-row__value tabular-nums" data-quality={runtime?.quality ?? 'bad'}>
                  {formatTagValue(runtime, { unit: tag.unit })}
                </span>
              </div>
              <div className="hmi-sim-row__quality" role="group" aria-label={`${tag.name} 质量戳`}>
                {QUALITY_OPTIONS.map((option) => (
                  <Tooltip key={option.quality} content={option.hint}>
                    <button
                      type="button"
                      className="hmi-quality-btn"
                      data-active={runtime?.quality === option.quality}
                      data-quality={option.quality}
                      disabled={disabled}
                      onClick={() => void push(tag, { quality: option.quality })}
                    >
                      {option.label}
                    </button>
                  </Tooltip>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function NumericEntry({ initial, unit, disabled, onSubmit }: {
  initial: string
  unit?: string
  disabled: boolean
  onSubmit: (text: string) => void
}) {
  const [text, setText] = useState(initial)
  return (
    <span className="hmi-num-entry">
      <input
        className="hmi-input hmi-input--num tabular-nums"
        value={text}
        inputMode="decimal"
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          onSubmit(text)
        }}
        aria-label="写入数值"
      />
      {unit ? <span className="hmi-num-entry__unit">{unit}</span> : null}
      <button type="button" className="hmi-btn hmi-btn--tiny" disabled={disabled} onClick={() => onSubmit(text)}>
        应用
      </button>
    </span>
  )
}
