import { useEffect, useMemo, useRef, useState } from 'react'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import type { KeyboardEvent } from 'react'
import type { ScreenNode, WidgetManifest } from '../contracts'
import type { LabelPatch, LabelStyle } from '../core/editableLabels'
import { IconBack, IconLock } from '../app/icons'
import './labelInspector.css'

/*
 * 面板的纯逻辑与组件放在同一文件：草稿确认、数值收敛、样式开关和文案判断
 * 都不依赖 DOM，Vitest（node 环境）可直接验证。所有“提交什么”的判断都在这里，
 * 组件只负责事件和本地草稿。
 */

export type LabelKind = 'label' | 'subtitle' | 'led' | 'badge' | 'value' | 'text'

export interface NumberDraftSpec {
  min?: number
  max?: number
  integer?: boolean
  /** 提交前保留的小数位；像素偏移用 2 位，避免浮点尾数进入画面 JSON。 */
  precision?: number
}

export type ParsedNumber =
  | { ok: true; value: number }
  | { ok: false; reason: 'empty' | 'invalid' }

/** 解析数字草稿；空字符串和非法输入不提交，超界值收敛到面板允许范围。 */
export function parseNumberDraft(raw: string, spec: NumberDraftSpec = {}): ParsedNumber {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: false, reason: 'empty' }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return { ok: false, reason: 'invalid' }

  let value = spec.integer === true ? Math.round(parsed) : parsed
  if (spec.precision !== undefined) {
    const factor = 10 ** spec.precision
    value = Math.round(value * factor) / factor
  }
  if (spec.min !== undefined) value = Math.max(spec.min, value)
  if (spec.max !== undefined) value = Math.min(spec.max, value)
  return { ok: true, value }
}

/** 颜色只接受 #RRGGBB（允许省略 # 输入），统一按大写十六进制保存。 */
export function normalizeHexColor(raw: string): string | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim())
  return match ? `#${match[1].toUpperCase()}` : null
}

export type ColorDraftResult =
  | { kind: 'clear' }
  | { kind: 'set'; color: string }
  | { kind: 'invalid' }

/** 清空颜色输入等同于清除样式键（发送 null），非法格式不提交。 */
export function resolveColorDraft(raw: string): ColorDraftResult {
  if (raw.trim() === '') return { kind: 'clear' }
  const color = normalizeHexColor(raw)
  return color ? { kind: 'set', color } : { kind: 'invalid' }
}

export function formatNumberDraft(value: number | undefined): string {
  return value === undefined || !Number.isFinite(value) ? '' : String(value)
}

export type ToggleStyleKey = 'bold' | 'background' | 'border'

/**
 * 开关只写与控件默认不同的值：
 * - 加粗默认关闭，打开写 true，关闭写 null 清除显式值；
 * - 底色/边框默认开启，关闭写 false，重新开启写 null。
 * 这样 JSON 里只保留用户真正改过的字段。
 */
export function toggleStylePatch(
  key: ToggleStyleKey, current: boolean | undefined, fallback: boolean,
): LabelPatch {
  const next = !(current ?? fallback)
  const style: NonNullable<LabelPatch['style']> = {}
  style[key] = next === fallback ? null : next
  return { style }
}

export function resetPositionPatch(): LabelPatch {
  return { style: { dx: null, dy: null } }
}

export function resetAppearancePatch(): LabelPatch {
  return { style: { fontSize: null, bold: null, color: null, background: null, border: null } }
}

export type DraftKeyAction = 'commit' | 'cancel' | 'none'

export interface DraftKeyEvent {
  key: string
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
}

/**
 * Enter 确认、Esc 取消；中文输入法组词期间（含 229）一律不提交，
 * 避免选词回车被当成确认。Shift+Enter 不确认，保持输入框原行为。
 */
export function draftKeyAction(event: DraftKeyEvent): DraftKeyAction {
  if (event.isComposing === true || event.keyCode === 229) return 'none'
  if (event.key === 'Escape') return 'cancel'
  if (event.key !== 'Enter' || event.shiftKey === true) return 'none'
  return 'commit'
}

export function hasDraftChange(dirty: boolean, draft: string, committed: string): boolean {
  return dirty && draft !== committed
}

const SWITCH_WIDGETS = new Set(['breaker-qf', 'disconnector-qs', 'contactor-km', 'load-switch-ql'])

