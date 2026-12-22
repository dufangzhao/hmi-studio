import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { setTagsMapUnitsVerified } from '../../core/tagCatalogFreshness'
import Synchroscope from './index'
import { evaluateSync, signedPhase } from './measurements'

const slotIds = { voltageDiff: 'grid.U', frequencyDiff: 'grid.F', phaseDiff: 'grid.Angle', permissive: 'relay' }
function fixture() {
  const tagsMap = new Map<string, TagDefinition>()
  const values: Record<string, TagRuntimeValue> = {}
  function bind(slot: keyof typeof slotIds, value: number | boolean, unit?: string) {
    const id = slotIds[slot]
    tagsMap.set(id, { id, name: id, deviceId: 'sim', access: 'ro',
      dataType: typeof value === 'number' ? 'float64' : 'bool', unit })
    values[slot] = { id, value, quality: 'simulated', tsMs: 20 }
  }
  bind('voltageDiff', 0.004, 'kV')
  bind('frequencyDiff', 0.02, 'Hz')
  bind('phaseDiff', 359, '°')
  bind('permissive', false)
  const input: WidgetRenderProps = {
    nodeId: 'sync', mode: 'run', width: 220, height: 220, selected: false,
    props: {}, values, tagsMap, tagBindings: { ...slotIds },
    topology: { state: 'deenergized', ports: {} }, onOpenFaceplate: () => {},
  }
  const render = () => renderToStaticMarkup(<Synchroscope {...input} />)
  return { input, tagsMap, values, bind, render }
}

