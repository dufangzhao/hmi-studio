import type { ScreenNode } from '../contracts'
import { getWidgetManifest } from './widgetRegistry'

export interface LabelStyle {
  dx?: number
  dy?: number
  fontSize?: number
  bold?: boolean
  color?: string
  background?: boolean
  border?: boolean
}

export type LabelPatch = {
  text?: string
  unit?: string
  decimals?: number
  style?: { [K in keyof LabelStyle]?: LabelStyle[K] | null }
}

/** 拖动结束后再消除缩放产生的浮点误差。未移动的轴保留工程原值。 */
export function dragLabelPatch(style: LabelStyle, delta: { x: number; y: number }): LabelPatch {
  const moved: Pick<LabelStyle, 'dx' | 'dy'> = {}
  if (Math.abs(delta.x) >= 0.005) moved.dx = Math.round(((style.dx ?? 0) + delta.x) * 100) / 100
  if (Math.abs(delta.y) >= 0.005) moved.dy = Math.round(((style.dy ?? 0) + delta.y) * 100) / 100
  return { style: moved }
}

interface EditableLabel {
  kind: 'label' | 'subtitle' | 'led' | 'badge' | 'value' | 'text'
  text: string
  style: LabelStyle
  unit?: string
  decimals?: number
  slot?: string
}

type Props = Record<string, unknown>
const styleKeys = ['dx', 'dy', 'fontSize', 'bold', 'color', 'background', 'border'] as const

function record(value: unknown): Props | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Props : undefined
}

function own(props: Props | undefined, key: string): unknown {
  return props && Object.hasOwn(props, key) ? props[key] : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function overlayIndex(key: string): number | undefined {
  if (!/^overlay:(0|[1-9][0-9]*)$/.test(key)) return undefined
  const index = Number(key.slice(8))
  return Number.isSafeInteger(index) ? index : undefined
}

function overlaysOf(props: Props): unknown[] | undefined {
  const entries = own(props, 'overlays')
  return Array.isArray(entries) ? entries : undefined
}

function overlayAt(props: Props, index: number): Props | undefined {
  const entries = overlaysOf(props)
  return entries && Object.hasOwn(entries, index) ? record(entries[index]) : undefined
}

function styleValue<K extends keyof LabelStyle>(key: K, value: unknown): value is LabelStyle[K] {
  switch (key) {
    case 'dx':
    case 'dy':
      return typeof value === 'number' && Number.isFinite(value)
    case 'fontSize':
      return typeof value === 'number' && value >= 8 && value <= 48
    case 'color':
      return typeof value === 'string' && /^#[a-fA-F0-9]{6}$/.test(value)
    default:
      return typeof value === 'boolean'
  }
}

function assignStyle<K extends keyof LabelStyle>(style: LabelStyle, key: K, value: unknown): void {
  if (styleValue(key, value)) style[key] = value
}

function readStyleValue(raw: unknown): LabelStyle {
  const source = record(raw)
  const style: LabelStyle = {}
  for (const key of styleKeys) assignStyle(style, key, own(source, key))
  return style
}

export function readLabelStyle(props: Props, key: string): LabelStyle {
  const index = overlayIndex(key)
  if (index !== undefined) return readStyleValue(own(overlayAt(props, index), 'labelStyle'))
  if (key === 'label') return readStyleValue(own(props, 'labelStyle'))
  if (key === 'subtitle') return readStyleValue(own(props, 'subtitleStyle'))
  return {}
}

function validDecimals(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6
}

export function readEditableLabel(node: ScreenNode, key: string): EditableLabel | undefined {
  const { props, widgetId } = node
  const index = overlayIndex(key)
  if (index !== undefined) {
    if (widgetId !== 'equipment-image' && widgetId !== 'state-equipment') return undefined
    const overlay = overlayAt(props, index)
    if (!overlay) return undefined
    const storedKind = own(overlay, 'kind')
    // Equipment renders legacy overlays without a recognized kind as badges.
    const kind = storedKind === 'value' || storedKind === 'led' ? storedKind : 'badge'
    const slot = string(own(overlay, 'slot'))
    const label: EditableLabel = {
      kind, text: string(own(overlay, 'label')) ?? '',
      style: readLabelStyle(props, key), slot,
    }
    if (kind === 'value') {
      label.unit = string(own(overlay, 'unit')) ?? ''
      const decimals = own(overlay, 'decimals')
      if (validDecimals(decimals)) label.decimals = decimals
    }
    return label
  }

  if (key !== 'label' && key !== 'subtitle' && (key !== 'text' || widgetId !== 'text-label')) return undefined
  const schema = getWidgetManifest(widgetId)?.propsSchema[key]
  if (schema?.type !== 'string') return undefined
  return {
    kind: key, text: string(own(props, key)) ?? schema.default ?? '',
    style: readLabelStyle(props, key),
  }
}

export function patchLabelProps(node: ScreenNode, key: string, patch: LabelPatch): Props {
  const label = readEditableLabel(node, key)
  if (!label) return node.props

  const index = overlayIndex(key)
  const target = index === undefined ? node.props : overlayAt(node.props, index)!
  const styleKey = key === 'subtitle' ? 'subtitleStyle' : 'labelStyle'
  const textKey = index === undefined ? key : 'label'
  const changes: Props = {}
  const text = own(patch, 'text')
  if (typeof text === 'string' && text !== label.text) changes[textKey] = text
  if (label.kind === 'value') {
    const unit = own(patch, 'unit')
    const decimals = own(patch, 'decimals')
    const priorDecimals = own(target, 'decimals')
    const currentDecimals = typeof priorDecimals === 'number' && Number.isFinite(priorDecimals) ? priorDecimals : 1
    if (typeof unit === 'string' && unit !== label.unit) changes.unit = unit
    if (validDecimals(decimals) && decimals !== currentDecimals) changes.decimals = decimals
  }

  const requestedStyle = record(own(patch, 'style'))
  let styleChanged = false
  if (requestedStyle && label.kind !== 'text') {
    for (const field of styleKeys) {
      const next = own(requestedStyle, field)
      if (next === null) {
        if (Object.hasOwn(label.style, field)) {
          delete label.style[field]
          styleChanged = true
        }
      } else if (styleValue(field, next) && next !== label.style[field]) {
        assignStyle(label.style, field, next)
        styleChanged = true
      }
    }
  }

  if (!styleChanged && Object.keys(changes).length === 0) return node.props
  const next = { ...target, ...changes }
  if (styleChanged) {
    if (Object.keys(label.style).length === 0) delete next[styleKey]
    else next[styleKey] = label.style
  }
  if (index === undefined) return next

  const overlays = overlaysOf(node.props)!.slice()
  overlays[index] = next
  return { ...node.props, overlays }
}