/** 标签类型的人话名称，用于面板标题下方确认“改的是哪一条”。 */
export function labelTypeName(kind: LabelKind, widgetId: string): string {
  switch (kind) {
    case 'subtitle': return '规格说明'
    case 'led': return '状态灯说明'
    case 'badge': return '状态说明'
    case 'value': return '读数说明'
    case 'text': return '独立文字'
    case 'label':
      if (widgetId === 'equipment-image' || widgetId === 'state-equipment') return '设备名称'
      if (widgetId === 'power-source') return '电源名称'
      if (SWITCH_WIDGETS.has(widgetId)) return '开关位号'
      return '名称'
  }
}

/** 所属控件名称：优先当前标签所属设备的名称，其次独立文字，最后控件清单名称。 */
export function labelOwnerName(
  node: { props: Record<string, unknown>; id: string }, manifestName: string | undefined,
): string {
  const label = typeof node.props.label === 'string' && node.props.label.trim() !== ''
    ? node.props.label
    : undefined
  const text = typeof node.props.text === 'string' && node.props.text.trim() !== ''
    ? node.props.text
    : undefined
  return label ?? text ?? manifestName ?? node.id
}

/** 与 `readEditableLabel()` 的返回结构一致；这里只声明显示层需要的字段。 */
export interface LabelView {
  kind: LabelKind
  text: string
  style: LabelStyle
  unit?: string
  decimals?: number
  slot?: string
}

export interface LabelInspectorProps {
  node: ScreenNode
  manifest: WidgetManifest | null
  labelKey: string
  label: LabelView
  locked: boolean
  /** 由 Inspector 包一层 `onUpdateNode({ props: patchLabelProps(...) })`。 */
  onPatch: (patch: LabelPatch) => void
  onBack: () => void
}

function explicit(style: LabelStyle, key: keyof LabelStyle): boolean {
  return Object.hasOwn(style, key)
}

/** 默认文字色跟随当前主题；只在浏览器里读取，SSR/测试环境返回空串。 */
function readThemeTextColor(): string {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return ''
  const value = getComputedStyle(document.documentElement).getPropertyValue('--hmi-text-primary').trim()
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : ''
}

function textFieldLabel(kind: LabelKind): string {
  switch (kind) {
    case 'value': return '读数前的文字'
    case 'led': return '状态说明'
    case 'badge': return '状态文字'
    case 'subtitle': return '规格文字'
    default: return '显示文字'
  }
}

function textHint(kind: LabelKind): string | undefined {
  if (kind === 'value') return '读数来自绑定变量。修改单位不会换算数值。'
  if (kind === 'led') return '灯的亮灭由绑定的变量决定。'
  return undefined
}