describe('measurement limits are separate from the external relay', () => {
  it('does not manufacture a permit from three passing measurements', () => {
    const { input, values, render } = fixture()
    expect(evaluateSync(input)).toMatchObject({ state: 'in-sync', permit: 'denied', conflict: false })
    expect(render()).toContain('未给出')
    expect(render()).not.toContain('data-sync-dot="true"')
    delete values.permissive
    expect(evaluateSync(input).permit).toBe('unknown')
    input.tagBindings = { ...slotIds, permissive: 'different' }
    expect(evaluateSync(input).permit).toBe('unknown')
    input.tagBindings = { voltageDiff: 'grid.U', frequencyDiff: 'grid.F', phaseDiff: 'grid.Angle' }
    expect(evaluateSync(input).permit).toBe('unbound')
    expect(render()).toContain('未接入')
  })

  it('flags a 40 V mismatch even if the external permit is true and readings are hidden', () => {
    const { input, bind, render } = fixture()
    bind('permissive', true)
    expect(render()).toContain('data-sync-dot="true"')
    input.props.showReadings = false
    bind('voltageDiff', 0.04, 'kV')
    expect(evaluateSync(input)).toMatchObject({
      state: 'out-of-sync', permit: 'granted', conflict: true, exceeded: ['压差'],
    })
    const html = render()
    expect(html).toContain('压差超限')
    expect(html).toContain('与测量冲突')
    expect(html).not.toContain('data-sync-dot="true"')
    expect(html).not.toContain('可同期')
    expect(html).not.toContain('<button')
  })

  it.each(['bad', 'uncertain'] as const)('rejects %s permission and invalid measurements independently', quality => {
    const { values, input, bind, render } = fixture()
    values.permissive.quality = quality
    expect(evaluateSync(input)).toMatchObject({ permit: 'unknown', state: 'in-sync' })
    expect(render()).not.toContain('data-sync-dot="true"')
    bind('permissive', true)
    for (const slot of ['phaseDiff', 'frequencyDiff', 'voltageDiff']) {
      values[slot].quality = quality
      expect(evaluateSync(input)).toMatchObject({ permit: 'granted', state: 'unknown' })
      expect(render()).toContain('已给出 · 测量未知')
      expect(render()).not.toContain('data-phase-marker')
      values[slot].quality = 'simulated'
    }
  })

  it('invalidates all numeric and permit signals during unit verification and rejects a wrong slot ID', () => {
    const { input, tagsMap, values, render, bind } = fixture()
    bind('permissive', true)
    setTagsMapUnitsVerified(tagsMap, false)
    expect(evaluateSync(input)).toMatchObject({ state: 'unknown', permit: 'unknown' })
    expect(render()).not.toContain('已给出')
    setTagsMapUnitsVerified(tagsMap, true)
    expect(evaluateSync(input)).toMatchObject({ state: 'in-sync', permit: 'granted' })
    values.permissive.value = 1
    expect(evaluateSync(input).permit).toBe('unknown')
    values.voltageDiff.id = 'other'
    expect(evaluateSync(input).state).toBe('unknown')
  })

  it('distinguishes millihertz, degrees, and the sign of the shortest angle', () => {
    const { bind, input } = fixture()
    bind('frequencyDiff', -200, 'mHz')
    bind('phaseDiff', 350, 'deg')
    bind('voltageDiff', -0.005, 'kV')
    const exact = evaluateSync(input)
    expect(exact.state).toBe('in-sync')
    expect(exact.readings.map(r => r.value)).toEqual([-5, -0.2, -10])
    expect([359, -359, 360, 181, -181].map(signedPhase)).toEqual([-1, 1, 0, -179, 179])
    bind('frequencyDiff', -200.1, 'mHz')
    bind('phaseDiff', 10.004, '度')
    expect(evaluateSync(input).exceeded).toEqual(['频差', '相差'])
    expect(evaluateSync(input).readings[1].display).toBe('-0.2001')
  })

  it.each(['MHz', 'kHz', 'V', '', undefined])('does not assume Hz for %s', unit => {
    const { bind, input } = fixture()
    bind('frequencyDiff', 0.01, unit)
    expect(evaluateSync(input).state).toBe('unknown')
  })

  it('does not widen inclusive decimal limits when converting units or crossing zero', () => {
    const { input, bind } = fixture()
    input.props.phaseTolerance = 0.1
    input.props.voltageTolerance = 4.1
    bind('voltageDiff', 0.0041, 'kV')
    for (const degrees of [359.9, -359.9, 719.9, -719.9, 360.1, -360.1, 359.90000000000003]) {
      bind('phaseDiff', degrees, '°')
      expect(evaluateSync(input).state, String(degrees)).toBe('in-sync')
    }
    for (const degrees of [359.8999999999999, -359.8999999999999, 360.1000000000001, 0.10000000000000002]) {
      bind('phaseDiff', degrees, '°')
      expect(evaluateSync(input).exceeded, String(degrees)).toEqual(['相差'])
    }
    bind('voltageDiff', 0.004100000000000001, 'kV')
    expect(evaluateSync(input).exceeded).toEqual(['压差', '相差'])
  })

  it('keeps both unknown and over-limit reasons on the dial when the reading strip is hidden', () => {
    const { input, bind, values, render } = fixture()
    input.props.showReadings = false
    bind('voltageDiff', 0.04, 'kV')
    values.frequencyDiff.quality = 'bad'
    const html = render()
    expect(html).toContain('data-sync="unknown"')
    expect(html).toContain('>频差数据未知</text>')
    expect(html).toContain('>压差超限</text>')
    expect(html).not.toContain('data-sync-dot')
    bind('permissive', true)
    expect(render()).toContain('与测量冲突')
  })

  it('rejects bad phase units, impossible tolerances, nonfinite values and mismatched catalog types', () => {
    const { input, tagsMap, bind, values } = fixture()
    bind('phaseDiff', 1, 'rad')
    expect(evaluateSync(input).state).toBe('unknown')
    bind('phaseDiff', 1, '°')
    input.props.phaseTolerance = 181
    expect(evaluateSync(input).state).toBe('unknown')
    input.props.phaseTolerance = 0
    values.phaseDiff.value = 1e-15
    expect(evaluateSync(input).state).toBe('out-of-sync')
    values.phaseDiff.value = 0
    expect(evaluateSync(input).state).toBe('in-sync')
    values.frequencyDiff.value = Number.NaN
    expect(evaluateSync(input).state).toBe('unknown')
    bind('frequencyDiff', 0.02, 'Hz')
    tagsMap.get('grid.U')!.access = 'wo'
    expect(evaluateSync(input).state).toBe('unknown')
    tagsMap.get('relay')!.dataType = 'float32'
    expect(evaluateSync(input).permit).toBe('unknown')
  })
})
