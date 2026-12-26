import { describe, expect, it } from 'vitest'
import { computePortLeads, portLeadHostBindings } from './portLeads'

describe('port lead thickness & mechanical shaft matching', () => {
  it('matches motor top cable (2.2px) and bottom mechanical shaft (4px solid neutral/custom)', () => {
    const leads = computePortLeads([
      { portId: 'top', kind: 'cable' },
      { portId: 'bottom', kind: 'mechanical' },
    ], 'motor')

    expect(leads.top).toEqual({ width: 2.2 })
    expect(leads.bottom).toEqual({ width: 4, mechanicalStroke: 'var(--hmi-text-muted)' })

    const host = portLeadHostBindings(leads, 'motor', 88)
    expect(host.attrs).toEqual({
      'data-lead-w-top': 'true',
      'data-lead-w-bottom': 'true',
      'data-lead-m-bottom': 'true',
    })
    expect(host.vars).toEqual({
      '--hmi-lead-w-top': '2.2',
      '--hmi-lead-w-bottom': '4',
      '--hmi-lead-m-bottom': 'var(--hmi-text-muted)',
    })
  })

  it('honors custom color on mechanical edges and uses thickest width when multiple edges share a port', () => {
    const customMech = computePortLeads([
      { portId: 'left', kind: 'mechanical', color: '#0ea5e9' },
    ], 'torque-sensor')
    expect(customMech.left).toEqual({ width: 4, mechanicalStroke: '#0EA5E9' })

    const mixed = computePortLeads([
      { portId: 'bottom', kind: 'signal' },
      { portId: 'bottom', kind: 'bus' },
    ], 'breaker-qf')
    expect(mixed.bottom).toEqual({ width: 4 })

    const mixedMechAndCable = computePortLeads([
      { portId: 'bottom', kind: 'mechanical' },
      { portId: 'bottom', kind: 'cable' },
    ], 'motor')
    expect(mixedMechAndCable.bottom).toEqual({ width: 4 })
  })

  it('compensates stroke width for fixed-viewBox switch and power-source SVGs when resized', () => {
    const leads = computePortLeads([
      { portId: 'top', kind: 'bus' },
      { portId: 'bottom', kind: 'signal' },
    ], 'breaker-qf')
    const stretched = portLeadHostBindings(leads, 'breaker-qf', 112)
    expect(stretched.vars['--hmi-lead-w-top']).toBe('2')
    expect(stretched.vars['--hmi-lead-w-bottom']).toBe('0.75')
  })

  it('synthesizes through-bus width on instrument-transformer from top/bottom ports', () => {
    const leads = computePortLeads([
      { portId: 'top', kind: 'bus' },
      { portId: 'bottom', kind: 'cable' },
    ], 'instrument-transformer')
    expect(leads.through).toEqual({ width: 4 })
  })
})
