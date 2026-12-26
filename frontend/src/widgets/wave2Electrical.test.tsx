import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { NodeTopologyState, TagRuntimeValue, WidgetRenderProps } from '../contracts'
import { getWidgetManifest } from '../core/widgetRegistry'
import ContactorKm from './contactor-km'
import Fuse from './fuse'
import InstrumentTransformer from './instrument-transformer'
import StatusBadge from './status-badge'
import TelemetryCard from './telemetry-card'
import TorqueSensor from './torque-sensor'
import VfdConverter from './vfd-converter'

function val(
  id: string,
  value: TagRuntimeValue['value'],
  quality: TagRuntimeValue['quality'] = 'good',
): TagRuntimeValue {
  return { id, value, quality, tsMs: 1_700_000_000_000 }
}

function makeProps(overrides: Partial<WidgetRenderProps> = {}): WidgetRenderProps {
  const topology: NodeTopologyState = { state: 'energized', ports: { top: 'energized', bottom: 'energized' } }
  return {
    nodeId: 'n-test',
    props: {},
    values: {},
    topology,
    width: 120,
    height: 84,
    mode: 'run',
    selected: false,
    onOpenFaceplate: () => {},
    ...overrides,
  }
}

describe('Wave 2 primary electrical & instrumentation widgets', () => {
  it('vfd-converter supports ac-dc, dc-ac, dc-dc, bidirectional, port lead colors, fault badge and metrics', () => {
    const acDc = renderToStaticMarkup(
      <VfdConverter
        {...makeProps({
          props: {
            label: '1UC',
            converterMode: 'ac-dc',
            bidirectional: true,
            isolationMode: 'conditional',
            showMetrics: true,
          },
          topology: { state: 'energized', ports: { top: 'energized', bottom: 'deenergized' } },
          values: {
            running: val('1UC.Run', true),
            fault: val('1UC.Fault', true),
            voltage: val('1UC.Udc', 750.2),
            current: val('1UC.Idc', 120.5),
            power: val('1UC.P', 90.4),
          },
        })}
      />,
    )
    expect(acDc).toContain('data-converter-mode="ac-dc"')
    expect(acDc).toContain('data-isolation-mode="conditional"')
    expect(acDc).toContain('data-bidirectional="true"')
    expect(acDc).toContain('⇄')
    expect(acDc).toContain('data-symbol="top"')
    expect(acDc).toContain('>~</text>')
    expect(acDc).toContain('>=</text>')
    expect(acDc).toContain('data-lead="top"')
    expect(acDc).toContain('stroke="var(--hmi-energized)"')
    expect(acDc).toContain('data-lead="bottom"')
    expect(acDc).toContain('stroke="var(--hmi-deenergized)"')
    expect(acDc).toContain('故障')
    expect(acDc).toContain('750.2 V')
    expect(acDc).toContain('120.5 A')
    expect(acDc).toContain('90.4 kW')

    const dcAc = renderToStaticMarkup(
      <VfdConverter
        {...makeProps({
          props: { label: 'CDM1', converterMode: 'dc-ac' },
        })}
      />,
    )
    expect(dcAc).toMatch(/data-symbol="top"[^>]*>=</)
    expect(dcAc).toMatch(/data-symbol="bottom"[^>]*>~</)
  })

  it('fuse preserves monitored unknown state and renders passive unbound cleanly without ? or 状态未知', () => {
    const monitoredUnbound = renderToStaticMarkup(
      <Fuse {...makeProps({ props: { label: '1FU', monitoringMode: 'monitored' } })} />,
    )
    expect(monitoredUnbound).toContain('data-state="unknown"')
    expect(monitoredUnbound).toContain('状态未知')
    expect(monitoredUnbound).toContain('>?</text>')

    const passiveUnbound = renderToStaticMarkup(
      <Fuse
        {...makeProps({
          props: { label: '2FU', monitoringMode: 'passive' },
          topology: { state: 'energized', ports: { top: 'energized', bottom: 'energized' } },
        })}
      />,
    )
    expect(passiveUnbound).toContain('data-state="passive"')
    expect(passiveUnbound).toContain('data-monitoring="passive"')
    expect(passiveUnbound).toContain('无监测')
    expect(passiveUnbound).not.toContain('状态未知')
    expect(passiveUnbound).not.toContain('>?</text>')
  })

  it('contactor-km renders short-circuit roleHint and highlights conflict alarm in red', () => {
    const shortCircuit = renderToStaticMarkup(
      <ContactorKm
        {...makeProps({
          props: { label: '3D.2KM', roleHint: 'short-circuit' },
          tagBindings: { status: '3D.2KM.St', conflict: '3D.2KM.Conflict' },
          values: { status: val('3D.2KM.St', false), conflict: val('3D.2KM.Conflict', false) },
        })}
      />,
    )
    expect(shortCircuit).toContain('data-role-hint="short-circuit"')
    expect(shortCircuit).toContain('短路')
    expect(shortCircuit).not.toContain('互斥冲突')

    const conflicting = renderToStaticMarkup(
      <ContactorKm
        {...makeProps({
          props: { label: '3D.2KM', roleHint: 'short-circuit' },
          tagBindings: { status: '3D.2KM.St', conflict: '3D.2KM.Conflict' },
          values: { status: val('3D.2KM.St', true), conflict: val('3D.2KM.Conflict', true) },
        })}
      />,
    )
    expect(conflicting).toContain('data-conflict="true"')
    expect(conflicting).toContain('互斥冲突')
    expect(conflicting).toContain('stroke="var(--hmi-alarm-high)"')

    // P0-1: Both contactors closed triggers conflict even without conflict tag set, and bad peer -> 互锁未知
    const peerConflict = renderToStaticMarkup(
      <ContactorKm
        {...makeProps({
          props: { label: '3D.1KM' },
          tagBindings: { status: 'KM1.St', conflictPeer: 'KM2.St', conflict: 'KM.Conf' },
          values: { status: val('KM1.St', true), conflictPeer: val('KM2.St', true), conflict: val('KM.Conf', false) },
        })}
      />,
    )
    expect(peerConflict).toContain('data-conflict="true"')
    expect(peerConflict).toContain('互斥冲突')

    const unknownInterlock = renderToStaticMarkup(
      <ContactorKm
        {...makeProps({
          props: { label: '3D.1KM' },
          tagBindings: { status: 'KM1.St', conflictPeer: 'KM2.St', conflict: 'KM.Conf' },
          values: { status: val('KM1.St', false), conflictPeer: val('KM2.St', false, 'bad'), conflict: val('KM.Conf', false) },
        })}
      />,
    )
    expect(unknownInterlock).toContain('data-interlock-unknown="true"')
    expect(unknownInterlock).toContain('互锁未知')

    const unknownBadge = renderToStaticMarkup(
      <StatusBadge
        {...makeProps({
          props: { onText: '冲突!', offText: '互锁正常', unknownText: '互锁状态未知' },
          tagBindings: { state: 'KM.Conf' },
          values: { state: val('KM.Conf', null, 'uncertain') },
        })}
      />,
    )
    expect(unknownBadge).toContain('互锁状态未知')
    expect(unknownBadge).not.toContain('互锁正常')
  })

  it('instrument-transformer displays shorted, measuring, conflict, unconfirmed, unknown and rangeLabel pills', () => {
    const shorted = renderToStaticMarkup(
      <InstrumentTransformer
        {...makeProps({
          props: { label: 'CT1', showStatusBadge: true, rangeLabel: '1500V' },
          values: { shorted: val('CT1.Short', true), measuring: val('CT1.Meas', false), rangeActive: val('CT1.R', true) },
        })}
      />,
    )
    expect(shorted).toContain('二次短接')
    expect(shorted).toContain('1500V')
    expect(shorted).not.toContain('短接冲突')

    const measuring = renderToStaticMarkup(
      <InstrumentTransformer
        {...makeProps({
          props: { label: 'CT1', showStatusBadge: true },
          values: { shorted: val('CT1.Short', false), measuring: val('CT1.Meas', true) },
        })}
      />,
    )
    expect(measuring).toContain('测量')
    expect(measuring).not.toContain('二次短接')

    const conflict = renderToStaticMarkup(
      <InstrumentTransformer
        {...makeProps({
          props: { label: 'CT1', showStatusBadge: true },
          values: { shorted: val('CT1.Short', true), measuring: val('CT1.Meas', true) },
        })}
      />,
    )
    expect(conflict).toContain('短接冲突')
    expect(conflict).toContain('stroke="var(--hmi-alarm-high)"')

    // P1-5: When both shorted & measuring are bound, shorted=false with measuring=false/bad/uncertain/null MUST NOT show '测量'
    const unconfirmed = renderToStaticMarkup(
      <InstrumentTransformer
        {...makeProps({
          props: { label: 'CT1', showStatusBadge: true },
          tagBindings: { shorted: 'CT1.Short', measuring: 'CT1.Meas' },
          values: { shorted: val('CT1.Short', false), measuring: val('CT1.Meas', false) },
        })}
      />,
    )
    expect(unconfirmed).toContain('未确认')
    expect(unconfirmed).not.toContain('>测量<')

    for (const badMeasuring of [val('CT1.Meas', true, 'bad'), val('CT1.Meas', true, 'uncertain'), val('CT1.Meas', null)]) {
      const unk = renderToStaticMarkup(
        <InstrumentTransformer
          {...makeProps({
            props: { label: 'CT1', showStatusBadge: true },
            tagBindings: { shorted: 'CT1.Short', measuring: 'CT1.Meas' },
            values: { shorted: val('CT1.Short', false), measuring: badMeasuring },
          })}
        />,
      )
      expect(unk).toContain('状态未知')
      expect(unk).not.toContain('>测量<')
    }
  })

  it('telemetry-card enforces 5-state gating (active/inactive/unknown/conflict) and disables clicks on masked rows', () => {
    const rows = [
      { key: 'row1', label: '直流电压', unit: 'V', decimals: 1 },
      { key: 'row2', label: '直流电流', unit: 'A', decimals: 1 },
    ]
    const active = renderToStaticMarkup(
      <TelemetryCard
        {...makeProps({
          props: { title: '功率分析仪 PA1', rows },
          tagBindings: { activeGate: 'PA1.Active', exclusivePeer: 'PA1.Peer', conflict: 'PA1.Conflict', row1: 'PA1.U', row2: 'PA1.I' },
          values: {
            activeGate: val('PA1.Active', true),
            exclusivePeer: val('PA1.Peer', false),
            conflict: val('PA1.Conflict', false),
            row1: val('PA1.U', 1500.5),
            row2: val('PA1.I', 320.2),
          },
        })}
      />,
    )
    expect(active).toContain('当前切入')
    expect(active).toContain('1500.5')
    expect(active).toContain('data-clickable="true"')

    const inactive = renderToStaticMarkup(
      <TelemetryCard
        {...makeProps({
          props: { title: '功率分析仪 PA1', rows, inactiveText: '未切入' },
          tagBindings: { activeGate: 'PA1.Active', exclusivePeer: 'PA1.Peer', conflict: 'PA1.Conflict', row1: 'PA1.U', row2: 'PA1.I' },
          values: {
            activeGate: val('PA1.Active', false),
            exclusivePeer: val('PA1.Peer', true),
            conflict: val('PA1.Conflict', false),
            row1: val('PA1.U', 1500.5),
            row2: val('PA1.I', 320.2),
          },
        })}
      />,
    )
    expect(inactive).toContain('未切入')
    expect(inactive).toContain('data-gate="inactive"')
    expect(inactive).toContain('data-clickable="false"')
    expect(inactive).not.toContain('1500.5')

    // Unreliable gate or conflict -> unknown & masked, never displays reading
    for (const badValues of [
      { activeGate: val('PA1.Active', true, 'bad'), conflict: val('PA1.Conflict', false) },
      { activeGate: val('PA1.Active', null), conflict: val('PA1.Conflict', false) },
      { activeGate: val('PA1.Active', true), conflict: val('PA1.Conflict', false, 'bad') },
      { activeGate: val('PA1.Active', true), conflict: val('PA1.Conflict', false, 'uncertain') },
      { activeGate: val('PA1.Active', true), conflict: val('PA1.Conflict', null) },
    ]) {
      const unk = renderToStaticMarkup(
        <TelemetryCard
          {...makeProps({
            props: { title: '功率分析仪 PA1', rows, inactiveText: '未切入' },
            tagBindings: { activeGate: 'PA1.Active', conflict: 'PA1.Conflict', row1: 'PA1.U', row2: 'PA1.I' },
            values: { ...badValues, row1: val('PA1.U', 1500.5), row2: val('PA1.I', 320.2) },
          })}
        />,
      )
      expect(unk).toContain('状态未知')
      expect(unk).toContain('data-gate="unknown"')
      expect(unk).toContain('data-clickable="false"')
      expect(unk).not.toContain('1500.5')
      expect(unk).toContain('—')
    }

    // Both activeGate and exclusivePeer true -> conflict even when conflict tag is false!
    const bothTrueConflict = renderToStaticMarkup(
      <TelemetryCard
        {...makeProps({
          props: { title: '功率分析仪 PA1', rows, conflictText: '通道冲突' },
          tagBindings: { activeGate: 'PA1.Active', exclusivePeer: 'PA1.Peer', conflict: 'PA1.Conflict', row1: 'PA1.U', row2: 'PA1.I' },
          values: {
            activeGate: val('PA1.Active', true),
            exclusivePeer: val('PA1.Peer', true),
            conflict: val('PA1.Conflict', false),
            row1: val('PA1.U', 1500.5),
            row2: val('PA1.I', 320.2),
          },
        })}
      />,
    )
    expect(bothTrueConflict).toContain('通道冲突')
    expect(bothTrueConflict).toContain('data-gate="conflict"')
    expect(bothTrueConflict).toContain('data-clickable="false"')
    expect(bothTrueConflict).not.toContain('1500.5')

    const conflict = renderToStaticMarkup(
      <TelemetryCard
        {...makeProps({
          props: { title: '功率分析仪 PA1', rows, conflictText: '通道冲突' },
          tagBindings: { activeGate: 'PA1.Active', conflict: 'PA1.Conflict', row1: 'PA1.U', row2: 'PA1.I' },
          values: {
            activeGate: val('PA1.Active', true),
            conflict: val('PA1.Conflict', true),
            row1: val('PA1.U', 1500.5),
            row2: val('PA1.I', 320.2),
          },
        })}
      />,
    )
    expect(conflict).toContain('通道冲突')
    expect(conflict).toContain('data-gate="conflict"')
    expect(conflict).not.toContain('1500.5')
    expect(conflict).not.toContain('320.2')
  })

  it('keeps the shaft and bad quality indication when the diagram hides the sensor readings', () => {
    const diagram = renderToStaticMarkup(
      <TorqueSensor {...makeProps({
        props: { showMetrics: false, showLabel: false },
        tagBindings: { torque: 'T40B.T', speed: 'T40B.N' },
        values: { torque: val('T40B.T', 123, 'bad'), speed: val('T40B.N', 1480) },
      })} />,
    )
    expect(diagram).toContain('data-shaft="left"')
    expect(diagram).toContain('data-shaft="right"')
    expect(diagram).toContain('T/n')
    expect(diagram).toContain('data-quality="unknown"')
    expect(diagram).not.toContain('hmi-torque-sensor__metrics')
    expect(diagram).not.toContain('1480')
  })

  it('torque-sensor renders live torque, speed and power, handles bad quality and declares non-electrical ports', () => {
    const manifest = getWidgetManifest('torque-sensor')!
    expect(manifest.ports).toEqual([
      { id: 'left', side: 'left', offset: 0.5, electrical: false },
      { id: 'right', side: 'right', offset: 0.5, electrical: false },
    ])
    expect(manifest.topology).toEqual({ role: 'none' })

    const live = renderToStaticMarkup(
      <TorqueSensor
        {...makeProps({
          props: { label: 'T40B', rating: '50kN·m', showPower: true },
          tagBindings: { torque: 'T40B.T', speed: 'T40B.N', mechPower: 'T40B.P' },
          values: {
            torque: val('T40B.T', 1245.6),
            speed: val('T40B.N', 1480),
            mechPower: val('T40B.P', 193.1),
          },
        })}
      />,
    )
    expect(live).toContain('T40B · 50kN·m')
    expect(live).toContain('1245.6')
    expect(live).toContain('N·m')
    expect(live).toContain('1480')
    expect(live).toContain('r/min')
    expect(live).toContain('193.1')
    expect(live).toContain('kW')
    expect(live).toContain('data-quality="good"')

    const bad = renderToStaticMarkup(
      <TorqueSensor
        {...makeProps({
          props: { label: 'T40B', showPower: false },
          tagBindings: { torque: 'T40B.T', speed: 'T40B.N' },
          values: {
            torque: val('T40B.T', 999, 'bad'),
            speed: val('T40B.N', 1480, 'good'),
          },
        })}
      />,
    )
    expect(bad).toContain('data-quality="unknown"')
    expect(bad).not.toContain('999')
    expect(bad).toContain('—')
    expect(bad).toContain('1480')
    expect(bad).not.toContain('data-slot="mechPower"')
  })
})
