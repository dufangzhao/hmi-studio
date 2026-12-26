import type { EquipmentDefinition, EquipmentUse, ScreenIndexEntry, ScreenNode, TagDefinition } from '../contracts'
import { getWidgetManifest } from './widgetRegistry'
import { isTagCompatible } from '../editor/tagFilter'

const switches = ['breaker-qf', 'disconnector-qs', 'contactor-km', 'load-switch-ql', 'earth-switch', 'switch-pair']
export const equipmentKinds: readonly string[] = [
  ...switches, 'push-button', 'toggle-switch', 'numeric-input', 'selector-switch', 'vfd-converter',
]
export function equipmentSlots(kind: string): string[] {
  if (switches.includes(kind)) return ['status', 'cmdClose', 'cmdOpen']
  switch (kind) {
    case 'push-button': return ['cmd', 'feedback']
    case 'toggle-switch': return ['state', 'cmd']
    case 'numeric-input': return ['value', 'cmd']
    case 'selector-switch': return ['position', 'cmd']
    case 'vfd-converter': return ['running', 'fault', 'frequency']
    default: return []
  }
}

export function acceptsEquipment(widget: string, item: EquipmentDefinition) {
  return widget === item.kind || switches.includes(widget) && switches.includes(item.kind)
}

export function equipmentErrors(
  item: EquipmentDefinition, all: readonly EquipmentDefinition[], tags: readonly TagDefinition[],
): string[] {
  const manifest = getWidgetManifest(item.kind)
  const keys = equipmentSlots(item.kind)
  if (!manifest || !keys.length) return ['请选择设备类型']
  const errors: string[] = []
  const others = all.filter(e => e.id !== item.id)
  if (!item.name.trim()) errors.push('请输入设备名称')
  else if (others.some(e => e.kind === item.kind && e.name.trim() === item.name.trim()))
    errors.push('此类型已有同名设备，请换一个名称')
  if (Object.keys(item.bindings).some(key => !keys.includes(key))) errors.push('请核对设备类型和变量用途')
  for (const key of keys) {
    const slot = manifest.tagSlots[key]
    const id = item.bindings[key]
    if (!id) {
      if (slot.required || key === 'cmd') errors.push(`请选择${slot.label}`)
      continue
    }
    const matches = tags.filter(t => t.id === id)
    if (matches.length !== 1 || !isTagCompatible(matches[0], slot))
      errors.push(`${slot.label}的变量不存在、编号重复或类型不兼容`)
    if (switches.includes(item.kind)) {
      if (key !== 'status' && id === item.bindings.status) errors.push('指令与位置反馈需要使用不同变量')
      const owner = others.find(e => switches.includes(e.kind) && Object.values(e.bindings).includes(id))
      if (owner) errors.push(`${slot.label}已用于「${owner.name}」，可直接选择该设备`)
    }
  }
  if (item.kind === 'vfd-converter' && !keys.some(k => item.bindings[k])) errors.push('请至少选择一个测量变量')
  return [...new Set(errors)]
}

export function equipmentFromNode(node: ScreenNode): EquipmentDefinition {
  const keys = equipmentSlots(node.widgetId)
  return {
    id: 'e-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), v => v.toString(16).padStart(2, '0')).join(''),
    name: typeof node.props.label === 'string' ? node.props.label.trim() : '',
    kind: node.widgetId,
    bindings: Object.fromEntries(keys.filter(k => node.tagBindings[k]).map(k => [k, node.tagBindings[k]])),
  }
}

export function equipmentPatch(node: ScreenNode, item: EquipmentDefinition) {
  const tagBindings = { ...node.tagBindings }
  for (const key of equipmentSlots(node.widgetId)) delete tagBindings[key]
  return { equipmentId: item.id, tagBindings: { ...tagBindings, ...item.bindings } }
}

export function matchesEquipment(node: ScreenNode, item: EquipmentDefinition) {
  return acceptsEquipment(node.widgetId, item) &&
    equipmentSlots(node.widgetId).every(k => item.bindings[k] === node.tagBindings[k])
}

export function screenUses(screenId: string, nodes: readonly ScreenNode[]): EquipmentUse[] {
  return nodes.filter(node => equipmentKinds.includes(node.widgetId)).map(node => ({
    screenId, nodeId: node.id, widgetId: node.widgetId,
    label: typeof node.props.label === 'string' ? node.props.label : undefined,
    equipmentId: node.equipmentId, tagBindings: node.tagBindings,
  }))
}

const commands = ['cmd', 'cmdClose', 'cmdOpen']
export function sharedEntries(screenId: string, node: ScreenNode, uses: readonly EquipmentUse[]) {
  const reads = new Set(equipmentSlots(node.widgetId).filter(key => !commands.includes(key))
    .map(key => node.tagBindings[key]).filter(Boolean))
  const writes = new Set(commands.map(k => node.tagBindings[k]).filter(Boolean))
  return uses.flatMap(entry => {
    if (entry.screenId === screenId && entry.nodeId === node.id) return []
    const command = commands.some(key => writes.has(entry.tagBindings[key]))
    const feedback = equipmentSlots(entry.widgetId).some(key =>
      !commands.includes(key) && reads.has(entry.tagBindings[key]))
    return command || feedback || (node.equipmentId && entry.equipmentId === node.equipmentId)
      ? [{ ...entry, command, feedback }] : []
  })
}

export function equipmentScreenName(screens: readonly ScreenIndexEntry[], id: string) {
  const screen = screens.find(s => s.id === id)
  if (!screen?.title.trim()) return `画面 · ${id}`
  const title = screen.title.trim()
  const popup = screen.kind === 'popup'
  const same = screens.filter(s => s.title.trim() === title)
  const kind = popup ? '弹窗' : '主画面'
  const suffix = same.some(s => s.id !== id && (s.kind === 'popup') === popup) ? ` [${id}]` : ''
  return (same.length > 1 || popup ? `[${kind}] ` : '') + title + suffix
}

export function equipmentEntryLabel(entry: EquipmentUse) {
  return entry.label?.trim() || getWidgetManifest(entry.widgetId)?.name || entry.widgetId
}
