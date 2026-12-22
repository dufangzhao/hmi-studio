import { equipmentSlots } from '../core/equipment'
import { isEntryCondition } from '../core/entryConditions'
import type { ScreenNode, TagDefinition, WidgetManifest, WidgetSlot } from '../contracts'
import { getWidgetManifest, resolveWidgetSlot } from '../core/widgetRegistry'
import { readEquipmentOverlays } from '../widgets/_shared/equipmentFigure'
import { acceptsDriveTag, isTagCompatible } from './tagFilter'
import { variableWidget } from './variableWidget'

export interface VariableBindingOption {
  key: string
  label: string
  currentId?: string
  note?: string
  confirm?: boolean
}

interface CandidateKey {
  key: string
  dynamic: boolean
}

interface DisplayPlan {
  updates: Record<string, string>
  note?: string
  confirm: boolean
}

const NUMERIC_DISPLAY_WIDGETS: ReadonlySet<string> = new Set([
  'numeric-box', 'trend-sparkline', 'analog-gauge',
])

const FACTORY_BADGE_ON = '允许并网'
const FACTORY_BADGE_OFF = '禁止并网'

function isReadableTag(tag: TagDefinition): boolean {
  return tag.access === 'ro' || tag.access === 'rw'
}

function registeredTag(
  tag: TagDefinition, tags: ReadonlyMap<string, TagDefinition>,
): TagDefinition | undefined {
  if (!tag.id) return undefined
  const registered = tags.get(tag.id)
  return registered && registered.id === tag.id ? registered : undefined
}

function isInterlockKey(key: string): boolean {
  return isEntryCondition(key) || key.toLowerCase() === 'interlock'
}

function manifestStringDefault(manifest: WidgetManifest, key: string): string | undefined {
  const value = manifest.propsSchema[key]?.default
  return typeof value === 'string' ? value : undefined
}

function effectiveString(manifest: WidgetManifest, props: Record<string, unknown>, key: string): string {
  const value = props[key]
  if (typeof value === 'string') return value
  return manifestStringDefault(manifest, key) ?? ''
}

function followsOldOrDefault(
  current: string, manifestDefault: string | undefined, oldValue: string | undefined,
): boolean {
  if (current.trim() === '') return true
  if (manifestDefault !== undefined && current === manifestDefault) return true
  return oldValue !== undefined && current === oldValue
}

function numericDisplayPlan(
  manifest: WidgetManifest,
  props: Record<string, unknown>,
  tag: TagDefinition,
  oldTag: TagDefinition | undefined,
  replacing: boolean,
): DisplayPlan {
  const updates: Record<string, string> = {}
  const currentLabel = effectiveString(manifest, props, 'label')
  const currentUnit = effectiveString(manifest, props, 'unit')

  const labelFollows = followsOldOrDefault(
    currentLabel, manifestStringDefault(manifest, 'label'), oldTag?.name,
  )
  if (labelFollows && tag.name !== currentLabel) updates.label = tag.name

  const newUnit = typeof tag.unit === 'string' ? tag.unit : ''
  const oldUnit = oldTag ? (typeof oldTag.unit === 'string' ? oldTag.unit : '') : undefined
  const unitFollows = followsOldOrDefault(
    currentUnit, manifestStringDefault(manifest, 'unit'), oldUnit,
  )
  let confirm = false
  const notes: string[] = []
  if (unitFollows) {
    if (newUnit !== currentUnit) updates.unit = newUnit
  } else if (newUnit !== currentUnit) {
    confirm = true
    updates.unit = newUnit
    notes.push(newUnit
      ? `旧单位“${currentUnit}”将替换为新单位“${newUnit}”，不做数值换算。`
      : `旧单位“${currentUnit}”将清空（新变量无单位），不做数值换算。`)
  }
  if (replacing && !labelFollows) {
    notes.push(`已保留自定义标题“${currentLabel}”，请核对标题是否适合新变量。`)
  }
  return {
    updates,
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
    confirm,
  }
}

function statusBadgeDisplayPlan(
  manifest: WidgetManifest,
  props: Record<string, unknown>,
  tag: TagDefinition,
  oldTag: TagDefinition | undefined,
): DisplayPlan {
  const widget = variableWidget(tag)
  if (!widget.ok || widget.widgetId !== 'status-badge') return { updates: {}, confirm: false }
  const newOnText = typeof widget.props.onText === 'string' ? widget.props.onText : `${tag.name} · 是`
  const newOffText = typeof widget.props.offText === 'string' ? widget.props.offText : `${tag.name} · 否`
  const newOnTone = typeof widget.props.onTone === 'string' ? widget.props.onTone : 'accent'
  const newOffTone = typeof widget.props.offTone === 'string' ? widget.props.offTone : 'accent'

  const currentOnText = effectiveString(manifest, props, 'onText')
  const currentOffText = effectiveString(manifest, props, 'offText')
  const currentOnTone = effectiveString(manifest, props, 'onTone')
  const currentOffTone = effectiveString(manifest, props, 'offTone')
  const factoryOn = manifestStringDefault(manifest, 'onText') ?? FACTORY_BADGE_ON
  const factoryOff = manifestStringDefault(manifest, 'offText') ?? FACTORY_BADGE_OFF
  const defaultOnTone = manifestStringDefault(manifest, 'onTone')
  const defaultOffTone = manifestStringDefault(manifest, 'offTone')

  const oldName = oldTag?.name
  const oldOnAuto = oldName !== undefined && currentOnText === `${oldName} · 是`
  const oldOffAuto = oldName !== undefined && currentOffText === `${oldName} · 否`
  const onAuto = currentOnText === factoryOn || oldOnAuto
  const offAuto = currentOffText === factoryOff || oldOffAuto

  const updates: Record<string, string> = {}
  if (onAuto) {
    if (newOnText !== currentOnText) updates.onText = newOnText
    if ((currentOnTone === defaultOnTone || currentOnTone === newOnTone) && newOnTone !== currentOnTone) {
      updates.onTone = newOnTone
    }
  }
  if (offAuto) {
    if (newOffText !== currentOffText) updates.offText = newOffText
    if ((currentOffTone === defaultOffTone || currentOffTone === newOffTone) && newOffTone !== currentOffTone) {
      updates.offTone = newOffTone
    }
  }
  return { updates, confirm: false }
}

