import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NodeTopologyState, TagRuntimeValue, WidgetRenderProps } from '../contracts'
import BatteryDc from './battery-dc'
import BreakerQf from './breaker-qf'
import Capacitor from './capacitor'
import ConnectorPlug from './connector-plug'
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

describe('GB/T 4728 / IEC 60617 switch symbol standards', () => {
  it('renders frameless IEC switches by default with wide open gap and optional outer circle', () => {
    const qfOpen = renderToStaticMarkup(
      <BreakerQf
        {...propsFor({
          props: { label: '1QF', drawout: true },
          values: { status: val('qf.st', false) },
        })}
      />,
    )
    expect(qfOpen).toContain('data-symbol-style="iec"')
    expect(qfOpen).toContain('data-contact-type="no"')
    expect(qfOpen).not.toContain('hmi-switch-ring')
    expect(qfOpen).toContain('data-blade="true" d="M28 50 L14 29"')
    expect(qfOpen).toContain('data-drawout="true"')

    const qfCircled = renderToStaticMarkup(
      <BreakerQf
        {...propsFor({
          props: { label: '1QF', symbolStyle: 'circled' },
          values: { status: val('qf.st', false) },
        })}
      />,
    )
    expect(qfCircled).toContain('hmi-switch-ring')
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

  it('renders connector-plug, ground-pe (including star-short), reactor, capacitor, resistor, diode-rectifier, and battery-dc', () => {
    for (const plugKind of ['chevron-down', 'chevron-up', 'plug-socket', 'circle-slash'] as const) {
      const html = renderToStaticMarkup(<ConnectorPlug {...propsFor({ props: { label: 'L1', plugKind }, width: 44, height: 56 })} />)
      expect(html).toContain(`data-plug-kind="${plugKind}"`)
    }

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
