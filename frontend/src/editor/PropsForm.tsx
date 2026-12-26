import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { WidgetProp } from '../contracts'

const SIMULATION_FEEDBACK_LABELS: Record<string, string> = {
  bound: '自动跟随绑定',
  manual: '手动模拟',
  legacy: '按旧编号匹配',
}

const CHOICE_LABELS: Record<string, string> = {
  'open-popup': '打开弹窗', navigate: '跳转画面', screen: '跳转画面', popup: '打开弹窗',
  none: '无', write: '执行指令', integer: '整数', decimal: '小数', hex: '十六进制',
  left: '左侧', right: '右侧', top: '上方', bottom: '下方', center: '居中',
  horizontal: '水平', vertical: '垂直',
  circled: '带外圈', iec: '无外圈',
  end: '末端出线', through: '贯通连接', up: '向上', down: '向下',
}

export type PropCustomFieldRenderer = (
  name: string,
  prop: WidgetProp,
  value: unknown,
  onChange: (value: unknown) => void,
) => ReactNode

export interface PropsFormProps {
  schema: Record<string, WidgetProp>
  props: Record<string, unknown>
  onChange: (name: string, value: unknown) => void
  resettableEnum?: string
  /** 返回自定义控件时替代默认输入；返回空值则继续使用通用控件。 */
  customField?: PropCustomFieldRenderer
  /** Phase 12：点击「选择素材」打开素材库选择器。 */
  onPickAsset?: (name: string) => void
  /** 默认隐藏英文属性键；展开技术详情时按需展示。 */
  showKeys?: boolean
}