function displayPlan(
  manifest: WidgetManifest,
  props: Record<string, unknown>,
  tag: TagDefinition,
  key: string,
  oldTag: TagDefinition | undefined,
  replacing: boolean,
): DisplayPlan {
  if (key === 'value' && NUMERIC_DISPLAY_WIDGETS.has(manifest.id)) {
    return numericDisplayPlan(manifest, props, tag, oldTag, replacing)
  }
  if (key === 'state' && manifest.id === 'status-badge') {
    return statusBadgeDisplayPlan(manifest, props, tag, oldTag)
  }
  return { updates: {}, confirm: false }
}

function actualDynamicKeys(node: ScreenNode, manifest: WidgetManifest): Set<string> {
  const keys = new Set<string>()
  for (const key of Object.keys(node.tagBindings)) {
    if (!Object.hasOwn(manifest.tagSlots, key)) keys.add(key)
  }
  for (const overlay of readEquipmentOverlays(node.props)) {
    if (overlay.slot && !Object.hasOwn(manifest.tagSlots, overlay.slot)) keys.add(overlay.slot)
  }
  return keys
}

function candidateKeys(node: ScreenNode, manifest: WidgetManifest): CandidateKey[] {
  const keys: CandidateKey[] = Object.keys(manifest.tagSlots).map((key) => ({ key, dynamic: false }))
  if (!manifest.dynamicSlots) return keys
  const dynamic = [...actualDynamicKeys(node, manifest)]
    .sort((left, right) => left.localeCompare(right, 'en', { numeric: true }))
  for (const key of dynamic) keys.push({ key, dynamic: true })
  return keys
}

function resolveBindingSlot(
  manifest: WidgetManifest, node: ScreenNode, key: string,
): { slot: WidgetSlot; dynamic: boolean } | undefined {
  if (Object.hasOwn(manifest.tagSlots, key)) {
    const slot = resolveWidgetSlot(manifest, key)
    return slot ? { slot, dynamic: false } : undefined
  }
  if (!manifest.dynamicSlots) return undefined
  if (!actualDynamicKeys(node, manifest).has(key)) return undefined
  const slot = resolveWidgetSlot(manifest, key)
  return slot ? { slot, dynamic: true } : undefined
}

function currentBindingId(node: ScreenNode, key: string): string | undefined {
  const value = node.tagBindings[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

function optionLabel(slot: WidgetSlot, key: string, dynamic: boolean): string {
  const name = slot.label || key
  return dynamic ? `${name}（${key}）` : name
}

export function bindingOptions(
  node: ScreenNode,
  tag: TagDefinition,
  tags: ReadonlyMap<string, TagDefinition>,
): VariableBindingOption[] {
  if (node.locked) return []
  const realTag = registeredTag(tag, tags)
  if (!realTag || !isReadableTag(realTag)) return []
  const manifest = getWidgetManifest(node.widgetId)
  if (!manifest) return []

  const options: VariableBindingOption[] = []
  for (const { key, dynamic } of candidateKeys(node, manifest)) {
    if (node.equipmentId && equipmentSlots(node.widgetId).includes(key)) continue
    const slot = resolveWidgetSlot(manifest, key)
    if (!slot || slot.direction !== 'read' || isInterlockKey(key)) continue
    if (!isTagCompatible(realTag, slot) || !acceptsDriveTag(node, key, realTag)) continue

    const currentId = currentBindingId(node, key)
    const option: VariableBindingOption = { key, label: optionLabel(slot, key, dynamic) }
    if (currentId !== undefined) option.currentId = currentId
    if (currentId !== realTag.id) {
      const oldTag = currentId !== undefined ? tags.get(currentId) : undefined
      const plan = displayPlan(manifest, node.props, realTag, key, oldTag, currentId !== undefined)
      if (plan.note) option.note = plan.note
      if (plan.confirm) option.confirm = true
    }
    options.push(option)
  }
  return options
}

export function bindVariableToNode(
  node: ScreenNode,
  tag: TagDefinition,
  key: string,
  tags: ReadonlyMap<string, TagDefinition>,
): ScreenNode | undefined {
  if (node.locked) return undefined
  const realTag = registeredTag(tag, tags)
  if (!realTag || !isReadableTag(realTag)) return undefined
  const manifest = getWidgetManifest(node.widgetId)
  if (!manifest) return undefined
  const resolved = resolveBindingSlot(manifest, node, key)
  if (!resolved) return undefined
  if (node.equipmentId && equipmentSlots(node.widgetId).includes(key)) return undefined
  const { slot } = resolved
  if (slot.direction !== 'read' || isInterlockKey(key)) return undefined
  if (!isTagCompatible(realTag, slot) || !acceptsDriveTag(node, key, realTag)) return undefined

  const currentId = currentBindingId(node, key)
  if (currentId === realTag.id) return node

  const oldTag = currentId !== undefined ? tags.get(currentId) : undefined
  const plan = displayPlan(manifest, node.props, realTag, key, oldTag, currentId !== undefined)
  return {
    ...node,
    props: { ...node.props, ...plan.updates },
    tagBindings: { ...node.tagBindings, [key]: realTag.id },
  }
}
