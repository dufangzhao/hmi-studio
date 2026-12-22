import { screenTarget } from '../../core/screenTarget'
import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { colorOf, dashOf } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const

export default function VfdConverter({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label', 'INU1')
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

  const strokeColor = isFault
    ? 'var(--hmi-alarm-high)'
    : hasUnknown
      ? 'var(--hmi-unknown)'
      : isRunning
        ? 'var(--hmi-good)'
        : colorOf(topology.state)
  const dash = hasUnknown ? '4 3' : dashOf(topology.state)

  const w = width > 0 ? width : 72
  const h = height > 0 ? height : 76
  const cx = w / 2
  const boxX = 8
  const boxY = 12
  const boxW = Math.max(24, w - 16)
  const boxH = Math.max(24, h - 24)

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

  return (
    <div
      className="hmi-widget hmi-transformer"
      data-edit={mode === 'edit' ? 'true' : undefined}
      style={interactive ? { cursor: 'pointer' } : undefined}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      onClick={interactive ? handleClick : undefined}
      onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick() } } : undefined}
    >
      <svg className="hmi-transformer-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${label} 变频器`}>
        <line x1={cx} y1={0} x2={cx} y2={boxY} stroke={colorOf(topology.ports.top ?? topology.state)} strokeWidth={2.2} />
        <line x1={cx} y1={boxY + boxH} x2={cx} y2={h} stroke={colorOf(topology.ports.bottom ?? topology.state)} strokeWidth={2.2} />
        <rect
          x={boxX} y={boxY} width={boxW} height={boxH} rx={4}
          fill="var(--hmi-surface)" stroke={strokeColor} strokeWidth={2.2} strokeDasharray={dash}
        />
        <line x1={boxX + 4} y1={boxY + boxH - 4} x2={boxX + boxW - 4} y2={boxY + 4} stroke={strokeColor} strokeWidth={1.6} />
        <text x={boxX + boxW * 0.28} y={boxY + boxH * 0.34} textAnchor="middle" dominantBaseline="central" fill={strokeColor} fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}>~</text>
        <text x={boxX + boxW * 0.72} y={boxY + boxH * 0.7} textAnchor="middle" dominantBaseline="central" fill={strokeColor} fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}>=</text>
      </svg>
      {showFrequency && freq !== undefined && (
        <span className="hmi-symbol-caption">{formatTagValue(freq, { decimals: 1 })} Hz</span>
      )}
      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
