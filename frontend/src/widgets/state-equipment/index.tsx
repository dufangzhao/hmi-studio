import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { EquipmentView } from '../_shared/EquipmentView'
import { readEquipmentOverlays } from '../_shared/equipmentFigure'
import { booleanValue, numberValue, text } from '../_shared/props'
import Motor from '../motor'
import '../_shared/widgets.css'

const MAX_DURATION = 30
const MIN_DURATION = 0.2

/**
 * 多状态设备图：按 `state` 切换 `src0..src3`，越界或空值回退 `src0`。
 *
 * `spin=true` 时用 `spinSpeed / speed` 计算旋转周期，转速为 0、缺失或质量异常时停转；
 * 图片加载失败退化为 `fallbackText` 占位，保留设备位号与副标题。
 * 显示层与实物图共用：图像、读数、名称规格和端口引线分区处理。
 */
export default function StateEquipment(widget: WidgetRenderProps) {
  const { props, values, topology, visiblePorts, portLeads, width, height, mode } = widget
  const label = text(props, 'label', '变频器')
  const subtitle = text(props, 'subtitle')
  const fallbackText = text(props, 'fallbackText', '设备图缺失')
  const spin = booleanValue(props, 'spin', false)
  const spinSpeed = numberValue(props, 'spinSpeed', 1.2)

  const state = values.state
  const reliable = state !== undefined && isQualityReliable(state.quality)
  const requested = reliable && typeof state.value === 'number' && Number.isFinite(state.value)
    ? Math.trunc(state.value)
    : 0
  const sources = [0, 1, 2, 3].map((index) => text(props, `src${index}`))
  const bounded = requested >= 0 && requested < sources.length ? requested : 0
  const src = sources[bounded] || sources[0]

  const speed = values.speed
  const speedValue = speed !== undefined && isQualityReliable(speed.quality) &&
    typeof speed.value === 'number' && Number.isFinite(speed.value) && speed.value > 0
    ? speed.value
    : undefined
  const spinning = spin && spinSpeed > 0 && speedValue !== undefined
  const duration = spinning && speedValue !== undefined
    ? Math.min(MAX_DURATION, Math.max(MIN_DURATION, spinSpeed / speedValue))
    : undefined

  const faultValue = values.fault
  const fault = faultValue !== undefined && isQualityReliable(faultValue.quality) && faultValue.value === true
  const missing = fallbackText || '设备图缺失'
  const overlays = readEquipmentOverlays(props)

  // 仅用于竖直接线的无图占位。档位数值没有约定运行含义，不作为电机运行反馈。
  if (booleanValue(props, 'motorPlaceholder', false) && !sources.some(Boolean) &&
    !subtitle && !overlays.length && !fault && !props.connectionPoints &&
    !portLeads?.left && !portLeads?.right && text(props, 'clickAction', 'none') === 'none') {
    return <Motor {...widget} props={{ ...props, label, labelPosition: 'right' }} values={{}} />
  }

  return (
    <EquipmentView
      width={width}
      height={height}
      mode={mode}
      rootClassName="hmi-widget hmi-state-equipment"
      props={props}
      label={label}
      subtitle={subtitle}
      src={src}
      emptyText={mode === 'edit' ? '未选择状态图' : missing}
      failedText={missing}
      overlays={overlays}
      values={values}
      topology={topology}
      visiblePorts={visiblePorts}
      portLeads={portLeads}
      fault={fault}
      state={bounded}
      spinning={spinning}
      spinDuration={duration}
    />
  )
}
