import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NodeTopologyState, ScreenNode, TagRuntimeValue, WidgetRenderProps } from '../contracts'
import { portAnchor } from '../canvas/serialization'
import { getWidgetManifest, resolveBusbarPorts, widgetDefaults } from '../core/widgetRegistry'
import BatteryDc from './battery-dc'
import BreakerQf from './breaker-qf'
import CableTerminal from './cable-terminal'
import Capacitor from './capacitor'
import ContactorKm from './contactor-km'
import DiodeRectifier from './diode-rectifier'
import DisconnectorQs from './disconnector-qs'
import GroundPe from './ground-pe'
import InstrumentTransformer from './instrument-transformer'
import LoadSwitchQl from './load-switch-ql'
import Reactor from './reactor'
import RelayContact from './relay-contact'
import Resistor from './resistor'
import ThermalRelay from './thermal-relay'
import Transformer2W from './transformer-2w'
import Transformer3W from './transformer-3w'

function val(id: string, value: TagRuntimeValue['value'], quality: TagRuntimeValue['quality'] = 'good'): TagRuntimeValue {
  return { id, value, quality, tsMs: 1_700_000_000_000 }
}

function propsFor(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  const topology: NodeTopologyState = { state: 'energized', ports: { top: 'energized', bottom: 'energized', out: 'energized' } }
  return {
    nodeId: 'n-sym',
    props: {},
    values: {},
    topology,
    width: 56,
    height: 72,
    mode: 'run',
    selected: false,
    onOpenFaceplate: () => {},
    ...overrides,
  }
}

describe('cable-terminal', () => {
  const manifest = getWidgetManifest('cable-terminal')!
  function ports(props: ScreenNode['props']) {
    return resolveBusbarPorts({
      id: 't', widgetId: manifest.id, x: 0, y: 0, ...manifest.defaultSize, props, tagBindings: {},
    }, manifest, [])
  }

  it('has one centered connection and draws a hollow triangle down to the end of the lead', () => {
    expect(manifest.defaultSize).toEqual({ width: 24, height: 20 })
    expect(widgetDefaults(manifest).triangleWidth).toBe(14)
    expect(ports({})).toEqual([{ id: 'top', side: 'top', offset: 0.5, electrical: true }])
    expect(manifest.tagSlots).toEqual({})
    expect(manifest.rotatable).toBe(true)
    const html = renderToStaticMarkup(<CableTerminal {...propsFor({
      ...manifest.defaultSize, props: widgetDefaults(manifest),
    })} />)
    expect(html).toContain('fill="none" stroke="var(--hmi-energized)"')
    expect(html).toContain('data-lead="top" x1="12" y1="0" x2="12" y2="20"')
    expect(html).toContain('d="M5 8 H19 L12 20 Z"')
    expect(html).not.toContain('data-lead="bottom"')
    expect(html).not.toContain('data-label-key')
  })

  it('connects an upward end only from below and uses the bottom reading', () => {
    const props = { terminalDirection: 'up' }
    expect(ports(props).map(p => p.id)).toEqual(['bottom'])
    const html = renderToStaticMarkup(<CableTerminal {...propsFor({
      ...manifest.defaultSize, props, topology: { state: 'unknown', ports: { bottom: 'energized' } },
    })} />)
    expect(html).toContain('stroke="var(--hmi-energized)"')
    expect(html).not.toContain('data-lead="top"')
    expect(html).toContain('data-lead="bottom" x1="12" y1="20" x2="12" y2="0"')
    expect(html).toContain('d="M5 12 H19 L12 0 Z"')
  })

  it.each(['up', 'down'])('connects at the %s triangle tip without a second lead', (terminalDirection) => {
    const props = { terminalMode: 'through', terminalDirection }
    const active = ports(props)
    expect(active.map(p => p.id)).toEqual(['top', 'bottom'])
    const tip = active.find(p => p.id === (terminalDirection === 'up' ? 'top' : 'bottom'))!
    for (const mode of ['edit', 'run'] as const) {
      for (const size of [manifest.defaultSize, { width: 44, height: 46 }, { width: 33, height: 71 }]) {
        const anchor = portAnchor({ ...size, x: 0, y: 0 }, tip)!
        const draw = (terminalMode: string) => renderToStaticMarkup(
          <CableTerminal {...propsFor({ ...size, mode, props: { ...props, terminalMode } })} />,
        )
        const html = draw('through')
        expect(html.match(/<line /g)).toHaveLength(1)
        expect(html).toContain(`x2="${anchor.x}" y2="${anchor.y}"`)
        expect(html).toContain(`L${anchor.x} ${anchor.y} Z"`)
        expect(html.match(/<path [^>]+>/)?.[0]).toBe(draw('end').match(/<path [^>]+>/)?.[0])
      }
    }
  })

  it('aligns L1 and the two cooling feeders at the bottom of the existing 44×46 boxes', () => {
    const draw = (props: Record<string, unknown>) => renderToStaticMarkup(
      <CableTerminal {...propsFor({ width: 44, height: 46, props })} />,
    )
    const through = draw({ terminalMode: 'through', label: 'L1' })
    expect(through).toContain('d="M15 34 H29 L22 46 Z"')
    expect(through).toContain('data-lead="top" x1="22" y1="0" x2="22" y2="46"')
    expect(through).toContain('top:40px')
    expect(draw({ terminalMode: 'end' })).toContain('d="M15 34 H29 L22 46 Z"')
    expect(draw({ terminalMode: 'through', triangleWidth: 21 })).toContain('d="M11.5 28 H32.5 L22 46 Z"')
  })

  it('extends the lead without stretching the triangle and follows the port state', () => {
    const html = renderToStaticMarkup(<CableTerminal {...propsFor({
      mode: 'edit', width: 32, height: 76, props: { label: 'L101' },
      topology: { state: 'energized', ports: { top: 'deenergized' } },
    })} />)
    expect(html).toContain('stroke="var(--hmi-deenergized)"')
    expect(html).toContain('d="M9 64 H23 L16 76 Z"')
    expect(html).toContain('data-position="right" data-label-key="label"')
    expect(html).toContain('>L101</span>')
    const unknown = renderToStaticMarkup(<CableTerminal {...propsFor({
      props: { label: 'L101', showLabel: false }, topology: { state: 'unknown', ports: {} },
    })} />)
    expect(unknown).toContain('stroke="var(--hmi-unknown)" stroke-dasharray="4 3"')
    expect(unknown).not.toContain('<span')
  })
})