export function LabelInspector({
  node, manifest, labelKey, label, locked, onPatch, onBack,
}: LabelInspectorProps) {
  const { style, kind } = label
  const themeColor = useMemo(readThemeTextColor, [])
  const owner = labelOwnerName(node, manifest?.name)
  const typeName = labelTypeName(kind, node.widgetId)
  const boundTag = label.slot ? node.tagBindings[label.slot] : undefined
  const hasPosition = explicit(style, 'dx') || explicit(style, 'dy')
  const hasAppearance = (['fontSize', 'bold', 'color', 'background', 'border'] as const)
    .some((key) => explicit(style, key))

  return (
    <div className="hmi-inspector hmi-label-inspector" data-label-key={labelKey}>
      <section className="hmi-inspector__section hmi-label-inspector__intro">
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-label-inspector__back"
          onClick={onBack}
        >
          <IconBack size={14} />
          <span>返回控件属性</span>
        </button>
        <h3 className="hmi-label-inspector__title">文字属性</h3>
        <div className="hmi-label-inspector__owner">
          <strong title={owner}>{owner}</strong>
          <span className="hmi-label-inspector__meta">
            {manifest?.name ?? node.widgetId}
            {' · '}
            {typeName}
          </span>
        </div>
        {locked && (
          <p className="hmi-form__hint hmi-label-inspector__locked">
            <IconLock size={12} />
            <span>节点已锁定，解锁后才能修改文字属性。</span>
          </p>
        )}
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">文字内容</span>
          <span className="hmi-badge hmi-badge--micro">{typeName}</span>
        </header>
        <TextDraftField
          id="label-text"
          label={textFieldLabel(kind)}
          value={label.text}
          placeholder={kind === 'value' ? '可选，如“温度”' : undefined}
          disabled={locked}
          hint={textHint(kind)}
          onCommit={(text) => onPatch({ text })}
        />

        {kind === 'value' || kind === 'led' ? (
          <div className="hmi-label-inspector__signal">
            <span className="hmi-muted">控件内编号</span>
            <code>{label.slot || '未指定'}</code>
            <span className="hmi-muted">变量编号</span>
            <code data-bound={boundTag ? 'true' : 'false'}>{boundTag || '未绑定变量'}</code>
          </div>
        ) : null}

        {kind === 'value' && (
          <>
            <TextDraftField
              id="label-unit"
              label="单位"
              value={label.unit ?? ''}
              placeholder="如 ℃ / kV"
              disabled={locked}
              explicit={(label.unit ?? '') !== ''}
              onCommit={(unit) => onPatch({ unit })}
            />
            <NumberDraftField
              id="label-decimals"
              label="小数位"
              value={label.decimals}
              placeholder="1"
              min={0}
              max={6}
              integer
              allowClear={false}
              disabled={locked}
              hint="0–6，默认 1"
              onCommit={(decimals) => {
                if (decimals !== null) onPatch({ decimals })
              }}
            />
          </>
        )}
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            位置<SectionHint label="位置" content="偏移量从自动位置算起。向左或向上填负数，留空恢复自动位置。" />
          </span>
        </header>
        <div className="hmi-grid2">
          <NumberDraftField
            id="label-dx"
            label="横向偏移"
            value={style.dx}
            suffix="px"
            placeholder="0"
            precision={2}
            disabled={locked}
            onCommit={(dx) => onPatch({ style: { dx } })}
          />
          <NumberDraftField
            id="label-dy"
            label="纵向偏移"
            value={style.dy}
            suffix="px"
            placeholder="0"
            precision={2}
            disabled={locked}
            onCommit={(dy) => onPatch({ style: { dy } })}
          />
        </div>
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-btn--block"
          disabled={locked || !hasPosition}
          onClick={() => onPatch(resetPositionPatch())}
        >
          恢复自动位置
        </button>
      </section>

      <section className="hmi-inspector__section">
        <header className="hmi-inspector__head">
          <span className="hmi-section-title">
            外观<SectionHint label="外观" content="设置只影响当前标签。关闭加粗可恢复默认字重。底色与边框跟随主题。" />
          </span>
          <span className="hmi-muted">{hasAppearance ? '含自定义样式' : '沿用控件默认'}</span>
        </header>
        <div className="hmi-grid2">
          <NumberDraftField
            id="label-font-size"
            label="字号"
            value={style.fontSize}
            suffix="8–48 px"
            placeholder="默认"
            min={8}
            max={48}
            integer
            disabled={locked}
            onCommit={(fontSize) => onPatch({ style: { fontSize } })}
          />
          <ToggleField
            id="label-bold"
            label="加粗"
            on={style.bold === true}
            explicit={explicit(style, 'bold')}
            disabled={locked}
            onToggle={() => onPatch(toggleStylePatch('bold', style.bold, false))}
          />
        </div>

        <ColorField
          id="label-color"
          value={style.color}
          fallback={themeColor}
          disabled={locked}
          onCommit={(color) => onPatch({ style: { color } })}
        />

        <div className="hmi-grid2 hmi-label-inspector__toggles">
          <ToggleField
            id="label-background"
            label="标签底色"
            on={style.background ?? true}
            explicit={explicit(style, 'background')}
            disabled={locked}
            onToggle={() => onPatch(toggleStylePatch('background', style.background, true))}
          />
          <ToggleField
            id="label-border"
            label="边框"
            on={style.border ?? true}
            explicit={explicit(style, 'border')}
            disabled={locked}
            onToggle={() => onPatch(toggleStylePatch('border', style.border, true))}
          />
        </div>
        <button
          type="button"
          className="hmi-btn hmi-btn--ghost hmi-btn--block"
          disabled={locked || !hasAppearance}
          onClick={() => onPatch(resetAppearancePatch())}
        >
          恢复默认样式
        </button>
      </section>
    </div>
  )
}

interface TextDraftFieldProps {
  id: string
  label: string
  value: string
  placeholder?: string
  disabled: boolean
  hint?: string
  explicit?: boolean
  onCommit: (next: string) => void
}