export function PropsForm({
  schema, props, onChange, resettableEnum, customField, onPickAsset, showKeys = false,
}: PropsFormProps) {
  const entries = useMemo(() => Object.entries(schema), [schema])
  if (entries.length === 0) return <p className="hmi-muted">该控件没有可配置属性。</p>
  return (
    <div className="hmi-form" data-show-keys={showKeys ? 'true' : undefined}>
      {entries.map(([name, prop]) => {
        const custom = customField?.(name, prop, props[name], (next) => onChange(name, next))
        const hasCustom = custom !== undefined && custom !== null && custom !== false
        return (
          <div key={name} className="hmi-form__row" data-kind={prop.type} data-prop-key={name}>
            <label
              className="hmi-form__label"
              htmlFor={hasCustom ? undefined : `prop-${name}`}
            >
              <span>{prop.title}{['label', 'rating', 'ratio', 'spec', 'voltageLevel', 'interlockText'].includes(name) &&
                typeof prop.default === 'string' && !!prop.default && props[name] === prop.default &&
                <small className="hmi-muted">（示例）</small>}{!hasCustom && (prop.type === 'array' ? '（JSON 数组）' : prop.type === 'object' ? '（JSON 对象）' : '')}</span>
              <span className="hmi-form__key tabular-nums">{name}</span>
            </label>
            <div className="hmi-form__control">
              {hasCustom ? custom : (
                <PropControl
                  id={`prop-${name}`} name={name} prop={prop} value={props[name]}
                  onChange={onChange} resettable={name === resettableEnum} onPickAsset={onPickAsset}
                />
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function PropControl({ id, name, prop, value, onChange, resettable, onPickAsset }: {
  id: string
  name: string
  prop: WidgetProp
  value: unknown
  onChange: (name: string, value: unknown) => void
  resettable: boolean
  onPickAsset?: (name: string) => void
}) {
  switch (prop.type) {
    case 'boolean':
      return (
        <button
          id={id}
          type="button"
          className="hmi-switch hmi-switch--compact"
          data-on={value === true}
          aria-pressed={value === true}
          onClick={() => onChange(name, value !== true)}
        >
          <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
          <span className="hmi-muted">{value === true ? '开启' : '关闭'}</span>
        </button>
      )
    case 'enum': {
      const isSimulationFeedback = name === 'simulationFeedback'
      return (
        <select
          id={id}
          className="hmi-input"
          value={typeof value === 'string' ? value : ''}
          title={isSimulationFeedback ? '仅仿真有效' : undefined}
          onChange={(event) => {
            const selected = event.target.value
            onChange(name, resettable && selected === '' ? undefined : selected)
          }}
        >
          {resettable && <option value="">沿用控件默认</option>}
          {typeof value !== 'string' || prop.options.includes(value)
            ? null
            : <option value={value}>{`${value}（不在枚举内）`}</option>}
          {prop.options.map((option) => (
            <option key={option} value={option}>
              {isSimulationFeedback ? SIMULATION_FEEDBACK_LABELS[option] ?? option : CHOICE_LABELS[option] ?? option}
            </option>
          ))}
        </select>
      )
    }
    case 'number':
      return (
        <input
          id={id}
          className="hmi-input hmi-input--num tabular-nums"
          type="number"
          value={typeof value === 'number' ? String(value) : ''}
          onChange={(event) => {
            const text = event.target.value
            onChange(name, text === '' ? undefined : Number(text))
          }}
        />
      )
    case 'color':
      return <ColorField id={id} value={typeof value === 'string' ? value : ''} onChange={(next) => onChange(name, next)} />
    case 'string':
      return (
        <input
          id={id}
          className="hmi-input"
          value={typeof value === 'string' ? value : ''}
          onChange={(event) => onChange(name, event.target.value)}
        />
      )
    case 'asset':
      return (
        <div className="hmi-asset-input">
          <input
            id={id}
            className="hmi-input"
            placeholder="assets/ 下的相对路径，如 device.svg"
            value={typeof value === 'string' ? value : ''}
            onChange={(event) => onChange(name, event.target.value)}
          />
          {onPickAsset && (
            <button
              type="button"
              className="hmi-btn hmi-btn--outline hmi-btn--tiny"
              onClick={() => onPickAsset(name)}
            >
              选择素材
            </button>
          )}
        </div>
      )
    case 'array':
    case 'object':
      return <JsonField id={id} prop={prop} value={value} onChange={(next) => onChange(name, next)} />
  }
}

/**
 * 颜色字段：允许填写 `var(--hmi-*)` 主题 Token 或 CSS 颜色。
 * 预览块只回显解析后的计算值，不写入任何硬编码字面量。
 */
function ColorField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const [probe, setProbe] = useState('')
  useEffect(() => {
    const element = document.createElement('span')
    element.style.color = value
    document.body.appendChild(element)
    setProbe(getComputedStyle(element).color)
    element.remove()
  }, [value])
  return (
    <span className="hmi-color-field">
      <span
        className="hmi-color-field__swatch"
        style={{ background: value || 'transparent' }}
        title={probe || '未设置'}
        aria-hidden="true"
      />
      <input
        id={id}
        className="hmi-input tabular-nums"
        value={value}
        placeholder="var(--hmi-accent)"
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  )
}

export function JsonField({ id, prop, value, onChange }: {
  id: string
  prop: WidgetProp
  value: unknown
  onChange: (value: unknown) => void
}) {
  const expected = prop.type
  const serialized = useMemo(() => JSON.stringify(value ?? prop.default ?? (expected === 'array' ? [] : {}), null, 2), [value, prop, expected])
  const [text, setText] = useState(serialized)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setText(serialized); setError(null) }, [serialized])

  function commit() {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (cause) {
      setError(`JSON 解析失败：${cause instanceof Error ? cause.message : String(cause)}`)
      return
    }
    const valid = expected === 'array' ? Array.isArray(parsed) : parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    if (!valid) {
      setError(expected === 'array' ? '必须是 JSON 数组' : '必须是 JSON 对象')
      return
    }
    setError(null)
    onChange(parsed)
  }

  return (
    <div className="hmi-json-field">
      <textarea
        id={id}
        className="hmi-input hmi-input--code tabular-nums"
        rows={Math.min(10, Math.max(3, text.split('\n').length))}
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
      />
      {error && <span className="hmi-form__error" role="alert">{error}</span>}
    </div>
  )
}
