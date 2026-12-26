import { screenTarget } from '../../core/screenTarget'
import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const converterModes = ['vfd', 'ac-dc', 'dc-ac', 'dc-dc'] as const
const isolationModes = ['legacy', 'conditional', 'terminal'] as const

const CONVERTER_SYMBOLS: Readonly<Record<(typeof converterModes)[number], readonly [string, string]>> = {
  vfd: ['~', '='],
  'ac-dc': ['~', '='],
  'dc-ac': ['=', '~'],
  'dc-dc': ['=', '='],
}

function formatMetric(sample: TagRuntimeValue | undefined, unit: string): string {
  if (!sample || !isQualityReliable(sample.quality) || sample.value === null || sample.value === undefined) {
    return `— ${unit}`
  }
  return `${formatTagValue(sample, { decimals: 1 })} ${unit}`
}

export default function VfdConverter({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label', 'INU1')
  const converterMode = oneOf(props, 'converterMode', converterModes, 'vfd')
  const bidirectional = booleanValue(props, 'bidirectional', false)
  const isolationMode = oneOf(props, 'isolationMode', isolationModes, 'legacy')
  const showMetrics = booleanValue(props, 'showMetrics', false)
  const showFrequency = booleanValue(props, 'showFrequency', true)
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'right')
  const clickAction = oneOf(props, 'clickAction', ['none', 'open-popup', 'navigate'] as const, 'none')
  const targetPopup = screenTarget(props.targetPopup)
  const targetScreen = screenTarget(props.targetScreen)

  const running = values.running
  const fault = values.fault
  const freq = values.frequency
  const isFault = fault !== undefined && isQualityReliable(fault.quality) && fault.value === true
  const isRunning = running !== undefined && isQualityReliable(running.quality) && running.value === true
  const hasUnknown = (Object.hasOwn(values, 'running') &&
    (!running || !isQualityReliable(running.quality) || typeof running.value !== 'boolean')) ||
    (Object.hasOwn(values, 'fault') &&
    (!fault || !isQualityReliable(fault.quality) || typeof fault.value !== 'boolean'))

  const topState = topology.ports.top ?? topology.state
  const bottomState = topology.ports.bottom ?? topology.state
  const strokeColor = isFault
    ? 'var(--hmi-alarm-high)'
    : hasUnknown
      ? 'var(--hmi-unknown)'
      : isRunning
        ? 'var(--hmi-good)'
        : colorOf(topology.state)
  const dash = hasUnknown ? '4 3' : dashOf(topology.state)
  const [topSym, bottomSym] = CONVERTER_SYMBOLS[converterMode]

  const w = width > 0 ? width : defaultSize.width
  const h = height > 0 ? height : defaultSize.height
  const cx = w / 2
  const boxX = Math.min(6, w / 8)
  const boxY = Math.min(8, h / 6)
  const boxW = w - boxX * 2
  const boxH = h - boxY * 2

  const interactive = mode === 'run' && clickAction !== 'none' &&
    Boolean(clickAction === 'open-popup' ? (targetPopup || targetScreen) : targetScreen)

  function handleClick() {
    if (!interactive) return
    if (clickAction === 'open-popup') {
      const id = targetPopup || targetScreen
      if (id) window.dispatchEvent(new CustomEvent('hmi:open-popup', { detail: { screenId: id } }))
    } else if (clickAction === 'navigate' && targetScreen) {
      window.dispatchEvent(new CustomEvent('hmi:navigate', { detail: { screenId: targetScreen } }))
    }
  }

  const metricItems: { key: string; text: string }[] = []
  if (showMetrics) {
    if (Object.hasOwn(values, 'voltage')) metricItems.push({ key: 'voltage', text: formatMetric(values.voltage, 'V') })
    if (Object.hasOwn(values, 'current')) metricItems.push({ key: 'current', text: formatMetric(values.current, 'A') })
    if (Object.hasOwn(values, 'power')) metricItems.push({ key: 'power', text: formatMetric(values.power, 'kW') })
    if (Object.hasOwn(values, 'frequency')) metricItems.push({ key: 'frequency', text: formatMetric(values.frequency, 'Hz') })
  }

  return (
    <div
      className="hmi-widget hmi-transformer hmi-vfd"
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-converter-mode={converterMode}
      data-isolation-mode={isolationMode}
      data-bidirectional={bidirectional ? 'true' : undefined}
      data-fault={isFault ? 'true' : undefined}
      data-port-top={topState}
      data-port-bottom={bottomState}
      style={interactive ? { cursor: 'pointer' } : undefined}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={interactive ? handleClick : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick() } } : undefined}
    >
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${label} 变流器`}>
        <line
          data-lead="top" x1={cx} y1={0} x2={cx} y2={boxY}
          stroke={colorOf(topState)} strokeDasharray={dashOf(topState)} strokeWidth={2.2}
        />
        <line
          data-lead="bottom" x1={cx} y1={boxY + boxH} x2={cx} y2={h}
          stroke={colorOf(bottomState)} strokeDasharray={dashOf(bottomState)} strokeWidth={2.2}
        />
        <rect
          x={boxX} y={boxY} width={boxW} height={boxH} rx={4}
          fill="var(--hmi-surface)" stroke={strokeColor} strokeWidth={2.2} strokeDasharray={dash}
        />
        <line x1={boxX + 4} y1={boxY + boxH - 4} x2={boxX + boxW - 4} y2={boxY + 4} stroke={strokeColor} strokeWidth={1.6} />
        <text
          data-symbol="top" x={boxX + boxW * 0.28} y={boxY + boxH * 0.32} textAnchor="middle" dominantBaseline="central"
          fill={strokeColor} fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}
        >{topSym}</text>
        <text
          data-symbol="bottom" x={boxX + boxW * 0.72} y={boxY + boxH * 0.68} textAnchor="middle" dominantBaseline="central"
          fill={strokeColor} fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}
        >{bottomSym}</text>
        {bidirectional && (
          <text
            data-symbol="bidirectional" x={boxX + boxW * 0.76} y={boxY + boxH * 0.24} textAnchor="middle" dominantBaseline="central"
            fill="var(--hmi-text-muted)" fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
          >⇄</text>
        )}
      </svg>
      {isFault && <span className="hmi-symbol-badge" data-tone="alarm">故障</span>}
      {metricItems.length > 0 ? (
        <span className="hmi-symbol-caption hmi-vfd-metrics tabular-nums">
          {metricItems.map((item) => item.text).join(' · ')}
        </span>
      ) : (
        showFrequency && freq !== undefined && (
          <span className="hmi-symbol-caption">{formatTagValue(freq, { decimals: 1 })} Hz</span>
        )
      )}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