function TextDraftField({
  id, label, value, placeholder, disabled, hint, explicit, onCommit,
}: TextDraftFieldProps) {
  const [draft, setDraft] = useState(value)
  const draftRef = useRef(value)
  const valueRef = useRef(value)
  const dirtyRef = useRef(false)
  const focusedRef = useRef(false)
  const composingRef = useRef(false)
  valueRef.current = value

  useEffect(() => {
    // 选择、拖动、撤销重做会换入新值；只要用户没在输入，就同步草稿。
    if (focusedRef.current && dirtyRef.current) return
    draftRef.current = value
    setDraft(value)
  }, [value])

  function update(next: string) {
    draftRef.current = next
    dirtyRef.current = true
    setDraft(next)
  }

  function reset() {
    dirtyRef.current = false
    draftRef.current = valueRef.current
    setDraft(valueRef.current)
  }

  function commit() {
    if (!hasDraftChange(dirtyRef.current, draftRef.current, valueRef.current)) {
      dirtyRef.current = false
      return
    }
    const next = draftRef.current
    dirtyRef.current = false
    onCommit(next)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = draftKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: composingRef.current || event.nativeEvent.isComposing,
      keyCode: event.keyCode,
    })
    if (action === 'commit') {
      event.preventDefault()
      commit()
    } else if (action === 'cancel') {
      event.preventDefault()
      reset()
      event.currentTarget.blur()
    }
  }

  return (
    <label className="hmi-form__row" htmlFor={id} data-explicit={explicit}>
      <span className="hmi-form__label">
        <span>{label}</span>
        {explicit !== undefined && (
          <span className="hmi-label-inspector__state" data-explicit={explicit}>
            {explicit ? '已改' : '默认'}
          </span>
        )}
      </span>
      <input
        id={id}
        className="hmi-input"
        type="text"
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
        data-explicit={explicit}
        onChange={(event) => update(event.target.value)}
        onFocus={() => { focusedRef.current = true }}
        onBlur={() => { focusedRef.current = false; commit() }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
      />
      {hint && <span className="hmi-form__hint">{hint}</span>}
    </label>
  )
}

interface NumberDraftFieldProps {
  id: string
  label: string
  value: number | undefined
  suffix?: string
  placeholder?: string
  min?: number
  max?: number
  integer?: boolean
  precision?: number
  allowClear?: boolean
  disabled: boolean
  hint?: string
  onCommit: (next: number | null) => void
}

function NumberDraftField({
  id, label, value, suffix, placeholder, min, max, integer, precision,
  allowClear = true, disabled, hint, onCommit,
}: NumberDraftFieldProps) {
  const committed = formatNumberDraft(value)
  const [draft, setDraft] = useState(committed)
  const draftRef = useRef(committed)
  const valueRef = useRef(value)
  const dirtyRef = useRef(false)
  const focusedRef = useRef(false)
  const composingRef = useRef(false)
  valueRef.current = value

  useEffect(() => {
    if (focusedRef.current && dirtyRef.current) return
    const next = formatNumberDraft(value)
    draftRef.current = next
    setDraft(next)
  }, [value])

  function update(next: string) {
    draftRef.current = next
    dirtyRef.current = true
    setDraft(next)
  }

  function reset() {
    dirtyRef.current = false
    const next = formatNumberDraft(valueRef.current)
    draftRef.current = next
    setDraft(next)
  }

  function commit() {
    if (!dirtyRef.current) return
    dirtyRef.current = false
    const raw = draftRef.current
    if (raw.trim() === '') {
      if (allowClear && valueRef.current !== undefined) onCommit(null)
      reset()
      return
    }
    const parsed = parseNumberDraft(raw, { min, max, integer, precision })
    if (!parsed.ok) {
      reset()
      return
    }
    const next = parsed.value
    const canonical = String(next)
    draftRef.current = canonical
    setDraft(canonical)
    if (next !== valueRef.current) onCommit(next)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = draftKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: composingRef.current || event.nativeEvent.isComposing,
      keyCode: event.keyCode,
    })
    if (action === 'commit') {
      event.preventDefault()
      commit()
    } else if (action === 'cancel') {
      event.preventDefault()
      reset()
      event.currentTarget.blur()
    }
  }

  return (
    <label className="hmi-form__row" htmlFor={id} data-explicit={value !== undefined}>
      <span className="hmi-form__label">
        <span>
          {label}
          {suffix && <span className="hmi-form__key"> {suffix}</span>}
        </span>
        <span className="hmi-label-inspector__state" data-explicit={value !== undefined}>
          {value !== undefined ? '已改' : '默认'}
        </span>
      </span>
      <input
        id={id}
        className="hmi-input hmi-input--num tabular-nums"
        type="number"
        value={draft}
        placeholder={placeholder}
        min={min}
        max={max}
        step={integer ? 1 : 'any'}
        disabled={disabled}
        data-explicit={value !== undefined}
        onChange={(event) => update(event.target.value)}
        onFocus={() => { focusedRef.current = true }}
        onBlur={() => { focusedRef.current = false; commit() }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
      />
      {hint && <span className="hmi-form__hint">{hint}</span>}
    </label>
  )
}

