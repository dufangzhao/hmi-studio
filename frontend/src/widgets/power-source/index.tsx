import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { colorOf, dashOf, fitSymbol, isUnreliable } from '../_shared/electrical'
import { labelStyle } from '../_shared/labelStyle'
import { text } from '../_shared/props'
import { defaultSize } from './manifest.json'
import '../_shared/widgets.css'

const useLabelLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * 电源名称优先放在左侧，空间不足时放到上方。下方引线连接 out 端口。
 * 拓扑未知或已绑定 active 数据不可用时呈现未知态。
 * 拓扑已知且未绑定 active 时，电源默认启用。
 */
export default function PowerSource({ props, values, topology, width, height, mode }: WidgetRenderProps) {
  const { w, h, cx, y, transform } = fitSymbol(width, height, defaultSize, 32, 23)
  const bound = Object.hasOwn(values, 'active')
  const unknown = topology.state === 'unknown' || (bound && isUnreliable(values.active))
  const active = unknown ? undefined : !bound || values.active?.value === true
  const state = active === undefined ? 'unknown' : active ? 'energized' : 'deenergized'
  const color = colorOf(state)
  const label = text(props, 'label', '35kV 电源')
  const voltageLevel = text(props, 'voltageLevel')
  const anchor = useRef<HTMLSpanElement>(null)
  const [above, setAbove] = useState(false)
  useLabelLayoutEffect(() => {
    const target = anchor.current
    if (!target) return
    const root = target.closest('.hmi-x6-surface')
    // 首次绘制前就确定位置，避免先显示半截标签再跳到上方。
    setAbove(target.getBoundingClientRect().left < (root?.getBoundingClientRect().left ?? 0))
    if (typeof IntersectionObserver === 'undefined') return
    // 只观察左侧原位，移动内部标签不会触发反复换边。拖动与缩放后自动重新判断。
    const observer = new IntersectionObserver(([entry]) => {
      setAbove(entry.boundingClientRect.left < (entry.rootBounds?.left ?? 0))
    }, { root, threshold: [0, 1] })
    observer.observe(target)
    return () => observer.disconnect()
  }, [label, width, height])

  return (
    <div
      className="hmi-widget"
      title={voltageLevel || label}
      data-edit={mode === 'edit' ? 'true' : undefined}
    >
      <svg
        className="hmi-switch-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none"
        role="img" aria-hidden="true" focusable="false"
      >
        <line data-lead="out" x1={cx} y1={y(33)} x2={cx} y2={h} stroke={color} strokeWidth={2.5} strokeDasharray={dashOf(state)} />
        <g transform={transform}>
          <circle
            className="hmi-power-source-body"
            cx={32} cy={20} r={13} stroke={color} strokeWidth={2.5}
            fill={active === true
              ? 'color-mix(in srgb, var(--hmi-energized) 12%, transparent)'
              : active === false ? 'none' : 'color-mix(in srgb, var(--hmi-unknown) 12%, transparent)'}
            strokeDasharray={active === undefined ? '4 3' : undefined}
          />
          <path
            d="M24 20 Q28 13 32 20 T40 20" fill="none" stroke={color} strokeWidth={2}
            strokeLinecap="round" strokeDasharray={dashOf(state)}
          />
          {active === undefined && <g>
            <circle cx={47} cy={9} r={6} fill="var(--hmi-surface)" stroke="var(--hmi-unknown)" strokeWidth={1.5} />
            <text
              x={47} y={9} textAnchor="middle" dominantBaseline="central" fill="var(--hmi-unknown)"
              fontFamily="var(--hmi-font-mono)" fontSize={8} fontWeight={700}
            >?</text>
          </g>}
        </g>
      </svg>
      {label && (
        <span className="hmi-power-label-anchor" ref={anchor}>
          <span
            className="hmi-switch-label hmi-power-source-label"
            data-position={above ? 'top' : 'left'}
            data-label-key="label"
            style={{
              ...(above
                ? { transform: `translate(calc(50% + ${width / 2 + 4}px), calc(-50% - ${height / 2 + 2}px))` }
                : undefined),
              ...labelStyle(props, 'label'),
            }}
          >{label}</span>
        </span>
      )}
    </div>
  )
}
