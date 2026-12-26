import { describe, expect, it } from 'vitest'
import type { EquipmentDefinition, ScreenNode, TagDefinition } from '../contracts'
import { equipmentScreenName, equipmentEntryLabel, equipmentPatch, equipmentErrors, equipmentSlots, equipmentKinds, acceptsEquipment, matchesEquipment,
  sharedEntries, screenUses } from './equipment'
import { getWidgetManifest } from './widgetRegistry'
import { bindVariableToNode, bindingOptions } from '../editor/variableBinding'
import { operationMode, operationRestriction, removeEntryConditions } from './operationMode'
import { blockedActions } from '../canvas/OperationLock'

const device: EquipmentDefinition = {
  id: 'e-qf', name: 'QF1', kind: 'breaker-qf',
  bindings: { status: ' 位置信号 ', cmdOpen: 'Open', cmdClose: 'Close' },
}
const node: ScreenNode = {
  id: 'A', x: 0, y: 0, width: 50, height: 80, widgetId: 'switch-pair',
  props: {}, tagBindings: { cmdClose:'old', entryBlock3:'LocalTrip', interlock:'globalTrip' },
}
const tags = [' 位置信号 ', 'Open','Close','other'].map((id, i):TagDefinition => ({
  id, name: id, deviceId: 'sim', dataType: 'bool', access: i === 1 || i === 2 ? 'wo' : 'ro',
}))
const map = new Map(tags.map(tag => [tag.id, tag]))

describe('equipment bindings', () => {
  it('covers all control manifests and only standard binding keys', () => {
    expect(equipmentKinds).toHaveLength(11)
    for (const kind of equipmentKinds) {
      const keys = equipmentSlots(kind)
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) expect(getWidgetManifest(kind)?.tagSlots[key]).toBeDefined()
      expect(keys).not.toContain('interlock')
    }
    expect(acceptsEquipment('switch-pair', device)).toBe(true)
    expect(acceptsEquipment('load-switch-ql', device)).toBe(true)
    expect(acceptsEquipment('vfd-converter', device)).toBe(false)
  })
  it('replaces command and feedback together while preserving legacy and local gates', () => {
    const linked = { ...node, ...equipmentPatch(node,device) }
    expect(linked.tagBindings).toEqual({...device.bindings, entryBlock3:'LocalTrip', interlock:'globalTrip'})
    expect(matchesEquipment(linked, device)).toBe(true)
    expect(linked.equipmentId).toBe('e-qf')
    expect(node.tagBindings.cmdClose).toBe('old')
    expect(bindingOptions(linked,tags[3],map)).toEqual([])
    expect(bindVariableToNode(linked,tags[3],'status',map)).toBeUndefined()
    expect(equipmentPatch(linked,{...device,bindings:{status:'other'}}).tagBindings)
      .toEqual({status:'other',entryBlock3:'LocalTrip',interlock:'globalTrip'})
  })
  it('rejects ambiguous IDs, wrong types, duplicate switches and reusing position as a command', () => {
    expect(equipmentErrors(device,[device],tags)).toEqual([])
    for (const bad of [tags.slice(1),[...tags,tags[0]],[{...tags[0],access:'wo' as const},...tags.slice(1)]])
      expect(equipmentErrors(device,[],bad).length).toBeGreaterThan(0)
    expect(equipmentErrors({...device,id:'b',kind:'contactor-km'},[device],tags).join()).toContain('QF1')
    expect(equipmentErrors({...device, bindings:{status:'other',cmdOpen:'other'}},[],tags).join()).toContain('不同变量')
    expect(equipmentErrors({...device, bindings:{status:tags[0].id,cmdClose:'Close',cmdOpen:'Close'}},[],tags)).toEqual([])
  })
  it('disambiguates identically named screens and popups, even with a repeated node label', () => {
    const screens = [
      {id:'fan',title:'风机',file:'a.json'},
      {id:'fan-dialog',title:'风机',kind:'popup' as const,file:'b.json'},
    ]
    const labels = screens.map(s => {
      const entry = {screenId:s.id, nodeId:'x',widgetId:'push-button',label:'启动',tagBindings:{}}
      return equipmentScreenName(screens,entry.screenId) + ' · ' + equipmentEntryLabel(entry)
    })
    expect(labels).toEqual(['[主画面] 风机 · 启动','[弹窗] 风机 · 启动'])
    expect(equipmentScreenName([...screens,{...screens[0],id:'fan2'}],'fan')).toBe('[主画面] 风机 [fan]')
  })
  it('matches position and other feedback slots without treating a command as feedback', () => {
    const linked = { ...node, ...equipmentPatch(node,device) }
    const uses = screenUses('other', [
      { ...node, widgetId: 'push-button', tagBindings:{ feedback:tags[0].id, cmd:'unrelated' } },
      { ...node, id:'m', widgetId: 'toggle-switch', tagBindings:{ state:'Close', cmd:'Open' } },
    ])
    const shared = sharedEntries('main',linked,uses)
    expect(shared.map(e => [e.command,e.feedback])).toEqual([[false,true],[true,false]])
  })
  it('distinguishes shared command, shared feedback and an identical node id on another screen', () => {
    const linked = { ...node, ...equipmentPatch(node,device) }
    const uses = [...screenUses('main',[linked, {...node,id:'B',tagBindings:{cmdClose:'Close'}}]),
      ...screenUses('popup',[{ ...node,tagBindings:{status:tags[0].id} }])]
    const shared = sharedEntries('main',linked,uses)
    expect(shared.map(s => [s.screenId,s.nodeId,s.command,s.feedback])).toEqual([
      ['main','B',true,false], ['popup','A',false,true],
    ])
  })
})

describe('operation mode', () => {
  it('respects implicit conditions and does not clear them in monitor mode', () => {
    expect(operationMode(node)).toBe('conditional')
    const monitor = {...node,operationMode:'monitor' as const}
    expect(operationRestriction(monitor)).toContain('仅显示状态')
    expect(operationRestriction({operationMode:'conditional',tagBindings:{}})).toBeTruthy()
    expect(operationRestriction(node)).toBeUndefined()
    expect(removeEntryConditions(monitor)).toEqual({operationMode:'operate',tagBindings:{cmdClose:'old',interlock:'globalTrip'}})
    expect(node.tagBindings.entryBlock3).toBe('LocalTrip')
  })
  it('does not mark opening blocked by a close-only gate', () => {
    expect(blockedActions({cmdClose:{checks:[{label:'设备就绪',detail:'未许可',state:'blocked'}],reason:'未许可'},
      cmdOpen:{checks:[]}})).toEqual(['合闸受限　设备就绪 · 未许可'])
  })
})