interface ToggleFieldProps {
  id: string
  label: string
  on: boolean
  explicit: boolean
  disabled: boolean
  onToggle: () => void
}

function ToggleField({ id, label, on, explicit, disabled, onToggle }: ToggleFieldProps) {
  return (
    <div className="hmi-label-inspector__toggle">
      <span className="hmi-form__label">
        <span>{label}</span>
        <span className="hmi-label-inspector__state" data-explicit={explicit}>
          {explicit ? '已改' : '默认'}
        </span>
      </span>
      <button
        id={id}
        type="button"
        className="hmi-switch hmi-switch--compact"
        data-on={on}
        aria-pressed={on}
        disabled={disabled}
        onClick={onToggle}
      >
        <span className="hmi-switch__track"><span className="hmi-switch__knob" /></span>
        <span className="hmi-muted">{on ? '开启' : '关闭'}</span>
      </button>
    </div>
  )
}

interface ColorFieldProps {
  id: string
  value: string | undefined
  fallback: string
  disabled: boolean
  onCommit: (next: string | null) => void
}

function ColorField({ id, value, fallback, disabled, onCommit }: ColorFieldProps) {
  const committed = value ?? ''
  const [draft, setDraft] = useState(committed)
  const [error, setError] = useState(false)
  const draftRef = useRef(committed)
  const valueRef = useRef(value)
  const dirtyRef = useRef(false)
  const focusedRef = useRef(false)
  const composingRef = useRef(false)
  valueRef.current = value

  useEffect(() => {
    if (focusedRef.current && dirtyRef.current) return
    const next = value ?? ''
    draftRef.current = next
    setDraft(next)
    setError(false)
  }, [value])

  function update(next: string) {
    draftRef.current = next
    dirtyRef.current = true
    setDraft(next)
    setError(false)
  }

  function reset() {
    dirtyRef.current = false
    const next = valueRef.current ?? ''
    draftRef.current = next
    setDraft(next)
    setError(false)
  }

  function commit() {
    if (!dirtyRef.current) return
    dirtyRef.current = false
    const result = resolveColorDraft(draftRef.current)
    if (result.kind === 'invalid') {
      setError(true)
      return
    }
    setError(false)
    if (result.kind === 'clear') {
      draftRef.current = ''
      setDraft('')
      if (valueRef.current !== undefined) onCommit(null)
      return
    }
    draftRef.current = result.color
    setDraft(result.color)
    if (result.color !== (valueRef.current ?? '')) onCommit(result.color)
  }

  function pick(next: string) {
    const normalized = normalizeHexColor(next)
    if (!normalized) return
    dirtyRef.current = false
    draftRef.current = normalized
    setDraft(normalized)
    setError(false)
    if (normalized !== (valueRef.current ?? '')) onCommit(normalized)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = draftKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      isComposing: composingRef.current || event.nativeEvent.isComposing,
      keyCode: event.keyCode,
    })
    if (action === 'commit') {
      event.preventDefault()
      commit()
    } else if (action === 'cancel') {
      event.preventDefault()
      reset()
      event.currentTarget.blur()
    }
  }

  return (
    <div className="hmi-form__row" data-kind="color" data-explicit={value !== undefined}>
      <span className="hmi-form__label">
        <span>文字颜色</span>
        <span className="hmi-label-inspector__state" data-explicit={value !== undefined}>
          {value !== undefined ? '已改' : '默认'}
        </span>
      </span>
      <div className="hmi-label-inspector__color">
        <input
          className="hmi-label-inspector__swatch"
          type="color"
          value={value ?? fallback}
          disabled={disabled}
          aria-label="选择文字颜色"
          onChange={(event) => pick(event.target.value)}
        />
        <input
          id={id}
          className="hmi-input tabular-nums"
          type="text"
          value={draft}
          placeholder="#RRGGBB"
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          aria-label="文字颜色十六进制值"
          aria-invalid={error ? true : undefined}
          onChange={(event) => update(event.target.value)}
          onFocus={() => { focusedRef.current = true }}
          onBlur={() => { focusedRef.current = false; commit() }}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
        />
        <Tooltip content="恢复控件默认文字颜色">
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-label-inspector__reset"
            disabled={disabled || value === undefined}
            onClick={() => onCommit(null)}
          >
            默认
          </button>
        </Tooltip>
      </div>
      {error && <span className="hmi-form__error" role="alert">颜色格式应为 #RRGGBB</span>}
    </div>
  )
}