describe('GB/T 4728 / IEC 60617 switch symbol standards', () => {
  it.each([
    ['breaker-qf', BreakerQf],
    ['disconnector-qs', DisconnectorQs],
    ['contactor-km', ContactorKm],
    ['load-switch-ql', LoadSwitchQl],
  ] as const)('%s defaults to an outer ring and honors an explicit frameless style', (id, Switch) => {
    const defaults = widgetDefaults(getWidgetManifest(id)!)
    expect(defaults.symbolStyle).toBe('circled')
    const auto = renderToStaticMarkup(<Switch {...propsFor()} />)
    expect(auto).toContain('data-symbol-style="circled"')
    expect(auto).toContain('class="hmi-switch-ring"')
    const bare = renderToStaticMarkup(<Switch {...propsFor({ props: { ...defaults, symbolStyle: 'iec' } })} />)
    expect(bare).toContain('data-symbol-style="iec"')
    expect(bare).not.toContain('hmi-switch-ring')
  })

  it('keeps the wide open gap and drawout arrows with the default ring', () => {
    const qfOpen = renderToStaticMarkup(
      <BreakerQf
        {...propsFor({
          props: { label: '1QF', drawout: true },
          values: { status: val('qf.st', false) },
        })}
      />,
    )
    expect(qfOpen).toContain('data-symbol-style="circled"')
    expect(qfOpen).toContain('data-contact-type="no"')
    expect(qfOpen).toContain('hmi-switch-ring')
    expect(qfOpen).toContain('data-blade="true" d="M28 50 L14 29"')
    expect(qfOpen).toContain('data-drawout="true"')
  })

  it('draws contactor semicircle on the LEFT facing the moving blade', () => {
    const km = renderToStaticMarkup(
      <ContactorKm
        {...propsFor({
          props: { label: '1KM' },
          values: { status: val('km.st', false) },
        })}
      />,
    )
    expect(km).toContain('data-static-contact="km" d="M28 18 A4 4 0 0 0 28 26"')
    expect(km).toContain('data-blade="true" d="M28 50 L14 29"')
  })

  it('supports NC (常闭) contact geometry across switches and load-switch-ql', () => {
    const qsNcClosed = renderToStaticMarkup(
      <DisconnectorQs
        {...propsFor({
          props: { label: '1QS', contactType: 'nc' },
          values: { status: val('qs.st', true) },
        })}
      />,
    )
    expect(qsNcClosed).toContain('data-contact-type="nc"')
    expect(qsNcClosed).toContain('data-nc-catch="true"')
    expect(qsNcClosed).toContain('data-blade="true" d="M28 50 L33 20"')

    const qlNcOpen = renderToStaticMarkup(
      <LoadSwitchQl
        {...propsFor({
          props: { label: '1QL', contactType: 'nc' },
          values: { status: val('ql.st', false) },
        })}
      />,
    )
    expect(qlNcOpen).toContain('data-static-contact="ql"')
    expect(qlNcOpen).toContain('data-nc-catch="true"')
    expect(qlNcOpen).toContain('data-blade="true" d="M28 50 L43 29"')
  })
})

