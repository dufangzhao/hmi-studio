import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, isUnreliable, fitSymbol } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { booleanValue, oneOf, text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const batteryKinds = ['cell', 'stack', 'dc-source'] as const

/**
 * 蓄电池 / 直流电源（GB/T 4728.6 长细正极 + 短粗负极，或直流稳压圆源）。
 * 拓扑安全规则与 power-source 保持一致：未绑定 active 且拓扑已知时默认带电，质量异常显示未知 `?`。
 */
export default function BatteryDc({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const label = text(props, 'label', 'DC24V')
  const voltageLevel = text(props, 'voltageLevel')
  const batteryKind = oneOf(props, 'batteryKind', batteryKinds, 'stack')
  const showLabel = booleanValue(props, 'showLabel', true)
  const labelPosition = oneOf(props, 'labelPosition', labelPositions, 'left')

  const bound = Object.hasOwn(values, 'active')
  const unknown = topology.state === 'unknown' || (bound && isUnreliable(values.active))
  const active = unknown ? undefined : !bound || values.active?.value === true
  const state = active === undefined ? 'unknown' : active ? 'energized' : 'deenergized'
  const color = colorOf(state)
  const dash = dashOf(state)

  const { w, h, cx, transform, y } = fitSymbol(width, height, defaultSize, 32, 24)
  const leadStart = y(batteryKind === 'dc-source' ? 38 : 39)

  return (
    <div
      className="hmi-widget hmi-battery-dc"
      title={voltageLevel || label}
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-battery-kind={batteryKind}
      data-state={state}
    >
      <svg
        className="hmi-transformer-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label || '直流电源'} ${active === undefined ? '未知' : active ? '带电' : '失电'}`}
      >
        <line data-lead="out" x1={cx} y1={leadStart} x2={cx} y2={h} stroke={color} strokeWidth={2.4} strokeDasharray={dash} />

        <g transform={transform}>
          {batteryKind === 'dc-source' ? (
            <>
              <circle
                cx={32} cy={24} r={14}
                fill={active === true ? 'color-mix(in srgb, var(--hmi-energized) 10%, transparent)' : 'none'}
                stroke={color} strokeWidth={2.4} strokeDasharray={dash}
              />
              <line x1={23} y1={21} x2={41} y2={21} stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={dash} />
              <line x1={23} y1={27} x2={27} y2={27} stroke={color} strokeWidth={2} strokeLinecap="round" />
              <line x1={30} y1={27} x2={34} y2={27} stroke={color} strokeWidth={2} strokeLinecap="round" />
              <line x1={37} y1={27} x2={41} y2={27} stroke={color} strokeWidth={2} strokeLinecap="round" />
            </>
          ) : batteryKind === 'cell' ? (
            <g stroke={color} strokeLinecap="round" strokeDasharray={dash}>
              <line x1={18} y1={21} x2={46} y2={21} strokeWidth={2.2} />
              <line x1={25} y1={31} x2={39} y2={31} strokeWidth={3.6} />
              <line x1={32} y1={31} x2={32} y2={39} strokeWidth={2.2} />
              <text x={49} y={18} fill={color} stroke="none" fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}>+</text>
            </g>
          ) : (
            <g stroke={color} strokeLinecap="round" strokeDasharray={dash}>
              <line x1={18} y1={14} x2={46} y2={14} strokeWidth={2} />
              <line x1={25} y1={21} x2={39} y2={21} strokeWidth={3.4} />
              <line x1={18} y1={28} x2={46} y2={28} strokeWidth={2} />
              <line x1={25} y1={35} x2={39} y2={35} strokeWidth={3.4} />
              <line x1={32} y1={35} x2={32} y2={39} strokeWidth={2.2} />
              <text x={49} y={13} fill={color} stroke="none" fontFamily="var(--hmi-font-mono)" fontSize={10} fontWeight={700}>+</text>
            </g>
          )}

          {active === undefined && (
            <g>
              <circle cx={48} cy={11} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
              <text
                x={48} y={11} textAnchor="middle" dominantBaseline="central"
                fill="var(--hmi-unknown)" fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
              >?</text>
            </g>
          )}
        </g>
      </svg>

      {showLabel && label && (
        <span className="hmi-symbol-label" data-position={labelPosition} data-label-key="label" style={labelStyle(props, 'label')}>
          {label}
        </span>
      )}
    </div>
  )
}
