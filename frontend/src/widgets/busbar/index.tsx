import type { ElectricalState, WidgetRenderProps } from '../../contracts'
import { oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const orientations = ['horizontal', 'vertical'] as const

/**
 * 扁平工业导条：实心填充随拓扑三态切换，未知态改为浅底虚线边框。
 * 动态端口 p1..pN 由画布按 portCount / portOffsets / 连线引用生成，
 * 控件本身只负责导条本体与母线名。
 */
export default function Busbar({ props, topology }: WidgetRenderProps) {
  const state = topology.state
  const label = text(props, 'label')
  const orientation = oneOf(props, 'orientation', orientations, 'horizontal')
  const style = barStyle(state)

  return (
    <div
      className="hmi-busbar" data-orientation={orientation} data-state={state}
      style={{
        ...style,
        writingMode: orientation === 'vertical' ? 'vertical-rl' : undefined,
      }}
      title={text(props, 'voltageLevel') || label}
    >
      {label && <span>{state === 'unknown' ? `${label} ?` : label}</span>}
    </div>
  )
}

function barStyle(state: ElectricalState): {
  background: string
  border: string
  color: string
} {
  switch (state) {
    case 'energized':
      return {
        background: 'var(--hmi-energized)',
        border: '1px solid var(--hmi-energized)',
        color: 'var(--hmi-text-inverse)',
      }
    case 'deenergized':
      return {
        background: 'var(--hmi-deenergized)',
        border: '1px solid var(--hmi-deenergized)',
        color: 'var(--hmi-text-inverse)',
      }
    default:
      return {
        background: 'color-mix(in srgb, var(--hmi-unknown) 10%, var(--hmi-surface))',
        border: '1.5px dashed var(--hmi-unknown)',
        color: 'var(--hmi-unknown)',
      }
  }
}