describe('Hollow interlocking transformer/PT rings & GB thermal relay', () => {
  it('draws PT, 2W transformer, 3W PT and 3W transformer with hollow fill="none" circles', () => {
    const pt = renderToStaticMarkup(
      <InstrumentTransformer {...propsFor({ props: { label: '1TV', kind: 'pt' }, width: 52, height: 64 })} />,
    )
    expect(pt.match(/<circle[^>]*fill="none"/g)).toHaveLength(2)

    const hall = renderToStaticMarkup(
      <InstrumentTransformer {...propsFor({ props: { label: '2TA', kind: 'hall' }, width: 52, height: 64 })} />,
    )
    expect(hall).toContain('data-kind="hall"')
    expect(hall).toContain('<rect')

    const t2w = renderToStaticMarkup(
      <Transformer2W {...propsFor({ props: { label: 'T1' }, values: { status: val('t1', true) }, width: 96, height: 96 })} />,
    )
    expect(t2w.match(/<circle[^>]*fill="none"/g)).toHaveLength(2)

    const t2wPt = renderToStaticMarkup(
      <Transformer2W {...propsFor({ props: { label: 'PT1', variant: 'pt' }, values: { status: val('pt1', true) }, width: 96, height: 96 })} />,
    )
    expect(t2wPt.match(/<circle[^>]*fill="none"/g)).toHaveLength(3)

    const t3w = renderToStaticMarkup(
      <Transformer3W {...propsFor({ props: { label: 'T3' }, values: { status: val('t3', true) }, width: 112, height: 112 })} />,
    )
    expect(t3w.match(/<circle[^>]*fill="none"/g)).toHaveLength(3)
  })

  it('draws GB/T 4728.7 step waveform for thermal-relay', () => {
    const fr = renderToStaticMarkup(
      <ThermalRelay {...propsFor({ props: { label: 'FR1' }, values: { tripped: val('fr1', false) }, width: 64, height: 64 })} />,
    )
    expect(fr).toContain('data-thermal-element="true"')
    expect(fr).toContain('M32 16 V22 H22 V32 H42 V42 H32 V48')
  })
})

describe('Nine new GB/T 4728 electrical widgets', () => {
  it('renders relay-contact NO/NC and on-delay/off-delay arcs', () => {
    const onDelay = renderToStaticMarkup(
      <RelayContact
        {...propsFor({
          props: { label: 'KT1', contactType: 'nc', delayMode: 'on-delay' },
          values: { status: val('kt1', true) },
        })}
      />,
    )
    expect(onDelay).toContain('data-contact-type="nc"')
    expect(onDelay).toContain('data-delay-arc="on-delay"')
    expect(onDelay).toContain('data-nc-catch="true"')

    const offDelay = renderToStaticMarkup(
      <RelayContact
        {...propsFor({
          props: { label: 'KT2', contactType: 'no', delayMode: 'off-delay' },
          values: { status: val('kt2', false) },
        })}
      />,
    )
    expect(offDelay).toContain('data-delay-arc="off-delay"')
  })

  it('renders ground-pe (including star-short), reactor, capacitor, resistor, diode-rectifier, and battery-dc', () => {
    const star = renderToStaticMarkup(<GroundPe {...propsFor({ props: { label: '短路星点', groundKind: 'star-short' }, width: 56, height: 52 })} />)
    expect(star).toContain('data-star-short="true"')

    const reactor = renderToStaticMarkup(<Reactor {...propsFor({ props: { label: 'L1', ironCore: true } })} />)
    expect(reactor).toContain('data-coil="true"')
    expect(reactor).toContain('data-iron-core="true"')

    const cap = renderToStaticMarkup(<Capacitor {...propsFor({ props: { label: 'C1', capacitorKind: 'bank' } })} />)
    expect(cap).toContain('data-capacitor-kind="bank"')

    const res = renderToStaticMarkup(<Resistor {...propsFor({ props: { label: 'R1', resistorKind: 'braking' } })} />)
    expect(res).toContain('data-resistor-kind="braking"')

    const scr = renderToStaticMarkup(<DiodeRectifier {...propsFor({ props: { label: 'VT1', deviceKind: 'thyristor', direction: 'up' } })} />)
    expect(scr).toContain('data-gate="true"')
    expect(scr).toContain('data-direction="up"')

    const batLive = renderToStaticMarkup(<BatteryDc {...propsFor({ props: { label: 'DC24V', batteryKind: 'stack' }, values: { active: val('bat', true) }, width: 64, height: 56 })} />)
    expect(batLive).toContain('data-state="energized"')

    const batUnknown = renderToStaticMarkup(<BatteryDc {...propsFor({ props: { label: 'DC24V' }, values: { active: val('bat', true, 'bad') }, width: 64, height: 56 })} />)
    expect(batUnknown).toContain('data-state="unknown"')
    expect(batUnknown).toContain('>?</text>')
  })
})
